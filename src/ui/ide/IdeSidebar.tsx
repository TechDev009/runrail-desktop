import { useVirtualizer } from "@tanstack/react-virtual"
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, FolderPlus, GitBranch, ListTree, Lock, RefreshCw, Search, ShieldCheck, SquarePen, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { pickProject, startNewThread } from "../../app/actions"
import { loadDirectory, useFiles } from "../../app/catalog"
import { fcgFetchOutline, sanitizeFcgQuery } from "../../app/fcg"
import { openIdeFile, resolveIdeThreadId, setIdeSidebarTab, useIde, type IdeSidebarTab } from "../../app/ide"
import { buildAgentPresenceMap, ownerThreadsForPath, presenceSignature, runIdeAdversarialReview, useIdeSwarm, type AgentPresence } from "../../app/ideSwarm"
import { get, openThread, useApp } from "../../app/store"
import { getHost } from "../../host"
import type { FcgFindHit, FcgLspSymbol, FcgOutlineEntry } from "../../host/types"
import { basename } from "../../lib/format"
import { rank } from "../../lib/fuzzy"
import type { GitEntry, WorkspaceEntry } from "../../protocol/schemas"
import { Button, cx, IconButton, Menu, ProjectBadge, Spinner, StatusIcon, statusLabel, type MenuEntry } from "../common"
import { useDebounced, useGit, useProject, useThread } from "../hooks"

/**
 * IDE left sidebar body (swaps into the existing collapsible `<Sidebar />` slot when
 * `workspaceMode === "ide"`). Zero double-sidebar chrome: Project/Worktree picker +
 * 4-tab activity strip (Files · FCG Search · Git · Outline) + virtualized content.
 */

interface TreeNode {
  readonly name: string
  readonly path: string
  readonly type: "file" | "directory"
  readonly children: TreeNode[]
}

function buildTree(entries: readonly WorkspaceEntry[]): TreeNode[] {
  const root: TreeNode = { name: "", path: "", type: "directory", children: [] }
  const dirs = new Map<string, TreeNode>([["", root]])
  const ensure = (path: string): TreeNode => {
    const existing = dirs.get(path)
    if (existing !== undefined) return existing
    const slash = path.lastIndexOf("/")
    const parent = ensure(slash < 0 ? "" : path.slice(0, slash))
    const node: TreeNode = { name: slash < 0 ? path : path.slice(slash + 1), path, type: "directory", children: [] }
    parent.children.push(node)
    dirs.set(path, node)
    return node
  }
  for (const entry of entries) {
    if (entry.type === "directory") {
      ensure(entry.path)
      continue
    }
    const slash = entry.path.lastIndexOf("/")
    const parent = ensure(slash < 0 ? "" : entry.path.slice(0, slash))
    parent.children.push({ name: slash < 0 ? entry.path : entry.path.slice(slash + 1), path: entry.path, type: "file", children: [] })
  }
  const sort = (node: TreeNode): void => {
    node.children.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1))
    for (const child of node.children) sort(child)
  }
  sort(root)
  return root.children
}

type FlatRow =
  | { readonly kind: "node"; readonly node: TreeNode; readonly depth: number; readonly key: string }
  | { readonly kind: "status"; readonly parentPath: string; readonly depth: number; readonly status: "loading" | "empty"; readonly key: string }

function flattenTree(
  tree: readonly TreeNode[],
  open: ReadonlySet<string>,
  loadingDirs: ReadonlySet<string>,
  loadedDirs: ReadonlySet<string>,
): readonly FlatRow[] {
  const rows: FlatRow[] = []
  const walk = (nodes: readonly TreeNode[], depth: number): void => {
    for (const node of nodes) {
      rows.push({ kind: "node", node, depth, key: node.path })
      if (node.type === "directory" && open.has(node.path)) {
        if (node.children.length > 0) {
          walk(node.children, depth + 1)
        } else if (loadingDirs.has(node.path)) {
          rows.push({ kind: "status", parentPath: node.path, depth: depth + 1, status: "loading", key: `loading:${node.path}` })
        } else if (loadedDirs.has(node.path)) {
          rows.push({ kind: "status", parentPath: node.path, depth: depth + 1, status: "empty", key: `empty:${node.path}` })
        }
      }
    }
  }
  walk(tree, 0)
  return rows
}

function gitLetter(entry: GitEntry | undefined): { readonly letter: string; readonly label: string } | undefined {
  if (entry === undefined) return undefined
  if (entry.conflicted) return { letter: "!", label: "Conflicted" }
  if (entry.untracked) return { letter: "U", label: "Untracked" }
  const code = entry.index !== "." && entry.index !== " " ? entry.index : entry.worktree
  if (code === "A") return { letter: "A", label: "Added" }
  if (code === "D") return { letter: "D", label: "Deleted" }
  if (code === "R") return { letter: "R", label: "Renamed" }
  return { letter: "M", label: "Modified" }
}

const ROW_HEIGHT = 26

export function IdeSidebar() {
  const projects = useApp((state) => state.projects)
  const threads = useApp((state) => state.threads)
  const statusSig = useApp((state) =>
    state.threads
      .filter((t) => t.archived !== true)
      .map((t) => `${t.id}:${state.runtime[t.id]?.timeline.status ?? "idle"}`)
      .join("|"),
  )
  const runtime = useMemo(() => get().runtime, [statusSig])
  const threadId = useApp((state) => resolveIdeThreadId(state))
  const thread = useThread(threadId)
  const project = useProject(thread?.projectId ?? projects[0]?.id)
  const sidebarTab = useIde((state) => state.sidebarTab)
  const git = useGit(threadId)
  const changedCount = git.status?.entries.length ?? 0

  if (projects.length === 0) {
    return (
      <div className="sidebar-scroll">
        <button type="button" className="sidebar-empty" onClick={() => void pickProject()}>
          <FolderPlus size={16} />
          <span>Open a project folder to start</span>
        </button>
      </div>
    )
  }

  const workspaceRoot = project && project.remote === undefined ? thread?.worktree?.cwd ?? project.path : undefined
  const branchLabel = thread?.worktree?.branch ?? git.status?.branch ?? (project?.git ? "HEAD" : "Local folder")

  const pickerItems: MenuEntry[] = []
  for (const item of projects) {
    const projectThreads = threads
      .filter((t) => t.projectId === item.id && t.archived !== true)
      .sort((a, b) => b.updatedAt - a.updatedAt)
    pickerItems.push({ id: `head:${item.id}`, heading: item.name })
    if (projectThreads.length === 0) {
      pickerItems.push({
        id: `new:${item.id}`,
        label: "Start thread to edit files",
        icon: <SquarePen size={13} />,
        onSelect: () => startNewThread(item.id),
      })
    } else {
      for (const t of projectThreads) {
        const status = runtime[t.id]?.timeline.status ?? "idle"
        const statusIcon = status !== "idle" ? <StatusIcon status={status} size={13} /> : undefined
        pickerItems.push({
          id: t.id,
          label: t.titled ? t.title : "New thread",
          ...(statusIcon === undefined ? {} : { icon: statusIcon }),
          ...(status === "idle" ? {} : { hint: statusLabel(status) }),
          ...(t.worktree?.branch === undefined ? {} : { description: t.worktree.branch }),
          checked: t.id === threadId,
          onSelect: () => openThread(t.id),
        })
      }
    }
  }

  const tabs: readonly { readonly id: IdeSidebarTab; readonly label: string; readonly icon: typeof Folder; readonly badge?: number }[] = [
    { id: "files", label: "Files", icon: Folder },
    { id: "search", label: "FCG Search", icon: Search },
    { id: "git", label: "Git changes", icon: GitBranch, ...(changedCount > 0 ? { badge: changedCount } : {}) },
    { id: "outline", label: "Outline", icon: ListTree },
  ]

  return (
    <div className="ide-sidebar">
      <div className="ide-ws-wrap">
        <Menu
          align="start"
          width={256}
          items={pickerItems}
          trigger={({ toggle, ref, open }) => (
            <button ref={ref} type="button" className={cx("ide-ws-btn", open && "is-open")} onClick={toggle} title={workspaceRoot ?? project?.path}>
              {project !== undefined ? <ProjectBadge id={project.id} name={project.name} size="sm" className="ide-ws-icon" /> : <Folder size={14} className="ide-ws-icon" />}
              <span className="ide-ws-text">
                <span className="ide-ws-name">{project?.name ?? "Select project"}</span>
                <span className="ide-ws-branch">
                  <GitBranch size={11} />
                  <span>{branchLabel}</span>
                  {threadId !== undefined && (() => {
                    const activeStatus = runtime[threadId]?.timeline.status ?? "idle"
                    return activeStatus !== "idle" ? (
                      <span className="ide-ws-status" title={statusLabel(activeStatus)}>
                        <StatusIcon status={activeStatus} size={11} />
                      </span>
                    ) : null
                  })()}
                </span>
              </span>
              <ChevronDown size={13} className="ide-ws-caret" />
            </button>
          )}
        />
      </div>

      <div className="ide-strip" role="tablist" aria-label="IDE sidebar views">
        {tabs.map((tab) => {
          const Icon = tab.icon
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={sidebarTab === tab.id}
              className={cx("ide-strip-btn", sidebarTab === tab.id && "is-active")}
              title={tab.label}
              onClick={() => setIdeSidebarTab(tab.id)}
            >
              <Icon size={14} aria-hidden />
              {tab.badge !== undefined && <span className="ide-strip-badge">{tab.badge > 99 ? "99+" : tab.badge}</span>}
            </button>
          )
        })}
      </div>

      {threadId === undefined ? (
        <div className="ide-sidebar-empty">
          <p className="muted">Start a thread in {project?.name ?? "this project"} to browse and edit files through Runrail’s workspace engine.</p>
          {project !== undefined && (
            <Button size="sm" variant="primary" icon={<SquarePen size={13} />} onClick={() => startNewThread(project.id)}>
              New thread
            </Button>
          )}
        </div>
      ) : sidebarTab === "files" ? (
        <IdeFilesTab threadId={threadId} projectId={thread?.projectId} projectRoot={project?.path} gitEntries={git.status?.entries ?? []} />
      ) : sidebarTab === "search" ? (
        <IdeSearchTab threadId={threadId} workspaceRoot={workspaceRoot} />
      ) : sidebarTab === "git" ? (
        <IdeGitTab threadId={threadId} workspaceRoot={workspaceRoot} entries={git.status?.entries ?? []} />
      ) : (
        <IdeOutlineTab threadId={threadId} workspaceRoot={workspaceRoot} />
      )}
    </div>
  )
}

function IdeFilesTab({
  threadId,
  projectId,
  projectRoot,
  gitEntries,
}: {
  readonly threadId: string
  readonly projectId?: string
  readonly projectRoot?: string
  readonly gitEntries: readonly GitEntry[]
}) {
  const files = useFiles(threadId, projectId, true)
  const allThreads = useApp((state) => state.threads)
  const scopesByThread = useIdeSwarm((state) => state.scopesByThread)
  const hasAnyScopes = useMemo(() => Object.values(scopesByThread).some((s) => s.length > 0), [scopesByThread])
  const presenceSig = useApp((state) => presenceSignature(projectId, threadId, state.threads, state.runtime))
  const presenceMap = useMemo(() => {
    const state = get()
    return buildAgentPresenceMap(projectId, threadId, state.threads, state.runtime, projectRoot)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, threadId, projectRoot, presenceSig])
  const presenceDirs = useMemo(() => {
    const dirs = new Map<string, AgentPresence>()
    for (const [path, agents] of presenceMap.entries()) {
      const first = agents[0]
      if (first === undefined) continue
      let slash = path.lastIndexOf("/")
      while (slash > 0) {
        const dir = path.slice(0, slash)
        if (!dirs.has(dir)) dirs.set(dir, first)
        slash = path.lastIndexOf("/", slash - 1)
      }
    }
    return dirs
  }, [presenceMap])
  const activeTabKey = useIde((state) => state.activeTabKey)
  const activePath = useIde((state) => state.openTabs.find((t) => t.key === state.activeTabKey)?.path)
  const [query, setQuery] = useState("")
  const debounced = useDebounced(query, 80)
  const [openDirs, setOpenDirs] = useState<ReadonlySet<string>>(() => new Set(["src"]))
  const [extraEntries, setExtraEntries] = useState<ReadonlyMap<string, WorkspaceEntry>>(() => new Map())
  const [loadingDirs, setLoadingDirs] = useState<ReadonlySet<string>>(() => new Set())
  const [loadedDirs, setLoadedDirs] = useState<ReadonlySet<string>>(() => new Set())
  const genRef = useRef(0)
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    genRef.current += 1
    setExtraEntries(new Map())
    setLoadingDirs(new Set())
    setLoadedDirs(new Set())
  }, [threadId, projectId])

  useEffect(() => {
    const refresh = (): void => {
      if (document.visibilityState === "visible") files.silentReload()
    }
    const timer = window.setInterval(refresh, 4000)
    window.addEventListener("focus", refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("focus", refresh)
    }
  }, [files.silentReload])

  const statusMap = useMemo(() => {
    const map = new Map<string, GitEntry>()
    for (const entry of gitEntries) map.set(entry.path, entry)
    return map
  }, [gitEntries])

  const dirtyDirs = useMemo(() => {
    const dirs = new Set<string>()
    for (const path of statusMap.keys()) {
      let slash = path.lastIndexOf("/")
      while (slash > 0) {
        dirs.add(path.slice(0, slash))
        slash = path.lastIndexOf("/", slash - 1)
      }
    }
    return dirs
  }, [statusMap])

  const allEntries = useMemo(() => {
    if (extraEntries.size === 0) return files.entries
    const byPath = new Map<string, WorkspaceEntry>()
    for (const entry of files.entries) byPath.set(entry.path, entry)
    for (const entry of extraEntries.values()) byPath.set(entry.path, entry)
    return [...byPath.values()]
  }, [files.entries, extraEntries])

  const tree = useMemo(() => buildTree(allEntries), [allEntries])
  const matches = useMemo(
    () => (debounced.trim().length === 0 ? undefined : rank(debounced.trim(), allEntries.filter((e) => e.type === "file"), (e) => e.path, 150)),
    [debounced, allEntries],
  )
  const rows = useMemo(
    () => (matches === undefined ? flattenTree(tree, openDirs, loadingDirs, loadedDirs) : []),
    [matches, tree, openDirs, loadingDirs, loadedDirs],
  )

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 14,
  })

  const fetchDir = (path: string): void => {
    if (projectId === undefined || loadingDirs.has(path) || loadedDirs.has(path)) return
    const gen = genRef.current
    setLoadingDirs((prev) => new Set(prev).add(path))
    void loadDirectory(threadId, projectId, path)
      .then((res) => {
        if (genRef.current !== gen) return
        if (res.entries.length > 0) {
          setExtraEntries((prev) => {
            const next = new Map(prev)
            for (const entry of res.entries) next.set(entry.path, entry)
            return next
          })
        }
        setLoadedDirs((prev) => new Set(prev).add(path))
      })
      .catch(() => {
        if (genRef.current !== gen) return
        setLoadedDirs((prev) => new Set(prev).add(path))
      })
      .finally(() => {
        if (genRef.current !== gen) return
        setLoadingDirs((prev) => {
          if (!prev.has(path)) return prev
          const next = new Set(prev)
          next.delete(path)
          return next
        })
      })
  }

  const toggleDir = (node: TreeNode): void => {
    const opening = !openDirs.has(node.path)
    setOpenDirs((prev) => {
      const next = new Set(prev)
      if (opening) next.add(node.path)
      else next.delete(node.path)
      return next
    })
    if (opening && node.children.length === 0 && !loadedDirs.has(node.path)) {
      fetchDir(node.path)
    }
  }

  const handleRefresh = (): void => {
    genRef.current += 1
    setExtraEntries(new Map())
    setLoadingDirs(new Set())
    setLoadedDirs(new Set())
    files.reload()
  }

  return (
    <div className="ide-tab-panel">
      <div className="sidebar-section-head">
        <label className="sidebar-search">
          <Search size={13} aria-hidden />
          <input
            type="text"
            value={query}
            placeholder="Filter files"
            aria-label="Filter workspace files"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query.length > 0) {
                event.stopPropagation()
                setQuery("")
              } else if (event.key === "Enter" && matches !== undefined && matches[0] !== undefined) {
                openIdeFile(threadId, matches[0].path)
              }
            }}
          />
          {query.length > 0 && (
            <button type="button" className="sidebar-search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
        <IconButton label="Refresh files" size="sm" onClick={handleRefresh} disabled={files.loading}>
          {files.loading ? <Spinner size={12} /> : <RefreshCw size={12} />}
        </IconButton>
      </div>

      <div ref={scrollRef} className="sidebar-scroll ide-file-tree" role="tree" aria-label="Workspace files">
        {files.error !== undefined && allEntries.length === 0 ? (
          <div className="sidebar-note">{files.error}</div>
        ) : files.loading && allEntries.length === 0 ? (
          <div className="pane-loading">
            <Spinner size={12} /> Indexing files…
          </div>
        ) : matches !== undefined ? (
          matches.length === 0 ? (
            <div className="sidebar-note">No files match “{debounced}”.</div>
          ) : (
            matches.map((entry) => {
              const letter = gitLetter(statusMap.get(entry.path))
              const active = activeTabKey !== undefined && activePath === entry.path
              const activeAgents = presenceMap.get(entry.path)
              const siblingOwners = hasAnyScopes
                ? ownerThreadsForPath(projectId, entry.path, allThreads, scopesByThread).filter((o) => o.threadId !== threadId)
                : []
              return (
                <button key={entry.path} type="button" className={cx("ide-tree-row", active && "is-active")} onClick={() => openIdeFile(threadId, entry.path)} title={entry.path}>
                  <FileText size={13} className="ide-tree-icon" />
                  <span className={cx("ide-tree-name", letter !== undefined && `change-${letter.letter}`)}>{basename(entry.path)}</span>
                  {siblingOwners.length > 0 && (
                    <span className="ide-tree-lock" title={`Soft-locked by ${siblingOwners.map((o) => `${o.title} (${o.pattern})`).join(", ")}`}>
                      <Lock size={10} />
                    </span>
                  )}
                  {activeAgents !== undefined && activeAgents.length > 0 && (
                    <span className="ide-tree-presence" title={activeAgents.map((a) => `${a.title} (${a.toolName})`).join(", ")}>
                      {activeAgents.map((a) => (
                        <span key={a.threadId} className={cx("ide-presence-dot", `is-c${String(a.colorIndex)}`)} />
                      ))}
                    </span>
                  )}
                  <span className="ide-tree-dir">{entry.path.slice(0, Math.max(0, entry.path.length - basename(entry.path).length - 1))}</span>
                </button>
              )
            })
          )
        ) : rows.length === 0 ? (
          <div className="sidebar-note">No files in this workspace.</div>
        ) : (
          <>
            {files.truncated && (
              <div className="sidebar-note">Large workspace: folders load on demand. Use the filter to find files.</div>
            )}
            <div className="virtual-list" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const row = rows[item.index]
                if (row === undefined) return null
                if (row.kind === "status") {
                  return (
                    <div
                      key={item.key}
                      className="ide-tree-row virtual-row muted"
                      style={{ top: item.start, paddingLeft: 8 + row.depth * 13 }}
                    >
                      <span className="ide-tree-caret" />
                      {row.status === "loading" ? (
                        <>
                          <Spinner size={11} />
                          <span className="ide-tree-name">Loading…</span>
                        </>
                      ) : (
                        <span className="ide-tree-name">(empty)</span>
                      )}
                    </div>
                  )
                }
                const { node, depth } = row
                const isOpen = openDirs.has(node.path)
                const isLoadingDir = node.type === "directory" && loadingDirs.has(node.path)
                const letter = node.type === "file" ? gitLetter(statusMap.get(node.path)) : undefined
                const dirty = node.type === "directory" && dirtyDirs.has(node.path)
                const active = node.type === "file" && activeTabKey !== undefined && activePath === node.path
                const fileAgents = node.type === "file" ? presenceMap.get(node.path) : undefined
                const dirAgent = node.type === "directory" ? presenceDirs.get(node.path) : undefined
                const siblingOwners = hasAnyScopes
                  ? ownerThreadsForPath(projectId, node.path, allThreads, scopesByThread).filter((o) => o.threadId !== threadId)
                  : []
                return (
                  <button
                    key={item.key}
                    type="button"
                    role="treeitem"
                    aria-level={depth + 1}
                    aria-expanded={node.type === "directory" ? isOpen : undefined}
                    className={cx("ide-tree-row", "virtual-row", active && "is-active")}
                    style={{ top: item.start, paddingLeft: 8 + depth * 13 }}
                    title={node.path}
                    onClick={() => (node.type === "directory" ? toggleDir(node) : openIdeFile(threadId, node.path))}
                  >
                    {node.type === "directory" ? (
                      <>
                        {isOpen ? <ChevronDown size={12} className="ide-tree-caret" /> : <ChevronRight size={12} className="ide-tree-caret" />}
                        {isLoadingDir ? (
                          <Spinner size={12} />
                        ) : isOpen ? (
                          <FolderOpen size={13} className="ide-tree-icon is-dir" />
                        ) : (
                          <Folder size={13} className="ide-tree-icon is-dir" />
                        )}
                      </>
                    ) : (
                      <>
                        <span className="ide-tree-caret" />
                        <FileText size={13} className="ide-tree-icon" />
                      </>
                    )}
                    <span className={cx("ide-tree-name", dirty && "is-dirty", letter !== undefined && `change-${letter.letter}`)}>{node.name}</span>
                    {siblingOwners.length > 0 && (
                      <span className="ide-tree-lock" title={`Soft-locked by ${siblingOwners.map((o) => `${o.title} (${o.pattern})`).join(", ")}`}>
                        <Lock size={10} />
                      </span>
                    )}
                    {fileAgents !== undefined && fileAgents.length > 0 ? (
                      <span className="ide-tree-presence" title={fileAgents.map((a) => `${a.title} (${a.toolName})`).join(", ")}>
                        {fileAgents.map((a) => (
                          <span key={a.threadId} className={cx("ide-presence-dot", `is-c${String(a.colorIndex)}`)} />
                        ))}
                      </span>
                    ) : dirAgent !== undefined ? (
                      <span className="ide-tree-presence" title={`Active agent in folder: ${dirAgent.title}`}>
                        <span className={cx("ide-presence-dot", `is-c${String(dirAgent.colorIndex)}`)} />
                      </span>
                    ) : null}
                  </button>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function IdeSearchTab({ threadId, workspaceRoot }: { readonly threadId: string; readonly workspaceRoot?: string }) {
  const [query, setQuery] = useState("")
  const debounced = useDebounced(query, 180)
  const [hits, setHits] = useState<readonly FcgFindHit[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()

  useEffect(() => {
    const clean = sanitizeFcgQuery(debounced)
    if (workspaceRoot === undefined || clean === null) {
      setHits([])
      setError(undefined)
      setLoading(false)
      return
    }
    const host = getHost()
    if (host.fcgFind === undefined) {
      setError("FCG search is unavailable in this host.")
      return
    }
    let live = true
    setLoading(true)
    setError(undefined)
    void host
      .fcgFind({ root: workspaceRoot, query: clean, kind: "all", maxTokens: 1200 })
      .then((res) => {
        if (!live) return
        setHits(Array.isArray(res.hits) ? res.hits : [])
      })
      .catch(() => {
        if (live) setError("fcg not available for this workspace.")
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [workspaceRoot, debounced])

  return (
    <div className="ide-tab-panel">
      <div className="sidebar-section-head">
        <label className="sidebar-search">
          <Search size={13} aria-hidden />
          <input
            type="text"
            value={query}
            placeholder="FCG symbols, files, text…"
            aria-label="Search symbols and code with FCG"
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.length > 0 && (
            <button type="button" className="sidebar-search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
      </div>
      <div className="sidebar-scroll">
        {workspaceRoot === undefined ? (
          <div className="sidebar-note">FCG search is available for local workspaces.</div>
        ) : loading ? (
          <div className="pane-loading">
            <Spinner size={12} /> Searching with FCG…
          </div>
        ) : error !== undefined ? (
          <div className="sidebar-note">{error}</div>
        ) : debounced.trim().length === 0 ? (
          <div className="sidebar-note">Type a symbol, function, or text query to search across the code graph.</div>
        ) : hits.length === 0 ? (
          <div className="sidebar-note">No matches for “{debounced}”.</div>
        ) : (
          hits.map((hit, index) => {
            const path = hit.path ?? hit.file_path
            if (path === undefined) return null
            const line = hit.line_start ?? hit.line
            return (
              <button key={`${path}:${String(line ?? index)}:${index}`} type="button" className="ide-sym-row" title={path} onClick={() => openIdeFile(threadId, path, line)}>
                <span className="ide-sym-kind">{hit.kind ?? "hit"}</span>
                <span className="ide-sym-main">
                  <span className="ide-sym-name">{hit.symbol ?? basename(path)}</span>
                  <span className="ide-sym-sub">
                    {path}
                    {line !== undefined ? `:${String(line)}` : ""}
                  </span>
                </span>
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

function IdeGitTab({ threadId, workspaceRoot, entries }: { readonly threadId: string; readonly workspaceRoot?: string; readonly entries: readonly GitEntry[] }) {
  const [reviewing, setReviewing] = useState(false)
  return (
    <div className="ide-tab-panel">
      <div className="ide-panel-head">
        <span>Worktree changes ({entries.length})</span>
        {workspaceRoot !== undefined && entries.length > 0 && (
          <button
            type="button"
            className="ide-pin-btn"
            disabled={reviewing}
            title="Run FCG blast-radius review and draft read-only adversarial review"
            onClick={() => {
              setReviewing(true)
              void runIdeAdversarialReview(threadId, workspaceRoot).finally(() => setReviewing(false))
            }}
          >
            {reviewing ? <Spinner size={10} /> : <ShieldCheck size={11} />}
            <span>Review</span>
          </button>
        )}
      </div>
      <div className="sidebar-scroll">
        {entries.length === 0 ? (
          <div className="sidebar-note">Working tree clean.</div>
        ) : (
          entries.map((entry) => {
            const letter = gitLetter(entry)
            return (
              <button key={entry.path} type="button" className="ide-tree-row" title={entry.path} onClick={() => openIdeFile(threadId, entry.path)}>
                <FileText size={13} className="ide-tree-icon" />
                <span className="ide-tree-name">{basename(entry.path)}</span>
                <span className="ide-tree-dir">{entry.path.slice(0, Math.max(0, entry.path.length - basename(entry.path).length - 1))}</span>
                {letter !== undefined && <span className={cx("git-letter", `change-${letter.letter}`)}>{letter.letter}</span>}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}

function IdeOutlineTab({ threadId, workspaceRoot }: { readonly threadId: string; readonly workspaceRoot?: string }) {
  const activeTab = useIde((state) => state.openTabs.find((t) => t.key === state.activeTabKey))
  const [symbols, setSymbols] = useState<readonly { readonly name: string; readonly kind: string; readonly line: number }[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (workspaceRoot === undefined || activeTab === undefined) {
      setSymbols([])
      return
    }
    let live = true
    setLoading(true)
    const host = getHost()
    const load = async (): Promise<void> => {
      try {
        if (host.fcgLspSymbols !== undefined) {
          const lsp: readonly FcgLspSymbol[] = await host.fcgLspSymbols({ root: workspaceRoot, path: activeTab.path, limit: 200 })
          if (live && lsp.length > 0) {
            setSymbols(lsp.map((s) => ({ name: s.name, kind: s.kind, line: s.line })))
            return
          }
        }
        const outline: readonly FcgOutlineEntry[] = await fcgFetchOutline(workspaceRoot, activeTab.path)
        if (live) setSymbols(outline.map((e) => ({ name: e.signature, kind: e.kind, line: e.line_start })))
      } catch {
        if (live) setSymbols([])
      } finally {
        if (live) setLoading(false)
      }
    }
    void load()
    return () => {
      live = false
    }
  }, [workspaceRoot, activeTab?.path])

  return (
    <div className="ide-tab-panel">
      <div className="ide-panel-head">
        <span>{activeTab === undefined ? "Outline" : basename(activeTab.path)}</span>
        <span className="muted">{symbols.length}</span>
      </div>
      <div className="sidebar-scroll">
        {activeTab === undefined ? (
          <div className="sidebar-note">Open a file to inspect its symbols.</div>
        ) : loading ? (
          <div className="pane-loading">
            <Spinner size={12} /> Loading outline…
          </div>
        ) : symbols.length === 0 ? (
          <div className="sidebar-note">No symbols returned for this file.</div>
        ) : (
          symbols.map((sym, index) => (
            <button key={`${sym.name}:${String(sym.line)}:${index}`} type="button" className="ide-sym-row" onClick={() => openIdeFile(threadId, activeTab.path, sym.line)}>
              <span className="ide-sym-kind">{sym.kind}</span>
              <span className="ide-sym-name">{sym.name}</span>
              <span className="ide-sym-line">:{sym.line}</span>
            </button>
          ))
        )}
      </div>
    </div>
  )
}

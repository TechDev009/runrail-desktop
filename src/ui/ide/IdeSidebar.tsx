import { useVirtualizer } from "@tanstack/react-virtual"
import { ChevronDown, ChevronRight, FileText, Folder, FolderOpen, FolderPlus, GitBranch, ListTree, Lock, RefreshCw, Search, ShieldCheck, SquarePen, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { pickProject, startNewThread } from "../../app/actions"
import { useFiles } from "../../app/catalog"
import { fcgFetchOutline, sanitizeFcgQuery } from "../../app/fcg"
import { openIdeFile, resolveIdeThreadId, setIdeDockOpen, setIdeSidebarTab, useIde, type IdeSidebarTab } from "../../app/ide"
import { ownerThreadsForPath, runIdeAdversarialReview, useIdeSwarm, type AgentPresence } from "../../app/ideSwarm"
import { problemCounts, projectProblems, useProjectDiagnostics } from "../../app/workspaceDiagnostics"
import { useTreeActions } from "./useTreeActions"
import { IdeSearchPanel } from "./IdeSearchPanel"
import { usePresence } from "./usePresence"
import { get, openThread, setLayout, useApp } from "../../app/store"
import { getHost } from "../../host"
import type { FcgFindHit, FcgLspSymbol, FcgOutlineEntry } from "../../host/types"
import { basename } from "../../lib/format"
import type { GitEntry } from "../../protocol/schemas"
import { Button, cx, IconButton, Menu, ProjectBadge, Spinner, StatusIcon, statusLabel, type MenuEntry } from "../common"
import { useDebounced, useGit, useProject, useThread } from "../hooks"
import { flattenFileTree, useFileSearch, useLazyFileTree, type FileTreeNode } from "../useFileTree"

/**
 * IDE left sidebar body (swaps into the existing collapsible `<Sidebar />` slot when
 * `workspaceMode === "ide"`). Zero double-sidebar chrome: Project/Worktree picker +
 * 4-tab activity strip (Files · FCG Search · Git · Outline) + virtualized content.
 */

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

function ProblemBadge({ count }: { count?: { errors: number; warnings: number } }) {
  if (!count) return null
  const label = `${count.errors} errors, ${count.warnings} warnings`
  return <span className={cx("ide-diag-icon", count.errors ? "is-error" : "is-warning")} title={label} aria-label={label}>{count.errors + count.warnings}</span>
}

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
  const activeProjectId = useApp((state) => state.layout.activeProjectId)
  const project = useProject(thread?.projectId ?? activeProjectId ?? projects[0]?.id)
  const sidebarTab = useIde((state) => state.sidebarTab)
  const git = useGit(threadId)
  const changedCount = git.status?.entries.length ?? 0

  if (project === undefined) {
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
        id: `files:${item.id}`,
        label: "Browse files",
        icon: <Folder size={13} />,
        checked: threadId === undefined && item.id === project.id,
        onSelect: () => {
          setLayout({ activeThreadId: undefined, activeProjectId: item.id })
          setIdeSidebarTab("files")
        },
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
    { id: "search", label: "Search and replace", icon: Search },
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

      {sidebarTab === "files" ? (
        <IdeFilesTab key={JSON.stringify([threadId, project.id, workspaceRoot])} threadId={threadId} projectId={project.id} projectRoot={workspaceRoot} gitEntries={git.status?.entries ?? []} />
      ) : sidebarTab === "search" ? (
        <IdeSearchPanel key={JSON.stringify([threadId, project.id, workspaceRoot])}
          target={workspaceRoot ? { projectId: project.id, threadId, worktreeId: thread?.worktree?.id, root: workspaceRoot } : undefined}>
          <IdeSearchTab threadId={threadId} projectId={project.id} workspaceRoot={workspaceRoot} />
        </IdeSearchPanel>
      ) : sidebarTab === "outline" ? (
        <IdeOutlineTab workspaceRoot={workspaceRoot} />
      ) : threadId !== undefined ? (
        <IdeGitTab threadId={threadId} workspaceRoot={workspaceRoot} entries={git.status?.entries ?? []} />
      ) : (
        <div className="ide-sidebar-empty">
          <p className="muted">Start a thread to review Git changes.</p>
          <Button size="sm" variant="primary" icon={<SquarePen size={13} />} onClick={() => {
              setIdeDockOpen(true)
              startNewThread(project.id)
            }}>
            New thread
          </Button>
        </div>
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
  readonly threadId: string | undefined
  readonly projectId: string
  readonly projectRoot?: string
  readonly gitEntries: readonly GitEntry[]
}) {
  const files = useFiles(threadId, projectId, true)
  const allThreads = useApp((state) => state.threads)
  const scopesByThread = useIdeSwarm((state) => state.scopesByThread)
  const hasAnyScopes = useMemo(() => Object.values(scopesByThread).some((s) => s.length > 0), [scopesByThread])
  const problemRows = useProjectDiagnostics((state) => state.connection?.root === projectRoot ? state.rows : undefined)
  const counts = useMemo(() => problemCounts(problemRows ? projectProblems(problemRows, new Map()) : []), [problemRows])
  const presenceMap = usePresence(projectId, undefined, projectRoot)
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
  const scrollRef = useRef<HTMLDivElement>(null)
  const { allEntries, tree, loadingDirs, loadedDirs, loadDir, resetAndReload } = useLazyFileTree({
    threadId,
    projectId,
    entries: files.entries,
    reload: files.reload,
  })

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

  const { matches, searching } = useFileSearch({
    threadId,
    projectId,
    query: debounced,
    truncated: files.truncated,
    localEntries: allEntries,
    limit: 150,
  })
  const rows = useMemo(
    () => (matches === undefined ? flattenFileTree(tree, openDirs, loadingDirs, loadedDirs) : []),
    [matches, tree, openDirs, loadingDirs, loadedDirs],
  )

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 14,
  })

  const toggleDir = (node: FileTreeNode): void => {
    const opening = !openDirs.has(node.path)
    setOpenDirs((prev) => {
      const next = new Set(prev)
      if (opening) next.add(node.path)
      else next.delete(node.path)
      return next
    })
    if (opening && node.children.length === 0 && !loadedDirs.has(node.path)) {
      loadDir(node.path)
    }
  }

  const [reveal, setReveal] = useState<string>()
  useEffect(() => {
    if (!reveal || files.loading || matches !== undefined) return
    const index = rows.findIndex((row) => row.kind === "node" && row.node.path === reveal)
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: "auto" })
      setReveal(undefined)
    } else if (reveal.includes("/") && !allEntries.some((entry) => entry.path === reveal)) {
      const parent = reveal.slice(0, reveal.lastIndexOf("/"))
      if (!loadedDirs.has(parent) && !loadingDirs.has(parent)) loadDir(parent)
    }
  }, [reveal, rows, virtualizer, files.loading, matches, allEntries, loadedDirs, loadingDirs, loadDir])

  const worktreeId = useThread(threadId)?.worktree?.id
  const actions = useTreeActions(projectRoot ? { threadId, projectId, worktreeId, root: projectRoot } : undefined, (path) => {
    resetAndReload()
    setQuery("")
    setReveal(path)
    if (path) {
      const parts = path.split("/")
      const dirs = parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"))
      setOpenDirs((prev) => new Set([...prev, ...dirs]))
    }
  })

  return (
    <div className="ide-tab-panel">
      <div className="sidebar-section-head ide-tree-head">
        {actions.rootDrop}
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
                openIdeFile({ threadId, projectId }, matches[0].path)
              }
            }}
          />
          {query.length > 0 && (
            <button type="button" className="sidebar-search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
        {actions.toolbar}
        <IconButton label="Refresh files" size="sm" onClick={resetAndReload} disabled={files.loading}>
          {files.loading ? <Spinner size={12} /> : <RefreshCw size={12} />}
        </IconButton>
      </div>

      {actions.form}
      <div ref={scrollRef} className="sidebar-scroll ide-file-tree" role="tree" aria-label="Workspace files">
        {files.error !== undefined && allEntries.length === 0 ? (
          <div className="sidebar-note">{files.error}</div>
        ) : files.loading && allEntries.length === 0 ? (
          <div className="pane-loading">
            <Spinner size={12} /> Indexing files…
          </div>
        ) : matches !== undefined ? (
          matches.length === 0 ? (
            searching ? (
              <div className="pane-loading">
                <Spinner size={12} /> Searching workspace…
              </div>
            ) : (
              <div className="sidebar-note">No files match “{debounced}”.</div>
            )
          ) : (
            matches.map((entry) => {
              const letter = gitLetter(statusMap.get(entry.path))
              const active = activeTabKey !== undefined && activePath === entry.path
              const activeAgents = presenceMap.get(entry.path)
              const siblingOwners = hasAnyScopes
                ? ownerThreadsForPath(projectId, entry.path, allThreads, scopesByThread).filter((o) => o.threadId !== threadId)
                : []
              return (
                <button key={entry.path} {...actions.row(entry.path, false)} type="button" className={cx("ide-tree-row", active && "is-active")} onClick={() => openIdeFile({ threadId, projectId }, entry.path)} title={entry.path}>
                  <FileText size={13} className="ide-tree-icon" />
                  <span className={cx("ide-tree-name", letter !== undefined && `change-${letter.letter}`)}>{basename(entry.path)}</span>
                  <ProblemBadge count={counts.get(entry.path)} />
                  {siblingOwners.length > 0 && (
                    <span className="ide-tree-lock" title={`Soft-locked by ${siblingOwners.map((o) => `${o.title} (${o.pattern})`).join(", ")}`}>
                      <Lock size={10} />
                    </span>
                  )}
                  {activeAgents !== undefined && activeAgents.length > 0 && (
                    <span className="ide-tree-presence" title={activeAgents.map((a) => `${a.title} (${a.toolName})`).join(", ")}>
                      {activeAgents.map((a) => (
                        <span key={a.key} className={cx("ide-presence-dot", `is-c${String(a.colorIndex)}`)} />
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
                  <div key={item.key} className="ide-tree-item virtual-row" style={{ top: item.start }}>
                    <button
                      {...actions.row(node.path, node.type === "directory")}
                      type="button"
                      role="treeitem"
                      aria-level={depth + 1}
                      aria-expanded={node.type === "directory" ? isOpen : undefined}
                      className={cx("ide-tree-row", active && "is-active")}
                      style={{ paddingLeft: 8 + depth * 13 }}
                      title={node.path}
                      onClick={() => (node.type === "directory" ? toggleDir(node) : openIdeFile({ threadId, projectId }, node.path))}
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
                      <ProblemBadge count={counts.get(node.path)} />
                      {siblingOwners.length > 0 && (
                        <span className="ide-tree-lock" title={`Soft-locked by ${siblingOwners.map((o) => `${o.title} (${o.pattern})`).join(", ")}`}>
                          <Lock size={10} />
                        </span>
                      )}
                      {fileAgents !== undefined && fileAgents.length > 0 ? (
                        <span className="ide-tree-presence" title={fileAgents.map((a) => `${a.title} (${a.toolName})`).join(", ")}>
                          {fileAgents.map((a) => (
                            <span key={a.key} className={cx("ide-presence-dot", `is-c${String(a.colorIndex)}`)} />
                          ))}
                        </span>
                      ) : dirAgent !== undefined ? (
                        <span className="ide-tree-presence" title={`Active agent in folder: ${dirAgent.title}`}>
                          <span className={cx("ide-presence-dot", `is-c${String(dirAgent.colorIndex)}`)} />
                        </span>
                      ) : null}
                    </button>
                    {actions.actions(node.path, node.type === "directory")}
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function IdeSearchTab({ threadId, projectId, workspaceRoot }: { readonly threadId: string | undefined; readonly projectId: string; readonly workspaceRoot?: string }) {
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
              <button key={`${path}:${String(line ?? index)}:${index}`} type="button" className="ide-sym-row" title={path} onClick={() => openIdeFile({ threadId, projectId }, path, line)}>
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

function IdeOutlineTab({ workspaceRoot }: { readonly workspaceRoot?: string }) {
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
            <button key={`${sym.name}:${String(sym.line)}:${index}`} type="button" className="ide-sym-row" onClick={() => openIdeFile(activeTab, activeTab.path, sym.line)}>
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

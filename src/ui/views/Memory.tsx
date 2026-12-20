import { Brain, CircleAlert, CircleDot, FileText, FolderOpen, Pencil, Pin, Plus, RefreshCw, Rss, Search, Settings2, Sparkles, Trash2, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useState } from "react"
import { confirmAction } from "../../app/actions"
import { useCatalog } from "../../app/catalog"
import {
  addMemory,
  addSource,
  forgetMemory,
  loadMemories,
  loadMemory,
  memoryLabel,
  readSettings,
  refreshMemoryStatus,
  removeSource,
  saveSettings,
  setEmbeddingModel,
  sourceEntries,
  syncSource,
  testRecall,
  togglePin,
  updateMemory,
  useMemory,
  type ScopeName,
  type SourceKind,
} from "../../app/memory"
import { useMcpServers } from "../../app/mcp"
import { useWords } from "../../app/platformWords"
import { activeProject, set, setPrefs, toast, useApp } from "../../app/store"
import { getHost, toHostError } from "../../host"
import { timeAgo } from "../../lib/format"
import type { MemoryInfo, MemorySettings, MemorySourceInfo, RecallHitInfo } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Select, Spinner, Tabs, Toggle, useTicker } from "../common"
import { ProjectPicker } from "./ProjectPicker"

/**
 * Memory: what Runrail remembers across all scopes, for this project, for the person,
 * and from external servers, the sources that feed it, and where it is kept.
 */

type DisplayScope = "all" | ScopeName | "external"
type OriginFilter = "all" | "curated" | "pinned" | "sources"
type ViewMode = "browse" | "recall"
type Selected = { readonly kind: "scope"; readonly scope: DisplayScope } | { readonly kind: "source"; readonly id: string } | { readonly kind: "add-source" } | { readonly kind: "settings" }

const SOURCE_ICONS = { folder: <FolderOpen size={14} />, github: <CircleDot size={14} />, feed: <Rss size={14} /> } as const
const CURATED_KINDS: readonly SourceKind[] = ["manual", "suggested"]
const SYNCED_KINDS: readonly SourceKind[] = ["folder", "github", "feed"]
const PAGE_SIZE = 50
const SOURCE_PAGE_SIZE = 50

/** Memory section rendered inside Settings → Memory. */
export function MemorySettingsSection() {
  const prefs = useApp((state) => state.prefs)
  const projects = useApp((state) => state.projects)
  const words = useWords()
  const [projectId, setProjectId] = useState(() => activeProject()?.id ?? projects[0]?.id)
  const { servers } = useMcpServers()
  const [settings, setSettings] = useState<MemorySettings>()
  const [savingProvider, setSavingProvider] = useState(false)

  useEffect(() => {
    if (projectId === undefined) return
    void loadMemory(projectId)
    void readSettings(projectId).then(setSettings)
  }, [projectId])

  const currentProviderValue = (() => {
    const provider = settings?.provider
    if (provider === undefined || provider === "local") return "local"
    if (provider.name !== undefined) {
      const matched = servers.find((server) => server.name === provider.name)
      if (matched !== undefined) return `mcp:${matched.name}`
    }
    return "custom"
  })()

  const pickProvider = async (value: string): Promise<void> => {
    if (projectId === undefined) return
    setSavingProvider(true)
    try {
      if (value === "local") {
        await saveSettings(projectId, "local")
      } else if (value.startsWith("mcp:")) {
        const name = value.slice(4)
        const server = servers.find((item) => item.name === name)
        if (server === undefined) return
        const spec: Record<string, unknown> =
          server.url !== undefined
            ? { name: server.name, url: server.url, ...(server.bearerEnv === undefined ? {} : { inherit: [server.bearerEnv] }) }
            : { name: server.name, command: server.command, ...(server.args.length === 0 ? {} : { args: server.args }), ...(server.env.length === 0 ? {} : { inherit: server.env }) }
        await saveSettings(projectId, spec)
      }
      setSettings(await readSettings(projectId))
      toast("success", "Memory storage updated")
    } catch (cause) {
      toast("error", toHostError(cause).message)
    } finally {
      setSavingProvider(false)
    }
  }

  return (
    <div className="settings-page" data-setting="memory">
      <h2>Memory</h2>
      <p className="settings-lead">Facts Runrail remembers per project and across all your projects, plus synced note sources.</p>
      <div className="setting-row" data-setting="memory-recall">
        <div className="setting-text">
          <div className="setting-label">Recall memories</div>
          <div className="setting-hint">Attach pinned rules plus up to three memories a message shares words or meaning with, shown on the message.</div>
        </div>
        <div className="setting-control">
          <Toggle label="Recall memories" checked={prefs.memory.recall} onChange={(recall) => setPrefs({ memory: { ...prefs.memory, recall } })} />
        </div>
      </div>
      <div className="setting-row" data-setting="memory-suggest">
        <div className="setting-text">
          <div className="setting-label">Offer to remember</div>
          <div className="setting-hint">After two turns, offer to suggest facts to keep from a thread.</div>
        </div>
        <div className="setting-control">
          <Toggle label="Offer to remember" checked={prefs.memory.suggest} onChange={(suggest) => setPrefs({ memory: { ...prefs.memory, suggest } })} />
        </div>
      </div>
      {projectId !== undefined && (
        <>
          <RecallByMeaning
            projectId={projectId}
            {...(settings?.embeddings === undefined ? {} : { choice: settings.embeddings })}
            onChanged={() => void readSettings(projectId).then(setSettings)}
          />
          <div className="setting-row" data-setting="memory-storage">
            <div className="setting-text">
              <div className="setting-label">Where memory is kept</div>
              <div className="setting-hint">
                {currentProviderValue === "local"
                  ? `Stored in ~/.runrail/memory. Nothing leaves this ${words.computer}.`
                  : "Stored via the selected MCP server. Falls back to local memory if it does not answer."}
              </div>
            </div>
            <div className="setting-control">
              <Select label="Where memory is kept" value={currentProviderValue} disabled={savingProvider || settings === undefined} onChange={(next) => void pickProvider(next)}>
                <option value="local">On this {words.computer}</option>
                {servers.map((server) => (
                  <option key={server.name} value={`mcp:${server.name}`}>
                    {server.name}
                  </option>
                ))}
                {currentProviderValue === "custom" && <option value="custom">Custom MCP server</option>}
              </Select>
            </div>
          </div>
        </>
      )}
      <div className="memory-settings-embed">
        <MemoryView embedded projectId={projectId} onProjectChange={setProjectId} />
      </div>
    </div>
  )
}

export function MemoryView({
  projectId: wantedProjectId,
  scope: wantedScope,
  embedded = false,
  onProjectChange,
}: {
  readonly projectId?: string | undefined
  readonly scope?: DisplayScope | undefined
  readonly embedded?: boolean
  readonly onProjectChange?: ((projectId: string) => void) | undefined
} = {}) {
  const words = useWords()
  const projects = useApp((state) => state.projects)
  const [projectId, setProjectId] = useState(() => wantedProjectId ?? activeProject()?.id ?? projects[0]?.id)
  const [selected, setSelected] = useState<Selected>({ kind: "scope", scope: wantedScope ?? "project" })
  const memory = useMemory((state) => (projectId === undefined ? undefined : state.byProject[projectId]))
  const now = useTicker(true, 30_000)

  useEffect(() => {
    if (wantedProjectId !== undefined) setProjectId(wantedProjectId)
    if (wantedScope !== undefined) setSelected({ kind: "scope", scope: wantedScope })
  }, [wantedProjectId, wantedScope])
  useEffect(() => {
    if (projectId !== undefined) void loadMemory(projectId)
  }, [projectId])

  const Wrap = embedded ? "div" : "main"

  if (projectId === undefined)
    return (
      <Wrap className={cx("agents", embedded && "is-embedded")} aria-label="Memory">
        <div className="agents-empty">
          <EmptyState icon={<Brain size={20} />} title="Add a project first">
            Memory is kept for each project and for you. Add a project from the threads list.
          </EmptyState>
        </div>
      </Wrap>
    )

  const counts = memory?.status?.counts
  const totalCount = counts === undefined ? undefined : counts.project + counts.person
  const curatedCount =
    counts === undefined
      ? undefined
      : counts.curatedProject !== undefined && counts.curatedPerson !== undefined
        ? counts.curatedProject + counts.curatedPerson
        : totalCount
  const externalCount = (memory?.memories ?? []).filter((item) => item.scope === "external").length
  const sources = memory?.sources ?? []

  if (embedded) {
    const embeddedTab: "memories" | "sources" = selected.kind === "scope" ? "memories" : "sources"
    const activeScope: DisplayScope = selected.kind === "scope" && selected.scope === "person" ? "person" : "project"
    const activeSource = selected.kind === "source" && selected.id.length > 0 ? sources.find((source) => source.id === selected.id) : undefined

    return (
      <div className="memory-embedded" aria-label="Memory">
        <div className="memory-embedded-head">
          <Tabs
            label="Memory section"
            value={embeddedTab}
            onChange={(next) => {
              if (next === "memories") setSelected({ kind: "scope", scope: activeScope })
              else setSelected({ kind: "source", id: "" })
            }}
            options={[
              { value: "memories", label: "Memories", ...(curatedCount === undefined ? {} : { count: curatedCount }) },
              { value: "sources", label: "Sources", count: sources.length },
            ]}
          />
        </div>
        {memory?.state === "error" && <p className="agents-note is-error">{memory.message}</p>}
        <div className="memory-embedded-body">
          {selected.kind === "scope" ? (
            <ScopeDetail
              key={`${projectId}:${activeScope}`}
              projectId={projectId}
              scope={activeScope}
              embedded
              projects={projects}
              onSelectScope={(next) => {
                if (next === "person") {
                  setSelected({ kind: "scope", scope: "person" })
                } else {
                  setProjectId(next)
                  onProjectChange?.(next)
                  setSelected({ kind: "scope", scope: "project" })
                }
              }}
              externalMemories={(memory?.memories ?? []).filter((item) => item.scope === "external")}
              now={now}
            />
          ) : selected.kind === "settings" ? (
            <SettingsDetail projectId={projectId} />
          ) : selected.kind === "add-source" ? (
            <AddSource
              projectId={projectId}
              onCancel={() => setSelected({ kind: "source", id: "" })}
              onAdded={(added) => setSelected(added === undefined ? { kind: "source", id: "" } : { kind: "source", id: added.id })}
            />
          ) : (
            <>
              <div className="memory-filters">
                <span className="form-hint">
                  {sources.length === 0 ? "No sources yet. A folder of notes, a repository's issues, or a feed can feed memory." : `${String(sources.length)} synced source${sources.length === 1 ? "" : "s"}.`}
                </span>
                <span className="agents-spacer" />
                <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setSelected({ kind: "add-source" })}>
                  Add source
                </Button>
              </div>
              {sources.length > 0 && (
                <ul className="memory-source-list">
                  {sources.map((source) => (
                    <li key={source.id}>
                      <button
                        type="button"
                        className={cx("memory-source-row", activeSource?.id === source.id && "is-active")}
                        onClick={() => setSelected({ kind: "source", id: activeSource?.id === source.id ? "" : source.id })}
                      >
                        <span className="memory-source-row-main">
                          {SOURCE_ICONS[source.kind]}
                          <span>{source.name}</span>
                        </span>
                        <span className={cx("memory-source-row-meta", source.lastSync?.ok === false && "tone-red")}>{sourceLine(source, now)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {activeSource !== undefined && (
                <SourceDetail key={activeSource.id} projectId={projectId} source={activeSource} now={now} onRemoved={() => setSelected({ kind: "source", id: "" })} />
              )}
            </>
          )}
        </div>
      </div>
    )
  }

  return (
    <Wrap className={cx("agents", embedded && "is-embedded")} aria-label="Memory">
      <nav className="agents-list" aria-label="Memory">
        <div className="agents-list-top" data-tauri-drag-region>
          <span className="agents-title">Memory</span>
        </div>
        <ProjectPicker
          projects={projects}
          value={projectId}
          onChange={(nextId) => {
            setProjectId(nextId)
            setSelected({ kind: "scope", scope: "project" })
          }}
        />
        <div className="agents-section">
          <span>Memories</span>
        </div>
        <button type="button" className={cx("agents-item", selected.kind === "scope" && selected.scope === "all" && "is-active")} onClick={() => setSelected({ kind: "scope", scope: "all" })}>
          <span className="agents-item-title">All memories</span>
          <span className="agents-item-meta">{totalCount === undefined ? "…" : `${String(totalCount)} total${counts?.pinned ? ` · ${String(counts.pinned)} pinned` : ""}`}</span>
        </button>
        {(["project", "person"] as const).map((scope) => (
          <button key={scope} type="button" className={cx("agents-item", selected.kind === "scope" && selected.scope === scope && "is-active")} onClick={() => setSelected({ kind: "scope", scope })}>
            <span className="agents-item-title">{scope === "project" ? "This project" : "All my projects"}</span>
            <span className="agents-item-meta">{counts === undefined ? "…" : `${String(counts[scope])} memor${counts[scope] === 1 ? "y" : "ies"}`}</span>
          </button>
        ))}
        {externalCount > 0 && (
          <button type="button" className={cx("agents-item", selected.kind === "scope" && selected.scope === "external" && "is-active")} onClick={() => setSelected({ kind: "scope", scope: "external" })}>
            <span className="agents-item-title">External / MCP</span>
            <span className="agents-item-meta">{`${String(externalCount)} memor${externalCount === 1 ? "y" : "ies"}`}</span>
          </button>
        )}
        <div className="agents-section">
          <span>Sources</span>
          <IconButton label="Add a source" size="sm" onClick={() => setSelected({ kind: "add-source" })}>
            <Plus size={14} />
          </IconButton>
        </div>
        {sources.length === 0 && <p className="agents-note">No sources. A folder of notes, a repository's issues, or a feed can feed memory.</p>}
        {sources.map((source) => (
          <button key={source.id} type="button" className={cx("agents-item", selected.kind === "source" && selected.id === source.id && "is-active")} onClick={() => setSelected({ kind: "source", id: source.id })}>
            <span className="agents-item-title">
              {SOURCE_ICONS[source.kind]}
              <span className="agents-item-text">{source.name}</span>
            </span>
            <span className={cx("agents-item-meta", source.lastSync?.ok === false && "tone-red")}>{sourceLine(source, now)}</span>
          </button>
        ))}
        <div className="agents-section">
          <span>Settings</span>
        </div>
        <button type="button" className={cx("agents-item", selected.kind === "settings" && "is-active")} onClick={() => setSelected({ kind: "settings" })}>
          <span className="agents-item-title">
            <Settings2 size={14} /> Where memory is kept
          </span>
          <span className={cx("agents-item-meta", memory?.status?.health.ok === false && "tone-red")}>
            {memory?.status === undefined ? "…" : memory.status.provider.kind === "local" ? `On this ${words.computer}` : (memory.status.provider.name ?? "Memory server")}
          </span>
        </button>
        {memory?.state === "error" && <p className="agents-note is-error">{memory.message}</p>}
      </nav>
      <section className="agents-detail">
        <div className="agents-detail-top" data-tauri-drag-region />
        {selected.kind === "scope" ? (
          <ScopeDetail key={`${projectId}:${selected.scope}`} projectId={projectId} scope={selected.scope} externalMemories={(memory?.memories ?? []).filter((item) => item.scope === "external")} now={now} />
        ) : selected.kind === "source" ? (
          <SourceDetail key={selected.id} projectId={projectId} source={sources.find((source) => source.id === selected.id)} now={now} onRemoved={() => setSelected({ kind: "scope", scope: "project" })} />
        ) : selected.kind === "add-source" ? (
          <AddSource projectId={projectId} onAdded={(added) => setSelected(added === undefined ? { kind: "scope", scope: "project" } : { kind: "source", id: added.id })} />
        ) : (
          <SettingsDetail projectId={projectId} />
        )}
      </section>
    </Wrap>
  )
}

function sourceLine(source: MemorySourceInfo, now: number): string {
  if (source.lastSync === undefined) return "Not synced yet"
  if (!source.lastSync.ok) return source.lastSync.error ?? "Sync failed"
  return `${String(source.entries)} entr${source.entries === 1 ? "y" : "ies"} · synced ${timeAgo(source.lastSync.at, now)}`
}

// ---------------------------------------------------------------------------------------------

function ScopeDetail({
  projectId,
  scope,
  externalMemories,
  now,
  embedded = false,
  projects,
  onSelectScope,
}: {
  readonly projectId: string
  readonly scope: DisplayScope
  readonly externalMemories: readonly MemoryInfo[]
  readonly now: number
  readonly embedded?: boolean
  readonly projects?: readonly { readonly id: string; readonly name: string }[]
  readonly onSelectScope?: (value: string) => void
}) {
  const byMeaning = useMemory((state) => state.byProject[projectId]?.status?.semantic !== undefined)
  const storeUpdated = useMemory((state) => state.byProject[projectId]?.memories)
  const [text, setText] = useState("")
  const [addScope, setAddScope] = useState<ScopeName>(scope === "person" ? "person" : "project")
  const [addPinned, setAddPinned] = useState(false)
  const [busyAdd, setBusyAdd] = useState(false)
  const [addError, setAddError] = useState<string>()

  const [mode, setMode] = useState<ViewMode>("browse")
  const [origin, setOrigin] = useState<OriginFilter>("curated")
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [includeThirdParty, setIncludeThirdParty] = useState(true)

  const [items, setItems] = useState<readonly MemoryInfo[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [recallHits, setRecallHits] = useState<readonly RecallHitInfo[]>([])
  const [recallFellBack, setRecallFellBack] = useState<string>()
  const [recalling, setRecalling] = useState(false)
  const [queryError, setQueryError] = useState<string>()

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query.trim()), 180)
    return () => clearTimeout(handle)
  }, [query])

  const queryScopes = useMemo<readonly ScopeName[] | undefined>(
    () => (scope === "project" ? ["project"] : scope === "person" ? ["person"] : scope === "all" ? ["project", "person"] : undefined),
    [scope],
  )

  const fetchPage = useCallback(
    async (offset: number, append: boolean): Promise<void> => {
      if (scope === "external") return
      if (append) setLoadingMore(true)
      else setLoading(true)
      setQueryError(undefined)
      try {
        const page = await loadMemories(projectId, {
          ...(queryScopes === undefined ? {} : { scopes: queryScopes }),
          ...(debouncedQuery.length === 0 ? {} : { query: debouncedQuery }),
          ...(embedded
            ? origin === "pinned"
              ? { sourceKinds: CURATED_KINDS, pinned: true }
              : { sourceKinds: CURATED_KINDS }
            : origin === "curated"
              ? { sourceKinds: CURATED_KINDS }
              : origin === "sources"
                ? { sourceKinds: SYNCED_KINDS }
                : origin === "pinned"
                  ? { pinned: true }
                  : {}),
          limit: PAGE_SIZE,
          offset,
        })
        setItems((prev) => (append ? [...prev, ...page.memories] : page.memories))
        setTotal(page.total)
      } catch (cause) {
        setQueryError(toHostError(cause).message)
      } finally {
        setLoading(false)
        setLoadingMore(false)
      }
    },
    [projectId, scope, queryScopes, debouncedQuery, origin, embedded],
  )

  useEffect(() => {
    if (scope === "external" || mode !== "browse") return
    void fetchPage(0, false)
  }, [scope, mode, fetchPage, storeUpdated])

  useEffect(() => {
    if (scope === "external" || mode !== "recall") return
    if (debouncedQuery.length === 0) {
      setRecallHits([])
      setRecallFellBack(undefined)
      setQueryError(undefined)
      return
    }
    let cancelled = false
    setRecalling(true)
    setQueryError(undefined)
    void testRecall(projectId, debouncedQuery, queryScopes, includeThirdParty, 10)
      .then((result) => {
        if (cancelled) return
        setRecallHits(result.hits)
        setRecallFellBack(result.fellBack)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setQueryError(toHostError(cause).message)
      })
      .finally(() => {
        if (!cancelled) setRecalling(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, scope, mode, debouncedQuery, queryScopes, includeThirdParty])

  const shownExternal = useMemo(() => {
    const words = debouncedQuery.toLowerCase().split(/\s+/).filter(Boolean)
    return words.length === 0 ? externalMemories : externalMemories.filter((item) => words.every((word) => item.text.toLowerCase().includes(word)))
  }, [externalMemories, debouncedQuery])

  const writable = scope !== "external"

  const add = async (): Promise<void> => {
    if (!writable || text.trim().length === 0) return
    setBusyAdd(true)
    setAddError(undefined)
    try {
      const targetScope: ScopeName = scope === "all" ? addScope : scope
      await addMemory(projectId, targetScope, text.trim(), "manual", addPinned)
      setText("")
      setAddPinned(false)
    } catch (cause) {
      setAddError(toHostError(cause).message)
    } finally {
      setBusyAdd(false)
    }
  }

  const title = scope === "all" ? "All memories" : scope === "project" ? "This project" : scope === "person" ? "All my projects" : "External / MCP"
  const subtitle =
    scope === "all"
      ? "Every memory in this project and across your projects."
      : scope === "project"
        ? "Facts about this repository: decisions, conventions, commands, where things live."
        : scope === "person"
          ? "How you like to work, recalled in every project."
          : "Read-only entries returned by your configured external memory server."

  const refreshAfterEdit = (): void => {
    if (mode === "browse") void fetchPage(0, false)
  }

  return (
    <div className="agents-body">
      <div className="form">
        {!embedded && (
          <header className="agents-run-head">
            <h1>{title}</h1>
            <p className="muted">{subtitle}</p>
          </header>
        )}

        {writable && (
          <div className={cx("memory-quick-add", embedded && "is-slim")}>
            <div className="memory-quick-add-row">
              <input
                type="text"
                className="memory-quick-add-input"
                maxLength={4_000}
                value={text}
                aria-label="Remember a fact"
                placeholder={addScope === "project" ? "Add a project fact… e.g. Releases are cut from main on Tuesdays." : "Add a personal preference… e.g. I prefer small pull requests."}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault()
                    void add()
                  }
                }}
              />
              {!embedded && scope === "all" && (
                <Select value={addScope} label="Scope" onChange={(next) => setAddScope(next as ScopeName)}>
                  <option value="project">This project</option>
                  <option value="person">All my projects</option>
                </Select>
              )}
              {embedded && (
                <IconButton
                  size="sm"
                  label={addPinned ? "Pinned (always attached to every message)" : "Pin (always attached to every message)"}
                  aria-pressed={addPinned}
                  className={cx("memory-pin-btn", addPinned && "is-active")}
                  onClick={() => setAddPinned((prev) => !prev)}
                >
                  <Pin size={13} />
                </IconButton>
              )}
              <Button variant="primary" size="sm" icon={<Plus size={14} />} loading={busyAdd} disabled={text.trim().length === 0} onClick={() => void add()}>
                Add
              </Button>
            </div>
            {!embedded && (
              <div className="memory-quick-add-meta">
                <label className="memory-recall-toggle">
                  <input type="checkbox" checked={addPinned} onChange={(event) => setAddPinned(event.target.checked)} />
                  <Pin size={11} aria-hidden="true" />
                  <span>Pin (always attached to every message)</span>
                </label>
                <span className="agents-spacer" />
                <span>Otherwise recalled by words{byMeaning ? " or meaning" : ""}.</span>
              </div>
            )}
            {addError !== undefined && (
              <p className="form-warning" role="alert">
                <CircleAlert size={14} /> {addError}
              </p>
            )}
          </div>
        )}

        <div className="memory-toolbar">
          {embedded && projects !== undefined && onSelectScope !== undefined && (
            <Select label="Memory scope" value={scope === "person" ? "person" : projectId} onChange={onSelectScope}>
              <option value="person">All my projects</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </Select>
          )}
          <div className="search-field">
            <Search size={14} aria-hidden="true" />
            <input
              type="search"
              aria-label={mode === "recall" ? "Test recall query" : "Search memories"}
              placeholder={mode === "recall" ? "Type a sample message to test what gets recalled…" : "Search memories…"}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {query.length > 0 && (
              <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>
          {writable && (
            <div className="memory-segmented" role="tablist" aria-label="Memory mode">
              <button type="button" role="tab" aria-selected={mode === "browse"} className={cx("memory-seg-btn", mode === "browse" && "is-active")} onClick={() => setMode("browse")}>
                <Search size={12} aria-hidden="true" />
                Browse
              </button>
              <button type="button" role="tab" aria-selected={mode === "recall"} className={cx("memory-seg-btn", mode === "recall" && "is-active")} onClick={() => setMode("recall")}>
                <Sparkles size={12} aria-hidden="true" />
                Test recall
              </button>
            </div>
          )}
        </div>

        {writable && mode === "browse" && (
          <div className="memory-filters">
            {(embedded
              ? ([
                  ["curated", "All"],
                  ["pinned", "Pinned"],
                ] as const)
              : ([
                  ["curated", "Curated"],
                  ["pinned", "Pinned"],
                  ["sources", "Sources"],
                  ["all", "All"],
                ] as const)
            ).map(([value, label]) => (
              <button key={value} type="button" className={cx("memory-pill", origin === value && "is-active")} onClick={() => setOrigin(value)}>
                {value === "pinned" && <Pin size={11} aria-hidden="true" />}
                {label}
              </button>
            ))}
            <span className="agents-spacer" />
            <span className="form-hint">
              {loading && items.length === 0 ? "Loading…" : `${String(items.length)} of ${String(total)} shown`}
            </span>
          </div>
        )}

        {writable && mode === "recall" && (
          <div className="memory-filters">
            <label className="memory-recall-toggle">
              <input type="checkbox" checked={includeThirdParty} onChange={(event) => setIncludeThirdParty(event.target.checked)} />
              <span>Include third-party sources (GitHub / feeds)</span>
            </label>
            <span className="agents-spacer" />
            <span className="form-hint">{recalling ? "Running recall…" : debouncedQuery.length === 0 ? "Enter a message above" : `${String(recallHits.length)} hit${recallHits.length === 1 ? "" : "s"}`}</span>
          </div>
        )}

        {recallFellBack !== undefined && (
          <p className="form-warning" role="status">
            <CircleAlert size={14} /> Fell back to local recall: {recallFellBack}
          </p>
        )}
        {queryError !== undefined && (
          <p className="form-warning" role="alert">
            <CircleAlert size={14} /> {queryError}
          </p>
        )}

        {scope === "external" ? (
          shownExternal.length === 0 ? (
            <p className="form-hint">{debouncedQuery.length > 0 ? "Nothing matches." : "No external memories returned."}</p>
          ) : (
            <ul className="memory-list">
              {shownExternal.map((item) => (
                <MemoryRow key={item.id} projectId={projectId} item={item} now={now} onChanged={refreshAfterEdit} />
              ))}
            </ul>
          )
        ) : mode === "recall" ? (
          recalling ? (
            <p className="form-hint" role="status">
              <Spinner size={12} /> Testing recall…
            </p>
          ) : debouncedQuery.length === 0 ? (
            <p className="form-hint">Runs the real engine recall pipeline (keyword + meaning if enabled) and shows what would attach to a message.</p>
          ) : recallHits.length === 0 ? (
            <p className="form-hint">No memories clear the recall floor for this query.</p>
          ) : (
            <ul className="memory-list">
              {recallHits.map((hit) => (
                <MemoryRow key={hit.id} projectId={projectId} item={hit} recallHit={hit} now={now} onChanged={refreshAfterEdit} />
              ))}
            </ul>
          )
        ) : loading && items.length === 0 ? (
          <p className="form-hint" role="status">
            <Spinner size={12} /> Reading memory…
          </p>
        ) : items.length === 0 ? (
          <p className="form-hint">{debouncedQuery.length > 0 ? "Nothing matches." : origin === "pinned" ? "No pinned memories yet. Pin a standing rule to attach it to every message." : origin === "sources" ? "No synced source entries in this scope." : "Nothing remembered yet."}</p>
        ) : (
          <>
            <ul className="memory-list">
              {items.map((item) => (
                <MemoryRow key={item.id} projectId={projectId} item={item} now={now} onChanged={refreshAfterEdit} />
              ))}
            </ul>
            {items.length < total && (
              <div className="memory-footer">
                <span className="form-hint">
                  Showing {String(items.length)} of {String(total)}
                </span>
                <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void fetchPage(items.length, true)}>
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

function MemoryRow({
  projectId,
  item,
  recallHit,
  now,
  onChanged,
}: {
  readonly projectId: string
  readonly item: MemoryInfo
  readonly recallHit?: RecallHitInfo
  readonly now: number
  readonly onChanged?: () => void
}) {
  const [editing, setEditing] = useState<string>()
  const fromSource = item.source.kind === "folder" || item.source.kind === "github" || item.source.kind === "feed"
  const isThirdParty = item.source.kind === "github" || item.source.kind === "feed"
  const isPinned = item.pinned === true

  const save = async (): Promise<void> => {
    if (editing === undefined) return
    try {
      await updateMemory(projectId, item.id, editing)
      setEditing(undefined)
      onChanged?.()
    } catch (cause) {
      toast("error", toHostError(cause).message)
    }
  }

  const flipPin = async (): Promise<void> => {
    try {
      await togglePin(projectId, item.id, !isPinned)
      onChanged?.()
    } catch (cause) {
      toast("error", toHostError(cause).message)
    }
  }

  return (
    <li className="memory-item">
      {editing === undefined ? (
        <div className="memory-item-row">
          <div className="memory-item-main">
            <p className="memory-text">{item.text}</p>
            <div className="memory-meta">
              {isPinned && (
                <span className="memory-badge is-pinned">
                  <Pin size={10} aria-hidden="true" /> Pinned
                </span>
              )}
              {recallHit !== undefined && (
                <>
                  <span className="memory-badge">{Math.round(recallHit.score * 100)}%</span>
                  {recallHit.match !== undefined && <span className="memory-badge">{recallHit.match}</span>}
                  <span className={cx("memory-badge", recallHit.wouldAttach ? "is-good" : "is-warn")}>
                    {recallHit.wouldAttach ? "Would attach" : isThirdParty ? "On-demand only" : "Below top 3"}
                  </span>
                </>
              )}
              <span className="muted">
                {memoryLabel(item)}
                {item.source.kind === "suggested" ? " · suggested" : ""} · {timeAgo(item.updatedAt, now)}
              </span>
            </div>
          </div>
          <div className="memory-item-actions">
            {item.scope !== "external" && !isThirdParty && (
              <IconButton size="sm" label={isPinned ? "Unpin" : "Pin"} className={cx("memory-pin-toggle", isPinned && "is-active")} onClick={() => void flipPin()}>
                <Pin size={13} />
              </IconButton>
            )}
            {!fromSource && item.scope !== "external" && (
              <IconButton size="sm" label="Edit" onClick={() => setEditing(item.text)}>
                <Pencil size={13} />
              </IconButton>
            )}
            <IconButton
              size="sm"
              label="Forget"
              onClick={() =>
                confirmAction({
                  title: "Forget this memory?",
                  body: item.text,
                  confirm: "Forget",
                  danger: true,
                  onConfirm: () =>
                    void forgetMemory(projectId, item.id)
                      .then(() => onChanged?.())
                      .catch((cause: unknown) => toast("error", toHostError(cause).message)),
                })
              }
            >
              <Trash2 size={13} />
            </IconButton>
          </div>
        </div>
      ) : (
        <div className="memory-item-edit">
          <textarea className="textarea" rows={3} maxLength={4_000} value={editing} aria-label="Memory" onChange={(event) => setEditing(event.target.value)} />
          <div className="memory-meta">
            <span className="agents-spacer" />
            <Button size="sm" onClick={() => setEditing(undefined)}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" disabled={editing.trim().length === 0} onClick={() => void save()}>
              Save
            </Button>
          </div>
        </div>
      )}
    </li>
  )
}

// ---------------------------------------------------------------------------------------------

function SourceDetail({ projectId, source, now, onRemoved }: { readonly projectId: string; readonly source: MemorySourceInfo | undefined; readonly now: number; readonly onRemoved: () => void }) {
  const syncing = useMemory((state) => (source === undefined ? false : state.syncing[source.id] === true))
  const [entries, setEntries] = useState<readonly MemoryInfo[]>()
  const [total, setTotal] = useState(0)
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [loadingMore, setLoadingMore] = useState(false)

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query.trim()), 180)
    return () => clearTimeout(handle)
  }, [query])

  const loadPage = useCallback(
    async (offset: number, append: boolean): Promise<void> => {
      if (source === undefined) return
      if (append) setLoadingMore(true)
      try {
        const page = await sourceEntries(projectId, source.id, { ...(debouncedQuery.length === 0 ? {} : { query: debouncedQuery }), limit: SOURCE_PAGE_SIZE, offset })
        setEntries((prev) => (append && prev !== undefined ? [...prev, ...page.memories] : page.memories))
        setTotal(page.total)
      } catch {
        if (!append) setEntries([])
      } finally {
        setLoadingMore(false)
      }
    },
    [projectId, source?.id, debouncedQuery],
  )

  useEffect(() => {
    void loadPage(0, false)
  }, [loadPage, source?.lastSync?.at])

  const grouped = useMemo(() => {
    const groups = new Map<string, MemoryInfo[]>()
    for (const item of entries ?? []) {
      const ref = item.source.ref ?? source?.name ?? "Entry"
      const list = groups.get(ref) ?? []
      list.push(item)
      groups.set(ref, list)
    }
    return [...groups.entries()]
  }, [entries, source?.name])

  if (source === undefined) return null
  const isThirdParty = source.kind === "github" || source.kind === "feed"

  return (
    <div className="agents-body">
      <div className="form">
        <header className="agents-run-head">
          <div className="agents-run-title">
            {SOURCE_ICONS[source.kind]}
            <h1>{source.name}</h1>
            <span className={cx("memory-badge", isThirdParty ? "is-warn" : "is-good")}>
              {isThirdParty ? "Third-party · on-demand only" : "Auto-recalled on messages"}
            </span>
          </div>
          <p className="muted">
            <span className="mono">{source.target}</span> · {source.scope === "project" ? "this project" : "all my projects"}
          </p>
          <p className={cx("muted", source.lastSync?.ok === false && "tone-red")}>
            {sourceLine(source, now)}
            {source.lastSync?.ok === true && ` (${String(source.lastSync.added)} added, ${String(source.lastSync.removed)} removed, ${String(source.lastSync.kept)} unchanged)`}
          </p>
        </header>
        <div className="agents-row">
          <Button variant="secondary" icon={<RefreshCw size={14} />} loading={syncing} onClick={() => void syncSource(projectId, source.id).catch((cause: unknown) => toast("error", toHostError(cause).message))}>
            Sync now
          </Button>
          <span className="form-hint">Synced every hour while Runrail is open.</span>
          <span className="agents-spacer" />
          <Button
            icon={<Trash2 size={14} />}
            onClick={() =>
              confirmAction({
                title: `Remove ${source.name}?`,
                body: `Its ${String(source.entries)} entr${source.entries === 1 ? "y is" : "ies are"} forgotten. The ${source.kind === "folder" ? "files" : source.kind === "github" ? "issues" : "feed"} stay as they are.`,
                confirm: "Remove",
                danger: true,
                onConfirm: () => void removeSource(projectId, source.id).then(onRemoved),
              })
            }
          >
            Remove
          </Button>
        </div>

        <div className="memory-source-toolbar">
          <div className="search-field">
            <Search size={14} aria-hidden="true" />
            <input type="search" aria-label="Search source entries" placeholder={`Search inside ${source.name}…`} value={query} onChange={(event) => setQuery(event.target.value)} />
            {query.length > 0 && (
              <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>
          {entries !== undefined && <span className="form-hint">{`${String(entries.length)} of ${String(total)}`}</span>}
        </div>

        {entries === undefined ? (
          <p className="form-hint" role="status">
            <Spinner size={12} /> Reading entries…
          </p>
        ) : entries.length === 0 ? (
          <p className="form-hint">{debouncedQuery.length > 0 ? "No entries match." : "No entries synced yet."}</p>
        ) : (
          <>
            {grouped.map(([ref, group]) => (
              <div key={ref} className="memory-ref-group">
                <div className="memory-ref-head">
                  <FileText size={12} aria-hidden="true" />
                  <span className="mono">{ref}</span>
                  {group.length > 1 && <span className="muted">({String(group.length)} chunks)</span>}
                </div>
                <ul className="memory-list">
                  {group.map((item) => (
                    <li key={item.id} className="memory-item">
                      <p className="memory-text is-clamped">{item.text}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {entries.length < total && (
              <div className="memory-footer">
                <span className="form-hint">
                  Showing {String(entries.length)} of {String(total)}
                </span>
                <Button size="sm" variant="secondary" loading={loadingMore} onClick={() => void loadPage(entries.length, true)}>
                  Load more
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

const TARGET_HINTS = {
  folder: { label: "Folder", placeholder: "/Users/me/notes", hint: "Notes only (.md, .txt, .rst and the like). Hidden files, dependency folders and credential files are never read." },
  github: { label: "Repository", placeholder: "owner/name", hint: "Read through your GitHub CLI (gh); the newest 100 issues, then those that change." },
  feed: { label: "Feed URL", placeholder: "https://example.com/feed.xml", hint: "An RSS or Atom feed; its newest 100 items." },
} as const

function AddSource({ projectId, onAdded, onCancel }: { readonly projectId: string; readonly onAdded: (source: MemorySourceInfo | undefined) => void; readonly onCancel?: () => void }) {
  const words = useWords()
  const [kind, setKind] = useState<MemorySourceInfo["kind"]>("folder")
  const [target, setTarget] = useState("")
  const [scope, setScope] = useState<ScopeName>("project")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const hint = TARGET_HINTS[kind]
  const add = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const added = await addSource(projectId, { kind, scope, target: target.trim() })
      onAdded(added)
    } catch (cause) {
      setError(toHostError(cause).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="agents-body">
      <div className="form">
        <header className="agents-run-head">
          <h1>Add a source</h1>
          <p className="muted">Runrail reads it into memory on this {words.computer} and keeps it up to date.</p>
        </header>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Kind</span>
            <Select value={kind} onChange={(next) => setKind(next as MemorySourceInfo["kind"])}>
              <option value="folder">A folder of notes</option>
              <option value="github">GitHub issues</option>
              <option value="feed">A feed</option>
            </Select>
          </label>
          <label className="field">
            <span className="field-label">For</span>
            <Select value={scope} onChange={(next) => setScope(next as ScopeName)}>
              <option value="project">This project</option>
              <option value="person">All my projects</option>
            </Select>
          </label>
        </div>
        <label className="field">
          <span className="field-label">{hint.label}</span>
          <div className="agents-row">
            <input className="input mono grow" value={target} spellCheck={false} placeholder={hint.placeholder} onChange={(event) => setTarget(event.target.value)} />
            {kind === "folder" && (
              <Button
                size="sm"
                icon={<FolderOpen size={14} />}
                onClick={() =>
                  void getHost()
                    .workspacePick()
                    .then((picked) => picked !== null && setTarget(picked.path))
                }
              >
                Choose…
              </Button>
            )}
          </div>
          <span className="form-hint">{hint.hint}</span>
        </label>
        {error !== undefined && (
          <p className="form-warning" role="alert">
            <CircleAlert size={14} /> {error}
          </p>
        )}
        <div className="agents-row">
          <span className="agents-spacer" />
          {onCancel !== undefined && (
            <Button disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          )}
          <Button variant="primary" loading={busy} disabled={target.trim().length === 0} onClick={() => void add()}>
            Add and sync
          </Button>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------

type ProviderChoice = "local" | "server-memory" | "custom"

function SettingsDetail({ projectId }: { readonly projectId: string }) {
  const words = useWords()
  const status = useMemory((state) => state.byProject[projectId]?.status)
  const [settings, setSettings] = useState<MemorySettings>()
  const [choice, setChoice] = useState<ProviderChoice>("local")
  const [custom, setCustom] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    void readSettings(projectId).then((value) => {
      setSettings(value)
      const provider = value?.provider
      if (provider === undefined || provider === "local") setChoice("local")
      else if (provider.command === "npx" && provider.args?.includes("@modelcontextprotocol/server-memory") === true) setChoice("server-memory")
      else {
        setChoice("custom")
        setCustom(JSON.stringify(provider, null, 2))
      }
    })
  }, [projectId])

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      let provider: "local" | "server-memory" | Record<string, unknown> = choice === "custom" ? {} : choice
      if (choice === "custom") {
        try {
          provider = JSON.parse(custom) as Record<string, unknown>
        } catch {
          throw new Error("The server's settings are not valid JSON.")
        }
      }
      await saveSettings(projectId, provider)
      setSettings(await readSettings(projectId))
      toast("success", "Memory settings saved")
    } catch (cause) {
      setError(toHostError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="agents-body">
      <div className="form">
        <header className="agents-run-head">
          <h1>Where memory is kept</h1>
          {status !== undefined && (
            <p className={cx("muted", !status.health.ok && "tone-red")}>
              {status.provider.kind === "local" ? `On this ${words.computer}` : (status.provider.name ?? "Memory server")}: {status.health.ok ? (status.health.detail ?? "working") : (status.health.detail ?? "not answering")}
            </p>
          )}
        </header>
        <fieldset className="memory-choices">
          <label className="memory-choice">
            <input type="radio" name="memory-provider" checked={choice === "local"} onChange={() => setChoice("local")} />
            <span>
              <strong>On this {words.computer}</strong>
              <span className="form-hint">In ~/.runrail/memory. Nothing leaves this machine.</span>
            </span>
          </label>
          <label className="memory-choice">
            <input type="radio" name="memory-provider" checked={choice === "server-memory"} onChange={() => setChoice("server-memory")} />
            <span>
              <strong>MCP memory server</strong>
              <span className="form-hint">
                The official knowledge-graph server, started with <span className="mono">npx -y @modelcontextprotocol/server-memory</span>. Sources stay on this {words.computer}.
              </span>
            </span>
          </label>
          <label className="memory-choice">
            <input type="radio" name="memory-provider" checked={choice === "custom"} onChange={() => setChoice("custom")} />
            <span>
              <strong>Another MCP server</strong>
              <span className="form-hint">
                Its command or URL, and which of its tools recall, add, forget and list. Manage shared servers in{" "}
                <button type="button" className="link-button" onClick={() => set({ settings: "mcp" })}>
                  Settings → Connectors &amp; MCP
                </button>
                .
              </span>
            </span>
          </label>
        </fieldset>
        {choice === "custom" && (
          <textarea
            className="textarea mono"
            rows={10}
            spellCheck={false}
            aria-label="Server settings"
            value={custom}
            placeholder={
              '{\n  "name": "My memory",\n  "command": "my-memory-server",\n  "inherit": ["MY_MEMORY_TOKEN"],\n  "mapping": {\n    "recall": { "tool": "search", "args": { "query": "{query}", "limit": "{limit}" } },\n    "add": { "tool": "add", "args": { "text": "{text}" } }\n  }\n}'
            }
            onChange={(event) => setCustom(event.target.value)}
          />
        )}
        {choice !== "local" && <p className="form-hint">If the server does not answer, recall uses local memory and the message says so.</p>}
        {error !== undefined && (
          <p className="form-warning" role="alert">
            <CircleAlert size={14} /> {error}
          </p>
        )}
        <div className="agents-row">
          <span className="agents-spacer" />
          <Button variant="primary" loading={busy} disabled={settings === undefined} onClick={() => void save()}>
            Save
          </Button>
        </div>
        <RecallByMeaning projectId={projectId} {...(settings?.embeddings === undefined ? {} : { choice: settings.embeddings })} onChanged={() => void readSettings(projectId).then(setSettings)} />
      </div>
    </div>
  )
}

const SEPARATOR = "\u0000"
const STATUS_EVERY_MS = 3_000

/**
 * Recall by meaning: an embedding model from the person's own connections. Off until one is
 * picked, because memories and messages then go to that provider to be compared.
 */
function RecallByMeaning({ projectId, choice, onChanged }: { readonly projectId: string; readonly choice?: { readonly connectionId: string; readonly model: string }; readonly onChanged: () => void }) {
  const words = useWords()
  const catalog = useCatalog(projectId)
  const semantic = useMemory((state) => state.byProject[projectId]?.status?.semantic)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const groups = catalog.connections.map((connection) => ({ connection, models: catalog.embeddingModels.filter((model) => model.connectionId === connection.id) })).filter((group) => group.models.length > 0)
  const value = choice === undefined ? "" : `${choice.connectionId}${SEPARATOR}${choice.model}`
  // A pick whose connection is off, or whose list did not load this time, still shows as picked.
  const listed = choice === undefined || catalog.embeddingModels.some((model) => model.connectionId === choice.connectionId && model.id === choice.model)
  const owner = choice === undefined ? undefined : catalog.connections.find((connection) => connection.id === choice.connectionId)
  const onThisMachine = owner?.baseUrl !== undefined && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(owner.baseUrl)
  const waiting = semantic !== undefined && semantic.pending > 0 && semantic.problem === undefined

  useEffect(() => {
    if (!waiting) return
    const timer = setInterval(() => void refreshMemoryStatus(projectId), STATUS_EVERY_MS)
    return () => clearInterval(timer)
  }, [projectId, waiting])

  const pick = (next: string): void => {
    const [connectionId, model] = next.split(SEPARATOR)
    setBusy(true)
    setError(undefined)
    void setEmbeddingModel(projectId, connectionId === undefined || model === undefined || next.length === 0 ? undefined : { connectionId, model })
      .then(onChanged, (caught: unknown) => setError(toHostError(caught).message))
      .finally(() => setBusy(false))
  }

  const hint =
    choice === undefined
      ? groups.length === 0
        ? "None of your providers lists an embedding model. Add one that does, such as OpenAI, or a local Ollama with an embedding model, and it shows here."
        : "Off: a memory is recalled only when a message shares its words."
      : onThisMachine
        ? `Memories and messages are compared by meaning with ${owner?.label ?? "this provider"}, which runs on this ${words.computer}.`
        : `Memories, and each message you send, also go to ${owner?.label ?? "this provider"} to be compared by meaning. Each request is billed to that provider.`

  return (
    <div className="memory-meaning" data-setting="recall-by-meaning">
      <div className="setting-row">
        <div className="setting-text">
          <div className="setting-label">Recall by meaning</div>
          <div className="setting-hint">{hint}</div>
        </div>
        <div className="setting-control">
          <Select label="Embedding model" value={value} disabled={busy || (groups.length === 0 && choice === undefined)} onChange={pick}>
            <option value="">Off</option>
            {!listed && choice !== undefined && <option value={value}>{`${choice.model} · ${owner?.label ?? choice.connectionId}`}</option>}
            {groups.map((group) => (
              <optgroup key={group.connection.id} label={group.connection.label}>
                {group.models.map((model) => (
                  <option key={model.id} value={`${group.connection.id}${SEPARATOR}${model.id}`}>
                    {model.name ?? model.id}
                  </option>
                ))}
              </optgroup>
            ))}
          </Select>
        </div>
      </div>
      {semantic !== undefined && (
        <p className={cx("form-hint", semantic.problem !== undefined && "tone-red")}>
          {semantic.problem !== undefined
            ? `${semantic.problem} Recall uses words until it answers again.`
            : semantic.pending > 0
              ? `Reading memories: ${String(semantic.indexed)} of ${String(semantic.indexed + semantic.pending)} ready.`
              : `All ${String(semantic.indexed)} memor${semantic.indexed === 1 ? "y is" : "ies are"} ready.`}
        </p>
      )}
      {error !== undefined && (
        <p className="form-warning" role="alert">
          <CircleAlert size={14} /> {error}
        </p>
      )}
    </div>
  )
}

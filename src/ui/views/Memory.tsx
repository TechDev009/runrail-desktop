import { Brain, CircleAlert, Pencil, Pin, Plus, Search, Settings2, Sparkles, Trash2, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { confirmAction } from "../../app/actions"
import { useCatalog } from "../../app/catalog"
import {
  addMemory,
  forgetMemory,
  loadMemories,
  loadMemory,
  memoryLabel,
  readSettings,
  refreshMemoryStatus,
  saveSettings,
  setEmbeddingModel,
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
import { toHostError } from "../../host"
import { timeAgo } from "../../lib/format"
import type { MemoryInfo, MemorySettings, RecallHitInfo } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Select, Spinner, Tabs, Toggle, useTicker } from "../common"
import { ProjectPicker } from "./ProjectPicker"

/**
 * Memory: facts Runrail remembers per project and across all projects, plus recall settings.
 */

type DisplayScope = "all" | ScopeName | "external"
type SettingsTab = "project" | "person" | "settings"
type Selected = { readonly kind: "scope"; readonly scope: DisplayScope } | { readonly kind: "settings" }

const CURATED_KINDS: readonly SourceKind[] = ["manual", "suggested"]
const PAGE_SIZE = 50

/** Memory section rendered inside Settings → Memory. */
export function MemorySettingsSection() {
  const prefs = useApp((state) => state.prefs)
  const projects = useApp((state) => state.projects)
  const words = useWords()
  const [projectId, setProjectId] = useState(() => activeProject()?.id ?? projects[0]?.id)
  const [tab, setTab] = useState<SettingsTab>("project")
  const [addOpen, setAddOpen] = useState(false)
  const [query, setQuery] = useState("")
  const { servers } = useMcpServers()
  const [settings, setSettings] = useState<MemorySettings>()
  const [savingProvider, setSavingProvider] = useState(false)
  const memory = useMemory((state) => (projectId === undefined ? undefined : state.byProject[projectId]))
  const now = useTicker(true, 30_000)

  useEffect(() => {
    if (projectId === undefined) return
    void loadMemory(projectId)
    void readSettings(projectId).then(setSettings)
  }, [projectId])

  const counts = memory?.status?.counts
  const projectCount = counts === undefined ? undefined : (counts.curatedProject ?? counts.project)
  const personCount = counts === undefined ? undefined : (counts.curatedPerson ?? counts.person)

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
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Memory</h2>
        </div>
        {tab !== "settings" && projectId !== undefined && (
          <div className="settings-head-actions">
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              onClick={() => setAddOpen(true)}
            >
              Add memory
            </Button>
          </div>
        )}
      </div>
      <p className="settings-lead">Facts Runrail remembers per project and across all your projects.</p>

      <Tabs
        label="Memory sections"
        value={tab}
        onChange={(next) => {
          setTab(next)
          setAddOpen(false)
        }}
        options={[
          { value: "project", label: "Project", ...(projectCount === undefined ? {} : { count: projectCount }) },
          { value: "person", label: "Global", ...(personCount === undefined ? {} : { count: personCount }) },
          { value: "settings", label: "Settings" },
        ]}
      />

      {projectId === undefined ? (
        <div className="agents-empty">
          <EmptyState icon={<Brain size={20} />} title="Add a project first">
            Memory is kept for each project and across all your projects. Add a project from the threads list.
          </EmptyState>
        </div>
      ) : tab === "settings" ? (
        <div className="memory-settings-tab">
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
          <TestRecallPanel projectId={projectId} now={now} />
        </div>
      ) : (
        <div className="memory-tab-body">
          {memory?.state === "error" && <p className="agents-note is-error">{memory.message}</p>}
          {addOpen && (
            <QuickAddMemory
              projectId={projectId}
              scope={tab}
              onAdded={() => setAddOpen(false)}
              onCancel={() => setAddOpen(false)}
            />
          )}
          <div className="memory-search-row">
            {tab === "project" && projects.length > 1 && (
              <Select label="Project" value={projectId} onChange={setProjectId}>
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
                aria-label="Search memories"
                placeholder={tab === "project" ? "Search project memories…" : "Search global memories…"}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
              {query.length > 0 && (
                <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
          <GroupedMemoryList
            key={`${projectId}:${tab}`}
            projectId={projectId}
            scopes={[tab]}
            query={query}
            now={now}
            emptyText={tab === "project" ? "Nothing remembered for this project yet." : "Nothing remembered globally yet."}
          />
        </div>
      )}
    </div>
  )
}

export function MemoryView({
  projectId: wantedProjectId,
  scope: wantedScope,
  embedded = false,
}: {
  readonly projectId?: string | undefined
  readonly scope?: DisplayScope | undefined
  readonly embedded?: boolean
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
  const projectCount = counts === undefined ? undefined : (counts.curatedProject ?? counts.project)
  const personCount = counts === undefined ? undefined : (counts.curatedPerson ?? counts.person)
  const totalCount = projectCount === undefined || personCount === undefined ? undefined : projectCount + personCount
  const externalCount = (memory?.memories ?? []).filter((item) => item.scope === "external").length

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
        {(["project", "person"] as const).map((scope) => {
          const count = scope === "project" ? projectCount : personCount
          return (
            <button key={scope} type="button" className={cx("agents-item", selected.kind === "scope" && selected.scope === scope && "is-active")} onClick={() => setSelected({ kind: "scope", scope })}>
              <span className="agents-item-title">{scope === "project" ? "This project" : "All my projects"}</span>
              <span className="agents-item-meta">{count === undefined ? "…" : `${String(count)} memor${count === 1 ? "y" : "ies"}`}</span>
            </button>
          )
        })}
        {externalCount > 0 && (
          <button type="button" className={cx("agents-item", selected.kind === "scope" && selected.scope === "external" && "is-active")} onClick={() => setSelected({ kind: "scope", scope: "external" })}>
            <span className="agents-item-title">External / MCP</span>
            <span className="agents-item-meta">{`${String(externalCount)} memor${externalCount === 1 ? "y" : "ies"}`}</span>
          </button>
        )}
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
        ) : (
          <SettingsDetail projectId={projectId} now={now} />
        )}
      </section>
    </Wrap>
  )
}

// ---------------------------------------------------------------------------------------------

function QuickAddMemory({
  projectId,
  scope,
  onAdded,
  onCancel,
}: {
  readonly projectId: string
  readonly scope: ScopeName
  readonly onAdded?: () => void
  readonly onCancel?: () => void
}) {
  const [text, setText] = useState("")
  const [pinned, setPinned] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  const submit = async (): Promise<void> => {
    if (text.trim().length === 0) return
    setBusy(true)
    setError(undefined)
    try {
      await addMemory(projectId, scope, text.trim(), "manual", pinned)
      setText("")
      setPinned(false)
      onAdded?.()
    } catch (cause) {
      setError(toHostError(cause).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="memory-quick-add">
      <div className="memory-quick-add-row">
        <input
          ref={inputRef}
          type="text"
          className="memory-quick-add-input"
          maxLength={4_000}
          value={text}
          aria-label="Remember a fact"
          placeholder={scope === "project" ? "Add a project fact… e.g. Releases are cut from main on Tuesdays." : "Add a global preference… e.g. I prefer small pull requests."}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault()
              void submit()
            } else if (event.key === "Escape" && onCancel !== undefined) {
              onCancel()
            }
          }}
        />
        <IconButton
          size="sm"
          label={pinned ? "Pinned (always attached to every message)" : "Pin (always attached to every message)"}
          aria-pressed={pinned}
          className={cx("memory-pin-btn", pinned && "is-active")}
          onClick={() => setPinned((prev) => !prev)}
        >
          <Pin size={13} />
        </IconButton>
      </div>
      <div className="memory-quick-add-meta">
        <span>{pinned ? "Pinned: always attached to every message." : "Recalled when a message shares its words or meaning."}</span>
        <span className="agents-spacer" />
        {onCancel !== undefined && (
          <Button size="sm" disabled={busy} onClick={onCancel}>
            Cancel
          </Button>
        )}
        <Button variant="primary" size="sm" loading={busy} disabled={text.trim().length === 0} onClick={() => void submit()}>
          Add
        </Button>
      </div>
      {error !== undefined && (
        <p className="form-warning" role="alert">
          <CircleAlert size={14} /> {error}
        </p>
      )}
    </div>
  )
}

function GroupedMemoryList({
  projectId,
  scopes,
  query,
  now,
  emptyText,
}: {
  readonly projectId: string
  readonly scopes: readonly ScopeName[]
  readonly query: string
  readonly now: number
  readonly emptyText: string
}) {
  const storeUpdated = useMemory((state) => state.byProject[projectId]?.memories)
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [items, setItems] = useState<readonly MemoryInfo[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [queryError, setQueryError] = useState<string>()

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query.trim()), 180)
    return () => clearTimeout(handle)
  }, [query])

  const fetchPage = useCallback(
    async (offset: number, append: boolean): Promise<void> => {
      if (append) setLoadingMore(true)
      else setLoading(true)
      setQueryError(undefined)
      try {
        const page = await loadMemories(projectId, {
          scopes,
          ...(debouncedQuery.length === 0 ? {} : { query: debouncedQuery }),
          sourceKinds: CURATED_KINDS,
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
    [projectId, scopes.join(","), debouncedQuery],
  )

  useEffect(() => {
    void fetchPage(0, false)
  }, [fetchPage, storeUpdated])

  const pinnedItems = useMemo(() => items.filter((item) => item.pinned === true), [items])
  const rememberedItems = useMemo(() => items.filter((item) => item.pinned !== true), [items])

  if (queryError !== undefined) {
    return (
      <p className="form-warning" role="alert">
        <CircleAlert size={14} /> {queryError}
      </p>
    )
  }

  if (loading && items.length === 0) {
    return (
      <p className="form-hint" role="status">
        <Spinner size={12} /> Reading memory…
      </p>
    )
  }

  if (items.length === 0) {
    return <p className="form-hint">{debouncedQuery.length > 0 ? "No memories match." : emptyText}</p>
  }

  return (
    <div className="memory-groups">
      {pinnedItems.length > 0 && (
        <section className="memory-group" aria-label="Pinned memories">
          <div className="memory-group-head">
            <Pin size={12} aria-hidden="true" />
            <span>Pinned</span>
            <span className="memory-group-count">{String(pinnedItems.length)}</span>
          </div>
          <ul className="memory-list">
            {pinnedItems.map((item) => (
              <MemoryRow key={item.id} projectId={projectId} item={item} now={now} onChanged={() => void fetchPage(0, false)} />
            ))}
          </ul>
        </section>
      )}
      {rememberedItems.length > 0 && (
        <section className="memory-group" aria-label="Remembered facts">
          <div className="memory-group-head">
            <span>Remembered</span>
            <span className="memory-group-count">{String(rememberedItems.length)}</span>
          </div>
          <ul className="memory-list">
            {rememberedItems.map((item) => (
              <MemoryRow key={item.id} projectId={projectId} item={item} now={now} onChanged={() => void fetchPage(0, false)} />
            ))}
          </ul>
        </section>
      )}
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
    </div>
  )
}

function ScopeDetail({
  projectId,
  scope,
  externalMemories,
  now,
}: {
  readonly projectId: string
  readonly scope: DisplayScope
  readonly externalMemories: readonly MemoryInfo[]
  readonly now: number
}) {
  const [query, setQuery] = useState("")
  const [addScope, setAddScope] = useState<ScopeName>(scope === "person" ? "person" : "project")
  const [addOpen, setAddOpen] = useState(false)

  const shownExternal = useMemo(() => {
    const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    return words.length === 0 ? externalMemories : externalMemories.filter((item) => words.every((word) => item.text.toLowerCase().includes(word)))
  }, [externalMemories, query])

  const writable = scope !== "external"
  const title = scope === "all" ? "All memories" : scope === "project" ? "This project" : scope === "person" ? "All my projects" : "External / MCP"
  const subtitle =
    scope === "all"
      ? "Every memory in this project and across your projects."
      : scope === "project"
        ? "Facts about this repository: decisions, conventions, commands, where things live."
        : scope === "person"
          ? "How you like to work, recalled in every project."
          : "Read-only entries returned by your configured external memory server."

  const queryScopes: readonly ScopeName[] = scope === "project" ? ["project"] : scope === "person" ? ["person"] : ["project", "person"]

  return (
    <div className="agents-body">
      <div className="form">
        <header className="agents-run-head">
          <div className="settings-head-row">
            <h1>{title}</h1>
            {writable && (
              <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setAddOpen(true)}>
                Add memory
              </Button>
            )}
          </div>
          <p className="muted">{subtitle}</p>
        </header>

        {writable && addOpen && (
          <div className="memory-tab-body">
            {scope === "all" && (
              <Select value={addScope} label="Scope" onChange={(next) => setAddScope(next as ScopeName)}>
                <option value="project">This project</option>
                <option value="person">All my projects</option>
              </Select>
            )}
            <QuickAddMemory projectId={projectId} scope={scope === "all" ? addScope : scope} onAdded={() => setAddOpen(false)} onCancel={() => setAddOpen(false)} />
          </div>
        )}

        <div className="search-field">
          <Search size={14} aria-hidden="true" />
          <input type="search" aria-label="Search memories" placeholder="Search memories…" value={query} onChange={(event) => setQuery(event.target.value)} />
          {query.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </div>

        {scope === "external" ? (
          shownExternal.length === 0 ? (
            <p className="form-hint">{query.trim().length > 0 ? "No memories match." : "No external memories returned."}</p>
          ) : (
            <ul className="memory-list">
              {shownExternal.map((item) => (
                <MemoryRow key={item.id} projectId={projectId} item={item} now={now} />
              ))}
            </ul>
          )
        ) : (
          <GroupedMemoryList projectId={projectId} scopes={queryScopes} query={query} now={now} emptyText="Nothing remembered yet." />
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
              {recallHit !== undefined && (
                <>
                  <span className="memory-badge">{Math.round(recallHit.score * 100)}%</span>
                  {recallHit.match !== undefined && <span className="memory-badge">{recallHit.match}</span>}
                  <span className={cx("memory-badge", recallHit.wouldAttach ? "is-good" : "is-warn")}>
                    {recallHit.wouldAttach ? "Would attach" : "Below top 3"}
                  </span>
                </>
              )}
              <span className="muted">
                {recallHit !== undefined ? `${memoryLabel(item)} · ` : ""}
                {item.source.kind === "suggested" ? "suggested · " : ""}
                {timeAgo(item.updatedAt, now)}
              </span>
            </div>
          </div>
          <div className="memory-item-actions">
            {item.scope !== "external" && (
              <IconButton size="sm" label={isPinned ? "Unpin" : "Pin"} className={cx("memory-pin-toggle", isPinned && "is-active")} onClick={() => void flipPin()}>
                <Pin size={13} />
              </IconButton>
            )}
            {item.scope !== "external" && (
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

function TestRecallPanel({ projectId, now }: { readonly projectId: string; readonly now: number }) {
  const [query, setQuery] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const [hits, setHits] = useState<readonly RecallHitInfo[]>([])
  const [fellBack, setFellBack] = useState<string>()
  const [recalling, setRecalling] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    const handle = setTimeout(() => setDebouncedQuery(query.trim()), 200)
    return () => clearTimeout(handle)
  }, [query])

  useEffect(() => {
    if (debouncedQuery.length === 0) {
      setHits([])
      setFellBack(undefined)
      setError(undefined)
      return
    }
    let cancelled = false
    setRecalling(true)
    setError(undefined)
    void testRecall(projectId, debouncedQuery, ["project", "person"], false, 10)
      .then((result) => {
        if (cancelled) return
        setHits(result.hits)
        setFellBack(result.fellBack)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setError(toHostError(cause).message)
      })
      .finally(() => {
        if (!cancelled) setRecalling(false)
      })
    return () => {
      cancelled = true
    }
  }, [projectId, debouncedQuery])

  return (
    <section className="memory-test-recall" data-setting="memory-test-recall">
      <div className="memory-test-recall-head">
        <div className="setting-label">
          <Sparkles size={13} aria-hidden="true" />
          <span>Test recall</span>
        </div>
        <div className="setting-hint">Type a sample message to see which pinned and matched memories would attach.</div>
      </div>
      <div className="search-field">
        <Search size={14} aria-hidden="true" />
        <input
          type="search"
          aria-label="Test recall query"
          placeholder="e.g. How do we cut a release?"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        {query.length > 0 && (
          <button type="button" className="search-clear" aria-label="Clear test query" onClick={() => setQuery("")}>
            <X size={12} />
          </button>
        )}
      </div>
      {fellBack !== undefined && (
        <p className="form-warning" role="status">
          <CircleAlert size={14} /> Fell back to local recall: {fellBack}
        </p>
      )}
      {error !== undefined && (
        <p className="form-warning" role="alert">
          <CircleAlert size={14} /> {error}
        </p>
      )}
      {recalling ? (
        <p className="form-hint" role="status">
          <Spinner size={12} /> Testing recall…
        </p>
      ) : debouncedQuery.length === 0 ? null : hits.length === 0 ? (
        <p className="form-hint">No memories clear the recall floor for this query.</p>
      ) : (
        <ul className="memory-list">
          {hits.map((hit) => (
            <MemoryRow key={hit.id} projectId={projectId} item={hit} recallHit={hit} now={now} />
          ))}
        </ul>
      )}
    </section>
  )
}

// ---------------------------------------------------------------------------------------------

type ProviderChoice = "local" | "server-memory" | "custom"

function SettingsDetail({ projectId, now }: { readonly projectId: string; readonly now: number }) {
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
                The official knowledge-graph server, started with <span className="mono">npx -y @modelcontextprotocol/server-memory</span>.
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
                  Settings → Connectors &amp; Extensions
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
        <TestRecallPanel projectId={projectId} now={now} />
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

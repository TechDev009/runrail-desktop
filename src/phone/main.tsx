import { StrictMode, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react"
import { createRoot } from "react-dom/client"
import "../styles/tokens.css"
import "../styles/phone.css"
import type { PhoneItem } from "../app/phone"
import type { Question } from "../protocol/schemas"
import { COMPUTER, httpTransport, isNativeShell, normalizeServerUrl, PhoneApiError, savedServerUrl, savedToken, saveServerUrl, saveToken, type PhoneTransport } from "./api"
import { DRAFTS_KEY, readPhoneDraft, updatePhoneDraft } from "./drafts"
import { Markdown } from "./markdown"
import { needsHomeScreen, pushSupported, subscribe, subscribed, unsubscribe } from "./push"
import { enqueueOutbox, listOutbox, readCached, removeOutbox, wipePhoneStorage, writeCached, type OutboxMessage } from "./storage"

/**
 * Runrail on a phone: full companion covering thread creation/rename/archive,
 * interactive questions, search/filters/grouping, cursor pagination, GFM Markdown,
 * expandable tool outputs/diffs, slash commands, voice dictation, SSE streaming
 * with adaptive polling fallback, and IndexedDB offline caching + send outbox.
 */

const PHONE_PROTOCOL_VERSION = 3
const CACHE_THREADS_KEY = "threads:index"

interface ProjectSummary {
  readonly id: string
  readonly name: string
  readonly machine?: string
}

interface ProjectsResponse {
  readonly protocolVersion?: number
  readonly projects: readonly ProjectSummary[]
  readonly defaultBackend?: string
  readonly defaultModel?: string
}

interface ThreadSummary {
  readonly id: string
  readonly projectId?: string
  readonly title: string
  readonly project: string
  readonly machine?: string
  readonly status: string
  readonly updatedAt: number
}

interface ThreadCounts {
  readonly all: number
  readonly waiting: number
  readonly running: number
  readonly failed: number
}

interface ThreadsResponse {
  readonly protocolVersion?: number
  readonly threads: readonly ThreadSummary[]
  readonly counts?: ThreadCounts
  readonly nextCursor?: string
}

interface ThreadView extends ThreadSummary {
  readonly protocolVersion?: number
  readonly items: readonly PhoneItem[]
  readonly hasMore?: boolean
  readonly nextBeforeKey?: string
}

interface ToolDetail {
  readonly key: string
  readonly title: string
  readonly status: string
  readonly path?: string
  readonly command?: string
  readonly output?: string
  readonly edits?: readonly { readonly oldText: string; readonly newText: string }[]
  readonly additions?: number
  readonly deletions?: number
}

interface FileChange {
  readonly path: string
  readonly additions: number
  readonly deletions: number
  readonly created: boolean
}

interface SlashCommand {
  readonly name: string
  readonly description: string
}

const LIST_POLL_MS = 5_000
const LIST_POLL_SSE_MS = 15_000
const THREAD_POLL_MS = 2_000
const THREAD_POLL_SSE_MS = 6_000
const SHARE_POLL_MS = 3_000
const STATUS_LABELS: Readonly<Record<string, string>> = { running: "Running", waiting: "Needs you", failed: "Failed", completed: "Done", stopped: "Stopped", idle: "Idle" }

function makeClientMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `ph-${crypto.randomUUID()}`
  return `ph-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function readDraft(threadId: string): string {
  try {
    return readPhoneDraft(localStorage.getItem(DRAFTS_KEY), threadId)
  } catch {
    // Private browsing may deny local storage; the composer can still open without a saved draft.
    return ""
  }
}

function writeDraft(threadId: string, text: string): void {
  try {
    localStorage.setItem(DRAFTS_KEY, updatePhoneDraft(localStorage.getItem(DRAFTS_KEY), threadId, text))
  } catch {
    // Ignore storage quota/private-mode errors.
  }
}

function clearAllDrafts(): void {
  try {
    localStorage.removeItem(DRAFTS_KEY)
  } catch {
    // Ignore storage errors.
  }
}

function ago(at: number): string {
  const minutes = Math.round((Date.now() - at) / 60_000)
  if (minutes < 1) return "now"
  if (minutes < 60) return `${String(minutes)} min`
  const hours = Math.round(minutes / 60)
  return hours < 24 ? `${String(hours)} h` : `${String(Math.round(hours / 24))} d`
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : "That did not work."
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine))
  useEffect(() => {
    const on = (): void => setOnline(true)
    const off = (): void => setOnline(false)
    window.addEventListener("online", on)
    window.addEventListener("offline", off)
    return () => {
      window.removeEventListener("online", on)
      window.removeEventListener("offline", off)
    }
  }, [])
  return online
}

/** Runs `poll` now and every `ms` while the page is visible; a hidden page asks nothing. */
function usePoll(poll: () => Promise<void>, ms: number): void {
  useEffect(() => {
    let timer: number | undefined
    let live = true
    const tick = async (): Promise<void> => {
      if (!live) return
      if (document.visibilityState === "visible") await poll()
      if (live) timer = window.setTimeout(() => void tick(), ms)
    }
    void tick()
    const wake = (): void => {
      if (document.visibilityState !== "visible") return
      window.clearTimeout(timer)
      void tick()
    }
    document.addEventListener("visibilitychange", wake)
    return () => {
      live = false
      window.clearTimeout(timer)
      document.removeEventListener("visibilitychange", wake)
    }
  }, [poll, ms])
}

function Pair({ transport, onPaired, note }: { readonly transport: PhoneTransport; readonly onPaired: (token: string) => void; readonly note?: string }) {
  const native = isNativeShell()
  const [server, setServer] = useState(() => savedServerUrl() ?? "")
  const [code, setCode] = useState(() => /(?:^#|&)pair=([A-Za-z0-9-]{4,16})/.exec(window.location.hash)?.[1] ?? "")
  const [name, setName] = useState(() => (/iPhone/.test(navigator.userAgent) ? "iPhone" : /iPad/.test(navigator.userAgent) ? "iPad" : /Android/.test(navigator.userAgent) ? "Android phone" : "Phone"))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(note)
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      if (native || server.trim().length > 0) {
        const normalized = normalizeServerUrl(server)
        if (normalized === undefined) throw new PhoneApiError("PHONE_INVALID_SERVER", "Enter your Tailscale HTTPS address (for example https://your-mac.tailnet.ts.net).")
        saveServerUrl(normalized)
      } else {
        saveServerUrl(undefined)
      }
      const token = await transport.pair(code, name)
      window.history.replaceState(null, "", window.location.pathname + window.location.search)
      onPaired(token)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="ph-pair">
      <h1>Runrail</h1>
      <p className="ph-muted">On your {COMPUTER}, open Settings, General, Phone access, and show a pairing code.</p>
      <form className="ph-form" onSubmit={(event) => void submit(event)}>
        {(native || server.length > 0) && (
          <label className="ph-field">
            <span>Server address</span>
            <input className="ph-input" type="url" inputMode="url" value={server} onChange={(event) => setServer(event.target.value)} placeholder="https://your-mac.tailnet.ts.net" autoCapitalize="off" autoCorrect="off" spellCheck={false} required={native} />
          </label>
        )}
        <label className="ph-field">
          <span>Pairing code</span>
          <input className="ph-input ph-code" value={code} onChange={(event) => setCode(event.target.value)} autoCapitalize="characters" autoComplete="one-time-code" autoCorrect="off" spellCheck={false} maxLength={16} required />
        </label>
        <label className="ph-field">
          <span>Name for this phone</span>
          <input className="ph-input" value={name} onChange={(event) => setName(event.target.value)} maxLength={60} />
        </label>
        {error !== undefined && (
          <p className="ph-error" role="alert">
            {error}
          </p>
        )}
        <button className="ph-button ph-primary" type="submit" disabled={busy || code.trim().length === 0 || (native && server.trim().length === 0)}>
          {busy ? "Pairing…" : "Pair"}
        </button>
      </form>
    </main>
  )
}

function Status({ status }: { readonly status: string }) {
  return (
    <span className={`ph-status is-${status}`}>
      <span className="ph-dot" aria-hidden="true" />
      {STATUS_LABELS[status] ?? status}
    </span>
  )
}

function Notify({ call }: { readonly call: Caller }) {
  const [on, setOn] = useState<boolean>()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string>()
  useEffect(() => {
    void subscribed().then(setOn, () => setOn(false))
  }, [])
  const supported = pushSupported()
  if (!supported && !needsHomeScreen()) return null
  const toggle = async (): Promise<void> => {
    setBusy(true)
    setNote(undefined)
    try {
      if (!supported) throw new Error("For notifications, add Runrail to your Home Screen: Share, then Add to Home Screen, and open it from there.")
      if (on === true) await unsubscribe(call)
      else await subscribe(call)
      setOn(on !== true)
    } catch (failure) {
      setNote(message(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button type="button" className="ph-button" disabled={busy || (supported && on === undefined)} onClick={() => void toggle()}>
        {on === true ? "Notifications on" : "Notify me"}
      </button>
      {note !== undefined && (
        <p className="ph-error ph-banner" role="alert">
          {note}
        </p>
      )}
    </>
  )
}

function NewThreadSheet({ call, onClose, onCreated }: { readonly call: Caller; readonly onClose: () => void; readonly onCreated: (id: string) => void }) {
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([])
  const [projectId, setProjectId] = useState("")
  const [title, setTitle] = useState("")
  const [model, setModel] = useState("")
  const [prompt, setPrompt] = useState("")
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const clientId = useRef<string>(makeClientMessageId())

  useEffect(() => {
    let live = true
    call<ProjectsResponse>("projects")
      .then((answer) => {
        if (!live) return
        setProjects(answer.projects)
        if (answer.projects.length > 0) setProjectId((current) => current || answer.projects[0]!.id)
        if (answer.defaultModel !== undefined) setModel((current) => current || answer.defaultModel!)
        setError(undefined)
      })
      .catch((failure: unknown) => {
        if (live) setError(message(failure))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [call])

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    if (projectId.length === 0) return
    setBusy(true)
    setError(undefined)
    try {
      const answer = await call<{ readonly thread: ThreadSummary }>("thread.create", {
        projectId,
        ...(title.trim().length === 0 ? {} : { title: title.trim() }),
        ...(model.trim().length === 0 ? {} : { model: model.trim() }),
        ...(prompt.trim().length === 0 ? {} : { prompt: prompt.trim() }),
        clientMessageId: clientId.current,
      })
      onCreated(answer.thread.id)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="ph-sheet-backdrop" role="dialog" aria-modal="true" aria-label="New thread" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <form className="ph-sheet" onSubmit={(event) => void submit(event)}>
        <div className="ph-sheet-head">
          <h2>New thread</h2>
          <button type="button" className="ph-icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        {loading ? (
          <p className="ph-muted">Loading projects…</p>
        ) : projects.length === 0 ? (
          <p className="ph-muted">No projects found. Add a project on your {COMPUTER} first.</p>
        ) : (
          <>
            <label className="ph-field">
              <span>Project</span>
              <select className="ph-select" value={projectId} onChange={(event) => setProjectId(event.target.value)} required>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.machine === undefined ? project.name : `${project.name} (${project.machine})`}
                  </option>
                ))}
              </select>
            </label>
            <label className="ph-field">
              <span>Title (optional)</span>
              <input className="ph-input" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} placeholder="Leave blank to auto-title" />
            </label>
            <label className="ph-field">
              <span>Model (optional)</span>
              <input className="ph-input" value={model} onChange={(event) => setModel(event.target.value)} maxLength={160} autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="Use project default" />
            </label>
            <label className="ph-field">
              <span>Message (optional)</span>
              <textarea className="ph-input" rows={3} value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={20_000} placeholder="What should Runrail do?" />
            </label>
          </>
        )}
        {error !== undefined && (
          <p className="ph-error" role="alert">
            {error}
          </p>
        )}
        <div className="ph-actions">
          <button type="button" className="ph-button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="ph-button ph-primary" disabled={busy || loading || projectId.length === 0}>
            {busy ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </div>
  )
}

function RenameSheet({ initialTitle, onClose, onSave }: { readonly initialTitle: string; readonly onClose: () => void; readonly onSave: (title: string) => Promise<void> }) {
  const [title, setTitle] = useState(initialTitle)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = title.trim()
    if (trimmed.length === 0) return
    setBusy(true)
    setError(undefined)
    try {
      await onSave(trimmed)
      onClose()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ph-sheet-backdrop" role="dialog" aria-modal="true" aria-label="Rename thread" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <form className="ph-sheet" onSubmit={(event) => void submit(event)}>
        <div className="ph-sheet-head">
          <h2>Rename thread</h2>
          <button type="button" className="ph-icon-btn" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <label className="ph-field">
          <span>Title</span>
          <input className="ph-input" value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus required />
        </label>
        {error !== undefined && (
          <p className="ph-error" role="alert">
            {error}
          </p>
        )}
        <div className="ph-actions">
          <button type="button" className="ph-button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="ph-button ph-primary" disabled={busy || title.trim().length === 0}>
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      </form>
    </div>
  )
}

function ThreadGroup({ title, items, onOpen }: { readonly title: string; readonly items: readonly ThreadSummary[]; readonly onOpen: (id: string) => void }) {
  if (items.length === 0) return null
  return (
    <section className="ph-group">
      <div className="ph-group-head">
        <span>{title}</span>
        <span>{String(items.length)}</span>
      </div>
      <ul className="ph-threads">
        {items.map((thread) => (
          <li key={thread.id}>
            <button type="button" className="ph-thread" onClick={() => onOpen(thread.id)}>
              <span className="ph-thread-title">{thread.title}</span>
              <span className="ph-thread-meta">
                <Status status={thread.status} />
                <span>{thread.machine === undefined ? thread.project : `${thread.project} on ${thread.machine}`}</span>
                <span>{ago(thread.updatedAt)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Threads({ call, sseLive, refreshTick, onOpen }: { readonly call: Caller; readonly sseLive: boolean; readonly refreshTick: number; readonly onOpen: (id: string) => void }) {
  const online = useOnline()
  const [threads, setThreads] = useState<readonly ThreadSummary[]>()
  const [counts, setCounts] = useState<ThreadCounts>()
  const [nextCursor, setNextCursor] = useState<string>()
  const [cachedAt, setCachedAt] = useState<number>()
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<string>()
  const [versionMismatch, setVersionMismatch] = useState(false)
  const [creating, setCreating] = useState(false)
  const [query, setQuery] = useState("")
  const [statusFilter, setStatusFilter] = useState<"all" | "waiting" | "running">("all")
  const [projectFilter, setProjectFilter] = useState("")

  // Load cached threads immediately so cold offline opens are useful.
  useEffect(() => {
    void readCached<ThreadsResponse>(CACHE_THREADS_KEY).then((cached) => {
      if (cached === undefined) return
      setThreads((current) => current ?? cached.data.threads)
      setCounts((current) => current ?? cached.data.counts)
      setCachedAt(cached.savedAt)
      setStale(true)
    })
  }, [])

  const poll = useCallback(async () => {
    try {
      const answer = await call<ThreadsResponse>("threads", {
        limit: 40,
        ...(statusFilter === "all" ? {} : { status: statusFilter }),
        ...(projectFilter.length === 0 ? {} : { projectId: projectFilter }),
        ...(query.trim().length === 0 ? {} : { query: query.trim() }),
      })
      setThreads(answer.threads)
      setCounts(answer.counts)
      setNextCursor(answer.nextCursor)
      setVersionMismatch(typeof answer.protocolVersion === "number" && answer.protocolVersion > PHONE_PROTOCOL_VERSION)
      setError(undefined)
      setStale(false)
      const now = Date.now()
      setCachedAt(now)
      if (statusFilter === "all" && projectFilter.length === 0 && query.trim().length === 0) {
        void writeCached(CACHE_THREADS_KEY, answer)
      }
    } catch (failure) {
      setError(message(failure))
      setStale(true)
    }
  }, [call, statusFilter, projectFilter, query])

  usePoll(poll, sseLive ? LIST_POLL_SSE_MS : LIST_POLL_MS)

  useEffect(() => {
    if (refreshTick > 0) void poll()
  }, [refreshTick, poll])

  const loadMore = async (): Promise<void> => {
    if (nextCursor === undefined) return
    try {
      const answer = await call<ThreadsResponse>("threads", {
        limit: 40,
        cursor: nextCursor,
        ...(statusFilter === "all" ? {} : { status: statusFilter }),
        ...(projectFilter.length === 0 ? {} : { projectId: projectFilter }),
        ...(query.trim().length === 0 ? {} : { query: query.trim() }),
      })
      setThreads((prev) => {
        const seen = new Set((prev ?? []).map((t) => t.id))
        return [...(prev ?? []), ...answer.threads.filter((t) => !seen.has(t.id))]
      })
      setNextCursor(answer.nextCursor)
    } catch (failure) {
      setError(message(failure))
    }
  }

  const projectOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const t of threads ?? []) {
      if (t.projectId !== undefined && t.project.length > 0 && !map.has(t.projectId)) map.set(t.projectId, t.project)
    }
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [threads])

  const grouped = useMemo(() => {
    const waiting: ThreadSummary[] = []
    const active: ThreadSummary[] = []
    const recent: ThreadSummary[] = []
    for (const t of threads ?? []) {
      if (t.status === "waiting") waiting.push(t)
      else if (t.status === "running") active.push(t)
      else recent.push(t)
    }
    return { waiting, active, recent }
  }, [threads])

  return (
    <main className="ph-list">
      <header className="ph-bar">
        <h1 className="ph-grow">Threads</h1>
        <button type="button" className="ph-button ph-primary" onClick={() => setCreating(true)}>
          + New
        </button>
        <Notify call={call} />
      </header>
      <div className="ph-filters">
        <input
          type="search"
          className="ph-input ph-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search threads or projects…"
          aria-label="Search threads"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
        />
        <div className="ph-chips">
          <button type="button" className={`ph-chip${statusFilter === "all" ? " is-active" : ""}`} onClick={() => setStatusFilter("all")}>
            All{counts !== undefined ? ` (${String(counts.all)})` : ""}
          </button>
          <button type="button" className={`ph-chip${statusFilter === "waiting" ? " is-active" : ""}`} onClick={() => setStatusFilter("waiting")}>
            Needs you{counts !== undefined && counts.waiting > 0 ? ` (${String(counts.waiting)})` : ""}
          </button>
          <button type="button" className={`ph-chip${statusFilter === "running" ? " is-active" : ""}`} onClick={() => setStatusFilter("running")}>
            Running{counts !== undefined && counts.running > 0 ? ` (${String(counts.running)})` : ""}
          </button>
          {projectOptions.length > 1 && (
            <select className="ph-chip ph-chip-select" value={projectFilter} onChange={(event) => setProjectFilter(event.target.value)} aria-label="Filter by project">
              <option value="">All projects</option>
              {projectOptions.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>
      {versionMismatch && (
        <p className="ph-error ph-banner" role="alert">
          Runrail on your {COMPUTER} is newer than this page. Reload to update.
        </p>
      )}
      {(!online || stale) && (
        <p className="ph-stale-banner" role="status">
          {!online ? "Offline" : "Stale"}
          {cachedAt !== undefined ? ` · last synced ${ago(cachedAt)}` : ""}
          {error !== undefined ? ` · ${error}` : ""}
        </p>
      )}
      {threads === undefined ? (
        error === undefined && <p className="ph-muted ph-pad">Loading…</p>
      ) : threads.length === 0 ? (
        <p className="ph-muted ph-pad">{query.trim().length > 0 || statusFilter !== "all" ? "No matching threads." : "No threads yet. Tap + New to start one."}</p>
      ) : (
        <>
          <ThreadGroup title="Needs you" items={grouped.waiting} onOpen={onOpen} />
          <ThreadGroup title="Active" items={grouped.active} onOpen={onOpen} />
          <ThreadGroup title="Recent" items={grouped.recent} onOpen={onOpen} />
          {nextCursor !== undefined && (
            <div className="ph-pad">
              <button type="button" className="ph-button ph-full" onClick={() => void loadMore()}>
                Load more threads
              </button>
            </div>
          )}
        </>
      )}
      {creating && (
        <NewThreadSheet
          call={call}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false)
            onOpen(id)
          }}
        />
      )}
    </main>
  )
}

function QuestionCard({
  questions,
  answering,
  onSubmit,
}: {
  readonly questions: readonly Question[]
  readonly answering: boolean
  readonly onSubmit: (answers: Record<string, string[]>) => void
}) {
  const [selected, setSelected] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})

  const toggleOption = (q: Question, label: string): void => {
    setSelected((prev) => {
      const current = prev[q.id] ?? []
      if (q.multiSelect === true) {
        return { ...prev, [q.id]: current.includes(label) ? current.filter((item) => item !== label) : [...current, label] }
      }
      return { ...prev, [q.id]: current.includes(label) ? [] : [label] }
    })
  }

  const handleSubmit = (event: FormEvent): void => {
    event.preventDefault()
    const payload: Record<string, string[]> = {}
    for (const q of questions) {
      const chosen = [...(selected[q.id] ?? [])]
      const extra = (custom[q.id] ?? "").trim()
      if (extra.length > 0) chosen.push(extra)
      if (chosen.length > 0) payload[q.id] = chosen
    }
    if (Object.keys(payload).length === 0) return
    onSubmit(payload)
  }

  const hasAny = questions.some((q) => (selected[q.id]?.length ?? 0) > 0 || (custom[q.id]?.trim().length ?? 0) > 0)

  return (
    <form className="ph-questions" onSubmit={handleSubmit}>
      {questions.map((q) => {
        const isFreeform = q.kind === "text" || q.kind === "number" || q.options.length === 0
        const showCustom = isFreeform || q.other === true
        return (
          <div key={q.id} className="ph-question">
            {q.header !== undefined && <div className="ph-question-header">{q.header}</div>}
            <div className="ph-question-prompt">{q.question}</div>
            {q.description !== undefined && <div className="ph-muted">{q.description}</div>}
            {q.options.length > 0 && (
              <div className="ph-options">
                {q.options.map((opt) => {
                  const active = (selected[q.id] ?? []).includes(opt.label)
                  return (
                    <button key={opt.label} type="button" className={`ph-option${active ? " is-selected" : ""}`} onClick={() => toggleOption(q, opt.label)} disabled={answering}>
                      <span className="ph-option-label">
                        <span>{q.multiSelect === true ? (active ? "☑" : "☐") : active ? "●" : "○"}</span>
                        <span>{opt.label}</span>
                        {opt.recommended === true && <span className="ph-muted">Recommended</span>}
                      </span>
                      {opt.description !== undefined && <span className="ph-option-desc">{opt.description}</span>}
                    </button>
                  )
                })}
              </div>
            )}
            {showCustom && (
              <input
                type={q.kind === "number" ? "number" : "text"}
                className="ph-input"
                value={custom[q.id] ?? ""}
                onChange={(event) => setCustom((prev) => ({ ...prev, [q.id]: event.target.value }))}
                placeholder={q.placeholder ?? (q.options.length > 0 ? "Other answer…" : "Type your answer…")}
                min={q.min}
                max={q.max}
                step={q.step}
                disabled={answering}
              />
            )}
          </div>
        )
      })}
      <div className="ph-actions">
        <button type="submit" className="ph-button ph-primary" disabled={answering || !hasAny}>
          {answering ? "Sending…" : "Send answer"}
        </button>
      </div>
    </form>
  )
}

function ToolCard({
  item,
  call,
  threadId,
  readOnly,
}: {
  readonly item: Extract<PhoneItem, { kind: "tool" }>
  readonly call?: Caller
  readonly threadId?: string
  readonly readOnly: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [detail, setDetail] = useState<ToolDetail>()
  const [loading, setLoading] = useState(false)
  const canExpand = !readOnly && call !== undefined && threadId !== undefined && (item.hasOutput === true || item.hasDiff === true)

  const toggle = async (): Promise<void> => {
    if (!canExpand) return
    const next = !expanded
    setExpanded(next)
    if (next && detail === undefined) {
      setLoading(true)
      try {
        setDetail(await call<ToolDetail>("tool.detail", { threadId, toolKey: item.key }))
      } catch {
        setDetail({ key: item.key, title: item.title, status: item.status, output: "Could not load tool details." })
      } finally {
        setLoading(false)
      }
    }
  }

  return (
    <div className="ph-tool-wrap">
      <button type="button" className={`ph-tool is-${item.status}${canExpand ? " is-expandable" : ""}`} onClick={() => void toggle()} disabled={!canExpand}>
        <span className="ph-dot" aria-hidden="true" />
        <span className="ph-grow">{item.title}</span>
        {(item.additions !== undefined || item.deletions !== undefined) && (
          <span className="ph-diff-stat">
            {item.additions !== undefined && item.additions > 0 ? <span className="ph-add">+{String(item.additions)}</span> : null}
            {item.deletions !== undefined && item.deletions > 0 ? <span className="ph-del">-{String(item.deletions)}</span> : null}
          </span>
        )}
        {canExpand && <span className="ph-muted">{expanded ? "▾" : "▸"}</span>}
      </button>
      {expanded && (
        <div className="ph-tool-detail">
          {loading ? (
            <span className="ph-muted">Loading…</span>
          ) : (
            <>
              {detail?.command !== undefined && <pre className="ph-pre">{detail.command}</pre>}
              {detail?.output !== undefined && <pre className="ph-pre">{detail.output}</pre>}
              {detail?.edits?.map((edit, idx) => (
                <div key={idx} className="ph-edit">
                  {edit.oldText.length > 0 && <pre className="ph-pre ph-pre-del">{edit.oldText}</pre>}
                  {edit.newText.length > 0 && <pre className="ph-pre ph-pre-add">{edit.newText}</pre>}
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}

function Item({
  item,
  call,
  threadId,
  onAnswer,
  onQuestionAnswer,
  onExpandMessage,
  answering,
  stale = false,
  readOnly = false,
}: {
  readonly item: PhoneItem
  readonly call?: Caller
  readonly threadId?: string
  readonly onAnswer: (approvalId: string, approved: boolean) => void
  readonly onQuestionAnswer: (approvalId: string, answers: Record<string, string[]>) => void
  readonly onExpandMessage?: (key: string) => void
  readonly answering: boolean
  readonly stale?: boolean
  readonly readOnly?: boolean
}) {
  switch (item.kind) {
    case "user":
      return <div className={`ph-msg ph-user${item.failed === true ? " is-failed" : ""}`}>{item.text}</div>
    case "assistant":
      return (
        <div className="ph-msg ph-assistant">
          <Markdown text={item.text} />
          {item.clipped === true && onExpandMessage !== undefined && !readOnly && (
            <button type="button" className="ph-link-btn" onClick={() => onExpandMessage(item.key)}>
              Show more
            </button>
          )}
        </div>
      )
    case "tool":
      return <ToolCard item={item} call={call} threadId={threadId} readOnly={readOnly} />
    case "notice":
      return <div className="ph-error">{item.text}</div>
    case "approval":
      return (
        <div className={`ph-approval is-${item.status}`}>
          <div className="ph-approval-head">{item.status === "pending" ? (item.question === true ? "Question" : "Asks to") : item.status === "approved" ? (item.question === true ? "Answered" : "Allowed") : "Denied"}</div>
          {item.question !== true && <div className="ph-approval-action">{item.action}</div>}
          {item.reason !== undefined && <div className="ph-muted">{item.reason}</div>}
          {item.status === "pending" &&
            (readOnly ? (
              <div className="ph-muted">Waiting for an answer.</div>
            ) : stale ? (
              <div className="ph-muted">Reconnect to your {COMPUTER} before answering.</div>
            ) : item.question === true ? (
              item.hasSecret === true ? (
                <div className="ph-muted">This asks for a secret. Answer it on your {COMPUTER}.</div>
              ) : item.questions !== undefined && item.questions.length > 0 ? (
                <QuestionCard questions={item.questions} answering={answering} onSubmit={(answers) => onQuestionAnswer(item.approvalId, answers)} />
              ) : (
                <div className="ph-muted">Answer this question on your {COMPUTER}.</div>
              )
            ) : (
              <div className="ph-actions">
                <button type="button" className="ph-button" disabled={answering} onClick={() => onAnswer(item.approvalId, false)}>
                  Deny
                </button>
                <button type="button" className="ph-button ph-primary" disabled={answering} onClick={() => onAnswer(item.approvalId, true)}>
                  Allow
                </button>
              </div>
            ))}
        </div>
      )
  }
}

function Thread({ call, sseLive, refreshTick, id, onBack }: { readonly call: Caller; readonly sseLive: boolean; readonly refreshTick: number; readonly id: string; readonly onBack: () => void }) {
  const online = useOnline()
  const [thread, setThread] = useState<ThreadView>()
  const [olderItems, setOlderItems] = useState<readonly PhoneItem[]>([])
  const [extraText, setExtraText] = useState<Record<string, string>>({})
  const [outbox, setOutbox] = useState<readonly OutboxMessage[]>([])
  const [cachedAt, setCachedAt] = useState<number>()
  const [stale, setStale] = useState(false)
  const [error, setError] = useState<string>()
  const [text, setText] = useState(() => readDraft(id))
  const [busy, setBusy] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const [tab, setTab] = useState<"chat" | "changes">("chat")
  const [changes, setChanges] = useState<readonly FileChange[]>()
  const [commands, setCommands] = useState<readonly SlashCommand[]>([])
  const [listening, setListening] = useState(false)
  const end = useRef<HTMLDivElement>(null)
  const count = useRef(0)
  const sendIdRef = useRef<string | undefined>(undefined)

  useEffect(() => {
    setText(readDraft(id))
    setOlderItems([])
    setExtraText({})
    void readCached<ThreadView>(`thread:${id}`).then((cached) => {
      if (cached === undefined) return
      setThread((current) => current ?? cached.data)
      setCachedAt(cached.savedAt)
      setStale(true)
    })
    void listOutbox(id).then(setOutbox)
    void call<{ readonly commands: readonly SlashCommand[] }>("commands", { threadId: id })
      .then((res) => setCommands(res.commands))
      .catch(() => undefined)
  }, [id, call])

  const flushOutbox = useCallback(async () => {
    const queued = await listOutbox(id)
    setOutbox(queued)
    for (const item of queued) {
      try {
        await call("send", { threadId: item.threadId, text: item.text, clientMessageId: item.clientMessageId })
        await removeOutbox(item.clientMessageId)
      } catch {
        break
      }
    }
    setOutbox(await listOutbox(id))
  }, [call, id])

  const updateText = (value: string): void => {
    setText(value)
    writeDraft(id, value)
    sendIdRef.current = undefined
  }

  const poll = useCallback(async () => {
    try {
      const next = await call<ThreadView>("thread", { threadId: id, limit: 60 })
      setThread(next)
      setError(undefined)
      setStale(false)
      setCachedAt(Date.now())
      void writeCached(`thread:${id}`, next)
      void flushOutbox()
    } catch (failure) {
      setError(message(failure))
      setStale(true)
    }
  }, [call, id, flushOutbox])

  usePoll(poll, sseLive ? THREAD_POLL_SSE_MS : THREAD_POLL_MS)

  useEffect(() => {
    if (refreshTick > 0) void poll()
  }, [refreshTick, poll])

  useEffect(() => {
    if (tab !== "changes") return
    void call<{ readonly changes: readonly FileChange[] }>("thread.changes", { threadId: id })
      .then((res) => setChanges(res.changes))
      .catch(() => undefined)
  }, [tab, id, call])

  useEffect(() => {
    const items = (thread?.items.length ?? 0) + olderItems.length
    if (items > count.current) end.current?.scrollIntoView({ block: "end" })
    count.current = items
  }, [thread, olderItems.length])

  const loadEarlier = async (): Promise<void> => {
    const beforeKey = thread?.nextBeforeKey
    if (beforeKey === undefined) return
    try {
      const older = await call<ThreadView>("thread", { threadId: id, beforeKey, limit: 60 })
      setOlderItems((prev) => [...older.items, ...prev])
      setThread((prev) => (prev === undefined ? prev : { ...prev, hasMore: older.hasMore, nextBeforeKey: older.nextBeforeKey }))
    } catch (failure) {
      setError(message(failure))
    }
  }

  const expandMessage = async (key: string): Promise<void> => {
    try {
      const res = await call<{ readonly key: string; readonly text: string }>("item.expand", { threadId: id, key, offset: 20_000 })
      setExtraText((prev) => ({ ...prev, [key]: (prev[key] ?? "") + res.text }))
    } catch (failure) {
      setError(message(failure))
    }
  }

  const act = async (method: string, params: Record<string, unknown>): Promise<boolean> => {
    setBusy(true)
    try {
      await call(method, { threadId: id, ...params })
      await poll()
      return true
    } catch (failure) {
      setError(message(failure))
      return false
    } finally {
      setBusy(false)
    }
  }

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault()
    const trimmed = text.trim()
    if (trimmed.length === 0) return
    sendIdRef.current ??= makeClientMessageId()
    const clientMessageId = sendIdRef.current
    if (!online) {
      await enqueueOutbox({ clientMessageId, threadId: id, text: trimmed, createdAt: Date.now() })
      setOutbox(await listOutbox(id))
      updateText("")
      return
    }
    if (await act("send", { text: trimmed, clientMessageId })) {
      updateText("")
    } else if (!navigator.onLine) {
      await enqueueOutbox({ clientMessageId, threadId: id, text: trimmed, createdAt: Date.now() })
      setOutbox(await listOutbox(id))
      updateText("")
    }
  }

  const startVoice = (): void => {
    const SpeechRec = (window as unknown as { SpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void }; webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void } }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void } }).webkitSpeechRecognition
    if (SpeechRec === undefined) {
      setError("Voice input is not supported in this browser.")
      return
    }
    try {
      const rec = new SpeechRec()
      rec.lang = navigator.language || "en-US"
      setListening(true)
      rec.onresult = (event) => {
        const transcript = event.results[0]?.[0]?.transcript ?? ""
        if (transcript.length > 0) updateText(text.length > 0 ? `${text.trimEnd()} ${transcript}` : transcript)
      }
      rec.onend = () => setListening(false)
      rec.onerror = () => setListening(false)
      rec.start()
    } catch {
      setListening(false)
    }
  }

  const handleRename = async (nextTitle: string): Promise<void> => {
    await call("thread.rename", { threadId: id, title: nextTitle })
    await poll()
  }

  const handleArchive = async (): Promise<void> => {
    setMenuOpen(false)
    if (!window.confirm(`Archive "${thread?.title ?? "this thread"}"?`)) return
    setBusy(true)
    try {
      await call("thread.archive", { threadId: id, archived: true })
      writeDraft(id, "")
      onBack()
    } catch (failure) {
      setError(message(failure))
    } finally {
      setBusy(false)
    }
  }

  const running = thread?.status === "running" || thread?.status === "waiting"
  const mergedItems = useMemo(() => {
    const raw = [...olderItems, ...(thread?.items ?? [])]
    return raw.map((item) => {
      if (item.kind === "assistant" && extraText[item.key] !== undefined) {
        return { ...item, text: item.text + extraText[item.key]!, clipped: undefined }
      }
      return item
    })
  }, [olderItems, thread?.items, extraText])

  const slashSuggestions = text.startsWith("/") && !text.includes(" ") ? commands.filter((cmd) => cmd.name.startsWith(text.toLowerCase())) : []

  return (
    <main className="ph-thread-view">
      <header className="ph-bar">
        <button type="button" className="ph-back" onClick={onBack} aria-label="Back to threads">
          ‹
        </button>
        <div className="ph-bar-text">
          <h1>{thread?.title ?? "Thread"}</h1>
          {thread !== undefined && <Status status={thread.status} />}
        </div>
        {running && (
          <button type="button" className="ph-button" disabled={busy} onClick={() => void act("stop", {})}>
            Stop
          </button>
        )}
        <div className="ph-menu-wrap">
          <button type="button" className="ph-icon-btn" aria-label="Thread options" aria-expanded={menuOpen} onClick={() => setMenuOpen((open) => !open)}>
            ⋯
          </button>
          {menuOpen && (
            <div className="ph-menu" role="menu">
              <button
                type="button"
                className="ph-menu-item"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  setRenaming(true)
                }}
              >
                Rename
              </button>
              <button type="button" className="ph-menu-item is-danger" role="menuitem" onClick={() => void handleArchive()}>
                Archive
              </button>
            </div>
          )}
        </div>
      </header>
      <div className="ph-tabs">
        <button type="button" className={`ph-tab${tab === "chat" ? " is-active" : ""}`} onClick={() => setTab("chat")}>
          Chat
        </button>
        <button type="button" className={`ph-tab${tab === "changes" ? " is-active" : ""}`} onClick={() => setTab("changes")}>
          Changes{changes !== undefined && changes.length > 0 ? ` (${String(changes.length)})` : ""}
        </button>
      </div>
      {(!online || stale) && (
        <p className="ph-stale-banner" role="status">
          {!online ? "Offline" : "Stale"}
          {cachedAt !== undefined ? ` · last synced ${ago(cachedAt)}` : ""}
          {error !== undefined ? ` · ${error}` : ""}
        </p>
      )}
      {tab === "changes" ? (
        <div className="ph-items">
          {changes === undefined ? (
            <p className="ph-muted">Loading changes…</p>
          ) : changes.length === 0 ? (
            <p className="ph-muted">No file edits recorded in this thread yet.</p>
          ) : (
            <ul className="ph-threads">
              {changes.map((c) => (
                <li key={c.path} className="ph-change-row">
                  <span className="ph-change-path">{c.path}</span>
                  <span className="ph-diff-stat">
                    {c.created && <span className="ph-muted">new</span>}
                    {c.additions > 0 && <span className="ph-add">+{String(c.additions)}</span>}
                    {c.deletions > 0 && <span className="ph-del">-{String(c.deletions)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <>
          <div className="ph-items">
            {thread?.hasMore === true && (
              <button type="button" className="ph-button ph-full" onClick={() => void loadEarlier()}>
                Load earlier messages
              </button>
            )}
            {mergedItems.length === 0 && <p className="ph-muted">No messages yet.</p>}
            {mergedItems.map((item) => (
              <Item
                key={item.key}
                item={item}
                call={call}
                threadId={id}
                stale={stale || !online}
                answering={busy}
                onAnswer={(approvalId, approved) => void act("approve", { approvalId, approved })}
                onQuestionAnswer={(approvalId, answers) => void act("question.answer", { approvalId, answers })}
                onExpandMessage={(key) => void expandMessage(key)}
              />
            ))}
            {outbox.map((queued) => (
              <div key={queued.clientMessageId} className="ph-msg ph-user is-queued">
                <div>{queued.text}</div>
                <div className="ph-queued-label">Queued — waiting for {COMPUTER}</div>
              </div>
            ))}
            <div ref={end} />
          </div>
          {slashSuggestions.length > 0 && (
            <div className="ph-slash-bar">
              {slashSuggestions.map((cmd) => (
                <button key={cmd.name} type="button" className="ph-slash-item" onClick={() => updateText(`${cmd.name} `)}>
                  <span className="ph-slash-name">{cmd.name}</span>
                  <span className="ph-muted">{cmd.description}</span>
                </button>
              ))}
            </div>
          )}
          <form className="ph-composer" onSubmit={(event) => void submit(event)}>
            <button type="button" className={`ph-icon-btn${listening ? " is-listening" : ""}`} onClick={startVoice} aria-label="Voice input" title="Voice input">
              {listening ? "●" : "🎤"}
            </button>
            <textarea
              className="ph-input"
              value={text}
              onChange={(event) => updateText(event.target.value)}
              placeholder={running ? "Queue a follow-up" : "Message (or type /)"}
              rows={2}
              maxLength={20_000}
              aria-label="Message"
              autoCorrect={text.startsWith("/") ? "off" : "on"}
              autoCapitalize={text.startsWith("/") ? "off" : "sentences"}
            />
            <button className="ph-button ph-primary" type="submit" disabled={busy || text.trim().length === 0}>
              Send
            </button>
          </form>
        </>
      )}
      {renaming && <RenameSheet initialTitle={thread?.title ?? ""} onClose={() => setRenaming(false)} onSave={handleRename} />}
    </main>
  )
}

type Caller = <T>(method: string, params?: Record<string, unknown>) => Promise<T>

interface SharedThread {
  readonly title: string
  readonly status: string
  readonly items: readonly PhoneItem[]
}

function Shared({ transport, token }: { readonly transport: PhoneTransport; readonly token: string }) {
  const [thread, setThread] = useState<SharedThread>()
  const [error, setError] = useState<string>()
  const end = useRef<HTMLDivElement>(null)
  const count = useRef(0)
  const poll = useCallback(async () => {
    try {
      const next = await transport.share<SharedThread>(token)
      setThread(next)
      setError(undefined)
      document.title = `${next.title} - Runrail`
    } catch (failure) {
      setError(message(failure))
    }
  }, [transport, token])
  usePoll(poll, SHARE_POLL_MS)
  useEffect(() => {
    const items = thread?.items.length ?? 0
    if (items > count.current) end.current?.scrollIntoView({ block: "end" })
    count.current = items
  }, [thread])
  return (
    <main className="ph-thread-view">
      <header className="ph-bar">
        <div className="ph-bar-text">
          <h1>{thread?.title ?? "Shared thread"}</h1>
          {thread !== undefined && <Status status={thread.status} />}
        </div>
      </header>
      {error !== undefined && (
        <p className="ph-error ph-banner" role="alert">
          {error}
        </p>
      )}
      <div className="ph-items">
        {thread?.items.length === 0 && <p className="ph-muted">No messages yet.</p>}
        {thread?.items.map((item) => <Item key={item.key} item={item} answering readOnly onAnswer={() => undefined} onQuestionAnswer={() => undefined} />)}
        <div ref={end} />
      </div>
      <p className="ph-muted ph-pad ph-note">A read-only link to a Runrail thread. Only the person who shared it can send to it.</p>
    </main>
  )
}

function App({ transport }: { readonly transport: PhoneTransport }) {
  const [token, setToken] = useState(savedToken)
  const [note, setNote] = useState<string>()
  const [sseLive, setSseLive] = useState(false)
  const [refreshTick, setRefreshTick] = useState(0)
  const [open, setOpen] = useState<string | undefined>(() => /^#t=([A-Za-z0-9_-]{1,80})$/.exec(window.location.hash)?.[1])

  useEffect(() => {
    const back = (): void => setOpen(/^#t=([A-Za-z0-9_-]{1,80})$/.exec(window.location.hash)?.[1])
    window.addEventListener("popstate", back)
    return () => window.removeEventListener("popstate", back)
  }, [])

  // Subscribe to header-authenticated SSE stream; gracefully falls back to polling if unsupported.
  useEffect(() => {
    if (token === undefined || transport.subscribe === undefined) return
    const controller = new AbortController()
    void transport.subscribe(token, {
      signal: controller.signal,
      onState: setSseLive,
      onEvent: (event) => {
        if (event.event === "tick" || event.event === "ready") setRefreshTick((n) => n + 1)
      },
    })
    return () => {
      controller.abort()
      setSseLive(false)
    }
  }, [token, transport])

  const call = useCallback<Caller>(
    async (method, params) => {
      if (token === undefined) throw new PhoneApiError("PHONE_NOT_PAIRED", "Pair this phone first.")
      try {
        return await transport.call(token, method, params)
      } catch (error) {
        if (error instanceof PhoneApiError && error.code === "PHONE_NOT_PAIRED") {
          saveToken(undefined)
          clearAllDrafts()
          void wipePhoneStorage()
          setToken(undefined)
          setNote(error.message)
        }
        throw error
      }
    },
    [token, transport],
  )

  if (token === undefined)
    return (
      <Pair
        transport={transport}
        note={note}
        onPaired={(next) => {
          saveToken(next)
          setNote(undefined)
          setToken(next)
        }}
      />
    )
  if (open !== undefined)
    return (
      <Thread
        call={call}
        sseLive={sseLive}
        refreshTick={refreshTick}
        id={open}
        onBack={() => {
          if (window.history.state === "thread") window.history.back()
          else {
            window.history.replaceState(null, "", window.location.pathname + window.location.search)
            setOpen(undefined)
          }
        }}
      />
    )
  return (
    <Threads
      call={call}
      sseLive={sseLive}
      refreshTick={refreshTick}
      onOpen={(id) => {
        window.history.pushState("thread", "", `#t=${id}`)
        setOpen(id)
      }}
    />
  )
}

function followTheme(): void {
  const light = window.matchMedia("(prefers-color-scheme: light)")
  const apply = (): void => {
    document.documentElement.dataset.theme = light.matches ? "light" : "dark"
  }
  apply()
  light.addEventListener("change", apply)
}

async function start(): Promise<void> {
  const root = document.getElementById("root")
  if (root === null) throw new Error("missing #root")
  followTheme()
  if (!isNativeShell() && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/phone-sw.js", { scope: "/" }).catch(() => undefined)
  }
  const preview = import.meta.env.DEV && new URLSearchParams(window.location.search).has("preview")
  const transport = preview ? await (await import("./previewTransport")).previewTransport() : httpTransport
  const share = /^\/s\/([A-Za-z0-9_-]{16,64})$/.exec(window.location.pathname)?.[1] ?? (preview ? /^#s=([A-Za-z0-9_-]{16,64})$/.exec(window.location.hash)?.[1] : undefined)
  createRoot(root).render(<StrictMode>{share === undefined ? <App transport={transport} /> : <Shared transport={transport} token={share} />}</StrictMode>)
}

void start()

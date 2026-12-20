import { Bot, CircleAlert, Pencil, Play, Plus, Power, RefreshCw, Save, Shield, Square, Trash2, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import {
  deleteBot,
  getBot,
  getBotRunStatus,
  listBotRuns,
  listBots,
  listBotTemplates,
  saveBot,
  saveBotSoul,
  setBotEnabled,
  startBotRun,
  stopBotRun,
  useBotsStatus,
} from "../../app/bots"
import { projectById, set, toast, useApp } from "../../app/store"
import { toHostError } from "../../host"
import { relativeTime, timeAgo } from "../../lib/format"
import type { BotDetail, BotInfo, BotRunStatus, BotTemplate, BotTrigger, BotTriggerKind } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Segmented, Select, Spinner, Toggle, useTicker } from "../common"
import { ProjectPicker } from "./ProjectPicker"

const MAX_SOUL_CHARS = 16_000
const RUN_POLL_MS = 2_000

function triggerSummary(trigger: BotTrigger): string {
  switch (trigger.kind) {
    case "manual":
      return "Manual"
    case "schedule":
      if (trigger.schedule.kind === "interval") return `Every ${String(trigger.schedule.minutes)}m`
      if (trigger.schedule.kind === "daily") return `Daily ${pad2(trigger.schedule.hour)}:${pad2(trigger.schedule.minute)}`
      if (trigger.schedule.kind === "weekdays") return `Weekdays ${pad2(trigger.schedule.hour)}:${pad2(trigger.schedule.minute)}`
      return `Weekly (day ${String(trigger.schedule.day)}) ${pad2(trigger.schedule.hour)}:${pad2(trigger.schedule.minute)}`
    case "github-issue-opened":
      return trigger.labels !== undefined && trigger.labels.length > 0
        ? `New issue (${trigger.labels.join(", ")})`
        : "New GitHub issue"
    case "pr-opened":
      return "PR opened"
    case "pr-review-requested":
      return "PR review requested"
    case "webhook":
      return "Webhook"
  }
}

function pad2(n: number): string {
  return String(n).padStart(2, "0")
}

function runTone(state: BotRunStatus["state"]): string {
  if (state === "succeeded") return "tone-green"
  if (state === "failed") return "tone-red"
  if (state === "running" || state === "waiting") return "tone-purple"
  return "tone-gray"
}

function isRunActive(state: BotRunStatus["state"]): boolean {
  return state === "running" || state === "waiting"
}

/**
 * Bots: local-first persistent agents with their own SOUL.md persona, isolated `bot:<id>`
 * memory scope, triggers, read-only enforcement, and execution budgets.
 */
export function BotsView({
  projectId: initialProjectId,
  botId: initialBotId,
  botTemplate: initialTemplateId,
}: {
  readonly projectId?: string | undefined
  readonly botId?: string | undefined
  readonly botTemplate?: string | undefined
}) {
  const projects = useApp((state) => state.projects)
  const activeProjectId = useApp((state) => state.layout.activeProjectId)

  const [projectId, setProjectId] = useState<string | undefined>(() => {
    if (initialProjectId !== undefined && projects.some((project) => project.id === initialProjectId)) return initialProjectId
    if (activeProjectId !== undefined && projects.some((project) => project.id === activeProjectId)) return activeProjectId
    return projects[0]?.id
  })

  useEffect(() => {
    if (initialProjectId !== undefined && projects.some((project) => project.id === initialProjectId)) {
      setProjectId(initialProjectId)
    }
  }, [initialProjectId, projects])

  useEffect(() => {
    if (projectId !== undefined && projects.some((project) => project.id === projectId)) return
    setProjectId(projects[0]?.id)
  }, [projects, projectId])

  const [bots, setBots] = useState<readonly BotInfo[]>([])
  const [templates, setTemplates] = useState<readonly BotTemplate[]>([])
  const [liveRuns, setLiveRuns] = useState<readonly BotRunStatus[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [readAt, setReadAt] = useState<number | undefined>()

  const [selectedId, setSelectedId] = useState<string | undefined>(initialBotId)
  const [detail, setDetail] = useState<BotDetail | undefined>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | undefined>()
  const [creating, setCreating] = useState(initialTemplateId !== undefined)

  useEffect(() => {
    if (initialTemplateId !== undefined) {
      setCreating(true)
      setSelectedId(undefined)
      setDetail(undefined)
    }
  }, [initialTemplateId])

  const now = useTicker(true, 30_000)
  const listSeqRef = useRef(0)
  const detailSeqRef = useRef(0)
  const templatesSeqRef = useRef(0)
  const selectedIdRef = useRef(selectedId)
  selectedIdRef.current = selectedId

  const activeRunByBot = useMemo(() => {
    const map = new Map<string, BotRunStatus>()
    for (const run of liveRuns) {
      if (isRunActive(run.state) && !map.has(run.botId)) map.set(run.botId, run)
    }
    return map
  }, [liveRuns])

  const setBotsRunning = useBotsStatus((state) => state.setRunning)
  useEffect(() => {
    if (projectId === undefined) return
    setBotsRunning(projectId, liveRuns.filter((run) => isRunActive(run.state)).length)
  }, [projectId, liveRuns, setBotsRunning])

  const loadList = async (targetProjectId: string | undefined = projectId): Promise<void> => {
    if (targetProjectId === undefined) return
    const seq = ++listSeqRef.current
    setLoading(true)
    setError(undefined)
    try {
      const [listedBots, listedRuns] = await Promise.all([
        listBots(targetProjectId),
        listBotRuns(targetProjectId).catch(() => [] as readonly BotRunStatus[]),
      ])
      if (seq !== listSeqRef.current) return
      setBots(listedBots)
      setLiveRuns(listedRuns)
      setReadAt(Date.now())
    } catch (caught) {
      if (seq !== listSeqRef.current) return
      setError(toHostError(caught).message)
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }

  const loadTemplates = async (targetProjectId: string | undefined = projectId): Promise<void> => {
    if (targetProjectId === undefined) return
    const seq = ++templatesSeqRef.current
    try {
      const loaded = await listBotTemplates(targetProjectId)
      if (seq !== templatesSeqRef.current) return
      setTemplates(loaded)
    } catch {
      // Templates are optional; custom creation still works without them.
    }
  }

  const loadDetail = async (targetProjectId: string, id: string): Promise<void> => {
    const seq = ++detailSeqRef.current
    setDetailLoading(true)
    setDetailError(undefined)
    try {
      const loaded = await getBot(targetProjectId, id)
      if (seq !== detailSeqRef.current) return
      setDetail(loaded)
    } catch (caught) {
      if (seq !== detailSeqRef.current) return
      setDetailError(toHostError(caught).message)
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false)
    }
  }

  useEffect(() => {
    if (initialBotId !== undefined) {
      setCreating(false)
      setSelectedId(initialBotId)
    }
  }, [initialBotId])

  useEffect(() => {
    if (projectId === undefined) return
    setSelectedId(undefined)
    setDetail(undefined)
    setCreating(false)
    void loadList(projectId)
    void loadTemplates(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  useEffect(() => {
    if (projectId === undefined || selectedId === undefined) return
    void loadDetail(projectId, selectedId)
  }, [projectId, selectedId])

  // Poll active runs so status transitions and history update automatically.
  const hasActiveRuns = liveRuns.some((run) => isRunActive(run.state))
  const prevActiveIdsRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    prevActiveIdsRef.current = new Set(liveRuns.filter((run) => isRunActive(run.state)).map((run) => run.botId))
  }, [liveRuns])
  useEffect(() => {
    if (projectId === undefined || !hasActiveRuns) return
    let cancelled = false
    const timer = setInterval(() => {
      void (async () => {
        try {
          const runs = await listBotRuns(projectId)
          if (cancelled) return
          const nextActiveIds = new Set(runs.filter((run) => isRunActive(run.state)).map((run) => run.botId))
          const prevActiveIds = prevActiveIdsRef.current
          const finishedAny = [...prevActiveIds].some((id) => !nextActiveIds.has(id))
          setLiveRuns(runs)
          const currentSelected = selectedIdRef.current
          if (finishedAny) {
            await loadList(projectId)
            if (!cancelled && currentSelected !== undefined && prevActiveIds.has(currentSelected) && !nextActiveIds.has(currentSelected)) {
              await loadDetail(projectId, currentSelected)
            }
          }
        } catch {
          // Ignore transient poll errors.
        }
      })()
    }, RUN_POLL_MS)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, hasActiveRuns])

  if (projects.length === 0 || projectId === undefined) {
    return (
      <main className="agents" aria-label="Bots">
        <div className="agents-empty">
          <EmptyState icon={<Bot size={20} />} title="Open a project first">
            Bots run inside a project with their own <code>SOUL.md</code> instructions and isolated <code>bot:&lt;id&gt;</code> memory.
          </EmptyState>
        </div>
      </main>
    )
  }

  const handleCreated = async (created: BotDetail): Promise<void> => {
    setCreating(false)
    await loadList(projectId)
    setSelectedId(created.bot.id)
    setDetail(created)
  }

  const handleDeleted = async (deletedId: string): Promise<void> => {
    if (selectedId === deletedId) {
      setSelectedId(undefined)
      setDetail(undefined)
    }
    await loadList(projectId)
  }

  const handleUpdated = async (updatedId: string): Promise<void> => {
    await Promise.all([loadList(projectId), loadDetail(projectId, updatedId)])
  }

  return (
    <main className="agents" aria-label="Bots">
      <nav className="agents-list" aria-label="Bots">
        <div className="agents-list-top" data-tauri-drag-region>
          <span className="agents-title">Bots</span>
          <IconButton label="Refresh bots" size="sm" disabled={loading} onClick={() => void loadList(projectId)}>
            {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
          </IconButton>
          <IconButton
            label="New bot"
            size="sm"
            active={creating}
            onClick={() => {
              setCreating(true)
              setSelectedId(undefined)
              setDetail(undefined)
            }}
          >
            <Plus size={14} />
          </IconButton>
        </div>

        <ProjectPicker projects={projects} value={projectId} onChange={setProjectId} />

        <div className="agents-section">
          <span>
            Yours <span className="workflows-count">{bots.length}</span>
          </span>
        </div>

        {error !== undefined ? (
          <p className="agents-note is-error">{error}</p>
        ) : loading && bots.length === 0 ? (
          <p className="agents-note" role="status">
            <Spinner size={12} /> Reading bots…
          </p>
        ) : bots.length === 0 ? (
          <p className="agents-note">No bots yet. Create one from a template or start custom.</p>
        ) : (
          bots.map((bot) => {
            const active = !creating && selectedId === bot.id
            const running = activeRunByBot.get(bot.id)
            return (
              <button
                key={bot.id}
                type="button"
                className={cx("agents-item", active && "is-active")}
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  setCreating(false)
                  setSelectedId(bot.id)
                }}
              >
                <span className="agents-item-title">
                  <span className="agents-item-text">{bot.name}</span>
                  <span className="agents-item-status">
                    <span className={cx("reviews-badge", running !== undefined ? "tone-purple" : bot.state === "on" ? "tone-green" : "tone-gray")}>
                      {running !== undefined ? "Running" : bot.state === "on" ? "On" : "Off"}
                    </span>
                  </span>
                </span>
                <span className="agents-item-meta">
                  {triggerSummary(bot.trigger)}
                  {bot.readOnly === true ? " · Read-only" : ""}
                </span>
              </button>
            )
          })
        )}

        <div className="bots-list-foot">
          {bots.length} {bots.length === 1 ? "bot" : "bots"}
          {readAt !== undefined ? ` · read ${timeAgo(readAt, now)}` : ""}
        </div>
      </nav>

      <section className="agents-detail">
        <div className="agents-detail-top" data-tauri-drag-region />
        {creating ? (
          <CreateBotPane
            projectId={projectId}
            templates={templates}
            initialTemplateId={initialTemplateId}
            onCancel={() => setCreating(false)}
            onCreated={handleCreated}
          />
        ) : selectedId === undefined ? (
          <div className="agents-empty">
            <EmptyState
              icon={<Bot size={20} />}
              title="Pick a bot"
              actions={
                <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
                  New bot
                </Button>
              }
            >
              Each bot keeps its own <code>SOUL.md</code> instructions and isolated <code>bot:&lt;id&gt;</code> memory scope, and always respects approvals and budgets.
            </EmptyState>
          </div>
        ) : detailLoading && detail === undefined ? (
          <div className="agents-empty">
            <div className="pane-loading" role="status">
              <Spinner size={12} /> Loading bot…
            </div>
          </div>
        ) : detailError !== undefined ? (
          <div className="agents-empty">
            <EmptyState
              icon={<Bot size={20} />}
              title="Could not load this bot"
              actions={<Button size="sm" onClick={() => void loadDetail(projectId, selectedId)}>Try again</Button>}
            >
              {detailError}
            </EmptyState>
          </div>
        ) : detail !== undefined ? (
          <BotDetailPane
            projectId={projectId}
            detail={detail}
            activeRun={activeRunByBot.get(detail.bot.id)}
            now={now}
            onUpdated={() => handleUpdated(detail.bot.id)}
            onDeleted={() => handleDeleted(detail.bot.id)}
            onRunStarted={(run) => setLiveRuns((prev) => [run, ...prev.filter((r) => r.runId !== run.runId)])}
          />
        ) : null}
      </section>
    </main>
  )
}

function CreateBotPane({
  projectId,
  templates,
  initialTemplateId,
  editing,
  onCancel,
  onCreated,
}: {
  readonly projectId: string
  readonly templates: readonly BotTemplate[]
  readonly initialTemplateId?: string | undefined
  readonly editing?: BotDetail
  readonly onCancel: () => void
  readonly onCreated: (detail: BotDetail) => Promise<void>
}) {
  const project = projectById(projectId)
  const initialBot = editing?.bot
  const initialSchedule = initialBot?.trigger.kind === "schedule" ? initialBot.trigger.schedule : undefined
  const [selectedTemplateId, setSelectedTemplateId] = useState<string | undefined>()
  const [id, setId] = useState(initialBot?.id ?? "")
  const [name, setName] = useState(initialBot?.name ?? "")
  const [description, setDescription] = useState(initialBot?.description ?? "")
  const [triggerKind, setTriggerKind] = useState<BotTriggerKind>(initialBot?.trigger.kind ?? "manual")
  const [issueLabels, setIssueLabels] = useState(
    initialBot?.trigger.kind === "github-issue-opened" && initialBot.trigger.labels !== undefined
      ? initialBot.trigger.labels.join(", ")
      : "",
  )
  const [scheduleKind, setScheduleKind] = useState<"interval" | "daily" | "weekdays" | "weekly">(initialSchedule?.kind ?? "interval")
  const [scheduleMinutes, setScheduleMinutes] = useState(initialSchedule?.kind === "interval" ? initialSchedule.minutes : 60)
  const [scheduleDay, setScheduleDay] = useState(initialSchedule?.kind === "weekly" ? initialSchedule.day : 1)
  const [scheduleHour, setScheduleHour] = useState(initialSchedule !== undefined && initialSchedule.kind !== "interval" ? initialSchedule.hour : 9)
  const [scheduleMinute, setScheduleMinute] = useState(initialSchedule !== undefined && initialSchedule.kind !== "interval" ? initialSchedule.minute : 0)
  const [where, setWhere] = useState<"worktree" | "checkout">(initialBot?.where ?? "worktree")
  const [readOnly, setReadOnly] = useState(initialBot !== undefined ? initialBot.readOnly === true : true)
  const [maxMinutes, setMaxMinutes] = useState(initialBot?.budget.maxMinutes ?? 20)
  const [maxRunsPerHour, setMaxRunsPerHour] = useState(initialBot?.budget.maxRunsPerHour ?? 6)
  const [soul, setSoul] = useState(editing?.soul ?? "")
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const applyTemplate = (template: BotTemplate): void => {
    setSelectedTemplateId(template.id)
    setId(template.id)
    setName(template.name)
    setDescription(template.description)
    setTriggerKind(template.trigger.kind)
    setIssueLabels(template.trigger.kind === "github-issue-opened" && template.trigger.labels !== undefined ? template.trigger.labels.join(", ") : "")
    if (template.trigger.kind === "schedule") {
      setScheduleKind(template.trigger.schedule.kind)
      if (template.trigger.schedule.kind === "interval") {
        setScheduleMinutes(template.trigger.schedule.minutes)
      } else {
        setScheduleHour(template.trigger.schedule.hour)
        setScheduleMinute(template.trigger.schedule.minute)
        if (template.trigger.schedule.kind === "weekly") setScheduleDay(template.trigger.schedule.day)
      }
    }
    setWhere(template.where)
    setReadOnly(template.readOnly === true)
    setMaxMinutes(template.budget.maxMinutes)
    setMaxRunsPerHour(template.budget.maxRunsPerHour)
    setSoul(template.soul)
    setError(undefined)
  }

  useEffect(() => {
    if (editing !== undefined || initialTemplateId === undefined || selectedTemplateId !== undefined) return
    const match = templates.find((item) => item.id === initialTemplateId)
    if (match !== undefined) applyTemplate(match)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialTemplateId, templates, editing, selectedTemplateId])

  const buildTrigger = (): BotTrigger => {
    switch (triggerKind) {
      case "manual":
      case "pr-opened":
      case "pr-review-requested":
      case "webhook":
        return { kind: triggerKind }
      case "schedule":
        if (scheduleKind === "interval") {
          return { kind: "schedule", schedule: { kind: "interval", minutes: Math.max(5, Math.min(10_080, Math.round(scheduleMinutes) || 60)) } }
        }
        if (scheduleKind === "weekly") {
          return { kind: "schedule", schedule: { kind: "weekly", day: scheduleDay, hour: scheduleHour, minute: scheduleMinute } }
        }
        return { kind: "schedule", schedule: { kind: scheduleKind, hour: scheduleHour, minute: scheduleMinute } }
      case "github-issue-opened": {
        const labels = issueLabels
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
        return labels.length > 0 ? { kind: "github-issue-opened", labels } : { kind: "github-issue-opened" }
      }
    }
  }

  const submit = async (): Promise<void> => {
    const cleanId = id.trim()
    const cleanName = name.trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(cleanId)) {
      setError("Bot ID must be 1–64 letters, digits, dashes, or underscores.")
      return
    }
    if (cleanName.length === 0) {
      setError("Bot name is required.")
      return
    }
    setSubmitting(true)
    setError(undefined)
    try {
      const created = await saveBot(
        projectId,
        {
          id: cleanId,
          name: cleanName,
          ...(description.trim().length > 0 ? { description: description.trim() } : {}),
          state: initialBot?.state ?? "off",
          trigger: buildTrigger(),
          role: initialBot?.role ?? { route: "native", access: "ask" },
          where,
          ...(readOnly ? { readOnly: true as const } : {}),
          budget: {
            maxMinutes: Math.max(1, Math.min(240, Math.round(maxMinutes) || 20)),
            maxRunsPerHour: Math.max(1, Math.min(60, Math.round(maxRunsPerHour) || 6)),
          },
        },
        soul,
      )
      toast("success", `Saved bot "${created.bot.name}"`)
      await onCreated(created)
    } catch (caught) {
      setError(toHostError(caught).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form
      className="agents-body"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <header className="agents-page-head">
        <div className="agents-row">
          <div>
            <h1>{editing !== undefined ? `Edit ${editing.bot.name}` : "New bot"}</h1>
            {project !== undefined && <p>Runs in {project.name} with its own SOUL.md instructions and isolated memory.</p>}
          </div>
          <span className="agents-spacer" />
          <IconButton label="Close" size="sm" onClick={onCancel} disabled={submitting}>
            <X size={16} />
          </IconButton>
        </div>
      </header>

      {error !== undefined && (
        <p className="form-warning" role="alert">
          <CircleAlert size={14} /> {error}
        </p>
      )}

      {editing === undefined && templates.length > 0 && (
        <section className="agents-card" aria-label="Starter templates">
          <div className="agents-card-head">
            <h2>Starter templates</h2>
            <span>Click a template to prefill</span>
          </div>
          <div className="bots-templates-grid">
            {templates.map((template) => (
              <button
                key={template.id}
                type="button"
                className={cx("bots-template-card", selectedTemplateId === template.id && "is-selected")}
                onClick={() => applyTemplate(template)}
              >
                <span className="bots-template-title">{template.name}</span>
                <span className="bots-template-desc">{template.description}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>Identity and trigger</h2>
        </div>

        <div className="field-row">
          <label className="field grow">
            <span className="field-label">ID</span>
            <input
              className="input mono"
              maxLength={64}
              placeholder="issue-triager"
              disabled={editing !== undefined}
              value={id}
              onChange={(event) => setId(event.target.value)}
            />
          </label>
          <label className="field grow">
            <span className="field-label">Name</span>
            <input
              className="input"
              maxLength={80}
              placeholder="Issue Triager"
              value={name}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
        </div>

        <label className="field">
          <span className="field-label">Description</span>
          <input
            className="input"
            maxLength={500}
            placeholder="What this bot watches and produces"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>

        <div className="field-row">
          <div className="field grow">
            <span className="field-label">Trigger</span>
            <Select
              label="Trigger"
              value={triggerKind}
              onChange={(next) => setTriggerKind(next as BotTriggerKind)}
            >
              <option value="manual">Manual</option>
              <option value="github-issue-opened">GitHub issue opened</option>
              <option value="pr-review-requested">PR review requested</option>
              <option value="pr-opened">PR opened</option>
              <option value="schedule">Schedule</option>
              <option value="webhook">Webhook</option>
            </Select>
          </div>
          <div className="field grow">
            <span className="field-label">Workspace</span>
            <Select
              label="Workspace"
              value={where}
              onChange={(next) => setWhere(next as "worktree" | "checkout")}
            >
              <option value="worktree">Isolated worktree</option>
              <option value="checkout">Project checkout</option>
            </Select>
          </div>
        </div>

        {triggerKind === "github-issue-opened" && (
          <label className="field">
            <span className="field-label">Filter issue labels (optional, comma-separated)</span>
            <input
              className="input"
              placeholder="bug, triage"
              value={issueLabels}
              onChange={(event) => setIssueLabels(event.target.value)}
            />
          </label>
        )}

        {triggerKind === "schedule" && (
          <div className="field">
            <span className="field-label">Schedule</span>
            <div className="schedule">
              <Segmented
                label="Schedule kind"
                size="sm"
                value={scheduleKind}
                onChange={setScheduleKind}
                options={[
                  { value: "interval", label: "Every" },
                  { value: "daily", label: "Daily" },
                  { value: "weekdays", label: "Weekdays" },
                  { value: "weekly", label: "Weekly" },
                ]}
              />
              {scheduleKind === "interval" ? (
                <input
                  className="input"
                  type="number"
                  min={5}
                  max={10080}
                  aria-label="Interval minutes"
                  value={scheduleMinutes}
                  onChange={(event) => setScheduleMinutes(Number(event.target.value))}
                />
              ) : (
                <>
                  {scheduleKind === "weekly" && (
                    <Select label="Day" value={scheduleDay} onChange={(next) => setScheduleDay(Number(next))}>
                      {["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((day, at) => (
                        <option key={day} value={at}>
                          {day}
                        </option>
                      ))}
                    </Select>
                  )}
                  <input
                    className="input time"
                    type="time"
                    aria-label="Time"
                    value={`${pad2(scheduleHour)}:${pad2(scheduleMinute)}`}
                    onChange={(event) => {
                      const [hour, minute] = event.target.value.split(":").map(Number)
                      if (hour !== undefined && minute !== undefined && Number.isFinite(hour) && Number.isFinite(minute)) {
                        setScheduleHour(hour)
                        setScheduleMinute(minute)
                      }
                    }}
                  />
                </>
              )}
            </div>
          </div>
        )}
      </section>

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>Safety and budget</h2>
        </div>

        <div className="field-row">
          <label className="field grow">
            <span className="field-label">Max minutes per run</span>
            <input
              className="input"
              type="number"
              min={1}
              max={240}
              value={maxMinutes}
              onChange={(event) => setMaxMinutes(Number(event.target.value))}
            />
          </label>
          <label className="field grow">
            <span className="field-label">Max runs per hour</span>
            <input
              className="input"
              type="number"
              min={1}
              max={60}
              value={maxRunsPerHour}
              onChange={(event) => setMaxRunsPerHour(Number(event.target.value))}
            />
          </label>
        </div>

        <div className="agents-toggle-row">
          <div>
            <span className="agents-toggle-title">Read-only mode</span>
            <span className="agents-toggle-hint">Runs in plan mode with ask-first permissions so the bot cannot edit files or push changes.</span>
          </div>
          <Toggle label="Read-only mode" checked={readOnly} onChange={setReadOnly} />
        </div>
      </section>

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>SOUL.md</h2>
          <span>
            {soul.length} / {MAX_SOUL_CHARS}
          </span>
        </div>
        <textarea
          className="textarea bots-soul"
          rows={10}
          maxLength={MAX_SOUL_CHARS}
          aria-label="SOUL.md instructions"
          placeholder={"# Persona\nDescribe how this bot thinks, what it checks, and its boundaries."}
          value={soul}
          onChange={(event) => setSoul(event.target.value)}
        />
      </section>

      <div className="agents-row agents-editor-foot">
        <span className="agents-spacer" />
        <Button type="button" onClick={onCancel} disabled={submitting}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" loading={submitting}>
          Save bot
        </Button>
      </div>
    </form>
  )
}

function BotDetailPane({
  projectId,
  detail,
  activeRun,
  now,
  onUpdated,
  onDeleted,
  onRunStarted,
}: {
  readonly projectId: string
  readonly detail: BotDetail
  readonly activeRun: BotRunStatus | undefined
  readonly now: number
  readonly onUpdated: () => Promise<void>
  readonly onDeleted: () => Promise<void>
  readonly onRunStarted: (run: BotRunStatus) => void
}) {
  const { bot } = detail
  const [editingBot, setEditingBot] = useState(false)
  const [soulDraft, setSoulDraft] = useState(detail.soul)
  const [runInput, setRunInput] = useState("")
  const [busy, setBusy] = useState<"soul" | "enable" | "run" | "stop" | "delete" | undefined>()

  useEffect(() => {
    setEditingBot(false)
    setSoulDraft(detail.soul)
  }, [detail.bot.id, detail.soul])

  useEffect(() => {
    setRunInput("")
  }, [detail.bot.id])

  if (editingBot) {
    return (
      <CreateBotPane
        projectId={projectId}
        templates={[]}
        editing={detail}
        onCancel={() => setEditingBot(false)}
        onCreated={async () => {
          setEditingBot(false)
          await onUpdated()
        }}
      />
    )
  }

  const soulDirty = soulDraft !== detail.soul

  const handleSaveSoul = async (): Promise<void> => {
    setBusy("soul")
    try {
      await saveBotSoul(projectId, bot.id, soulDraft)
      toast("success", `Saved SOUL.md for ${bot.name}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const handleToggleEnabled = async (): Promise<void> => {
    setBusy("enable")
    try {
      const nextOn = bot.state !== "on"
      await setBotEnabled(projectId, bot.id, nextOn)
      toast("success", nextOn ? `Enabled ${bot.name}` : `Disabled ${bot.name}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const handleRun = async (): Promise<void> => {
    setBusy("run")
    try {
      const started = await startBotRun(projectId, bot.id, runInput)
      setRunInput("")
      onRunStarted(started)
      toast("success", `Started ${bot.name}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const handleStop = async (): Promise<void> => {
    if (activeRun === undefined) return
    setBusy("stop")
    try {
      await stopBotRun(projectId, activeRun.runId)
      const latest = await getBotRunStatus(projectId, activeRun.runId).catch(() => undefined)
      if (latest !== undefined) onRunStarted(latest)
      toast("info", `Stopped ${bot.name}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const confirmDelete = (): void => {
    set({
      dialog: {
        kind: "confirm",
        title: `Delete "${bot.name}"?`,
        body: "This removes the bot manifest and SOUL.md from disk. Any active run will be stopped first.",
        confirm: "Delete bot",
        danger: true,
        onConfirm: () => {
          void (async () => {
            setBusy("delete")
            try {
              await deleteBot(projectId, bot.id)
              toast("success", `Deleted ${bot.name}`)
              await onDeleted()
            } catch (caught) {
              toast("error", toHostError(caught).message)
            } finally {
              setBusy(undefined)
            }
          })()
        },
      },
    })
  }

  return (
    <div className="agents-body">
      <header className="agents-run-head">
        <div className="agents-run-top">
          <div className="agents-run-title">
            <h1>{bot.name}</h1>
            <span className={cx("reviews-badge", activeRun !== undefined ? "tone-purple" : bot.state === "on" ? "tone-green" : "tone-gray")}>
              {activeRun !== undefined ? "Running" : bot.state === "on" ? "On" : "Off"}
            </span>
          </div>
          <span className="agents-spacer" />
          <Button
            size="sm"
            icon={<Pencil size={14} />}
            disabled={busy !== undefined}
            onClick={() => setEditingBot(true)}
          >
            Edit
          </Button>
          <Button
            size="sm"
            icon={<Power size={14} />}
            loading={busy === "enable"}
            disabled={busy !== undefined && busy !== "enable"}
            onClick={() => void handleToggleEnabled()}
          >
            {bot.state === "on" ? "Disable" : "Enable"}
          </Button>
          {activeRun !== undefined ? (
            <Button
              size="sm"
              variant="danger"
              icon={<Square size={14} />}
              loading={busy === "stop"}
              onClick={() => void handleStop()}
            >
              Stop run
            </Button>
          ) : (
            <Button
              size="sm"
              variant="primary"
              icon={<Play size={14} />}
              loading={busy === "run"}
              disabled={busy !== undefined && busy !== "run"}
              onClick={() => void handleRun()}
            >
              Run now
            </Button>
          )}
          <Button
            size="sm"
            icon={<Trash2 size={14} />}
            loading={busy === "delete"}
            disabled={busy !== undefined && busy !== "delete"}
            onClick={confirmDelete}
          >
            Delete
          </Button>
        </div>
        {bot.description !== undefined && <p className="muted">{bot.description}</p>}
      </header>

      {activeRun !== undefined && (
        <div className="bots-active-banner" role="status">
          <span className="bots-active-banner-text">
            <Spinner size={12} />
            <span>
              Active run ({activeRun.trigger}
              {activeRun.ref !== undefined ? ` · ${activeRun.ref}` : ""}) started {timeAgo(activeRun.startedAt, now)}
            </span>
          </span>
          <Button size="sm" variant="danger" icon={<Square size={12} />} loading={busy === "stop"} onClick={() => void handleStop()}>
            Stop
          </Button>
        </div>
      )}

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>Configuration</h2>
          <button
            type="button"
            className="link-button mono"
            onClick={() => set({ settings: "memory" })}
          >
            {bot.memoryScope}
          </button>
        </div>
        <div className="bots-config-grid">
          <div className="bots-config-item">
            <span className="bots-config-label">ID</span>
            <span className="bots-config-value mono">{bot.id}</span>
          </div>
          <div className="bots-config-item">
            <span className="bots-config-label">Trigger</span>
            <span className="bots-config-value">{triggerSummary(bot.trigger)}</span>
          </div>
          <div className="bots-config-item">
            <span className="bots-config-label">Workspace</span>
            <span className="bots-config-value">{bot.where === "worktree" ? "Isolated worktree" : "Project checkout"}</span>
          </div>
          <div className="bots-config-item">
            <span className="bots-config-label">Safety</span>
            <span className="bots-config-value">
              <Shield size={12} aria-hidden="true" />
              {bot.readOnly === true ? "Read-only (plan + ask)" : `Role access: ${bot.role.access ?? "ask"}`}
            </span>
          </div>
          <div className="bots-config-item">
            <span className="bots-config-label">Budget</span>
            <span className="bots-config-value">
              {bot.budget.maxMinutes}m / run · {bot.budget.maxRunsPerHour}/hr
            </span>
          </div>
          <div className="bots-config-item">
            <span className="bots-config-label">Route</span>
            <span className="bots-config-value">{bot.role.route}</span>
          </div>
        </div>
      </section>

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>Manual run</h2>
        </div>
        <form
          className="agents-row"
          onSubmit={(event) => {
            event.preventDefault()
            void handleRun()
          }}
        >
          <input
            className="input grow"
            maxLength={16_384}
            placeholder="Optional prompt or context for this run…"
            aria-label="Manual run prompt"
            value={runInput}
            disabled={activeRun !== undefined || busy !== undefined}
            onChange={(event) => setRunInput(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            variant="primary"
            icon={<Play size={14} />}
            loading={busy === "run"}
            disabled={activeRun !== undefined || (busy !== undefined && busy !== "run")}
          >
            Run
          </Button>
        </form>
      </section>

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>SOUL.md</h2>
          <span>
            {soulDraft.length} / {MAX_SOUL_CHARS}
            {soulDirty ? " · unsaved" : ""}
          </span>
        </div>
        <textarea
          className="textarea bots-soul"
          rows={12}
          maxLength={MAX_SOUL_CHARS}
          aria-label="SOUL.md instructions"
          value={soulDraft}
          onChange={(event) => setSoulDraft(event.target.value)}
        />
        <div className="agents-row">
          <span className="agents-spacer" />
          <Button size="sm" disabled={!soulDirty || busy === "soul"} onClick={() => setSoulDraft(detail.soul)}>
            Reset
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Save size={14} />}
            loading={busy === "soul"}
            disabled={!soulDirty || (busy !== undefined && busy !== "soul")}
            onClick={() => void handleSaveSoul()}
          >
            Save SOUL.md
          </Button>
        </div>
      </section>

      <section className="agents-card">
        <div className="agents-card-head">
          <h2>Recent runs</h2>
          <span>{bot.runs.length}</span>
        </div>
        {bot.runs.length === 0 ? (
          <p className="muted">No runs recorded yet.</p>
        ) : (
          <ul className="bots-runs-list">
            {bot.runs.map((run) => (
              <li key={run.runId} className="bots-run-row">
                <span className="bots-run-main">
                  <span className={cx("reviews-badge", runTone(run.state))}>{run.state}</span>
                  <span>{run.trigger}</span>
                  {run.ref !== undefined && <span className="muted">· {run.ref}</span>}
                  {run.error !== undefined && <span className="muted">· {run.error}</span>}
                </span>
                <span className="muted">{relativeTime(run.startedAt, now)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}

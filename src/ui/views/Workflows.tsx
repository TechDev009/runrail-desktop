import {
  ArrowDown,
  ArrowUp,
  Check,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleStop,
  CircleX,
  CornerDownRight,
  GitPullRequest,
  Link,
  LoaderCircle,
  MessagesSquare,
  Play,
  Plus,
  Repeat,
  Send,
  Sparkles,
  Trash2,
  Workflow,
  X,
} from "lucide-react"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { confirmAction } from "../../app/actions"
import { useCatalog } from "../../app/catalog"
import { readCheckCommand } from "../../app/checks"
import { hookUrl, makeHook, removeHook, usePhone } from "../../app/phone"
import { BACKEND_LABELS, PERMISSION_LABELS, type PermissionPreset } from "../../app/persist"
import type { Selection } from "../../app/picker"
import { loadSetups, roleSelection, useSetups } from "../../app/setups"
import { useWords } from "../../app/platformWords"
import { openUrl } from "../../app/actions"
import { activeProject, openThread, projectById, set, startSelection, toast, useApp } from "../../app/store"
import {
  active,
  answerWorkflow,
  approveWorkflow,
  deleteWorkflow,
  describeSchedule,
  describeTrigger,
  draftOf,
  enableWorkflow,
  loadWorkflows,
  loadWorkflowTemplates,
  runWorkflow,
  saveWorkflow,
  stopWorkflowRun,
  withValidRetries,
  useWorkflows,
  type WorkflowDraft,
} from "../../app/workflowRuns"
import { toHostError } from "../../host"
import { duration, timeAgo } from "../../lib/format"
import { isWorkflowEvalEligible, type SetupInfo, type SetupRole, type WorkflowInfo, type WorkflowRun, type WorkflowRunRecord, type WorkflowSchedule, type WorkflowStep, type WorkflowTemplate, type WorkflowTrigger } from "../../protocol/schemas"
import { Button, CopyButton, cx, EmptyState, IconButton, Menu, ProjectBadge, Segmented, Select, Spinner, Tabs, Toggle, useTicker } from "../common"
import { buildWorkflowGraph } from "../../app/workflowGraph"
import { templateDraft, WORKFLOW_TEMPLATES } from "../../app/workflowTemplates"
import { RunsOnSelect } from "../RunsOnSelect"
import { ProjectPicker } from "./ProjectPicker"

/**
 * Workflows: a trigger and a vertical list of steps with side branches. The engine
 * runs them; this screen lists them, edits them, approves what agents propose, runs one by hand,
 * and answers a run's approvals.
 */

const NEW = "new"
const MEMORY_SCOPE_RE = /^bot:[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

export type WorkflowFilter = "all" | "task" | "always-on" | "scheduled" | "proposed"

function matchesFilter(workflow: WorkflowInfo, filter: WorkflowFilter): boolean {
  if (filter === "all") return true
  if (filter === "proposed") return workflow.state === "proposed"
  if (filter === "task") return workflow.input === "task" || workflow.kind === "setup"
  if (filter === "always-on") return workflow.kind === "bot" || workflow.persona !== undefined || workflow.trigger.kind === "pr-review-requested" || workflow.trigger.kind === "pr-opened" || workflow.trigger.kind === "github-issue-opened" || workflow.trigger.kind === "webhook"
  return workflow.trigger.kind === "schedule"
}

export function WorkflowsView({
  projectId: wantedProject,
  workflowId,
  runId,
  initialFilter,
  initialTemplate,
}: {
  readonly projectId?: string | undefined
  readonly workflowId?: string | undefined
  readonly runId?: string | undefined
  readonly initialFilter?: WorkflowFilter | undefined
  readonly initialTemplate?: string | undefined
}) {
  const projects = useApp((state) => state.projects)
  const words = useWords()
  const [projectId, setProjectId] = useState(() => wantedProject ?? activeProject()?.id ?? projects[0]?.id)
  const [selected, setSelected] = useState<string | undefined>(initialTemplate !== undefined && workflowId === undefined ? NEW : workflowId)
  const [template, setTemplate] = useState<string | undefined>(initialTemplate)
  const [engineTemplates, setEngineTemplates] = useState<readonly WorkflowTemplate[]>([])
  const [filter, setFilter] = useState<WorkflowFilter>(initialFilter ?? "all")
  const listing = useWorkflows((state) => (projectId === undefined ? undefined : state.byProject[projectId]))
  const liveRuns = useWorkflows((state) => state.runs)
  const now = useTicker(
    Object.values(liveRuns).some((entry) => active(entry.run)),
    1_000,
  )

  useEffect(() => {
    if (wantedProject !== undefined) setProjectId(wantedProject)
    if (workflowId !== undefined) setSelected(workflowId)
  }, [wantedProject, workflowId])
  useEffect(() => {
    if (initialFilter !== undefined) setFilter(initialFilter)
  }, [initialFilter])
  useEffect(() => {
    if (initialTemplate !== undefined && workflowId === undefined) {
      setTemplate(initialTemplate)
      setSelected(NEW)
    }
  }, [initialTemplate, workflowId])
  useEffect(() => {
    if (projectId === undefined) return
    void loadWorkflows(projectId)
    void loadSetups(projectId)
    let cancelled = false
    void loadWorkflowTemplates(projectId).then((loaded) => {
      if (!cancelled) setEngineTemplates(loaded)
    })
    return () => {
      cancelled = true
    }
  }, [projectId])

  const workflows = listing?.workflows ?? []
  const filterCounts = useMemo(
    () => ({
      all: workflows.length,
      task: workflows.filter((item) => matchesFilter(item, "task")).length,
      "always-on": workflows.filter((item) => matchesFilter(item, "always-on")).length,
      scheduled: workflows.filter((item) => matchesFilter(item, "scheduled")).length,
      proposed: workflows.filter((item) => matchesFilter(item, "proposed")).length,
    }),
    [workflows],
  )
  const filtered = useMemo(() => workflows.filter((item) => matchesFilter(item, filter)), [workflows, filter])
  const proposed = filtered.filter((item) => item.state === "proposed")
  const yours = filtered.filter((item) => item.state !== "proposed")
  const current = workflows.find((item) => item.id === selected)
  const chosenEngineTemplate = engineTemplates.find((item) => item.id === template)
  const templateOptions: readonly { readonly id: string; readonly name: string; readonly summary: string }[] = useMemo(() => {
    const fromEngine = engineTemplates.map((item) => ({ id: item.id, name: item.name, summary: item.description }))
    const seen = new Set(fromEngine.map((item) => item.id))
    const fallback = WORKFLOW_TEMPLATES.filter((item) => !seen.has(item.id)).map((item) => ({ id: item.id, name: item.name, summary: item.summary }))
    return [...fromEngine, ...fallback]
  }, [engineTemplates])

  if (projectId === undefined)
    return (
      <main className="agents" aria-label="Workflows">
        <div className="agents-empty">
          <EmptyState icon={<Workflow size={20} />} title="Add a project first">
            A workflow runs in a project. Add one from the threads list.
          </EmptyState>
        </div>
      </main>
    )

  const filters: readonly { readonly id: WorkflowFilter; readonly label: string }[] = [
    { id: "all", label: "All" },
    { id: "task", label: "Task runners" },
    { id: "always-on", label: "Always-on" },
    { id: "scheduled", label: "Scheduled" },
    { id: "proposed", label: "Proposed" },
  ]

  return (
    <main className="agents workflows" aria-label="Workflows">
      <nav className="agents-list" aria-label="Workflows">
        <div className="agents-list-top" data-tauri-drag-region>
          <span className="agents-title">Workflows</span>
          <IconButton label="New workflow" size="sm" onClick={() => { setTemplate(undefined); setSelected(NEW) }}>
            <Plus size={14} />
          </IconButton>
        </div>
        <ProjectPicker
          projects={projects}
          value={projectId}
          onChange={(id) => {
            setProjectId(id)
            setSelected(undefined)
          }}
        />
        <div className="workflows-filters" role="group" aria-label="Filter workflows">
          {filters.map((item) => (
            <button
              key={item.id}
              type="button"
              className={cx("workflows-filter", filter === item.id && "is-active")}
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
            >
              <span>{item.label}</span>
              {filterCounts[item.id] > 0 && <span className="workflows-count">{filterCounts[item.id]}</span>}
            </button>
          ))}
        </div>
        {listing?.state === "error" && <p className="agents-note is-error">{listing.message}</p>}
        {listing?.state === "loading" && workflows.length === 0 && (
          <p className="agents-note" role="status">
            <Spinner size={12} /> Reading workflows…
          </p>
        )}
        {proposed.length > 0 && (
          <>
            <div className="agents-section">
              <span>
                Proposed by agents <span className="workflows-count">{proposed.length}</span>
              </span>
            </div>
            {proposed.map((item) => (
              <WorkflowItem key={item.id} workflow={item} active={item.id === selected} now={now} onSelect={() => setSelected(item.id)} />
            ))}
          </>
        )}
        <div className="agents-section">
          <span>
            {filter === "all" ? "Yours" : filters.find((item) => item.id === filter)?.label ?? "Yours"} <span className="workflows-count">{yours.length}</span>
          </span>
        </div>
        {listing?.state === "ready" && yours.length === 0 && (
          <p className="agents-note">
            {filter === "all"
              ? "No workflows yet. A workflow runs steps on a schedule, on a GitHub event, when you give it a task, or when you start it."
              : "No workflows match this filter."}
          </p>
        )}
        {yours.map((item) => (
          <WorkflowItem key={item.id} workflow={item} active={item.id === selected} now={now} onSelect={() => setSelected(item.id)} />
        ))}
      </nav>
      <section className="agents-detail">
        <div className="agents-detail-top" data-tauri-drag-region />
        {selected === NEW ? (
          <WorkflowDetail key={`${projectId}:new:${template ?? ""}`} template={template} engineTemplate={chosenEngineTemplate} projectId={projectId} now={now} onSaved={setSelected} onDeleted={() => setSelected(undefined)} onCancel={() => setSelected(undefined)} />
        ) : current !== undefined ? (
          <WorkflowDetail key={`${projectId}:${current.id}`} projectId={projectId} workflow={current} runId={runId} now={now} onSaved={setSelected} onDeleted={() => setSelected(undefined)} />
        ) : (
          <div className="agents-empty">
            <EmptyState
              icon={<Workflow size={20} />}
              title="Workflows, task runners, and always-on bots"
              actions={
                <>
                  <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => { setTemplate(undefined); setSelected(NEW) }}>
                    New workflow
                  </Button>
                  {templateOptions.map((item) => (
                    <Button key={item.id} size="sm" title={item.summary} onClick={() => { setTemplate(item.id); setSelected(NEW) }}>
                      {item.name}
                    </Button>
                  ))}
                </>
              }
            >
              A trigger, then steps: an agent, a planner/executor/reviewer team, or a setup does the work, a check proves it, a decision or approval gates what comes next, and an action opens a pull request or notifies you. Runs on this {words.computer} while Runrail is open.
            </EmptyState>
          </div>
        )}
      </section>
    </main>
  )
}

function WorkflowItem({ workflow, active: isActive, now, onSelect }: { readonly workflow: WorkflowInfo; readonly active: boolean; readonly now: number; readonly onSelect: () => void }) {
  const chip = chipOf(workflow)
  return (
    <button type="button" className={cx("agents-item", isActive && "is-active")} onClick={onSelect}>
      <span className="agents-item-title">
        {workflow.state === "proposed" && <Sparkles size={12} className="tone-amber" aria-hidden />}
        <span className="workflows-item-name">{workflow.name}</span>
        {chip !== undefined && <span className={cx("workflows-chip", `is-${chip.toLowerCase()}`)}>{chip}</span>}
      </span>
      <span className="agents-item-meta">
        {workflow.state === "proposed" ? `From the thread "${workflow.proposedBy?.thread ?? "a thread"}" · not on` : `${describeTrigger(workflow.trigger)} · ${lastLine(workflow.runs[0], now)}`}
      </span>
    </button>
  )
}

function chipOf(workflow: WorkflowInfo): "On" | "Off" | "Manual" | undefined {
  if (workflow.state === "proposed") return undefined
  if (workflow.trigger.kind === "manual") return "Manual"
  return workflow.state === "on" ? "On" : "Off"
}

export function lastLine(run: WorkflowRunRecord | undefined, now: number): string {
  if (run === undefined) return "not run yet"
  if (run.state === "running" || run.state === "waiting") return "running now"
  if (run.state === "succeeded") return `last ran ${timeAgo(run.endedAt ?? run.startedAt, now)}`
  if (run.state === "stopped") return "last run stopped"
  return run.error === "WORKFLOW_CHECK_FAILED" ? "last run failed its check" : run.error === "WORKFLOW_INTERRUPTED" ? "last run ended with the app" : "last run failed"
}

// ---------------------------------------------------------------------------------------------
// One workflow: steps and runs

function blankDraft(runsOn: SetupRole, git: boolean): WorkflowDraft {
  return {
    id: `wf-${Date.now().toString(36)}`,
    name: "New workflow",
    state: "off",
    trigger: { kind: "manual" },
    where: git ? "worktree" : "checkout",
    steps: [{ id: "work", kind: "agent", title: "Do the work", prompt: "", runsOn: { ...runsOn, access: "auto-edit" } }],
    budget: { maxMinutes: 120 },
  }
}

function toRole(selection: Selection): SetupRole {
  return { route: selection.backend as SetupRole["route"], ...(selection.model === undefined ? {} : { model: selection.model }), ...(selection.connectionId === undefined ? {} : { connectionId: selection.connectionId }) }
}

function WorkflowDetail({
  projectId,
  template,
  engineTemplate,
  workflow,
  runId,
  now,
  onSaved,
  onDeleted,
  onCancel,
}: {
  readonly projectId: string
  readonly template?: string | undefined
  readonly engineTemplate?: WorkflowTemplate | undefined
  readonly workflow?: WorkflowInfo
  readonly runId?: string | undefined
  readonly now: number
  readonly onSaved: (id: string) => void
  readonly onDeleted: () => void
  readonly onCancel?: () => void
}) {
  const prefs = useApp((state) => state.prefs)
  const words = useWords()
  const project = projectById(projectId)
  const [tab, setTab] = useState<"steps" | "runs">(runId === undefined ? "steps" : "runs")
  const [taskInput, setTaskInput] = useState("")
  const [draft, setDraft] = useState<WorkflowDraft>(() => {
    if (workflow !== undefined) return draftOf(workflow)
    if (engineTemplate !== undefined) {
      const { id: _id, ...rest } = engineTemplate.workflow
      return { ...rest, id: `${engineTemplate.id}-${Date.now().toString(36)}`, where: project?.git === true ? rest.where : "checkout" }
    }
    return templateDraft(template, toRole(startSelection(prefs)), project?.git === true) ?? blankDraft(toRole(startSelection(prefs)), project?.git === true)
  })
  const [focus, setFocus] = useState<string>(() => (workflow === undefined && template === undefined ? (draft.steps[0]?.id ?? "trigger") : "trigger"))
  const [busy, setBusy] = useState<"save" | "run" | "approve">()
  const [error, setError] = useState<string>()
  const saved = workflow === undefined ? undefined : draftOf(workflow)
  const dirty = saved === undefined || JSON.stringify(saved) !== JSON.stringify(draft)
  const proposedWorkflow = workflow?.state === "proposed"
  const setups = useSetups((state) => state.byProject[projectId]?.setups ?? [])
  const unrecorded = useWorkflows(
    (state) => Object.values(state.runs).filter((entry) => entry.projectId === projectId && entry.run.workflowId === workflow?.id && workflow.runs.every((record) => record.runId !== entry.run.runId)).length,
  )

  useEffect(() => {
    if (runId !== undefined) setTab("runs")
  }, [runId])

  const act = async (kind: "save" | "run" | "approve", work: () => Promise<void>): Promise<void> => {
    setBusy(kind)
    setError(undefined)
    try {
      await work()
    } catch (cause) {
      setError(toHostError(cause).message)
    } finally {
      setBusy(undefined)
    }
  }
  const validateDraft = (): readonly { readonly stepId: string; readonly message: string }[] => {
    const problems: { stepId: string; message: string }[] = []
    if (draft.trigger.kind === "github-issue-opened" && draft.trigger.labels !== undefined) {
      for (const label of draft.trigger.labels) {
        if (label.startsWith("-")) {
          problems.push({ stepId: "trigger", message: `Issue label "${label}" cannot start with "-".` })
        } else if (label.length > 64) {
          problems.push({ stepId: "trigger", message: `Issue label "${label.slice(0, 20)}…" is longer than 64 characters.` })
        }
      }
    }
    if (draft.persona?.memoryScope !== undefined && draft.persona.memoryScope.length > 0 && !MEMORY_SCOPE_RE.test(draft.persona.memoryScope)) {
      problems.push({ stepId: "trigger", message: "Memory scope must look like bot:name (letters, digits, dashes, or underscores)." })
    }
    for (const step of draft.steps) {
      if (step.kind === "agent" && step.prompt.trim().length === 0 && draft.input !== "task") {
        problems.push({ stepId: step.id, message: `Add a prompt to "${step.title.trim() || "Do the work"}".` })
      } else if (step.kind === "setup" && (step.setupId.length === 0 || (step.task.trim().length === 0 && draft.input !== "task"))) {
        problems.push({ stepId: step.id, message: `Pick a setup and task for "${step.title.trim() || "this step"}".` })
      } else if (step.kind === "check" && step.command.trim().length === 0) {
        problems.push({ stepId: step.id, message: `Add a command for "${step.title.trim() || "this check"}".` })
      }
    }
    return problems
  }
  const save = (): Promise<WorkflowInfo | undefined> => {
    const problems = validateDraft()
    if (problems.length > 0) {
      const first = problems[0]!
      setFocus(first.stepId)
      setError(problems.length === 1 ? first.message : `${problems.length} steps need attention: ${problems.map((p) => p.message).join(" ")}`)
      return Promise.resolve(undefined)
    }
    return new Promise((resolve) => {
      let savedInfo: WorkflowInfo | undefined
      void act("save", async () => {
        const stored = await saveWorkflow(projectId, { ...draft, name: draft.name.trim() })
        savedInfo = stored
        setDraft(draftOf(stored))
        toast("success", `Saved ${stored.name}`)
        onSaved(stored.id)
      }).then(() => resolve(savedInfo))
    })
  }
  const saveAndRun = async (): Promise<void> => {
    const stored = await save()
    if (stored === undefined) return
    await act("run", async () => {
      await runWorkflow(projectId, stored.id)
      setTab("runs")
    })
  }
  const runOnce = (task?: string): Promise<void> =>
    act("run", async () => {
      if (workflow === undefined) return
      const trimmed = task?.trim()
      await runWorkflow(projectId, workflow.id, "manual", trimmed !== undefined && trimmed.length > 0 ? { task: trimmed } : undefined)
      if (trimmed !== undefined && trimmed.length > 0) setTaskInput("")
      setTab("runs")
    })

  return (
    <div className="agents-body workflows-body">
      {proposedWorkflow && workflow !== undefined && (
        <section className="workflows-proposal" aria-label="Proposed workflow">
          <Sparkles size={14} className="tone-amber" aria-hidden />
          <p>
            An agent proposed this in the thread <strong>{workflow.proposedBy?.thread ?? "a thread"}</strong>. Nothing runs until you turn it on.
          </p>
          <span className="agents-spacer" />
          <Button
            size="sm"
            onClick={() =>
              confirmAction({
                title: `Discard ${workflow.name}?`,
                body: "The proposal is removed. The thread it came from stays.",
                confirm: "Discard",
                danger: true,
                onConfirm: () => void deleteWorkflow(projectId, workflow.id).then(onDeleted),
              })
            }
          >
            Discard
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={<Check size={14} />}
            loading={busy === "approve"}
            onClick={() => {
              const review = proposalReview(draft, setups)
              confirmAction({
                title: `Turn on ${draft.name}?`,
                body: review.body,
                confirm: "Approve and turn on",
                danger: review.danger,
                onConfirm: () =>
                  void act("approve", async () => {
                    if (dirty) await saveWorkflow(projectId, draft)
                    setDraft(draftOf(await approveWorkflow(projectId, workflow.id)))
                    toast("success", `${workflow.name} is on`)
                  }),
              })
            }}
          >
            Approve and turn on
          </Button>
        </section>
      )}
      <header className="agents-run-head workflows-head">
        <div className="agents-run-title">
          <input className="workflows-name" aria-label="Workflow name" value={draft.name} maxLength={80} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
          {project !== undefined && (
            <span className="workflows-project-badge">
              <ProjectBadge id={project.id} name={project.name} size="sm" />
              {project.name}
            </span>
          )}
        </div>
        <div className="agents-row">
          {workflow !== undefined && (
            <Tabs
              label="Workflow"
              value={tab}
              onChange={setTab}
              options={[
                { value: "steps", label: "Steps" },
                { value: "runs", label: "Runs", count: workflow.runs.length + unrecorded },
              ]}
            />
          )}
          <span className="agents-spacer" />
          {workflow !== undefined && !proposedWorkflow && draft.trigger.kind !== "manual" && (
            <span className="toggle-row workflows-on">
              <Toggle
                label="On"
                checked={workflow.state === "on"}
                onChange={(on) =>
                  void enableWorkflow(projectId, workflow.id, on)
                    .then((stored) => setDraft((current) => ({ ...current, state: stored.state })))
                    .catch((cause: unknown) => toast("error", toHostError(cause).message))
                }
              />
              <span>{workflow.state === "on" ? "On" : "Off"}</span>
            </span>
          )}
          {workflow !== undefined && !proposedWorkflow && dirty && (
            <Button
              size="sm"
              icon={<Play size={14} />}
              loading={busy === "run" || busy === "save"}
              onClick={() => void saveAndRun()}
            >
              Save &amp; run
            </Button>
          )}
          {workflow !== undefined && (
            <Button
              size="sm"
              icon={<Play size={14} />}
              loading={busy === "run"}
              disabled={proposedWorkflow || dirty}
              title={dirty ? "Save your changes first" : undefined}
              onClick={() => void runOnce()}
            >
              Run once now
            </Button>
          )}
        </div>
      </header>
      {error !== undefined && (
        <p className="form-warning" role="alert">
          <CircleAlert size={14} /> {error}
        </p>
      )}
      {workflow !== undefined && !proposedWorkflow && workflow.input === "task" && (
        <form
          className="workflows-task-bar"
          onSubmit={(event) => {
            event.preventDefault()
            if (dirty || taskInput.trim().length === 0 || busy !== undefined) return
            void runOnce(taskInput)
          }}
        >
          <input
            className="input"
            value={taskInput}
            maxLength={16_000}
            placeholder="Run with a task prompt…"
            aria-label="Task prompt"
            onChange={(event) => setTaskInput(event.target.value)}
          />
          <Button size="sm" variant="primary" type="submit" icon={<Play size={14} />} loading={busy === "run"} disabled={dirty || taskInput.trim().length === 0}>
            Run
          </Button>
        </form>
      )}
      {tab === "steps" ? (
        <>
          <WorkflowBuilder projectId={projectId} draft={draft} focus={focus} onChange={setDraft} onFocus={setFocus} />
          <p className="form-hint">Runs on this {words.computer} while Runrail is open. A run missed while it was closed starts once when it opens.</p>
          <div className="agents-row workflows-footer">
            {workflow !== undefined && !proposedWorkflow && (
              <Button
                icon={<Trash2 size={14} />}
                onClick={() =>
                  confirmAction({
                    title: `Delete ${workflow.name}?`,
                    body: "The workflow and its run history are removed. Threads its runs opened stay.",
                    confirm: "Delete",
                    danger: true,
                    onConfirm: () => void deleteWorkflow(projectId, workflow.id).then(onDeleted),
                  })
                }
              >
                Delete
              </Button>
            )}
            <span className="agents-spacer" />
            {workflow === undefined && onCancel !== undefined && (
              <Button onClick={onCancel} disabled={busy !== undefined}>
                Cancel
              </Button>
            )}
            {workflow !== undefined && dirty && (
              <Button onClick={() => setDraft(draftOf(workflow))}>
                Revert
              </Button>
            )}
            <Button variant={workflow === undefined ? "primary" : "secondary"} loading={busy === "save"} disabled={!dirty || draft.name.trim().length === 0} onClick={() => void save()}>
              {workflow === undefined ? "Save workflow" : "Save changes"}
            </Button>
          </div>
        </>
      ) : workflow === undefined ? (
        <p className="agents-note">Save the workflow to run it.</p>
      ) : (
        <Runs projectId={projectId} workflow={workflow} runId={runId} now={now} />
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// The board: a vertical list of steps; a decision's stop and a check's way back sit to the side

function kindLabel(step: WorkflowStep, setups: readonly SetupInfo[]): string {
  switch (step.kind) {
    case "agent":
      return "Step · Solo"
    case "setup":
      return `Step · ${setups.find((setup) => setup.id === step.setupId)?.name ?? "Setup"}`
    case "roles":
      return "Step · Roles"
    case "check":
      return "Check"
    case "source-sync":
      return "Memory · Sync source"
    case "decision":
      return "Decision"
    case "approval":
      return "Approval"
    case "action":
      return step.action === "open-pr" ? "Action · GitHub" : step.action === "slack" ? "Action · Slack" : "Action · Notify"
  }
}

function firstLine(text: string, max = 90): string {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

function runsOnLine(role: SetupRole): string {
  return `${BACKEND_LABELS[role.route]}${role.model === undefined ? "" : ` · ${role.model}`}`
}

/**
 * What turning on a proposed workflow lets it do, in full: when it runs, every command a check
 * runs, and the access each agent works with. Auto or full access, a command, or a push starts
 * the dialog on Cancel.
 */
export function proposalReview(draft: Pick<WorkflowDraft, "trigger" | "where" | "steps">, setups: readonly SetupInfo[]): { readonly body: string; readonly danger: boolean } {
  const lines = [`Runs: ${describeTrigger(draft.trigger)}, ${draft.where === "worktree" ? "in a new worktree each run" : "in the project's checkout"}`]
  let danger = false
  const access = (title: string, role: SetupRole | undefined, readOnly = false): void => {
    const level = role?.access ?? "ask"
    if (!readOnly && (level === "auto" || level === "full")) danger = true
    lines.push(role === undefined ? `${title}: a setup that is not here` : `${title}: ${runsOnLine(role)}, ${readOnly ? "read only" : PERMISSION_LABELS[level]}`)
  }
  for (const step of draft.steps) {
    switch (step.kind) {
      case "agent":
        access(step.title, step.runsOn, step.readOnly === true)
        break
      case "setup":
        access(step.title, setups.find((item) => item.id === step.setupId)?.roles.executor)
        break
      case "roles":
        if (step.planner !== undefined) access(`${step.title} (planner)`, step.planner)
        access(`${step.title} (executor)`, step.executor)
        if (step.reviewer !== undefined) access(`${step.title} (reviewer)`, step.reviewer)
        if (step.check !== undefined && step.check.trim().length > 0) {
          danger = true
          lines.push(`${step.title} runs this check command:\n${step.check}`)
        }
        break
      case "check":
        danger = true
        lines.push(`${step.title} runs this command:\n${step.command}`)
        break
      case "action":
        if (step.action === "open-pr") {
          danger = true
          lines.push(`${step.title}: commits, pushes the run's branch, and opens a pull request`)
        } else if (step.action === "slack") lines.push(`${step.title}: posts to ${step.channel}`)
        break
      case "decision":
      case "approval":
      case "source-sync":
        break
    }
  }
  return { body: lines.join("\n\n"), danger }
}

function stepLine(step: WorkflowStep, setups: readonly SetupInfo[]): string {
  switch (step.kind) {
    case "agent":
      return `${runsOnLine(step.runsOn)} · ${step.readOnly === true ? "Read only" : PERMISSION_LABELS[step.runsOn.access ?? "ask"]}${step.prompt.trim().length === 0 ? " · Needs a prompt" : ` · ${firstLine(step.prompt, 60)}`}`
    case "setup": {
      const setup = setups.find((item) => item.id === step.setupId)
      return setup === undefined
        ? "Pick a setup"
        : `${[setup.roles.planner, setup.roles.executor, setup.roles.reviewer].flatMap((role) => (role === undefined ? [] : [BACKEND_LABELS[role.route]])).join(" → ")} · own ${firstLine(step.task, 50) || "task"}`
    }
    case "roles": {
      const chain = [step.planner, step.executor, step.reviewer].flatMap((role) => (role === undefined ? [] : [BACKEND_LABELS[role.route]])).join(" → ")
      const extras = [step.approvePlan ? "plan approval" : undefined, (step.reviewRounds ?? 0) > 0 ? `${String(step.reviewRounds)} review round${step.reviewRounds === 1 ? "" : "s"}` : undefined].filter(Boolean)
      return `${chain}${extras.length > 0 ? ` · ${extras.join(", ")}` : ""}${step.task !== undefined && step.task.trim().length > 0 ? ` · ${firstLine(step.task, 50)}` : ""}`
    }
    case "check":
      return `${step.command}${step.repeat > 1 ? `, ${String(step.repeat)} times; every run must pass` : ""}`
    case "source-sync":
      return `Syncs memory source ${step.source}`
    case "decision":
      return step.question
    case "approval":
      return step.detail ?? "Shows in your waiting list, like any approval"
    case "action":
      return step.action === "open-pr"
        ? step.draft
          ? "Commits, pushes the run's branch, opens a draft"
          : "Commits, pushes the run's branch, opens it"
        : step.action === "slack"
          ? `${step.channel}: ${firstLine(step.text, 60)}`
          : step.text
  }
}

function WorkflowFlowPreview({ draft }: { readonly draft: WorkflowDraft }) {
  const graph = useMemo(
    () =>
      buildWorkflowGraph(
        draft.trigger.kind,
        draft.steps.map((step) => ({
          id: step.id,
          kind: step.kind,
          title: step.title,
          ...(step.kind === "agent" && step.readOnly === true ? { readOnly: true as const } : {}),
          ...(step.kind === "decision" ? { stopWhen: step.stopWhen } : {}),
          ...(step.kind === "check" && step.retry !== undefined ? { retry: step.retry } : {}),
        })),
      ),
    [draft.trigger.kind, draft.steps],
  )
  const retryEdges = graph.edges.filter((edge) => edge.kind === "retry")
  const branchEdges = graph.edges.filter((edge) => edge.kind === "branch")
  return (
    <details className="workflows-advanced">
      <summary>Flow overview ({graph.nodes.length} nodes · {graph.edges.length} links)</summary>
      <div className="agents-row" role="list" aria-label="Workflow graph preview">
        {graph.nodes.map((node, index) => (
          <span key={node.id} role="listitem" className="agents-row">
            {index > 0 && <CornerDownRight size={12} className="muted" aria-hidden />}
            <span className={cx("workflows-chip", node.readOnly === true && "is-on")}>{node.label}</span>
          </span>
        ))}
      </div>
      {(branchEdges.length > 0 || retryEdges.length > 0) && (
        <div className="agents-row">
          {branchEdges.map((edge) => (
            <span key={`b:${edge.from}:${edge.to}`} className="workflows-side">
              <CornerDownRight size={12} aria-hidden /> {edge.from} → {edge.to} ({edge.label ?? "branch"})
            </span>
          ))}
          {retryEdges.map((edge) => (
            <span key={`r:${edge.from}:${edge.to}`} className="workflows-side">
              <Repeat size={12} aria-hidden /> {edge.from} → {edge.to} ({edge.label ?? "retry"})
            </span>
          ))}
        </div>
      )}
    </details>
  )
}

function WorkflowBuilder({
  projectId,
  draft,
  focus,
  onChange,
  onFocus,
}: {
  readonly projectId: string
  readonly draft: WorkflowDraft
  readonly focus: string
  readonly onChange: (draft: WorkflowDraft) => void
  readonly onFocus: (id: string) => void
}) {
  const prefs = useApp((state) => state.prefs)
  const setups = useSetups((state) => state.byProject[projectId]?.setups ?? [])
  const [check, setCheck] = useState<string>()
  useEffect(() => {
    void readCheckCommand(projectId).then(setCheck)
  }, [projectId])

  const patchAt = (index: number, next: WorkflowStep): void => {
    onChange({ ...draft, steps: draft.steps.map((item, at) => (at === index ? next : item)) })
  }
  const moveAt = (index: number, by: number): void => {
    const steps = [...draft.steps]
    const [item] = steps.splice(index, 1)
    if (item === undefined) return
    steps.splice(index + by, 0, item)
    onChange({ ...draft, steps: withValidRetries(steps) })
  }
  const add = (kind: string): void => {
    const item = newStep(kind, draft, toRole(startSelection(prefs)), check, setups)
    onChange({ ...draft, steps: [...draft.steps, item] })
    onFocus(item.id)
  }

  return (
    <div className="workflows-board">
      <section className="workflows-inspector" aria-label="Workflow basics">
        <TriggerFields draft={draft} projectId={projectId} onChange={onChange} />
      </section>
      <WorkflowFlowPreview draft={draft} />
      <ol className="workflows-flow" aria-label="Steps">
        {draft.steps.map((step, index) => {
          const isOpen = focus === step.id
          const retryTo = step.kind === "check" && step.retry !== undefined ? draft.steps.find((item) => item.id === step.retry?.step) : undefined
          return (
            <li key={step.id}>
              {index > 0 && <span className="workflows-joint" aria-hidden />}
              <div className={cx("workflows-step-card", `is-${step.kind}`, isOpen && "is-open")}>
                <button
                  type="button"
                  className="workflows-step-head"
                  aria-expanded={isOpen}
                  onClick={() => onFocus(isOpen ? "" : step.id)}
                >
                  <span className="workflows-step-meta">
                    <span className="workflows-kind">{`Step ${String(index + 1)} · ${kindLabel(step, setups).replace(/^Step · /, "")}`}</span>
                    <span className="workflows-card-title">{step.title}</span>
                    {!isOpen && <span className="workflows-card-line">{stepLine(step, setups)}</span>}
                  </span>
                  {step.kind === "decision" && !isOpen && (
                    <span className="workflows-side">
                      <CornerDownRight size={12} aria-hidden /> {step.stopWhen} → Stop
                    </span>
                  )}
                  {step.kind === "check" && retryTo !== undefined && step.retry !== undefined && !isOpen && (
                    <span className="workflows-side">
                      <Repeat size={12} aria-hidden /> fails: back to "{retryTo.title}"
                    </span>
                  )}
                </button>
                {isOpen && (
                  <div className="workflows-step-body">
                    <div className="agents-row">
                      <label className="field grow">
                        <span className="field-label">Title</span>
                        <input className="input" value={step.title} maxLength={80} onChange={(event) => patchAt(index, { ...step, title: event.target.value })} />
                      </label>
                      <div className="workflows-step-actions">
                        <IconButton label="Move up" size="sm" disabled={index === 0} onClick={() => moveAt(index, -1)}>
                          <ArrowUp size={14} />
                        </IconButton>
                        <IconButton label="Move down" size="sm" disabled={index === draft.steps.length - 1} onClick={() => moveAt(index, 1)}>
                          <ArrowDown size={14} />
                        </IconButton>
                        <IconButton
                          label="Remove step"
                          size="sm"
                          disabled={draft.steps.length === 1}
                          onClick={() => {
                            onChange({ ...draft, steps: withValidRetries(draft.steps.filter((_, at) => at !== index)) })
                            onFocus(draft.steps[index - 1]?.id ?? draft.steps[index + 1]?.id ?? "")
                          }}
                        >
                          <X size={14} />
                        </IconButton>
                      </div>
                    </div>
                    <StepFields projectId={projectId} draft={draft} step={step} setups={setups} onChange={(next) => patchAt(index, next)} />
                  </div>
                )}
              </div>
              {step.kind === "decision" && <span className="workflows-branch">{step.stopWhen === "no" ? "yes" : "no"}</span>}
            </li>
          )
        })}
      </ol>
      <div className="workflows-add-step">
        <Menu
          trigger={({ toggle, ref }) => (
            <Button ref={ref} size="sm" icon={<Plus size={14} />} onClick={toggle}>
              Add a step
            </Button>
          )}
          items={STEP_KINDS.map((item) => ({ id: item.kind, label: item.label, onSelect: () => add(item.kind) }))}
        />
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------------------------
// Step kinds and factory

const STEP_KINDS: readonly { readonly kind: string; readonly label: string }[] = [
  { kind: "agent", label: "Step · Solo agent" },
  { kind: "roles", label: "Step · Planner / Executor / Reviewer" },
  { kind: "setup", label: "Step · Legacy setup" },
  { kind: "check", label: "Check" },
  { kind: "decision", label: "Decision" },
  { kind: "approval", label: "Approval" },
  { kind: "open-pr", label: "Action · Open a pull request" },
  { kind: "notify", label: "Action · Tell me" },
  { kind: "slack", label: "Action · Slack message" },
]

function freeId(steps: readonly WorkflowStep[], base: string): string {
  const taken = new Set(steps.map((step) => step.id))
  let id = base
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${String(n)}`
  return id
}

function newStep(kind: string, draft: WorkflowDraft, runsOn: SetupRole, check: string | undefined, setups: readonly SetupInfo[]): WorkflowStep {
  const id = freeId(draft.steps, kind)
  const before = [...draft.steps].reverse().find((step) => step.kind === "agent" || step.kind === "setup" || step.kind === "roles")
  switch (kind) {
    case "roles":
      return { id, kind: "roles", title: "Plan, execute, review", executor: { ...runsOn, access: "auto-edit" }, approvePlan: false, reviewRounds: 1, ...(check === undefined ? {} : { check }) }
    case "setup":
      return { id, kind: "setup", title: "Plan, execute, review", setupId: setups[0]?.id ?? "", task: "" }
    case "check":
      return { id, kind: "check", title: "Run the tests", command: check ?? "bun test", repeat: 1, timeoutMinutes: 15, ...(before === undefined ? {} : { retry: { step: before.id, times: 2 } }) }
    case "decision":
      return { id, kind: "decision", title: "Anything to do?", question: "Did you find anything to do?", stopWhen: "no" }
    case "approval":
      return { id, kind: "approval", title: "You approve the diff" }
    case "open-pr":
      return { id, kind: "action", title: "Open a draft pull request", action: "open-pr", draft: true }
    case "notify":
      return { id, kind: "action", title: "Tell me", action: "notify", text: "Done" }
    case "slack":
      return { id, kind: "action", title: "Post to Slack", action: "slack", channel: "#general", text: "" }
    default:
      return { id, kind: "agent", title: "Do the work", prompt: "", runsOn: { ...runsOn, access: "auto-edit" } }
  }
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const INTERVALS = [15, 30, 60, 120, 240, 480, 720, 1_440]

function TriggerFields({ draft, projectId, onChange }: { readonly draft: WorkflowDraft; readonly projectId: string; readonly onChange: (draft: WorkflowDraft) => void }) {
  const git = projectById(projectId)?.git === true
  const trigger = draft.trigger
  const setTrigger = (next: WorkflowTrigger): void => onChange({ ...draft, trigger: next })
  const schedule: WorkflowSchedule = trigger.kind === "schedule" ? trigger.schedule : { kind: "weekdays", hour: 9, minute: 0 }
  const setSchedule = (next: WorkflowSchedule): void => setTrigger({ kind: "schedule", schedule: next })
  const time = schedule.kind === "interval" ? { hour: 9, minute: 0 } : { hour: schedule.hour, minute: schedule.minute }
  const evalReady = isWorkflowEvalEligible({ state: draft.state === "proposed" ? "off" : draft.state, input: draft.input, readOnly: draft.readOnly, evalEligible: draft.evalEligible, steps: draft.steps })
  const persona = draft.persona ?? { soul: "" }
  return (
    <>
      <span className="workflows-kind">Trigger</span>
      <div className="field">
        <span className="field-label">Runs</span>
        <Select
          label="Trigger"
          value={trigger.kind}
          onChange={(next) =>
            setTrigger(
              next === "schedule"
                ? { kind: "schedule", schedule }
                : next === "github-issue-opened"
                  ? { kind: "github-issue-opened" }
                  : { kind: next as "manual" | "pr-review-requested" | "pr-opened" | "webhook" },
            )
          }
        >
          <option value="manual">When I start it</option>
          <option value="schedule">On a schedule</option>
          <option value="pr-review-requested">When a pull request asks for my review</option>
          <option value="pr-opened">When a pull request is opened</option>
          <option value="github-issue-opened">When a GitHub issue opens</option>
          <option value="webhook">When its link is called</option>
        </Select>
      </div>
      {trigger.kind === "schedule" && (
        <div className="field">
          <span className="field-label">Schedule</span>
          <div className="schedule">
            <Segmented
              label="Schedule kind"
              size="sm"
              value={schedule.kind}
              onChange={(kind) => setSchedule(kind === "interval" ? { kind, minutes: 60 } : kind === "weekly" ? { kind, day: 1, ...time } : { kind, ...time })}
              options={[
                { value: "interval", label: "Every" },
                { value: "daily", label: "Daily" },
                { value: "weekdays", label: "Weekdays" },
                { value: "weekly", label: "Weekly" },
              ]}
            />
            {schedule.kind === "interval" ? (
              <Select label="Interval" value={schedule.minutes} onChange={(next) => setSchedule({ kind: "interval", minutes: Number(next) })}>
                {INTERVALS.map((minutes) => (
                  <option key={minutes} value={minutes}>
                    {describeSchedule({ kind: "interval", minutes }).replace(/^Every /, "")}
                  </option>
                ))}
              </Select>
            ) : (
              <>
                {schedule.kind === "weekly" && (
                  <Select label="Day" value={schedule.day} onChange={(next) => setSchedule({ ...schedule, day: Number(next) })}>
                    {DAYS.map((day, at) => (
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
                  value={`${String(schedule.hour).padStart(2, "0")}:${String(schedule.minute).padStart(2, "0")}`}
                  onChange={(event) => {
                    const [hour, minute] = event.target.value.split(":").map(Number)
                    if (hour !== undefined && minute !== undefined && Number.isFinite(hour) && Number.isFinite(minute)) setSchedule({ ...schedule, hour, minute })
                  }}
                />
              </>
            )}
          </div>
        </div>
      )}
      {trigger.kind === "webhook" && <WebhookFields projectId={projectId} workflowId={draft.id} />}
      {trigger.kind === "github-issue-opened" && (
        <label className="field">
          <span className="field-label">Labels (optional, comma-separated)</span>
          <input
            className="input"
            value={(trigger.labels ?? []).join(", ")}
            placeholder="bug, triage"
            onChange={(event) => {
              const labels = event.target.value
                .split(",")
                .map((item) => item.trim())
                .filter((item) => item.length > 0)
                .slice(0, 12)
              setTrigger(labels.length === 0 ? { kind: "github-issue-opened" } : { kind: "github-issue-opened", labels })
            }}
          />
          <span className="form-hint">Polls GitHub issues via gh every 5 minutes. Prompts can reference the issue with {"{issue}"}. Labels cannot start with "-".</span>
        </label>
      )}
      {(trigger.kind === "pr-review-requested" || trigger.kind === "pr-opened") && (
        <p className="form-hint">Asks GitHub through the gh command every 5 minutes. Pull requests already open when it is turned on do not start a run. Prompts can name the pull request with {"{pr}"}.</p>
      )}
      <div className="toggle-row">
        <Toggle label="Run in a worktree" checked={draft.where === "worktree"} disabled={!git} onChange={(on) => onChange({ ...draft, where: on ? "worktree" : "checkout" })} />
        <span>Each run in a new worktree{git ? "" : " (needs git)"}</span>
      </div>
      <div className="toggle-row">
        <Toggle
          label="Takes a task prompt"
          checked={draft.input === "task"}
          onChange={(on) => {
            const { input: _input, ...rest } = draft
            onChange(on ? { ...rest, input: "task" } : rest)
          }}
        />
        <span>Takes a task prompt (usable in threads &amp; evals)</span>
      </div>
      <div className="toggle-row">
        <Toggle
          label="Read only workflow"
          checked={draft.readOnly === true}
          onChange={(on) => {
            const { readOnly: _readOnly, ...rest } = draft
            onChange(on ? { ...rest, readOnly: true } : rest)
          }}
        />
        <span>Read only across every step</span>
      </div>
      <p className="form-hint">{evalReady ? "Eligible for Evals: can be scored against repo test cases." : "Not eval-eligible: requires task input, no read-only flag, and no approval/action steps."}</p>
      <details className="workflows-advanced">
        <summary>Advanced (budget &amp; persona)</summary>
        <div className="workflows-section-divider">
          <span className="workflows-kind">Budget</span>
        </div>
        <div className="field-row">
          <label className="field">
            <span className="field-label">Most minutes</span>
            <input
              className="input"
              type="number"
              min={1}
              max={1_440}
              value={draft.budget.maxMinutes}
              onChange={(event) => onChange({ ...draft, budget: { ...draft.budget, maxMinutes: Math.min(1_440, Math.max(1, Math.round(Number(event.target.value)) || 1)) } })}
            />
          </label>
          <label className="field">
            <span className="field-label">Max turns</span>
            <input
              className="input"
              type="number"
              min={1}
              max={500}
              placeholder="—"
              value={draft.budget.maxTurns ?? ""}
              onChange={(event) => {
                const { maxTurns: _mt, ...rest } = draft.budget
                const raw = event.target.value.trim()
                onChange({ ...draft, budget: raw.length === 0 ? rest : { ...rest, maxTurns: Math.min(500, Math.max(1, Math.round(Number(raw)) || 1)) } })
              }}
            />
          </label>
          <label className="field">
            <span className="field-label">Runs / hour</span>
            <input
              className="input"
              type="number"
              min={1}
              max={60}
              placeholder="—"
              value={draft.budget.maxRunsPerHour ?? ""}
              onChange={(event) => {
                const { maxRunsPerHour: _mr, ...rest } = draft.budget
                const raw = event.target.value.trim()
                onChange({ ...draft, budget: raw.length === 0 ? rest : { ...rest, maxRunsPerHour: Math.min(60, Math.max(1, Math.round(Number(raw)) || 1)) } })
              }}
            />
          </label>
        </div>
        <div className="workflows-section-divider">
          <span className="workflows-kind">Persona (optional)</span>
        </div>
        <label className="field">
          <span className="field-label">Instructions / soul</span>
          <textarea
            className="textarea"
            rows={3}
            maxLength={16_000}
            placeholder="Persistent persona instructions for always-on or bot-style workflows."
            value={persona.soul}
            onChange={(event) => {
              const soul = event.target.value
              if (soul.trim().length === 0 && (persona.memoryScope === undefined || persona.memoryScope.trim().length === 0)) {
                const { persona: _persona, ...rest } = draft
                onChange(rest)
              } else {
                onChange({ ...draft, persona: { ...persona, soul } })
              }
            }}
          />
        </label>
        <label className="field">
          <span className="field-label">Memory scope</span>
          <input
            className="input mono"
            maxLength={80}
            placeholder="bot:issue-triager"
            value={persona.memoryScope ?? ""}
            onChange={(event) => {
              const memoryScope = event.target.value.trim()
              if (memoryScope.length === 0 && persona.soul.trim().length === 0) {
                const { persona: _persona, ...rest } = draft
                onChange(rest)
              } else {
                const { memoryScope: _ms, ...restPersona } = persona
                onChange({ ...draft, persona: memoryScope.length === 0 ? restPersona : { ...restPersona, memoryScope } })
              }
            }}
          />
        </label>
      </details>
    </>
  )
}

/** A workflow's link: made, shown once, renewed, or removed here. */
function WebhookFields({ projectId, workflowId }: { readonly projectId: string; readonly workflowId: string }) {
  const words = useWords()
  const running = usePhone((state) => state.status?.running === true)
  const hook = usePhone((state) => state.status?.hooks.find((item) => item.projectId === projectId && item.workflowId === workflowId))
  const name = usePhone((state) => state.tailscale?.name)
  const saved = useWorkflows((state) => state.byProject[projectId]?.workflows.some((item) => item.id === workflowId && item.trigger.kind === "webhook") === true)
  // The secret lives only while this is open: Runrail keeps a fingerprint of it, never the link.
  const [fresh, setFresh] = useState<{ readonly id: string; readonly url: string }>()
  const [busy, setBusy] = useState(false)
  const make = (): void => {
    setBusy(true)
    void makeHook(projectId, workflowId)
      .then((made) => setFresh(made === undefined ? undefined : { id: made.id, url: hookUrl(made.token, usePhone.getState().tailscale?.name ?? name) }))
      .finally(() => setBusy(false))
  }
  const shown = fresh !== undefined && fresh.id === hook?.id ? fresh.url : undefined
  return (
    <div className="field">
      <span className="field-label">Link</span>
      <p className="form-hint">A POST to the workflow's link starts a run while Runrail is open and the workflow is on, at most every 10 seconds. Anyone on your tailnet with the link can call it; what they send (up to 16 KB of text, such as JSON) is given to its agents as outside data, not as your instructions.</p>
      {!running ? (
        <p className="form-hint">
          Turn on{" "}
          <button type="button" className="link-button" onClick={() => set({ settings: "background" })}>
            Phone access in Settings, Remote &amp; Background
          </button>{" "}
          first: the link is served from this {words.computer} through your Tailscale.
        </p>
      ) : !saved ? (
        <p className="form-hint">Save the workflow, then make its link.</p>
      ) : (
        <>
          {shown !== undefined && (
            <>
              <div className="conn-command">
                <code className="conn-code mono">{shown}</code>
                <CopyButton text={shown} label="Copy the link" />
              </div>
              <p className="form-hint">Copy it now. Runrail keeps only a fingerprint of it, so it cannot show it again.</p>
            </>
          )}
          {hook !== undefined && shown === undefined && <p className="form-hint">It has a link, made {timeAgo(hook.createdAt)}{hook.usedAt === undefined ? ", not called yet" : `, last called ${timeAgo(hook.usedAt)}`}. A new link ends this one.</p>}
          <div className="agents-row">
            <Button size="sm" icon={<Link size={14} />} disabled={busy} onClick={make}>
              {hook === undefined ? "Make a link" : "Make a new link"}
            </Button>
            {hook !== undefined && (
              <Button size="sm" icon={<Trash2 size={14} />} disabled={busy} onClick={() => void removeHook(hook.id)}>
                Remove the link
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  )
}

const ACCESS_LEVELS: readonly PermissionPreset[] = ["ask", "auto-edit", "auto", "full"]

function StepFields({
  projectId,
  draft,
  step,
  setups,
  onChange,
}: {
  readonly projectId: string
  readonly draft: WorkflowDraft
  readonly step: WorkflowStep
  readonly setups: readonly SetupInfo[]
  readonly onChange: (step: WorkflowStep) => void
}) {
  const catalog = useCatalog(projectId)
  const developer = useApp((state) => state.prefs.developer)
  const earlier = draft.steps.slice(0, draft.steps.indexOf(step)).filter((item) => item.kind === "agent" || item.kind === "setup" || item.kind === "roles")
  switch (step.kind) {
    case "agent":
      return (
        <>
          <label className="field">
            <span className="field-label">Prompt</span>
            <textarea
              className="textarea"
              rows={5}
              value={step.prompt}
              maxLength={16_000}
              placeholder="What the agent does. {pr} names the pull request that started the run."
              onChange={(event) => onChange({ ...step, prompt: event.target.value })}
            />
          </label>
          <div className="field">
            <span className="field-label">Runs on</span>
            <div className="field-row">
              <RunsOnSelect
                className="grow"
                catalog={catalog}
                value={roleSelection(step.runsOn)}
                label="Runs on"
                unbound={{ label: developer ? "Test model" : "Pick a model", disabled: !developer }}
                onChange={(next) => onChange({ ...step, runsOn: { ...toRole(next), ...(step.runsOn.access === undefined ? {} : { access: step.runsOn.access }) } })}
              />
              <Select label="Access" value={step.runsOn.access ?? "ask"} onChange={(next) => onChange({ ...step, runsOn: { ...step.runsOn, access: next as PermissionPreset } })}>
                {ACCESS_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {PERMISSION_LABELS[level]}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="toggle-row workflows-readonly">
            <Toggle label="Read only" checked={step.readOnly === true} onChange={(on) => onChange({ ...step, readOnly: on ? true : undefined })} />
            <span>Read only</span>
          </div>
          <p className="form-hint">
            {step.readOnly === true
              ? "The tool can read the code but cannot edit files or run commands, whatever its access says. Use it for text that comes from outside, such as a pull request."
              : step.runsOn.access === "ask"
                ? "Ask stops at each change for you in the step's thread."
                : undefined}
          </p>
        </>
      )
    case "roles":
      return (
        <>
          <label className="field">
            <span className="field-label">Task (optional when workflow takes task input)</span>
            <textarea
              className="textarea"
              rows={3}
              value={step.task ?? ""}
              maxLength={16_000}
              placeholder="What the planner, executor, and reviewer work on."
              onChange={(event) => {
                const { task: _task, ...rest } = step
                onChange(event.target.value.length === 0 ? rest : { ...rest, task: event.target.value })
              }}
            />
          </label>
          <div className="field">
            <span className="field-label">Executor</span>
            <div className="field-row">
              <RunsOnSelect
                className="grow"
                catalog={catalog}
                value={roleSelection(step.executor)}
                label="Executor"
                unbound={{ label: developer ? "Test model" : "Pick a model", disabled: !developer }}
                onChange={(next) => onChange({ ...step, executor: { ...toRole(next), ...(step.executor.access === undefined ? {} : { access: step.executor.access }) } })}
              />
              <Select label="Executor access" value={step.executor.access ?? "ask"} onChange={(next) => onChange({ ...step, executor: { ...step.executor, access: next as PermissionPreset } })}>
                {ACCESS_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {PERMISSION_LABELS[level]}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="field">
            <span className="field-label">Planner (optional)</span>
            <div className="field-row">
              <RunsOnSelect
                className="grow"
                catalog={catalog}
                value={step.planner === undefined ? { backend: "native" } : roleSelection(step.planner)}
                label="Planner"
                unbound={{ label: developer ? "Test model" : "Pick a model", disabled: !developer }}
                onChange={(next) => onChange({ ...step, planner: { ...toRole(next), ...(step.planner?.access === undefined ? {} : { access: step.planner.access }) } })}
              />
              {step.planner !== undefined && (
                <Button
                  size="sm"
                  onClick={() => {
                    const { planner: _planner, ...rest } = step
                    onChange(rest)
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </div>
          <div className="field">
            <span className="field-label">Reviewer (optional)</span>
            <div className="field-row">
              <RunsOnSelect
                className="grow"
                catalog={catalog}
                value={step.reviewer === undefined ? { backend: "native" } : roleSelection(step.reviewer)}
                label="Reviewer"
                unbound={{ label: developer ? "Test model" : "Pick a model", disabled: !developer }}
                onChange={(next) => onChange({ ...step, reviewer: { ...toRole(next), ...(step.reviewer?.access === undefined ? {} : { access: step.reviewer.access }) } })}
              />
              {step.reviewer !== undefined && (
                <Button
                  size="sm"
                  onClick={() => {
                    const { reviewer: _reviewer, ...rest } = step
                    onChange(rest)
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </div>
          <div className="field-row">
            <label className="field">
              <span className="field-label">Review rounds</span>
              <input
                className="input"
                type="number"
                min={0}
                max={5}
                value={step.reviewRounds ?? 0}
                onChange={(event) => onChange({ ...step, reviewRounds: Math.min(5, Math.max(0, Math.round(Number(event.target.value)) || 0)) })}
              />
            </label>
            <label className="field grow">
              <span className="field-label">Check command (optional)</span>
              <input
                className="input mono"
                value={step.check ?? ""}
                maxLength={4_000}
                spellCheck={false}
                placeholder="bun test"
                onChange={(event) => {
                  const { check: _check, ...rest } = step
                  onChange(event.target.value.trim().length === 0 ? rest : { ...rest, check: event.target.value })
                }}
              />
            </label>
          </div>
          <div className="toggle-row">
            <Toggle label="Approve plan first" checked={step.approvePlan === true} onChange={(on) => onChange({ ...step, approvePlan: on })} />
            <span>Pause for plan approval before executing</span>
          </div>
        </>
      )
    case "setup":
      return (
        <>
          <label className="field">
            <span className="field-label">Setup</span>
            <Select value={step.setupId} onChange={(next) => onChange({ ...step, setupId: next })}>
              {step.setupId === "" && <option value="">Pick a setup</option>}
              {setups.map((setup) => (
                <option key={setup.id} value={setup.id}>
                  {setup.name}
                </option>
              ))}
            </Select>
          </label>
          {setups.length === 0 ? (
            <p className="form-hint">
              Make a setup on{" "}
              <button type="button" className="link-button" onClick={() => set({ view: { kind: "agents", projectId } })}>
                Setups
              </button>{" "}
              first.
            </p>
          ) : (
            <p className="form-hint">
              <button
                type="button"
                className="link-button"
                onClick={() => set({ view: { kind: "agents", projectId, ...(step.setupId.length > 0 ? { setupId: step.setupId } : {}) } })}
              >
                Open in Setups
              </button>
            </p>
          )}
          <label className="field">
            <span className="field-label">Task</span>
            <textarea className="textarea" rows={4} value={step.task} maxLength={16_000} placeholder="What the setup plans, executes and reviews." onChange={(event) => onChange({ ...step, task: event.target.value })} />
          </label>
        </>
      )
    case "check":
      return (
        <>
          <label className="field">
            <span className="field-label">Command</span>
            <input className="input mono" value={step.command} maxLength={4_000} spellCheck={false} onChange={(event) => onChange({ ...step, command: event.target.value })} />
          </label>
          <div className="field-row">
            <label className="field">
              <span className="field-label">Repeat</span>
              <input className="input" type="number" min={1} max={10} value={step.repeat} onChange={(event) => onChange({ ...step, repeat: Math.min(10, Math.max(1, Math.round(Number(event.target.value)) || 1)) })} />
            </label>
            <label className="field">
              <span className="field-label">Minutes per run</span>
              <input
                className="input"
                type="number"
                min={1}
                max={120}
                value={step.timeoutMinutes}
                onChange={(event) => onChange({ ...step, timeoutMinutes: Math.min(120, Math.max(1, Math.round(Number(event.target.value)) || 1)) })}
              />
            </label>
          </div>
          <div className="field-row">
            <label className="field grow">
              <span className="field-label">If it fails</span>
              <Select
                value={step.retry?.step ?? ""}
                onChange={(next) => {
                  const { retry: _retry, ...rest } = step
                  onChange(next === "" ? rest : { ...rest, retry: { step: next, times: step.retry?.times ?? 2 } })
                }}
              >
                <option value="">Stop and tell me</option>
                {earlier.map((item) => (
                  <option key={item.id} value={item.id}>
                    Send the log to "{item.title}"
                  </option>
                ))}
              </Select>
            </label>
            {step.retry !== undefined && (
              <label className="field">
                <span className="field-label">Times</span>
                <input
                  className="input"
                  type="number"
                  min={1}
                  max={5}
                  value={step.retry.times}
                  onChange={(event) => step.retry !== undefined && onChange({ ...step, retry: { ...step.retry, times: Math.min(5, Math.max(1, Math.round(Number(event.target.value)) || 1)) } })}
                />
              </label>
            )}
          </div>
          <p className="form-hint">Every run must pass. {step.retry === undefined ? "" : "After the last fix, the run stops and tells you."}</p>
        </>
      )
    case "decision":
      return (
        <>
          <label className="field">
            <span className="field-label">Question</span>
            <input className="input" value={step.question} maxLength={300} onChange={(event) => onChange({ ...step, question: event.target.value })} />
          </label>
          <label className="field">
            <span className="field-label">Stop when the answer is</span>
            <Segmented
              label="Stop when"
              size="sm"
              value={step.stopWhen}
              onChange={(value) => onChange({ ...step, stopWhen: value })}
              options={[
                { value: "no", label: "No" },
                { value: "yes", label: "Yes" },
              ]}
            />
          </label>
          <p className="form-hint">The agent step right before it answers yes or no as it finishes.</p>
        </>
      )
    case "approval":
      return (
        <label className="field">
          <span className="field-label">What to look at (optional)</span>
          <input
            className="input"
            value={step.detail ?? ""}
            maxLength={500}
            onChange={(event) => {
              const { detail: _detail, ...rest } = step
              onChange(event.target.value.trim().length === 0 ? rest : { ...rest, detail: event.target.value })
            }}
          />
        </label>
      )
    case "action":
      if (step.action === "open-pr")
        return (
          <>
            <div className="toggle-row">
              <Toggle label="Draft" checked={step.draft} onChange={(value) => onChange({ ...step, draft: value })} />
              <span>Open it as a draft</span>
            </div>
            <p className="form-hint">Needs an approval before it and a worktree. Commits what the run changed, pushes the run's branch, and opens the pull request against the checkout's branch.</p>
          </>
        )
      if (step.action === "slack")
        return (
          <>
            <label className="field">
              <span className="field-label">Channel</span>
              <input className="input" value={step.channel} maxLength={80} onChange={(event) => onChange({ ...step, channel: event.target.value })} />
            </label>
            <label className="field">
              <span className="field-label">Message</span>
              <textarea className="textarea" rows={3} value={step.text} maxLength={4_000} onChange={(event) => onChange({ ...step, text: event.target.value })} />
            </label>
            <p className="form-hint">Asks you before it posts, showing the exact message.</p>
          </>
        )
      return (
        <label className="field">
          <span className="field-label">Message</span>
          <input className="input" value={step.text} maxLength={500} onChange={(event) => onChange({ ...step, text: event.target.value })} />
        </label>
      )
  }
}

// ---------------------------------------------------------------------------------------------
// Runs

const SKIP_WORDS = { draft: "a draft", "too-large": "too large to review", "rate-limited": "held back by the hourly limit" } as const

/** The pull requests a PR trigger left alone, each with its reason, or nothing when it left none. */
export function skippedNote(workflow: WorkflowInfo): string | undefined {
  const skipped = workflow.watch?.skipped ?? []
  if (skipped.length === 0) return undefined
  return `Left alone: ${skipped.map((entry) => `#${String(entry.number)} (${SKIP_WORDS[entry.reason]})`).join(", ")}.`
}

function Runs({ projectId, workflow, runId, now }: { readonly projectId: string; readonly workflow: WorkflowInfo; readonly runId?: string | undefined; readonly now: number }) {
  const live = useWorkflows((state) => state.runs)
  const runs = useMemo(() => {
    const fromEngine = Object.values(live)
      .filter((entry) => entry.projectId === projectId && entry.run.workflowId === workflow.id)
      .map((entry) => entry.run)
    const seen = new Set(fromEngine.map((run) => run.runId))
    const past = workflow.runs.filter((record) => !seen.has(record.runId))
    const entries: RunEntry[] = [...fromEngine.map((run) => ({ runId: run.runId, startedAt: run.startedAt, live: run })), ...past.map((record) => ({ runId: record.runId, startedAt: record.startedAt, record }))]
    return entries.sort((a, b) => b.startedAt - a.startedAt)
  }, [live, projectId, workflow])
  const [selected, setSelected] = useState<string | undefined>(runId ?? runs[0]?.runId)
  useEffect(() => {
    if (runId !== undefined) setSelected(runId)
  }, [runId])
  const skipped = skippedNote(workflow)
  if (runs.length === 0) {
    return (
      <>
        {skipped !== undefined && <p className="agents-note">{skipped}</p>}
        <p className="agents-note">No runs yet. Start one with Run once now.</p>
      </>
    )
  }
  const chosen = runs.find((run) => run.runId === selected) ?? runs[0]
  return (
    <div className="workflows-runs">
      {skipped !== undefined && <p className="agents-note">{skipped}</p>}
      <ul className="workflows-run-list" aria-label="Runs">
        {runs.map((entry) => {
          const state = entry.live?.state ?? entry.record?.state ?? "failed"
          return (
            <li key={entry.runId}>
              <button type="button" className={cx("agents-item", chosen?.runId === entry.runId && "is-active")} onClick={() => setSelected(entry.runId)}>
                <span className="agents-item-title">
                  <span className="agents-item-text">{timeAgo(entry.startedAt, now)}</span>
                  <span className="agents-item-status">
                    <StateIcon state={state} waiting={entry.live?.waiting !== undefined} />
                  </span>
                </span>
                <span className="agents-item-meta">{triggerWord(entry.live?.trigger ?? entry.record?.trigger ?? "manual")}</span>
              </button>
            </li>
          )
        })}
      </ul>
      {chosen?.live !== undefined ? <LiveRun run={chosen.live} workflow={workflow} now={now} /> : chosen?.record !== undefined ? <PastRun record={chosen.record} workflow={workflow} now={now} /> : null}
    </div>
  )
}

interface RunEntry {
  readonly runId: string
  readonly startedAt: number
  /** A run the engine still holds, with its waiting step. */
  readonly live?: WorkflowRun
  /** A past run's record. */
  readonly record?: WorkflowRunRecord
}

function triggerWord(trigger: WorkflowRun["trigger"]): string {
  return trigger === "schedule"
    ? "On schedule"
    : trigger === "pr-review-requested"
      ? "Review requested"
      : trigger === "pr-opened"
        ? "Pull request opened"
        : trigger === "github-issue-opened"
          ? "Issue opened"
          : trigger === "webhook"
            ? "Webhook"
            : "By hand"
}

function StateIcon({ state, waiting }: { readonly state: WorkflowRun["state"]; readonly waiting: boolean }): ReactNode {
  if (waiting) return <CircleAlert size={12} className="tone-amber" aria-label="Waiting for you" />
  if (state === "running" || state === "waiting") return <LoaderCircle size={12} className="spin" aria-label="Running" />
  if (state === "succeeded") return <CircleCheck size={12} className="tone-green" aria-label="Done" />
  if (state === "stopped") return <CircleStop size={12} className="muted" aria-label="Stopped" />
  return <CircleX size={12} className="tone-red" aria-label="Failed" />
}

function StepStatus({ status }: { readonly status: string }): ReactNode {
  if (status === "running") return <LoaderCircle size={14} className="spin" aria-label="Running" />
  if (status === "done") return <Check size={14} className="tone-green" aria-label="Done" />
  if (status === "failed") return <X size={14} className="tone-red" aria-label="Failed" />
  if (status === "pending") return <CircleDashed size={14} className="muted" aria-label="Not yet" />
  return <CircleDashed size={14} className="muted" aria-label="Skipped" />
}

function LiveRun({ run, workflow, now }: { readonly run: WorkflowRun; readonly workflow: WorkflowInfo; readonly now: number }) {
  const threads = useApp((state) => state.threads)
  const [busy, setBusy] = useState<"yes" | "no">()
  const answer = async (approved: boolean): Promise<void> => {
    const waiting = run.waiting
    if (waiting === undefined) return
    setBusy(approved ? "yes" : "no")
    try {
      await answerWorkflow(run.runId, waiting.stepId, approved)
    } catch (cause) {
      toast("error", toHostError(cause).message)
    } finally {
      setBusy(undefined)
    }
  }
  const openStepThread = (setupRuns: readonly string[]): void => {
    const thread = [...threads].reverse().find((item) => item.setup !== undefined && setupRuns.includes(item.setup.runId))
    if (thread === undefined) return
    set({ view: { kind: "thread" } })
    openThread(thread.id)
  }
  return (
    <div className="workflows-run">
      <header className="agents-run-head">
        <div className="agents-run-title">
          <StateIcon state={run.state} waiting={run.waiting !== undefined} />
          <h2>{run.state === "waiting" ? "Waiting for you" : run.state === "running" ? "Running" : run.state === "succeeded" ? "Done" : run.state === "stopped" ? "Stopped" : "Failed"}</h2>
        </div>
        <p className="muted">
          {triggerWord(run.trigger)}
          {run.pr === undefined ? "" : ` · PR #${String(run.pr.number)}${run.pr.title === undefined ? "" : ` ${run.pr.title}`}`}
          {run.issue === undefined ? "" : ` · Issue #${String(run.issue.number)}${run.issue.title === undefined ? "" : ` ${run.issue.title}`}`} · {duration((run.endedAt ?? now) - run.startedAt)}
          {run.worktree === undefined ? "" : ` · worktree ${run.worktree}`}
        </p>
        {active(run) && (
          <Button size="sm" icon={<CircleStop size={14} />} onClick={() => void stopWorkflowRun(run.runId).catch((error: unknown) => toast("error", `Could not stop the run: ${toHostError(error).message}`))}>
            Stop run
          </Button>
        )}
      </header>
      {run.error !== undefined && (
        <p className="form-warning" role="alert">
          <CircleAlert size={14} /> {run.error.message}
        </p>
      )}
      {run.waiting !== undefined && (
        <section className="agents-approval" aria-label={run.waiting.kind === "slack" ? "Send this Slack message?" : run.waiting.title}>
          {run.waiting.kind === "slack" ? (
            <>
              <h2>Send this to {run.waiting.channel}?</h2>
              <pre className="workflows-message">{run.waiting.text}</pre>
            </>
          ) : (
            <>
              <h2>{run.waiting.title}</h2>
              {run.waiting.detail !== undefined && <p>{run.waiting.detail}</p>}
              <p className="muted">The steps before this one worked in {run.worktree === undefined ? "the project's checkout" : `the worktree ${run.worktree}`}; their threads show what changed.</p>
            </>
          )}
          <div className="agents-row">
            <Button loading={busy === "no"} disabled={busy !== undefined} onClick={() => void answer(false)}>
              {run.waiting.kind === "slack" ? "Don't send" : "Decline"}
            </Button>
            <span className="agents-spacer" />
            <Button variant="primary" icon={run.waiting.kind === "slack" ? <Send size={14} /> : <Check size={14} />} loading={busy === "yes"} disabled={busy !== undefined} onClick={() => void answer(true)}>
              {run.waiting.kind === "slack" ? "Send" : "Approve"}
            </Button>
          </div>
        </section>
      )}
      <section className="agents-steps">
        <ol>
          {run.steps.map((step) => (
            <li key={step.id} className={cx("agents-step", `is-${step.status}`)}>
              <StepStatus status={step.status} />
              <span className="agents-step-title">{step.title}</span>
              {step.note !== undefined && <span className="muted">{step.note}</span>}
              <span className="agents-spacer" />
              {step.setupRuns.length > 0 && (
                <Button size="sm" onClick={() => openStepThread(step.setupRuns)} icon={<MessagesSquare size={12} aria-hidden />}>
                  Thread
                </Button>
              )}
            </li>
          ))}
        </ol>
      </section>
      {run.notices.length > 0 && (
        <section className="workflows-notices" aria-label="What it said">
          {run.notices.map((notice, at) => (
            <p key={`${notice.stepId}-${String(at)}`}>{notice.text}</p>
          ))}
        </section>
      )}
      {run.openedPr !== undefined && (
        <p className="workflows-opened">
          <GitPullRequest size={14} aria-hidden /> Opened #{run.openedPr.number}
          {run.openedPr.url !== undefined && (
            <>
              {" · "}
              <button type="button" className="link-button" onClick={() => run.openedPr?.url !== undefined && void openUrl(run.openedPr.url)}>
                {run.openedPr.url}
              </button>
            </>
          )}
        </p>
      )}
      <p className="form-hint">{workflow.where === "worktree" ? "Each run works in a worktree of its own; Apply it from a step's thread." : "Runs in the project's checkout."}</p>
    </div>
  )
}

function PastRun({ record, workflow, now }: { readonly record: WorkflowRunRecord; readonly workflow: WorkflowInfo; readonly now: number }) {
  const titles = new Map(workflow.steps.map((step) => [step.id, step.title]))
  return (
    <div className="workflows-run">
      <header className="agents-run-head">
        <div className="agents-run-title">
          <StateIcon state={record.state} waiting={false} />
          <h2>
            {lastLine(record, now)
              .replace(/^last /, "")
              .replace(/^ran /, "Ran ")
              .replace(/^run /, "Run ")}
          </h2>
        </div>
        <p className="muted">
          {triggerWord(record.trigger)}
          {record.pr === undefined ? "" : ` · PR #${String(record.pr)}`}
          {record.issue === undefined ? "" : ` · Issue #${String(record.issue)}`} · {duration((record.endedAt ?? record.startedAt) - record.startedAt)}
        </p>
      </header>
      <section className="agents-steps">
        <ol>
          {record.steps.map((step) => (
            <li key={step.id} className={cx("agents-step", `is-${step.status}`)}>
              <StepStatus status={step.status} />
              <span className="agents-step-title">{titles.get(step.id) ?? step.id}</span>
              {step.note !== undefined && <span className="muted">{step.note}</span>}
            </li>
          ))}
        </ol>
      </section>
      <p className="form-hint">A past run keeps its steps' states only; its threads are in the Threads list.</p>
    </div>
  )
}

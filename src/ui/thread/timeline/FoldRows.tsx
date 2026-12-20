import { ChevronDown, ChevronRight } from "lucide-react"
import { useMemo, type ReactNode } from "react"
import { create } from "zustand"
import { openPanel } from "../../../app/panels"
import { isAgentItem, type TaskRow } from "../../../app/tasks"
import { duration, plural } from "../../../lib/format"
import type { ToolItem } from "../../../thread/reducer"
import { cx } from "../../common"
import { KIND_ICON, StepsGroup, stepsSummary, type StepsSummary } from "../rows"
import { rowKind, type Row } from "./rowsModel"

const MAX_OPEN_FOLDS = 256

/** Open folds are remembered per turn, so scrolling a folded turn out of view and back keeps it open. */
export const useOpenWork = create<Readonly<Record<string, boolean>>>()(() => ({}))
/** Open runs of calls, by row key, kept the same way. */
export const useOpenSteps = create<Readonly<Record<string, boolean>>>()(() => ({}))

export function setBoundedFlag(store: typeof useOpenWork, key: string, value: boolean): void {
  store.setState((prev) => {
    if (value) {
      const entries = Object.entries(prev).filter(([k, v]) => v && k !== key)
      if (entries.length >= MAX_OPEN_FOLDS) entries.splice(0, entries.length - MAX_OPEN_FOLDS + 1)
      entries.push([key, true])
      return Object.fromEntries(entries)
    }
    if (prev[key] === undefined) return prev
    const next = { ...prev }
    delete next[key]
    return next
  }, true)
}

export function StepsRow({ row, workspace }: { readonly row: Row & { readonly type: "steps" }; readonly workspace?: string }) {
  const open = useOpenSteps((state) => state[row.key] === true)
  return <StepsGroup items={row.items} approved={row.approved} open={open} onToggle={() => setBoundedFlag(useOpenSteps, row.key, !open)} {...(workspace === undefined ? {} : { workspace })} />
}

export interface WorkSummary {
  readonly summary: StepsSummary
  readonly agents: number
  readonly thoughts: number
  readonly detail?: string
}

/** Summarizes a folded turn's tool activity, edits, check outcomes, and subagents for at-a-glance scanning. */
export function summarizeWork(rows: readonly Row[]): WorkSummary {
  const tools: ToolItem[] = []
  let agents = 0
  let failedAgents = 0
  let thoughts = 0
  for (const inner of rows) {
    if (inner.type === "tool") {
      if (isAgentItem(inner.item)) {
        agents += 1
        if ((inner.item.agentStatus ?? inner.item.status) === "failed") failedAgents += 1
      } else tools.push(inner.item)
    } else if (inner.type === "steps") {
      for (const item of inner.items) tools.push(item)
    } else if (inner.type === "item" && inner.item.kind === "reasoning") {
      thoughts += 1
    }
  }
  const steps = stepsSummary(tools)
  const summary = { ...steps, failed: steps.failed + failedAgents }
  const parts: string[] = []
  if (summary.text.length > 0) parts.push(summary.text.charAt(0).toLowerCase() + summary.text.slice(1))
  if (agents > 0) parts.push(`delegated ${plural(agents, "agent")}`)
  if (parts.length === 0 && thoughts > 0) parts.push("thought")
  return { summary, agents, thoughts, ...(parts.length > 0 ? { detail: parts.join(", ") } : {}) }
}

export function WorkRow({ row, render }: { readonly row: Row & { readonly type: "work" }; readonly render: (row: Row) => ReactNode }) {
  const open = useOpenWork((state) => state[row.turnId] === true)
  const work = useMemo(() => summarizeWork(row.rows), [row.rows])
  const kinds = work.agents > 0 && !work.summary.kinds.includes("agent") ? [...work.summary.kinds, "agent" as const] : work.summary.kinds
  return (
    <div className={cx("row-work", open && "is-open")}>
      <button type="button" className="disclosure work-head" onClick={() => setBoundedFlag(useOpenWork, row.turnId, !open)} aria-expanded={open}>
        {kinds.length > 0 && (
          <span className="steps-icons" aria-hidden="true">
            {kinds.slice(0, 3).map((kind) => (
              <span key={kind} className={cx("tool-icon", `kind-${kind}`)}>
                {KIND_ICON[kind](11)}
              </span>
            ))}
          </span>
        )}
        <span className="work-label">{row.took < 1_000 ? "Worked" : `Worked for ${duration(row.took)}`}</span>
        {work.detail !== undefined ? (
          <span className="work-steps work-detail" title={row.steps > 0 ? plural(row.steps, "step") : undefined}>
            {work.detail}
          </span>
        ) : row.steps > 0 ? (
          <span className="work-steps">{plural(row.steps, "step")}</span>
        ) : null}
        {(work.summary.additions > 0 || work.summary.deletions > 0) && (
          <span className="tool-counts">
            <span className="add">+{work.summary.additions}</span> <span className="del">-{work.summary.deletions}</span>
          </span>
        )}
        {work.summary.outcomes.map((outcome) => (
          <span key={outcome.label} className={cx("steps-outcome", outcome.ok ? "is-ok" : "is-failed")}>
            {outcome.label}
          </span>
        ))}
        {work.summary.failed > 0 && <span className="steps-outcome is-failed">{String(work.summary.failed)} failed</span>}
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {row.answerMissing === true && <div className="muted">The agent finished without a final reply.</div>}
      {open && (
        <div className="work-body">
          {row.rows.map((inner) => (
            <div key={inner.key} className="work-row" data-kind={rowKind(inner)}>
              {render(inner)}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export function AgentActivitySummary({ threadId, agents }: { readonly threadId: string; readonly agents: readonly TaskRow[] }) {
  if (agents.length === 0) return null
  const running = agents.filter((agent) => agent.status === "running").length
  return <button type="button" className="disclosure work-head" onClick={() => openPanel(threadId, "tasks")} aria-label={`Open agents: ${String(agents.length)} spawned, ${String(running)} running`}>
    <span>{plural(agents.length, "agent")} spawned</span>
    <span className="work-steps">{String(running)} running</span>
    <ChevronRight size={12} />
  </button>
}

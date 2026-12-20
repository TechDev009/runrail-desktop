import { ChevronDown, ChevronRight, Circle, CircleCheck, CircleDot, ListChecks, ShieldAlert, ShieldCheck, ShieldX } from "lucide-react"
import { memo, useState } from "react"







import type { PlanItem, ReviewItem } from "../../../thread/reducer"

import type { PlanStep } from "../../../protocol/schemas"

import { firstLine } from "../../../lib/format"
import { cx, Spinner } from "../../common"

function reviewWho(item: ReviewItem): string {
  if (item.reviewer === "codex") return "Codex's reviewer"
  if (item.source === "reviewer") return "Claude Code's auto mode"
  if (item.source === "rule") return "A Claude Code rule"
  if (item.source === "mode") return "Claude Code's mode"
  return "Claude Code"
}

const REVIEW_VERB: Record<ReviewItem["decision"], string> = {
  reviewing: "is checking",
  approved: "approved",
  denied: "denied",
  "timed-out": "ran out of time on",
  aborted: "stopped checking",
}

const REVIEW_TARGET: Readonly<Record<string, string>> = {
  "process.exec": "a command",
  "filesystem.write": "a file change",
  "network.request": "a network request",
  "sandbox.permission": "wider access",
}

/** E.g. "Codex's reviewer approved" when the row names the call, "... approved a command" when it cannot. */
export function reviewTitle(item: ReviewItem): string {
  const lead = `${reviewWho(item)} ${REVIEW_VERB[item.decision]}`
  return item.detail === undefined ? `${lead} ${REVIEW_TARGET[item.capability] ?? "a tool call"}` : lead
}

export const ReviewRow = memo(function ReviewRow({ item }: { readonly item: ReviewItem }) {
  const tone = item.decision === "approved" ? "is-approved" : item.decision === "denied" ? "is-rejected" : "is-unanswered"
  // An approval's reasons stay a hover away; a call that did not run says why under it.
  const why = item.decision === "approved" || item.decision === "reviewing" ? undefined : item.rationale
  return (
    <div className="row-review">
      <div className={cx("row-approval-done", tone)} title={item.rationale}>
        {item.decision === "reviewing" ? <Spinner size={14} /> : item.decision === "approved" ? <ShieldCheck size={14} /> : item.decision === "denied" ? <ShieldX size={14} /> : <ShieldAlert size={14} />}
        <span>{reviewTitle(item)}</span>
        {item.detail !== undefined && <span className="muted review-detail">{firstLine(item.detail, 120)}</span>}
        {item.risk !== undefined && item.decision !== "reviewing" && <span className={cx("pill", item.risk === "low" ? "is-muted" : item.risk === "medium" ? "is-warn" : "is-error")}>{item.risk} risk</span>}
      </div>
      {why !== undefined && <div className="review-why">{why}</div>}
    </div>
  )
})

export function PlanSteps({ steps }: { readonly steps: readonly PlanStep[] }) {
  return (
    <ol className="plan-steps">
      {steps.map((step, index) => (
        <li key={index} className={cx("plan-step", `is-${step.status}`)}>
          {step.status === "completed" ? <CircleCheck size={14} /> : step.status === "in_progress" ? <CircleDot size={14} /> : <Circle size={14} />}
          <span>{step.text}</span>
        </li>
      ))}
    </ol>
  )
}

/** The running turn's plan, pinned above the composer; the step in progress shows when folded. */
export function LivePlan({ steps, explanation }: { readonly steps: readonly PlanStep[]; readonly explanation?: string }) {
  const [open, setOpen] = useState(true)
  const done = steps.filter((step) => step.status === "completed").length
  const current = steps.find((step) => step.status === "in_progress") ?? steps.find((step) => step.status === "pending")
  return (
    <div className={cx("live-plan", open && "is-open")} role="status" aria-label="Plan">
      <button type="button" className="live-plan-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <ListChecks size={14} />
        <span className="live-plan-count">
          {done} of {steps.length}
        </span>
        <span className="live-plan-current">{open ? (explanation ?? "Plan") : (current?.text ?? "Plan done")}</span>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && <PlanSteps steps={steps} />}
    </div>
  )
}

export const PlanCard = memo(function PlanCard({ item }: { readonly item: PlanItem }) {
  const done = item.steps.filter((step) => step.status === "completed").length
  return (
    <div className="row-plan">
      <div className="plan-head">
        <ListChecks size={14} />
        <span>Plan</span>
        <span className="muted">
          {done} of {item.steps.length} done
        </span>
        <span className="plan-progress" aria-hidden>
          <span style={{ width: `${String(item.steps.length === 0 ? 0 : Math.round((done / item.steps.length) * 100))}%` }} />
        </span>
      </div>
      {item.explanation !== undefined && <div className="plan-explanation">{item.explanation}</div>}
      <PlanSteps steps={item.steps} />
    </div>
  )
})

/** The engine names its verification gates `check`, `test`, and `assure`; any other name is shown as given. */

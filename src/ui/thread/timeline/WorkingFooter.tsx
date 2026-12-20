import { useMemo, useRef } from "react"
import { runLabel } from "../../../app/modelText"
import { useApp, type ThreadRuntime } from "../../../app/store"
import { compact, duration } from "../../../lib/format"
import { API_RETRY, isBusy, type TimelineItem } from "../../../thread/reducer"
import { cx, Spinner, useTicker } from "../../common"
import type { Row } from "./rowsModel"

export function estimate(row: Row | undefined): number {
  if (row === undefined) return 36
  switch (row.type) {
    case "item":
      if (row.item.kind === "assistant") return Math.min(1200, Math.max(72, Math.ceil(row.item.text.length / 72) * 24 + 36))
      if (row.item.kind === "user") return Math.min(400, Math.max(56, Math.ceil(row.item.text.length / 60) * 22 + 32))
      if (row.item.kind === "approval") return 180
      return 36
    case "tool":
    case "steps":
    case "work":
      return 32
    case "lesson":
      return 64
    default:
      return 36
  }
}

interface WorkingActivity {
  readonly phase: string
  readonly tokens: number
  readonly chars: number
  readonly hasRunningTool: boolean
}

function describeWorkingActivity(items: readonly TimelineItem[], activeTurnId: string | undefined): WorkingActivity {
  let chars = 0
  let runningAgents = 0
  let activeAgentTitle: string | undefined
  let activeToolTitle: string | undefined
  let streamingReasoning = false
  let streamingAssistant = false
  let reviewing = false
  let retrying = false

  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    if (item.kind === "turn-end") break
    if (activeTurnId !== undefined && "turnId" in item && item.turnId !== undefined && item.turnId !== activeTurnId) break
    if (item.kind === "user") break
    if (item.kind === "reasoning") {
      chars += item.text.length
      if (item.streaming) streamingReasoning = true
    } else if (item.kind === "assistant") {
      chars += item.text.length
      if (item.streaming) streamingAssistant = true
    } else if (item.kind === "tool" && item.status === "running") {
      if (item.agent !== undefined || item.presentation.kind === "agent") {
        runningAgents += 1
        if (activeAgentTitle === undefined) activeAgentTitle = item.agent?.title ?? item.presentation.title
      } else if (activeToolTitle === undefined) {
        activeToolTitle = item.presentation.title
      }
    } else if (item.kind === "review" && item.decision === "reviewing") {
      reviewing = true
    } else if (item.kind === "notice" && item.code === API_RETRY && index === items.length - 1) {
      retrying = true
    }
  }

  const hasRunningTool = runningAgents > 0 || activeToolTitle !== undefined
  let phase = "Thinking"
  if (retrying) phase = "Retrying"
  else if (runningAgents > 1) phase = `${String(runningAgents)} subagents`
  else if (runningAgents === 1) phase = activeAgentTitle ?? "Running subagent"
  else if (activeToolTitle !== undefined) phase = activeToolTitle
  else if (reviewing) phase = "Reviewing"
  else if (streamingReasoning) phase = "Thinking"
  else if (streamingAssistant) phase = "Writing"

  return { phase, tokens: chars > 0 ? Math.max(1, Math.round(chars / 4)) : 0, chars, hasRunningTool }
}

export function WorkingFooter({ threadId, runtime }: { readonly threadId: string; readonly runtime: ThreadRuntime }) {
  const timeline = runtime.timeline
  const busy = isBusy(timeline)
  const now = useTicker(busy || runtime.engine === "starting")
  const thread = useApp((state) => state.threads.find((item) => item.id === threadId))
  const activity = useMemo(() => describeWorkingActivity(timeline.items, timeline.activeTurnId), [timeline.items, timeline.activeTurnId])
  const lastActivity = useRef({ sig: "", at: Date.now() })
  const sig = `${timeline.activeTurnId ?? ""}:${String(timeline.counters.events)}:${String(timeline.counters.live)}:${String(activity.chars)}`
  if (lastActivity.current.sig !== sig) {
    lastActivity.current = { sig, at: Date.now() }
  }

  if (runtime.engine === "starting")
    return (
      <div className="row-working">
        <span className="working-phase shimmer">Starting agent…</span>
        <Spinner size={14} />
      </div>
    )

  const since = timeline.turnStartedAt
  const elapsedMs = since === undefined ? 0 : Math.max(0, now - since)
  const stalled = busy && !activity.hasRunningTool && now - lastActivity.current.at > 15_000
  const phase = stalled ? "Waiting on model…" : activity.phase
  const run = timeline.activeRun ?? (thread === undefined ? undefined : { backend: thread.backend, model: thread.model, connectionId: thread.connectionId })

  const tooltipParts: string[] = []
  if (run !== undefined) tooltipParts.push(runLabel(run))
  if (activity.tokens > 0 && elapsedMs >= 1_000) {
    const rate = Math.round(activity.tokens / (elapsedMs / 1_000))
    if (rate > 0) tooltipParts.push(`~${String(rate)} tok/s`)
  }
  if (timeline.context !== undefined) {
    const ctx = timeline.context
    tooltipParts.push(ctx.windowTokens !== undefined ? `Context: ${compact(ctx.usedTokens)} / ${compact(ctx.windowTokens)}` : `Context: ${compact(ctx.usedTokens)}`)
  }

  return (
    <div className={cx("row-working", stalled && "is-stalled")} title={tooltipParts.length > 0 ? tooltipParts.join(" · ") : undefined}>
      {since !== undefined && <span className="working-meta">{duration(elapsedMs)}</span>}
      {activity.tokens > 0 && (
        <>
          {since !== undefined && <span className="working-sep" aria-hidden="true">·</span>}
          <span className="working-meta">{compact(activity.tokens)} tokens</span>
        </>
      )}
      {(since !== undefined || activity.tokens > 0) && <span className="working-sep" aria-hidden="true">·</span>}
      <span className={cx("working-phase", !stalled && "shimmer")}>{phase}</span>
      <Spinner size={14} />
      <span className="muted working-hint">Esc to stop</span>
    </div>
  )
}

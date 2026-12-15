import { Bot, CheckCircle2, Cpu, GitBranch, Layers, Shield, ShieldAlert, XCircle } from "lucide-react"
import { useMemo } from "react"
import { ACCESS_LABELS, accessOf, effectivePermission } from "../../app/access"
import { useRunningTasks } from "../../app/tasks"
import { useContextWindows, windowKey } from "../../app/contextWindows"
import { usageLevel } from "../../app/limits"
import { runLabel } from "../../app/modelText"
import { openPanel } from "../../app/panels"
import { useApp } from "../../app/store"
import { rememberedContext } from "../../app/threadContext"
import { compact, duration, plural } from "../../lib/format"
import { isBusy } from "../../thread/reducer"
import { cx, useTicker } from "../common"
import { useRuntime, useThread } from "../hooks"
import { readContext } from "./ContextRing"

export function HarnessTelemetry({ threadId }: { readonly threadId: string }) {
  const thread = useThread(threadId)
  const runtime = useRuntime(threadId)
  const activeWork = useRunningTasks(threadId)
  const defaultPermission = useApp((state) => state.prefs.defaultPermission)
  const timeline = runtime.timeline
  const busy = isBusy(timeline)
  const { pendingApprovals, lastCheck } = useMemo(() => {
    let pendingApprovals = 0
    let lastCheck: boolean | undefined
    for (const item of timeline.items) {
      if (item.kind === "approval" && item.status === "pending") pendingApprovals += 1
      if (item.kind === "notice" && (item.code === "verification.passed" || item.code === "verification.failed")) {
        lastCheck = item.code === "verification.passed"
      }
    }
    return { pendingApprovals, lastCheck }
  }, [timeline.items])
  const now = useTicker(busy && pendingApprovals === 0)

  const run = timeline.activeRun ?? thread
  const key = windowKey(thread?.backend, run?.model ?? thread?.model)
  const rememberedWindow = useContextWindows((state) => state[key])
  const contextUsage = timeline.context ?? rememberedContext(threadId)
  const context = readContext(contextUsage, rememberedWindow)

  const activeTurnId = timeline.activeTurnId ?? timeline.lastTurnEnd?.turnId
  if (thread === undefined || thread.archived === true) return null

  const backend = thread.backend
  const permission = effectivePermission(thread.permission ?? defaultPermission, backend)
  const access = accessOf(thread.mode, permission)

  const [statusTone, statusText] = (() => {
    if (runtime.engine === "failed") return ["is-error", "Engine offline"]
    if (pendingApprovals > 0) return ["is-warn", pendingApprovals === 1 ? "Awaiting approval" : `${String(pendingApprovals)} awaiting approval`]
    if (runtime.engine === "starting") return ["is-busy", "Starting"]
    if (busy) {
      const started = timeline.turnStartedAt
      return ["is-busy", started === undefined ? "Running" : `Running · ${duration(Math.max(0, now - started))}`]
    }
    return runtime.engine === "stopped" ? ["is-idle", "Stopped"] : ["is-ready", "Ready"]
  })()

  const lastChanges = activeTurnId === undefined ? undefined : runtime.changes[activeTurnId]
  const pct = context === undefined ? undefined : Math.round(context.share * 100)
  const contextTone = context === undefined ? "" : usageLevel(context.share)

  return (
    <div className="thread-telemetry" role="region" aria-label="Thread activity">
      <div className="telemetry-group">
        <span className={cx("telemetry-status", statusTone)} title={`Engine: ${runtime.engine}`}>
          <span className="telemetry-dot" aria-hidden="true" />
          <span>{statusText}</span>
        </span>
        {run !== undefined && (
          <span className="telemetry-item telemetry-model" title={runLabel(run)}>
            <Cpu size={11} aria-hidden="true" />
            <span>{runLabel(run)}</span>
          </span>
        )}
        <span className={cx("telemetry-pill", access === "plan" && "is-plan", access === "auto" && "is-auto", access === "full" && "is-danger")} title={`Access mode: ${ACCESS_LABELS[access]}`}>
          {access === "full" ? <ShieldAlert size={11} aria-hidden="true" /> : <Shield size={11} aria-hidden="true" />}
          <span>{ACCESS_LABELS[access]}</span>
        </span>
        {thread.worktree !== undefined && (
          <span className="telemetry-pill is-worktree" title={`Isolated worktree: ${thread.worktree.path}`}>
            <GitBranch size={11} aria-hidden="true" />
            <span>Worktree</span>
          </span>
        )}
      </div>

      <div className="telemetry-group telemetry-right">
        {runtime.queue.length > 0 && (
          <span className="telemetry-item telemetry-queue" title={`${plural(runtime.queue.length, "message")} queued`}>
            <Layers size={11} aria-hidden="true" />
            <span>{String(runtime.queue.length)} queued</span>
          </span>
        )}
        {activeWork > 0 && (
          <button type="button" className="telemetry-btn is-active" onClick={() => openPanel(threadId, "tasks")} title="Open active tasks and subagents">
            <Bot size={11} aria-hidden="true" />
            <span>{plural(activeWork, "task")} active</span>
          </button>
        )}
        {lastCheck !== undefined && (
          <span className={cx("telemetry-check", lastCheck ? "is-ok" : "is-failed")} title={lastCheck ? "Checks passed" : "Checks failed"}>
            {lastCheck ? <CheckCircle2 size={11} aria-hidden="true" /> : <XCircle size={11} aria-hidden="true" />}
            <span>{lastCheck ? "Checks" : "Failed"}</span>
          </span>
        )}
        {lastChanges !== undefined && lastChanges.files > 0 && (
          <button type="button" className="telemetry-btn telemetry-diff" onClick={() => openPanel(threadId, "review")} title={`${plural(lastChanges.files, "file")} changed in latest turn`}>
            <span className="add">+{lastChanges.additions}</span>
            <span className="del">-{lastChanges.deletions}</span>
          </button>
        )}
        {context !== undefined && pct !== undefined && (
          <span className={cx("telemetry-context", contextTone)} title={`Context: ${compact(context.used)} of ${compact(context.window)} tokens (${String(pct)}%)${context.estimated ? ", estimated" : ""}`}>
            <span className="telemetry-bar" aria-hidden="true">
              <span className="telemetry-bar-fill" style={{ width: `${String(Math.min(100, Math.max(0, pct)))}%` }} />
            </span>
            <span className="telemetry-context-pct">{pct}%</span>
          </span>
        )}
      </div>
    </div>
  )
}

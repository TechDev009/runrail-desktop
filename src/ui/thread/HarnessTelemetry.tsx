import { Bot, CheckCircle2, Cpu, GitBranch, Layers, RotateCw, Shield, ShieldAlert, SlidersHorizontal, X, XCircle } from "lucide-react"
import { useMemo } from "react"
import { ACCESS_LABELS, accessOf, effectivePermission } from "../../app/access"
import { ensureEngine, removeSessionRule, threadCapability } from "../../app/engines"
import { useContextWindows, windowKey } from "../../app/contextWindows"
import { usageLevel } from "../../app/limits"
import { runLabel } from "../../app/modelText"
import { openPanel } from "../../app/panels"
import { set, useApp } from "../../app/store"
import { openTask, useTaskRows } from "../../app/tasks"
import { rememberedContext } from "../../app/threadContext"
import type { PermissionRule } from "../../host/types"
import { compact, duration, plural } from "../../lib/format"
import { isBusy } from "../../thread/reducer"
import { cx, Popover, useTicker } from "../common"
import { useProject, useRuntime, useThread } from "../hooks"
import { ContextCard, readContext } from "./ContextRing"

const NO_RULES: readonly PermissionRule[] = []

function RulesPopoverBody({
  threadId,
  sessionRules,
  projectRules,
  globalRules,
  close,
}: {
  readonly threadId: string
  readonly sessionRules: readonly PermissionRule[]
  readonly projectRules: readonly PermissionRule[]
  readonly globalRules: readonly PermissionRule[]
  readonly close: () => void
}) {
  const saved = [
    ...projectRules.map((rule) => ({ ...rule, scope: "Project" as const })),
    ...globalRules.map((rule) => ({ ...rule, scope: "Global" as const })),
  ]
  return (
    <div className="rules-popover" tabIndex={-1} data-autofocus="">
      <div className="rules-pop-head">
        <span className="rules-pop-title">Active approval rules</span>
        <button
          type="button"
          className="rules-pop-link"
          onClick={() => {
            close()
            set({ settings: "permissions" })
          }}
        >
          Manage
        </button>
      </div>
      {sessionRules.length > 0 && (
        <div className="rules-pop-section">
          <div className="rules-pop-label">This session</div>
          {sessionRules.map((rule) => (
            <div key={`${rule.tool}:${rule.match}`} className="rules-pop-row">
              <span className={cx("rule-badge", `is-${rule.policy}`)}>{rule.policy}</span>
              <code className="rules-pop-code" title={`${rule.tool}: ${rule.match}`}>
                {rule.tool}: {rule.match}
              </code>
              <button
                type="button"
                className="rules-pop-revoke"
                aria-label={`Revoke ${rule.tool} ${rule.match}`}
                title="Revoke for this session"
                onClick={() => void removeSessionRule(threadId, rule.tool, rule.match)}
              >
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      )}
      {saved.length > 0 && (
        <div className="rules-pop-section">
          <div className="rules-pop-label">Saved guardrails & rules</div>
          {saved.map((rule) => (
            <div key={`${rule.scope}:${rule.tool}:${rule.match}`} className="rules-pop-row">
              <span className={cx("rule-badge", `is-${rule.policy}`)}>{rule.policy}</span>
              <code className="rules-pop-code" title={`${rule.tool}: ${rule.match}`}>
                {rule.tool}: {rule.match}
              </code>
              <span className="rules-pop-scope">{rule.scope}</span>
            </div>
          ))}
        </div>
      )}
      <p className="rules-pop-note">Saved rules take effect on engine restart. Deny and Ask override session allows.</p>
    </div>
  )
}

export function HarnessTelemetry({ threadId }: { readonly threadId: string }) {
  const thread = useThread(threadId)
  const project = useProject(thread?.projectId)
  const runtime = useRuntime(threadId)
  const { running: runningTasks } = useTaskRows(threadId)
  const defaultPermission = useApp((state) => state.prefs.defaultPermission)
  const globalRules = useApp((state) => state.prefs.permissionRules ?? NO_RULES)
  const contextDisplay = useApp((state) => state.prefs.contextDisplay)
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
  const runningAgents = runningTasks.filter((task) => task.kind === "agent")
  const canCompact = threadCapability(threadId, "session.compact")
  const compaction = !canCompact ? undefined : runtime.compacting === true ? "compacting" : busy ? "busy" : "ready"
  const sessionRules = runtime.sessionRules ?? NO_RULES
  const projectRules = project?.permissionRules ?? NO_RULES
  const totalRules = sessionRules.length + projectRules.length + globalRules.length

  return (
    <div className="thread-telemetry" role="region" aria-label="Thread activity">
      <div className="telemetry-group">
        <span className={cx("telemetry-status", statusTone)} title={runtime.engine === "failed" && runtime.lastError !== undefined ? `Engine: ${runtime.engine} — ${runtime.lastError}` : `Engine: ${runtime.engine}`}>
          <span className="telemetry-dot" aria-hidden="true" />
          <span>{statusText}</span>
        </span>
        {runtime.engine === "failed" && (
          <button
            type="button"
            className="telemetry-item telemetry-action"
            title={runtime.lastError !== undefined ? `Retry starting engine (${runtime.lastError})` : "Retry starting engine"}
            onClick={() => void ensureEngine(threadId).catch(() => undefined)}
          >
            <RotateCw size={11} aria-hidden="true" />
            <span>Retry</span>
          </button>
        )}
        {run !== undefined && (
          <span className="telemetry-item telemetry-model" title={runLabel(run)}>
            <Cpu size={12} aria-hidden="true" />
            <span>{runLabel(run)}</span>
          </span>
        )}
        <span className={cx("telemetry-pill", access === "plan" && "is-plan", access === "auto" && "is-auto", access === "full" && "is-danger")} title={`Access mode: ${ACCESS_LABELS[access]}`}>
          {access === "full" ? <ShieldAlert size={12} aria-hidden="true" /> : <Shield size={12} aria-hidden="true" />}
          <span>{ACCESS_LABELS[access]}</span>
        </span>
        {backend === "native" && totalRules > 0 && (
          <Popover
            side="bottom"
            align="start"
            width={310}
            room={240}
            className="usage-popover"
            trigger={({ toggle, ref, open }) => (
              <button
                ref={ref}
                type="button"
                className={cx("telemetry-btn telemetry-rules-btn", open && "is-open")}
                onClick={toggle}
                aria-haspopup="dialog"
                aria-expanded={open}
                title="Inspect saved rules or revoke session rules"
              >
                <SlidersHorizontal size={10} aria-hidden="true" />
                <span>{plural(totalRules, "rule")}</span>
              </button>
            )}
          >
            {(close) => (
              <RulesPopoverBody
                threadId={threadId}
                sessionRules={sessionRules}
                projectRules={projectRules}
                globalRules={globalRules}
                close={close}
              />
            )}
          </Popover>
        )}
        {thread.worktree !== undefined && (
          <span className="telemetry-pill is-worktree" title={`Isolated worktree: ${thread.worktree.path}`}>
            <GitBranch size={12} aria-hidden="true" />
            <span>Worktree</span>
          </span>
        )}
      </div>

      <div className="telemetry-group telemetry-right">
        {runtime.queue.length > 0 && (
          <span className="telemetry-item telemetry-queue" title={`${plural(runtime.queue.length, "message")} queued`}>
            <Layers size={12} aria-hidden="true" />
            <span>{String(runtime.queue.length)} queued</span>
          </span>
        )}
        {runningTasks.length > 0 && (
          <button
            type="button"
            className="telemetry-btn is-active"
            onClick={() => openTask(threadId, runningAgents.length === 1 ? runningAgents[0]?.id : undefined)}
            title={runningAgents.length > 0 ? "Inspect running subagents" : "Open active tasks"}
          >
            <Bot size={12} aria-hidden="true" />
            <span>{runningAgents.length > 0 && runningAgents.length === runningTasks.length ? plural(runningAgents.length, "subagent") : `${plural(runningTasks.length, "task")} active`}</span>
          </button>
        )}
        {lastCheck !== undefined && (
          <span className={cx("telemetry-check", lastCheck ? "is-ok" : "is-failed")} title={lastCheck ? "Checks passed" : "Checks failed"}>
            {lastCheck ? <CheckCircle2 size={12} aria-hidden="true" /> : <XCircle size={12} aria-hidden="true" />}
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
          <Popover
            side="bottom"
            align="end"
            width={308}
            room={260}
            className="usage-popover"
            trigger={({ toggle, ref, open }) => (
              <button
                ref={ref}
                type="button"
                className={cx("telemetry-context telemetry-context-btn", contextTone, open && "is-open")}
                onClick={toggle}
                aria-haspopup="dialog"
                aria-expanded={open}
                title={`Context budget: ${compact(context.used)} of ${compact(context.window)} tokens (${String(pct)}%)${context.estimated ? ", estimated" : ""} — click to inspect`}
              >
                <span className="telemetry-bar" aria-hidden="true">
                  <span className="telemetry-bar-fill" style={{ width: `${String(Math.min(100, Math.max(0, pct)))}%` }} />
                </span>
                <span className="telemetry-context-pct">{pct}%</span>
              </button>
            )}
          >
            {(close) => (
              <ContextCard
                threadId={threadId}
                backend={thread.backend}
                reading={context}
                used={context.used}
                display={contextDisplay}
                compaction={compaction}
                close={close}
              />
            )}
          </Popover>
        )}
      </div>
    </div>
  )
}

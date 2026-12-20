import { AppWindowMac, Bot, ListChecks, MessageSquare, Target, TriangleAlert, X } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { useShallow } from "zustand/react/shallow"
import { confirmAction } from "../../../app/actions"
import { archiveWithUndo } from "../../../app/archive"
import { isRunning, stopAllBackground, useBackground } from "../../../app/background"
import { computerPlace, useComputerActivity } from "../../../app/computerAgent"
import { cancel, restartEngine, setComputerUse, startFailureText, stopGoal } from "../../../app/engines"
import { elementLabel, type PageComment } from "../../../app/pageComments"
import { openPanel } from "../../../app/panels"
import { promptLabel } from "../../../app/paste"
import { patchRuntime, toast, useApp } from "../../../app/store"
import { openTask, useTaskRows } from "../../../app/tasks"
import { duration, firstLine } from "../../../lib/format"
import { isBusy } from "../../../thread/reducer"
import { Button, cx, IconButton, Spinner, useTicker } from "../../common"
import { useRuntime } from "../../hooks"

export const NO_PAGE_COMMENTS: readonly PageComment[] = []

export function PageCommentChip({ comment, onRemove }: { readonly comment: PageComment; readonly onRemove: () => void }) {
  const label = elementLabel(comment)
  return (
    <span className="composer-token is-comment" title={`${comment.url}${comment.width === undefined ? "" : ` at ${String(comment.width)} px wide`}\n${label}: ${comment.comment}`}>
      <MessageSquare size={12} />
      <span className="composer-token-name">
        {label}: {comment.comment}
      </span>
      <button type="button" className="chip-remove" aria-label={`Remove the comment on ${label}`} onClick={onRemove}>
        <X size={12} />
      </button>
    </span>
  )
}

function LiveSubagentsStrip({ threadId, agents }: { readonly threadId: string; readonly agents: readonly ReturnType<typeof useTaskRows>["running"][number][] }) {
  const now = useTicker(agents.length > 0, 1_000)
  return (
    <div className="strip subagents-strip" role="status" aria-label="Running subagents">
      <Bot size={14} aria-hidden="true" />
      <div className="subagents-pills">
        {agents.map((agent) => (
          <button
            key={agent.id}
            type="button"
            className="subagent-pill"
            title={`${agent.label}${agent.detail ? ` — ${agent.detail}` : ""} · Click to inspect or steer`}
            onClick={() => openTask(threadId, agent.id)}
          >
            <Spinner size={10} />
            <span className="subagent-pill-label">{firstLine(agent.label, 34)}</span>
            {agent.startedAt !== undefined && <span className="subagent-pill-time">{duration(Math.max(0, now - agent.startedAt))}</span>}
          </button>
        ))}
      </div>
    </div>
  )
}

export function Strips({ threadId }: { readonly threadId: string }) {
  const runtime = useRuntime(threadId)
  const worktree = useApp((state) => state.threads.find((item) => item.id === threadId)?.worktree !== undefined)
  const [restarting, setRestarting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const background = useBackground(useShallow((state) => (state[threadId]?.entries ?? []).filter(isRunning).map((entry) => (entry.stoppable ? 1 : 0))))
  const { running: runningTasks } = useTaskRows(threadId)
  const runningAgents = useMemo(() => runningTasks.filter((row) => row.kind === "agent"), [runningTasks])
  const computing = useComputerActivity((state) => state[threadId])
  const place = computerPlace(useApp((state) => state.platform))
  const busy = isBusy(runtime.timeline)
  const strips: ReactNode[] = []
  if (runningAgents.length > 0) strips.push(<LiveSubagentsStrip key="subagents" threadId={threadId} agents={runningAgents} />)
  // The agent is acting on the person's screen; one click takes it off.
  if (busy && computing !== undefined)
    strips.push(
      <div key="computer" className="strip is-computer" role="status">
        <AppWindowMac size={14} />
        <span className="strip-text">{computing.app === undefined ? `Using apps on ${place}` : `Using ${computing.app} on ${place}`}</span>
        <Button
          size="sm"
          onClick={() => {
            setComputerUse(threadId, false)
            void cancel(threadId)
          }}
        >
          Stop
        </Button>
      </div>,
    )
  // Once the turn ends its Stop button goes; work it left running keeps one here.
  if (!busy && background.length > 0) {
    const stoppable = background.filter((value) => value === 1).length
    strips.push(
      <div key="background" className="strip is-background">
        <ListChecks size={14} />
        <span className="strip-text">{background.length === 1 ? "1 task running in the background" : `${String(background.length)} tasks running in the background`}</span>
        <Button size="sm" onClick={() => openPanel(threadId, "tasks")}>
          View
        </Button>
        {stoppable > 0 && (
          <Button
            size="sm"
            loading={stopping}
            onClick={() => {
              setStopping(true)
              void stopAllBackground(threadId)
                .then(({ failed }) => failed > 0 && toast("error", failed === 1 ? "A task could not be stopped" : `${String(failed)} tasks could not be stopped`))
                .finally(() => setStopping(false))
            }}
          >
            {stoppable === background.length ? "Stop all" : `Stop ${String(stoppable)}`}
          </Button>
        )}
      </div>,
    )
  }
  // A removed connection is named under the composer, where picking another model fixes it.
  if (runtime.engine === "failed" && runtime.engineError !== "CONNECTION_REMOVED")
    strips.push(
      <div key="engine" className="strip is-error" role="alert">
        <TriangleAlert size={14} />
        <span>{startFailureText(runtime.engineError, runtime.lastError, worktree)}</span>
        {runtime.engineError === "WORKSPACE_MISSING" ? (
          <Button size="sm" onClick={() => void archiveWithUndo(threadId)}>
            Archive
          </Button>
        ) : (
          <Button
            size="sm"
            loading={restarting}
            onClick={() => {
              setRestarting(true)
              void restartEngine(threadId).finally(() => setRestarting(false))
            }}
          >
            Retry
          </Button>
        )}
      </div>,
    )
  if (runtime.goal !== undefined && runtime.goal.status === "running")
    strips.push(
      <div key="goal" className="strip is-goal">
        <Target size={14} />
        <span className="strip-text">
          Goal · attempt {runtime.goal.iteration} of {runtime.goal.max} · <span className="muted">{firstLine(promptLabel(runtime.goal.objective), 80)}</span>
        </span>
        <Button size="sm" onClick={() => stopGoal(threadId)}>
          Stop goal
        </Button>
      </div>,
    )
  else if (runtime.goal !== undefined && runtime.goal.status !== "stopped")
    strips.push(
      <div key="goal" className={cx("strip", runtime.goal.status === "passed" ? "is-ok" : "is-warn")}>
        <Target size={14} />
        <span className="strip-text">{runtime.goal.status === "passed" ? `Goal reached after ${String(runtime.goal.iteration)} attempt(s)` : `Goal not reached after ${String(runtime.goal.max)} attempts`}</span>
        <IconButton size="sm" label="Dismiss" onClick={() => patchRuntime(threadId, { goal: undefined })}>
          <X size={12} />
        </IconButton>
      </div>,
    )
  if (runtime.restartPending)
    strips.push(
      <div key="restart" className="strip">
        <span className="strip-text">{busy ? "New settings apply when this turn ends." : "New settings apply when the background work ends."}</span>
        {!busy && (
          <Button
            size="sm"
            loading={restarting}
            onClick={() =>
              confirmAction({
                title: "Apply the new settings now?",
                body: "The agent restarts, and the work it left running in the background stops.",
                confirm: "Restart",
                danger: true,
                onConfirm: () => {
                  setRestarting(true)
                  void restartEngine(threadId).finally(() => setRestarting(false))
                },
              })
            }
          >
            Apply now
          </Button>
        )}
      </div>,
    )
  if (runtime.lastError !== undefined && runtime.engine !== "failed")
    strips.push(
      <div key="error" className="strip is-error" role="alert">
        <TriangleAlert size={14} />
        <span className="strip-text">{runtime.lastError}</span>
        <IconButton size="sm" label="Dismiss" onClick={() => patchRuntime(threadId, { lastError: undefined })}>
          <X size={12} />
        </IconButton>
      </div>,
    )
  return strips.length === 0 ? null : <div className="strips">{strips}</div>
}


import { Brain, CircleCheck, CornerDownRight, Download, History, Hourglass, RefreshCw, RotateCcw, ShieldAlert, ShieldCheck, ShieldX, Shrink, Square, TriangleAlert } from "lucide-react"
import { memo, useState } from "react"

import { answerClaudeSdk, restartEngine } from "../../../app/engines"

import { openTurnReview } from "../../../app/panels"
import { setPrefs, useApp } from "../../../app/store"

import { continueAfterReset, dropResume, isLimitNotice, limitReset, openLimit, readLimitMessage, repeatsMessage, resumeNow } from "../../../app/limitResume"
import { resetText } from "../../../app/limits"

import { CLAUDE_SDK_NOTICE, CLAUDE_SDK_NPM_URL, CLAUDE_SDK_TERMS_URL, useClaudeSdk } from "../../../app/claudeSdk"
import { openUrl } from "../../../app/actions"
import { clock } from "../../../app/stayRunning"

import { API_RETRY } from "../../../thread/reducer"

import { THINKING_NAME } from "../../../app/picker"
import { runLabel } from "../../../app/modelText"
import type { NoticeItem, TurnEndItem } from "../../../thread/reducer"

import type { ApiRetry } from "../../../protocol/schemas"
import type { TurnChanges } from "../../../app/store"
import { compact as tokens, duration, plural } from "../../../lib/format"
import { Button, cx, useTicker } from "../../common"

export function gateLabel(name: string | undefined): string {
  if (name === undefined || name === "check") return "Checks"
  if (name === "test") return "Tests"
  if (name === "assure") return "Assurance checks"
  return `Checks (${name})`
}

function turnCount(turns: number): string {
  return `${String(turns)} new turn${turns === 1 ? "" : "s"}`
}

const RETRY_CAUSE: Readonly<Record<string, string>> = {
  overloaded: "the API was overloaded",
  server_error: "the API had a server error",
  billing_error: "the account has a billing problem",
  invalid_request: "the API refused the request",
  model_not_found: "the API did not find the model",
  max_output_tokens: "the reply hit its output limit",
  cloud_credential_error: "the cloud credentials failed",
  oauth_org_not_allowed: "the organization is not allowed",
  account_on_hold: "the account is on hold",
  verification_required: "the account needs verifying",
}

function retryCopy(retry: ApiRetry): string {
  const cause = retry.waitedMs !== undefined
    ? `the API sent nothing for ${duration(retry.waitedMs)}`
    : ((retry.error === undefined ? undefined : RETRY_CAUSE[retry.error]) ?? (retry.status === undefined ? "the request got no answer" : "the request failed"))
  const status = retry.status === undefined ? "" : ` (status ${String(retry.status)})`
  const when = retry.delayMs === 0 ? "at once" : `after ${duration(retry.delayMs)}`
  return `Claude Code retried ${when}, attempt ${String(retry.attempt)} of ${String(Math.max(retry.attempt, retry.maxRetries))}: ${cause}${status}.`
}

export function noticeCopy(item: NoticeItem): string {
  switch (item.code) {
    case "ENGINE_EXITED":
      return "The agent process stopped before the turn finished."
    case "stopped":
      return "Stopped"
    case "compacted": {
      const lead = item.name === "threshold" ? "Context was nearly full, so it was compacted" : "Context compacted"
      return item.sizes === undefined ? `${lead} to make room for more work.` : `${lead}: ${tokens(item.sizes.before)} to ${tokens(item.sizes.after)} tokens.`
    }
    case "verification.passed":
      return `${gateLabel(item.name)} passed`
    case "verification.failed":
      return `${gateLabel(item.name)} failed`
    case "repair.required":
      return `Repair needed${item.message === undefined ? "" : `: ${item.message}`}`
    case "session.imported":
      return item.inTool === true
        ? `Imported from ${item.name ?? "another tool"}. New turns continue a copy of that session in ${item.name ?? "the tool"}, with its own context; the original is left as it was.`
        : `Imported from ${item.name ?? "another tool"}. New turns continue on Runrail with this history as context.`
    case "session.refreshed":
      return `Brought in ${turnCount(item.turns ?? 1)} the session gained in ${item.name ?? "its tool"} since the import.`
    case "session.continued":
      return "Continued here from another thread. The conversation above came along."
    case "model.changed":
      return item.message ?? "Model changed for the next turn."
    case "session.rewound":
      return "The thread went back to here. The turns that followed are in a copy in Archived."
    case "extensions.reloaded":
      return item.level === "error" ? "Extension reload failed and was rolled back." : "Extensions reloaded."
    case API_RETRY:
      return item.retry === undefined ? "Claude Code retried a request." : retryCopy(item.retry)
    case "reviewer.unavailable":
      return item.name === "claude-code"
        ? "Claude Code's auto mode is not available here (the model, its settings, or fast mode), so Runrail asks you instead."
        : "Codex did not turn on its reviewer, so Runrail asks you instead."
    case "reviewer.warning":
      return item.message === undefined ? "Codex's reviewer sent a warning." : `Codex's reviewer: ${item.message}`
    case "thinking.refused": {
      const level = item.name !== undefined && item.name in THINKING_NAME ? THINKING_NAME[item.name as keyof typeof THINKING_NAME] : undefined
      if (item.name === "off") return "The model cannot turn reasoning off, so this turn ran without that setting."
      return `The model refused ${level ?? "this"} reasoning, so this turn ran without a level. The level is hidden for this model.`
    }
    default:
      return item.message ?? (item.level === "error" ? `Something went wrong (${item.code})` : item.code)
  }
}

export const NoticeRow = memo(function NoticeRow({ item, threadId }: { readonly item: NoticeItem; readonly threadId: string }) {
  if (isLimitNotice(item)) return <LimitCard item={item} threadId={threadId} />
  if (item.code === CLAUDE_SDK_NOTICE) return <ClaudeSdkCard threadId={threadId} />
  return <PlainNotice item={item} threadId={threadId} />
})

/** Asks, before Claude Code's first message goes, to download the Claude Agent SDK. */
function ClaudeSdkCard({ threadId }: { readonly threadId: string }) {
  const { status, installing, error } = useClaudeSdk()
  const [busy, setBusy] = useState(false)
  const answer = (install: boolean): void => {
    setBusy(true)
    void answerClaudeSdk(threadId, install).finally(() => setBusy(false))
  }
  return (
    <div className="row-notice is-limit claude-sdk-card" role="status">
      <Download size={14} />
      <div className="limit-body">
        <span className="limit-when">Claude Code works best with the Claude Agent SDK.</span>
        <span>With it, Claude Code asks before it edits files or runs commands. Without it, Claude Code refuses anything it would ask about.</span>
        <span className="claude-sdk-note">
          Runrail downloads it once from npm into its own folder. It is Anthropic's package, under Anthropic's terms:{" "}
          <button type="button" className="user-context-link" onClick={() => void openUrl(status?.npmUrl ?? CLAUDE_SDK_NPM_URL)}>
            npm page
          </button>
          ,{" "}
          <button type="button" className="user-context-link" onClick={() => void openUrl(status?.termsUrl ?? CLAUDE_SDK_TERMS_URL)}>
            Anthropic's terms
          </button>
          .
        </span>
        {error !== undefined && !installing && (
          <span className="claude-sdk-error" role="alert">
            <TriangleAlert size={12} aria-hidden="true" /> Couldn't download it: {error}
          </span>
        )}
        <div className="limit-actions">
          <Button size="sm" variant="primary" icon={<Download size={12} />} loading={installing || busy} disabled={busy} onClick={() => answer(true)}>
            {installing ? "Downloading…" : error === undefined ? "Install and continue" : "Try again"}
          </Button>
          <Button size="sm" disabled={installing || busy} onClick={() => answer(false)}>
            Continue without it
          </Button>
          <span className="limit-always">You can install it later in Settings, Agent.</span>
        </div>
      </div>
    </div>
  )
}

/**
 * A usage limit: when it resets, and, until a message follows, a way to continue
 * then without coming back for it.
 */
function LimitCard({ item, threadId }: { readonly item: NoticeItem; readonly threadId: string }) {
  const open = useApp((state) => openLimit(state.runtime[threadId]?.timeline.items ?? [])?.key === item.key)
  const resume = useApp((state) => state.threads.find((thread) => thread.id === threadId)?.resume)
  const always = useApp((state) => state.prefs.continueAfterLimit)
  const now = useTicker(open, 30_000)
  const { text } = readLimitMessage(item.message)
  const resetAt = limitReset(threadId, item, now)
  const passed = resetAt !== undefined && resetAt <= now
  return (
    <div className="row-notice is-limit" role="status">
      <Hourglass size={14} />
      <div className="limit-body">
        <span>
          {text}
          {resetAt !== undefined && !passed && ` ${resetText(resetAt, now) ?? ""} (${clock(resetAt, now)}).`}
          {passed && " It has reset since."}
        </span>
        {open && (
          <div className="limit-actions">
            {resume !== undefined ? (
              <>
                <span className="limit-when">Continues {clock(resume.at, now)}.</span>
                <Button size="sm" onClick={() => dropResume(threadId)}>
                  Don't continue
                </Button>
              </>
            ) : resetAt !== undefined && !passed ? (
              <Button size="sm" variant="secondary" onClick={() => continueAfterReset(threadId, item, resetAt)}>
                Continue when the limit resets
              </Button>
            ) : (
              <>
                {resetAt === undefined && <span className="limit-when">Runrail could not tell when it resets.</span>}
                <Button size="sm" variant="secondary" icon={<RotateCcw size={12} />} onClick={() => void resumeNow(threadId, repeatsMessage(threadId, item))}>
                  {passed ? "Continue now" : "Try again"}
                </Button>
              </>
            )}
            <label className="limit-always">
              <input
                type="checkbox"
                checked={always}
                onChange={(event) => {
                  setPrefs({ continueAfterLimit: event.target.checked })
                  if (event.target.checked && resume === undefined && resetAt !== undefined && !passed) continueAfterReset(threadId, item, resetAt)
                }}
              />
              Always continue after a limit resets
            </label>
          </div>
        )}
      </div>
    </div>
  )
}

function PlainNotice({ item, threadId }: { readonly item: NoticeItem; readonly threadId: string }) {
  const [restarting, setRestarting] = useState(false)
  const icon =
    item.code === "verification.passed" ? (
      <ShieldCheck size={14} />
    ) : item.level === "error" ? (
      <TriangleAlert size={14} />
    ) : item.code === "session.imported" || item.code === "session.refreshed" ? (
      <Download size={12} />
    ) : item.code === "session.continued" ? (
      <CornerDownRight size={12} />
    ) : item.code === "session.rewound" ? (
      <History size={12} />
    ) : item.code === "stopped" ? (
      <Square size={12} />
    ) : item.code === "thinking.refused" ? (
      <Brain size={12} />
    ) : item.code === "compacted" ? (
      <Shrink size={12} />
    ) : item.code.startsWith("reviewer.") ? (
      <ShieldAlert size={12} />
    ) : item.code === "request.refused" ? (
      <ShieldX size={12} />
    ) : (
      <RefreshCw size={12} />
    )
  return (
    <div className={cx("row-notice", item.level === "error" ? "is-error" : "is-quiet", item.code === "verification.passed" && "is-ok")} role={item.level === "error" ? "alert" : undefined}>
      {icon}
      <span>{noticeCopy(item)}</span>
      {item.code === "ENGINE_EXITED" && (
        <Button
          size="sm"
          loading={restarting}
          icon={<RotateCcw size={12} />}
          onClick={() => {
            setRestarting(true)
            void restartEngine(threadId).finally(() => setRestarting(false))
          }}
        >
          Restart agent
        </Button>
      )}
    </div>
  )
}

/**
 * The end of a turn. When the turn's work folded into a "Worked for" line above the answer, this
 * line only carries what changed and the checks, and is left out when there is neither.
 */
export const TurnEndRow = memo(function TurnEndRow({ item, threadId, changes, checks, folded = false }: { readonly item: TurnEndItem; readonly threadId: string; readonly changes?: TurnChanges; readonly checks?: string; readonly folded?: boolean }) {
  const took = duration(item.endedAt - item.startedAt)
  const changed = changes !== undefined && changes.files > 0
  const run = item.backend === undefined && item.model === undefined && item.connectionId === undefined ? undefined : { backend: item.backend, model: item.model, connectionId: item.connectionId }
  if (folded && !changed && checks === undefined && run === undefined) return null
  // "Worked for 0s" reads as a fault; a turn under a second just worked.
  const quick = item.endedAt - item.startedAt < 1_000
  const cause = item.stopCause === "timeout" ? ": ran out of time" : item.stopCause === "closed" ? ": the session closed" : ""
  const verb = folded ? undefined : item.status === "completed" ? (quick ? "Done" : `Worked for ${took}`) : item.status === "failed" ? (quick ? "Failed" : `Failed after ${took}`) : `${quick ? "Stopped" : `Stopped after ${took}`}${cause}`
  return (
    <div className={cx("row-turn-end", `is-${item.status}`, folded && "is-folded")}>
      <span className="turn-end-line" aria-hidden />
      <span className="turn-end-text">
        {verb}
        {changed && (
          <>
            {verb === undefined ? "" : " · "}
            {plural(changes.files, "file")} changed <span className="add">+{changes.additions}</span> <span className="del">-{changes.deletions}</span>
          </>
        )}
        {run !== undefined && <span className="turn-end-model">{verb === undefined || changed ? " · " : ""}{runLabel(run)}</span>}
      </span>
      {changed && (
        <Button size="sm" onClick={() => openTurnReview(threadId, item.turnId)}>
          View changes
        </Button>
      )}
      {checks !== undefined && (
        <span className="turn-end-checks">
          <CircleCheck size={12} aria-hidden />
          {checks}
        </span>
      )}
      <span className="turn-end-line" aria-hidden />
    </div>
  )
})


import { ShieldAlert, ShieldCheck, ShieldX, TriangleAlert } from "lucide-react"
import { memo, useEffect, useState } from "react"
import { suggestSessionRule } from "../../../app/approvalRules"
import { offersSessionApproval, resolveApproval } from "../../../app/engines"
import { APPROVAL_SETTLE_MS } from "../../../app/attention"

import { get, useApp } from "../../../app/store"





import type { ApprovalItem, ToolItem, UserItem } from "../../../thread/reducer"
import { isQuestion } from "../../../thread/reducer"


import { firstLine } from "../../../lib/format"
import { Button, cx, useOverlays } from "../../common"
import { DiffLines, PatchView } from "../../diff/DiffView"

import { Markdown } from "../Markdown"

import { editDiff, FAILURE_LABELS, looksLikePatch, STOP_CODES, ToolSummary } from "./tools"

const CAPABILITY_LABELS: Record<string, string> = {
  "filesystem.write": "Write files",
  "filesystem.read": "Read files",
  "fs.write": "Write files",
  "fs.read": "Read files",
  write: "Write files",
  read: "Read files",
  process: "Run a command",
  "process.exec": "Run a command",
  shell: "Run a command",
  "shell.exec": "Run a command",
  "network.request": "Use the network",
  "tool.use": "Use a tool",
  network: "Use the network",
  "net.fetch": "Use the network",
  "connector.read": "Read from a connected service",
  "connector.search": "Search a connected service",
  "connector.write": "Change a connected service",
  "connector.notify": "Send a notification",
  "sandbox.permission": "Allow wider access",
  mcp: "Call an MCP tool",
}

/** Why a message did not go: the engine's words when it gave some, else its code. */
export function notSent(item: Pick<UserItem, "errorCode" | "errorMessage">): string {
  const words = item.errorMessage?.trim()
  // An older engine words every failure the same way; its code says more.
  if (words !== undefined && words.length > 0 && words !== "control operation failed") return `Not sent: ${words}`
  return item.errorCode === undefined ? "Not sent" : `Not sent (${item.errorCode})`
}

/** Short question for an approval, e.g. "Run a command?". */
export function approvalQuestion(item: ApprovalItem): string {
  const [first, ...rest] = item.questions ?? []
  // A coding tool's question leads with what it asks, not with a permission.
  if (first !== undefined) return rest.length === 0 ? first.question : `${first.question} (and ${String(rest.length)} more)`
  if (item.action === "plan") return "Start on this plan?"
  if (isQuestion(item) && item.reason !== undefined) return visibleText(item.reason)
  const label = CAPABILITY_LABELS[item.capability]
  return typeof label === "string" ? `${label}?` : "Allow this action?"
}

/** The engine's words for a kind of approval, not for what is being approved. */
const ACTION_KINDS: ReadonlySet<string> = new Set(["command", "file_change", "permission", "plan"])

/** A reason as a tool's call names it: "Bash: npm test" is Bash and the command. */
export function reasonParts(reason: string | undefined): { readonly tool: string; readonly detail: string } | undefined {
  const match = reason === undefined ? null : /^([A-Za-z][\w.-]{0,63}): (\S[\s\S]*)$/.exec(reason)
  return match === null ? undefined : { tool: match[1] ?? "", detail: match[2] ?? "" }
}

/**
 * What is being approved: the action when it names one, else the command, file, or address the
 * reason names. Never the action's kind ("command"), nor only the tool's name the call row shows.
 */
/** The plan a coding tool asks to carry out (Claude Code's ExitPlanMode), as markdown; not a step list. */
export function proposedPlan(item: Pick<ToolItem, "presentation">): string | undefined {
  const p = item.presentation
  return p.kind === "plan" && p.plan === undefined && p.content !== undefined && p.content.trim().length > 0 ? p.content : undefined
}

export function approvalDetail(item: Pick<ApprovalItem, "action" | "reason" | "questions"> & { readonly capability?: string }, gate: Pick<ToolItem, "name"> | undefined): string | undefined {
  if (isQuestion(item)) return undefined
  const action = item.action.trim()
  if (action.length > 0 && action !== gate?.name && !ACTION_KINDS.has(action)) return visibleText(action)
  const detail = reasonParts(item.reason)?.detail
  return detail === undefined ? undefined : visibleText(detail)
}

/** The reason line under the detail, unless the detail already says it. */
export function approvalReasonLine(item: Pick<ApprovalItem, "action" | "reason" | "questions"> & { readonly capability?: string }, detail: string | undefined): string | undefined {
  if (item.reason === undefined || isQuestion(item)) return undefined
  const fromReason = reasonParts(item.reason)?.detail
  return detail !== undefined && fromReason !== undefined && visibleText(fromReason) === detail ? undefined : visibleText(item.reason)
}

/**
 * Controls other than line breaks and tabs, bidirectional overrides, and zero-width characters,
 * written out as `\u{202E}`: a right-to-left override can make a destructive command read as a safe one.
 */
export function visibleText(text: string): string {
  return text.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, (ch) => `\\u{${(ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}}`)
}

export interface ApprovalKeyTarget {
  readonly tagName?: string
  readonly isContentEditable?: boolean
  readonly closest?: (selectors: string) => unknown
}

export interface ApprovalKeyPress {
  readonly key: string
  readonly metaKey: boolean
  readonly ctrlKey: boolean
  readonly altKey: boolean
  readonly shiftKey: boolean
  readonly repeat: boolean
  readonly isComposing: boolean
  readonly defaultPrevented: boolean
  readonly target: ApprovalKeyTarget | null
}

/**
 * What mod+Enter (approve) or mod+Shift+Enter (deny) answers for the thread's approval. Never a
 * held key, a press in the first moments the card is up, or one typed in a field other than the
 * composer (which keeps the keys while it has text to send).
 */
export function approvalShortcut(event: ApprovalKeyPress, shownFor: number): "approve" | "deny" | undefined {
  if (event.defaultPrevented || event.isComposing || event.repeat || event.key !== "Enter" || event.altKey || !(event.metaKey || event.ctrlKey)) return undefined
  if (shownFor < APPROVAL_SETTLE_MS) return undefined
  const target = event.target
  const tag = target?.tagName?.toUpperCase()
  const field = target?.isContentEditable === true || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT"
  if (field && target?.closest?.(".composer-dock") == null) return undefined
  return event.shiftKey ? "deny" : "approve"
}

export type ApprovalRisk = "low" | "medium" | "high"

export interface ApprovalAssessment {
  readonly risk: ApprovalRisk
  readonly scope: string
  readonly caution?: string
}

const APPROVAL_SCOPE_LABELS: Readonly<Record<string, string>> = {
  "filesystem.write": "File write",
  "filesystem.read": "File read",
  "fs.write": "File write",
  "fs.read": "File read",
  write: "File write",
  read: "File read",
  process: "Shell",
  "process.exec": "Shell",
  shell: "Shell",
  "shell.exec": "Shell",
  "network.request": "Network",
  "tool.use": "Tool",
  network: "Network",
  "net.fetch": "Network",
  "connector.read": "Connected service",
  "connector.search": "Connected service",
  "connector.write": "External write",
  "connector.notify": "Notification",
  "sandbox.permission": "Wider access",
  mcp: "MCP tool",
}

const HIGH_RISK_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [/\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+|--recursive|--force)/, "Deletes files recursively or forcefully"],
  [/\bsudo\b/, "Runs with elevated system privileges"],
  [/\bgit\s+push\b[^\n]*(--force|-f\b|--force-with-lease)/, "Force-pushes and can rewrite remote history"],
  [/\bgit\s+reset\s+--hard\b/, "Discards uncommitted local changes"],
  [/\bgit\s+clean\b[^\n]*-[a-zA-Z]*f/, "Permanently deletes untracked files"],
  [/\b(curl|wget)\b[^\n]*\|\s*(sh|bash|zsh)\b/, "Downloads and executes remote code"],
  [/\b(chmod\s+777|chown\s+-R|mkfs\b|dd\s+if=|shutdown\b|reboot\b)/, "Modifies system permissions or disks"],
  [/\b(DROP\s+TABLE|DROP\s+DATABASE|TRUNCATE\s+TABLE)\b/i, "Destructively modifies database schema or data"],
]

const READ_CAPABILITIES = new Set(["read", "fs.read", "filesystem.read", "connector.read", "connector.search"])

export function approvalAssessment(item: Pick<ApprovalItem, "capability" | "action" | "reason">, gate?: Pick<ToolItem, "presentation">): ApprovalAssessment {
  const cap = item.capability
  const presentation = gate?.presentation
  if (cap === "sandbox.permission") return { risk: "high", scope: "Wider access", caution: "Requests access beyond the default workspace sandbox" }
  if (cap === "connector.write") return { risk: "high", scope: "External write", caution: "Modifies state in a connected external service" }
  const label = Object.prototype.hasOwnProperty.call(APPROVAL_SCOPE_LABELS, cap) ? APPROVAL_SCOPE_LABELS[cap] : undefined
  const shell = label === "Shell" || item.action === "command" || presentation?.kind === "shell" || presentation?.kind === "verify"
  const command = [presentation?.command, ...(shell ? [typeof presentation?.detail === "string" ? presentation.detail : "", item.action, item.reason] : [])].join("\n")
  const push = presentation?.intent === "push" || /\bgit\s+push\b/.test(command)
  const scope = push ? "Git push" : shell ? "Shell" : presentation?.kind === "mcp" ? "MCP tool" : label ?? "Action"
  for (const [pattern, caution] of HIGH_RISK_PATTERNS) {
    if (pattern.test(command)) return { risk: "high", scope, caution }
  }
  if (push) return { risk: "high", scope, caution: "Pushes local commits to a remote repository" }
  const readOnly = READ_CAPABILITIES.has(cap) && !shell && presentation?.kind !== "mcp"
  return { risk: readOnly ? "low" : "medium", scope }
}

export const ApprovalCard = memo(function ApprovalCard({ item, threadId, gate, primary }: { readonly item: ApprovalItem; readonly threadId: string; readonly gate?: ToolItem; readonly primary: boolean }) {
  const [busy, setBusy] = useState<"approve" | "session" | "deny" | undefined>()
  const [feedback, setFeedback] = useState<string | undefined>()
  const detail = approvalDetail(item, gate)
  const reasonLine = approvalReasonLine(item, detail)
  const plan = gate === undefined ? undefined : proposedPlan(gate)
  const tool = reasonLine === undefined ? reasonParts(item.reason)?.tool : undefined
  const backend = useApp((state) => state.threads.find((thread) => thread.id === threadId)?.backend)
  const session = offersSessionApproval(threadId)
  // A question whose choices did not arrive is still a question: only the person's answer settles it, so it is never approved.
  const question = isQuestion(item)
  const armed = primary && item.status === "pending" && feedback === undefined && busy === undefined
  // The keys shown on the buttons, while nothing covers the thread.
  useEffect(() => {
    if (!armed) return
    const armedAt = Date.now()
    const key = (event: KeyboardEvent): void => {
      const target = event.target instanceof HTMLElement ? event.target : null
      const answer = approvalShortcut({ key: event.key, metaKey: event.metaKey, ctrlKey: event.ctrlKey, altKey: event.altKey, shiftKey: event.shiftKey, repeat: event.repeat, isComposing: event.isComposing, defaultPrevented: event.defaultPrevented, target }, Date.now() - armedAt)
      if (answer === undefined || (question && answer === "approve")) return
      const state = get()
      if (state.dialog !== undefined || state.settings !== false || state.palette || state.panelMaximized || useOverlays.getState().length > 0) return
      event.preventDefault()
      const approved = answer === "approve"
      setBusy(approved ? "approve" : "deny")
      void resolveApproval(threadId, item.approvalId, approved).then(() => setBusy(undefined))
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [armed, question, threadId, item.approvalId])
  // A question the stop cut short was never answered: it is neither a denial nor a second "Stopped".
  const unanswered = item.status === "rejected" && (item.withdrawn === true || (gate?.errorCode !== undefined && STOP_CODES.has(gate.errorCode)))
  if (item.status !== "pending") {
    const done = (
      <div className={cx("row-approval-done", item.status === "approved" ? "is-approved" : unanswered ? "is-unanswered" : "is-rejected")}>
        {item.status === "approved" ? <ShieldCheck size={14} /> : unanswered ? <ShieldAlert size={14} /> : <ShieldX size={14} />}
        <span>{item.status === "approved" ? "Approved" : item.withdrawn === true ? "Withdrawn" : unanswered ? "Not answered" : ((gate?.errorCode === undefined ? undefined : FAILURE_LABELS[gate.errorCode]) ?? "Denied")}</span>
        {detail !== undefined && <span className="muted">{firstLine(detail, 100)}</span>}
      </div>
    )
    return item.denial === undefined ? done : (
      <div className="row-approval-denied">
        {done}
        <div className="approval-denial">{visibleText(item.denial)}</div>
      </div>
    )
  }
  const assessment = question || item.action === "plan" || plan !== undefined ? undefined : approvalAssessment(item, gate)
  const suggestedRule = backend === "native" ? suggestSessionRule(item, gate, assessment?.risk) : undefined
  // Hard safety floor: high-risk calls never offer a one-click session shortcut.
  const canAllowSession = session && assessment?.risk !== "high" && (backend !== "native" || suggestedRule !== undefined)
  const gateDiff = gate === undefined ? undefined : editDiff(gate)
  const gatePatch = gate !== undefined && gateDiff === undefined && gate.presentation.kind === "patch" && looksLikePatch(gate.presentation.content) ? gate.presentation.content : undefined
  const decide = async (approved: boolean, reason?: string, scope?: "session"): Promise<void> => {
    setBusy(scope === "session" ? "session" : approved ? "approve" : "deny")
    await resolveApproval(threadId, item.approvalId, approved, reason, scope, undefined, undefined, scope === "session" ? suggestedRule?.rule : undefined)
    setBusy(undefined)
  }
  return (
    <div className={cx("row-approval", assessment !== undefined && `is-risk-${assessment.risk}`)} role="group" aria-label="Approval needed" data-primary-approval={primary ? "true" : undefined}>
      <div className="approval-head">
        <ShieldAlert size={16} />
        <span className="approval-title">{approvalQuestion(item)}</span>
        {tool !== undefined && <span className="approval-tool">{tool}</span>}
        {assessment !== undefined && (
          <span className="approval-badges">
            <span className="approval-scope">{assessment.scope}</span>
            <span className={cx("approval-risk", `is-${assessment.risk}`)}>{assessment.risk === "high" ? "High risk" : assessment.risk === "medium" ? "Medium risk" : "Low risk"}</span>
          </span>
        )}
      </div>
      {assessment?.caution !== undefined && (
        <div className="approval-caution" role="note">
          <TriangleAlert size={12} aria-hidden="true" />
          <span>{assessment.caution}</span>
        </div>
      )}
      {gate !== undefined && (
        <div className="approval-gate">
          <ToolSummary item={gate} asking />
        </div>
      )}
      {plan !== undefined && (
        <div className="approval-plan">
          <Markdown text={plan} />
        </div>
      )}
      {gateDiff !== undefined && (
        <div className="approval-diff">
          <DiffLines lines={gateDiff.map((line) => ({ ...line, text: visibleText(line.text) }))} numbers={false} {...(gate?.presentation.path === undefined ? {} : { path: gate.presentation.path })} />
        </div>
      )}
      {gatePatch !== undefined && (
        <div className="approval-diff">
          <PatchView patch={visibleText(gatePatch)} numbers={false} />
        </div>
      )}
      {detail !== undefined && <pre className="approval-action">{detail}</pre>}
      {reasonLine !== undefined && <div className="approval-reason">{reasonLine}</div>}
      {question && item.status === "pending" ? (
        <div className="approval-actions">
          <span className="muted">Runrail could not show this question's choices. Decline it, and the agent asks in its reply instead.</span>
          <Button size="sm" loading={busy === "deny"} disabled={busy !== undefined} onClick={() => void decide(false, "Ask this in your reply")} {...(primary ? { kbd: "mod+shift+enter" } : {})}>
            Decline
          </Button>
        </div>
      ) : feedback === undefined ? (
        <div className="approval-actions">
          <Button variant="primary" size="sm" loading={busy === "approve"} disabled={busy !== undefined} onClick={() => void decide(true)} {...(primary ? { kbd: "mod+enter" } : {})}>
            Approve
          </Button>
          {canAllowSession && (
            <Button
              size="sm"
              loading={busy === "session"}
              disabled={busy !== undefined}
              title={suggestedRule !== undefined ? `Adds a temporary session rule (${suggestedRule.rule.tool}: ${suggestedRule.rule.match}) that you can revoke anytime` : "Claude Code allows calls like this one for the rest of the session, by the rule it suggests"}
              onClick={() => void decide(true, undefined, "session")}
            >
              {suggestedRule?.label ?? "Allow for this session"}
            </Button>
          )}
          <Button size="sm" loading={busy === "deny"} disabled={busy !== undefined} onClick={() => void decide(false)} {...(primary ? { kbd: "mod+shift+enter" } : {})}>
            {item.action === "plan" ? "Keep planning" : "Deny"}
          </Button>
          <Button size="sm" disabled={busy !== undefined} onClick={() => setFeedback("")}>
            Deny with feedback…
          </Button>
        </div>
      ) : (
        <div className="approval-feedback">
          <input
            autoFocus
            value={feedback}
            maxLength={2_000}
            placeholder="Tell the agent what to do instead"
            aria-label="Feedback for the agent"
            onChange={(event) => setFeedback(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && feedback.trim().length > 0) void decide(false, feedback.trim())
              if (event.key === "Escape") setFeedback(undefined)
            }}
          />
          <Button size="sm" onClick={() => setFeedback(undefined)}>
            Cancel
          </Button>
          <Button size="sm" variant="danger" disabled={feedback.trim().length === 0 || busy !== undefined} loading={busy === "deny"} onClick={() => void decide(false, feedback.trim())}>
            Deny
          </Button>
        </div>
      )}
    </div>
  )
})

/** Who decided a call without asking the person: Codex's reviewer, or Claude Code's auto mode, a rule, or its mode. */

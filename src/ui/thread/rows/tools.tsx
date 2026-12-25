import { PlanSteps } from "./cards"
import { Bot, ChevronDown, ChevronRight, FileCode, FilePen, FilePlus, FileSearch, FolderTree, Globe, ListChecks, Plug, ShieldAlert, ShieldCheck, SquareTerminal, Wrench } from "lucide-react"
import { memo, useMemo, useState, type ReactNode } from "react"






import { openFileMenu } from "../../../app/fileMenu"
import { isHtmlPage, openFileLink, previewWorkspaceChanges, previewWorkspaceFile } from "../../../app/filePreview"

import type { ToolItem } from "../../../thread/reducer"

import type { ToolKind } from "../../../protocol/schemas"

import { countLines, editLines, type DiffLine } from "../../../lib/diff"
import { basename, duration, firstLine, plural } from "../../../lib/format"
import { CopyButton, cx, Spinner } from "../../common"
import { DiffLines, PatchView } from "../../diff/DiffView"

import { Markdown } from "../Markdown"
import { proposedPlan, visibleText } from "./approval"

export const KIND_ICON: Record<ToolKind, (size: number) => ReactNode> = {
  read: (size) => <FileSearch size={size} />,
  write: (size) => <FilePlus size={size} />,
  edit: (size) => <FilePen size={size} />,
  patch: (size) => <FileCode size={size} />,
  shell: (size) => <SquareTerminal size={size} />,
  search: (size) => <FileSearch size={size} />,
  list: (size) => <FolderTree size={size} />,
  web: (size) => <Globe size={size} />,
  agent: (size) => <Bot size={size} />,
  plan: (size) => <ListChecks size={size} />,
  verify: (size) => <ShieldCheck size={size} />,
  mcp: (size) => <Plug size={size} />,
  other: (size) => <Wrench size={size} />,
}

function toolDetail(item: ToolItem): string | undefined {
  const p = item.presentation
  if (p.kind === "shell" && p.command !== undefined) return p.title.includes(firstLine(p.command, 80)) ? undefined : firstLine(p.command, 160)
  if (p.path !== undefined && p.path !== "." && !p.title.includes(p.path)) return p.path
  if (p.query !== undefined && !p.title.includes(p.query)) return p.query
  if (p.url !== undefined && !p.title.includes(p.url)) return p.url
  if (p.kind === "mcp" && p.server !== undefined) return `${p.server}${p.tool === undefined ? "" : ` · ${p.tool}`}`
  return undefined
}

export function editDiff(item: ToolItem, maxWriteLines?: number): DiffLine[] | undefined {
  const p = item.presentation
  if (p.edits !== undefined && p.edits.length > 0) return p.edits.flatMap((edit) => editLines(edit.oldText, edit.newText))
  // A trailing newline ends the last line; it is not one more line. An overwrite shows the file as
  // written, not as all new lines: the old text is not here to compare, and the counts say what changed.
  if (p.kind === "write" && p.content !== undefined) {
    const kind = item.created === false ? ("context" as const) : ("add" as const)
    return p.content.replace(/\n$/, "").split("\n", maxWriteLines).map((text) => ({ kind, text }))
  }
  return undefined
}

/** Lines added and removed: the engine's count for a file write when it gave one, else the shown diff's. */
export function toolCounts(item: ToolItem, diff: readonly DiffLine[] | undefined): { readonly additions: number; readonly deletions: number } | undefined {
  if (item.additions !== undefined && item.deletions !== undefined) return { additions: item.additions, deletions: item.deletions }
  const { additions, deletions } = item.presentation
  if (additions !== undefined && deletions !== undefined) return { additions, deletions }
  return diff === undefined ? undefined : countLines(diff)
}

export function looksLikePatch(value: string | undefined): value is string {
  return value !== undefined && /^@@ -\d+/m.test(value)
}

export const FAILURE_LABELS: Record<string, string> = {
  APPROVAL_DENIED: "Denied",
  REVIEW_DENIED: "Denied",
  QUESTION_IN_REPLY: "Asked in reply",
  APPROVAL_TIMEOUT: "No answer",
  APPROVAL_CANCELLED: "Stopped",
  APPROVAL_CLOSED: "Stopped",
  INTERRUPTED: "Stopped",
  TURN_ENDED: "Stopped",
}

/**
 * Codes for work a stop cut short. The turn says "Stopped" once, in its own line; the work it cut
 * short is marked quietly, not as a failure.
 */
export const STOP_CODES: ReadonlySet<string> = new Set(["APPROVAL_CANCELLED", "APPROVAL_CLOSED", "INTERRUPTED", "TURN_ENDED"])

/** An approval that did not go through reads as what happened to it; a denial carries the user's feedback. */
function failureText(item: Pick<ToolItem, "errorCode" | "errorMessage">): string {
  const message = item.errorMessage ?? ""
  switch (item.errorCode) {
    case "APPROVAL_DENIED": {
      const feedback = /^approval denied for [^:]+: (.+)$/s.exec(message)?.[1]?.trim()
      return feedback === undefined || feedback.length === 0 ? "You denied this." : `You denied this: ${feedback}`
    }
    // The coding tool's own reviewer, rules, or mode refused it; the engine's words name which tool.
    case "REVIEW_DENIED":
      return message.length > 0 ? `${message}.` : "Denied without asking you."
    case "APPROVAL_TIMEOUT":
      return "No one answered in time."
    default:
      return message
  }
}

/** Why a call or a subagent failed, in words; work a stop cut short says nothing more than the stop does. */
export function failureLine(item: Pick<ToolItem, "errorCode" | "errorMessage">): string | undefined {
  if (item.errorMessage === undefined || (item.errorCode !== undefined && STOP_CODES.has(item.errorCode))) return undefined
  return failureText(item)
}

/** Failed calls read as words; the stable code stays on hover for diagnostics. */
export function FailedStatus({ code }: { readonly code: string | undefined }) {
  return (
    <span className={code !== undefined && (STOP_CODES.has(code) || code === "QUESTION_IN_REPLY") ? "status-stopped" : "status-failed"} title={code}>
      {(code === undefined ? undefined : FAILURE_LABELS[code]) ?? "Failed"}
    </span>
  )
}

/** Present tense with -ing while a call runs, past tense once it is done: "Running git status", "Ran git status". */
const TENSES: readonly (readonly [string, string, string])[] = [
  ["Run ", "Running ", "Ran "],
  ["Read ", "Reading ", "Read "],
  ["Write ", "Writing ", "Wrote "],
  ["Edit ", "Editing ", "Edited "],
  ["Patch ", "Patching ", "Patched "],
  ["Apply patch", "Applying patch", "Applied patch"],
  ["List ", "Listing ", "Listed "],
  ["Search ", "Searching ", "Searched "],
  ["Fetch ", "Fetching ", "Fetched "],
  ["Verify ", "Verifying ", "Verified "],
]

export function toolTitle(item: ToolItem): string {
  const title = item.presentation.title || item.name
  if (item.status === "failed") return title
  for (const [base, running, done] of TENSES) {
    if (title.startsWith(base)) return `${item.status === "running" ? running : done}${title.slice(base.length)}`
  }
  return title
}

export interface CodeModeAuditProposal {
  readonly kind: "patch" | "command"
  readonly path?: string
  readonly program?: string
  readonly args?: readonly string[]
  readonly rationale: string
  readonly requiresApproval: boolean
}

export interface CodeModeAudit {
  readonly ok: boolean
  readonly rpcCalls: number
  readonly durationMs: number
  readonly rssBytes?: number
  readonly timedOut: boolean
  readonly truncated: boolean
  readonly logs: readonly string[]
  readonly proposals: readonly CodeModeAuditProposal[]
  readonly result?: unknown
  readonly errorCode?: string
  readonly error?: string
}

export function isCodeModeTool(item: Pick<ToolItem, "name" | "presentation">): boolean {
  return item.name === "code_mode" || item.presentation.tool === "code_mode"
}

const MAX_CODEMODE_AUDIT_CHARS = 512 * 1024

export function parseCodeModeAudit(output: string | undefined): CodeModeAudit | undefined {
  if (output === undefined || output.length === 0 || output.length > MAX_CODEMODE_AUDIT_CHARS) return undefined
  if (output.trim().length === 0) return undefined
  let raw: unknown
  try {
    raw = JSON.parse(output)
  } catch {
    return undefined
  }
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.ok !== "boolean" || typeof obj.rpcCalls !== "number" || typeof obj.durationMs !== "number") return undefined
  const logs = Array.isArray(obj.logs) ? obj.logs.filter((line): line is string => typeof line === "string") : []
  const proposals: CodeModeAuditProposal[] = []
  if (Array.isArray(obj.proposals)) {
    for (const entry of obj.proposals) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue
      const p = entry as Record<string, unknown>
      if ((p.kind === "patch" || p.kind === "command") && typeof p.rationale === "string") {
        proposals.push({
          kind: p.kind,
          ...(typeof p.path === "string" ? { path: p.path } : {}),
          ...(typeof p.program === "string" ? { program: p.program } : {}),
          ...(Array.isArray(p.args) ? { args: p.args.filter((a): a is string => typeof a === "string") } : {}),
          rationale: p.rationale,
          requiresApproval: p.requiresApproval !== false,
        })
      }
    }
  }
  return {
    ok: obj.ok,
    rpcCalls: obj.rpcCalls,
    durationMs: obj.durationMs,
    ...(typeof obj.rssBytes === "number" ? { rssBytes: obj.rssBytes } : {}),
    timedOut: obj.timedOut === true,
    truncated: obj.truncated === true,
    logs,
    proposals,
    ...("result" in obj ? { result: obj.result } : {}),
    ...(typeof obj.errorCode === "string" ? { errorCode: obj.errorCode } : {}),
    ...(typeof obj.error === "string" ? { error: obj.error } : {}),
  }
}

/** `asking`: the call waits on an approval, so it reads as the question (what it would do), not as running. */
export function ToolSummary({ item, children, approved = false, asking = false }: { readonly item: ToolItem; readonly children?: number; readonly approved?: boolean; readonly asking?: boolean }) {
  const diff = editDiff(item, 2_000)
  const counts = toolCounts(item, diff)
  const detail = toolDetail(item)
  const codeMode = isCodeModeTool(item)
  const audit = useMemo(() => (codeMode ? parseCodeModeAudit(item.output) : undefined), [codeMode, item.output])
  return (
    <>
      <span className={cx("tool-icon", `kind-${item.presentation.kind}`)}>{codeMode ? <FileCode size={14} /> : KIND_ICON[item.presentation.kind](13)}</span>
      <span className="tool-title">{asking ? item.presentation.title || item.name : toolTitle(item)}</span>
      {detail !== undefined && <span className="tool-detail">{detail}</span>}
      {audit !== undefined && (
        <span className="codemode-meta-inline">
          <span className="codemode-pill">{String(audit.rpcCalls)}/64 RPC</span>
          <span className="codemode-pill">{String(audit.durationMs)}ms</span>
          {audit.proposals.length > 0 && (
            <span className="codemode-pill is-approval">{plural(audit.proposals.length, "proposal")} awaiting approval</span>
          )}
        </span>
      )}
      {counts !== undefined && (counts.additions > 0 || counts.deletions > 0) && (
        <span className="tool-counts">
          <span className="add">+{counts.additions}</span> <span className="del">-{counts.deletions}</span>
        </span>
      )}
      {children !== undefined && children > 0 && <span className="tool-detail">{plural(children, "step")}</span>}
      {approved && (
        <span className="tool-approved" title="You approved this">
          <ShieldCheck size={12} aria-label="You approved this" />
        </span>
      )}
      <span className="tool-status">
        {asking ? null : item.status === "running" ? (
          <Spinner size={12} />
        ) : item.status === "failed" ? (
          <FailedStatus code={item.errorCode} />
        ) : item.endedAt !== undefined && item.endedAt - item.at >= 2_000 ? (
          <span className="muted">{duration(item.endedAt - item.at)}</span>
        ) : null}
      </span>
    </>
  )
}

/** A failure the person has to act on (a sign-in, a limit, a policy), so its row opens and stays out of a run. */
export function needsAttention(item: ToolItem): boolean {
  return item.status === "failed" && /RATE_LIMIT|QUOTA|AUTH|SECURITY|POLICY|REVIEW_DENIED|APPROVAL_DENIED|QUESTION_IN_REPLY/.test(item.errorCode ?? "")
}

export const ToolRow = memo(function ToolRow({
  item,
  childItems,
  workspace,
  compact,
  approved = false,
}: {
  readonly item: ToolItem
  readonly childItems?: readonly ToolItem[]
  readonly workspace?: string
  readonly compact?: boolean
  readonly approved?: boolean
}) {
  const autoOpen = item.status === "running" && item.presentation.kind === "shell"
  const [toggled, setToggled] = useState<boolean | undefined>()
  const open = toggled ?? (autoOpen || needsAttention(item))
  return (
    <div className={cx("row-tool", compact === true && "is-compact", item.status === "failed" && "is-failed")}>
      <button type="button" className="tool-head" onClick={() => setToggled(!open)} aria-expanded={open}>
        <ToolSummary item={item} approved={approved} {...(childItems === undefined ? {} : { children: childItems.length })} />
        <span className="tool-chevron">{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
      </button>
      {open && <ToolBody item={item} {...(childItems === undefined ? {} : { childItems })} {...(workspace === undefined ? {} : { workspace })} />}
    </div>
  )
})

function Output({ text, label }: { readonly text: string; readonly label?: string }) {
  return (
    <div className="tool-output">
      <div className="tool-output-head">
        <span>{label ?? "Output"}</span>
        <CopyButton text={text} label="Copy output" />
      </div>
      <pre>{text}</pre>
    </div>
  )
}

export function ToolBody({ item, childItems, workspace }: { readonly item: ToolItem; readonly childItems?: readonly ToolItem[]; readonly workspace?: string }) {
  const p = item.presentation
  const diff = editDiff(item, 2_000)
  const codeMode = isCodeModeTool(item)
  const audit = useMemo(() => (codeMode ? parseCodeModeAudit(item.output) : undefined), [codeMode, item.output])
  const parts: ReactNode[] = []
  if (codeMode) {
    if (p.content !== undefined && p.content.length > 0) {
      parts.push(<Output key="cm-script" text={p.content} label="Code-Mode TypeScript" />)
    }
    if (audit !== undefined) {
      parts.push(
        <div key="cm-meta" className="codemode-audit-bar">
          <span className="codemode-pill">{String(audit.rpcCalls)} / 64 RPC calls</span>
          <span className="codemode-pill">{String(audit.durationMs)}ms</span>
          {audit.rssBytes !== undefined && (
            <span className="codemode-pill">{String(Math.max(1, Math.round(audit.rssBytes / (1024 * 1024))))} MB RSS</span>
          )}
          {audit.timedOut && <span className="codemode-pill is-error">Timed out</span>}
          {audit.truncated && <span className="codemode-pill is-approval">Payload capped</span>}
        </div>,
      )
      if (audit.proposals.length > 0) {
        parts.push(
          <div key="cm-proposals" className="codemode-proposals">
            <div className="codemode-proposals-head">
              <ShieldAlert size={12} aria-hidden="true" />
              <span>Queued mutations ({String(audit.proposals.length)}) — routed to approval</span>
            </div>
            {audit.proposals.map((prop, idx) => (
              <div key={idx} className="codemode-proposal">
                <span className="codemode-pill is-approval">{prop.kind === "patch" ? "Patch" : "Command"} · Awaiting approval</span>
                <span className="codemode-proposal-target">
                  {prop.kind === "patch"
                    ? visibleText(prop.path ?? "")
                    : visibleText([prop.program ?? "", ...(prop.args ?? [])].join(" ").trim())}
                </span>
                <span className="codemode-proposal-rationale">{visibleText(prop.rationale)}</span>
              </div>
            ))}
          </div>,
        )
      }
      if (audit.logs.length > 0) {
        parts.push(<Output key="cm-logs" text={audit.logs.join("\n")} label="Console logs" />)
      }
      if (audit.error !== undefined && audit.error.length > 0) {
        parts.push(<div key="cm-err" className="tool-error" role="alert">{visibleText(audit.error)}</div>)
      }
      if (audit.result !== undefined && audit.result !== null) {
        const formatted = typeof audit.result === "string" ? audit.result : JSON.stringify(audit.result, null, 2)
        parts.push(<Output key="cm-res" text={formatted} label="Return value" />)
      }
    }
  }
  if (p.kind === "shell" && p.command !== undefined) {
    parts.push(
      <pre key="cmd" className="tool-command">
        <span className="prompt">$ </span>
        {p.command}
      </pre>,
    )
  }
  if (diff !== undefined) parts.push(<DiffLines key="diff" lines={diff} numbers={false} {...(p.path === undefined ? {} : { path: p.path })} />)
  else if (p.kind === "patch" && looksLikePatch(p.content)) parts.push(<PatchView key="patch" patch={p.content} numbers={false} />)
  if (p.kind === "plan" && p.plan !== undefined) parts.push(<PlanSteps key="plan" steps={p.plan} />)
  if (p.kind === "other" && p.title.startsWith("Message agent") && p.content !== undefined) parts.push(<Output key="message" text={p.content} label="Message" />)
  const proposed = proposedPlan(item)
  if (proposed !== undefined)
    parts.push(
      <div key="proposed" className="tool-plan">
        <Markdown text={proposed} {...(workspace === undefined ? {} : { workspace })} />
      </div>,
    )
  if (childItems !== undefined && childItems.length > 0)
    parts.push(
      <div key="children" className="tool-children">
        {childItems.map((child) => (
          <ToolRow key={child.key} item={child} compact {...(workspace === undefined ? {} : { workspace })} />
        ))}
      </div>,
    )
  const failure = failureLine(item)
  if (failure !== undefined) parts.push(<div key="error" className="tool-error" role="alert">{failure}</div>)
  if (audit === undefined && item.output !== undefined && item.output.length > 0 && diff === undefined && p.kind !== "plan") parts.push(<Output key="out" text={item.output} {...(p.kind === "read" ? { label: "Content" } : {})} />)
  const paths = p.path !== undefined ? [p.path] : (p.paths ?? [])
  if (workspace !== undefined && paths.length > 0 && (p.kind === "read" || p.kind === "write" || p.kind === "edit" || p.kind === "patch"))
    parts.push(
      <div key="files" className="tool-files">
        {paths.slice(0, 12).map((path) => (
          <button key={path} type="button" className="chip" onClick={() => previewToolFile(item, workspace, path)} onContextMenu={(event) => openFileMenu(event, workspace, path)} title={`${p.kind === "read" ? "Open" : "View changes to"} ${path}. Right-click for more.`}>
            {basename(path)}
          </button>
        ))}
      </div>,
    )
  if (parts.length === 0) parts.push(<div key="none" className="muted tool-none">{item.status === "running" ? "Running…" : "No output"}</div>)
  return <div className="tool-body">{parts}</div>
}

export function previewToolFile(item: ToolItem, workspace: string, path: string): void {
  const p = item.presentation
  if (isHtmlPage(path) && (p.kind === "read" || item.created === true)) return openFileLink(workspace, path)
  if (p.kind === "read") return previewWorkspaceFile(workspace, path)
  const paths = p.path === undefined ? (p.paths ?? []) : [p.path]
  const diff = editDiff(item, 2_000)
  const change = diff !== undefined && paths.length === 1 && (p.kind !== "write" || item.created === true) ? { lines: diff } : p.kind === "patch" && paths.length === 1 && looksLikePatch(p.content) ? { patch: p.content } : undefined
  previewWorkspaceChanges(workspace, path, change)
}

/** A delegated subagent: its own nested tool calls and final report, collapsed by default. */

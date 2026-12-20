import { Bot, ChevronDown, ChevronRight } from "lucide-react"
import { memo, useState } from "react"







import type { AssistantItem, ReasoningItem, ToolItem } from "../../../thread/reducer"

import type { CommandIntent, ToolKind } from "../../../protocol/schemas"

import { duration, firstLine, plural } from "../../../lib/format"
import { cx, Spinner, useTicker } from "../../common"

import { Markdown } from "../Markdown"
import { ReasoningRow } from "./messages"
import { editDiff, FailedStatus, failureLine, KIND_ICON, STOP_CODES, toolCounts, ToolRow, toolTitle } from "./tools"

export type AgentChildItem = ToolItem | AssistantItem | ReasoningItem

export function AgentTranscript({ items, parentCallId, workspace }: { readonly items: readonly AgentChildItem[]; readonly parentCallId: string; readonly workspace?: string }) {
  return <>{items.filter((child) => child.parentCallId === parentCallId).map((child) => child.kind === "assistant" ? (
    <div key={child.key} className="agent-report"><Markdown text={child.text} {...(workspace === undefined ? {} : { workspace })} /></div>
  ) : child.kind === "reasoning" ? (
    <ReasoningRow key={child.key} item={child} />
  ) : child.agent !== undefined || child.presentation.kind === "agent" ? (
    <AgentRow key={child.key} item={child} childItems={items.filter((entry) => entry.key !== child.key)} {...(workspace === undefined ? {} : { workspace })} />
  ) : <ToolRow key={child.key} item={child} compact {...(workspace === undefined ? {} : { workspace })} />)}</>
}

export const AgentRow = memo(function AgentRow({ item, childItems, workspace }: { readonly item: ToolItem; readonly childItems: readonly AgentChildItem[]; readonly workspace?: string }) {
  const [open, setOpen] = useState(false)
  const running = (item.agentStatus ?? item.status) === "running"
  const current = running ? [...childItems].reverse().find((child): child is ToolItem => child.kind === "tool" && child.status === "running") : undefined
  const title = item.agent?.title ?? item.presentation.title
  const failure = failureLine(item)
  return (
    <div className={cx("row-agent", running && "is-running", item.status === "failed" && "is-failed")}>
      <button type="button" className="agent-head" onClick={() => setOpen((value) => !value)} aria-expanded={open}>
        <span className="tool-icon kind-agent">
          <Bot size={14} />
        </span>
        <span className="agent-type">{item.agent?.agentType ?? "Subagent"}</span>
        <span className="tool-title">{title}</span>
        <span className="tool-detail">{current === undefined ? plural(childItems.length, "step") : firstLine(current.presentation.title, 80)}</span>
        <span className="tool-status">
          {running ? <Spinner size={12} /> : item.status === "failed" ? <FailedStatus code={item.errorCode} /> : item.endedAt === undefined ? null : <span className="muted">{duration(item.endedAt - item.at)}</span>}
        </span>
        <span className="tool-chevron">{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
      </button>
      {open && (
        <div className="agent-body">
          {childItems.length === 0 ? (
            <div className="muted tool-none">{running ? "Starting…" : "No tool calls"}</div>
          ) : (
            <AgentTranscript items={childItems} parentCallId={item.callId} {...(workspace === undefined ? {} : { workspace })} />
          )}
          {failure !== undefined && <div className="tool-error" role="alert">{failure}</div>}
          {item.output !== undefined && item.output.length > 0 && (
            <div className="agent-report">
              <Markdown text={item.output} {...(workspace === undefined ? {} : { workspace })} />
            </div>
          )}
        </div>
      )}
    </div>
  )
})

const OUTCOMES: Readonly<Record<CommandIntent, readonly [passed: string, failed: string]>> = {
  test: ["tests passed", "tests failed"],
  build: ["build passed", "build failed"],
  lint: ["lint passed", "lint failed"],
  typecheck: ["types passed", "types failed"],
  commit: ["committed", "commit failed"],
  push: ["pushed", "push failed"],
  pr: ["opened a PR", "PR failed"],
}

export interface StepsSummary {
  readonly text: string
  /** The latest result of each kind of check or commit in the run, in the order each first ran. */
  readonly outcomes: readonly { readonly label: string; readonly ok: boolean }[]
  /** Calls that failed and are not a check or commit, which an outcome already reports. */
  readonly failed: number
  readonly additions: number
  readonly deletions: number
  /** The kinds of call in the run, in the order each first appears. */
  readonly kinds: readonly ToolKind[]
}

function times(count: number): string {
  return count === 1 ? "once" : count === 2 ? "twice" : `${String(count)} times`
}

export function stepsSummary(items: readonly ToolItem[]): StepsSummary {
  let commands = 0
  let reads = 0
  let searches = 0
  let web = 0
  let tools = 0
  let unnamed = 0
  let additions = 0
  let deletions = 0
  let failed = 0
  const edited = new Set<string>()
  const outcomes = new Map<CommandIntent, boolean>()
  const kinds = new Set<ToolKind>()
  for (const item of items) {
    const p = item.presentation
    kinds.add(p.kind)
    if (p.kind === "shell" || p.kind === "verify") commands += 1
    else if (p.kind === "read") reads += 1
    else if (p.kind === "search" || p.kind === "list") searches += 1
    else if (p.kind === "web") web += 1
    else if (p.kind === "write" || p.kind === "edit" || p.kind === "patch") {
      if (item.status === "failed") {
        if (item.errorCode === undefined || !STOP_CODES.has(item.errorCode)) failed += 1
        continue
      }
      const paths = p.path !== undefined ? [p.path] : (p.paths ?? [])
      if (paths.length === 0) unnamed += 1
      for (const path of paths) edited.add(path)
      const counts = toolCounts(item, undefined) ?? toolCounts(item, editDiff(item))
      additions += counts?.additions ?? 0
      deletions += counts?.deletions ?? 0
    } else tools += 1
    if (item.status === "running" || (item.errorCode !== undefined && STOP_CODES.has(item.errorCode))) continue
    if (p.intent !== undefined) outcomes.set(p.intent, item.status !== "failed")
    else if (item.status === "failed") failed += 1
  }
  const clauses = [
    commands > 0 && `ran ${plural(commands, "command")}`,
    reads > 0 && `read ${plural(reads, "file")}`,
    searches > 0 && `searched ${times(searches)}`,
    web > 0 && `made ${plural(web, "web lookup")}`,
    edited.size + unnamed > 0 && `edited ${plural(edited.size + unnamed, "file")}`,
    tools > 0 && `used ${plural(tools, "tool")}`,
  ].filter((clause): clause is string => clause !== false)
  const text = clauses.join(", ")
  return {
    text: text.charAt(0).toUpperCase() + text.slice(1),
    outcomes: [...outcomes].map(([intent, ok]) => ({ label: OUTCOMES[intent][ok ? 0 : 1], ok })),
    failed,
    additions,
    deletions,
    kinds: [...kinds],
  }
}

/** A run of tool calls folded into one line that says what it did and how its checks went; it opens to each call's row. */
export const StepsGroup = memo(function StepsGroup({
  items,
  approved,
  open,
  onToggle,
  workspace,
}: {
  readonly items: readonly ToolItem[]
  readonly approved: ReadonlySet<string>
  readonly open: boolean
  readonly onToggle: () => void
  readonly workspace?: string
}) {
  let running: ToolItem | undefined
  for (const item of items) if (item.status === "running") running = item
  const now = useTicker(running !== undefined)
  const summary = stepsSummary(items)
  return (
    <div className={cx("row-steps", open && "is-open")}>
      <button type="button" className="disclosure steps-head" onClick={onToggle} aria-expanded={open}>
        {running !== undefined ? (
          <Spinner size={12} />
        ) : (
          <span className="steps-icons" aria-hidden="true">
            {summary.kinds.slice(0, 3).map((kind) => (
              <span key={kind} className={cx("tool-icon", `kind-${kind}`)}>
                {KIND_ICON[kind](11)}
              </span>
            ))}
          </span>
        )}
        {running !== undefined ? (
          <>
            <span className="shimmer">{toolTitle(running)}</span>
            <span className="steps-meta">
              {duration(Math.max(0, now - running.at))} · {plural(items.length, "step")}
            </span>
          </>
        ) : (
          <>
            <span>{summary.text}</span>
            {(summary.additions > 0 || summary.deletions > 0) && (
              <span className="tool-counts">
                <span className="add">+{summary.additions}</span> <span className="del">-{summary.deletions}</span>
              </span>
            )}
          </>
        )}
        {summary.outcomes.map((outcome) => (
          <span key={outcome.label} className={cx("steps-outcome", outcome.ok ? "is-ok" : "is-failed")}>
            {outcome.label}
          </span>
        ))}
        {summary.failed > 0 && <span className="steps-outcome is-failed">{String(summary.failed)} failed</span>}
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && (
        <div className="steps-items">
          {items.map((item) => (
            <ToolRow key={item.key} item={item} compact approved={approved.has(item.key)} {...(workspace === undefined ? {} : { workspace })} />
          ))}
        </div>
      )}
    </div>
  )
})


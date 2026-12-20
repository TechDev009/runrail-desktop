import { placeCards } from "../../../app/prStatus"
import type { Lesson } from "../../../app/lessons"
import type { ThreadPullRequest } from "../../../app/persist"
import { API_RETRY, type PlanItem, type TimelineItem, type ToolItem } from "../../../thread/reducer"
import { gateLabel, needsAttention, proposedPlan, type AgentChildItem } from "../rows"

export type Row =
  | { readonly type: "history"; readonly key: string }
  | { readonly type: "item"; readonly key: string; readonly item: Exclude<TimelineItem, ToolItem>; readonly checks?: string; readonly folded?: boolean }
  | { readonly type: "tool"; readonly key: string; readonly item: ToolItem; readonly children?: readonly AgentChildItem[]; readonly approved?: boolean }
  /** Consecutive tool calls, folded into one line; `approved` holds the calls the user approved. */
  | { readonly type: "steps"; readonly key: string; readonly items: readonly ToolItem[]; readonly approved: ReadonlySet<string> }
  /** Learn mode's card for the call `anchor`, right after that call's row. */
  | { readonly type: "lesson"; readonly key: string; readonly anchor: string; readonly lesson: Lesson }
  /** A finished turn's work before its answer, folded into one line that opens. */
  | { readonly type: "work"; readonly key: string; readonly turnId: string; readonly took: number; readonly steps: number; readonly rows: readonly Row[]; readonly answerMissing?: boolean }
  | { readonly type: "footer"; readonly key: string }
  /** A pull request this thread saw appear, after the turn it appeared in. */
  | { readonly type: "pr"; readonly key: string; readonly number: number }
  /** "Remember this?" at the end of a thread at rest. */
  | { readonly type: "memory"; readonly key: string }

/** Browser actions (Runrail's own, or another MCP server's) click and type, so each keeps its own row. */
const BROWSER_TOOL = /(?:^|__)browser_[a-z_]+$/

/** A call joins a run unless it is a subagent, a proposed plan, a browser action, a push or PR (they leave this computer), or a failure to act on. */
function joinsRun(item: ToolItem): boolean {
  const { kind, intent } = item.presentation
  return kind !== "agent" && kind !== "plan" && item.agent === undefined && !BROWSER_TOOL.test(item.name) && intent !== "push" && intent !== "pr" && !needsAttention(item)
}

/**
 * A passed check next to its turn's end reads as part of that line, not as a row of its own. A
 * failed check stays a row: it is something to act on.
 */
function foldChecks(rows: Row[]): Row[] {
  const isEnd = (row: Row | undefined): row is Row & { type: "item" } => row?.type === "item" && row.item.kind === "turn-end" && row.checks === undefined
  const folded: Row[] = []
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index]!
    const passed = row.type === "item" && row.item.kind === "notice" && row.item.code === "verification.passed" ? row.item : undefined
    if (passed !== undefined) {
      const label = `${gateLabel(passed.name)} passed`
      const before = folded[folded.length - 1]
      if (isEnd(before)) {
        folded[folded.length - 1] = { ...before, checks: label }
        continue
      }
      const after = rows[index + 1]
      if (isEnd(after)) {
        rows[index + 1] = { ...after, checks: label }
        continue
      }
    }
    folded.push(row)
  }
  return folded
}

interface RowContext {
  readonly children: ReadonlyMap<string, AgentChildItem[]>
  /** Calls the user approved; the call's row carries a quiet mark instead of an "Approved" line. */
  readonly approved: ReadonlySet<string>
  /** Calls waiting on an approval; the approval card shows them, so their own row waits. */
  readonly waiting: ReadonlySet<string>
  /** The latest plan of each turn, drawn once where the turn first planned. */
  readonly plans: ReadonlyMap<string, PlanItem>
  readonly planned: Set<string>
  readonly showReasoning: boolean
  readonly activeTurnId: string | undefined
  /** Learn mode's cards by the key of the call each explains. */
  readonly lessons: ReadonlyMap<string, Lesson>
  readonly tools: ReadonlyMap<string, ToolItem>
}

export const NO_LESSONS: ReadonlyMap<string, Lesson> = new Map()

function turnKey(turnId: string | undefined): string {
  return turnId ?? ""
}

function rowContext(items: readonly TimelineItem[], showReasoning: boolean, activeTurnId: string | undefined, lessons: ReadonlyMap<string, Lesson>): RowContext {
  const children = new Map<string, AgentChildItem[]>()
  const approved = new Set<string>()
  const waiting = new Set<string>()
  const plans = new Map<string, PlanItem>()
  const tools = new Map<string, ToolItem>()
  for (const item of items) {
    if (item.kind === "tool") tools.set(item.key, item)
    if ((item.kind === "tool" || item.kind === "assistant" || item.kind === "reasoning") && item.parentCallId !== undefined) {
      const list = children.get(item.parentCallId) ?? []
      list.push(item)
      children.set(item.parentCallId, list)
    }
    if (item.kind === "approval" && item.callKey !== undefined) {
      // A question's card stands for the call that asked it, answered or not.
      if (item.questions !== undefined) waiting.add(item.callKey)
      else if (item.status === "approved") approved.add(item.callKey)
      else if (item.status === "pending") waiting.add(item.callKey)
    }
    const key = turnKey("turnId" in item ? item.turnId : undefined)
    if (item.kind === "plan") plans.set(key, { ...item, key: `plan:${key}` })
    if (item.kind === "tool" && item.presentation.kind === "plan" && item.presentation.plan !== undefined && item.presentation.plan.length > 0) {
      const explanation = plans.get(key)?.explanation
      plans.set(key, { kind: "plan", key: `plan:${key}`, ...(item.turnId === undefined ? {} : { turnId: item.turnId }), ...(explanation === undefined ? {} : { explanation }), steps: item.presentation.plan, at: item.at })
    }
  }
  return { children, approved, waiting, plans, planned: new Set(), showReasoning, activeTurnId, lessons, tools }
}

/** Rows for a run of items: subagent calls nest, consecutive calls fold, and each turn's plan shows once. */
function emitRows(list: readonly TimelineItem[], context: RowContext): Row[] {
  const rows: Row[] = []
  let run: ToolItem[] = []
  // A run holds at most one call with a card (see below), so one card follows each row.
  const teach = (calls: readonly ToolItem[]): void => {
    for (const call of calls) {
      const lesson = context.lessons.get(call.key)
      if (lesson === undefined) continue
      rows.push({ type: "lesson", key: `lesson:${call.key}`, anchor: call.key, lesson })
      return
    }
  }
  const flush = (): void => {
    if (run.length === 0) return
    const first = run[0]
    if (run.length === 1 && first !== undefined) rows.push({ type: "tool", key: first.key, item: first, ...(context.approved.has(first.key) ? { approved: true } : {}) })
    else if (first !== undefined) rows.push({ type: "steps", key: `x:${first.key}`, items: run, approved: new Set(run.filter((call) => context.approved.has(call.key)).map((call) => call.key)) })
    teach(run)
    run = []
  }
  // While its turn runs, the plan is pinned above the composer instead.
  const plan = (turnId: string | undefined): void => {
    const key = turnKey(turnId)
    const latest = context.plans.get(key)
    if (latest === undefined || context.planned.has(key) || (turnId !== undefined && turnId === context.activeTurnId)) return
    context.planned.add(key)
    flush()
    rows.push({ type: "item", key: latest.key, item: latest })
  }
  for (const item of list) {
    if ((item.kind === "assistant" || item.kind === "reasoning") && item.parentCallId !== undefined) continue
    if (item.kind === "tool") {
      if (item.parentCallId !== undefined) continue
      if (item.presentation.kind === "plan" && proposedPlan(item) === undefined) {
        plan(item.turnId)
        continue
      }
      if (context.waiting.has(item.key)) continue
      const direct = context.children.get(item.callId)
      const nested = direct === undefined ? undefined : [...direct]
      if (nested !== undefined) {
        const visited = new Set([item.callId])
        for (let at = 0; at < nested.length && at < 4096; at += 1) {
          const child = nested[at]
          if (child?.kind !== "tool" || visited.has(child.callId)) continue
          visited.add(child.callId)
          nested.push(...(context.children.get(child.callId) ?? []))
        }
      }
      if (nested === undefined && joinsRun(item)) {
        // A run carries one Learn card, so a call with a second one starts the next run.
        if (context.lessons.has(item.key) && run.some((call) => context.lessons.has(call.key))) flush()
        run.push(item)
        continue
      }
      flush()
      rows.push({ type: "tool", key: item.key, item, ...(nested === undefined ? {} : { children: nested }), ...(context.approved.has(item.key) ? { approved: true } : {}) })
      teach([item])
      continue
    }
    if (item.kind === "plan") {
      plan(item.turnId)
      continue
    }
    // An answered approval shows on its call's row; one with no call keeps its own line.
    if (item.kind === "approval" && item.status !== "pending" && item.callKey !== undefined && item.questions === undefined) continue
    if (item.kind === "reasoning" && (!context.showReasoning || (!item.streaming && item.text.trim().length === 0))) continue
    flush()
    rows.push({ type: "item", key: item.key, item })
    // A call waiting on approval shows as its approval card, so its lesson follows the card.
    const gate = item.kind === "approval" && item.callKey !== undefined ? context.tools.get(item.callKey) : undefined
    if (gate !== undefined) teach([gate])
  }
  flush()
  return rows
}

function countSteps(list: readonly TimelineItem[]): number {
  return list.filter((item) => item.kind === "tool" && item.parentCallId === undefined && (item.presentation.kind !== "plan" || proposedPlan(item) !== undefined)).length
}

/** Errors, check results, a call a reviewer stopped, and a reviewer that is off stay in view when a turn's work folds. */
function staysOut(item: TimelineItem): boolean {
  if (item.kind === "review") return item.decision === "denied" || item.decision === "timed-out"
  return item.kind === "notice" && (item.level === "error" || item.code.startsWith("agent.") || item.code.startsWith("verification.") || item.code === "reviewer.unavailable" || item.code === "model.changed" || item.code === "session.continued" || item.code === API_RETRY)
}

/**
 * The timeline as rows. A finished turn folds its work (thinking, commentary, tool calls) into one
 * "Worked for" line above its answer; important notices stay visible when work folds.
 */
export function buildRows(items: readonly TimelineItem[], showReasoning: boolean, truncated: boolean, footer: boolean, activeTurnId?: string, lessons: ReadonlyMap<string, Lesson> = NO_LESSONS, readingTurn?: string): Row[] {
  const context = rowContext(items, showReasoning, activeTurnId, lessons)
  const rows: Row[] = []
  if (truncated) rows.push({ type: "history", key: "history" })
  let segment: TimelineItem[] = []
  for (const item of items) {
    if (item.kind === "user") {
      rows.push(...emitRows(segment, context), ...emitRows([item], context))
      segment = []
      continue
    }
    if (item.kind !== "turn-end") {
      segment.push(item)
      continue
    }
    if (readingTurn !== undefined && item.turnId === readingTurn) {
      rows.push(...emitRows(segment, context), { type: "item", key: item.key, item })
      segment = []
      continue
    }
    let answer = -1
    for (let index = segment.length - 1; index >= 0; index -= 1) {
      const candidate = segment[index]
      if (candidate?.kind === "assistant" && candidate.parentCallId === undefined && candidate.text.trim().length > 0) {
        answer = index
        break
      }
    }
    const work = answer < 0 ? segment : segment.slice(0, answer)
    const inner = emitRows(work.filter((entry) => !staysOut(entry)), context)
    if (inner.length > 0) rows.push({ type: "work", key: `w:${item.key}`, turnId: item.turnId, took: Math.max(0, item.endedAt - item.startedAt), steps: countSteps(work), rows: inner, ...(answer < 0 && item.status === "completed" ? { answerMissing: true } : {}) })
    rows.push(...emitRows(work.filter(staysOut), context), ...emitRows(answer < 0 ? [] : segment.slice(answer), context), { type: "item", key: item.key, item, ...(inner.length > 0 ? { folded: true } : {}) })
    segment = []
  }
  rows.push(...emitRows(segment, context))
  if (footer) rows.push({ type: "footer", key: "footer" })
  return foldChecks(rows)
}

export interface RowPlace {
  readonly index: number
  /** The folded turn the item sits in. */
  readonly turnId?: string
  /** The folded run of calls the item sits in. */
  readonly group?: string
}

/** Where each item is drawn: its row, and the folds it sits in, if any. Items not drawn are absent. */
export function rowIndex(rows: readonly Row[]): ReadonlyMap<string, RowPlace> {
  const where = new Map<string, RowPlace>()
  const visit = (row: Row, place: RowPlace): void => {
    switch (row.type) {
      case "item":
        where.set(row.item.key, place)
        return
      case "tool":
        for (const item of [row.item, ...(row.children ?? [])]) where.set(item.key, place)
        return
      case "steps":
        for (const item of row.items) where.set(item.key, { ...place, group: row.key })
        return
      case "work":
        for (const inner of row.rows) visit(inner, { index: place.index, turnId: row.turnId })
        return
      default:
        return
    }
  }
  rows.forEach((row, index) => visit(row, { index }))
  return where
}

/** PR cards are off for now: the thread bar's PR chip already shows the PR and its checks. */
export const SHOW_PR_CARDS = false

/** Puts each PR card after its turn's end, or by time when that turn is not loaded. */
export function withPullRequestCards(rows: Row[], cards: readonly ThreadPullRequest[] | undefined): Row[] {
  if (cards === undefined || !cards.some((card) => card.card)) return rows
  const shape = rows.map((row) => ({
    ...(row.type === "item" && row.item.kind === "turn-end" ? { turnEnd: row.item.turnId } : {}),
    ...((row.type === "item" || row.type === "tool") && "at" in row.item && typeof row.item.at === "number" ? { at: row.item.at } : row.type === "item" && row.item.kind === "turn-end" ? { at: row.item.endedAt } : {}),
    ...(row.type === "footer" ? { footer: true } : {}),
  }))
  const out = [...rows]
  for (const place of [...placeCards(shape, cards)].reverse()) out.splice(place.before, 0, { type: "pr", key: `pr:${String(place.number)}`, number: place.number })
  return out
}

/** Which rhythm a row keeps: tool rows sit close together, a new message has room above it. */
export function rowKind(row: Row): string {
  if (row.type === "item") return row.item.kind
  return row.type === "steps" ? "tool" : row.type
}


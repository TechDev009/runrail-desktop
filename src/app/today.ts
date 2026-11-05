import { pendingApprovals } from "../thread/reducer"
import type { Project, ThreadMeta, ThreadStatus, UsageDay } from "./persist"
import type { ThreadRuntime } from "./store"

/**
 * The Today view, worked out apart from React: which threads a day touched, how they group, and
 * the day's figures. A thread carries only its first and its latest activity, so a past day lists
 * the threads that began or last moved on it; the hour strip is built from those two stamps and,
 * when usage history is on, the hours it recorded.
 */

export type GroupBy = "status" | "project" | "none"
export type Bucket = "needs" | "working" | "failed" | "done" | "idle"

export interface TodayItem {
  readonly thread: ThreadMeta
  readonly project: Project
  readonly status: ThreadStatus
  readonly bucket: Bucket
  /** The newest stamp the thread has on this day. */
  readonly at: number
  /** The thread began on this day. */
  readonly began: boolean
}

export interface TodayGroup {
  readonly key: string
  readonly label: string
  readonly bucket?: Bucket
  readonly items: readonly TodayItem[]
}

export interface TodayStats {
  readonly chats: number
  readonly needs: number
  readonly working: number
  readonly failed: number
  readonly done: number
  readonly began: number
  readonly projects: number
  readonly first?: number
  readonly last?: number
  /** Activity by local hour, 24 entries. */
  readonly hours: readonly number[]
  readonly messages?: number
  readonly turns?: number
}

export interface TodayModel {
  readonly day: string
  readonly isToday: boolean
  readonly items: readonly TodayItem[]
  readonly groups: readonly TodayGroup[]
  readonly stats: TodayStats
}

export interface TodayInput {
  readonly projects: readonly Project[]
  readonly threads: readonly ThreadMeta[]
  readonly runtime: Readonly<Record<string, ThreadRuntime>>
  readonly day: string
  readonly groupBy: GroupBy
  readonly now: number
  /** The day's recorded usage, when the person keeps usage history. */
  readonly usage?: UsageDay
}

export const BUCKET_LABEL: Readonly<Record<Bucket, string>> = { needs: "Needs you", working: "Working", failed: "Failed", done: "Done", idle: "Idle" }
const BUCKET_ORDER: readonly Bucket[] = ["needs", "working", "failed", "done", "idle"]

export function dayKey(at: number): string {
  const date = new Date(at)
  return `${String(date.getFullYear())}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
}

/** `day` moved by `delta` days; a malformed key is returned as it came. */
export function shiftDay(day: string, delta: number): string {
  const start = dayStart(day)
  if (start === undefined) return day
  const date = new Date(start)
  date.setDate(date.getDate() + delta)
  return dayKey(date.getTime())
}

function dayStart(day: string): number | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (match === null) return undefined
  const start = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(start.getTime()) || dayKey(start.getTime()) !== day ? undefined : start.getTime()
}

/** What the thread is doing now: a live turn or a pending approval over what it last ended as. */
export function liveStatus(thread: ThreadMeta, runtime: ThreadRuntime | undefined): ThreadStatus {
  const timeline = runtime?.timeline
  if (timeline !== undefined) {
    if (pendingApprovals(timeline).length > 0) return "waiting"
    if (timeline.activeTurnId !== undefined) return "running"
  }
  return thread.lastStatus ?? "idle"
}

export function bucketOf(status: ThreadStatus, unread: boolean): Bucket {
  if (status === "waiting") return "needs"
  if (status === "running") return "working"
  if (unread && (status === "completed" || status === "failed")) return "needs"
  if (status === "failed") return "failed"
  if (status === "completed") return "done"
  return "idle"
}

export function todayModel(input: TodayInput): TodayModel {
  const start = dayStart(input.day) ?? dayStart(dayKey(input.now)) ?? 0
  const end = dayStart(shiftDay(dayKey(start), 1)) ?? start + 86_400_000
  const within = (at: number): boolean => at >= start && at < end
  const projects = new Map(input.projects.map((project) => [project.id, project]))
  const isToday = within(input.now)

  const items: TodayItem[] = []
  for (const thread of input.threads) {
    const project = projects.get(thread.projectId)
    if (project === undefined || thread.archived === true) continue
    const began = within(thread.createdAt)
    const moved = within(thread.updatedAt)
    if (!began && !moved) continue
    // A past day shows how each thread ended; only today shows what is live.
    const status = isToday ? liveStatus(thread, input.runtime[thread.id]) : (thread.lastStatus ?? "idle")
    items.push({ thread, project, status, bucket: bucketOf(status, isToday && thread.unread === true), at: moved ? thread.updatedAt : thread.createdAt, began })
  }
  items.sort((left, right) => right.at - left.at)

  return { day: dayKey(start), isToday, items, groups: groupItems(items, input.groupBy), stats: statsOf(items, input.usage, start, end) }
}

function groupItems(items: readonly TodayItem[], groupBy: GroupBy): readonly TodayGroup[] {
  if (items.length === 0) return []
  if (groupBy === "none") return [{ key: "all", label: "All chats", items }]
  if (groupBy === "project") {
    const byProject = new Map<string, TodayItem[]>()
    for (const item of items) byProject.set(item.project.id, [...(byProject.get(item.project.id) ?? []), item])
    return [...byProject.values()].map((list) => ({ key: (list[0] as TodayItem).project.id, label: (list[0] as TodayItem).project.name, items: list }))
  }
  return BUCKET_ORDER.flatMap((bucket) => {
    const list = items.filter((item) => item.bucket === bucket)
    return list.length === 0 ? [] : [{ key: bucket, label: BUCKET_LABEL[bucket], bucket, items: list }]
  })
}

function statsOf(items: readonly TodayItem[], usage: UsageDay | undefined, start: number, end: number): TodayStats {
  const hours = Array.from({ length: 24 }, () => 0)
  const stamps: number[] = []
  for (const { thread } of items) {
    const seen = new Set<number>()
    for (const at of [thread.createdAt, thread.updatedAt]) {
      if (at < start || at >= end) continue
      stamps.push(at)
      const hour = new Date(at).getHours()
      if (seen.has(hour)) continue
      seen.add(hour)
      hours[hour] = (hours[hour] ?? 0) + 1
    }
  }
  // Hours history recorded that no thread stamp falls in still count as worked.
  for (const hour of usage?.activeHours ?? []) if (hour >= 0 && hour < 24 && hours[hour] === 0) hours[hour] = 1
  const count = (bucket: Bucket): number => items.filter((item) => item.bucket === bucket).length
  return {
    chats: items.length,
    needs: count("needs"),
    working: count("working"),
    failed: count("failed"),
    done: count("done"),
    began: items.filter((item) => item.began).length,
    projects: new Set(items.map((item) => item.project.id)).size,
    ...(stamps.length === 0 ? {} : { first: Math.min(...stamps), last: Math.max(...stamps) }),
    hours,
    ...(usage === undefined ? {} : { messages: usage.messages, turns: usage.turns }),
  }
}

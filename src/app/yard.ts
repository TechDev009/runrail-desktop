import type { BackgroundEntry, ToolKind } from "../protocol/schemas"
import { isBusy, pendingApprovals, type ApprovalItem, type Timeline, type ToolItem } from "../thread/reducer"
import { agentColorIndex, extractToolTargetPaths } from "./ideSwarm"
import { BACKEND_LABELS, type Project, type ThreadMeta } from "./persist"
import type { ThreadRuntime } from "./store"

/**
 * The rail yard: one track per working agent, its tool calls as stops in order, subagents on
 * branches, and the files they are in. Built only from what each thread's timeline reports.
 */

/** How long a finished thread stays on the board. */
export const YARD_LINGER_MS = 10 * 60_000
export const MAX_YARD_STOPS = 40
const MAX_YARD_THREADS = 24
const SCAN = 600

export type StopKind = "read" | "search" | "edit" | "command" | "web" | "agent" | "tool" | "approval"
export type StopStatus = "running" | "ok" | "failed" | "waiting"
export type TrackState = "running" | "waiting" | "done" | "failed" | "stopped"

export interface Stop {
  /** The timeline item's key, for reading its details back. */
  readonly key: string
  readonly kind: StopKind
  readonly title: string
  readonly status: StopStatus
  readonly path?: string
  readonly at: number
}

export interface Track {
  readonly key: string
  readonly threadId: string
  readonly label: string
  readonly detail: string
  readonly state: TrackState
  /** 0 is the thread's own agent; subagents sit one or two branches down. */
  readonly depth: number
  readonly stops: readonly Stop[]
  /** Earlier stops left off the track. */
  readonly earlier: number
  readonly colorIndex: number
  /** A background agent that reports only that it is running, not what it does. */
  readonly opaque?: true
}

export interface YardThread {
  readonly threadId: string
  readonly projectId: string
  readonly projectName: string
  readonly title: string
  readonly state: TrackState
  readonly updatedAt: number
  readonly tracks: readonly Track[]
}

export interface YardVisitor {
  readonly trackKey: string
  readonly threadId: string
  readonly label: string
  readonly colorIndex: number
  readonly edits: boolean
}

export interface YardFile {
  readonly key: string
  readonly projectName: string
  readonly path: string
  readonly agents: readonly YardVisitor[]
  /** Two or more agents are in it and at least one is changing it. */
  readonly conflict: boolean
  readonly at: number
}

export interface YardInput {
  readonly projects: readonly Project[]
  readonly threads: readonly ThreadMeta[]
  readonly runtime: Readonly<Record<string, ThreadRuntime>>
  readonly background: Readonly<Record<string, { readonly entries: readonly BackgroundEntry[] } | undefined>>
  readonly now: number
  readonly projectId?: string
}

export interface Yard {
  readonly threads: readonly YardThread[]
  readonly files: readonly YardFile[]
}

const STOP_KINDS: Readonly<Record<ToolKind, StopKind>> = {
  read: "read",
  list: "search",
  search: "search",
  write: "edit",
  edit: "edit",
  patch: "edit",
  shell: "command",
  verify: "command",
  web: "web",
  agent: "agent",
  plan: "tool",
  mcp: "tool",
  other: "tool",
}

const UNSAFE = /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
const clean = (text: string): string => text.replace(UNSAFE, " ").slice(0, 160)

function threadState(timeline: Timeline, waiting: boolean): TrackState {
  if (waiting) return "waiting"
  if (isBusy(timeline)) return "running"
  const status = timeline.lastTurnEnd?.status
  return status === "failed" ? "failed" : status === "stopped" ? "stopped" : "done"
}

function toolStop(tool: ToolItem, waitingKey: string | undefined, root: string | undefined, live: boolean): Stop {
  const path = extractToolTargetPaths(tool, root)[0]
  // A call still marked running after its turn ended never reported back.
  const status: StopStatus = tool.key === waitingKey ? "waiting" : tool.status === "running" && !live ? "failed" : tool.status
  return {
    key: tool.key,
    kind: STOP_KINDS[tool.presentation.kind],
    // Some tools start every command by changing into the project, which says nothing here.
    title: clean((tool.presentation.title || tool.name).replace(root === undefined ? "" : `cd ${root} && `, "")),
    status,
    ...(path === undefined ? {} : { path }),
    at: tool.at,
  }
}

function approvalStop(item: ApprovalItem): Stop {
  return { key: item.key, kind: "approval", title: clean(item.reason ?? item.action), status: "waiting", at: item.at }
}

interface Visit {
  readonly path: string
  readonly edits: boolean
  readonly at: number
}

interface Built {
  readonly thread: YardThread
  /** The checkout its paths are relative to; a worktree is its own copy. */
  readonly root: string
  readonly visits: ReadonlyMap<string, readonly Visit[]>
}

function buildThread(thread: ThreadMeta, project: Project, timeline: Timeline, background: readonly BackgroundEntry[]): Built {
  const busy = isBusy(timeline)
  const turnId = timeline.activeTurnId ?? timeline.lastTurnEnd?.turnId
  const root = thread.worktree?.cwd ?? project.path
  const approvals = pendingApprovals(timeline)
  const items = timeline.items.slice(-SCAN)

  const agents = new Map<string, ToolItem>()
  for (const item of items) if (item.kind === "tool" && item.agent !== undefined && item.turnId === turnId) agents.set(item.callId, item)

  const depthOf = (callId: string): number => {
    let depth = 1
    for (let parent = agents.get(callId)?.parentCallId; parent !== undefined && depth < 2; parent = agents.get(parent)?.parentCallId) depth += 1
    return depth
  }

  const stops = new Map<string, Stop[]>([["", []]])
  const visits = new Map<string, Visit[]>()
  for (const item of items) {
    if (item.kind !== "tool" || item.turnId !== turnId) continue
    const lane = item.parentCallId !== undefined && agents.has(item.parentCallId) ? item.parentCallId : ""
    const waitingKey = approvals.some((approval) => approval.callKey === item.key) ? item.key : undefined
    const stop = toolStop(item, waitingKey, root, busy)
    const list = stops.get(lane)
    if (list === undefined) stops.set(lane, [stop])
    else list.push(stop)
    if (stop.path !== undefined && item.status !== "failed" && (stop.kind === "read" || stop.kind === "edit")) {
      const seen = visits.get(lane) ?? []
      for (const path of extractToolTargetPaths(item, root)) seen.push({ path, edits: stop.kind === "edit", at: item.at })
      visits.set(lane, seen)
    }
  }
  // An approval with no call to sit on still has to show where the track is held.
  for (const approval of approvals) {
    if (items.some((item) => item.kind === "tool" && item.key === approval.callKey)) continue
    stops.get("")?.push(approvalStop(approval))
  }

  const state = threadState(timeline, approvals.length > 0)
  const trackOf = (lane: string, label: string, detail: string, laneState: TrackState, depth: number): Track => {
    const all = stops.get(lane) ?? []
    return {
      key: `${thread.id}:${lane}`,
      threadId: thread.id,
      label,
      detail,
      state: laneState,
      depth,
      stops: all.slice(-MAX_YARD_STOPS),
      earlier: Math.max(0, all.length - MAX_YARD_STOPS),
      colorIndex: agentColorIndex(lane === "" ? thread.id : `${thread.id}:${lane}`),
    }
  }

  const model = thread.model === undefined ? "" : ` · ${thread.model}`
  const tracks: Track[] = [trackOf("", BACKEND_LABELS[thread.backend], clean(`Main agent${model}`), state, 0)]
  for (const [callId, agent] of agents) {
    const agentState: TrackState = agent.agentStatus === "failed" ? "failed" : agent.agentStatus === "running" && busy ? "running" : "done"
    tracks.push(trackOf(callId, clean(agent.agent?.title ?? agent.presentation.title), clean(agent.agent?.agentType ?? "Subagent"), agentState, depthOf(callId)))
  }
  for (const entry of background) {
    if (entry.kind !== "agent" || entry.status !== "running") continue
    if (entry.callId !== undefined && agents.has(entry.callId)) continue
    tracks.push({
      key: `${thread.id}:bg:${entry.id}`,
      threadId: thread.id,
      label: clean(entry.label),
      detail: "Background agent",
      state: "running",
      depth: 1,
      stops: [],
      earlier: 0,
      colorIndex: agentColorIndex(`${thread.id}:${entry.id}`),
      opaque: true,
    })
  }

  return {
    thread: {
      threadId: thread.id,
      projectId: project.id,
      projectName: project.name,
      title: thread.titled ? clean(thread.title) : "New thread",
      state: state !== "waiting" && tracks.some((track) => track.opaque === true) ? "running" : state,
      updatedAt: timeline.lastTurnEnd?.at ?? thread.updatedAt,
      tracks,
    },
    root,
    visits,
  }
}

const STATE_ORDER: Readonly<Record<TrackState, number>> = { waiting: 0, running: 1, failed: 2, done: 3, stopped: 4 }

export function yardModel({ projects, threads, runtime, background, now, projectId }: YardInput): Yard {
  const built: Built[] = []
  for (const thread of threads) {
    if (thread.archived === true || (projectId !== undefined && thread.projectId !== projectId)) continue
    const timeline = runtime[thread.id]?.timeline
    const project = projects.find((entry) => entry.id === thread.projectId)
    if (timeline === undefined || project === undefined) continue
    const entries = background[thread.id]?.entries ?? []
    const active = isBusy(timeline) || pendingApprovals(timeline).length > 0 || entries.some((entry) => entry.kind === "agent" && entry.status === "running")
    const ended = timeline.lastTurnEnd?.at
    if (!active && (ended === undefined || now - ended > YARD_LINGER_MS)) continue
    built.push(buildThread(thread, project, timeline, entries))
  }
  built.sort((a, b) => STATE_ORDER[a.thread.state] - STATE_ORDER[b.thread.state] || a.thread.threadId.localeCompare(b.thread.threadId))
  const shown = built.slice(0, MAX_YARD_THREADS)

  const files = new Map<string, { projectName: string; path: string; agents: Map<string, YardVisitor>; at: number }>()
  for (const { thread, root, visits } of shown) {
    for (const track of thread.tracks) {
      const lane = track.key.slice(thread.threadId.length + 1)
      for (const visit of visits.get(lane) ?? []) {
        const key = `${thread.projectId}\n${root}\n${visit.path}`
        const file = files.get(key) ?? { projectName: thread.projectName, path: visit.path, agents: new Map(), at: 0 }
        const before = file.agents.get(track.key)
        const label = track.depth === 0 ? `${track.label}: ${thread.title}` : `${track.label} (${thread.title})`
        file.agents.set(track.key, { trackKey: track.key, threadId: thread.threadId, label, colorIndex: track.colorIndex, edits: visit.edits || before?.edits === true })
        file.at = Math.max(file.at, visit.at)
        files.set(key, file)
      }
    }
  }

  return {
    threads: shown.map((entry) => entry.thread),
    files: [...files]
      .map(([key, file]): YardFile => {
        const agents = [...file.agents.values()]
        return { key, projectName: file.projectName, path: file.path, agents, conflict: agents.length > 1 && agents.some((agent) => agent.edits), at: file.at }
      })
      .sort((a, b) => Number(b.conflict) - Number(a.conflict) || b.at - a.at),
  }
}

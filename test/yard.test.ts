import { describe, expect, test } from "bun:test"
import { buildAgentPresenceMap, PRESENCE_LINGER_MS } from "../src/app/ideSwarm"
import { followTarget } from "../src/app/liveFollow"
import type { Project, ThreadMeta } from "../src/app/persist"
import { treeMayHaveChanged } from "../src/app/treeChanges"
import { emptyRuntime, type ThreadRuntime } from "../src/app/store"
import { yardModel, YARD_LINGER_MS } from "../src/app/yard"
import type { StreamFrame } from "../src/host/types"
import { applyFrames, emptyTimeline, type Timeline } from "../src/thread/reducer"

let seq = -1
let liveSeq = 0
function event(type: string, fields: Record<string, unknown> = {}): StreamFrame {
  seq += 1
  return { kind: "event", data: { version: 1, sessionId: "s", seq, at: 1_000 + seq, type, ...fields } }
}
function live(type: string, fields: Record<string, unknown> = {}): StreamFrame {
  liveSeq += 1
  return { kind: "live", data: { version: 1, sessionId: "s", liveSeq, at: 1_000 + liveSeq, type, ...fields } }
}

const start = (callId: string, kind: string, path?: string) =>
  event("tool.started", { turnId: "t1", callId, name: kind, presentation: { kind, title: `${kind} ${path ?? ""}`, ...(path === undefined ? {} : { path }) } })
const done = (callId: string, ok = true) => event("tool.completed", { turnId: "t1", callId, name: "x", ok })
/** Arguments are built before the turn's own start, so the events are numbered again in order. */
function turn(...frames: StreamFrame[]): Timeline {
  const all = [event("turn.started", { turnId: "t1", prompt: "go" }), ...frames]
  for (const frame of all) if (frame.kind === "event") (frame.data as { seq: number }).seq = ++seq
  return applyFrames(emptyTimeline(), all)
}

const project = { id: "p1", name: "app", path: "/work/app" } as Project
function thread(id: string): ThreadMeta {
  return { id, projectId: "p1", title: `Thread ${id}`, titled: true, createdAt: 0, updatedAt: 0, backend: "native", mode: "agent", permission: "ask" }
}
const runtime = (timeline: Timeline): ThreadRuntime => ({ ...emptyRuntime(), engine: "ready", timeline })

function model(timelines: Record<string, Timeline>, now = 2_000) {
  return yardModel({ projects: [project], threads: Object.keys(timelines).map(thread), runtime: Object.fromEntries(Object.entries(timelines).map(([id, t]) => [id, runtime(t)])), background: {}, now })
}

describe("followTarget", () => {
  test("follows an edit as it starts and marks it landed when it finishes", () => {
    const running = turn(start("c1", "edit", "/work/app/src/a.ts"))
    expect(followTarget(running, "/work/app")).toEqual({ callId: "c1", paths: ["src/a.ts"], landed: false })
    const finished = applyFrames(running, [done("c1")])
    expect(followTarget(finished, "/work/app")?.landed).toBe(true)
  })

  test("waits for a new file to be written before opening it", () => {
    const writing = turn(start("c1", "read", "src/a.ts"), done("c1"), start("c2", "write", "src/new.ts"))
    expect(followTarget(writing)?.paths).toEqual(["src/a.ts"])
    expect(followTarget(applyFrames(writing, [done("c2")]))?.paths).toEqual(["src/new.ts"])
  })

  test("skips a failed call and a call that names no file", () => {
    const timeline = turn(start("c1", "read", "src/a.ts"), done("c1"), start("c2", "edit", "src/b.ts"), done("c2", false), start("c3", "shell"))
    expect(followTarget(timeline)?.paths).toEqual(["src/a.ts"])
  })

  test("names every file a patch changed", () => {
    const patch = turn(
      event("tool.started", { turnId: "t1", callId: "c1", name: "patch", presentation: { kind: "patch", title: "Patch 2 files", paths: ["src/a.ts", "src/b.ts"] } }),
      done("c1"),
    )
    expect(followTarget(patch)?.paths).toEqual(["src/a.ts", "src/b.ts"])
  })
})

describe("presence", () => {
  test("keeps an agent on a file for a moment after its call ends", () => {
    const finished = turn(start("c1", "edit", "src/a.ts"), done("c1"))
    const items = finished.items.map((item) => (item.kind === "tool" ? { ...item, endedAt: Date.now() } : item))
    const map = (endedAgo: number) => buildAgentPresenceMap("p1", undefined, [thread("a")], { a: runtime({ ...finished, items: items.map((item) => (item.kind === "tool" ? { ...item, endedAt: Date.now() - endedAgo } : item)) }) })
    expect(map(0).get("src/a.ts")).toHaveLength(1)
    expect(map(PRESENCE_LINGER_MS + 1_000).size).toBe(0)
  })
})

describe("treeMayHaveChanged", () => {
  test("is true once, when a write or command finishes", () => {
    const running = turn(start("c1", "shell"))
    const finished = applyFrames(running, [done("c1")])
    expect(treeMayHaveChanged(running, finished)).toBe(true)
    expect(treeMayHaveChanged(finished, finished)).toBe(false)
  })

  test("ignores a read", () => {
    const running = turn(start("c1", "read", "src/a.ts"))
    expect(treeMayHaveChanged(running, applyFrames(running, [done("c1")]))).toBe(false)
  })
})

describe("yardModel", () => {
  test("lays a thread's calls out as stops and a subagent's on its own track", () => {
    const timeline = turn(
      start("a1", "agent"),
      live("agent.spawned", { callId: "a1", turnId: "t1", title: "reviewer" }),
      start("c1", "read", "src/a.ts"),
    )
    const [shown] = model({ one: timeline }).threads
    expect(shown?.state).toBe("running")
    expect(shown?.tracks.map((track) => [track.depth, track.label])).toEqual([[0, "Runrail"], [1, "reviewer"]])
    expect(shown?.tracks[0]?.stops.map((stop) => stop.kind)).toEqual(["agent", "read"])
  })

  test("leaves the change into the project out of a command's title", () => {
    const run = turn(event("tool.started", { turnId: "t1", callId: "c1", name: "run_command", presentation: { kind: "shell", title: "Run cd /work/app && bun test" } }))
    expect(model({ a: run }).threads[0]?.tracks[0]?.stops[0]?.title).toBe("Run bun test")
  })

  test("holds a track that waits for approval and puts it first", () => {
    const asking = turn(start("c1", "shell"), event("approval.required", { turnId: "t1", approvalId: "ap", action: "bun test", capability: "shell" }))
    const board = model({ a: turn(start("c1", "read", "src/a.ts")), b: asking })
    expect(board.threads.map((entry) => [entry.threadId, entry.state])).toEqual([["b", "waiting"], ["a", "running"]])
    expect(board.threads[0]?.tracks[0]?.stops.at(-1)?.status).toBe("waiting")
  })

  test("flags a file two agents are in when one is changing it", () => {
    const board = model({ a: turn(start("c1", "read", "src/a.ts")), b: turn(start("c1", "edit", "src/a.ts")) })
    expect(board.files).toHaveLength(1)
    expect(board.files[0]?.conflict).toBe(true)
    expect(model({ a: turn(start("c1", "read", "src/a.ts")), b: turn(start("c1", "read", "src/a.ts")) }).files[0]?.conflict).toBe(false)
  })

  test("does not share a file between a worktree and the project folder", () => {
    const threads = [thread("a"), { ...thread("b"), worktree: { cwd: "/work/wt" } } as ThreadMeta]
    const board = yardModel({ projects: [project], threads, runtime: { a: runtime(turn(start("c1", "edit", "src/a.ts"))), b: runtime(turn(start("c1", "edit", "src/a.ts"))) }, background: {}, now: 2_000 })
    expect(board.files.map((file) => file.conflict)).toEqual([false, false])
  })

  test("drops a finished thread after a while", () => {
    const finished = turn(start("c1", "read", "src/a.ts"), done("c1"), event("session.completed", { snapshot: { id: "s", backend: "native", status: "idle" } }))
    const end = finished.lastTurnEnd?.at
    expect(end).toBeDefined()
    expect(model({ a: finished }, (end ?? 0) + 1_000).threads).toHaveLength(1)
    expect(model({ a: finished }, (end ?? 0) + YARD_LINGER_MS + 1).threads).toHaveLength(0)
  })
})

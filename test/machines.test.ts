import { describe, expect, test } from "bun:test"
import { harnessRows, machineCards, readinessOf } from "../src/app/machines"
import type { Project, ThreadMeta } from "../src/app/persist"
import type { CodingTool } from "../src/app/picker"

/** The Machines view's model: machine cards with their projects, and coding tools by readiness. */

const project = (id: string, name: string, remote?: string): Project => ({ id, path: `/code/${id}`, name, git: true, addedAt: 1, ...(remote === undefined ? {} : { remote: { id: remote, host: "dev-box" } }) })
const thread = (id: string, projectId: string, fields: Partial<ThreadMeta> = {}): ThreadMeta => ({ id, projectId, title: id, titled: true, createdAt: 1, updatedAt: 1, backend: "claude-code", mode: "agent", permission: "ask", ...fields })

describe("machine cards", () => {
  const projects = [project("p1", "web"), project("p2", "api", "rm-1"), project("p3", "infra", "rm-1")]
  const threads = [thread("a", "p1"), thread("b", "p2", { lastStatus: "failed" }), thread("c", "p2", { archived: true }), thread("d", "p3")]
  const cards = machineCards({ machines: [{ id: "rm-1", host: "dev-box", engine: "~/bin/runrail" }, { id: "rm-2", host: "build" }], projects, threads, runtime: {}, reach: { "rm-1": { state: "ok", version: "0.1.0", at: 5 } }, localName: "This Mac" })

  test("this computer first, then each machine, with its own projects and live threads only", () => {
    expect(cards.map((card) => [card.name, card.local, card.projects.map((item) => item.name), card.threads])).toEqual([
      ["This Mac", true, ["web"], 1],
      ["dev-box", false, ["api", "infra"], 2],
      ["build", false, [], 0],
    ])
    expect(cards[1]?.engine).toBe("~/bin/runrail")
  })

  test("a machine not checked yet says so; this computer needs no check", () => {
    expect(cards[0]?.reach.state).toBe("ok")
    expect(cards[1]?.reach).toEqual({ state: "ok", version: "0.1.0", at: 5 })
    expect(cards[2]?.reach).toEqual({ state: "unchecked" })
  })
})

describe("coding tool rows", () => {
  const tool = (id: string, fields: Partial<CodingTool> = {}): CodingTool => ({ id, name: id, ...fields })
  const tools = [
    tool("goose", { available: false }),
    tool("codex", { available: true, signedIn: false, version: "0.1" }),
    tool("pi", { available: true, signedIn: true, version: "0.8", models: [{ id: "m1" }, { id: "m2", catalog: true }] }),
    tool("claude-code", { available: true, version: "2.1" }),
    tool("grok"),
  ]
  const threads = [thread("a", "p", { backend: "claude-code", updatedAt: 50 }), thread("b", "p", { backend: "claude-code", updatedAt: 90 }), thread("c", "p", { backend: "pi", updatedAt: 10 }), thread("d", "p", { backend: "pi", archived: true })]

  test("readiness comes from installed and signed-in", () => {
    expect(readinessOf({ available: false })).toBe("missing")
    expect(readinessOf({ available: true, signedIn: false })).toBe("signed-out")
    expect(readinessOf({ available: true })).toBe("ready")
    expect(readinessOf({})).toBe("unknown")
  })

  test("ready tools first by use, then sign-in needed, unknown, missing; catalog models are not counted", () => {
    const rows = harnessRows(tools, threads)
    expect(rows.map((row) => [row.id, row.readiness, row.threads])).toEqual([
      ["claude-code", "ready", 2],
      ["pi", "ready", 1],
      ["codex", "signed-out", 0],
      ["grok", "unknown", 0],
      ["goose", "missing", 0],
    ])
    expect(rows.find((row) => row.id === "pi")?.models).toBe(1)
    expect(rows[0]?.lastUsed).toBe(90)
    expect(rows[2]?.lastUsed).toBeUndefined()
  })
})

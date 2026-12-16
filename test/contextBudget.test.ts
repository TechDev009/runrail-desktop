import { describe, expect, test } from "bun:test"
import type { TimelineItem } from "../src/thread/reducer"
import { analyzeContextBudget, estimateTokens } from "../src/app/contextBudget"

describe("contextBudget", () => {
  test("returns zeroed segments when nothing is used", () => {
    const budget = analyzeContextBudget([], 0, 200_000)
    expect(budget.used).toBe(0)
    expect(budget.remaining).toBe(200_000)
    expect(budget.segments.every((segment) => segment.tokens === 0)).toBe(true)
    expect(budget.heaviest).toEqual([])
  })

  test("attributes system overhead, prompts, replies, and tool outputs and sums cleanly to used", () => {
    const items: TimelineItem[] = [
      { kind: "user", key: "u1", text: "a".repeat(400), attachments: 0, state: "sent", at: 1 },
      { kind: "assistant", key: "a1", text: "b".repeat(800), streaming: false, at: 2 },
      {
        kind: "tool",
        key: "t1",
        callId: "c1",
        name: "run_command",
        presentation: { kind: "shell", title: "bun test", detail: "bun test" },
        status: "ok",
        output: "x".repeat(40_000),
        at: 3,
      },
    ]
    const budget = analyzeContextBudget(items, 20_000, 200_000, 3)
    const sum = budget.segments.reduce((acc, segment) => acc + segment.tokens, 0)
    expect(sum).toBe(20_000)
    expect(budget.remaining).toBe(180_000)
    const tools = budget.segments.find((segment) => segment.id === "tools")!
    expect(tools.tokens).toBeGreaterThan(9_000)
    expect(budget.heaviest[0]?.label).toBe("bun test")
    expect(budget.heaviest[0]?.category).toBe("tools")
  })

  test("scales proportionally when visible text exceeds reported context (after compaction)", () => {
    const items: TimelineItem[] = [
      { kind: "user", key: "u1", text: "p".repeat(100_000), attachments: 0, state: "sent", at: 1 },
      { kind: "assistant", key: "a1", text: "r".repeat(100_000), streaming: false, at: 2 },
    ]
    const budget = analyzeContextBudget(items, 10_000, 100_000)
    const sum = budget.segments.reduce((acc, segment) => acc + segment.tokens, 0)
    expect(sum).toBe(10_000)
    expect(budget.segments.find((s) => s.id === "system")!.tokens).toBeGreaterThan(0)
  })

  test("estimateTokens handles empty and non-empty strings", () => {
    expect(estimateTokens(undefined)).toBe(0)
    expect(estimateTokens("")).toBe(0)
    expect(estimateTokens("12345678")).toBe(2)
  })
})

test("rounding two equal categories never allocates more than the reported total", () => {
  const budget = analyzeContextBudget([
    { kind: "user", key: "u", text: "a", attachments: 0, state: "sent", at: 1 },
    { kind: "assistant", key: "a", text: "b", streaming: false, at: 2 },
  ], 1, 100)
  expect(budget.segments.reduce((total, segment) => total + segment.tokens, 0)).toBe(1)
})

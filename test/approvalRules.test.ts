import { describe, expect, test } from "bun:test"
import type { ApprovalItem, ToolItem } from "../src/thread/reducer"
import {
  isValidPermissionRule,
  MAX_PERMISSION_RULES,
  mergePermissionRules,
  sanitizePermissionRules,
  suggestSessionRule,
} from "../src/app/approvalRules"

function makeApproval(action: string): ApprovalItem {
  return { kind: "approval", key: "ap-1", approvalId: "ap-1", action, capability: "process.run", status: "pending", at: 1 }
}

function makeShellGate(command: string): ToolItem {
  return {
    kind: "tool",
    key: "t-1",
    callId: "c-1",
    name: "run_command",
    presentation: { kind: "shell", title: command, detail: command },
    status: "running",
    at: 1,
  }
}

describe("approvalRules", () => {
  test("validates rule fields and rejects control characters and invalid tool names", () => {
    expect(isValidPermissionRule({ tool: "run_command", match: "bun test*", policy: "allow" })).toBe(true)
    expect(isValidPermissionRule({ tool: "*", match: "*", policy: "ask" })).toBe(false)
    expect(isValidPermissionRule({ tool: "bad tool", match: "*", policy: "allow" })).toBe(false)
    expect(isValidPermissionRule({ tool: "run_command", match: "bun test\nrm -rf /", policy: "allow" })).toBe(false)
    expect(isValidPermissionRule({ tool: "run_command", match: "", policy: "allow" })).toBe(false)
    expect(isValidPermissionRule({ tool: "run_command", match: "*", policy: "forever" })).toBe(false)
  })

  test("mergePermissionRules places deny/ask guardrails before allow and preset rules and caps at 64", () => {
    const merged = mergePermissionRules(
      [
        { tool: "run_command", match: "git *", policy: "allow" },
        { tool: "run_command", match: "git push*", policy: "deny" },
      ],
      [{ tool: "write_file", match: ".github/workflows/*", policy: "ask" }],
      [{ tool: "write_file", match: "*", policy: "allow" }],
    )
    expect(merged.map((rule) => `${rule.policy}:${rule.tool}:${rule.match}`)).toEqual([
      "deny:run_command:git push*",
      "ask:write_file:.github/workflows/*",
      "allow:run_command:git *",
      "allow:write_file:*",
    ])

    const many = Array.from({ length: 80 }, (_, index) => ({ tool: "run_command", match: `cmd-${String(index)}`, policy: "allow" as const }))
    expect(isValidPermissionRule({ tool: "write_file", match: "界".repeat(90), policy: "allow" })).toBe(false)
    expect(mergePermissionRules([{ tool: "run_command", match: "*", policy: "deny" }], [{ tool: "run_command", match: "*", policy: "ask" }], [])[0]?.policy).toBe("deny")
    expect(() => mergePermissionRules(many.map(rule => ({ ...rule, policy: "deny" })), [{ tool: "write_file", match: "*", policy: "ask" }], [])).toThrow()
    expect(sanitizePermissionRules(many)).toHaveLength(MAX_PERMISSION_RULES)
  })

  test("suggestSessionRule enforces the high-risk floor and blocks shell chaining", () => {
    // High risk NEVER gets a session shortcut.
    expect(suggestSessionRule(makeApproval("git push origin main"), makeShellGate("git push origin main"), "high")).toBeUndefined()

    const gate = makeShellGate("git status")
    expect(suggestSessionRule({ ...makeApproval("command"), callKey: "other" }, gate, "medium")).toBeUndefined()
    expect(suggestSessionRule(makeApproval("command"), { ...gate, presentation: { kind: "shell", title: "Run", command: "git status" } }, "medium")?.rule.match).toBe("git status")

    // A session shortcut must not authorize different arguments.
    const suggested = suggestSessionRule(makeApproval("bun test src/a.test.ts"), makeShellGate("bun test src/a.test.ts"), "medium")
    expect(suggested?.rule).toEqual({ tool: "run_command", match: "bun test src/a.test.ts", policy: "allow" })
    const scriptSuggested = suggestSessionRule(makeApproval("bun run lint"), makeShellGate("bun run lint"), "medium")
    expect(scriptSuggested?.rule).toEqual({ tool: "run_command", match: "bun run lint", policy: "allow" })

    // Chained, backgrounded, newline-separated, piped, or subshell commands NEVER get a session shortcut.
    for (const chained of [
      "bun test && rm -rf /",
      "bun test & rm -rf /",
      "bun test || id",
      "bun test; whoami",
      "bun test\nwhoami",
      "bun test | tee /tmp/x",
      "bun test $(whoami)",
      "bun test > /tmp/x",
    ]) {
      expect(suggestSessionRule(makeApproval(chained), makeShellGate(chained), "medium")).toBeUndefined()
    }
  })

  test("suggestSessionRule scopes file writes to their parent directory", () => {
    const gate: ToolItem = {
      kind: "tool",
      key: "t-2",
      callId: "c-2",
      name: "write_file",
      presentation: { kind: "write", title: "src/app/foo.ts", path: "src/app/foo.ts" },
      status: "running",
      at: 1,
    }
    const suggested = suggestSessionRule(makeApproval("write_file"), gate, "medium")
    expect(suggested?.rule).toEqual({ tool: "write_file", match: "src/app/*", policy: "allow" })
  })
})

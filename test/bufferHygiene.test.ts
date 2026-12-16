import { beforeEach, describe, expect, test } from "bun:test"
import {
  isSensitiveBufferPath,
  MAX_BUFFER_PROMPT_CHARS,
  redactSecrets,
  screenBufferContent,
  stripUnsafeControlAndBidi,
} from "../src/app/bufferHygiene"
import {
  AUTO_BUFFER_MAX_TOKENS,
  clearContextGroup,
  formatContextGroupForPrompt,
  formatFcgOutlineSkeleton,
  getAutoBufferTokens,
  getContextGroupTokens,
  getThreadBuffers,
  markBuffersStaleForPaths,
  markContextGroupSent,
  MAX_BUFFERS_PER_GROUP,
  pinBuffer,
  prepareContextGroup,
  promoteBuffer,
  resetDismissedAutoBuffers,
  unpinBuffer,
  upsertAutoBuffer,
} from "../src/app/contextBuffers"

describe("context buffer hygiene and unified Context Groups (Security Gate S6)", () => {
  beforeEach(() => {
    clearContextGroup("t-1")
    resetDismissedAutoBuffers("t-1")
  })

  test("context buffers block gitignored secret files and strip hidden bidi controls", () => {
    // 1. Sensitive & gitignored secret paths must be refused.
    expect(isSensitiveBufferPath(".env")).toBe(true)
    expect(isSensitiveBufferPath("apps/api/.env.production")).toBe(true)
    expect(isSensitiveBufferPath("certs/server.pem")).toBe(true)
    expect(isSensitiveBufferPath(".ssh/id_ed25519")).toBe(true)
    expect(isSensitiveBufferPath(".env.example")).toBe(false)

    const envRes = pinBuffer("t-1", { kind: "file_slice", label: ".env", sourcePath: ".env", content: "API_KEY=secret" })
    expect(envRes.ok).toBe(false)
    if (!envRes.ok) expect(envRes.reason).toBe("sensitive-path")

    const gitIgnoredRes = pinBuffer("t-1", {
      kind: "file_slice",
      label: "local.json",
      sourcePath: "config/local.json",
      content: "token=abc",
      isGitIgnoredSecret: true,
    })
    expect(gitIgnoredRes.ok).toBe(false)
    if (!gitIgnoredRes.ok) expect(gitIgnoredRes.reason).toBe("gitignored-secret")

    // 2. Hidden bidi overrides & control chars must be stripped.
    const bidi = stripUnsafeControlAndBidi("const ok = \u202Etrue\u2066;\x00")
    expect(bidi.strippedCount).toBe(3)
    expect(bidi.text).toBe("const ok = true;")

    // 3. Inline secrets inside normal source files must be redacted.
    const rawWithSecret = "const k = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz123456';\nconst g = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';"
    const scrubbed = redactSecrets(rawWithSecret)
    expect(scrubbed.redactions).toBe(2)
    expect(scrubbed.text).not.toContain("sk-ant-")
    expect(scrubbed.text).not.toContain("ghp_")
    expect(scrubbed.text).toContain("[REDACTED_SECRET]")
  })

  test("screenBufferContent enforces prompt char ceiling and marks truncation", () => {
    const huge = "x".repeat(MAX_BUFFER_PROMPT_CHARS + 500)
    const res = screenBufferContent({ content: huge, sourcePath: "src/big.ts" })
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.truncated).toBe(true)
      expect(res.content.length).toBe(MAX_BUFFER_PROMPT_CHARS)
    }
  })

  test("pinBuffer deduplicates, tracks tokens, marks stale, and serializes bounded prompt block", () => {
    const first = pinBuffer("t-1", { kind: "file_slice", label: "a.ts", sourcePath: "src/a.ts", lineStart: 1, lineEnd: 10, content: "export const a = 1" })
    expect(first.ok).toBe(true)
    const second = pinBuffer("t-1", { kind: "file_slice", label: "a.ts", sourcePath: "src/a.ts", lineStart: 1, lineEnd: 10, content: "export const a = 2" })
    expect(second.ok).toBe(true)
    if (second.ok) expect(second.updated).toBe(true)
    expect(getThreadBuffers("t-1").length).toBe(1)
    expect(getContextGroupTokens("t-1")).toBeGreaterThan(0)

    markBuffersStaleForPaths("t-1", new Set(["src/a.ts"]))
    expect(getThreadBuffers("t-1")[0]?.stale).toBe(true)

    const block = formatContextGroupForPrompt("t-1")
    expect(block).toContain("<context_buffers")
    expect(block).toContain('kind="file_slice"')
    expect(block).toContain("export const a = 2")

    if (first.ok) unpinBuffer("t-1", first.buffer.id)
    expect(getThreadBuffers("t-1").length).toBe(0)
  })

  test("the serialized token ceiling includes tags and labels", () => {
    pinBuffer("t-1", { kind: "file_slice", label: "file", content: "a" })
    expect(formatContextGroupForPrompt("t-1", 1)).toBe("")
  })

  test("pinBuffer enforces MAX_BUFFERS_PER_GROUP cap", () => {
    for (let i = 0; i < MAX_BUFFERS_PER_GROUP; i++) {
      const res = pinBuffer("t-1", { kind: "terminal_tail", label: `log-${String(i)}`, content: `line ${String(i)}` })
      expect(res.ok).toBe(true)
    }
    const overflow = pinBuffer("t-1", { kind: "terminal_tail", label: "log-overflow", content: "too many" })
    expect(overflow.ok).toBe(false)
    if (!overflow.ok) expect(overflow.reason).toBe("group-full")
  })

  test("upsertAutoBuffer enforces 2500-token LRU cap and never evicts pinned buffers", async () => {
    const pinned = pinBuffer("t-1", {
      kind: "file_slice",
      label: "pinned.ts",
      sourcePath: "src/pinned.ts",
      content: "export const keepMe = true\n".repeat(40),
    })
    expect(pinned.ok).toBe(true)

    const chunk = "export function fn() { return 42 }\n".repeat(120) // ~1,000+ tokens
    const a1 = upsertAutoBuffer("t-1", { kind: "file_slice", label: "a1.ts", sourcePath: "src/a1.ts", content: chunk })
    expect(a1.ok).toBe(true)
    await new Promise((r) => setTimeout(r, 3))

    const a2 = upsertAutoBuffer("t-1", { kind: "file_slice", label: "a2.ts", sourcePath: "src/a2.ts", content: chunk })
    expect(a2.ok).toBe(true)
    await new Promise((r) => setTimeout(r, 3))

    const a3 = upsertAutoBuffer("t-1", { kind: "file_slice", label: "a3.ts", sourcePath: "src/a3.ts", content: chunk })
    expect(a3.ok).toBe(true)

    expect(getAutoBufferTokens("t-1")).toBeLessThanOrEqual(AUTO_BUFFER_MAX_TOKENS)
    const paths = getThreadBuffers("t-1").map((b) => b.sourcePath)
    expect(paths).toContain("src/pinned.ts")
    expect(paths).toContain("src/a3.ts")
    expect(paths).not.toContain("src/a1.ts")
  })

  test("promoteBuffer, unpinBuffer dismissal, and resetDismissedAutoBuffers work as expected", () => {
    const auto = upsertAutoBuffer("t-1", {
      kind: "file_slice",
      label: "util.ts (skeleton)",
      sourcePath: "src/util.ts",
      content: "export function sum(a: number, b: number): number // L1-L3",
    })
    expect(auto.ok).toBe(true)
    expect(getAutoBufferTokens("t-1")).toBeGreaterThan(0)

    if (auto.ok) promoteBuffer("t-1", auto.buffer.id)
    expect(getAutoBufferTokens("t-1")).toBe(0)
    expect(getThreadBuffers("t-1")[0]?.source).toBe("pinned")

    // Dismissing an auto-buffer blocks future auto-reattach until reset.
    const auto2 = upsertAutoBuffer("t-1", {
      kind: "file_slice",
      label: "other.ts (skeleton)",
      sourcePath: "src/other.ts",
      content: "export const x = 1",
    })
    expect(auto2.ok).toBe(true)
    if (auto2.ok) unpinBuffer("t-1", auto2.buffer.id)

    const blocked = upsertAutoBuffer("t-1", {
      kind: "file_slice",
      label: "other.ts (skeleton)",
      sourcePath: "src/other.ts",
      content: "export const x = 1",
    })
    expect(blocked.ok).toBe(false)
    if (!blocked.ok) expect(blocked.reason).toBe("dismissed")

    resetDismissedAutoBuffers("t-1")
    const restored = upsertAutoBuffer("t-1", {
      kind: "file_slice",
      label: "other.ts (skeleton)",
      sourcePath: "src/other.ts",
      content: "export const x = 1",
    })
    expect(restored.ok).toBe(true)
  })

  test("formatFcgOutlineSkeleton formats compact skeletons and delta-dedup elides unchanged bodies", () => {
    const skeleton = formatFcgOutlineSkeleton("src/auth.ts", [
      { path: "src/auth.ts", kind: "function", signature: "export function verifyToken(jwt: string): User", line_start: 12, line_end: 28 },
      { path: "src/auth.ts", kind: "class", signature: "class AuthError", line_start: 30, line_end: 42 },
    ])
    expect(skeleton).toContain("// fcg skeleton: src/auth.ts")
    expect(skeleton).toContain("export function verifyToken(jwt: string): User // L12-L28")
    expect(skeleton).toContain("class AuthError // L30-L42")

    const added = upsertAutoBuffer("t-1", {
      kind: "file_slice",
      label: "auth.ts (skeleton)",
      sourcePath: "src/auth.ts",
      content: skeleton,
    })
    expect(added.ok).toBe(true)

    const turn1 = formatContextGroupForPrompt("t-1", undefined, { dedupUnchanged: true })
    expect(turn1).toContain("export function verifyToken")
    expect(turn1).not.toContain('unchanged="true"')

    markContextGroupSent("t-1", prepareContextGroup("t-1", getThreadBuffers("t-1")).hashes)
    const turn2 = formatContextGroupForPrompt("t-1", undefined, { dedupUnchanged: true })
    expect(turn2).toContain('unchanged="true"')
    expect(turn2).not.toContain("export function verifyToken")

    // Stale buffers re-emit their full content on the next turn.
    markBuffersStaleForPaths("t-1", new Set(["src/auth.ts"]))
    const turn3 = formatContextGroupForPrompt("t-1", undefined, { dedupUnchanged: true })
    expect(turn3).toContain("export function verifyToken")
    expect(turn3).not.toContain('unchanged="true"')
  })
})

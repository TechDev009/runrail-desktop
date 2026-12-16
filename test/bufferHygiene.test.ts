import { beforeEach, describe, expect, test } from "bun:test"
import {
  isSensitiveBufferPath,
  MAX_BUFFER_PROMPT_CHARS,
  redactSecrets,
  screenBufferContent,
  stripUnsafeControlAndBidi,
} from "../src/app/bufferHygiene"
import {
  clearContextGroup,
  formatContextGroupForPrompt,
  getContextGroupTokens,
  getThreadBuffers,
  markBuffersStaleForPaths,
  MAX_BUFFERS_PER_GROUP,
  pinBuffer,
  unpinBuffer,
} from "../src/app/contextBuffers"

describe("context buffer hygiene and unified Context Groups (Security Gate S6)", () => {
  beforeEach(() => {
    clearContextGroup("t-1")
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

  test("pinBuffer enforces MAX_BUFFERS_PER_GROUP cap", () => {
    for (let i = 0; i < MAX_BUFFERS_PER_GROUP; i++) {
      const res = pinBuffer("t-1", { kind: "terminal_tail", label: `log-${String(i)}`, content: `line ${String(i)}` })
      expect(res.ok).toBe(true)
    }
    const overflow = pinBuffer("t-1", { kind: "terminal_tail", label: "log-overflow", content: "too many" })
    expect(overflow.ok).toBe(false)
    if (!overflow.ok) expect(overflow.reason).toBe("group-full")
  })
})

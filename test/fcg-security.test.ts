import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { MAX_FCG_QUERY_CHARS, pickDefinitionHit, sanitizeFcgQuery, summarizeImpact, symbolAtPosition } from "../src/app/fcg"

const REPO_ROOT = join(import.meta.dir, "..")

describe("fcg security and performance gates", () => {
  test("fcg subprocess clears ambient env and rejects oversized JSON-RPC frames", () => {
    const rustSource = readFileSync(join(REPO_ROOT, "src-tauri/src/fcg.rs"), "utf8")
    expect(rustSource).toContain("cmd.env_clear()")
    expect(rustSource).toContain("SAFE_ENV_ALLOWLIST")
    expect(rustSource).toContain("MAX_FRAME_BYTES: usize = 4 * 1024 * 1024")
    expect(rustSource).toContain("FCG_FRAME_TOO_LARGE")

    const lspRustSource = readFileSync(join(REPO_ROOT, "src-tauri/src/fcg_lsp.rs"), "utf8")
    expect(lspRustSource).toContain("cmd.env_clear()")
    expect(lspRustSource).toContain("SAFE_ENV_ALLOWLIST")
    expect(lspRustSource).toContain("MAX_FRAME_BYTES")
    expect(lspRustSource).toContain("FCG_FRAME_TOO_LARGE")

    // Verify fcg and fcg_lsp commands are granted only to the main webview, never custom-screen or quick.
    const mainCap = JSON.parse(readFileSync(join(REPO_ROOT, "src-tauri/capabilities/default.json"), "utf8"))
    const customCap = JSON.parse(readFileSync(join(REPO_ROOT, "src-tauri/capabilities/custom-screen.json"), "utf8"))
    const quickCap = JSON.parse(readFileSync(join(REPO_ROOT, "src-tauri/capabilities/quick.json"), "utf8"))

    for (const perm of [
      "allow-fcg-status",
      "allow-fcg-find",
      "allow-fcg-outline",
      "allow-fcg-impact",
      "allow-fcg-slice",
      "allow-fcg-lsp-status",
      "allow-fcg-lsp-definition",
      "allow-fcg-lsp-references",
      "allow-fcg-lsp-hover",
      "allow-fcg-lsp-diagnostics",
      "allow-fcg-lsp-symbols",
      "allow-fcg-lsp-calls",
      "allow-fcg-lsp-rename-preview",
    ]) {
      expect(mainCap.permissions).toContain(perm)
      expect(customCap.permissions).not.toContain(perm)
      expect(quickCap.permissions).not.toContain(perm)
    }
  })

  test("sanitizeFcgQuery rejects control chars, bidi overrides, and oversized queries", () => {
    expect(sanitizeFcgQuery("")).toBeNull()
    expect(sanitizeFcgQuery("   ")).toBeNull()
    expect(sanitizeFcgQuery("a".repeat(MAX_FCG_QUERY_CHARS + 1))).toBeNull()
    expect(sanitizeFcgQuery("safe\u202Eoverride")).toBeNull()
    expect(sanitizeFcgQuery("bad\x00null")).toBeNull()
    expect(sanitizeFcgQuery("  withToolMeta  ")).toBe("withToolMeta")
  })

  test("symbolAtPosition extracts identifiers cleanly and ignores numbers/punctuation", () => {
    const line = "export function withToolMeta(count = 42) {"
    expect(symbolAtPosition(line, 20)).toBe("withToolMeta")
    expect(symbolAtPosition(line, 38)).toBeNull()
    expect(symbolAtPosition(line, 0)).toBe("export")
  })

  test("pickDefinitionHit prefers symbol definitions over plain text hits", () => {
    const hit = pickDefinitionHit(
      [
        { kind: "text", path: "src/caller.ts", line_start: 10, score: 0.9 },
        { kind: "fn", path: "src/def.ts", line_start: 42, symbol: "myFn", score: 0.8 },
      ],
      "myFn",
      "src/caller.ts",
    )
    expect(hit).toEqual({ path: "src/def.ts", line: 42 })
  })

  test("summarizeImpact excludes test callers and counts cross-boundary bridges", () => {
    const summary = summarizeImpact({
      hidden_tests: 3,
      hits: [
        { edge_kind: "CALLS", file_path: "src/a.ts", hop: 1, is_test: false, line_start: 10, line_end: 20, score: 0.9, symbol: "foo" },
        { edge_kind: "TAURI_BRIDGE", file_path: "src-tauri/src/lib.rs", hop: 1, is_test: false, line_start: 50, line_end: 60, score: 0.85, symbol: "cmd" },
        { edge_kind: "CALLS", file_path: "test/a.test.ts", hop: 1, is_test: true, line_start: 5, line_end: 12, score: 0.7, symbol: "t" },
      ],
    })
    expect(summary.callerCount).toBe(2)
    expect(summary.bridgeCount).toBe(1)
    expect(summary.hiddenTests).toBe(3)
  })
})

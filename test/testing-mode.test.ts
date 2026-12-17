import { beforeEach, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import {
  approveTestingHash,
  evaluateVerificationGate,
  extractAffectedTests,
  getThreadTestingState,
  invalidateTestingApproval,
  isTestingConfigApproved,
  resetVerificationRetries,
  runTestingMode,
  setMaxVerificationRetries,
} from "../src/app/testingMode"

const REPO_ROOT = join(import.meta.dir, "..")

describe("Testing Mode security and bounded retry gates (Phase 3)", () => {
  beforeEach(() => {
    resetVerificationRetries("t-test")
    invalidateTestingApproval("/tmp/repo")
  })

  test("editing .runrail/testing.json invalidates prior approval and scrubs test env", () => {
    // 1. Rust test_runner clears ambient secrets and checks SHA-256 hash on every execution.
    const rustSource = readFileSync(join(REPO_ROOT, "src-tauri/src/test_runner.rs"), "utf8")
    expect(rustSource).toContain("cmd.env_clear()")
    expect(rustSource).toContain("TEST_SAFE_ENV_ALLOWLIST")
    expect(rustSource).toContain("TESTING_APPROVAL_STALE")
    expect(rustSource).toContain("MAX_TEST_OUTPUT_BYTES: usize = 2 * 1024 * 1024")

    // 2. Main webview-only capability grants.
    const mainCap = JSON.parse(readFileSync(join(REPO_ROOT, "src-tauri/capabilities/default.json"), "utf8"))
    const customCap = JSON.parse(readFileSync(join(REPO_ROOT, "src-tauri/capabilities/custom-screen.json"), "utf8"))
    const quickCap = JSON.parse(readFileSync(join(REPO_ROOT, "src-tauri/capabilities/quick.json"), "utf8"))
    for (const perm of ["allow-fcg-affected", "allow-testing-read-config", "allow-testing-run"]) {
      expect(mainCap.permissions).toContain(perm)
      expect(customCap.permissions).not.toContain(perm)
      expect(quickCap.permissions).not.toContain(perm)
    }

    // 3. Changing config hash invalidates prior approval.
    approveTestingHash("/tmp/repo", "hash-v1")
    expect(isTestingConfigApproved("/tmp/repo", "hash-v1")).toBe(true)
    expect(isTestingConfigApproved("/tmp/repo", "hash-v2")).toBe(false)
  })

  test("evaluateVerificationGate enforces bounded retry ceiling and halts cleanly", () => {
    setMaxVerificationRetries("t-test", 2)
    const failRun = { ok: false, exitCode: 1, timedOut: false, truncated: false, durationMs: 400, output: "AssertionError: expected 1 to be 2" }

    const first = evaluateVerificationGate("t-test", failRun)
    expect(first.action).toBe("retry")
    if (first.action === "retry") expect(first.attempt).toBe(1)

    const second = evaluateVerificationGate("t-test", failRun)
    expect(second.action).toBe("retry")
    if (second.action === "retry") expect(second.attempt).toBe(2)

    const third = evaluateVerificationGate("t-test", failRun)
    expect(third.action).toBe("halt")
    expect(getThreadTestingState("t-test").status).toBe("halted")
  })

  test("the approved verification suite stops at the first failure", async () => {
    const { initHost, setHost } = await import("../src/host")
    const host = await initHost()
    const calls: string[] = []
    approveTestingHash("/tmp/repo", "abc")
    setHost({
      ...host,
      fcgAffected: async () => ({ direct: [] }),
      testingReadConfig: async () => ({ exists: true, hash: "abc", config: { unit: "a", typecheck: "b", e2eSmoke: "c" } }),
      testingRun: async ({ profile, approvedHash }) => {
        calls.push(profile + approvedHash)
        return { ok: profile === "unit", exitCode: profile === "unit" ? 0 : 1, timedOut: false, truncated: false, durationMs: 1, output: "" }
      },
    })
    try {
      expect((await runTestingMode("t-test", "/tmp/repo", "suite"))?.ok).toBe(false)
      expect(calls).toEqual(["unitabc", "typecheckabc"])
    } finally {
      setHost(host)
    }
  })

  test("fcg direct and transitive file_path results are merged once", () => {
    const hit = { file_path: "a.test.ts" }
    expect(extractAffectedTests({ direct: [hit], transitive: [hit, { file_path: "b.test.ts" }] })).toEqual(["a.test.ts", "b.test.ts"])
  })

  test("extractAffectedTests normalizes string and object hits without duplicates", () => {
    const tests = extractAffectedTests({
      affected_tests: ["test/a.test.ts", { path: "test/b.test.ts" }, "test/a.test.ts"],
    })
    expect(tests).toEqual(["test/a.test.ts", "test/b.test.ts"])
  })

  test("preview_agent.rs exposes VerifyReport and parseBrowserVerifyReport parses structured reports", async () => {
    const previewAgent = readFileSync(join(REPO_ROOT, "src-tauri/src/preview_agent.rs"), "utf8")
    expect(previewAgent).toContain("VerifyReport")
    expect(previewAgent).toContain("VERIFY_REPORT")

    const { parseBrowserVerifyReport } = await import("../src/app/testingMode")
    const parsed = parseBrowserVerifyReport(
      JSON.stringify({
        ok: false,
        url: "http://localhost:5173/",
        title: "App",
        readyState: "complete",
        hasBodyText: true,
        consoleErrorCount: 1,
        consoleWarnCount: 0,
        consoleErrors: ["[error] Boom"],
        networkTotal: 2,
        networkErrorCount: 1,
        networkErrors: ["POST 500 http://localhost:5173/api/save"],
      }),
    )
    expect(parsed?.ok).toBe(false)
    expect(parsed?.consoleErrorCount).toBe(1)
    expect(parsed?.networkErrorCount).toBe(1)
  })
})

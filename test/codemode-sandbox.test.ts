import { describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { isCodeModeTool, parseCodeModeAudit, visibleText } from "../src/ui/thread/rows"

const ENGINE_RUNNER = resolve(import.meta.dir, "../../runrail/src/codemode/runner.ts")
const ENGINE_POLICY = resolve(import.meta.dir, "../../runrail/src/workspace/policy.ts")
const DESKTOP_SRC = resolve(import.meta.dir, "../src")
const TAURI_SRC = resolve(import.meta.dir, "../src-tauri/src")

async function collectFiles(dir: string, ext: string): Promise<string[]> {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...(await collectFiles(full, ext)))
    else if (entry.name.endsWith(ext)) out.push(full)
  }
  return out
}

describe("Phase 4 Code-Mode sandbox isolation (S1, S3, S4, S7)", () => {
  test("code-mode worker blocks raw fs, net, env access and enforces timeout and approval routing", async () => {
    // S1: Worker must NEVER be spawned by runrail-desktop-web or src-tauri; engine owns execution.
    const desktopTsFiles = [
      ...(await collectFiles(DESKTOP_SRC, ".ts")),
      ...(await collectFiles(DESKTOP_SRC, ".tsx")),
    ]
    for (const file of desktopTsFiles) {
      const src = await readFile(file, "utf8")
      expect(src).not.toMatch(/codemode\/worker/)
      expect(src).not.toMatch(/Bun\.spawn\s*\(/)
    }
    const tauriRsFiles = await collectFiles(TAURI_SRC, ".rs")
    for (const file of tauriRsFiles) {
      const src = await readFile(file, "utf8")
      expect(src).not.toMatch(/codemode\/worker/)
    }

    // S3, S4, S7: Verify live engine Code-Mode worker sandbox when engine repo is present alongside desktop.
    expect(existsSync(ENGINE_RUNNER)).toBe(true)
    const { runCodeMode, validateCodeModeScript, CODE_MODE_LIMITS } = (await import(ENGINE_RUNNER)) as {
      readonly CODE_MODE_LIMITS: {
        readonly TIMEOUT_MS: number
        readonly MAX_MEMORY_MB: number
        readonly MAX_RPC_CALLS: number
        readonly MAX_PAYLOAD_BYTES: number
      }
      readonly validateCodeModeScript: (script: string) => void
      readonly runCodeMode: (opts: {
        readonly policy: unknown
        readonly script: string
        readonly timeoutMs?: number
      }) => Promise<{
        readonly ok: boolean
        readonly result?: unknown
        readonly timedOut: boolean
        readonly errorCode?: string
        readonly proposals: readonly { readonly requiresApproval: boolean }[]
      }>
    }
    const { createWorkspacePolicy } = (await import(ENGINE_POLICY)) as {
      readonly createWorkspacePolicy: (root: string) => Promise<unknown>
    }

    expect(CODE_MODE_LIMITS.TIMEOUT_MS).toBeLessThanOrEqual(5_000)
    expect(CODE_MODE_LIMITS.MAX_MEMORY_MB).toBeLessThanOrEqual(128)
    expect(CODE_MODE_LIMITS.MAX_RPC_CALLS).toBeLessThanOrEqual(64)
    expect(CODE_MODE_LIMITS.MAX_PAYLOAD_BYTES).toBeLessThanOrEqual(256 * 1024)

    // S7: Static pre-flight blocks raw fs, net, env, Bun, and dynamic code-gen.
    for (const forbidden of [
      `import fs from "node:fs"; return fs.readFileSync("/etc/passwd");`,
      `return await fetch("https://example.com");`,
      `return process.env.OPENAI_API_KEY;`,
      `return Bun.spawn(["id"]);`,
      `return eval("1+1");`,
    ]) {
      expect(() => validateCodeModeScript(forbidden)).toThrow(/Sandbox blocked script/)
    }

    const root = await mkdtemp(join(tmpdir(), "runrail-desktop-codemode-"))
    const prevSecret = process.env.OPENAI_API_KEY
    process.env.OPENAI_API_KEY = "sk-test-secret-must-not-leak"
    try {
      await writeFile(join(root, "sample.ts"), "export const v = 1\n", "utf8")
      const policy = await createWorkspacePolicy(root)

      // S4 + S7: Runtime global lockdown + scrubbed env hide ambient secrets.
      const envProbe = await runCodeMode({
        policy,
        script: `
          return {
            fetchType: typeof globalThis["fet" + "ch"],
            processType: typeof globalThis["pro" + "cess"],
            secretType: typeof globalThis["B" + "un"]?.env?.OPENAI_API_KEY,
          };
        `,
      })
      expect(envProbe.ok).toBe(true)
      expect(envProbe.result).toEqual({
        fetchType: "undefined",
        processType: "undefined",
        secretType: "undefined",
      })

      // S7: Hard wall-clock timeout kills runaway scripts.
      const timeoutRes = await runCodeMode({
        policy,
        timeoutMs: 150,
        script: `while (true) {}`,
      })
      expect(timeoutRes.ok).toBe(false)
      expect(timeoutRes.timedOut).toBe(true)
      expect(timeoutRes.errorCode).toBe("CODEMODE_TIMEOUT")

      // S3: Mutating SDK calls queue proposals with requiresApproval=true and NEVER mutate disk.
      const propRes = await runCodeMode({
        policy,
        script: `
          await sdk.buffers.proposePatch("sample.ts", "export const v = 2\\n", "bump version");
          await sdk.worktree.proposeCommand("bun", ["test"], "run tests");
          return "queued";
        `,
      })
      expect(propRes.ok).toBe(true)
      expect(propRes.proposals).toHaveLength(2)
      expect(propRes.proposals.every((p) => p.requiresApproval === true)).toBe(true)
      expect(await readFile(join(root, "sample.ts"), "utf8")).toBe("export const v = 1\n")
    } finally {
      if (prevSecret === undefined) delete process.env.OPENAI_API_KEY
      else process.env.OPENAI_API_KEY = prevSecret
      await rm(root, { recursive: true, force: true })
    }
  })

  test("parses Code-Mode audit payloads for collapsible timeline rows and escapes bidi controls", () => {
    expect(
      isCodeModeTool({
        name: "code_mode",
        presentation: { kind: "other", tool: "code_mode", title: "Run Code-Mode script", content: "return 1;" },
      }),
    ).toBe(true)

    const payload = JSON.stringify({
      ok: true,
      rpcCalls: 4,
      durationMs: 28,
      rssBytes: 24 * 1024 * 1024,
      timedOut: false,
      truncated: false,
      logs: ["[log] checked 2 callers"],
      proposals: [
        {
          kind: "patch",
          path: "src/app\u202Ets",
          rationale: "update caller",
          requiresApproval: true,
        },
        {
          kind: "command",
          program: "bun",
          args: ["test"],
          rationale: "verify fix",
          requiresApproval: true,
        },
      ],
      result: { callers: 2 },
    })

    const audit = parseCodeModeAudit(payload)
    expect(audit).toBeDefined()
    expect(audit?.rpcCalls).toBe(4)
    expect(audit?.durationMs).toBe(28)
    expect(audit?.proposals).toHaveLength(2)
    expect(audit?.proposals[0]?.requiresApproval).toBe(true)
    expect(visibleText(audit?.proposals[0]?.path ?? "")).toContain("\\u{202E}")
  })
})

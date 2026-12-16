import { create } from "zustand"
import { getHost, toHostError } from "../host"
import type { TestingConfigResponse, TestingRunResponse } from "../host/types"
import { confirmAction } from "./actions"
import { pinBuffer } from "./contextBuffers"
import { toast } from "./store"

/**
 * Phase 3: Testing Mode & Verification Gate.
 *
 * - Discovers impacted tests via `fcg affected git:HEAD` (independent `fcg` binary).
 * - Requires content-hash approval for `.runrail/testing.json` (any edit invalidates prior approval).
 * - Runs commands in a scrubbed env (`env_clear()` + safe allowlist) with 2 MiB output cap.
 * - Enforces a bounded retry ceiling (`1..5`, default `3`) on "Verify before done".
 */

export type TestProfileName = "unit" | "typecheck" | "e2eSmoke"

export const DEFAULT_MAX_RETRIES = 3
export const MIN_RETRIES = 1
export const MAX_RETRIES = 5

export interface ThreadTestingState {
  readonly verifyBeforeDone: boolean
  readonly maxRetries: number
  readonly retriesUsed: number
  readonly status: "idle" | "running" | "passed" | "failed" | "halted"
  readonly affectedTests: readonly string[]
  readonly lastRun?: TestingRunResponse
  readonly haltedReason?: string
}

const DEFAULT_THREAD_STATE: ThreadTestingState = {
  verifyBeforeDone: false,
  maxRetries: DEFAULT_MAX_RETRIES,
  retriesUsed: 0,
  status: "idle",
  affectedTests: [],
}

interface TestingStore {
  readonly byThread: Readonly<Record<string, ThreadTestingState>>
  /** Approved SHA-256 hashes of `.runrail/testing.json`, keyed by canonical workspace root. */
  readonly approvedHashes: Readonly<Record<string, string>>
}

export const useTestingMode = create<TestingStore>(() => ({
  byThread: {},
  approvedHashes: {},
}))

export function getThreadTestingState(threadId: string): ThreadTestingState {
  return useTestingMode.getState().byThread[threadId] ?? DEFAULT_THREAD_STATE
}

function patchThreadTesting(threadId: string, patch: Partial<ThreadTestingState>): void {
  useTestingMode.setState((state) => {
    const prev = state.byThread[threadId] ?? DEFAULT_THREAD_STATE
    return { byThread: { ...state.byThread, [threadId]: { ...prev, ...patch } } }
  })
}

export function setVerifyBeforeDone(threadId: string, enabled: boolean): void {
  patchThreadTesting(threadId, { verifyBeforeDone: enabled, retriesUsed: 0, haltedReason: undefined })
}

export function setMaxVerificationRetries(threadId: string, maxRetries: number): void {
  const clamped = Math.max(MIN_RETRIES, Math.min(MAX_RETRIES, Math.trunc(maxRetries)))
  patchThreadTesting(threadId, { maxRetries: clamped })
}

export function resetVerificationRetries(threadId: string): void {
  patchThreadTesting(threadId, { retriesUsed: 0, haltedReason: undefined, status: "idle" })
}

/** Returns true only when `hash` matches the currently approved `.runrail/testing.json` hash for `root`. */
export function isTestingConfigApproved(root: string, hash: string): boolean {
  return useTestingMode.getState().approvedHashes[root] === hash
}

/** Records or invalidates approval when `.runrail/testing.json` changes. */
export function approveTestingHash(root: string, hash: string): void {
  useTestingMode.setState((state) => ({
    approvedHashes: { ...state.approvedHashes, [root]: hash },
  }))
}

export function invalidateTestingApproval(root: string): void {
  useTestingMode.setState((state) => {
    if (state.approvedHashes[root] === undefined) return state
    const { [root]: _, ...rest } = state.approvedHashes
    return { approvedHashes: rest }
  })
}

export async function confirmTestingConfig(root: string, read: TestingConfigResponse): Promise<boolean> {
  if (!read.exists || read.hash === undefined || read.config === undefined) return false
  if (isTestingConfigApproved(root, read.hash)) return true
  const hash = read.hash
  const lines = [
    read.config.unit !== undefined ? `unit: ${read.config.unit}` : undefined,
    read.config.typecheck !== undefined ? `typecheck: ${read.config.typecheck}` : undefined,
    read.config.e2eSmoke !== undefined ? `e2eSmoke: ${read.config.e2eSmoke}` : undefined,
  ].filter((x): x is string => x !== undefined)

  if (lines.length === 0) return false

  return new Promise<boolean>((resolve) => {
    confirmAction({
      title: "Approve project testing commands?",
      body: `This workspace has .runrail/testing.json. Commands run in a scrubbed environment without your API keys or secrets:\n\n${lines.join("\n")}\n\nIf .runrail/testing.json changes, Runrail invalidates approval and asks again.`,
      confirm: "Approve and run",
      onConfirm: () => {
        approveTestingHash(root, hash)
        resolve(true)
      },
      onCancel: () => resolve(false),
    })
  })
}

/** Extracts normalized test file paths from an `fcg affected` JSON response. */
export function extractAffectedTests(raw: {
  readonly affected_tests?: readonly (string | { readonly path: string })[]
  readonly tests?: readonly (string | { readonly path: string })[]
  readonly files?: readonly string[]
}): readonly string[] {
  const list = raw.affected_tests ?? raw.tests ?? raw.files ?? []
  const seen = new Set<string>()
  for (const item of list) {
    const p = typeof item === "string" ? item : item.path
    if (typeof p === "string" && p.trim().length > 0) seen.add(p.trim())
  }
  return Array.from(seen)
}

export type GateDecision =
  | { readonly action: "pass" }
  | { readonly action: "retry"; readonly attempt: number; readonly maxRetries: number; readonly failurePrompt: string }
  | { readonly action: "halt"; readonly reason: string }

/**
 * Evaluates a completed test run against the thread's bounded retry ceiling.
 * Prevents runaway token loops when verification keeps failing.
 */
export function evaluateVerificationGate(threadId: string, run: TestingRunResponse): GateDecision {
  const current = getThreadTestingState(threadId)
  if (run.ok) {
    patchThreadTesting(threadId, { status: "passed", lastRun: run, haltedReason: undefined })
    return { action: "pass" }
  }

  const nextAttempt = current.retriesUsed + 1
  if (nextAttempt > current.maxRetries) {
    const reason = `Verification failed after ${String(current.maxRetries)}/${String(current.maxRetries)} retries — handed off to human review.`
    patchThreadTesting(threadId, { status: "halted", lastRun: run, haltedReason: reason })
    return { action: "halt", reason }
  }

  const tail = run.output.trim().split("\n").slice(-40).join("\n")
  patchThreadTesting(threadId, { status: "failed", lastRun: run, retriesUsed: nextAttempt })
  return {
    action: "retry",
    attempt: nextAttempt,
    maxRetries: current.maxRetries,
    failurePrompt: `Verification failed (exit ${String(run.exitCode)}, attempt ${String(nextAttempt)}/${String(current.maxRetries)}). Fix the failing checks:\n\n${tail}`,
  }
}

/** Runs `fcg affected git:HEAD` and (if configured & approved) the selected `.runrail/testing.json` profile. */
export async function runTestingMode(
  threadId: string,
  root: string,
  profile: TestProfileName = "unit",
): Promise<TestingRunResponse | undefined> {
  const h = getHost()
  patchThreadTesting(threadId, { status: "running", haltedReason: undefined })

  let affected: readonly string[] = []
  if (h.fcgAffected !== undefined) {
    try {
      const res = await h.fcgAffected({ root, targets: ["git:HEAD"], maxHops: 12, maxTokens: 1200 })
      affected = extractAffectedTests(res)
    } catch {
      affected = []
    }
  }
  patchThreadTesting(threadId, { affectedTests: affected })

  if (h.testingReadConfig === undefined || h.testingRun === undefined) {
    patchThreadTesting(threadId, { status: "idle" })
    toast("info", affected.length > 0 ? `fcg found ${String(affected.length)} affected test(s).` : "Testing runner needs the desktop app.")
    return undefined
  }

  try {
    const cfg = await h.testingReadConfig(root)
    if (!cfg.exists || cfg.hash === undefined) {
      patchThreadTesting(threadId, { status: "idle" })
      toast("info", affected.length > 0 ? `fcg found ${String(affected.length)} affected test(s). Add .runrail/testing.json to run them.` : "No .runrail/testing.json in this workspace.")
      return undefined
    }

    const approved = await confirmTestingConfig(root, cfg)
    if (!approved) {
      patchThreadTesting(threadId, { status: "idle" })
      return undefined
    }

    const result = await h.testingRun({ root, profile, approvedHash: cfg.hash })
    if (!result.ok && result.output.trim().length > 0) {
      pinBuffer(threadId, {
        kind: "terminal_tail",
        label: `test:${profile} (exit ${String(result.exitCode)})`,
        content: result.output,
      })
    }
    evaluateVerificationGate(threadId, result)
    return result
  } catch (error) {
    const failure = toHostError(error)
    if (failure.code === "TESTING_APPROVAL_STALE") invalidateTestingApproval(root)
    patchThreadTesting(threadId, { status: "failed", haltedReason: failure.message })
    toast("error", `Testing Mode stopped: ${failure.message}`)
    return undefined
  }
}

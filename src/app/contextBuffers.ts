import { projectById, threadById } from "./store"
import { getHost } from "../host"
import type { FcgOutlineEntry } from "../host/types"
import { estimateTokens } from "./contextBudget"
import { fcgFetchOutline } from "./fcg"
import { create } from "zustand"
import { screenBufferContent, stripUnsafeControlAndBidi } from "./bufferHygiene"

/**
 * Compos-style Unified Context Buffers & Context Groups for Runrail threads.
 *
 * Supports both manual `pinned` buffers and ultra-token-efficient `auto` buffers
 * powered by `fcg` skeletons/slices under a strict 2,500-token auto cap and
 * content-hash delta deduplication across turns.
 */

export type ContextBufferKind =
  | "file_slice"
  | "impact_graph"
  | "git_diff"
  | "terminal_tail"
  | "browser_snapshot"
  | "pr_thread"

export type ContextBufferSource = "auto" | "pinned"

export interface ContextBuffer {
  readonly id: string
  readonly kind: ContextBufferKind
  readonly label: string
  readonly source?: ContextBufferSource
  readonly sourcePath?: string
  readonly lineStart?: number
  readonly lineEnd?: number
  readonly content: string
  readonly contentHash?: string
  readonly bytes: number
  readonly tokens: number
  readonly redactions: number
  readonly strippedBidi: number
  readonly truncated: boolean
  readonly pinnedAt: number
  readonly stale?: boolean
}

export interface PinBufferInput {
  readonly kind: ContextBufferKind
  readonly label: string
  readonly content: string
  readonly source?: ContextBufferSource
  readonly sourcePath?: string
  readonly lineStart?: number
  readonly lineEnd?: number
  readonly isGitIgnoredSecret?: boolean
  readonly maxPromptChars?: number
}

export type PinBufferResult =
  | { readonly ok: true; readonly buffer: ContextBuffer; readonly updated: boolean }
  | { readonly ok: false; readonly reason: "sensitive-path" | "gitignored-secret" | "empty" | "group-full" | "dismissed" | "over-auto-budget"; readonly message: string }

export const MAX_BUFFERS_PER_GROUP = 24
export const MAX_GROUP_PROMPT_TOKENS = 24_000
export const AUTO_BUFFER_MAX_TOKENS = 2_500

const EMPTY_BUFFERS: readonly ContextBuffer[] = []

interface ContextBuffersState {
  readonly byThread: Readonly<Record<string, readonly ContextBuffer[]>>
  readonly dismissedAutoByThread: Readonly<Record<string, readonly string[]>>
  readonly sentHashesByThread: Readonly<Record<string, Readonly<Record<string, string>>>>
}

export const useContextBuffers = create<ContextBuffersState>(() => ({
  byThread: {},
  dismissedAutoByThread: {},
  sentHashesByThread: {},
}))

function bufferKey(kind: ContextBufferKind, label: string, sourcePath?: string, lineStart?: number, lineEnd?: number): string {
  return `${kind}:${sourcePath ?? label}:${String(lineStart ?? "")}:${String(lineEnd ?? "")}`
}

/** Fast deterministic FNV-1a 64-bit hex hash for delta deduplication across turns. */
export function hashBufferContent(text: string): string {
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    h1 ^= code
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= code >>> 8
    h2 = Math.imul(h2, 0x01000193)
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`
}

/** Pins (or refreshes) a sanitized ContextBuffer inside a thread's Context Group. */
function ownsLocalRoot(threadId: string, root: string): boolean {
  const thread = threadById(threadId)
  const project = projectById(thread?.projectId)
  return thread !== undefined && project !== undefined && project.remote === undefined &&
    (root === (thread.worktree?.cwd ?? project.path) || project.folders?.includes(root) === true)
}

export async function pinWorkspaceBuffer(threadId: string, root: string | undefined, input: PinBufferInput & { sourcePath: string }): Promise<PinBufferResult> {
  const check = root && ownsLocalRoot(threadId, root) && getHost().contextPathIgnored
  if (root && check) {
    try {
      const ignored = await check(root, input.sourcePath)
      if (ownsLocalRoot(threadId, root)) return pinBuffer(threadId, { ...input, isGitIgnoredSecret: ignored })
    } catch {
      return { ok: false, reason: "gitignored-secret", message: "Could not check Git ignore rules. File was not pinned." }
    }
  }
  return { ok: false, reason: "gitignored-secret", message: "Pinning files requires a local workspace." }
}

export function pinBuffer(threadId: string, input: PinBufferInput): PinBufferResult {
  const source: ContextBufferSource = input.source ?? "pinned"
  const screened = screenBufferContent({
    content: input.content,
    ...(input.sourcePath === undefined ? {} : { sourcePath: input.sourcePath }),
    ...(input.isGitIgnoredSecret === undefined ? {} : { isGitIgnoredSecret: input.isGitIgnoredSecret }),
    ...(input.maxPromptChars === undefined ? {} : { maxPromptChars: input.maxPromptChars }),
  })
  if (!screened.ok) return screened

  const safeLabel = stripUnsafeControlAndBidi(input.label).text.trim().slice(0, 120) || input.kind
  const id = bufferKey(input.kind, safeLabel, input.sourcePath, input.lineStart, input.lineEnd)
  const state = useContextBuffers.getState()
  const existing = state.byThread[threadId] ?? EMPTY_BUFFERS
  const idx = existing.findIndex((b) => b.id === id)

  if (source === "auto") {
    const dismissed = state.dismissedAutoByThread[threadId]
    if (dismissed?.includes(id)) {
      return { ok: false, reason: "dismissed", message: "Auto-buffer was dismissed for this thread." }
    }
    if (idx >= 0 && (existing[idx]?.source ?? "pinned") === "pinned") {
      return { ok: true, buffer: existing[idx]!, updated: false }
    }
    if (screened.tokens > AUTO_BUFFER_MAX_TOKENS) {
      return {
        ok: false,
        reason: "over-auto-budget",
        message: `Auto-buffer exceeds ${String(AUTO_BUFFER_MAX_TOKENS)} token auto budget.`,
      }
    }
  }

  if (idx < 0 && existing.length >= MAX_BUFFERS_PER_GROUP) {
    return {
      ok: false,
      reason: "group-full",
      message: `Context group is at its limit (${String(MAX_BUFFERS_PER_GROUP)} buffers). Unpin one first.`,
    }
  }

  const buffer: ContextBuffer = {
    id,
    kind: input.kind,
    label: safeLabel,
    source,
    ...(input.sourcePath === undefined ? {} : { sourcePath: input.sourcePath }),
    ...(input.lineStart === undefined ? {} : { lineStart: input.lineStart }),
    ...(input.lineEnd === undefined ? {} : { lineEnd: input.lineEnd }),
    content: screened.content,
    contentHash: hashBufferContent(screened.content),
    bytes: screened.bytes,
    tokens: screened.tokens,
    redactions: screened.redactions,
    strippedBidi: screened.strippedBidi,
    truncated: screened.truncated,
    pinnedAt: Date.now(),
    stale: false,
  }

  let next = idx >= 0 ? existing.map((item, i) => (i === idx ? buffer : item)) : [...existing, buffer]

  // Enforce strict LRU cap on auto buffers without ever touching pinned buffers.
  if (source === "auto") {
    let autoTokens = next.filter((b) => b.source === "auto").reduce((sum, b) => sum + b.tokens, 0)
    while (autoTokens > AUTO_BUFFER_MAX_TOKENS) {
      const oldestAuto = next
        .filter((b) => b.source === "auto" && b.id !== id)
        .sort((a, b) => a.pinnedAt - b.pinnedAt)[0]
      if (oldestAuto === undefined) break
      next = next.filter((b) => b.id !== oldestAuto.id)
      autoTokens -= oldestAuto.tokens
    }
  }

  useContextBuffers.setState((prev) => ({
    byThread: { ...prev.byThread, [threadId]: next },
  }))
  return { ok: true, buffer, updated: idx >= 0 }
}

export function upsertAutoBuffer(threadId: string, input: Omit<PinBufferInput, "source">): PinBufferResult {
  return pinBuffer(threadId, { ...input, source: "auto" })
}

export function promoteBuffer(threadId: string, bufferId: string): void {
  useContextBuffers.setState((state) => {
    const current = state.byThread[threadId]
    if (current === undefined) return state
    let mutated = false
    const next = current.map((b) => {
      if (b.id === bufferId && b.source !== "pinned") {
        mutated = true
        return { ...b, source: "pinned" as const, pinnedAt: Date.now() }
      }
      return b
    })
    return mutated ? { byThread: { ...state.byThread, [threadId]: next } } : state
  })
}

export function unpinBuffer(threadId: string, bufferId: string): void {
  useContextBuffers.setState((state) => {
    const current = state.byThread[threadId]
    if (current === undefined) return state
    const target = current.find((b) => b.id === bufferId)
    if (target === undefined) return state
    const next = current.filter((b) => b.id !== bufferId)
    if (target.source === "auto") {
      const prevDismissed = state.dismissedAutoByThread[threadId] ?? []
      const dismissed = prevDismissed.includes(bufferId) ? prevDismissed : [...prevDismissed, bufferId]
      return {
        byThread: { ...state.byThread, [threadId]: next },
        dismissedAutoByThread: { ...state.dismissedAutoByThread, [threadId]: dismissed },
      }
    }
    return { byThread: { ...state.byThread, [threadId]: next } }
  })
}

export function resetDismissedAutoBuffers(threadId: string): void {
  useContextBuffers.setState((state) => {
    if (state.dismissedAutoByThread[threadId] === undefined) return state
    const { [threadId]: _, ...rest } = state.dismissedAutoByThread
    return { dismissedAutoByThread: rest }
  })
}

export function forgetSentContext(threadId: string): void {
  useContextBuffers.setState((state) => {
    if (!state.sentHashesByThread[threadId]) return state
    const { [threadId]: _, ...rest } = state.sentHashesByThread
    return { sentHashesByThread: rest }
  })
}

export function clearContextGroup(threadId: string): void {
  forgetSentContext(threadId)
  useContextBuffers.setState((state) => {
    if (state.byThread[threadId] === undefined) return state
    const { [threadId]: _, ...rest } = state.byThread
    return { byThread: rest }
  })
}

/** Marks pinned buffers backed by `changedPaths` as stale when worktree files change. */
export function markBuffersStaleForPaths(threadId: string, changedPaths: ReadonlySet<string>): void {
  if (changedPaths.size === 0) return
  useContextBuffers.setState((state) => {
    const current = state.byThread[threadId]
    if (current === undefined || current.length === 0) return state
    let mutated = false
    const next = current.map((buf) => {
      if (buf.sourcePath !== undefined && changedPaths.has(buf.sourcePath) && buf.stale !== true) {
        mutated = true
        return { ...buf, stale: true }
      }
      return buf
    })
    return mutated ? { byThread: { ...state.byThread, [threadId]: next } } : state
  })
}

/** Commit only the snapshot that fit in an accepted message. */
export function markContextGroupSent(threadId: string, hashes: Readonly<Record<string, string>>): void {
  useContextBuffers.setState((state) => ({
    sentHashesByThread: { ...state.sentHashesByThread, [threadId]: hashes },
  }))
}

/** Formats `fcg outline` entries into a compact ~80-150 token file skeleton. */
export function formatFcgOutlineSkeleton(relativePath: string, entries: readonly FcgOutlineEntry[]): string {
  if (entries.length === 0) return ""
  const lines = [`// fcg skeleton: ${relativePath}`]
  for (const entry of entries.slice(0, 48)) {
    const sig = entry.signature?.trim() || entry.kind || "symbol"
    const span = entry.line_start !== undefined
      ? `L${String(entry.line_start)}${entry.line_end !== undefined ? `-L${String(entry.line_end)}` : ""}`
      : ""
    lines.push(span ? `${sig} // ${span}` : sig)
  }
  return lines.join("\n")
}

/**
 * Automatically attaches an ultra-compact `fcg` skeleton for `relativePath` when a user opens
 * a file in a local workspace. Fails closed on `.gitignore` / sensitive paths.
 */
export async function autoAttachFcgOutline(threadId: string, root: string | undefined, relativePath: string): Promise<PinBufferResult | null> {
  if (!root || !relativePath || !ownsLocalRoot(threadId, root)) return null
  const check = getHost().contextPathIgnored
  if (!check) return null
  let ignored = true
  try {
    ignored = await check(root, relativePath)
  } catch {
    return null
  }
  if (ignored || !ownsLocalRoot(threadId, root)) return null

  try {
    const entries = await fcgFetchOutline(root, relativePath)
    const skeleton = formatFcgOutlineSkeleton(relativePath, entries)
    if (skeleton.length === 0 || !ownsLocalRoot(threadId, root)) return null
    const base = relativePath.split(/[\\/]/).pop() ?? relativePath
    return upsertAutoBuffer(threadId, {
      kind: "file_slice",
      label: `${base} (skeleton)`,
      sourcePath: relativePath,
      content: skeleton,
      isGitIgnoredSecret: false,
    })
  } catch {
    return null
  }
}

export function getThreadBuffers(threadId: string): readonly ContextBuffer[] {
  return useContextBuffers.getState().byThread[threadId] ?? EMPTY_BUFFERS
}

export function getContextGroupTokens(threadId: string): number {
  return getThreadBuffers(threadId).reduce((sum, buf) => sum + buf.tokens, 0)
}

export function getAutoBufferTokens(threadId: string): number {
  return getThreadBuffers(threadId)
    .filter((buf) => buf.source === "auto")
    .reduce((sum, buf) => sum + buf.tokens, 0)
}

function sanitizeXmlAttr(value: string): string {
  return stripUnsafeControlAndBidi(value).text.replace(/["<>]/g, "'").replace(/[\r\n]+/g, " ")
}

function escapePromptFence(content: string): string {
  return content.replace(/<\/(buffer|context_buffers)\b/gi, "<\\/$1")
}

/**
 * Serializes a thread's Context Group into a bounded, fenced prompt block.
 * Never exceeds `MAX_GROUP_PROMPT_TOKENS`. When `dedupUnchanged` is enabled,
 * buffers whose contentHash matches the previous turn emit a compact ~14-token pointer.
 */
export function formatContextGroupForPrompt(
  threadId: string,
  maxTokens = MAX_GROUP_PROMPT_TOKENS,
  options?: { readonly dedupUnchanged?: boolean },
): string {
  return prepareContextGroup(threadId, getThreadBuffers(threadId), maxTokens, options?.dedupUnchanged === true).block
}

export function prepareContextGroup(
  threadId: string,
  buffers: readonly ContextBuffer[],
  maxTokens = MAX_GROUP_PROMPT_TOKENS,
  dedupUnchanged = true,
): { block: string; hashes: Readonly<Record<string, string>> } {
  const hashes: Record<string, string> = {}

  const sentHashes = dedupUnchanged ? useContextBuffers.getState().sentHashesByThread[threadId] : undefined
  const cap = Number.isFinite(maxTokens) ? Math.min(maxTokens, MAX_GROUP_PROMPT_TOKENS) : 0
  const parts: string[] = []
  let usedTokens = 0
  let omitted = 0

  for (const buf of buffers) {
    const loc = buf.sourcePath
      ? buf.lineStart !== undefined
        ? `${buf.sourcePath}:${String(buf.lineStart)}${buf.lineEnd !== undefined ? `-${String(buf.lineEnd)}` : ""}`
        : buf.sourcePath
      : buf.label
    const hash = buf.contentHash ?? hashBufferContent(buf.content)
    const unchanged = sentHashes !== undefined && sentHashes[buf.id] === hash && buf.stale !== true

    const meta = [
      `kind="${buf.kind}"`,
      `label="${sanitizeXmlAttr(buf.label)}"`,
      `source="${sanitizeXmlAttr(loc)}"`,
      ...(buf.source === "auto" ? ['mode="auto"'] : []),
      ...(unchanged ? ['unchanged="true"'] : []),
      ...(buf.truncated && !unchanged ? ['truncated="true"'] : []),
      ...(buf.redactions > 0 ? [`redactedSecrets="${String(buf.redactions)}"`] : []),
    ].join(" ")

    const part = unchanged
      ? `<buffer ${meta} />`
      : `<buffer ${meta}>\n${escapePromptFence(buf.content)}\n</buffer>`
    const partTokens = unchanged ? estimateTokens(part) : buf.tokens

    if (usedTokens + partTokens > cap) {
      omitted += 1
      continue
    }
    if (estimateTokens(wrap([...parts, part], usedTokens + partTokens)) > cap) {
      omitted += 1
      continue
    }
    hashes[buf.id] = hash
    parts.push(part)
    usedTokens += partTokens
  }

  if (parts.length === 0) return { block: "", hashes }
  const footer = omitted > 0 ? `\n<!-- ${String(omitted)} pinned buffer(s) omitted to stay within the ${String(cap)} token context group budget -->` : ""
  const complete = wrap(parts, usedTokens, footer)
  return { block: estimateTokens(complete) <= cap ? complete : wrap(parts, usedTokens), hashes }
}

function wrap(parts: readonly string[], usedTokens: number, footer = ""): string {
  return `<context_buffers count="${String(parts.length)}" tokens="${String(usedTokens)}">\n${parts.join("\n")}${footer}\n</context_buffers>`
}

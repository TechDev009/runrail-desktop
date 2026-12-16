import { create } from "zustand"
import { screenBufferContent, stripUnsafeControlAndBidi } from "./bufferHygiene"

/**
 * Compos-style Unified Context Buffers & Context Groups for Runrail threads.
 *
 * Files, fcg slices/impact graphs, git diffs, terminal tails, browser snapshots, and PR threads
 * share one addressable buffer primitive that both the user and the agent see under strict
 * token and security hygiene bounds.
 */

export type ContextBufferKind =
  | "file_slice"
  | "impact_graph"
  | "git_diff"
  | "terminal_tail"
  | "browser_snapshot"
  | "pr_thread"

export interface ContextBuffer {
  readonly id: string
  readonly kind: ContextBufferKind
  readonly label: string
  readonly sourcePath?: string
  readonly lineStart?: number
  readonly lineEnd?: number
  readonly content: string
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
  readonly sourcePath?: string
  readonly lineStart?: number
  readonly lineEnd?: number
  readonly isGitIgnoredSecret?: boolean
  readonly maxPromptChars?: number
}

export type PinBufferResult =
  | { readonly ok: true; readonly buffer: ContextBuffer; readonly updated: boolean }
  | { readonly ok: false; readonly reason: "sensitive-path" | "gitignored-secret" | "empty" | "group-full"; readonly message: string }

export const MAX_BUFFERS_PER_GROUP = 24
export const MAX_GROUP_PROMPT_TOKENS = 24_000

const EMPTY_BUFFERS: readonly ContextBuffer[] = []

interface ContextBuffersState {
  readonly byThread: Readonly<Record<string, readonly ContextBuffer[]>>
}

export const useContextBuffers = create<ContextBuffersState>(() => ({
  byThread: {},
}))

function bufferKey(kind: ContextBufferKind, label: string, sourcePath?: string, lineStart?: number, lineEnd?: number): string {
  return `${kind}:${sourcePath ?? label}:${String(lineStart ?? "")}:${String(lineEnd ?? "")}`
}

/** Pins (or refreshes) a sanitized ContextBuffer inside a thread's Context Group. */
export function pinBuffer(threadId: string, input: PinBufferInput): PinBufferResult {
  const screened = screenBufferContent({
    content: input.content,
    ...(input.sourcePath === undefined ? {} : { sourcePath: input.sourcePath }),
    ...(input.isGitIgnoredSecret === undefined ? {} : { isGitIgnoredSecret: input.isGitIgnoredSecret }),
    ...(input.maxPromptChars === undefined ? {} : { maxPromptChars: input.maxPromptChars }),
  })
  if (!screened.ok) return screened

  const safeLabel = stripUnsafeControlAndBidi(input.label).text.trim().slice(0, 120) || input.kind
  const id = bufferKey(input.kind, safeLabel, input.sourcePath, input.lineStart, input.lineEnd)
  const existing = useContextBuffers.getState().byThread[threadId] ?? EMPTY_BUFFERS
  const idx = existing.findIndex((b) => b.id === id)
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
    ...(input.sourcePath === undefined ? {} : { sourcePath: input.sourcePath }),
    ...(input.lineStart === undefined ? {} : { lineStart: input.lineStart }),
    ...(input.lineEnd === undefined ? {} : { lineEnd: input.lineEnd }),
    content: screened.content,
    bytes: screened.bytes,
    tokens: screened.tokens,
    redactions: screened.redactions,
    strippedBidi: screened.strippedBidi,
    truncated: screened.truncated,
    pinnedAt: Date.now(),
    stale: false,
  }

  const next = idx >= 0 ? existing.map((item, i) => (i === idx ? buffer : item)) : [...existing, buffer]
  useContextBuffers.setState((state) => ({
    byThread: { ...state.byThread, [threadId]: next },
  }))
  return { ok: true, buffer, updated: idx >= 0 }
}

export function unpinBuffer(threadId: string, bufferId: string): void {
  useContextBuffers.setState((state) => {
    const current = state.byThread[threadId]
    if (current === undefined) return state
    const next = current.filter((b) => b.id !== bufferId)
    if (next.length === current.length) return state
    return { byThread: { ...state.byThread, [threadId]: next } }
  })
}

export function clearContextGroup(threadId: string): void {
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

export function getThreadBuffers(threadId: string): readonly ContextBuffer[] {
  return useContextBuffers.getState().byThread[threadId] ?? EMPTY_BUFFERS
}

export function getContextGroupTokens(threadId: string): number {
  return getThreadBuffers(threadId).reduce((sum, buf) => sum + buf.tokens, 0)
}

function sanitizeXmlAttr(value: string): string {
  return value.replace(/["<>]/g, "'").replace(/[\r\n]+/g, " ")
}

function escapePromptFence(content: string): string {
  return content.replace(/<\/(buffer|context_buffers)\b/gi, "<\\/$1")
}

/**
 * Serializes a thread's pinned Context Group into a bounded, fenced prompt block.
 * Never exceeds `MAX_GROUP_PROMPT_TOKENS`.
 */
export function formatContextGroupForPrompt(threadId: string, maxTokens = MAX_GROUP_PROMPT_TOKENS): string {
  const buffers = getThreadBuffers(threadId)
  if (buffers.length === 0) return ""

  const cap = Math.min(maxTokens, MAX_GROUP_PROMPT_TOKENS)
  const parts: string[] = []
  let usedTokens = 0
  let omitted = 0

  for (const buf of buffers) {
    if (usedTokens + buf.tokens > cap) {
      omitted += 1
      continue
    }
    const loc = buf.sourcePath
      ? buf.lineStart !== undefined
        ? `${buf.sourcePath}:${String(buf.lineStart)}${buf.lineEnd !== undefined ? `-${String(buf.lineEnd)}` : ""}`
        : buf.sourcePath
      : buf.label
    const meta = [
      `kind="${buf.kind}"`,
      `label="${sanitizeXmlAttr(buf.label)}"`,
      `source="${sanitizeXmlAttr(loc)}"`,
      ...(buf.truncated ? ['truncated="true"'] : []),
      ...(buf.redactions > 0 ? [`redactedSecrets="${String(buf.redactions)}"`] : []),
    ].join(" ")
    parts.push(`<buffer ${meta}>\n${escapePromptFence(buf.content)}\n</buffer>`)
    usedTokens += buf.tokens
  }

  if (parts.length === 0) return ""
  const footer = omitted > 0 ? `\n<!-- ${String(omitted)} pinned buffer(s) omitted to stay within the ${String(cap)} token context group budget -->` : ""
  return `<context_buffers count="${String(parts.length)}" tokens="${String(usedTokens)}">\n${parts.join("\n")}${footer}\n</context_buffers>`
}

import type { TimelineItem } from "../thread/reducer"

/**
 * Estimates where a thread's context window is going by attributing timeline content into four
 * buckets (System & tools, Prompts, Replies, Tool output) and scaling to the engine's reported
 * `used` token count so the visual breakdown always reconciles with the real context reading.
 */

export type ContextCategory = "system" | "prompts" | "replies" | "tools"

export interface ContextSegment {
  readonly id: ContextCategory
  readonly label: string
  readonly tokens: number
  readonly shareOfUsed: number
  readonly shareOfWindow: number
}

export interface ContextHeavyItem {
  readonly key: string
  readonly category: ContextCategory
  readonly label: string
  readonly tokens: number
  readonly shareOfUsed: number
}

export interface ContextBudget {
  readonly used: number
  readonly window: number
  readonly remaining: number
  readonly segments: readonly ContextSegment[]
  readonly heaviest: readonly ContextHeavyItem[]
}

const CHARS_PER_TOKEN = 4
const IMAGE_ATTACHMENT_TOKENS = 1_200
const MIN_SYSTEM_FLOOR_SHARE = 0.08
const HEAVY_MIN_SHARE = 0.05
const MAX_HEAVY_ITEMS = 3

export function estimateTokens(text: string | undefined): number {
  if (text === undefined || text.length === 0) return 0
  return Math.max(1, Math.ceil(text.length / CHARS_PER_TOKEN))
}

function truncateLabel(text: string, max = 38): string {
  const clean = text.slice(0, max * 4).replace(/\s+/g, " ").trim()
  if (clean.length <= max) return clean
  return `${clean.slice(0, max - 1)}…`
}

interface RawCandidate {
  readonly key: string
  readonly category: ContextCategory
  readonly label: string
  readonly rawTokens: number
}

export function analyzeContextBudget(
  items: readonly TimelineItem[],
  used: number,
  window: number,
  contextResourceCount = 0,
): ContextBudget {
  const safeWindow = Math.max(1, window)
  const safeUsed = Math.max(0, used)
  const remaining = Math.max(0, safeWindow - safeUsed)

  if (safeUsed === 0) {
    return {
      used: 0,
      window: safeWindow,
      remaining,
      segments: [
        { id: "system", label: "System & context", tokens: 0, shareOfUsed: 0, shareOfWindow: 0 },
        { id: "prompts", label: "Prompts", tokens: 0, shareOfUsed: 0, shareOfWindow: 0 },
        { id: "replies", label: "Replies", tokens: 0, shareOfUsed: 0, shareOfWindow: 0 },
        { id: "tools", label: "Tool output", tokens: 0, shareOfUsed: 0, shareOfWindow: 0 },
      ],
      heaviest: [],
    }
  }

  let rawPrompts = 0
  let rawReplies = 0
  let rawTools = 0
  const candidates: RawCandidate[] = []

  for (const item of items) {
    if (item.kind === "user") {
      const tokens = estimateTokens(item.text) + item.attachments * IMAGE_ATTACHMENT_TOKENS
      rawPrompts += tokens
      if (tokens > 0) {
        candidates.push({
          key: item.key,
          category: "prompts",
          label: item.text.trim().length > 0 ? `Prompt: ${truncateLabel(item.text, 30)}` : `Prompt (${String(item.attachments)} attachment${item.attachments === 1 ? "" : "s"})`,
          rawTokens: tokens,
        })
      }
    } else if (item.kind === "assistant") {
      const tokens = estimateTokens(item.text)
      rawReplies += tokens
      if (tokens > 0) {
        candidates.push({
          key: item.key,
          category: "replies",
          label: `Reply: ${truncateLabel(item.text, 30)}`,
          rawTokens: tokens,
        })
      }
    } else if (item.kind === "reasoning") {
      const tokens = estimateTokens(item.text)
      rawReplies += tokens
    } else if (item.kind === "tool") {
      const detail = typeof item.presentation.detail === "string" ? item.presentation.detail : undefined
      const callTokens = estimateTokens(item.name) + estimateTokens(item.presentation.title) + estimateTokens(detail) + 32
      const outputTokens = estimateTokens(item.output) + estimateTokens(item.errorMessage)
      const total = callTokens + outputTokens
      rawTools += total
      if (total > 0) {
        const subject = detail ?? item.presentation.title ?? item.name
        candidates.push({
          key: item.key,
          category: "tools",
          label: truncateLabel(subject, 36),
          rawTokens: total,
        })
      }
    }
  }

  const rawConversation = rawPrompts + rawReplies + rawTools
  // System instructions, tool definitions, and pinned context occupy the remainder when the engine
  // reports more prompt tokens than visible timeline text, or at least a modest floor when context
  // resources are present.
  let systemTokens: number
  let scale: number
  if (rawConversation === 0) {
    systemTokens = safeUsed
    scale = 0
  } else if (rawConversation < safeUsed) {
    systemTokens = safeUsed - rawConversation
    scale = 1
  } else {
    const floorShare = contextResourceCount > 0 ? Math.min(0.2, MIN_SYSTEM_FLOOR_SHARE + contextResourceCount * 0.015) : MIN_SYSTEM_FLOOR_SHARE
    systemTokens = Math.round(safeUsed * floorShare)
    const conversationBudget = Math.max(0, safeUsed - systemTokens)
    scale = conversationBudget / rawConversation
  }

  const promptsTokens = Math.round(rawPrompts * scale)
  const repliesTokens = Math.round((rawPrompts + rawReplies) * scale) - promptsTokens
  const toolsTokens = Math.max(0, safeUsed - systemTokens - promptsTokens - repliesTokens)

  const makeSegment = (id: ContextCategory, label: string, tokens: number): ContextSegment => ({
    id,
    label,
    tokens,
    shareOfUsed: safeUsed > 0 ? tokens / safeUsed : 0,
    shareOfWindow: tokens / safeWindow,
  })

  const segments: readonly ContextSegment[] = [
    makeSegment("system", "System & context", systemTokens),
    makeSegment("prompts", "Prompts", promptsTokens),
    makeSegment("replies", "Replies", repliesTokens),
    makeSegment("tools", "Tool output", toolsTokens),
  ]

  const heaviest: ContextHeavyItem[] = candidates
    .map((candidate) => {
      const tokens = Math.round(candidate.rawTokens * scale)
      return {
        key: candidate.key,
        category: candidate.category,
        label: candidate.label,
        tokens,
        shareOfUsed: safeUsed > 0 ? tokens / safeUsed : 0,
      }
    })
    .filter((entry) => entry.tokens > 0 && entry.shareOfUsed >= HEAVY_MIN_SHARE)
    .sort((left, right) => right.tokens - left.tokens)
    .slice(0, MAX_HEAVY_ITEMS)

  return { used: safeUsed, window: safeWindow, remaining, segments, heaviest }
}

import { getHost } from "../host"
import type { FcgFindHit, FcgImpactHit, FcgImpactResult, FcgOutlineEntry, FcgStatsResult, FcgStatus } from "../host/types"

/**
 * Independent `fcg` (Fast Code Graph) frontend bridge.
 *
 * `fcg` stays 100% decoupled from Runrail: every call goes through the Tauri host's bounded
 * JSON-RPC pool (`src-tauri/src/fcg.rs`) and degrades honestly when `fcg` is not installed.
 */

export const MAX_FCG_QUERY_CHARS = 256
export const FCG_INSTALL_HINT = "brew install TechDev009/tap/fcg"
export const FCG_REPO_URL = "https://github.com/TechDev009/fast-code-graph"

/** Bidi override / isolate and ASCII control characters rejected before IPC (Security Gate S6). */
const UNSAFE_QUERY_CHARS = /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/

const STATUS_UNAVAILABLE_TTL_MS = 30_000

interface CachedStatus {
  readonly status: FcgStatus
  readonly at: number
}

const statusCache = new Map<string, CachedStatus>()

/** Validates and normalizes a symbol/target query before sending it across IPC. */
export function sanitizeFcgQuery(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_FCG_QUERY_CHARS) return null
  if (UNSAFE_QUERY_CHARS.test(trimmed)) return null
  return trimmed
}

/** Extracts the identifier under a 0-based column offset in a single source line. */
export function symbolAtPosition(lineText: string, col: number): string | null {
  if (lineText.length === 0 || col < 0 || col > lineText.length) return null
  const isIdent = (ch: string | undefined): boolean => ch !== undefined && /[A-Za-z0-9_$]/.test(ch)
  let start = col
  if (!isIdent(lineText[start]) && start > 0 && isIdent(lineText[start - 1])) start -= 1
  if (!isIdent(lineText[start])) return null
  let end = start + 1
  while (start > 0 && isIdent(lineText[start - 1])) start -= 1
  while (end < lineText.length && isIdent(lineText[end])) end += 1
  const word = lineText.slice(start, end)
  if (word.length < 2 || /^\d+$/.test(word)) return null
  return sanitizeFcgQuery(word)
}

export interface ImpactSummary {
  readonly callerCount: number
  readonly hiddenTests: number
  readonly bridgeCount: number
  readonly topCallers: readonly FcgImpactHit[]
}

const BRIDGE_EDGE_RE = /(BRIDGE|TAURI|HTTP|ROUTE|RPC|GRPC|GRAPHQL|NAV|EVENT|API)/i

/** Summarizes an `fcg_impact` response for compact Review diff badges and popovers. */
export function summarizeImpact(result: FcgImpactResult): ImpactSummary {
  const hits = Array.isArray(result.hits) ? result.hits : []
  const callers = hits.filter((hit) => !hit.is_test)
  const bridgeCount = callers.filter((hit) => BRIDGE_EDGE_RE.test(hit.edge_kind)).length
  return {
    callerCount: callers.length,
    hiddenTests: result.hidden_tests ?? 0,
    bridgeCount,
    topCallers: callers.slice(0, 8),
  }
}

/** Picks the best definition hit for Cmd-click Go-to-Definition. */
export function pickDefinitionHit(
  hits: readonly FcgFindHit[],
  symbol: string,
  currentPath?: string,
): { readonly path: string; readonly line: number } | null {
  const candidates = hits
    .map((hit) => {
      const path = hit.path ?? hit.file_path
      const line = hit.line_start ?? hit.line
      if (path === undefined || line === undefined || line < 1) return null
      const isSymbolKind = hit.kind !== undefined && hit.kind !== "text" && hit.kind !== "file"
      const exactName = hit.symbol === symbol || (hit.signature?.includes(symbol) ?? false)
      const otherFile = currentPath !== undefined && path !== currentPath
      const rank = (isSymbolKind ? 10 : 0) + (exactName ? 5 : 0) + (otherFile ? 2 : 0) + (hit.score ?? 0)
      return { path, line, rank }
    })
    .filter((item): item is { path: string; line: number; rank: number } => item !== null)
    .sort((a, b) => b.rank - a.rank)

  const best = candidates[0]
  return best === undefined ? null : { path: best.path, line: best.line }
}

/** Checks whether `fcg` is available for `root`, caching negative results briefly to avoid IPC churn. */
export async function getFcgStatus(root: string): Promise<FcgStatus> {
  const cached = statusCache.get(root)
  if (cached !== undefined) {
    if (cached.status.available || Date.now() - cached.at < STATUS_UNAVAILABLE_TTL_MS) {
      return cached.status
    }
  }
  const h = getHost()
  if (h.fcgStatus === undefined) {
    const unavailable: FcgStatus = { available: false, installHint: FCG_INSTALL_HINT }
    statusCache.set(root, { status: unavailable, at: Date.now() })
    return unavailable
  }
  try {
    const status = await h.fcgStatus(root)
    statusCache.set(root, { status, at: Date.now() })
    return status
  } catch {
    const unavailable: FcgStatus = { available: false, installHint: FCG_INSTALL_HINT }
    statusCache.set(root, { status: unavailable, at: Date.now() })
    return unavailable
  }
}

export function clearFcgStatusCache(): void {
  statusCache.clear()
}

export async function fcgGoToDefinition(
  root: string,
  rawSymbol: string,
  currentPath?: string,
): Promise<{ readonly path: string; readonly line: number } | null> {
  const symbol = sanitizeFcgQuery(rawSymbol)
  if (symbol === null) return null
  const h = getHost()
  if (h.fcgFind === undefined) return null
  const result = await h.fcgFind({ root, query: symbol, kind: "symbol", maxTokens: 600 })
  return pickDefinitionHit(result.hits ?? [], symbol, currentPath)
}

export async function fcgFetchOutline(root: string, relativePath: string): Promise<readonly FcgOutlineEntry[]> {
  const clean = sanitizeFcgQuery(relativePath)
  if (clean === null) return []
  const h = getHost()
  if (h.fcgOutline === undefined) return []
  const result = await h.fcgOutline({ root, paths: [clean], depth: 2, maxTokens: 1200 })
  return Array.isArray(result.entries) ? result.entries : []
}

export async function fcgFetchImpact(
  root: string,
  target: string,
  includeTests = false,
  bundle?: boolean,
): Promise<FcgImpactResult | null> {
  const clean = sanitizeFcgQuery(target)
  if (clean === null) return null
  const h = getHost()
  if (h.fcgImpact === undefined) return null
  return h.fcgImpact({ root, target: clean, hops: 2, includeTests, ...(bundle === undefined ? {} : { bundle }), maxTokens: 1200 })
}

export async function fcgFetchStats(root: string): Promise<FcgStatsResult | null> {
  const h = getHost()
  if (h.fcgStats === undefined) return null
  try {
    return await h.fcgStats(root)
  } catch {
    return null
  }
}

export async function fcgFetchReview(
  root: string,
  options: { readonly gitRef?: string; readonly hops?: number; readonly markdown?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const gitRef = options.gitRef === undefined ? undefined : sanitizeFcgQuery(options.gitRef)
  if (options.gitRef !== undefined && gitRef === null) return null
  const h = getHost()
  if (h.fcgReview === undefined) return null
  try {
    return await h.fcgReview({
      root,
      ...(gitRef === null || gitRef === undefined ? {} : { gitRef }),
      ...(options.hops === undefined ? {} : { hops: options.hops }),
      ...(options.markdown === undefined ? {} : { markdown: options.markdown }),
    })
  } catch {
    return null
  }
}

export async function fcgFetchDiff(
  root: string,
  options: { readonly paths?: readonly string[]; readonly gitRef?: string; readonly context?: number; readonly summary?: boolean; readonly maxTokens?: number } = {},
): Promise<Record<string, unknown> | null> {
  const gitRef = options.gitRef === undefined ? undefined : sanitizeFcgQuery(options.gitRef)
  if (options.gitRef !== undefined && gitRef === null) return null
  const h = getHost()
  if (h.fcgDiff === undefined) return null
  try {
    return await h.fcgDiff({
      root,
      ...(options.paths === undefined ? {} : { paths: options.paths }),
      ...(gitRef === null || gitRef === undefined ? {} : { gitRef }),
      ...(options.context === undefined ? {} : { context: options.context }),
      ...(options.summary === undefined ? {} : { summary: options.summary }),
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    })
  } catch {
    return null
  }
}

export async function fcgFetchConflicts(
  root: string,
  options: { readonly paths?: readonly string[]; readonly context?: number; readonly maxTokens?: number } = {},
): Promise<Record<string, unknown> | null> {
  const h = getHost()
  if (h.fcgConflicts === undefined) return null
  try {
    return await h.fcgConflicts({
      root,
      ...(options.paths === undefined ? {} : { paths: options.paths }),
      ...(options.context === undefined ? {} : { context: options.context }),
      ...(options.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
    })
  } catch {
    return null
  }
}

import { z } from "zod"
import type { Prefs } from "./persist"

/** Fast Code Graph (`fcg`) first-party MCP toggle helpers (mirrors `src/app/nifra.ts`). */
export const FcgUseSchema = z.object({ mcp: z.boolean(), codeMode: z.boolean() })
export type FcgUse = z.infer<typeof FcgUseSchema>

export const FCG_SETTING_HINT =
  "Fast Code Graph (fcg) indexes codebases locally with a memory-mapped call graph, trigrams, BM25, AST, LSP bridge, and static analysis. On by default when fcg is installed; threads on Runrail's own agent get read-only fcg MCP tools (explore, find, impact, slice, audit, clones, query). Neural/vector memory embeddings stay separate."

export function fcgOn(prefs: Pick<Prefs, "fcg">): boolean {
  return prefs.fcg !== false
}

export function fcgInUse(use: FcgUse | undefined): use is FcgUse {
  return use !== undefined && (use.mcp || use.codeMode)
}

export function fcgSummary(use: FcgUse): string {
  const parts = [
    ...(use.mcp ? ["fcg MCP tools for the agent"] : []),
    ...(use.codeMode ? ["Code-Mode FCG/LSP handlers"] : []),
  ]
  const added = parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1] ?? ""}`
  return `Fast Code Graph: Runrail adds ${added}. Turn this off in Settings, MCP.`
}

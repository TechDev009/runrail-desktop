import type { PermissionPolicy, PermissionRule } from "../host/types"
import type { ApprovalItem, ToolItem } from "../thread/reducer"

/**
 * Client-side validation, guardrail merging, and safe session-rule suggestions for scoped approval
 * rules. Validation bounds mirror `src-tauri/src/engine.rs` and `runrail/src/behavior/config.ts`.
 */

export const MAX_PERMISSION_RULES = 64
export const RULE_TOOL_RE = /^[A-Za-z0-9_.:-]{1,64}$/
// eslint-disable-next-line no-control-regex
export const RULE_CONTROL_RE = /[\x00-\x1f\x7f-\x9f]/
export const SHELL_CHAIN_META_RE = /[&;|`<>]|\$\(|\$\{|[\r\n]/

export interface SuggestedSessionRule {
  readonly rule: PermissionRule
  readonly label: string
}

export interface PresetGuardrail {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly rule: PermissionRule
}

export const PRESET_GUARDRAILS: readonly PresetGuardrail[] = [
  {
    id: "ask-git-push",
    label: "Ask before git push",
    description: "Always confirm before pushing commits, even in Auto-edit or Auto.",
    rule: { tool: "run_command", match: "git push*", policy: "ask" },
  },
  {
    id: "deny-rm-rf",
    label: "Block rm -rf",
    description: "Deny recursive force deletes automatically.",
    rule: { tool: "run_command", match: "rm -rf*", policy: "deny" },
  },
  {
    id: "ask-workflows",
    label: "Ask before editing CI workflows",
    description: "Require approval before writing files under .github/workflows/.",
    rule: { tool: "write_file", match: ".github/workflows/*", policy: "ask" },
  },
  {
    id: "allow-bun-test",
    label: "Allow bun test",
    description: "Run test suites without interrupting you in Ask mode.",
    rule: { tool: "run_command", match: "bun test", policy: "allow" },
  },
]

export const COMMON_RULE_TOOLS: readonly string[] = [
  "run_command",
  "write_file",
  "edit_file",
  "apply_patch",
  "delete_file",
]

export function isValidPermissionPolicy(value: unknown): value is PermissionPolicy {
  return value === "allow" || value === "ask" || value === "deny"
}

export function isValidPermissionRule(value: unknown): value is PermissionRule {
  if (typeof value !== "object" || value === null) return false
  const record = value as Record<string, unknown>
  if (typeof record.tool !== "string" || !RULE_TOOL_RE.test(record.tool)) return false
  if (typeof record.match !== "string" || record.match.length === 0 || record.match.length > 256 || new TextEncoder().encode(record.match).length > 256 || RULE_CONTROL_RE.test(record.match)) return false
  if (!isValidPermissionPolicy(record.policy)) return false
  return true
}

export function ruleKey(rule: Pick<PermissionRule, "tool" | "match">): string {
  return `${rule.tool}\0${rule.match}`
}

/** Drops invalid entries individually, deduplicates by `(tool, match)`, and enforces the 64-rule cap. */
export function sanitizePermissionRules(raw: readonly unknown[] | undefined): readonly PermissionRule[] {
  if (!Array.isArray(raw) || raw.length === 0) return []
  const seen = new Set<string>()
  const out: PermissionRule[] = []
  for (const item of raw) {
    if (!isValidPermissionRule(item)) continue
    const key = ruleKey(item)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ tool: item.tool, match: item.match, policy: item.policy })
    if (out.length >= MAX_PERMISSION_RULES) break
  }
  return out
}

/**
 * Merges global, project, and mode-preset rules in strict safety order:
 * 1. Guardrails (`deny` and `ask`) first — project before global — so they always win in first-match-wins.
 * 2. Explicit `allow` rules — project before global.
 * 3. Preset rules (such as Auto-edit's file-write allows) last.
 */
export function mergePermissionRules(
  globalRules: readonly PermissionRule[] | undefined,
  projectRules: readonly PermissionRule[] | undefined,
  presetRules: readonly PermissionRule[] | undefined,
): readonly PermissionRule[] {
  const project = sanitizePermissionRules(projectRules)
  const global = sanitizePermissionRules(globalRules)
  const preset = sanitizePermissionRules(presetRules)

  const saved = [...project, ...global]
  const ordered = [
    ...saved.filter((rule) => rule.policy === "deny"),
    ...saved.filter((rule) => rule.policy === "ask"),
    ...saved.filter((rule) => rule.policy === "allow"),
    ...preset,
  ]
  const unique = new Map<string, PermissionRule>()
  for (const rule of ordered) {
    const key = ruleKey(rule)
    if (!unique.has(key)) unique.set(key, rule)
  }
  const merged = [...unique.values()]
  if (merged.slice(MAX_PERMISSION_RULES).some((rule) => rule.policy !== "allow")) {
    throw new Error("More than 64 approval guardrails apply. Remove some in Settings before starting the engine.")
  }
  return merged.slice(0, MAX_PERMISSION_RULES)
}

function shortMatch(match: string, max = 28): string {
  return match.length <= max ? match : `${match.slice(0, max - 1)}…`
}

function commandPatternFor(command: string): string | undefined {
  const trimmed = command.trim()
  if (trimmed.length === 0 || trimmed.length > 200 || RULE_CONTROL_RE.test(command)) return undefined
  if (SHELL_CHAIN_META_RE.test(trimmed)) return undefined
  if (/[*?]/.test(trimmed)) return undefined
  return trimmed
}

function filePatternFor(path: string): string | undefined {
  const clean = path.trim().replace(/^\.\//, "")
  if (clean.length === 0 || clean.length > 240 || RULE_CONTROL_RE.test(path) || clean.includes("..") || /[*?]/.test(clean) || clean.startsWith("/")) return undefined
  const slash = clean.lastIndexOf("/")
  if (slash > 0) return `${clean.slice(0, slash)}/*`
  return clean
}

/**
 * Derives a narrow, safe session-allow rule for an approval card on Runrail's native loop.
 * Enforces the hard safety floor: high-risk calls and chained shell commands NEVER get a
 * one-click "Allow for session" shortcut.
 */
export function suggestSessionRule(
  item: ApprovalItem,
  gate: ToolItem | undefined,
  risk: "low" | "medium" | "high" | undefined,
): SuggestedSessionRule | undefined {
  if (risk === undefined || risk === "high" || gate === undefined) return undefined
  if (item.status !== "pending" || (item.callKey !== undefined && gate.key !== item.callKey)) return undefined
  const tool = gate.name
  if (!RULE_TOOL_RE.test(tool)) return undefined

  if (tool === "run_command") {
    const rawCommand = gate.presentation.command ?? gate.presentation.detail
    if (typeof rawCommand !== "string" || rawCommand === tool) return undefined
    const match = commandPatternFor(rawCommand)
    if (match === undefined || !isValidPermissionRule({ tool, match, policy: "allow" })) return undefined
    return {
      rule: { tool: "run_command", match, policy: "allow" },
      label: `Allow “${shortMatch(match)}” for session`,
    }
  }

  if (tool === "write_file" || tool === "edit_file" || tool === "apply_patch") {
    const rawPath = gate.presentation.path
    if (rawPath === undefined) return undefined
    const match = filePatternFor(rawPath)
    if (match === undefined || !isValidPermissionRule({ tool, match, policy: "allow" })) return undefined
    return {
      rule: { tool, match, policy: "allow" },
      label: `Allow ${tool.replace("_", " ")} in “${shortMatch(match)}” for session`,
    }
  }

  return undefined
}

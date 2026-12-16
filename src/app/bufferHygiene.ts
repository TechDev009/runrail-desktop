import { estimateTokens } from "./contextBudget"

/**
 * Security Gate S6 & Performance Gate P4/P6 for Unified Context Buffers.
 *
 * Every buffer pinned into a thread's Context Group passes through this module before it is
 * stored in memory or serialized into a model prompt:
 * 1. Sensitive/gitignored credential paths are blocked by default.
 * 2. Hidden Unicode bidi controls and C0 control bytes are stripped.
 * 3. High-confidence secret tokens and private key blocks are redacted.
 * 4. Hard RAM (2 MiB) and prompt character (32,000 chars) ceilings are enforced.
 */

export const MAX_BUFFER_RAM_BYTES = 2 * 1024 * 1024
export const MAX_BUFFER_PROMPT_CHARS = 32_000

const BIDI_AND_CONTROL_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g

const SAFE_ENV_TEMPLATE_RE = /(?:^|\/)\.env\.(?:example|sample|template|dist)$/i

const SENSITIVE_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.env(?:\.[^/]+)?$/i,
  /(?:^|\/)\.ssh(?:\/|$)/i,
  /\.(?:pem|key|p8|p12|pfx|jwk|kdbx|jks|keystore)$/i,
  /(?:^|\/)(?:id_rsa|id_ed25519|id_ecdsa|id_dsa)(?:\.pub)?$/i,
  /(?:^|\/)\.(?:npmrc|netrc|pypirc|aws\/credentials|docker\/config\.json)$/i,
  /(?:^|\/)(?:credentials|secrets?|service[-_]?account[^/]*)\.(?:json|ya?ml|toml|txt|ini)$/i,
  /(?:^|\/)vault\.json$/i,
]

const SECRET_VALUE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{30,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{16,}\b/g,
  /\bBearer\s+[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

/** Returns true when a path looks like a secret/credential file that must not enter model context. */
export function isSensitiveBufferPath(path: string | undefined): boolean {
  if (path === undefined) return false
  const normalized = path.replace(/\\/g, "/").trim()
  if (normalized.length === 0) return false
  if (SAFE_ENV_TEMPLATE_RE.test(normalized)) return false
  return SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(normalized))
}

/** Strips hidden Unicode bidi overrides/isolates and unsafe C0 control characters. */
export function stripUnsafeControlAndBidi(input: string): { readonly text: string; readonly strippedCount: number } {
  let strippedCount = 0
  const text = input.replace(BIDI_AND_CONTROL_RE, () => {
    strippedCount += 1
    return ""
  })
  return { text, strippedCount }
}

/** Redacts high-confidence credential tokens and PEM private key blocks. */
export function redactSecrets(input: string): { readonly text: string; readonly redactions: number } {
  let redactions = 0
  let text = input
  for (const pattern of SECRET_VALUE_PATTERNS) {
    text = text.replace(pattern, () => {
      redactions += 1
      return "[REDACTED_SECRET]"
    })
  }
  return { text, redactions }
}

export interface ScreenBufferInput {
  readonly content: string
  readonly sourcePath?: string
  readonly isGitIgnoredSecret?: boolean
  readonly maxPromptChars?: number
}

export type ScreenBufferResult =
  | {
      readonly ok: true
      readonly content: string
      readonly bytes: number
      readonly tokens: number
      readonly redactions: number
      readonly strippedBidi: number
      readonly truncated: boolean
    }
  | {
      readonly ok: false
      readonly reason: "sensitive-path" | "gitignored-secret" | "empty"
      readonly message: string
    }

/** Screens, sanitizes, redacts, and caps raw buffer text before storage or prompt attachment. */
export function screenBufferContent(input: ScreenBufferInput): ScreenBufferResult {
  if (input.isGitIgnoredSecret === true) {
    return {
      ok: false,
      reason: "gitignored-secret",
      message: "Gitignored secret files cannot be pinned into model context.",
    }
  }
  if (isSensitiveBufferPath(input.sourcePath)) {
    return {
      ok: false,
      reason: "sensitive-path",
      message: `${input.sourcePath ?? "This file"} looks like a credential or secret file and cannot be pinned.`,
    }
  }

  let raw = input.content
  let truncated = false
  const encoder = new TextEncoder()
  const rawBytes = encoder.encode(raw).length
  if (rawBytes > MAX_BUFFER_RAM_BYTES) {
    // Keep the tail for logs/outputs or head within byte bound cleanly.
    raw = raw.slice(0, MAX_BUFFER_RAM_BYTES)
    truncated = true
  }

  const maxChars = Math.min(input.maxPromptChars ?? MAX_BUFFER_PROMPT_CHARS, MAX_BUFFER_PROMPT_CHARS)
  if (raw.length > maxChars) {
    raw = raw.slice(0, maxChars)
    truncated = true
  }

  const bidi = stripUnsafeControlAndBidi(raw)
  const scrubbed = redactSecrets(bidi.text)
  const finalContent = scrubbed.text
  if (finalContent.trim().length === 0) {
    return { ok: false, reason: "empty", message: "Buffer is empty after sanitization." }
  }

  const bytes = encoder.encode(finalContent).length
  const tokens = estimateTokens(finalContent)
  return {
    ok: true,
    content: finalContent,
    bytes,
    tokens,
    redactions: scrubbed.redactions,
    strippedBidi: bidi.strippedCount,
    truncated,
  }
}

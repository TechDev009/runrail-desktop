export const DRAFTS_KEY = "runrail.phone.drafts"

interface PhoneDraft {
  readonly threadId: string
  readonly text: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function isPhoneDraft(value: unknown): value is PhoneDraft {
  return isRecord(value) && typeof value.threadId === "string" && typeof value.text === "string"
}

function parseDrafts(raw: string | null): PhoneDraft[] {
  if (raw === null) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.filter(isPhoneDraft)
    if (!isRecord(parsed)) return []
    return Object.entries(parsed).flatMap(([threadId, text]) => (typeof text === "string" ? [{ threadId, text }] : []))
  } catch {
    // Corrupt browser-local data cannot be recovered; start a clean draft list.
    return []
  }
}

export function readPhoneDraft(raw: string | null, threadId: string): string {
  return parseDrafts(raw).find((draft) => draft.threadId === threadId)?.text ?? ""
}

export function updatePhoneDraft(raw: string | null, threadId: string, text: string): string {
  const drafts = parseDrafts(raw).filter((draft) => draft.threadId !== threadId)
  if (text.length > 0) drafts.push({ threadId, text })
  return JSON.stringify(drafts)
}

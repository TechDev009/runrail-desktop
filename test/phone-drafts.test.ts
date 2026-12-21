import { describe, expect, test } from "bun:test"
import { readPhoneDraft, updatePhoneDraft } from "../src/phone/drafts"

describe("phone drafts", () => {
  test("reads the existing object format and writes the safe record format", () => {
    const legacy = JSON.stringify({ "thread-1": "old draft", "thread-2": "keep this" })
    const updated = updatePhoneDraft(legacy, "thread-1", "new draft")

    expect(JSON.parse(updated)).toEqual([
      { threadId: "thread-2", text: "keep this" },
      { threadId: "thread-1", text: "new draft" },
    ])
    expect(readPhoneDraft(updated, "thread-1")).toBe("new draft")
    expect(readPhoneDraft(updated, "thread-2")).toBe("keep this")
  })

  test("handles prototype-like thread IDs as ordinary data", () => {
    const legacy = '{"__proto__":"old draft","thread-1":"keep this"}'
    expect(readPhoneDraft(legacy, "__proto__")).toBe("old draft")

    const updated = updatePhoneDraft(legacy, "__proto__", "new draft")
    expect(readPhoneDraft(updated, "__proto__")).toBe("new draft")
    expect(readPhoneDraft(updated, "thread-1")).toBe("keep this")
  })

  test("removes empty drafts and ignores malformed local data", () => {
    const updated = updatePhoneDraft('[{"threadId":"thread-1","text":"draft"}]', "thread-1", "")
    expect(readPhoneDraft(updated, "thread-1")).toBe("")
    expect(readPhoneDraft("not-json", "thread-1")).toBe("")
    expect(JSON.parse(updatePhoneDraft("not-json", "thread-1", "new draft"))).toEqual([
      { threadId: "thread-1", text: "new draft" },
    ])
  })
})

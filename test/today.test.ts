import { describe, expect, test } from "bun:test"
import type { Project, ThreadMeta } from "../src/app/persist"
import { bucketOf, dayKey, shiftDay, todayModel } from "../src/app/today"

/** The Today view's model: which threads a day holds, how they group, and the day's figures. */

const at = (day: string, hour: number, minute = 0): number => new Date(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00`).getTime()
const project = (id: string, name: string): Project => ({ id, path: `/code/${id}`, name, git: true, addedAt: 1 })
const thread = (id: string, projectId: string, fields: Partial<ThreadMeta> = {}): ThreadMeta => ({ id, projectId, title: id, titled: true, createdAt: 1, updatedAt: 1, backend: "native", mode: "agent", permission: "ask", ...fields })

const DAY = "2026-11-05"
const NOW = at(DAY, 14, 30)
const projects = [project("p1", "web"), project("p2", "api")]

describe("day keys", () => {
  test("shift across month and year ends, and keep a malformed key as it came", () => {
    expect(shiftDay("2026-11-30", 1)).toBe("2026-12-01")
    expect(shiftDay("2026-01-01", -1)).toBe("2025-12-31")
    expect(shiftDay("nope", 1)).toBe("nope")
    expect(dayKey(at(DAY, 23, 59))).toBe(DAY)
  })
})

describe("what a day holds", () => {
  const threads = [
    thread("a", "p1", { createdAt: at(DAY, 7), updatedAt: at(DAY, 9), lastStatus: "completed" }),
    thread("b", "p1", { createdAt: at("2026-11-01", 9), updatedAt: at(DAY, 13), lastStatus: "failed", unread: true }),
    thread("c", "p2", { createdAt: at("2026-11-04", 9), updatedAt: at("2026-11-04", 10), lastStatus: "completed" }),
    thread("d", "p2", { createdAt: at(DAY, 11), updatedAt: at(DAY, 12), archived: true }),
    thread("e", "gone", { createdAt: at(DAY, 11), updatedAt: at(DAY, 12) }),
  ]
  const model = todayModel({ projects, threads, runtime: {}, day: DAY, groupBy: "status", now: NOW })

  test("lists threads that began or moved on the day, newest first, without archived or orphaned ones", () => {
    expect(model.items.map((item) => item.thread.id)).toEqual(["b", "a"])
    expect(model.items.map((item) => item.began)).toEqual([false, true])
    expect(model.isToday).toBe(true)
  })

  test("a finished or failed thread the person has not seen needs them", () => {
    expect(bucketOf("failed", true)).toBe("needs")
    expect(bucketOf("failed", false)).toBe("failed")
    expect(bucketOf("completed", false)).toBe("done")
    expect(bucketOf("waiting", false)).toBe("needs")
    expect(bucketOf("running", false)).toBe("working")
    expect(model.groups.map((group) => [group.key, group.items.length])).toEqual([["needs", 1], ["done", 1]])
  })

  test("groups by project in order of the newest thread, or as one list", () => {
    const byProject = todayModel({ projects, threads, runtime: {}, day: DAY, groupBy: "project", now: NOW })
    expect(byProject.groups.map((group) => group.label)).toEqual(["web"])
    const flat = todayModel({ projects, threads, runtime: {}, day: DAY, groupBy: "none", now: NOW })
    expect(flat.groups).toHaveLength(1)
    expect(flat.groups[0]?.items).toHaveLength(2)
  })

  test("figures: first and last stamp, hour counts, projects, and usage when kept", () => {
    expect(model.stats.chats).toBe(2)
    expect(model.stats.began).toBe(1)
    expect(model.stats.projects).toBe(1)
    expect(model.stats.first).toBe(at(DAY, 7))
    expect(model.stats.last).toBe(at(DAY, 13))
    expect([7, 9, 13].map((hour) => model.stats.hours[hour])).toEqual([1, 1, 1])
    expect(model.stats.messages).toBeUndefined()
    const used = todayModel({ projects, threads, runtime: {}, day: DAY, groupBy: "status", now: NOW, usage: { day: DAY, messages: 12, turns: 9, activeHours: [20], models: [] } })
    expect([used.stats.messages, used.stats.turns, used.stats.hours[20]]).toEqual([12, 9, 1])
  })

  test("a past day shows how threads ended, not what is live", () => {
    const past = todayModel({ projects, threads, runtime: {}, day: "2026-11-04", groupBy: "status", now: NOW })
    expect(past.isToday).toBe(false)
    expect(past.items.map((item) => item.thread.id)).toEqual(["c"])
  })

  test("an empty day has no groups and no span", () => {
    const empty = todayModel({ projects, threads, runtime: {}, day: "2026-10-01", groupBy: "status", now: NOW })
    expect(empty.groups).toEqual([])
    expect(empty.stats.first).toBeUndefined()
    expect(empty.stats.hours.every((count) => count === 0)).toBe(true)
  })
})

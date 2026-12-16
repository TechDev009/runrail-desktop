import { describe, expect, test } from "bun:test"
import { accelerator } from "../src/app/appMenu"
import { ariaKeys, listShown, placeOf, railAction, railItems, railSections } from "../src/app/rail"
import type { View } from "../src/app/store"
import { isMac, matches } from "../src/lib/format"
import { SHORTCUTS } from "../src/ui/shell/shortcuts"

const THREAD: View = { kind: "thread" }
const COMPARE: View = { kind: "compare", groupId: "g1" }
const WORKFLOWS: View = { kind: "workflows" }
const INTEGRATIONS: View = { kind: "integrations" }
const OFFICE: View = { kind: "office" }
const REVIEWS: View = { kind: "reviews" }
const AGENTS: View = { kind: "agents", runId: "setup-1" }
const EVALS: View = { kind: "evals" }
const MEMORY: View = { kind: "memory" }
const USAGE: View = { kind: "usage" }
const TODAY: View = { kind: "today" }
const MACHINES: View = { kind: "machines" }

describe("rail items", () => {
  test("lists the 4 consolidated hubs in rail order", () => {
    expect(railItems({ view: THREAD, office: false, waiting: 0 }).map((item) => item.place)).toEqual(["threads", "triage", "build", "office"])
    expect(railItems({ view: THREAD, office: true, waiting: 0 }).map((item) => item.place)).toEqual(["threads", "triage", "build", "office"])
  })

  test("rail menus reach every secondary view with its registered shortcut", () => {
    const kinds = []
    for (const place of ["triage", "build", "office"] as const) {
      for (const { view, keys } of railSections(place, true)) {
        expect(placeOf(view)).toBe(place)
        expect(SHORTCUTS.some((shortcut) => shortcut.keys === keys)).toBe(true)
        kinds.push(view.kind)
      }
    }
    expect(kinds).toEqual(["today", "reviews", "machines", "workflows", "evals", "agents", "integrations", "office", "usage", "memory"])
    expect(railSections("office", false).map(({ view }) => view.kind)).toEqual(["usage", "memory"])
  })

  test("marks exactly one hub active for every view", () => {
    for (const [view, place] of [
      [THREAD, "threads"],
      [COMPARE, "threads"],
      [REVIEWS, "triage"],
      [TODAY, "triage"],
      [MACHINES, "triage"],
      [AGENTS, "build"],
      [WORKFLOWS, "build"],
      [EVALS, "build"],
      [INTEGRATIONS, "build"],
      [MEMORY, "office"],
      [USAGE, "office"],
      [OFFICE, "office"],
    ] as const) {
      const active = railItems({ view, office: true, waiting: 0 }).filter((item) => item.active)
      expect(active.map((item) => item.place)).toEqual([place])
      expect(placeOf(view)).toBe(place)
    }
  })

  test("rolls up waiting counts to Triage, Build, and Office, only when something waits", () => {
    const items = railItems({ view: THREAD, office: true, waiting: 3, reviewsWaiting: 2, agentsWaiting: 1, evalsRunning: 1 })
    expect(items.filter((item) => item.badge !== undefined).map((item) => [item.place, item.badge])).toEqual([
      ["triage", 2],
      ["build", 2],
      ["office", 3],
    ])
    expect(railItems({ view: THREAD, office: true, waiting: 0 }).some((item) => item.badge !== undefined)).toBe(false)
  })

  test("keeps each hub's digit shortcut, and every digit is a registered shortcut", () => {
    const keys = Object.fromEntries(railItems({ view: THREAD, office: true, waiting: 0 }).map((item) => [item.place, item.keys]))
    expect(keys).toEqual({ threads: "mod+1", triage: "mod+2", build: "mod+4", office: "mod+8" })
    for (const value of Object.values(keys)) expect(SHORTCUTS.some((shortcut) => shortcut.keys === value)).toBe(true)
  })
})

describe("threads list", () => {
  test("shows on the Work place only, and only while kept open", () => {
    expect(listShown(THREAD, true)).toBe(true)
    expect(listShown(COMPARE, true)).toBe(true)
    expect(listShown(THREAD, false)).toBe(false)
    for (const view of [TODAY, MACHINES, REVIEWS, AGENTS, WORKFLOWS, EVALS, INTEGRATIONS, MEMORY, OFFICE]) expect(listShown(view, true)).toBe(false)
  })
})

describe("choosing a place", () => {
  test("shows another place", () => {
    expect(railAction("build", { view: THREAD, office: false })).toBe("show")
    expect(railAction("threads", { view: INTEGRATIONS, office: false })).toBe("show")
    expect(railAction("office", { view: THREAD, office: true })).toBe("show")
  })

  test("toggles the threads list when Work is already shown, also from Compare", () => {
    expect(railAction("threads", { view: THREAD, office: false })).toBe("toggle-list")
    expect(railAction("threads", { view: COMPARE, office: false })).toBe("toggle-list")
  })

  test("does nothing for the hub already shown", () => {
    expect(railAction("build", { view: WORKFLOWS, office: false })).toBe("none")
    expect(railAction("office", { view: OFFICE, office: true })).toBe("none")
    expect(railAction("triage", { view: REVIEWS, office: false })).toBe("none")
  })
})

describe("rail shortcuts", () => {
  test("no two shortcuts share keys", () => {
    const keys = SHORTCUTS.map((shortcut) => shortcut.keys)
    expect(new Set(keys).size).toBe(keys.length)
  })

  test("a digit shortcut matches its key and its physical key, and not a bare digit", () => {
    const mod = { ctrlKey: !isMac, metaKey: isMac, shiftKey: false, altKey: false }
    expect(matches({ ...mod, key: "1", code: "Digit1" }, "mod+1")).toBe(true)
    expect(matches({ ...mod, key: "¡", code: "Digit1" }, "mod+1")).toBe(true)
    expect(matches({ ...mod, ctrlKey: false, metaKey: false, key: "1", code: "Digit1" }, "mod+1")).toBe(false)
  })

  test("names the keys for assistive technology and the native menu", () => {
    expect(ariaKeys("mod+1", true)).toBe("Meta+1")
    expect(ariaKeys("mod+1", false)).toBe("Control+1")
    expect(ariaKeys("mod+shift+k", true)).toBe("Meta+Shift+K")
    expect(accelerator("mod+4")).toBe("CmdOrCtrl+4")
  })
})

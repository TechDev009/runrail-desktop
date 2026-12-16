import { describe, expect, test } from "bun:test"
import { accelerator } from "../src/app/appMenu"
import { ariaKeys, navItems, navSections, pageTabs, placeOf } from "../src/app/nav"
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

describe("pinned rows", () => {
  test("lists the pinned rows in order", () => {
    expect(navItems({ view: THREAD }).map((item) => item.place)).toEqual(["inbox", "automations", "customize"])
  })

  test("tabs and the account menu reach every page with its registered shortcut", () => {
    const kinds = []
    for (const place of ["inbox", "automations", "customize", "account"] as const) {
      for (const { view, keys } of navSections(place, true)) {
        expect(placeOf(view)).toBe(place)
        expect(SHORTCUTS.some((shortcut) => shortcut.keys === keys)).toBe(true)
        kinds.push(view.kind)
      }
    }
    expect(kinds).toEqual(["today", "reviews", "workflows", "evals", "agents", "integrations", "memory", "usage", "machines", "office"])
    expect(navSections("account", false).map(({ view }) => view.kind)).toEqual(["usage", "machines"])
  })

  test("marks the row a view belongs to, and none for threads or account pages", () => {
    for (const [view, place] of [
      [REVIEWS, "inbox"],
      [TODAY, "inbox"],
      [WORKFLOWS, "automations"],
      [EVALS, "automations"],
      [AGENTS, "customize"],
      [INTEGRATIONS, "customize"],
      [MEMORY, "customize"],
    ] as const) {
      expect(navItems({ view }).filter((item) => item.active).map((item) => item.place)).toEqual([place])
    }
    for (const view of [THREAD, COMPARE, USAGE, MACHINES, OFFICE]) expect(navItems({ view }).some((item) => item.active)).toBe(false)
  })

  test("page tabs are the pages sharing a row", () => {
    expect(pageTabs(EVALS).map(({ view }) => view.kind)).toEqual(["workflows", "evals"])
    for (const view of [THREAD, COMPARE, USAGE, MACHINES, OFFICE]) expect(pageTabs(view)).toEqual([])
  })

  test("badges only what waits, and opens the page the badge counts", () => {
    const items = navItems({ view: THREAD, reviewsWaiting: 2, agentsWaiting: 1, evalsRunning: 1 })
    expect(items.map((item) => [item.badge, item.view.kind])).toEqual([
      [2, "reviews"],
      [1, "evals"],
      [1, "agents"],
    ])
    const quiet = navItems({ view: THREAD })
    expect(quiet.some((item) => item.badge !== undefined)).toBe(false)
    expect(quiet.map((item) => item.view.kind)).toEqual(["today", "workflows", "agents"])
  })
})

describe("shortcuts", () => {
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

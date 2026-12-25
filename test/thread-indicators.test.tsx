import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import type { ReactNode } from "react"
import { DEFAULT_PREFS, type Project, type ThreadMeta } from "../src/app/persist"
import { send } from "../src/app/engines"
import { addPendingUser, markUser } from "../src/thread/reducer"
import { emptyRuntime, get, set, setPrefs, useApp } from "../src/app/store"
import { setHost } from "../src/host"
import { createFakeHost } from "../src/host/fakeHost"
import { Sidebar } from "../src/ui/shell/Sidebar"
import { dispatchCustomScreenRequest } from "../src/app/harnessApi"
import { HarnessTelemetry } from "../src/ui/thread/HarnessTelemetry"
import { WorkingFooter } from "../src/ui/thread/Timeline"

const project: Project = { id: "indicators-project", path: "/tmp/indicators", name: "Indicators", git: false, addedAt: 1 }
const thread: ThreadMeta = { id: "indicators-thread", projectId: project.id, title: "Checking indicators", titled: true, createdAt: 1, updatedAt: Date.now(), backend: "codex", mode: "agent", permission: "auto" }
let previous = { ...get() }
const initialState = useApp.getInitialState()
const originalInitialState = { ...initialState }

function render(node: ReactNode): string {
  // Server rendering reads Zustand's initial snapshot rather than its current state.
  Object.assign(initialState, get())
  return renderToStaticMarkup(node)
}

beforeEach(() => {
  previous = { ...get() }
  setHost(createFakeHost())
  set({ projects: [project], threads: [thread], prefs: DEFAULT_PREFS, runtime: { [thread.id]: { ...emptyRuntime(), engine: "starting" } }, view: { kind: "thread" }, layout: { ...previous.layout, collapsedProjects: [], activeThreadId: thread.id, activeProjectId: project.id } })
})
afterEach(() => {
  set(previous)
  Object.assign(initialState, originalInitialState)
})

describe("thread activity indicators", () => {
  test("Inbox hides running and settled threads, shows the project and wakes a settled thread on send", () => {
    const ready = { ...thread, id: "ready", title: "Review this", lastStatus: "completed" as const }
    const settled = { ...ready, id: "settled", title: "Finished task", settled: true }
    set({
      layout: { ...get().layout, sidebarView: { ...get().layout.sidebarView, organize: "inbox" } },
      threads: [thread, ready, settled],
      runtime: { ...get().runtime, [settled.id]: emptyRuntime() },
    })
    const html = render(<Sidebar />)
    expect(html).toContain("Ready for review")
    expect(html).toContain('class="thread-project">Indicators')
    expect(html).toContain("Settle thread")
    expect(html).not.toContain(thread.title)
    expect(html).not.toContain(settled.title)
    set({ runtime: { ...get().runtime, [settled.id]: { ...emptyRuntime(), engine: "starting" } } })
    send(settled.id, { text: "One more change" })
    expect(get().threads.find((item) => item.id === settled.id)?.settled).toBeUndefined()
    expect(get().runtime[settled.id]?.queue).toHaveLength(1)
  })

  test("Inbox follows a new send even if it fails before a turn starts", () => {
    const pending = addPendingUser(emptyRuntime().timeline, { text: "Next", attachments: 0 })
    set({
      layout: { ...get().layout, sidebarView: { ...get().layout.sidebarView, organize: "inbox" } },
      threads: [{ ...thread, lastStatus: "completed" }],
      runtime: { [thread.id]: { ...emptyRuntime(), timeline: pending.timeline } },
    })
    expect(render(<Sidebar />)).toContain("Working")
    const timeline = markUser(pending.timeline, pending.key, "failed")
    set({ runtime: { [thread.id]: { ...emptyRuntime(), timeline } } })
    expect(render(<Sidebar />)).toContain("Needs you")
  })

  test("the sidebar places running status after the title and hides timestamps until enabled", () => {
    const html = render(<Sidebar />)
    expect(html.indexOf("Checking indicators")).toBeLessThan(html.indexOf('class="thread-status"'))
    expect(html).not.toContain('class="thread-time"')
    setPrefs({ showThreadTimestamps: true })
    expect(render(<Sidebar />)).toContain('class="thread-time"')
  })
  test("starting and working lines put the spinner after their text", () => {
    const runtime = get().runtime[thread.id] ?? emptyRuntime()
    const starting = render(<WorkingFooter threadId={thread.id} runtime={runtime} />)
    const startingLine = starting.slice(starting.indexOf('class="row-working"'))
    expect(startingLine.indexOf("Starting agent")).toBeGreaterThan(-1)
    expect(startingLine.indexOf("rail-loader")).toBeGreaterThan(startingLine.indexOf("Starting agent"))
    const working = render(<WorkingFooter threadId={thread.id} runtime={{ ...runtime, engine: "ready", timeline: { ...runtime.timeline, status: "running", activeTurnId: "turn" } }} />)
    const workingLine = working.slice(working.indexOf('class="row-working"'))
    expect(workingLine.indexOf("Thinking")).toBeGreaterThan(-1)
    expect(workingLine.indexOf("rail-loader")).toBeGreaterThan(workingLine.indexOf("Thinking"))
  })
})

test("telemetry renders before the first background event and distinguishes stopped from ready", () => {
  expect(render(<HarnessTelemetry threadId={thread.id} />)).toContain("Starting")
  set({ runtime: {} })
  expect(render(<HarnessTelemetry threadId={thread.id} />)).toContain("Stopped")
})

test("custom screens create a thread with exactly the permission shown at confirmation", async () => {
  set({ dialog: undefined, prefs: { ...DEFAULT_PREFS, defaultPermission: "auto-edit" } })
  await dispatchCustomScreenRequest("v1.threads.create", { projectId: project.id })
  const dialog = get().dialog
  if (dialog?.kind !== "confirm") throw new Error("Missing confirmation")
  expect(dialog.title).toContain("auto-edit")
  expect(get().threads).toHaveLength(1)
  set({ prefs: { ...DEFAULT_PREFS, defaultPermission: "full" } })
  dialog.onConfirm()
  expect(get().threads.find((item) => item.id !== thread.id)?.permission).toBe("auto-edit")
})

import { beforeEach, expect, test } from "bun:test"
import { closeIdeTab, MAX_IDE_TABS, openIdeFile, reorderIdeTab, resetIdeStateForTest, selectIdeCheckout, setIdeTabDirty, splitIdeTab, useIde } from "../src/app/ide"
import { updateFileTabs } from "../src/app/ideFiles"
import { configureSplit, editorPosition, openRecent, rememberPosition, sessionTabKeys, useSession, visitHistory } from "../src/app/ideSessions"
import { defaultState, type ThreadMeta } from "../src/app/persist"
import { set } from "../src/app/store"

const thread: ThreadMeta = { id: "main", projectId: "one", title: "Main", titled: true, createdAt: 1, updatedAt: 1, mode: "agent", permission: "ask", backend: "native" }
beforeEach(() => {
  resetIdeStateForTest()
  set({
    ...defaultState(),
    projects: ["one", "two"].map((id) => ({ id, path: "/repo/" + id, name: id, git: true, addedAt: 1 })),
    threads: [thread, { ...thread, id: "other" }, { ...thread, id: "branch", worktree: { id: "b", path: "/repo/b", cwd: "/repo/b" } }],
  })
})

function active() {
  const { openTabs, activeTabKey } = useIde.getState()
  const tab = openTabs.find((item) => item.key === activeTabKey)
  if (!tab) throw new Error("No active tab")
  return tab
}

test("back and forward restore file, line, column and scroll, branching clears forward", () => {
  openIdeFile("main", "a.ts", 2)
  rememberPosition(active(), { line: 54, col: 7, top: 740, left: 10 })
  openIdeFile("main", "a.ts", 90)
  openIdeFile("main", "b.ts")
  visitHistory("back", openIdeFile)
  expect(active().path).toBe("a.ts")
  expect(editorPosition(active())?.line).toBe(90)
  visitHistory("back", openIdeFile)
  expect(editorPosition(active())).toEqual({ line: 54, col: 7, top: 740, left: 10 })
  visitHistory("forward", openIdeFile)
  expect(editorPosition(active())?.line).toBe(90)
  openIdeFile("main", "c.ts")
  expect(useSession.getState().canForward).toBe(false)
  expect(useSession.getState().recent).toEqual(["c.ts", "a.ts", "b.ts"])
  closeIdeTab(active().key)
  openRecent("c.ts", openIdeFile)
  expect(active().path).toBe("c.ts")
})

test("reordering, split layout and dirty buffers survive changing worktrees and projects", () => {
  openIdeFile("main", "a.ts")
  openIdeFile("main", "b.ts")
  openIdeFile("main", "c.ts")
  setIdeTabDirty("main:a.ts", true)
  reorderIdeTab("main:c.ts", "main:a.ts", false)
  splitIdeTab("main:b.ts", "bottom")
  configureSplit({ ratio: 64 })
  selectIdeCheckout("one", "branch")
  expect(useIde.getState().openTabs).toHaveLength(0)
  expect(useSession.getState().recent).toEqual([])
  expect(sessionTabKeys().has("main:a.ts")).toBe(true)
  openIdeFile("branch", "a.ts")
  expect(active().dirty).toBe(false)
  selectIdeCheckout("two", undefined)
  expect(useIde.getState().openTabs).toHaveLength(0)
  selectIdeCheckout("one", "other")
  expect(useIde.getState().openTabs.map((tab) => tab.path)).toEqual(["c.ts", "a.ts", "b.ts"])
  expect(active().threadId).toBe("other")
  expect(useIde.getState().splitTabKey).toBe("main:b.ts")
  expect(useSession.getState()).toMatchObject({ axis: "rows", ratio: 64 })
  openIdeFile("other", "a.ts")
  expect(active().dirty).toBe(true)
  expect(useIde.getState().openTabs).toHaveLength(3)
})

test("renames and deletes update history and recent paths", () => {
  openIdeFile("main", "src/a.ts", 33)
  openIdeFile("main", "b.ts")
  updateFileTabs(threadOwner(), "src", "lib")
  visitHistory("back", openIdeFile)
  expect(active().path).toBe("lib/a.ts")
  expect(editorPosition(active())?.line).toBe(33)
  updateFileTabs(threadOwner(), "lib")
  expect(useSession.getState().recent).toEqual(["b.ts"])
})

test("moving the active file keeps its latest position instead of replaying the initial jump", () => {
  openIdeFile("main", "src/a.ts", 33)
  const position = { line: 58, col: 12, top: 940, left: 16 }
  rememberPosition(active(), position)
  updateFileTabs(threadOwner(), "src", "lib")
  expect(active().path).toBe("lib/a.ts")
  expect(editorPosition(active())).toEqual(position)
  expect(useSession.getState().canBack).toBe(false)
})

function threadOwner() {
  return { projectId: "one", threadId: "main" }
}

test("a full checkout never evicts a dirty draft", () => {
  for (let n = 0; n < MAX_IDE_TABS; n++) {
    openIdeFile("main", String(n))
    setIdeTabDirty(active().key, true)
  }
  expect(openIdeFile("main", "overflow")).toBe(false)
  expect(useIde.getState().openTabs.every((tab) => tab.dirty)).toBe(true)
})

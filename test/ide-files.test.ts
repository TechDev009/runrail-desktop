import { afterEach, beforeEach, expect, test } from "bun:test"
import { loadDirectory, loadFiles, searchFiles } from "../src/app/catalog"
import { stopProjectService } from "../src/app/engines"
import { openIdeFile, resetIdeStateForTest, useIde } from "../src/app/ide"
import { defaultState, type Project, type ThreadMeta } from "../src/app/persist"
import { get, set } from "../src/app/store"
import { workspaceFileRpc } from "../src/app/workspaceFiles"
import { HostError, setHost, type EngineStartInput } from "../src/host"
import { createFakeHost } from "../src/host/fakeHost"
import { readBuffer } from "../src/ui/ide/workspace/shared"

const project: Project = { id: "ide-project", path: "/code/app", name: "app", git: true, addedAt: 1 }
const thread: ThreadMeta = { id: "ide-thread", projectId: project.id, title: "Offline", titled: true, createdAt: 1, updatedAt: 1, mode: "agent", permission: "ask", backend: "native" }
const starts: EngineStartInput[] = []

beforeEach(() => {
  resetIdeStateForTest()
  set({ ...defaultState(), projects: [project], threads: [thread], runtime: {} })
  starts.length = 0
  const host = createFakeHost({})
  setHost({
    ...host,
    engineStart: async (input) => {
      starts.push(input)
      if (input.backend !== "replay") throw new HostError("MODEL_NOT_SET", "No model connected to this thread")
      return host.engineStart(input)
    },
  })
})

afterEach(async () => {
  await stopProjectService(project.id)
})

test("IDE file browsing works when the thread engine cannot start", async () => {
  const files = await loadFiles(thread.id, project.id, true)
  expect(files.entries.length).toBeGreaterThan(0)
  await loadDirectory(thread.id, project.id, "src")
  await searchFiles(thread.id, project.id, "parser")
  expect(openIdeFile(thread.id, "src/parser.ts")).toBe(true)
  const tab = useIde.getState().openTabs[0]
  if (!tab) throw new Error("Missing editor tab")
  const read = await readBuffer(tab)
  expect(read).toMatchObject({ content: expect.any(String), writable: true })
  await workspaceFileRpc(tab, "workspace.write", { path: tab.path, content: "saved", baseHash: read.hash })
  expect((await readBuffer(tab)).content).toBe("saved")
  expect(starts.map((input) => input.workspace)).toEqual([project.path])
  expect(get().runtime[thread.id]).toBeUndefined()
})

test("a project can open files before its first thread", async () => {
  set({ threads: [] })
  expect(openIdeFile({ projectId: project.id, threadId: undefined }, "src/parser.ts")).toBe(true)
  const tab = useIde.getState().openTabs[0]
  if (!tab) throw new Error("Missing project tab")
  expect(tab).toMatchObject({ projectId: project.id, threadId: undefined })
  expect(await readBuffer(tab)).toMatchObject({ content: expect.any(String) })
  expect(get().threads).toEqual([])
})

test("a worktree uses its own checkout and session even without a model", async () => {
  const cwd = "/code/feature"
  set({ threads: [{ ...thread, worktree: { id: "feature", path: cwd, cwd } }] })
  await loadFiles(thread.id, project.id, true)
  expect(starts[0]?.workspace).toBe(cwd)
  expect(starts[0]?.sessionId).not.toBe(thread.id)
  openIdeFile(thread.id, "src/parser.ts")
  const tab = useIde.getState().openTabs[0]
  if (!tab) throw new Error("Missing worktree tab")
  const read = await readBuffer(tab)
  expect(read.writable).toBe(true)
  set({ threads: [thread] })
  await expect(workspaceFileRpc(tab, "workspace.write", { path: tab.path, content: "wrong checkout", baseHash: read.hash }))
    .rejects.toMatchObject({ code: "WORKSPACE_MISSING" })
  expect(starts).toHaveLength(1)
})

test("folder moves preserve active and split tabs and isolate other worktrees", async () => {
  const { updateFileTabs } = await import("../src/app/ideFiles")
  const { setIdeSplitTab } = await import("../src/app/ide")
  const target = { projectId: project.id, threadId: thread.id }
  openIdeFile(thread.id, "src/a.ts")
  openIdeFile(thread.id, "src/b.ts")
  setIdeSplitTab("ide-thread:src/a.ts")
  updateFileTabs({ ...target, worktreeId: "another" }, "src", "wrong")
  updateFileTabs(target, "src", "lib")
  expect(useIde.getState().activeTabKey).toBe("ide-thread:lib/b.ts")
  expect(useIde.getState().splitTabKey).toBe("ide-thread:lib/a.ts")
  updateFileTabs(target, "lib")
  expect(useIde.getState().openTabs).toHaveLength(0)
  expect(useIde.getState().splitTabKey).toBeUndefined()
})

test("dirty tabs block moves, trash and replacement even across threads sharing the project", async () => {
  const { applyReplacements, changeFile } = await import("../src/app/ideFiles")
  const { getHost } = await import("../src/host")
  const { setIdeTabDirty } = await import("../src/app/ide")
  const target = { projectId: project.id, threadId: undefined, root: project.path }
  let changes = 0
  setHost({ ...getHost(), ideChange: async () => { changes++ } })
  openIdeFile(thread.id, "src/parser.ts")
  setIdeTabDirty("ide-thread:src/parser.ts", true)
  await expect(changeFile(target, { kind: "move", path: "src", to: "lib" })).rejects.toThrow("Save or discard")
  await expect(changeFile(target, { kind: "delete", path: "src" })).rejects.toThrow("Save or discard")
  const result = await applyReplacements(target, [{ path: "src/parser.ts", digest: "", hits: [] }], "new")
  expect(result.applied).toBe(0)
  expect(result.failures[0]).toContain("Save or discard")
  expect(changes).toBe(0)
})

test("replacement preserves Unicode, BOM and CRLF, treats dollar signs literally and rejects stale bytes", async () => {
  const { replaceMatches } = await import("../src/app/ideFiles")
  const text = "\uFEFF😃\r\nold old"
  const digest = new Bun.CryptoHasher("sha256").update(text).digest("hex")
  const hit = { line: 2, before: "", matched: "old", after: "", start: 9, end: 12 }
  const file = { path: "a.txt", digest, hits: [hit, { ...hit, start: 13, end: 16 }] }
  expect(await replaceMatches(text, file, "$&")).toBe("\uFEFF😃\r\n$& $&")
  expect(await replaceMatches(text, { ...file, hits: [hit] }, "")).toBe("\uFEFF😃\r\n old")
  await expect(replaceMatches(text + "!", file, "x")).rejects.toThrow("changed")
})

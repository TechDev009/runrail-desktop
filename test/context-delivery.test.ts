import { expect, test } from "bun:test"
import { connectionsChanged } from "../src/app/connections"
import { autoAttachFcgOutline, getThreadBuffers, markContextGroupSent, pinBuffer, pinWorkspaceBuffer, prepareContextGroup } from "../src/app/contextBuffers"
import { ensureEngine, resumeQueue, send, steer } from "../src/app/engines"
import { defaultState } from "../src/app/persist"
import { addProject, createThread, patchRuntime, set } from "../src/app/store"
import { initHost, setHost } from "../src/host"
import { createFakeHost } from "../src/host/fakeHost"

const file = { kind: "file_slice" as const, label: "app.ts", sourcePath: "app.ts", content: "const original = 42" }

test("remote threads and unrelated roots never reach local context services", async () => {
  const previous = await initHost()
  let calls = 0
  setHost({ ...createFakeHost(), contextPathIgnored: async () => { calls++; return false },
    fcgOutline: async () => { calls++; return { entries: [] } } })
  try {
    set({ ...defaultState(), runtime: {}, git: {}, drafts: {}, toasts: [], view: { kind: "thread" } })
    const path = "/code/app"
    addProject({ id: "remote", path, name: "app", git: true, addedAt: 1, remote: { id: "server", host: "example.test" } })
    const { id } = createThread({ projectId: "remote", backend: "claude-code" })
    expect(await autoAttachFcgOutline(id, path, file.sourcePath)).toBeNull()
    expect((await pinWorkspaceBuffer(id, path, file)).ok).toBe(false)
    expect(await autoAttachFcgOutline("missing", path, file.sourcePath)).toBeNull()
    expect(calls).toBe(0)
  } finally {
    setHost(previous)
  }
})

test("omitted and changed buffers are never treated as delivered", () => {
  const id = "bounded-context"
  pinBuffer(id, file)
  const snapshot = getThreadBuffers(id)
  expect(prepareContextGroup(id, snapshot, 1).hashes).toEqual({})
  const sent = prepareContextGroup(id, snapshot)
  pinBuffer(id, { ...file, content: "new content" })
  markContextGroupSent(id, sent.hashes)
  expect(prepareContextGroup(id, getThreadBuffers(id)).block).toContain("new content")
})

test("failed steers and queued sends only deduplicate after acceptance", async () => {
  const previous = await initHost()
  const host = createFakeHost()
  const messages: unknown[] = []
  setHost({ ...host, rpc: async (engineId, method, params) => {
    if (method !== "turn.enqueue" && method !== "turn.steer") return host.rpc(engineId, method, params)
    messages.push(params?.message)
    if (messages.length === 1) throw new Error("refused")
    return { steered: true }
  } })
  try {
    connectionsChanged()
    set({ ...defaultState(), runtime: {}, git: {}, drafts: {}, toasts: [], view: { kind: "thread" } })
    addProject({ id: "local", path: "/code/local", name: "app", git: true, addedAt: 1 })
    const { id } = createThread({ projectId: "local", backend: "claude-code" })
    await ensureEngine(id)
    pinBuffer(id, file)
    const input = { text: "check", context: getThreadBuffers(id) }
    await steer(id, input)
    patchRuntime(id, { compacting: true })
    send(id, input)
    expect(messages.length).toBe(1)
    patchRuntime(id, { compacting: false })
    resumeQueue(id)
    for (let i = 0; i < 100 && messages.length < 2; i++) await Bun.sleep(5)
    expect(messages[1]).toContain(file.content)
    await steer(id, input)
    expect(messages[2]).toContain('unchanged="true"')
    expect(messages[2]).not.toContain(file.content)
  } finally {
    setHost(previous)
  }
})

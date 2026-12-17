import { expect, test } from "bun:test"
import { connectionsChanged } from "../src/app/connections"
import { engineIdFor, ensureEngine, initEngines } from "../src/app/engines"
import { defaultState } from "../src/app/persist"
import { addProject, createThread, runtimeOf, set, threadById } from "../src/app/store"
import { approveTestingHash, getThreadTestingState, setMaxVerificationRetries, setVerifyBeforeDone } from "../src/app/testingMode"
import { initHost, setHost, type StreamFrame } from "../src/host"
import { createFakeHost } from "../src/host/fakeHost"

test("turn completion retries a failed approved suite once and then halts", async () => {
  const previous = await initHost()
  const host = createFakeHost()
  let deliver: (id: string, frames: readonly StreamFrame[]) => void = () => undefined
  let runs = 0
  setHost({
    ...host,
    onBatch(listener) {
      deliver = listener
      return () => undefined
    },
    testingReadConfig: async () => ({ exists: true, hash: "approved", config: { unit: "bun test" } }),
    testingRun: async () => {
      runs += 1
      return { ok: false, exitCode: 1, timedOut: false, truncated: false, durationMs: 1, output: "a failed assertion" }
    },
  })
  connectionsChanged()
  set({ ...defaultState(), runtime: {}, git: {}, drafts: {}, toasts: [], view: { kind: "thread" } })
  const path = "/code/verification"
  addProject({ id: "project", path, name: "app", git: true, addedAt: 1 })
  const stop = initEngines()
  try {
    const { id } = createThread({ projectId: "project", backend: "claude-code", title: "Check" })
    await ensureEngine(id)
    approveTestingHash(path, "approved")
    setMaxVerificationRetries(id, 1)
    setVerifyBeforeDone(id, true)
    let seq = 0
    const finish = (turnId: string) => deliver(engineIdFor(id), [
      { kind: "event", data: { seq: ++seq, at: 1000 + seq, type: "turn.started", turnId, prompt: "fix it" } },
      { kind: "event", data: { seq: ++seq, at: 1000 + seq, type: "session.completed", snapshot: { id: "s", backend: "claude-code", status: "idle" } } },
    ])
    finish("first")
    await Bun.sleep(200)
    expect(runtimeOf(id).timeline.items.some(item => item.kind === "user" && item.text.includes("a failed assertion"))).toBe(true)
    finish("retry")
    await Bun.sleep(200)
    expect(runs).toBe(2)
    expect(getThreadTestingState(id).status).toBe("halted")
    expect(threadById(id)?.lastStatus).toBe("failed")
  } finally {
    stop()
    setHost(previous)
  }
})

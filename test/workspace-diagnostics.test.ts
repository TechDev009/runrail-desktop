import { expect, test } from "bun:test"
import { mergePage, observeDocument, problemCounts, projectProblems, startProjectDiagnostics, useProjectDiagnostics } from "../src/app/workspaceDiagnostics"
import type { Host } from "../src/host/types"

const path = "lib/nested/a.ts"
const diagnostic = { path: "untrusted.ts", severity: "error", line: 1, col: 1, end_line: 1, end_col: 4, message: "Type mismatch" }
const row = { path, diagnostics: [diagnostic], status: "ready", fresh: true, generation: 1 }
const page = { session: "one", generation: 1, total: 1, checked: 1, skipped: 0, scanning: false, more: false, truncated: false, reasons: {}, servers: 1, files: [row] }
const connection = { root: "/worktree", id: "one", rpc: async () => undefined, documents: new Map<string, number>() }

test("a late implicit-any error cannot replace the corrected buffer's diagnostics", () => {
  const session = { ...connection, documents: new Map<string, number>() }
  const counts: number[] = []
  const initial = useProjectDiagnostics.getState()
  const cancel = observeDocument(session, path, "const SPLASH_REMOVE_MS  1_000", false, () => {})
  const broken = session.documents.get(path)
  cancel()
  const stop = observeDocument(session, path, "const SPLASH_REMOVE_MS = 1_000", false, items => counts.push(items.length))
  const fixed = session.documents.get(path)
  try {
    expect(fixed).not.toBe(broken)
    const publish = (generation: number, documentVersion: number | undefined) => {
      const diagnostics = documentVersion === broken ? [{ ...diagnostic, code: "7005" }] : []
      const files = [{ ...row, generation, documentVersion, diagnostics }]
      useProjectDiagnostics.setState(mergePage(useProjectDiagnostics.getState(), { ...page, generation, files }, session), true)
    }
    publish(1, broken)
    publish(2, fixed)
    publish(3, broken)
    expect(counts).toEqual([0])
  } finally {
    stop()
    useProjectDiagnostics.setState(initial, true)
  }
})

test("unopened problems are scoped to the reporting path and counted on ancestors", () => {
  const files = [row, { ...row, path: "../other.ts" }, { ...row, path: ".env" }]
  const state = mergePage({ rows: new Map() }, { ...page, files }, connection)
  const problems = projectProblems(state.rows, new Map())
  expect(problems).toEqual([{ ...diagnostic, path }])
  const counts = problemCounts(problems)
  for (const name of [path, "lib/nested", "lib"]) expect(counts.get(name)).toEqual({ errors: 1, warnings: 0 })
  expect(projectProblems(state.rows, new Map([[path, []]]))).toEqual([])
  expect(() => mergePage(state, { ...page, session: "other" }, connection)).toThrow("Expired")
  const removed = mergePage(state, { ...page, generation: 2, files: [{ ...row, generation: 2, status: "deleted", diagnostics: [] }] }, connection)
  expect(removed.rows.size).toBe(0)
})

test("project notifications resume by generation and closing drops the worktree cache", async () => {
  let wake: (() => void) | undefined
  const cursors: number[] = []
  const rpc: NonNullable<Host["fcgLspWorkspace"]> = async (_root, input, notify) => {
    if (input.action === "open") {
      wake = notify
      return { ...page, generation: 0, files: [] }
    }
    if (input.action === "read") {
      cursors.push(input.since)
      return input.since === 0 ? page : { ...page, generation: 2, files: [{ ...row, generation: 2, diagnostics: [] }] }
    }
  }
  const close = startProjectDiagnostics(connection.root, rpc)
  try {
    await Bun.sleep(80)
    expect(useProjectDiagnostics.getState().rows.get(path)?.diagnostics).toHaveLength(1)
    wake?.()
    await Bun.sleep(80)
    expect(cursors).toEqual([0, 1])
    expect(useProjectDiagnostics.getState().rows.get(path)?.diagnostics).toHaveLength(0)
  } finally {
    close?.()
  }
  expect(useProjectDiagnostics.getState().rows.size).toBe(0)
})

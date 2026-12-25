import { create } from "zustand"
import { z } from "zod"
import { getHost, toHostError } from "../host"
import type { FcgLspDiagnostic, Host } from "../host/types"
import { isSensitiveIdePath, sanitizeIdePath } from "./ide"
import { logIde } from "./ideLogs"

const diagnostic = z.object({
  path: z.string(),
  line: z.number().int().positive(),
  col: z.number().int().positive(),
  end_line: z.number().int().positive(),
  end_col: z.number().int().positive(),
  severity: z.string(),
  source: z.string().nullish(),
  code: z.union([z.string(), z.number()]).nullish(),
  message: z.string(),
}).transform(({ code, source, ...item }) => ({
  ...item,
  ...(source == null ? {} : { source }),
  ...(code == null ? {} : { code: code.toString() }),
}))

const diagnosticsSchema = z.array(diagnostic).max(150)

export function parseDiagnostics(value: unknown, path: string): readonly FcgLspDiagnostic[] {
  const parsed = diagnosticsSchema.safeParse(value)
  if (!parsed.success) throw new Error("FCG returned invalid diagnostics.")
  return parsed.data.map((item) => ({ ...item, path }))
}

const natural = z.number().int().nonnegative()
const rowSchema = z.object({
  path: z.string(),
  documentVersion: natural.nullish(),
  generation: natural,
  status: z.string().max(80),
  fresh: z.boolean(),
  diagnostics: diagnosticsSchema,
})
const pageSchema = z.object({
  session: z.string().min(1),
  generation: natural,
  more: z.boolean(),
  total: natural,
  checked: natural,
  skipped: natural,
  servers: natural,
  reasons: z.record(z.string(), z.string()),
  scanning: z.boolean(),
  truncated: z.boolean(),
  files: z.array(rowSchema).max(500),
})

type Row = z.infer<typeof rowSchema>
type Page = z.infer<typeof pageSchema>
type Call = NonNullable<Host["fcgLspWorkspace"]>
type Session = { root: string; id: string; rpc: Call; documents: Map<string, number> }
interface ProjectDiagnostics {
  connection?: Session
  page?: Omit<Page, "files">
  rows: ReadonlyMap<string, Row>
}

const empty: ProjectDiagnostics = { rows: new Map() }
export const useProjectDiagnostics = create<ProjectDiagnostics>(() => empty)

export function mergePage(state: ProjectDiagnostics, data: unknown, connection: Session): ProjectDiagnostics {
  const { files, ...page } = pageSchema.parse(data)
  if (page.session !== connection.id || page.generation < (state.page?.generation ?? 0)) throw new Error("Expired diagnostics session")
  if (!files.length) return { connection, page, rows: state.rows }
  const rows = new Map(state.rows)
  for (const row of files) {
    const path = sanitizeIdePath(row.path)
    if (!path || path !== row.path || isSensitiveIdePath(path)) continue
    if (row.status === "deleted") rows.delete(path)
    else rows.set(path, { ...row, diagnostics: row.diagnostics.map((item) => ({ ...item, path })) })
  }
  return { connection, page, rows }
}

let lifecycle = Promise.resolve()
export function startProjectDiagnostics(root: string, rpc = getHost().fcgLspWorkspace): (() => void) | undefined {
  if (!rpc) return
  let live = true
  let session: Session | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let reading = false
  let reconnecting = false
  let dirty = false
  const wake = (): void => {
    if (!live || reconnecting) return
    dirty = true
    if (reading || !session) return
    clearTimeout(timer)
    timer = setTimeout(() => void read(), 25)
  }
  const read = async (): Promise<void> => {
    if (!live || reading || !session) return
    reading = true
    try {
      do {
        dirty = false
        const state = useProjectDiagnostics.getState()
        const since = state.page?.generation ?? 0
        const result = await rpc(root, { action: "read", session: session.id, since })
        if (!live) return
        const next = mergePage(state, result, session)
        if (next.page?.more && next.page.generation <= since) throw new Error("Invalid diagnostics cursor")
        useProjectDiagnostics.setState(next, true)
        dirty ||= next.page?.more === true
      } while (dirty && live)
    } catch (cause) {
      if (!live) return
      logIde("lsp", "warn", "workspace", toHostError(cause).code)
      useProjectDiagnostics.setState(empty, true)
      reconnecting = true
      timer = setTimeout(() => {
        lifecycle = lifecycle.then(open)
      }, 2000)
      return
    } finally {
      reading = false
    }
    // Also keeps the supervised worker alive and recovers missed notifications.
    if (live) timer = setTimeout(() => void read(), 15000)
  }
  const open = async (): Promise<void> => {
    if (!live) return
    try {
      const result = await rpc(root, { action: "open" }, wake)
      const { session: id } = pageSchema.parse(result)
      session = { root, id, rpc, documents: new Map() }
      if (!live) return
      reconnecting = false
      useProjectDiagnostics.setState(mergePage(empty, result, session), true)
      wake()
    } catch (cause) {
      if (live) logIde("lsp", "info", "workspace", `Using file diagnostics (${toHostError(cause).code})`)
    }
  }
  lifecycle = lifecycle.then(open)
  return () => {
    live = false
    clearTimeout(timer)
    useProjectDiagnostics.setState(empty, true)
    lifecycle = lifecycle.then(async () => {
      if (!session) return
      try {
        await rpc(root, { action: "close", session: session.id })
      } catch (cause) {
        logIde("lsp", "warn", "workspace", toHostError(cause).code)
      }
    })
  }
}

let documentVersion = 0
export function observeDocument(session: Session, path: string, text: string, fromDisk: boolean, report: (items: readonly FcgLspDiagnostic[], error?: string) => void): () => void {
  const action = session.documents.has(path) ? "didChange" : "didOpen"
  const version = ++documentVersion
  session.documents.set(path, version)
  let live = true
  let last: Row | undefined
  const unsubscribe = useProjectDiagnostics.subscribe((state) => {
    if (session !== state.connection) return
    const row = state.rows.get(path)
    if (!row || row === last || row.documentVersion !== session.documents.get(path) || row.status === "pending") return
    last = row
    const error = row.status === "ready" || row.status === "partial" ? undefined
      : row.status === "LSP_SERVER_NOT_FOUND" ? "Missing language server for this file."
      : row.status === "LSP_WORKSPACE_UNTRUSTED" ? "This language server requires a trusted workspace."
      : row.status === "timeout" ? "The language server did not respond." : "Unable to check this file."
    report(row.diagnostics, error)
  })
  void session.rpc(session.root, { action, session: session.id, documentVersion: version, path, text, fromDisk }).catch((cause: unknown) => {
    if (live) report([], toHostError(cause).message)
  })
  return () => { live = false; unsubscribe() }
}

export function documentEvent(root: string | undefined, path: string, action: "didSave" | "didClose"): void {
  const session = useProjectDiagnostics.getState().connection
  if (!session || root !== session.root || !session.documents.has(path)) return
  const version = ++documentVersion
  if (action === "didClose") session.documents.delete(path)
  else session.documents.set(path, version)
  void session.rpc(root, { action, path, session: session.id, documentVersion: version })
    .catch((cause: unknown) => logIde("lsp", "warn", action, toHostError(cause).code))
}

export function describeCoverage(page: Page | Omit<Page, "files">): string {
  const missing: string[] = []
  const restricted: string[] = []
  const other: string[] = []
  for (const [lang, reason] of Object.entries(page.reasons)) {
    if (reason === "LSP_SERVER_NOT_FOUND") missing.push(lang)
    else if (reason === "LSP_WORKSPACE_UNTRUSTED") restricted.push(lang)
    else other.push(lang)
  }
  return [
    page.skipped ? `${page.skipped} unchecked` : "",
    page.truncated ? "Partial scan" : "",
    missing.length ? `Missing servers for ${missing.join(", ")}` : "",
    restricted.length ? `Workspace trust required for ${restricted.join(", ")}` : "",
    other.length ? `Unavailable for ${other.join(", ")}` : "",
  ].filter(Boolean).join(" · ")
}

export function refreshProjectDiagnostics(root: string | undefined): void {
  const session = useProjectDiagnostics.getState().connection
  if (!session || session.root !== root) return
  void session.rpc(root, { action: "refresh", session: session.id })
    .catch((cause: unknown) => logIde("lsp", "warn", "refresh", toHostError(cause).code))
}

export function projectProblems(rows: ProjectDiagnostics["rows"], buffers: ReadonlyMap<string, readonly FcgLspDiagnostic[]>): FcgLspDiagnostic[] {
  const problems: FcgLspDiagnostic[] = []
  for (const [path, row] of rows) {
    if (!buffers.has(path)) problems.push(...row.diagnostics)
  }
  for (const items of buffers.values()) problems.push(...items)
  return problems.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.col - b.col)
}

export function problemCounts(items: readonly FcgLspDiagnostic[]) {
  const counts = new Map<string, { errors: number; warnings: number }>()
  for (const item of items) {
    const severity = item.severity.toLowerCase()
    if (severity !== "error" && severity !== "warning") continue
    let path = item.path
    while (path) {
      const entry = counts.get(path) ?? { errors: 0, warnings: 0 }
      if (severity === "error") entry.errors++
      else entry.warnings++
      counts.set(path, entry)
      path = path.slice(0, Math.max(0, path.lastIndexOf("/")))
    }
  }
  return counts
}

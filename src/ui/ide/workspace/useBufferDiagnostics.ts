import { useEffect, useMemo, type RefObject } from "react"
import { documentEvent, observeDocument, parseDiagnostics, useProjectDiagnostics } from "../../../app/workspaceDiagnostics"
import { logIde } from "../../../app/ideLogs"
import { useApp } from "../../../app/store"
import { getHost, toHostError } from "../../../host"
import type { FcgLspDiagnostic, Host } from "../../../host/types"
import { basename } from "../../../lib/format"
import { sanitizeLspText, type CodeEditor } from "../../inspector/codeEditor"
import { isIdeMarkdownPath } from "./shared"

export interface BufferDiagnostics {
  readonly key: string
  readonly items: readonly FcgLspDiagnostic[]
  readonly pending?: boolean
  readonly error?: string
}

export { parseDiagnostics }

export function useBufferDiagnostics(
  { key, path }: { readonly key: string; readonly path: string },
  root: string | undefined,
  text: string | undefined,
  truncated: boolean,
  editor: RefObject<CodeEditor | undefined>,
  report: (result: BufferDiagnostics) => void,
  diskText?: string,
): void {
  const enabled = useApp((state) => state.prefs.fcg !== false)
  const session = useProjectDiagnostics((state) => diskText !== undefined && !truncated && state.connection?.root === root ? state.connection : undefined)
  useEffect(() => {
    if (session) return () => documentEvent(root, path, "didClose")
  }, [session, root, path])
  const schedule = useMemo(createBufferDiagnostics, [])
  useEffect(() => {
    if (text === undefined || isIdeMarkdownPath(path)) return
    return schedule({ key, path, root, text, truncated, editor: editor.current, fromDisk: diskText === text, enabled, fetch: getHost().fcgLspDiagnostics, session, report })
  }, [key, path, root, text, truncated, editor, enabled, report, schedule, session, diskText])
}

interface DiagnosticSnapshot {
  readonly fromDisk?: boolean
  readonly session?: Parameters<typeof observeDocument>[0]
  readonly key: string
  readonly path: string
  readonly root: string | undefined
  readonly text: string
  readonly truncated: boolean
  readonly editor: Pick<CodeEditor, "syntaxDiagnostics"> | undefined
  readonly enabled: boolean
  readonly fetch: Host["fcgLspDiagnostics"]
  readonly report: (result: BufferDiagnostics) => void
}

const SYNTAX_DELAY_MS = 30
const LSP_DELAY_MS = 60
const TYPESCRIPT_SETTLE_MS = 120
const FCG_PUSH_TIMEOUT_MS = 1800
const RETRY_DELAY_MS = 750

export function createBufferDiagnostics() {
  let checkedKey: string | undefined
  let syntaxErrorKey: string | undefined
  let lastFailure: string | undefined
  let inFlight: Promise<void> | undefined
  return ({ key, path, root, text, truncated, editor, enabled, fetch, session, fromDisk, report }: DiagnosticSnapshot) => {
    let live = true
    let unsubscribe: (() => void) | undefined
    let local: readonly FcgLspDiagnostic[] = []
    let retriedStartup = false
    const check = async (attempt: number): Promise<void> => {
      if (!root || !fetch) return
      try {
        const started = performance.now()
        const value = await fetch({ root, path, limit: 150, ...(truncated ? {} : { text }) })
        if (!live) return
        const items = parseDiagnostics(value, path)
        // TypeScript publishes syntax before semantics. Even a fast first reply can
        // still contain errors from the previous text. Re-read the same snapshot.
        const typescriptServer = /\.[cm]?[jt]sx?$/i.test(path)
        const slow = performance.now() - started >= FCG_PUSH_TIMEOUT_MS
        if (attempt === 0 && (typescriptServer || slow || (checkedKey !== key && items.length === 0))) {
          timer = setTimeout(() => void enqueue(1), typescriptServer ? TYPESCRIPT_SETTLE_MS : RETRY_DELAY_MS)
          return
        }
        // A busy server can keep the old type errors even after the syntax error clears.
        const recovering = syntaxErrorKey === key && local.length === 0 && items.length > 0
        if (typescriptServer && attempt === 1 && (recovering || slow)) {
          timer = setTimeout(() => void enqueue(2), RETRY_DELAY_MS)
          return
        }
        checkedKey = key
        if (local.length === 0) syntaxErrorKey = undefined
        lastFailure = undefined
        report({ key, items: items.length > 0 ? items : local })
      } catch (cause) {
        if (!live) return
        const failure = toHostError(cause)
        if (!retriedStartup && failure.code === "LSP_SERVER_STILL_LOADING") {
          retriedStartup = true
          timer = setTimeout(() => void enqueue(0), RETRY_DELAY_MS)
          return
        }
        const message = sanitizeLspText(failure.message, 240)
        if (lastFailure !== message) logIde("lsp", "warn", "diagnostics", `${basename(path)} - ${failure.code}`)
        lastFailure = message
        report({ key, items: local, error: message || "FCG diagnostics failed." })
      }
    }
    // The host serializes requests per workspace. Only the latest edit should
    // reach that queue while the server is still handling a previous edit.
    const enqueue = async (attempt: number): Promise<void> => {
      if (inFlight) await inFlight
      if (!live) return
      inFlight = check(attempt)
      await inFlight
      inFlight = undefined
    }
    const syntax = async (): Promise<void> => {
      if (!truncated && editor) {
        try {
          local = await editor.syntaxDiagnostics()
        } catch {
          if (live) logIde("editor", "warn", "syntax", "Could not load the editor's syntax parser.")
        }
      }
      if (!live) return
      if (!enabled || !root || (!fetch && !session)) {
        const error = !enabled ? "FCG is disabled." : !root ? "FCG requires a local workspace." : "FCG diagnostics are unavailable in this host."
        report({ key, items: local, error })
        return
      }
      if (local.length > 0) syntaxErrorKey = key
      report({ key, items: local, pending: true })
      timer = setTimeout(() => {
        if (!session) return void enqueue(0)
        unsubscribe = observeDocument(session, path, text, fromDisk === true, (items, error) => {
          if (live) report({ key, items: items.length ? items : local, error })
        })
      }, LSP_DELAY_MS)
    }
    let timer = setTimeout(() => void syntax(), SYNTAX_DELAY_MS)
    return () => {
      live = false
      unsubscribe?.()
      clearTimeout(timer)
    }
  }
}

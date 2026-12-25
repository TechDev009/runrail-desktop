import { useEffect, useRef, type RefObject } from "react"
import { z } from "zod"
import { logIde } from "../../../app/ideLogs"
import { useApp } from "../../../app/store"
import { getHost, toHostError } from "../../../host"
import type { FcgLspDiagnostic } from "../../../host/types"
import { basename } from "../../../lib/format"
import { sanitizeLspText, type CodeEditor } from "../../inspector/codeEditor"
import { isIdeMarkdownPath } from "./shared"

export interface BufferDiagnostics {
  readonly key: string
  readonly items: readonly FcgLspDiagnostic[]
  readonly pending?: boolean
  readonly error?: string
}

const diagnosticsSchema = z.array(z.object({
  path: z.string(),
  line: z.number().int().positive(),
  col: z.number().int().positive(),
  end_line: z.number().int().positive(),
  end_col: z.number().int().positive(),
  severity: z.string(),
  source: z.string().nullish(),
  code: z.union([z.string(), z.number()]).nullish(),
  message: z.string(),
})).max(150)

export function parseDiagnostics(value: unknown, path: string): readonly FcgLspDiagnostic[] {
  const parsed = diagnosticsSchema.safeParse(value)
  if (!parsed.success) throw new Error("FCG returned invalid diagnostics.")
  return parsed.data.map(({ code, source, ...item }) => ({
    ...item, path,
    ...(source == null ? {} : { source }),
    ...(code == null ? {} : { code: code.toString() }),
  }))
}

export function useBufferDiagnostics(
  { key, path }: { readonly key: string; readonly path: string },
  root: string | undefined,
  text: string | undefined,
  truncated: boolean,
  editor: RefObject<CodeEditor | undefined>,
  report: (result: BufferDiagnostics) => void,
): void {
  const enabled = useApp((state) => state.prefs.fcg !== false)
  const checked = useRef(false)
  const lastFailure = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (text === undefined || isIdeMarkdownPath(path)) return
    let live = true
    const check = async (retry = false): Promise<void> => {
      let local: readonly FcgLspDiagnostic[] = []
      if (!truncated && editor.current) {
        try {
          local = await editor.current.syntaxDiagnostics()
        } catch {
          if (live) logIde("editor", "warn", "syntax", "Could not load the editor's syntax parser.")
        }
      }
      if (!live) return
      const fetch = getHost().fcgLspDiagnostics
      if (!enabled || !root || !fetch) {
        const error = !enabled ? "FCG is disabled." : !root ? "FCG requires a local workspace." : "FCG diagnostics are unavailable in this host."
        report({ key, items: local, error })
        return
      }
      report({ key, items: local, pending: true })
      try {
        const started = performance.now()
        const value = await fetch({ root, path, limit: 150, ...(truncated ? {} : { text }) })
        if (!live) return
        const items = parseDiagnostics(value, path)
        // FCG's push diagnostics can return the cache after a 1.8s wait, with no freshness flag.
        const slow = performance.now() - started >= 1800
        if (!retry && (slow || (!checked.current && items.length === 0))) {
          timer = window.setTimeout(() => void check(true), 750)
          return
        }
        checked.current = true
        lastFailure.current = undefined
        report({ key, items: items.length > 0 ? items : local })
      } catch (cause) {
        if (!live) return
        const failure = toHostError(cause)
        const message = sanitizeLspText(failure.message, 240)
        if (lastFailure.current !== message) logIde("lsp", "warn", "diagnostics", `${basename(path)} - ${failure.code}`)
        lastFailure.current = message
        report({ key, items: local, error: message || "FCG diagnostics failed." })
      }
    }
    let timer = window.setTimeout(() => void check(), 220)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, path, root, text, truncated, editor, enabled, report])
}

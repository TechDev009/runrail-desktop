import { type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete"
import { ensureSyntaxTree } from "@codemirror/language"
import { EditorState, StateEffect, StateField, type Extension, type Range } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, hoverTooltip, keymap, showTooltip, type Tooltip, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import { symbolAtPosition } from "../../../app/fcg"
import { getHost } from "../../../host"
import type { FcgLspDiagnostic, FcgLspSignatureHelp } from "../../../host/types"

const UNSAFE_LSP_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

export function sanitizeLspText(raw: string | undefined, maxLen = 1200): string {
  if (raw === undefined) return ""
  const clean = raw.replace(UNSAFE_LSP_TEXT, "").trim()
  return clean.length > maxLen ? `${clean.slice(0, maxLen)}…` : clean
}

interface DiagnosticEntry {
  readonly from: number
  readonly to: number
  readonly severity: "error" | "warning" | "info"
  readonly message: string
  readonly source?: string
  readonly code?: string
}

export const setDiagnosticsEffect = StateEffect.define<readonly FcgLspDiagnostic[]>()

export function syntaxDiagnostics(state: EditorState, path: string): readonly FcgLspDiagnostic[] {
  if (!/\.(?:html?|css|json|[cm]?[jt]sx?|py|rs|go)$/i.test(path)) return []
  const tree = ensureSyntaxTree(state, state.doc.length, 15)
  if (!tree) return []
  const items: FcgLspDiagnostic[] = []
  tree.iterate({
    enter(node) {
      if (items.length >= 150) return false
      const mismatched = node.name === "MismatchedCloseTag"
      if (!mismatched && !node.type.isError) return
      const start = state.doc.lineAt(node.from)
      const end = state.doc.lineAt(node.to)
      const message = mismatched ? "Mismatched closing tag." : node.from === node.to ? "Incomplete syntax here." : "Unexpected syntax."
      items.push({
        path, severity: "error", source: "CodeMirror", message,
        line: start.number, col: node.from - start.from + 1,
        end_line: end.number, end_col: node.to - end.from + 1,
      })
      return false
    },
  })
  return items
}

function normalizeSeverity(raw: string): "error" | "warning" | "info" {
  const lower = raw.toLowerCase()
  if (lower === "error") return "error"
  if (lower === "warning" || lower === "warn") return "warning"
  return "info"
}

const DIAG_MARK_ERROR = Decoration.mark({ class: "cm-diag-error" })
const DIAG_MARK_WARN = Decoration.mark({ class: "cm-diag-warning" })
const DIAG_MARK_INFO = Decoration.mark({ class: "cm-diag-info" })

/** Clamps an LSP diagnostic's 1-based line/col coordinates safely into the current CodeMirror document. */
function buildDiagnosticEntries(state: EditorState, rawItems: readonly FcgLspDiagnostic[]): readonly DiagnosticEntry[] {
  const doc = state.doc
  if (doc.lines === 0 || doc.length === 0) return []
  const entries: DiagnosticEntry[] = []
  for (const item of rawItems.slice(0, 200)) {
    if (!Number.isFinite(item.line) || item.line < 1) continue
    const startLineNo = Math.min(Math.trunc(item.line), doc.lines)
    const startLine = doc.line(startLineNo)
    const startColOffset = Number.isFinite(item.col) && item.col >= 1 ? Math.min(Math.trunc(item.col) - 1, startLine.length) : 0
    let from = Math.min(startLine.from + startColOffset, doc.length)

    let to = from
    if (Number.isFinite(item.end_line) && item.end_line >= startLineNo) {
      const endLineNo = Math.min(Math.trunc(item.end_line), doc.lines)
      const endLine = doc.line(endLineNo)
      const endColOffset = Number.isFinite(item.end_col) && item.end_col >= 1 ? Math.min(Math.trunc(item.end_col) - 1, endLine.length) : endLine.length
      to = Math.min(endLine.from + endColOffset, doc.length)
    }
    // Ensure at least 1 character is underlined if the LSP reported a zero-width span.
    if (to <= from) to = Math.min(startLine.to, from + 1)
    if (to <= from && from > startLine.from) from -= 1
    if (to <= from) continue

    const message = sanitizeLspText(item.message, 400)
    if (message.length === 0) continue
    entries.push({
      from,
      to,
      severity: normalizeSeverity(item.severity),
      message,
      ...(item.source === undefined ? {} : { source: sanitizeLspText(item.source, 64) }),
      ...(item.code === undefined ? {} : { code: sanitizeLspText(item.code, 64) }),
    })
  }
  return entries
}

export const diagnosticsField = StateField.define<{ readonly entries: readonly DiagnosticEntry[]; readonly decorations: DecorationSet }>({
  create: () => ({ entries: [], decorations: Decoration.none }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setDiagnosticsEffect)) {
        const entries = buildDiagnosticEntries(tr.state, effect.value)
        const marks: Range<Decoration>[] = entries.map((entry) => {
          const mark = entry.severity === "error" ? DIAG_MARK_ERROR : entry.severity === "warning" ? DIAG_MARK_WARN : DIAG_MARK_INFO
          return mark.range(entry.from, entry.to)
        })
        return { entries, decorations: Decoration.set(marks, true) }
      }
    }
    if (tr.docChanged && value.entries.length > 0) {
      const decorations = value.decorations.map(tr.changes)
      const entries = value.entries
        .map((entry) => ({
          ...entry,
          from: tr.changes.mapPos(entry.from, 1),
          to: tr.changes.mapPos(entry.to, -1),
        }))
        .filter((entry) => entry.to > entry.from)
      return { entries, decorations }
    }
    return value
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.decorations),
})

export function diagnosticsHoverExtension(): Extension {
  return hoverTooltip((view, pos) => {
    const entries = view.state.field(diagnosticsField).entries
    const matching = entries.filter((entry) => pos >= entry.from && pos <= entry.to)
    if (matching.length === 0) return null
    const first = matching[0]
    if (first === undefined) return null
    return {
      pos: first.from,
      end: first.to,
      above: true,
      create() {
        const dom = document.createElement("div")
        dom.className = "cm-fcg-hover cm-diag-tooltip"
        for (const item of matching.slice(0, 5)) {
          const row = document.createElement("div")
          row.className = `cm-diag-tooltip-row is-${item.severity}`
          const meta = [item.source, item.code].filter((part): part is string => part !== undefined && part.length > 0).join(" ")
          row.textContent = meta.length > 0 ? `[${meta}] ${item.message}` : item.message
          dom.appendChild(row)
        }
        return { dom }
      },
    }
  }, { hoverTime: 220 })
}

export function fcgLspHoverExtension(root: string, path: string): Extension {
  return hoverTooltip(async (view, pos) => {
    const host = getHost()
    if (host.fcgLspHover === undefined) return null
    const lineInfo = view.state.doc.lineAt(pos)
    const col = pos - lineInfo.from
    if (symbolAtPosition(lineInfo.text, col) === null) return null
    try {
      const hover = await host.fcgLspHover({ root, path, line: lineInfo.number, col: col + 1 })
      const contents = sanitizeLspText(hover?.contents, 1200)
      if (!contents) return null
      return {
        pos,
        above: true,
        create() {
          const dom = document.createElement("div")
          dom.className = "cm-fcg-hover"
          dom.textContent = contents
          return { dom }
        },
      }
    } catch {
      return null
    }
  }, { hoverTime: 350 })
}

function mapLspCompletionType(kind: string): string {
  switch (kind) {
    case "method":
      return "method"
    case "function":
    case "constructor":
      return "function"
    case "class":
    case "struct":
      return "class"
    case "interface":
    case "type_param":
      return "interface"
    case "enum":
    case "enum_member":
      return "enum"
    case "variable":
      return "variable"
    case "constant":
    case "value":
      return "constant"
    case "property":
    case "field":
      return "property"
    case "keyword":
      return "keyword"
    case "module":
      return "namespace"
    default:
      return "text"
  }
}

export function fcgLspCompletionSource(root: string, path: string) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const host = getHost()
    const fetchCompletion = host.fcgLspCompletion
    if (fetchCompletion === undefined) return null

    const word = context.matchBefore(/[\w$]+/)
    const triggerChar = context.matchBefore(/[.:]$/)
    if (!context.explicit && word === null && triggerChar === null) return null

    const lineInfo = context.state.doc.lineAt(context.pos)
    const col = context.pos - lineInfo.from + 1
    try {
      const rawItems = await fetchCompletion({
        root,
        path,
        line: lineInfo.number,
        col,
        limit: 60,
        text: context.state.sliceDoc(),
      })
      if (context.aborted || !Array.isArray(rawItems) || rawItems.length === 0) return null
      const options: Completion[] = rawItems.map((item, idx) => {
        const label = sanitizeLspText(item.label, 120)
        const detail = item.detail ? sanitizeLspText(item.detail, 120) : undefined
        const info = item.documentation ? sanitizeLspText(item.documentation, 600) : undefined
        const apply = item.insert_text ? sanitizeLspText(item.insert_text, 240) : undefined
        return {
          label,
          type: mapLspCompletionType(item.kind),
          ...(detail ? { detail } : {}),
          ...(info ? { info } : {}),
          ...(apply ? { apply } : {}),
          boost: Math.max(-20, 40 - idx),
        }
      })
      return {
        from: word ? word.from : context.pos,
        options,
        validFor: /^[\w$]*$/,
      }
    } catch {
      return null
    }
  }
}

const setSignatureTooltipEffect = StateEffect.define<Tooltip | null>()

const signatureTooltipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setSignatureTooltipEffect)) return effect.value
    }
    if (tr.docChanged && value !== null) {
      return { ...value, pos: tr.changes.mapPos(value.pos) }
    }
    return value
  },
  provide: (field) => showTooltip.from(field),
})

function isInsideCallParens(state: EditorState, pos: number): boolean {
  const scanStart = Math.max(0, pos - 300)
  const slice = state.sliceDoc(scanStart, pos)
  let depth = 0
  for (let i = slice.length - 1; i >= 0; i--) {
    const ch = slice[i]
    if (ch === ")") depth++
    else if (ch === "(") {
      if (depth === 0) return true
      depth--
    } else if (ch === ";" || ch === "{" || ch === "}") {
      return false
    }
  }
  return false
}

function renderSignatureTooltipDom(help: FcgLspSignatureHelp): HTMLElement {
  const dom = document.createElement("div")
  dom.className = "cm-sig-tooltip"
  const sig = help.signatures[help.active_signature] ?? help.signatures[0]
  if (sig === undefined) return dom

  const labelEl = document.createElement("div")
  labelEl.className = "cm-sig-label"
  const activeParam = sig.parameters?.[help.active_parameter]
  const activeLabel = activeParam?.label
  if (activeLabel && sig.label.includes(activeLabel)) {
    const idx = sig.label.indexOf(activeLabel)
    labelEl.append(document.createTextNode(sig.label.slice(0, idx)))
    const strong = document.createElement("strong")
    strong.className = "cm-sig-active-param"
    strong.textContent = activeLabel
    labelEl.append(strong)
    labelEl.append(document.createTextNode(sig.label.slice(idx + activeLabel.length)))
  } else {
    labelEl.textContent = sig.label
  }
  dom.append(labelEl)

  const docText = sanitizeLspText(activeParam?.documentation ?? sig.documentation, 240)
  if (docText.length > 0) {
    const docEl = document.createElement("div")
    docEl.className = "cm-sig-doc"
    docEl.textContent = docText
    dom.append(docEl)
  }
  return dom
}

export function fcgLspSignatureHelpExtension(root: string, path: string): Extension {
  const plugin = ViewPlugin.fromClass(
    class {
      private timer: number | undefined
      private seq = 0

      update(update: ViewUpdate): void {
        if (!update.docChanged && !update.selectionSet) return
        if (this.timer !== undefined) {
          window.clearTimeout(this.timer)
          this.timer = undefined
        }
        const sel = update.state.selection.main
        if (!sel.empty || !isInsideCallParens(update.state, sel.head)) {
          this.seq++
          if (update.state.field(signatureTooltipField) !== null) {
            queueMicrotask(() => {
              update.view.dispatch({ effects: setSignatureTooltipEffect.of(null) })
            })
          }
          return
        }
        const seq = ++this.seq
        const head = sel.head
        this.timer = window.setTimeout(() => {
          const host = getHost()
          const fetchSig = host.fcgLspSignatureHelp
          if (fetchSig === undefined) return
          const lineInfo = update.view.state.doc.lineAt(head)
          void fetchSig({
            root,
            path,
            line: lineInfo.number,
            col: head - lineInfo.from + 1,
            text: update.view.state.sliceDoc(),
          })
            .then((help) => {
              if (this.seq !== seq) return
              if (help === null || !Array.isArray(help.signatures) || help.signatures.length === 0) {
                if (update.view.state.field(signatureTooltipField) !== null) {
                  update.view.dispatch({ effects: setSignatureTooltipEffect.of(null) })
                }
                return
              }
              const clampedPos = Math.min(head, update.view.state.doc.length)
              update.view.dispatch({
                effects: setSignatureTooltipEffect.of({
                  pos: clampedPos,
                  above: true,
                  strictSide: true,
                  create: () => ({ dom: renderSignatureTooltipDom(help) }),
                }),
              })
            })
            .catch(() => {
              if (this.seq === seq && update.view.state.field(signatureTooltipField) !== null) {
                update.view.dispatch({ effects: setSignatureTooltipEffect.of(null) })
              }
            })
        }, 140)
      }

      destroy(): void {
        this.seq++
        if (this.timer !== undefined) window.clearTimeout(this.timer)
      }
    },
  )
  return [
    signatureTooltipField,
    plugin,
    keymap.of([
      {
        key: "Escape",
        run: (view) => {
          if (view.state.field(signatureTooltipField) === null) return false
          view.dispatch({ effects: setSignatureTooltipEffect.of(null) })
          return true
        },
      },
    ]),
  ]
}

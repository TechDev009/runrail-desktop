import { autocompletion, closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands"
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language"
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search"
import { Compartment, EditorState, StateEffect, StateField, type Extension, type Range } from "@codemirror/state"
import { Decoration, type DecorationSet, drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, hoverTooltip, keymap, lineNumbers } from "@codemirror/view"
import { tags as t } from "@lezer/highlight"
import { symbolAtPosition } from "../../app/fcg"
import { getHost } from "../../host"
import type { FcgLspDiagnostic } from "../../host/types"

/**
 * The Files pane's and IDE's editor (CodeMirror 6). Loaded only when a file is edited, with
 * its language loaded after it. Colors come from the app's own syntax tokens, so it follows the
 * theme. A file's line endings are kept: one written with CRLF is saved with CRLF.
 */

export interface CursorSelectionInfo {
  readonly line: number
  readonly col: number
  readonly endLine: number
  readonly symbol: string | null
}

export interface CodeEditor {
  /** The text as it would be saved. */
  text(): string
  /** Replaces the text, as after reloading the file; the undo history starts over. */
  reset(text: string): void
  /** Scrolls to a 1-based line number and places the cursor at its start. */
  scrollToLine(line: number): void
  /** Updates inline FCG LSP diagnostic underlines and hover tooltips for this buffer. */
  setDiagnostics(items: readonly FcgLspDiagnostic[]): void
  /** Returns current 1-based cursor/selection range and identifier under cursor. */
  getSelectionInfo(): CursorSelectionInfo
  focus(): void
  destroy(): void
}

export interface CodeEditorOptions {
  readonly parent: HTMLElement
  readonly text: string
  readonly path: string
  /** Workspace root enables FCG LSP hover tooltips when available. */
  readonly workspaceRoot?: string
  readonly onChange: (text: string) => void
  readonly onSave: () => void
  /** Invoked on Cmd-click (macOS) or Ctrl-click over an identifier for Go-to-Definition. */
  readonly onNavigateSymbol?: (symbol: string) => void
  /** Invoked on Cmd-click (macOS) / F12 with 1-based line & col for FCG LSP Go-to-Definition. */
  readonly onNavigateLocation?: (line: number, col: number, symbol: string) => void
  /** Invoked on Shift+F12 for FCG LSP References. */
  readonly onFindReferences?: (line: number, col: number, symbol: string) => void
  /** Invoked on F2 for FCG LSP Rename preview. */
  readonly onRenameSymbol?: (line: number, col: number, symbol: string) => void
  /** Invoked whenever the primary cursor moves (1-based line & col). */
  readonly onCursorChange?: (line: number, col: number) => void
}

/** Strips hidden bidi controls and C0 controls (except newline/tab) from untrusted LSP payloads. */
const UNSAFE_LSP_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

export function sanitizeLspText(raw: string | undefined, maxLen = 1200): string {
  if (raw === undefined) return ""
  return raw.replace(UNSAFE_LSP_TEXT, "").trim().slice(0, maxLen)
}

interface DiagnosticEntry {
  readonly from: number
  readonly to: number
  readonly severity: "error" | "warning" | "info"
  readonly message: string
  readonly source?: string
  readonly code?: string
}

const setDiagnosticsEffect = StateEffect.define<readonly FcgLspDiagnostic[]>()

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
    const from = Math.min(startLine.from + startColOffset, doc.length)

    let to = from
    if (Number.isFinite(item.end_line) && item.end_line >= startLineNo) {
      const endLineNo = Math.min(Math.trunc(item.end_line), doc.lines)
      const endLine = doc.line(endLineNo)
      const endColOffset = Number.isFinite(item.end_col) && item.end_col >= 1 ? Math.min(Math.trunc(item.end_col) - 1, endLine.length) : endLine.length
      to = Math.min(endLine.from + endColOffset, doc.length)
    }
    // Ensure at least 1 character is underlined if the LSP reported a zero-width span.
    if (to <= from) to = Math.min(startLine.to, from + 1)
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

const diagnosticsField = StateField.define<{ readonly entries: readonly DiagnosticEntry[]; readonly decorations: DecorationSet }>({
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

function diagnosticsHoverExtension(): Extension {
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

function fcgLspHoverExtension(root: string, path: string): Extension {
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

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--syn-token-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], color: "var(--syn-token-string)" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.className, t.typeName], color: "var(--syn-token-function)" },
  { tag: [t.number, t.bool, t.null, t.atom, t.constant(t.variableName), t.standard(t.variableName)], color: "var(--syn-token-constant)" },
  { tag: [t.propertyName, t.attributeName, t.labelName], color: "var(--syn-token-parameter)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--syn-token-comment)", fontStyle: "italic" },
  { tag: [t.punctuation, t.bracket, t.separator], color: "var(--syn-token-punctuation)" },
  { tag: [t.link, t.url], color: "var(--syn-token-link)", textDecoration: "underline" },
  { tag: t.heading, color: "var(--syn-token-keyword)", fontWeight: "600" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strong, fontWeight: "600" },
  { tag: t.invalid, color: "var(--red)" },
])

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--syn-foreground)", backgroundColor: "transparent", fontSize: "var(--fs-mono)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--text)", padding: "var(--sp-8) 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)" },
  ".cm-gutters": { backgroundColor: "var(--surface)", color: "var(--text-4)", border: "none" },
  ".cm-activeLine": { backgroundColor: "var(--accent-soft)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text-2)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--selection)" },
  ".cm-selectionMatch": { backgroundColor: "var(--accent-soft)" },
  ".cm-searchMatch": { backgroundColor: "var(--amber-soft)", outline: "1px solid var(--amber)" },
  ".cm-panels": { backgroundColor: "var(--surface-2)", color: "var(--text)", borderColor: "var(--border)" },
  ".cm-panel input, .cm-panel button": { fontSize: "var(--fs-sm)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--surface-2)", border: "none", color: "var(--text-3)" },
  ".cm-tooltip": { backgroundColor: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--text)", borderRadius: "var(--radius-sm)", boxShadow: "var(--shadow-2)" },
  ".cm-fcg-hover": { padding: "var(--sp-6) var(--sp-8)", maxWidth: "460px", maxHeight: "220px", overflow: "auto", whiteSpace: "pre-wrap", fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", lineHeight: "1.45" },
  ".cm-diag-error": { textDecoration: "underline wavy var(--red)", textUnderlineOffset: "2px" },
  ".cm-diag-warning": { textDecoration: "underline wavy var(--amber)", textUnderlineOffset: "2px" },
  ".cm-diag-info": { textDecoration: "underline dotted var(--blue)", textUnderlineOffset: "2px" },
  ".cm-diag-tooltip-row": { padding: "2px 0" },
  ".cm-diag-tooltip-row + .cm-diag-tooltip-row": { borderTop: "1px solid var(--border-subtle)", marginTop: "3px", paddingTop: "4px" },
  ".cm-diag-tooltip-row.is-error": { color: "var(--red)" },
  ".cm-diag-tooltip-row.is-warning": { color: "var(--amber)" },
})

/** The language for a file name; nothing for one the editor does not know. */
async function languageFor(path: string): Promise<Extension> {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : ""
  switch (ext) {
    case "ts":
    case "tsx":
    case "mts":
    case "cts":
      return (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: ext === "tsx" })
    case "js":
    case "jsx":
    case "mjs":
    case "cjs":
      return (await import("@codemirror/lang-javascript")).javascript({ jsx: ext === "jsx" })
    case "json":
    case "jsonc":
      return (await import("@codemirror/lang-json")).json()
    case "md":
    case "mdx":
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown()
    case "css":
    case "scss":
      return (await import("@codemirror/lang-css")).css()
    case "html":
    case "htm":
    case "svg":
    case "xml":
      return (await import("@codemirror/lang-html")).html()
    case "py":
      return (await import("@codemirror/lang-python")).python()
    case "rs":
      return (await import("@codemirror/lang-rust")).rust()
    case "yml":
    case "yaml":
      return (await import("@codemirror/lang-yaml")).yaml()
    default:
      return []
  }
}

function readSelectionInfo(view: EditorView): CursorSelectionInfo {
  const sel = view.state.selection.main
  const startLine = view.state.doc.lineAt(sel.from)
  const endLine = view.state.doc.lineAt(sel.to)
  const headLine = view.state.doc.lineAt(sel.head)
  const col = sel.head - headLine.from
  return {
    line: startLine.number,
    col: col + 1,
    endLine: endLine.number,
    symbol: symbolAtPosition(headLine.text, col),
  }
}

export function createCodeEditor(options: CodeEditorOptions): CodeEditor {
  const language = new Compartment()
  const state = (text: string): EditorState =>
    EditorState.create({
      doc: text,
      extensions: [
        EditorState.lineSeparator.of(text.includes("\r\n") ? "\r\n" : "\n"),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightSpecialChars(),
        history(),
        foldGutter(),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTyping: false }),
        highlightActiveLine(),
        highlightSelectionMatches(),
        syntaxHighlighting(highlight),
        diagnosticsField,
        diagnosticsHoverExtension(),
        theme,
        language.of([]),
        ...(options.workspaceRoot === undefined ? [] : [fcgLspHoverExtension(options.workspaceRoot, options.path)]),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => (options.onSave(), true) },
          {
            key: "F12",
            preventDefault: true,
            run: (view) => {
              const info = readSelectionInfo(view)
              if (info.symbol === null) return false
              if (options.onNavigateLocation !== undefined) {
                options.onNavigateLocation(info.line, info.col, info.symbol)
                return true
              }
              if (options.onNavigateSymbol !== undefined) {
                options.onNavigateSymbol(info.symbol)
                return true
              }
              return false
            },
          },
          {
            key: "Shift-F12",
            preventDefault: true,
            run: (view) => {
              if (options.onFindReferences === undefined) return false
              const info = readSelectionInfo(view)
              if (info.symbol === null) return false
              options.onFindReferences(info.line, info.col, info.symbol)
              return true
            },
          },
          {
            key: "F2",
            preventDefault: true,
            run: (view) => {
              if (options.onRenameSymbol === undefined) return false
              const info = readSelectionInfo(view)
              if (info.symbol === null) return false
              options.onRenameSymbol(info.line, info.col, info.symbol)
              return true
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...searchKeymap,
          ...historyKeymap,
          ...foldKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) options.onChange(update.state.sliceDoc())
          if (update.selectionSet && options.onCursorChange !== undefined) {
            const head = update.state.selection.main.head
            const lineInfo = update.state.doc.lineAt(head)
            options.onCursorChange(lineInfo.number, head - lineInfo.from + 1)
          }
        }),
        EditorView.domEventHandlers({
          mousedown: (event, view) => {
            if (options.onNavigateLocation === undefined && options.onNavigateSymbol === undefined) return false
            if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return false
            const pos = view.posAtCoords({ x: event.clientX, y: event.clientY })
            if (pos === null) return false
            const line = view.state.doc.lineAt(pos)
            const col = pos - line.from
            const symbol = symbolAtPosition(line.text, col)
            if (symbol === null) return false
            event.preventDefault()
            if (options.onNavigateLocation !== undefined) options.onNavigateLocation(line.number, col + 1, symbol)
            else options.onNavigateSymbol?.(symbol)
            return true
          },
        }),
      ],
    })
  const view = new EditorView({ state: state(options.text), parent: options.parent })
  let destroyed = false
  const loadLanguage = (): void => {
    void languageFor(options.path).then((extension) => {
      if (!destroyed) view.dispatch({ effects: language.reconfigure(extension) })
    })
  }
  loadLanguage()
  return {
    text: () => view.state.sliceDoc(),
    reset: (text) => {
      if (destroyed) return
      view.setState(state(text))
      loadLanguage()
    },
    scrollToLine: (line) => {
      if (destroyed) return
      const clamped = Math.max(1, Math.min(line, view.state.doc.lines))
      const info = view.state.doc.line(clamped)
      view.dispatch({
        selection: { anchor: info.from },
        effects: EditorView.scrollIntoView(info.from, { y: "center" }),
      })
    },
    setDiagnostics: (items) => {
      if (!destroyed) view.dispatch({ effects: setDiagnosticsEffect.of(items) })
    },
    getSelectionInfo: () => readSelectionInfo(view),
    focus: () => {
      if (!destroyed) view.focus()
    },
    destroy: () => {
      destroyed = true
      view.destroy()
    },
  }
}

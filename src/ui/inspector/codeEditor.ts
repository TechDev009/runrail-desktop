import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from "@codemirror/commands"
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from "@codemirror/language"
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"
import { Compartment, EditorState } from "@codemirror/state"
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers } from "@codemirror/view"
import { symbolAtPosition } from "../../app/fcg"
import type { FcgLspDiagnostic, FcgLspTextEdit } from "../../host/types"
import type { GitDiffHunk, GitLineChangeKind } from "../../lib/diff"
import { activeHunkTooltipField, gitChangesField, gitGutterExtension, gitHunksField, pulseLinesField, setActiveHunkEffect, setGitChangesEffect, setGitHunksEffect, setPulseLinesEffect } from "./editor/gitGutter"
import { languageFor } from "./editor/languages"
import { diagnosticsField, diagnosticsHoverExtension, fcgLspCompletionSource, fcgLspHoverExtension, fcgLspSignatureHelpExtension, setDiagnosticsEffect, syntaxDiagnostics } from "./editor/lspExtensions"
import { highlight, theme } from "./editor/theme"

export { parsePatchChangedLines, parsePatchHunks, type GitDiffHunk, type GitLineChangeKind } from "../../lib/diff"
export { diffBufferLines } from "./editor/gitGutter"
export { sanitizeLspText } from "./editor/lspExtensions"

/**
 * The Files pane's and IDE's editor (CodeMirror 6). Loaded only when a file is edited, with
 * its language loaded after it. Colors come from the app's own syntax tokens, so it follows the
 * theme. A file's line endings are kept: one written with CRLF is saved with CRLF.
 */

export interface CursorSelectionInfo {
  readonly line: number
  readonly col: number
  readonly endLine: number
  readonly endCol: number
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
  syntaxDiagnostics(): Promise<readonly FcgLspDiagnostic[]>
  /** Updates git diff change bars in the editor gutter. */
  setGitChanges(changes: ReadonlyMap<number, GitLineChangeKind>): void
  /** Updates parsed git diff hunks for interactive gutter peek and inline revert. */
  setGitHunks(hunks: readonly GitDiffHunk[]): void
  /** Briefly highlights lines modified by the agent (Follow-the-Agent mode). */
  pulseLines(lines: readonly number[]): void
  /** Applies LSP formatting/refactor text edits in a single undoable transaction. */
  applyTextEdits(edits: readonly FcgLspTextEdit[]): boolean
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
  /** Invoked on Shift+Alt+F to format the current document via LSP. */
  readonly onFormatDocument?: () => void
  /** Invoked on Cmd+. / Ctrl+. to open Quick Fixes / Code Actions. */
  readonly onQuickFix?: (info: CursorSelectionInfo) => void
  /** Invoked on Cmd+K / Ctrl+K to open inline agent steering / review comment bar. */
  readonly onInlineSteering?: (info: CursorSelectionInfo) => void
  /** Invoked after a git gutter hunk is reverted inline. */
  readonly onGitHunkReverted?: () => void
  /** Invoked when the user clicks "Ask Agent" inside a git gutter hunk popover. */
  readonly onGitHunkAsk?: (hunk: GitDiffHunk) => void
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
    endCol: sel.to - endLine.from + 1,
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
        foldGutter({
          markerDOM: (open) => {
            const el = document.createElement("span")
            el.className = `cm-fold-marker ${open ? "is-open" : "is-closed"}`
            el.textContent = open ? "▾" : "▸"
            el.title = open ? "Fold block" : "Unfold block"
            return el
          },
        }),
        drawSelection(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({
          activateOnTyping: options.workspaceRoot !== undefined,
          ...(options.workspaceRoot === undefined
            ? {}
            : { override: [fcgLspCompletionSource(options.workspaceRoot, options.path)] }),
        }),
        highlightActiveLine(),
        search({ top: true }),
        highlightSelectionMatches(),
        syntaxHighlighting(highlight),
        gitChangesField,
        gitHunksField,
        activeHunkTooltipField,
        pulseLinesField,
        gitGutterExtension(options.onGitHunkReverted, options.onGitHunkAsk),
        diagnosticsField,
        diagnosticsHoverExtension(),
        theme,
        language.of([]),
        ...(options.workspaceRoot === undefined
          ? []
          : [
              fcgLspHoverExtension(options.workspaceRoot, options.path),
              fcgLspSignatureHelpExtension(options.workspaceRoot, options.path),
            ]),
        keymap.of([
          { key: "Mod-s", preventDefault: true, run: () => (options.onSave(), true) },
          {
            key: "Mod-k",
            preventDefault: true,
            run: (view) => {
              if (options.onInlineSteering === undefined) return false
              options.onInlineSteering(readSelectionInfo(view))
              return true
            },
          },
          {
            key: "Mod-.",
            preventDefault: true,
            run: (view) => {
              if (options.onQuickFix === undefined) return false
              options.onQuickFix(readSelectionInfo(view))
              return true
            },
          },
          {
            key: "Escape",
            run: (view) => {
              if (view.state.field(activeHunkTooltipField) === null) return false
              view.dispatch({ effects: setActiveHunkEffect.of(null) })
              return true
            },
          },
          {
            key: "Shift-Alt-f",
            preventDefault: true,
            run: () => {
              if (options.onFormatDocument === undefined) return false
              options.onFormatDocument()
              return true
            },
          },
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
          ...completionKeymap,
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
  let pulseTimer: number | undefined
  const onEditEvent = (event: Event): void => {
    if (destroyed || !view.hasFocus) return
    const cmd = (event as CustomEvent<string>).detail
    if (cmd === "undo") undo(view)
    else if (cmd === "redo") redo(view)
  }
  window.addEventListener("runrail:edit", onEditEvent)
  const loadLanguage = async (): Promise<boolean> => {
    const extension = await languageFor(options.path).catch(() => undefined)
    if (extension === undefined) return false
    if (!destroyed) view.dispatch({ effects: language.reconfigure(extension) })
    return true
  }
  let languageReady = loadLanguage()
  return {
    text: () => view.state.sliceDoc(),
    reset: (text) => {
      if (destroyed) return
      view.setState(state(text))
      languageReady = loadLanguage()
    },
    syntaxDiagnostics: async () => {
      if (!(await languageReady)) throw new Error("Editor syntax parser unavailable.")
      return destroyed ? [] : syntaxDiagnostics(view.state, options.path)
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
    setGitChanges: (changes) => {
      if (!destroyed) view.dispatch({ effects: setGitChangesEffect.of(changes) })
    },
    setGitHunks: (hunks) => {
      if (!destroyed) view.dispatch({ effects: setGitHunksEffect.of(hunks) })
    },
    pulseLines: (lines) => {
      if (destroyed) return
      if (pulseTimer !== undefined) {
        window.clearTimeout(pulseTimer)
        pulseTimer = undefined
      }
      view.dispatch({ effects: setPulseLinesEffect.of(lines) })
      if (lines.length > 0) {
        pulseTimer = window.setTimeout(() => {
          pulseTimer = undefined
          if (!destroyed) view.dispatch({ effects: setPulseLinesEffect.of([]) })
        }, 1600)
      }
    },
    applyTextEdits: (edits) => {
      if (destroyed || edits.length === 0) return false
      const doc = view.state.doc
      const changes: { from: number; to: number; insert: string }[] = []
      for (const edit of edits) {
        if (!Number.isFinite(edit.line) || edit.line < 1) continue
        let from: number
        if (edit.line > doc.lines) {
          from = doc.length
        } else {
          const startLine = doc.line(Math.trunc(edit.line))
          const startCol = Number.isFinite(edit.col) && edit.col >= 1 ? Math.min(Math.trunc(edit.col) - 1, startLine.length) : 0
          from = Math.min(startLine.from + startCol, doc.length)
        }
        let to: number
        if (Number.isFinite(edit.end_line) && edit.end_line > doc.lines) {
          to = doc.length
        } else {
          const endLineNo = Number.isFinite(edit.end_line) && edit.end_line >= 1 ? Math.min(Math.trunc(edit.end_line), doc.lines) : Math.min(Math.trunc(edit.line), doc.lines)
          const endLine = doc.line(endLineNo)
          const endCol = Number.isFinite(edit.end_col) && edit.end_col >= 1 ? Math.min(Math.trunc(edit.end_col) - 1, endLine.length) : 0
          to = Math.max(from, Math.min(endLine.from + endCol, doc.length))
        }
        changes.push({ from, to, insert: edit.new_text })
      }
      if (changes.length === 0) return false
      view.dispatch({ changes })
      return true
    },
    getSelectionInfo: () => readSelectionInfo(view),
    focus: () => {
      if (!destroyed) view.focus()
    },
    destroy: () => {
      destroyed = true
      if (pulseTimer !== undefined) {
        window.clearTimeout(pulseTimer)
        pulseTimer = undefined
      }
      window.removeEventListener("runrail:edit", onEditEvent)
      view.destroy()
    },
  }
}


import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, indentWithTab, redo, undo } from "@codemirror/commands"
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, StreamLanguage, syntaxHighlighting } from "@codemirror/language"
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"
import { Compartment, EditorState, RangeSet, StateEffect, StateField, type Extension, type Range } from "@codemirror/state"
import { Decoration, type DecorationSet, drawSelection, EditorView, gutter, GutterMarker, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, hoverTooltip, keymap, lineNumbers, showTooltip, type Tooltip, ViewPlugin, type ViewUpdate } from "@codemirror/view"
import { tags as t } from "@lezer/highlight"
import { symbolAtPosition } from "../../app/fcg"
import { getHost } from "../../host"
import type { FcgLspDiagnostic, FcgLspSignatureHelp, FcgLspTextEdit } from "../../host/types"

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

/** Strips hidden bidi controls and C0 controls (except newline/tab) from untrusted LSP payloads. */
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

export type GitLineChangeKind = "added" | "modified" | "deleted"

export interface GitDiffHunk {
  readonly id: string
  readonly kind: GitLineChangeKind
  /** 1-based line in the current file where the gutter bar starts. */
  readonly startLine: number
  /** 1-based inclusive end line in the current file for hit-testing. */
  readonly endLine: number
  /** Exact 1-based line before which deleted lines belong (used when newCount === 0). */
  readonly insertBeforeLine: number
  /** Number of new/modified lines in the current file for this hunk (0 for pure deletion). */
  readonly newCount: number
  readonly oldLines: readonly string[]
  readonly newLines: readonly string[]
}

const setDiagnosticsEffect = StateEffect.define<readonly FcgLspDiagnostic[]>()
const setGitChangesEffect = StateEffect.define<ReadonlyMap<number, GitLineChangeKind>>()
const setGitHunksEffect = StateEffect.define<readonly GitDiffHunk[]>()
const setActiveHunkEffect = StateEffect.define<Tooltip | null>()
const setPulseLinesEffect = StateEffect.define<readonly number[]>()

const AGENT_PULSE_LINE = Decoration.line({ class: "cm-agent-pulse" })

const pulseLinesField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setPulseLinesEffect)) {
        if (effect.value.length === 0 || tr.state.doc.lines === 0) return Decoration.none
        const unique = [...new Set(effect.value.filter((n) => Number.isFinite(n) && n >= 1).map((n) => Math.min(Math.trunc(n), tr.state.doc.lines)))].sort((a, b) => a - b)
        const ranges = unique.slice(0, 120).map((lineNo) => AGENT_PULSE_LINE.range(tr.state.doc.line(lineNo).from))
        return Decoration.set(ranges, true)
      }
    }
    return tr.docChanged ? value.map(tr.changes) : value
  },
  provide: (field) => EditorView.decorations.from(field),
})

class GitGutterMarker extends GutterMarker {
  constructor(readonly kind: GitLineChangeKind) {
    super()
  }
  override eq(other: GitGutterMarker): boolean {
    return this.kind === other.kind
  }
  override toDOM(): HTMLElement {
    const el = document.createElement("div")
    el.className = `cm-git-bar is-${this.kind}`
    el.title = "Click to peek diff / revert hunk"
    return el
  }
}

const GIT_MARKER_ADDED = new GitGutterMarker("added")
const GIT_MARKER_MODIFIED = new GitGutterMarker("modified")
const GIT_MARKER_DELETED = new GitGutterMarker("deleted")

/** Parses a unified diff patch into 1-based new-file line numbers mapped to change kinds. */
export function parsePatchChangedLines(patch: string | undefined): ReadonlyMap<number, GitLineChangeKind> {
  const map = new Map<number, GitLineChangeKind>()
  if (!patch) return map
  const lines = patch.split(/\r?\n/)
  let newLine = 0
  let inHunk = false
  let pendingDeletes = 0
  const flushDeletes = (): void => {
    if (pendingDeletes > 0) {
      const target = Math.max(1, newLine)
      if (!map.has(target)) map.set(target, "deleted")
      pendingDeletes = 0
    }
  }
  for (const line of lines) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (match !== null) {
      flushDeletes()
      newLine = Number.parseInt(match[2] ?? "1", 10)
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith("-")) {
      pendingDeletes++
    } else if (line.startsWith("+")) {
      map.set(Math.max(1, newLine), pendingDeletes > 0 ? "modified" : "added")
      if (pendingDeletes > 0) pendingDeletes--
      newLine++
    } else if (line.startsWith(" ")) {
      flushDeletes()
      newLine++
    } else if (line.startsWith("\\")) {
      continue
    } else {
      flushDeletes()
      inHunk = false
    }
  }
  flushDeletes()
  return map
}

/** Parses a unified diff patch into contiguous change hunks for inline gutter peek and revert. */
export function parsePatchHunks(patch: string | undefined): readonly GitDiffHunk[] {
  if (!patch) return []
  const lines = patch.split(/\r?\n/)
  const hunks: GitDiffHunk[] = []
  let newLine = 0
  let inHunk = false
  let blockStart = 0
  let oldBuf: string[] = []
  let newBuf: string[] = []

  const flushBlock = (): void => {
    if (oldBuf.length === 0 && newBuf.length === 0) return
    const kind: GitLineChangeKind = oldBuf.length === 0 ? "added" : newBuf.length === 0 ? "deleted" : "modified"
    const startLine = Math.max(1, blockStart)
    const endLine = newBuf.length > 0 ? startLine + newBuf.length - 1 : startLine
    hunks.push({
      id: `${String(startLine)}:${kind}:${String(hunks.length)}`,
      kind,
      startLine,
      endLine,
      insertBeforeLine: blockStart,
      newCount: newBuf.length,
      oldLines: oldBuf,
      newLines: newBuf,
    })
    oldBuf = []
    newBuf = []
  }

  for (const line of lines) {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (match !== null) {
      flushBlock()
      newLine = Number.parseInt(match[2] ?? "1", 10)
      inHunk = true
      continue
    }
    if (!inHunk) continue
    if (line.startsWith("-")) {
      if (oldBuf.length === 0 && newBuf.length === 0) blockStart = newLine
      oldBuf.push(line.slice(1))
    } else if (line.startsWith("+")) {
      if (oldBuf.length === 0 && newBuf.length === 0) blockStart = newLine
      newBuf.push(line.slice(1))
      newLine++
    } else if (line.startsWith(" ")) {
      flushBlock()
      newLine++
    } else if (line.startsWith("\\")) {
      continue
    } else {
      flushBlock()
      inHunk = false
    }
  }
  flushBlock()
  return hunks
}

function buildGitGutterMarkers(doc: EditorState["doc"], changes: ReadonlyMap<number, GitLineChangeKind>): RangeSet<GutterMarker> {
  if (changes.size === 0 || doc.lines === 0) return RangeSet.empty
  const ranges: Range<GutterMarker>[] = []
  const sorted = [...changes.entries()].sort((a, b) => a[0] - b[0])
  for (const [lineNo, kind] of sorted) {
    if (!Number.isFinite(lineNo) || lineNo < 1) continue
    const clamped = Math.min(Math.trunc(lineNo), doc.lines)
    const from = doc.line(clamped).from
    const marker = kind === "added" ? GIT_MARKER_ADDED : kind === "modified" ? GIT_MARKER_MODIFIED : GIT_MARKER_DELETED
    ranges.push(marker.range(from))
  }
  return RangeSet.of(ranges, true)
}

const gitChangesField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGitChangesEffect)) return buildGitGutterMarkers(tr.state.doc, effect.value)
    }
    return tr.docChanged ? value.map(tr.changes) : value
  },
})

const gitHunksField = StateField.define<readonly GitDiffHunk[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGitHunksEffect)) return effect.value
    }
    return value
  },
})

const activeHunkTooltipField = StateField.define<Tooltip | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setActiveHunkEffect)) return effect.value
    }
    if (tr.docChanged) return null
    return value
  },
  provide: (field) => showTooltip.from(field),
})

function revertGitHunk(view: EditorView, hunk: GitDiffHunk, onReverted?: () => void): void {
  const doc = view.state.doc
  if (hunk.newCount > 0) {
    const startNo = Math.min(Math.max(1, hunk.startLine), doc.lines)
    const endNo = Math.min(doc.lines, startNo + hunk.newCount - 1)
    let from = doc.line(startNo).from
    let to = doc.line(endNo).to
    let insert: string
    if (hunk.oldLines.length > 0) {
      insert = hunk.oldLines.join("\n")
    } else if (endNo < doc.lines) {
      to = doc.line(endNo + 1).from
      insert = ""
    } else if (startNo > 1) {
      from = doc.line(startNo - 1).to
      insert = ""
    } else {
      from = 0
      to = doc.length
      insert = ""
    }
    view.dispatch({
      changes: { from, to, insert },
      effects: setActiveHunkEffect.of(null),
    })
  } else if (hunk.oldLines.length > 0) {
    const restored = hunk.oldLines.join("\n")
    let pos: number
    let insert: string
    if (hunk.insertBeforeLine <= 1) {
      pos = 0
      insert = doc.length > 0 ? `${restored}\n` : restored
    } else if (hunk.insertBeforeLine > doc.lines) {
      pos = doc.length
      insert = doc.length > 0 ? `\n${restored}` : restored
    } else {
      pos = doc.line(hunk.insertBeforeLine).from
      insert = `${restored}\n`
    }
    view.dispatch({
      changes: { from: pos, to: pos, insert },
      effects: setActiveHunkEffect.of(null),
    })
  }
  onReverted?.()
}

function renderHunkPeekDom(view: EditorView, hunk: GitDiffHunk, onReverted?: () => void, onAskHunk?: (hunk: GitDiffHunk) => void): HTMLElement {
  const dom = document.createElement("div")
  dom.className = "cm-hunk-peek"

  const head = document.createElement("div")
  head.className = "cm-hunk-peek-head"

  const title = document.createElement("span")
  title.className = "cm-hunk-peek-title"
  const kindLabel = hunk.kind === "added" ? "Added" : hunk.kind === "deleted" ? "Deleted" : "Modified"
  const rangeLabel = hunk.newCount > 1 ? `L${String(hunk.startLine)}-L${String(hunk.endLine)}` : `L${String(hunk.startLine)}`
  title.textContent = `${kindLabel} · ${rangeLabel} (HEAD)`
  head.append(title)

  const actions = document.createElement("div")
  actions.className = "cm-hunk-peek-actions"

  if (onAskHunk !== undefined) {
    const askBtn = document.createElement("button")
    askBtn.type = "button"
    askBtn.className = "cm-hunk-peek-btn is-ask"
    askBtn.textContent = "Ask Agent"
    askBtn.title = "Quote this hunk in the Agent dock"
    askBtn.addEventListener("click", (event) => {
      event.preventDefault()
      event.stopPropagation()
      view.dispatch({ effects: setActiveHunkEffect.of(null) })
      onAskHunk(hunk)
    })
    actions.append(askBtn)
  }

  const revertBtn = document.createElement("button")
  revertBtn.type = "button"
  revertBtn.className = "cm-hunk-peek-btn is-revert"
  revertBtn.textContent = "Revert Hunk"
  revertBtn.addEventListener("click", (event) => {
    event.preventDefault()
    event.stopPropagation()
    revertGitHunk(view, hunk, onReverted)
  })
  actions.append(revertBtn)

  const closeBtn = document.createElement("button")
  closeBtn.type = "button"
  closeBtn.className = "cm-hunk-peek-btn"
  closeBtn.textContent = "×"
  closeBtn.title = "Close (Esc)"
  closeBtn.addEventListener("click", (event) => {
    event.preventDefault()
    event.stopPropagation()
    view.dispatch({ effects: setActiveHunkEffect.of(null) })
  })
  actions.append(closeBtn)
  head.append(actions)
  dom.append(head)

  const body = document.createElement("div")
  body.className = "cm-hunk-peek-body"
  if (hunk.oldLines.length === 0) {
    const empty = document.createElement("div")
    empty.className = "cm-hunk-peek-note"
    empty.textContent = "Added in working tree (not in HEAD)"
    body.append(empty)
  } else {
    for (const line of hunk.oldLines.slice(0, 24)) {
      const row = document.createElement("div")
      row.className = "cm-hunk-peek-line is-del"
      row.textContent = `- ${line}`
      body.append(row)
    }
    if (hunk.oldLines.length > 24) {
      const more = document.createElement("div")
      more.className = "cm-hunk-peek-note"
      more.textContent = `… ${String(hunk.oldLines.length - 24)} more HEAD lines`
      body.append(more)
    }
  }
  for (const line of hunk.newLines.slice(0, 12)) {
    const row = document.createElement("div")
    row.className = "cm-hunk-peek-line is-add"
    row.textContent = `+ ${line}`
    body.append(row)
  }
  if (hunk.newLines.length > 12) {
    const more = document.createElement("div")
    more.className = "cm-hunk-peek-note"
    more.textContent = `… ${String(hunk.newLines.length - 12)} more working lines`
    body.append(more)
  }
  dom.append(body)
  return dom
}

const GIT_MARKER_SPACER = new (class extends GutterMarker {
  override toDOM(): HTMLElement {
    const el = document.createElement("div")
    el.className = "cm-git-bar-spacer"
    return el
  }
})()

function gitGutterExtension(onReverted?: () => void, onAskHunk?: (hunk: GitDiffHunk) => void): Extension {
  return gutter({
    class: "cm-git-gutter",
    markers: (view) => view.state.field(gitChangesField),
    lineMarkerChange: (update) => update.state.field(gitChangesField) !== update.startState.field(gitChangesField),
    initialSpacer: () => GIT_MARKER_SPACER,
    domEventHandlers: {
      mousedown(view, line, event) {
        if ((event as MouseEvent).button !== 0) return false
        const lineNo = view.state.doc.lineAt(line.from).number
        const hunks = view.state.field(gitHunksField)
        const matched = hunks.find((h) => (lineNo >= h.startLine && lineNo <= h.endLine) || (h.newCount === 0 && Math.abs(h.startLine - lineNo) <= 1))
        if (matched === undefined) {
          if (view.state.field(activeHunkTooltipField) !== null) {
            view.dispatch({ effects: setActiveHunkEffect.of(null) })
          }
          return false
        }
        event.preventDefault()
        const current = view.state.field(activeHunkTooltipField)
        if (current !== null && current.pos === line.from) {
          view.dispatch({ effects: setActiveHunkEffect.of(null) })
          return true
        }
        view.dispatch({
          effects: setActiveHunkEffect.of({
            pos: line.from,
            above: false,
            strictSide: false,
            create: () => ({ dom: renderHunkPeekDom(view, matched, onReverted, onAskHunk) }),
          }),
        })
        return true
      },
    },
  })
}

/** Computes a fast 1-based line change map comparing an in-memory buffer against its base text. */
export function diffBufferLines(baseText: string, currentText: string): ReadonlyMap<number, GitLineChangeKind> {
  const map = new Map<number, GitLineChangeKind>()
  if (baseText === currentText) return map
  const a = baseText.split(/\r?\n/)
  const b = currentText.split(/\r?\n/)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++
  let suffix = 0
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++
  const aEnd = a.length - suffix
  const bEnd = b.length - suffix
  if (aEnd === prefix && bEnd > prefix) {
    for (let i = prefix; i < bEnd; i++) map.set(i + 1, "added")
  } else if (bEnd === prefix && aEnd > prefix) {
    map.set(Math.max(1, prefix), "deleted")
  } else {
    const common = Math.min(aEnd - prefix, bEnd - prefix)
    for (let i = 0; i < common; i++) map.set(prefix + i + 1, "modified")
    for (let i = prefix + common; i < bEnd; i++) map.set(i + 1, "added")
    if (aEnd - prefix > bEnd - prefix) map.set(Math.max(1, bEnd), "deleted")
  }
  return map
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

function fcgLspCompletionSource(root: string, path: string) {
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

function fcgLspSignatureHelpExtension(root: string, path: string): Extension {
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
  "&": { height: "100%", color: "var(--syn-foreground)", backgroundColor: "transparent", fontSize: "var(--fs-msg)" },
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
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--accent-soft)", outline: "1px solid var(--accent)" },
  ".cm-panels": { backgroundColor: "var(--surface-2)", color: "var(--text)", borderColor: "var(--border)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panel.cm-search": { padding: "var(--sp-6) var(--sp-10)", display: "flex", flexWrap: "wrap", alignItems: "center", gap: "var(--sp-6)", fontSize: "var(--fs-xs)", fontFamily: "var(--font-sans)" },
  ".cm-panel.cm-search input, .cm-panel.cm-search button, .cm-panel.cm-search label": { fontSize: "var(--fs-xs)", margin: "0" },
  ".cm-panel.cm-search input[main-field], .cm-panel.cm-search input[name='replace']": { backgroundColor: "var(--surface)", color: "var(--text)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "3px 7px", fontFamily: "var(--font-mono)", outline: "none" },
  ".cm-panel.cm-search input:focus": { borderColor: "var(--accent)" },
  ".cm-panel.cm-search button": { backgroundColor: "var(--surface)", color: "var(--text-2)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", padding: "2px 8px", cursor: "pointer", backgroundImage: "none" },
  ".cm-panel.cm-search button:hover": { color: "var(--text)", borderColor: "var(--text-4)" },
  ".cm-panel.cm-search button[name='close']": { backgroundColor: "transparent", border: "none", color: "var(--text-3)", fontSize: "15px", lineHeight: "1", padding: "0 4px" },
  ".cm-panel.cm-search label": { display: "inline-flex", alignItems: "center", gap: "4px", color: "var(--text-3)", cursor: "pointer" },
  ".cm-foldGutter": { width: "14px", minWidth: "14px" },
  ".cm-foldGutter .cm-gutterElement": { padding: "0 2px", display: "flex", alignItems: "center", justifyContent: "center" },
  ".cm-fold-marker": { display: "inline-flex", alignItems: "center", justifyContent: "center", width: "12px", height: "100%", fontSize: "10px", lineHeight: "1", color: "var(--text-4)", cursor: "pointer", userSelect: "none", transition: "color 120ms ease, opacity 120ms ease" },
  ".cm-fold-marker:hover": { color: "var(--text)" },
  ".cm-fold-marker.is-closed": { color: "var(--text-2)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: "3px", color: "var(--text-3)", padding: "0 4px", margin: "0 2px", fontSize: "var(--fs-xs)" },
  ".cm-tooltip": { backgroundColor: "var(--surface-2)", border: "1px solid var(--border)", color: "var(--text)", borderRadius: "var(--radius-sm)", boxShadow: "var(--shadow-2)" },
  ".cm-tooltip-autocomplete > ul": { fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", maxHeight: "240px" },
  ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "var(--accent-soft)", color: "var(--text)" },
  ".cm-completionDetail": { color: "var(--text-3)", marginLeft: "var(--sp-8)", fontStyle: "normal" },
  ".cm-fcg-hover": { padding: "var(--sp-6) var(--sp-8)", maxWidth: "460px", maxHeight: "220px", overflow: "auto", whiteSpace: "pre-wrap", fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", lineHeight: "1.45" },
  ".cm-sig-tooltip": { padding: "var(--sp-4) var(--sp-8)", maxWidth: "520px", fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", lineHeight: "1.45" },
  ".cm-sig-label": { whiteSpace: "pre-wrap", color: "var(--text-2)" },
  ".cm-sig-active-param": { color: "var(--text)", fontWeight: "700", textDecoration: "underline", textUnderlineOffset: "2px" },
  ".cm-sig-doc": { marginTop: "3px", color: "var(--text-3)", fontFamily: "var(--font-sans)", fontSize: "var(--fs-xs)", whiteSpace: "pre-wrap" },
  ".cm-diag-error": { textDecoration: "underline wavy var(--red)", textUnderlineOffset: "2px" },
  ".cm-diag-warning": { textDecoration: "underline wavy var(--amber)", textUnderlineOffset: "2px" },
  ".cm-diag-info": { textDecoration: "underline dotted var(--blue)", textUnderlineOffset: "2px" },
  ".cm-diag-tooltip-row": { padding: "2px 0" },
  ".cm-diag-tooltip-row + .cm-diag-tooltip-row": { borderTop: "1px solid var(--border-subtle)", marginTop: "3px", paddingTop: "4px" },
  ".cm-diag-tooltip-row.is-error": { color: "var(--red)" },
  ".cm-diag-tooltip-row.is-warning": { color: "var(--amber)" },
  ".cm-git-gutter": { width: "8px", minWidth: "8px", marginRight: "var(--sp-4)" },
  ".cm-git-gutter .cm-gutterElement": { padding: "0", position: "relative", width: "8px", minWidth: "8px", cursor: "pointer" },
  ".cm-git-bar-spacer": { width: "8px", height: "1px" },
  ".cm-git-bar": { position: "absolute", top: "0", bottom: "0", left: "2px", width: "4px", borderRadius: "0", transition: "width 100ms ease, left 100ms ease" },
  ".cm-git-gutter .cm-gutterElement:hover .cm-git-bar": { left: "1px", width: "6px" },
  ".cm-git-bar.is-added": { backgroundColor: "var(--green)" },
  ".cm-git-bar.is-modified": { backgroundColor: "var(--amber)" },
  ".cm-git-bar.is-deleted": { backgroundColor: "var(--red)", top: "-2px", bottom: "auto", height: "4px", width: "6px", left: "1px" },
  ".cm-hunk-peek": { minWidth: "340px", maxWidth: "560px", backgroundColor: "var(--surface-2)", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", boxShadow: "var(--shadow-2)", overflow: "hidden", fontFamily: "var(--font-sans)" },
  ".cm-hunk-peek-head": { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "var(--sp-8)", padding: "5px 8px", borderBottom: "1px solid var(--border-subtle)", backgroundColor: "var(--surface)" },
  ".cm-hunk-peek-title": { fontSize: "11px", fontWeight: "600", color: "var(--text-2)" },
  ".cm-hunk-peek-actions": { display: "inline-flex", alignItems: "center", gap: "4px" },
  ".cm-hunk-peek-btn": { padding: "2px 7px", borderRadius: "var(--radius-xs)", border: "1px solid var(--border)", backgroundColor: "var(--surface-2)", color: "var(--text-2)", fontSize: "11px", cursor: "pointer" },
  ".cm-hunk-peek-btn:hover": { backgroundColor: "var(--surface-hover)", color: "var(--text)" },
  ".cm-hunk-peek-btn.is-ask": { borderColor: "var(--accent)", color: "var(--accent)", fontWeight: "500" },
  ".cm-hunk-peek-btn.is-ask:hover": { backgroundColor: "var(--accent-soft)", color: "var(--text)" },
  ".cm-hunk-peek-btn.is-revert": { borderColor: "var(--amber)", color: "var(--amber)", fontWeight: "500" },
  ".cm-hunk-peek-btn.is-revert:hover": { backgroundColor: "var(--amber-soft)", color: "var(--text)" },
  ".cm-agent-pulse": { backgroundColor: "color-mix(in srgb, var(--accent) 22%, transparent)", transition: "background-color 600ms ease" },
  ".cm-hunk-peek-body": { maxHeight: "220px", overflow: "auto", padding: "4px 0", fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)", lineHeight: "1.45" },
  ".cm-hunk-peek-line": { padding: "1px 8px", whiteSpace: "pre", overflowX: "auto" },
  ".cm-hunk-peek-line.is-del": { backgroundColor: "var(--red-soft)", color: "var(--red)" },
  ".cm-hunk-peek-line.is-add": { backgroundColor: "var(--green-soft)", color: "var(--green)" },
  ".cm-hunk-peek-note": { padding: "3px 8px", color: "var(--text-3)", fontFamily: "var(--font-sans)", fontSize: "11px" },
})

const JSON_FILENAMES = new Set(["bun.lock", "flake.lock", "composer.lock", "package-lock.json", ".eslintrc", ".prettierrc", ".babelrc", ".swcrc", "tsconfig.json", "jsconfig.json"])
const TOML_FILENAMES = new Set(["cargo.lock", "poetry.lock", "uv.lock", "pipfile.lock", "pipfile"])
const SHELL_FILENAMES = new Set([
  "makefile",
  "gnumakefile",
  "justfile",
  "procfile",
  ".bashrc",
  ".zshrc",
  ".bash_profile",
  ".zprofile",
  ".profile",
  ".env",
  ".gitignore",
  ".gitattributes",
  ".dockerignore",
  ".eslintignore",
  ".prettierignore",
])
const RUBY_FILENAMES = new Set(["gemfile", "rakefile", "fastfile", "vagrantfile", "brewfile", "podfile", "appfile", "matchfile"])

/** The language for a file name; nothing for one the editor does not know. */
async function languageFor(path: string): Promise<Extension> {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase()
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : ""

  if (JSON_FILENAMES.has(name)) return (await import("@codemirror/lang-json")).json()
  if (TOML_FILENAMES.has(name)) return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml)
  if (name === "dockerfile" || name.startsWith("dockerfile.") || name === "containerfile" || ext === "dockerfile") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile)
  }
  if (name === "cmakelists.txt" || ext === "cmake") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/cmake")).cmake)
  }
  if (name === "nginx.conf" || ext === "nginx") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/nginx")).nginx)
  }
  if (RUBY_FILENAMES.has(name)) {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/ruby")).ruby)
  }
  if (name === "go.mod" || name === "go.sum") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go)
  }
  if (name === "yarn.lock") {
    return (await import("@codemirror/lang-yaml")).yaml()
  }
  if (SHELL_FILENAMES.has(name) || name.startsWith(".env.")) {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell)
  }
  if (name === ".gitconfig" || name === ".editorconfig" || name === ".npmrc") {
    return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/properties")).properties)
  }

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
    case "json5":
    case "webmanifest":
      return (await import("@codemirror/lang-json")).json()
    case "md":
    case "mdx":
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown()
    case "css":
    case "scss":
    case "less":
      return (await import("@codemirror/lang-css")).css()
    case "sass":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sass")).sass)
    case "styl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/stylus")).stylus)
    case "html":
    case "htm":
    case "svg":
    case "xml":
    case "plist":
    case "xsl":
    case "xslt":
    case "vue":
    case "svelte":
    case "astro":
      return (await import("@codemirror/lang-html")).html()
    case "py":
    case "pyi":
    case "pyw":
      return (await import("@codemirror/lang-python")).python()
    case "rs":
      return (await import("@codemirror/lang-rust")).rust()
    case "yml":
    case "yaml":
      return (await import("@codemirror/lang-yaml")).yaml()
    case "toml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/toml")).toml)
    case "sh":
    case "bash":
    case "zsh":
    case "fish":
    case "ksh":
    case "mk":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell)
    case "ini":
    case "cfg":
    case "conf":
    case "properties":
    case "env":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/properties")).properties)
    case "diff":
    case "patch":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/diff")).diff)
    case "go":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go)
    case "c":
    case "h":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).c)
    case "cc":
    case "cpp":
    case "cxx":
    case "hh":
    case "hpp":
    case "hxx":
    case "inl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).cpp)
    case "m":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).objectiveC)
    case "mm":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).objectiveCpp)
    case "glsl":
    case "vert":
    case "frag":
    case "comp":
    case "hlsl":
    case "metal":
    case "wgsl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).shader)
    case "java":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).java)
    case "kt":
    case "kts":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).kotlin)
    case "scala":
    case "sc":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).scala)
    case "cs":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).csharp)
    case "dart":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clike")).dart)
    case "swift":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/swift")).swift)
    case "rb":
    case "rake":
    case "gemspec":
    case "podspec":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/ruby")).ruby)
    case "sql":
    case "ddl":
    case "dml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).standardSQL)
    case "psql":
    case "pgsql":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).pgSQL)
    case "mysql":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).mySQL)
    case "sqlite":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sql")).sqlite)
    case "proto":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/protobuf")).protobuf)
    case "lua":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/lua")).lua)
    case "pl":
    case "pm":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/perl")).perl)
    case "r":
    case "rmd":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/r")).r)
    case "ps1":
    case "psm1":
    case "psd1":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/powershell")).powerShell)
    case "groovy":
    case "gradle":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/groovy")).groovy)
    case "hs":
    case "lhs":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/haskell")).haskell)
    case "clj":
    case "cljs":
    case "cljc":
    case "edn":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/clojure")).clojure)
    case "erl":
    case "hrl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/erlang")).erlang)
    case "elm":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/elm")).elm)
    case "ml":
    case "mli":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/mllike")).oCaml)
    case "fs":
    case "fsi":
    case "fsx":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/mllike")).fSharp)
    case "sml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/mllike")).sml)
    case "jl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/julia")).julia)
    case "cr":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/crystal")).crystal)
    case "d":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/d")).d)
    case "hx":
    case "hxml":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/haxe")).haxe)
    case "coffee":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/coffeescript")).coffeeScript)
    case "jinja":
    case "jinja2":
    case "j2":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/jinja2")).jinja2)
    case "pug":
    case "jade":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/pug")).pug)
    case "wat":
    case "wast":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/wast")).wast)
    case "v":
    case "sv":
    case "vh":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/verilog")).verilog)
    case "vhd":
    case "vhdl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/vhdl")).vhdl)
    case "f":
    case "f90":
    case "f95":
    case "for":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/fortran")).fortran)
    case "pas":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/pascal")).pascal)
    case "scm":
    case "ss":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/scheme")).scheme)
    case "lisp":
    case "cl":
    case "el":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/commonlisp")).commonLisp)
    case "http":
    case "rest":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/http")).http)
    case "sparql":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/sparql")).sparql)
    case "ttl":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/turtle")).turtle)
    case "cypher":
    case "cyp":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/cypher")).cypher)
    case "feature":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/gherkin")).gherkin)
    case "pp":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/puppet")).puppet)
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

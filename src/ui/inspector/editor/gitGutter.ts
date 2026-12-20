import { EditorState, RangeSet, StateEffect, StateField, type Extension, type Range } from "@codemirror/state"
import { Decoration, type DecorationSet, EditorView, gutter, GutterMarker, showTooltip, type Tooltip } from "@codemirror/view"
import type { GitDiffHunk, GitLineChangeKind } from "../../../lib/diff"

export const setGitChangesEffect = StateEffect.define<ReadonlyMap<number, GitLineChangeKind>>()
export const setGitHunksEffect = StateEffect.define<readonly GitDiffHunk[]>()
export const setActiveHunkEffect = StateEffect.define<Tooltip | null>()
export const setPulseLinesEffect = StateEffect.define<readonly number[]>()

const AGENT_PULSE_LINE = Decoration.line({ class: "cm-agent-pulse" })

export const pulseLinesField = StateField.define<DecorationSet>({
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

export const gitChangesField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGitChangesEffect)) return buildGitGutterMarkers(tr.state.doc, effect.value)
    }
    return tr.docChanged ? value.map(tr.changes) : value
  },
})

export const gitHunksField = StateField.define<readonly GitDiffHunk[]>({
  create: () => [],
  update(value, tr) {
    for (const effect of tr.effects) {
      if (effect.is(setGitHunksEffect)) return effect.value
    }
    return value
  },
})

export const activeHunkTooltipField = StateField.define<Tooltip | null>({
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

export function gitGutterExtension(onReverted?: () => void, onAskHunk?: (hunk: GitDiffHunk) => void): Extension {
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

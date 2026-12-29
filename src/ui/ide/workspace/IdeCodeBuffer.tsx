import { AlignLeft, Eye, Lightbulb, MessageSquarePlus, PencilLine, Send, Sparkles, TriangleAlert, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { confirmAction, focusComposer } from "../../../app/actions"
import { fcgGoToDefinition } from "../../../app/fcg"
import { readFileChange } from "../../../app/fileChanges"
import { workspaceFileRpc } from "../../../app/workspaceFiles"
import { documentEvent } from "../../../app/workspaceDiagnostics"
import { addIdeReviewComment, appendIdeDraftReference, formatFencedBlock, isSensitiveIdePath, openIdeFile, setIdeDockOpen, setIdeTabDirty, useIde, type IdeTab } from "../../../app/ide"
import { editorPosition, rememberPosition } from "../../../app/ideSessions"
import { bindings, useIdeKeymap } from "../../../app/ideKeymap"
import { logIde } from "../../../app/ideLogs"

import { get, set, toast } from "../../../app/store"

import { getHost, toHostError } from "../../../host"
import type { FcgLspCodeAction, FcgLspDiagnostic, FcgLspSymbol } from "../../../host/types"
import { basename, shortcut } from "../../../lib/format"
import { parseOr, WorkspaceWriteSchema } from "../../../protocol/schemas"
import { Button, cx, IconButton, Segmented, Spinner } from "../../common"
import { Markdown } from "../../thread/Markdown"

import { diffBufferLines, parsePatchChangedLines, parsePatchHunks, sanitizeLspText, type CodeEditor, type CursorSelectionInfo, type GitDiffHunk, type GitLineChangeKind } from "../../inspector/codeEditor"

import { IdeBreadcrumb } from "../IdeBreadcrumb"

import { IdeImageViewer } from "./IdeImageViewer"
import { IdeUnopenable } from "./IdeUnopenable"
import { AUTO_SAVE_DELAY_MS, isIdeHtmlPath, isIdeImagePath, isIdeMarkdownPath, isIdeSvgPath, LIVE_POLL_MS, readBuffer, unsavedIdeDrafts, type LoadedBuffer } from "./shared"
import { useBufferDiagnostics, type BufferDiagnostics } from "./useBufferDiagnostics"

// The policy must precede all file content, including any resources in its head.
const HTML_PREVIEW_PREFIX = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">`

export function IdeCodeBuffer({
  tab,
  workspaceRoot,
  diagnostics,
  formatOnSave = false,
  outlineOpenNonce = 0,
  followPulseNonce = 0,
  onDiagnostics,
  onBufferChange,
  onCursorChange,
  onFindReferences,
  onRenameSymbol,
  onCloseSplit,
}: {
  readonly tab: IdeTab
  readonly workspaceRoot?: string
  readonly diagnostics: readonly FcgLspDiagnostic[]
  readonly formatOnSave?: boolean
  readonly outlineOpenNonce?: number
  readonly followPulseNonce?: number
  readonly onDiagnostics: (result: BufferDiagnostics) => void
  readonly onBufferChange?: (text: string) => void
  readonly onCursorChange: (line: number, col: number) => void
  readonly onFindReferences: (line: number, col: number, symbol: string) => void
  readonly onRenameSymbol: (line: number, col: number, symbol: string) => void
  readonly onCloseSplit?: () => void
}) {
  const keymap = bindings(useIdeKeymap((state) => state.preset))
  const isImage = isIdeImagePath(tab.path)
  const isSvg = isIdeSvgPath(tab.path)
  const markdown = isIdeMarkdownPath(tab.path)
  const html = isIdeHtmlPath(tab.path)
  const [mode, setMode] = useState<"code" | "preview">("code")
  const [documentText, setDocumentText] = useState<string>()
  const [viewSvgSource, setViewSvgSource] = useState(false)
  const showImageViewer = isImage && !(isSvg && viewSvgSource)
  const [buffer, setBuffer] = useState<LoadedBuffer>({ loading: !showImageViewer })
  const [saving, setSaving] = useState(false)
  const [formatting, setFormatting] = useState(false)
  const [conflict, setConflict] = useState(false)
  const [gitChanges, setGitChanges] = useState<ReadonlyMap<number, GitLineChangeKind>>(() => new Map())
  const [gitHunks, setGitHunks] = useState<readonly GitDiffHunk[]>([])
  const [gitNonce, setGitNonce] = useState(0)
  const [localCursorLine, setLocalCursorLine] = useState(tab.line ?? 1)
  const [symbols, setSymbols] = useState<readonly FcgLspSymbol[]>([])
  const [symbolsLoading, setSymbolsLoading] = useState(false)
  const [quickFixOpen, setQuickFixOpen] = useState(false)
  const [quickFixLoading, setQuickFixLoading] = useState(false)
  const [quickFixActions, setQuickFixActions] = useState<readonly FcgLspCodeAction[]>([])
  const [quickFixError, setQuickFixError] = useState<string | undefined>(undefined)
  const [quickFixRange, setQuickFixRange] = useState<{ readonly startLine: number; readonly endLine: number }>({ startLine: 1, endLine: 1 })
  const [steerOpen, setSteerOpen] = useState(false)
  const [steerRange, setSteerRange] = useState<{ readonly startLine: number; readonly endLine: number }>({ startLine: 1, endLine: 1 })
  const [steerText, setSteerText] = useState("")
  const steerInputRef = useRef<HTMLInputElement>(null)
  const autoSaveTimerRef = useRef<number | null>(null)
  const savingRef = useRef(false)
  const conflictRef = useRef(false)
  const pollInFlightRef = useRef(false)
  const quickFixBoxRef = useRef<HTMLDivElement>(null)
  const quickFixSeqRef = useRef(0)
  const formatOnSaveRef = useRef(formatOnSave)
  formatOnSaveRef.current = formatOnSave
  conflictRef.current = conflict
  savingRef.current = saving
  const writable = buffer.writable === true
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<CodeEditor | undefined>(undefined)
  useBufferDiagnostics(tab, workspaceRoot, documentText, buffer.truncated === true, editorRef, onDiagnostics, buffer.content)
  const diskRef = useRef("")
  const baseHashRef = useRef("")
  const diagnosticsRef = useRef(diagnostics)
  diagnosticsRef.current = diagnostics
  const savedGitChangesRef = useRef<ReadonlyMap<number, GitLineChangeKind>>(gitChanges)
  const gitChangesRef = useRef(gitChanges)
  gitChangesRef.current = gitChanges
  const gitHunksRef = useRef<readonly GitDiffHunk[]>(gitHunks)
  gitHunksRef.current = gitHunks
  const onBufferChangeRef = useRef(onBufferChange)
  onBufferChangeRef.current = onBufferChange

  const applyMergedGitChanges = (liveText: string): void => {
    const base = savedGitChangesRef.current
    if (liveText === diskRef.current) {
      gitChangesRef.current = base
      editorRef.current?.setGitChanges(base)
      return
    }
    const merged = new Map(base)
    for (const [line, kind] of diffBufferLines(diskRef.current, liveText)) {
      merged.set(line, kind)
    }
    gitChangesRef.current = merged
    editorRef.current?.setGitChanges(merged)
  }

  useEffect(() => {
    let live = true
    void readFileChange(tab, tab.path)
      .then((file) => {
        if (!live) return
        const parsed = parsePatchChangedLines(file?.patch)
        const hunks = parsePatchHunks(file?.patch)
        savedGitChangesRef.current = parsed
        setGitChanges(parsed)
        setGitHunks(hunks)
      })
      .catch(() => {
        if (!live) return
        const empty = new Map<number, GitLineChangeKind>()
        savedGitChangesRef.current = empty
        setGitChanges(empty)
        setGitHunks([])
      })
    return () => {
      live = false
    }
  }, [tab.threadId, tab.path, gitNonce])

  useEffect(() => {
    const liveText = editorRef.current?.text()
    if (liveText !== undefined) {
      applyMergedGitChanges(liveText)
    } else {
      gitChangesRef.current = gitChanges
      editorRef.current?.setGitChanges(gitChanges)
    }
  }, [gitChanges])

  useEffect(() => {
    editorRef.current?.setGitHunks(gitHunks)
  }, [gitHunks])

  useEffect(() => {
    if (showImageViewer) return
    let live = true
    setBuffer({ loading: true })
    setConflict(false)
    void readBuffer(tab).then((loaded) => {
      if (!live) return
      setBuffer(loaded)
      diskRef.current = loaded.content ?? ""
      const draft = unsavedIdeDrafts.get(tab.key)
      baseHashRef.current = draft?.baseHash ?? loaded.hash ?? ""
      setIdeTabDirty(tab.key, draft !== undefined && draft.text !== diskRef.current)
    })
    return () => {
      live = false
    }
  }, [tab.key, tab.threadId, tab.path, showImageViewer])

  useEffect(() => {
    if (workspaceRoot === undefined) {
      setSymbols([])
      return
    }
    const host = getHost()
    const fetchSymbols = host.fcgLspSymbols
    if (fetchSymbols === undefined) return
    let live = true
    setSymbolsLoading(true)
    void fetchSymbols({ root: workspaceRoot, path: tab.path, limit: 250 })
      .then((items) => {
        if (live) setSymbols(Array.isArray(items) ? items : [])
      })
      .catch(() => {
        if (live) setSymbols([])
      })
      .finally(() => {
        if (live) setSymbolsLoading(false)
      })
    return () => {
      live = false
    }
  }, [workspaceRoot, tab.path, gitNonce])

  // Clear pending auto-save timer on unmount/tab switch.
  useEffect(() => {
    return () => {
      if (autoSaveTimerRef.current !== null) {
        window.clearTimeout(autoSaveTimerRef.current)
        autoSaveTimerRef.current = null
      }
    }
  }, [tab.key])

  useEffect(() => {
    if (!quickFixOpen) return
    const onDown = (event: MouseEvent): void => {
      if (quickFixBoxRef.current !== null && !quickFixBoxRef.current.contains(event.target as Node)) {
        setQuickFixOpen(false)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setQuickFixOpen(false)
        editorRef.current?.focus()
      }
    }
    document.addEventListener("mousedown", onDown)
    window.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      window.removeEventListener("keydown", onKey)
    }
  }, [quickFixOpen])

  const lineDiagnostics = useMemo(
    () => diagnostics.filter((d) => localCursorLine >= d.line && localCursorLine <= Math.max(d.line, d.end_line)),
    [diagnostics, localCursorLine],
  )

  const openQuickFix = (overrideInfo?: CursorSelectionInfo): void => {
    const info = overrideInfo ?? editorRef.current?.getSelectionInfo()
    const startLine = info?.line ?? localCursorLine
    const endLine = info?.endLine ?? startLine
    setQuickFixRange({ startLine, endLine })
    setQuickFixOpen(true)
    setQuickFixActions([])
    setQuickFixError(undefined)
    if (workspaceRoot === undefined) {
      setQuickFixLoading(false)
      return
    }
    const host = getHost()
    const fetchActions = host.fcgLspCodeActions
    if (fetchActions === undefined) {
      setQuickFixLoading(false)
      return
    }
    const seq = ++quickFixSeqRef.current
    setQuickFixLoading(true)
    void fetchActions({
      root: workspaceRoot,
      path: tab.path,
      line: startLine,
      col: info?.col ?? 1,
      endLine,
      endCol: info?.endCol ?? (info?.col ?? 1),
      text: editorRef.current?.text(),
    })
      .then((items) => {
        if (quickFixSeqRef.current !== seq) return
        setQuickFixActions(Array.isArray(items) ? items : [])
        setQuickFixLoading(false)
      })
      .catch((err) => {
        if (quickFixSeqRef.current !== seq) return
        setQuickFixActions([])
        const msg = toHostError(err).message
        logIde("lsp", "error", "codeAction", `${tab.path}: ${msg}`)
        setQuickFixError(msg)
        setQuickFixLoading(false)
      })
  }

  const applyQuickFix = (action: FcgLspCodeAction): void => {
    const ok = editorRef.current?.applyTextEdits(action.edits) ?? false
    setQuickFixOpen(false)
    editorRef.current?.focus()
    if (!ok) toast("info", `No edits to apply for “${action.title}”.`)
  }

  const handleFixWithAgent = (): void => {
    if (tab.threadId === undefined) return
    const primaryDiag = diagnosticsRef.current.find((d) => quickFixRange.startLine >= d.line && quickFixRange.startLine <= Math.max(d.line, d.end_line))
    const note = primaryDiag
      ? `Fix this ${primaryDiag.severity.toLowerCase()}: ${sanitizeLspText(primaryDiag.message, 240)}`
      : "Fix the issue here"
    const ok = appendIdeDraftReference(tab.threadId, tab.path, quickFixRange.startLine, quickFixRange.endLine, note)
    setQuickFixOpen(false)
    if (!ok) {
      toast("error", "Draft is too long to append another code reference.")
      return
    }
    focusComposer()
  }

  const activeSymbol = useMemo(() => {
    let best: FcgLspSymbol | undefined
    let bestSpan = Number.POSITIVE_INFINITY
    for (const sym of symbols) {
      const end = sym.end_line >= sym.line ? sym.end_line : sym.line
      if (sym.line <= localCursorLine && end >= localCursorLine) {
        const span = end - sym.line
        if (span <= bestSpan) {
          best = sym
          bestSpan = span
        }
      }
    }
    return best
  }, [symbols, localCursorLine])

  const jumpToSymbol = (sym: FcgLspSymbol): void => {
    setLocalCursorLine(sym.line)
    openIdeFile(tab, tab.path, sym.line)
    editorRef.current?.focus()
  }

  const formatBuffer = async (silent: boolean): Promise<void> => {
    const current = editorRef.current
    if (workspaceRoot === undefined || current === undefined || formatting || buffer.truncated === true) return
    const host = getHost()
    const format = host.fcgLspFormatting
    if (format === undefined) {
      if (!silent) toast("info", "Document formatting is unavailable in this host.")
      return
    }
    setFormatting(true)
    try {
      const edits = await format({
        root: workspaceRoot,
        path: tab.path,
        tabSize: 2,
        insertSpaces: true,
        text: current.text(),
      })
      if (Array.isArray(edits) && edits.length > 0) {
        current.applyTextEdits(edits)
      } else if (!silent) {
        toast("info", `No formatting changes for ${basename(tab.path)}.`)
      }
    } catch (error) {
      const msg = toHostError(error).message
      logIde("lsp", "error", "format", `${tab.path}: ${msg}`)
      if (!silent) toast("error", `Could not format ${basename(tab.path)}: ${msg}`)
    } finally {
      setFormatting(false)
    }
  }

  const writeBuffer = async (baseHash: string, allowFormat: boolean): Promise<void> => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    const current = editorRef.current
    if (current === undefined || savingRef.current || !writable || baseHash.length === 0) return
    setSaving(true)
    savingRef.current = true
    try {
      if (allowFormat && formatOnSaveRef.current) {
        await formatBuffer(true)
      }
      const text = current.text()
      const { value } = await workspaceFileRpc(tab, "workspace.write", { path: tab.path, content: text, baseHash })
      const saved = parseOr(WorkspaceWriteSchema, value)
      if (saved === undefined) throw new Error("Could not verify saved file.")
      baseHashRef.current = saved.hash
      diskRef.current = text
      const latest = current.text()
      if (latest === text) {
        documentEvent(workspaceRoot, tab.path, "didSave")
        unsavedIdeDrafts.delete(tab.key)
      } else {
        unsavedIdeDrafts.set(tab.key, { text: latest, baseHash: saved.hash })
      }
      setIdeTabDirty(tab.key, latest !== text)
      setConflict(false)
      conflictRef.current = false
      setBuffer((prev) => ({ ...prev, content: text, hash: saved.hash }))
      logIde("editor", "info", "save", `Saved ${tab.path}`)
      setGitNonce((n) => n + 1)
    } catch (error) {
      const failure = toHostError(error)
      if (failure.code === "CONTROL_WORKSPACE_CONFLICT") {
        logIde("editor", "warn", "save", `Conflict saving ${tab.path} (changed on disk)`)
        setConflict(true)
        conflictRef.current = true
      } else {
        logIde("editor", "error", "save", `Failed to save ${tab.path}: ${failure.message}`)
        if (allowFormat) toast("error", `Could not save ${basename(tab.path)}: ${failure.message}`)
      }
    } finally {
      setSaving(false)
      savingRef.current = false
    }
  }

  const saveRef = useRef((_allowFormat = true) => Promise.resolve())
  saveRef.current = (allowFormat = true) => writeBuffer(baseHashRef.current, allowFormat)
  const formatRef = useRef<(silent: boolean) => Promise<void>>(() => Promise.resolve())
  formatRef.current = (silent: boolean) => formatBuffer(silent)
  const quickFixRef = useRef<(info?: CursorSelectionInfo) => void>(() => undefined)
  quickFixRef.current = (info?: CursorSelectionInfo) => openQuickFix(info)

  const openInlineSteering = (overrideInfo?: CursorSelectionInfo): void => {
    const info = overrideInfo ?? editorRef.current?.getSelectionInfo()
    const startLine = info?.line ?? localCursorLine
    const endLine = info?.endLine ?? startLine
    setSteerRange({ startLine, endLine })
    setSteerOpen(true)
    window.requestAnimationFrame(() => steerInputRef.current?.focus())
  }
  const steerRef = useRef<(info?: CursorSelectionInfo) => void>(() => undefined)
  steerRef.current = (info?: CursorSelectionInfo) => openInlineSteering(info)

  const submitSteering = (mode: "send" | "queue"): void => {
    if (tab.threadId === undefined) return
    const note = steerText.trim()
    if (note.length === 0) return
    if (mode === "queue") {
      const created = addIdeReviewComment(tab.threadId, tab.path, steerRange.startLine, steerRange.endLine, note)
      if (created === null) {
        toast("error", "Could not queue review comment (limit reached or invalid path).")
        return
      }
      setSteerText("")
      setSteerOpen(false)
      editorRef.current?.focus()
      return
    }
    const ok = appendIdeDraftReference(tab.threadId, tab.path, steerRange.startLine, steerRange.endLine, note)
    if (!ok) {
      toast("error", "Draft is too long to append another reference.")
      return
    }
    setSteerText("")
    setSteerOpen(false)
    focusComposer()
  }

  const handleAskHunk = (hunk: GitDiffHunk): void => {
    if (tab.threadId === undefined) return
    if (isSensitiveIdePath(tab.path)) {
      toast("error", "Cannot send sensitive file diffs to Agent.")
      return
    }
    const range = hunk.newCount > 1 ? `L${hunk.startLine}-L${hunk.endLine}` : `L${hunk.startLine}`
    const diffLines = [
      ...hunk.oldLines.slice(0, 20).map((l) => `- ${l}`),
      ...hunk.newLines.slice(0, 20).map((l) => `+ ${l}`),
    ].join("\n")
    const prompt = `Why was this ${hunk.kind} change made in @${tab.path}:${range}?\n${formatFencedBlock(diffLines || "(empty hunk)", 4_000, "diff")}`
    const prev = get().drafts[tab.threadId] ?? ""
    const next = prev.trim().length > 0 ? `${prev}\n\n${prompt}` : prompt
    if (next.length > 24_000) {
      toast("error", "Draft is too long to append this hunk.")
      return
    }
    set({ drafts: { ...get().drafts, [tab.threadId]: next } })
    setIdeDockOpen(true)
    focusComposer()
  }
  const askHunkRef = useRef<(hunk: GitDiffHunk) => void>(() => undefined)
  askHunkRef.current = (hunk: GitDiffHunk) => handleAskHunk(hunk)
  const findRefsRef = useRef(onFindReferences)
  findRefsRef.current = onFindReferences
  const renameRef = useRef(onRenameSymbol)
  renameRef.current = onRenameSymbol

  useEffect(() => {
    if (buffer.loading || buffer.content === undefined || hostRef.current === null) return
    let live = true
    const draft = unsavedIdeDrafts.get(tab.key)
    const initialText = draft?.text ?? buffer.content
    void import("../../inspector/codeEditor").then(({ createCodeEditor }) => {
      if (!live || hostRef.current === null) return
      const editor = createCodeEditor({
        parent: hostRef.current,
        text: initialText,
        ide: true,
        onPosition: (position, jumped) => rememberPosition(tab, position, jumped),
        path: tab.path,
        ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
        onChange: (text) => {
          setDocumentText(text)
          const changed = text !== diskRef.current
          setIdeTabDirty(tab.key, changed)
          if (changed) unsavedIdeDrafts.set(tab.key, { text, baseHash: baseHashRef.current })
          else unsavedIdeDrafts.delete(tab.key)
          applyMergedGitChanges(text)
          onBufferChangeRef.current?.(text)
          if (autoSaveTimerRef.current !== null) {
            window.clearTimeout(autoSaveTimerRef.current)
            autoSaveTimerRef.current = null
          }
          if (changed && writable && buffer.truncated !== true && baseHashRef.current.length > 0 && !conflictRef.current) {
            autoSaveTimerRef.current = window.setTimeout(() => {
              autoSaveTimerRef.current = null
              if (!conflictRef.current) void saveRef.current(false)
            }, AUTO_SAVE_DELAY_MS)
          }
        },
        onSave: () => void saveRef.current(true),
        onFormatDocument: () => void formatRef.current(false),
        onQuickFix: (info) => quickFixRef.current(info),
        onInlineSteering: tab.threadId === undefined ? undefined : (info) => steerRef.current(info),
        onGitHunkReverted: () => { logIde("editor", "info", "git", `Reverted hunk in ${tab.path}`); toast("info", `Reverted hunk to HEAD (${shortcut("mod+z")} to undo, ${shortcut("mod+s")} to save).`) },
        onGitHunkAsk: tab.threadId === undefined ? undefined : (hunk) => askHunkRef.current(hunk),
        onCursorChange: (line, col) => {
          setLocalCursorLine(line)
          onCursorChange(line, col)
        },
        onFindReferences: (line, col, symbol) => findRefsRef.current(line, col, symbol),
        onRenameSymbol: (line, col, symbol) => renameRef.current(line, col, symbol),
        onNavigateLocation: workspaceRoot === undefined ? undefined : (line, col, symbol) => {
          const host = getHost()
          const navigate = async (): Promise<void> => {
            try {
              if (host.fcgLspDefinition !== undefined) {
                const defs = await host.fcgLspDefinition({ root: workspaceRoot, path: tab.path, line, col, limit: 1 })
                const hit = defs[0]
                if (hit !== undefined && !hit.external) {
                  openIdeFile(tab, hit.path, hit.line)
                  return
                }
              }
              const fallback = await fcgGoToDefinition(workspaceRoot, symbol, tab.path)
              if (fallback === null) {
                toast("info", `No definition found for ${symbol}.`)
                return
              }
              openIdeFile(tab, fallback.path, fallback.line)
            } catch {
              toast("info", `No definition found for ${symbol}.`)
            }
          }
          void navigate()
        },
      })
      editorRef.current = editor
      setDocumentText(initialText)
      if (diagnosticsRef.current.length > 0) editor.setDiagnostics(diagnosticsRef.current)
      if (gitChangesRef.current.size > 0) editor.setGitChanges(gitChangesRef.current)
      if (gitHunksRef.current.length > 0) editor.setGitHunks(gitHunksRef.current)
      const position = editorPosition(tab)
      if (position) editor.restorePosition(position)
      else if (tab.line !== undefined) editor.scrollToLine(tab.line)
      if (onCloseSplit === undefined) editor.focus()
    })
    return () => {
      live = false
      editorRef.current?.destroy()
      editorRef.current = undefined
    }
    // Recreate editor only when buffer finishes loading for this tab.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key, buffer.loading, buffer.content !== undefined])

  useEffect(() => {
    editorRef.current?.setDiagnostics(diagnostics)
  }, [diagnostics])

  useEffect(() => {
    if (tab.line !== undefined && tab.jumpNonce > 0) {
      setMode("code")
      editorRef.current?.restorePosition(editorPosition(tab) ?? { line: tab.line, col: 1 })
    }
  }, [tab.line, tab.jumpNonce])

  useEffect(() => {
    if (followPulseNonce <= 0 || gitChanges.size === 0) return
    const changedLines = [...gitChanges.keys()].sort((a, b) => a - b)
    const first = changedLines[0]
    if (first !== undefined) {
      editorRef.current?.scrollToLine(first)
      editorRef.current?.pulseLines(changedLines)
    }
  }, [followPulseNonce, gitChanges])

  const checkDiskRef = useRef<() => void>(() => undefined)
  useEffect(() => {
    if (followPulseNonce > 0) checkDiskRef.current()
  }, [followPulseNonce])

  // Live disk sync: silently reload clean buffers when changed by an agent on disk;
  // flag conflict immediately if dirty so auto-save never clobbers external edits.
  useEffect(() => {
    if (buffer.loading || buffer.error !== undefined || buffer.truncated === true) return
    let live = true
    const checkDisk = (): void => {
      if (!live || document.visibilityState !== "visible" || pollInFlightRef.current || savingRef.current) return
      pollInFlightRef.current = true
      void readBuffer(tab)
        .then((loaded) => {
          if (!live || loaded.hash === undefined || loaded.content === undefined) return
          if (loaded.hash === baseHashRef.current) return
          const currentText = editorRef.current?.text()
          const isClean = currentText === undefined || currentText === diskRef.current
          if (isClean) {
            const changedLines = [...diffBufferLines(diskRef.current, loaded.content).keys()].sort((a, b) => a - b)
            baseHashRef.current = loaded.hash
            diskRef.current = loaded.content
            unsavedIdeDrafts.delete(tab.key)
            setIdeTabDirty(tab.key, false)
            setConflict(false)
            conflictRef.current = false
            const position = editorPosition(tab)
            editorRef.current?.reset(loaded.content)
            if (position) editorRef.current?.restorePosition(position)
            setDocumentText(loaded.content)
            if (changedLines.length > 0 && useIde.getState().followAgent) {
              const first = changedLines[0]
              if (first !== undefined) editorRef.current?.scrollToLine(first)
              editorRef.current?.pulseLines(changedLines)
            }
            setBuffer((prev) => ({ ...prev, content: loaded.content, hash: loaded.hash }))
            logIde("editor", "info", "watch", `Reloaded ${tab.path} from disk`)
            setGitNonce((n) => n + 1)
          } else if (!conflictRef.current) {
            if (autoSaveTimerRef.current !== null) {
              window.clearTimeout(autoSaveTimerRef.current)
              autoSaveTimerRef.current = null
            }
            setConflict(true)
            conflictRef.current = true
            logIde("editor", "warn", "watch", `${tab.path} changed on disk while dirty`)
          }
        })
        .finally(() => {
          pollInFlightRef.current = false
        })
    }
    checkDiskRef.current = checkDisk
    const timer = window.setInterval(checkDisk, LIVE_POLL_MS)
    window.addEventListener("focus", checkDisk)
    return () => {
      live = false
      window.clearInterval(timer)
      window.removeEventListener("focus", checkDisk)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab.key, tab.threadId, tab.path, buffer.loading, buffer.error, buffer.truncated])

  const triggerRenameAtCursor = (): void => {
    const info = editorRef.current?.getSelectionInfo()
    if (info === undefined || info.symbol === null) {
      toast("info", "Place the cursor on a symbol first.")
      return
    }
    onRenameSymbol(info.line, info.col, info.symbol)
  }

  const reloadFromDisk = async (): Promise<void> => {
    const loaded = await readBuffer(tab)
    if (loaded.content === undefined || loaded.hash === undefined) {
      toast("error", loaded.error ?? `Could not reload ${basename(tab.path)}.`)
      return
    }
    baseHashRef.current = loaded.hash
    diskRef.current = loaded.content
    unsavedIdeDrafts.delete(tab.key)
    setIdeTabDirty(tab.key, false)
    setConflict(false)
    editorRef.current?.reset(loaded.content)
    setDocumentText(loaded.content)
  }

  const overwriteDisk = async (): Promise<void> => {
    const loaded = await readBuffer(tab)
    if (loaded.hash === undefined) {
      toast("error", loaded.error ?? `Could not reload ${basename(tab.path)}.`)
      return
    }
    await writeBuffer(loaded.hash, false)
  }

  if (showImageViewer) {
    return (
      <IdeImageViewer
        path={tab.path}
        workspaceRoot={workspaceRoot}
        {...(isSvg ? { onViewSource: () => setViewSvgSource(true) } : {})}
        {...(onCloseSplit === undefined ? {} : { onCloseSplit })}
      />
    )
  }

  if (buffer.loading) {
    return (
      <div className="pane-loading">
        <Spinner size={14} /> Opening {basename(tab.path)}…
      </div>
    )
  }

  if (buffer.error !== undefined) {
    return (
      <IdeUnopenable
        path={tab.path}
        {...(workspaceRoot === undefined ? {} : { workspaceRoot })}
      />
    )
  }

  const canSave = writable && buffer.truncated !== true && baseHashRef.current.length > 0

  return (
    <div className="ide-buffer">
      <div className="ide-buffer-bar">
        <IdeBreadcrumb
          threadId={tab.threadId}
          projectId={tab.projectId}
          path={tab.path}
          workspaceRoot={workspaceRoot}
          symbols={symbols}
          symbolsLoading={symbolsLoading}
          activeSymbol={activeSymbol}
          outlineOpenNonce={onCloseSplit === undefined ? outlineOpenNonce : 0}
          onJumpSymbol={jumpToSymbol}
          onFocusEditor={() => editorRef.current?.focus()}
        />
        <div className="pane-toolbar-spacer" />
        {(markdown || html) && (
          <Segmented<"code" | "preview">
            label={html ? "HTML view" : "Markdown view"}
            size="sm"
            value={mode}
            options={[{ value: "code", label: "Code" }, { value: "preview", label: "Preview" }]}
            onChange={(next) => {
              setMode(next)
              setSteerOpen(false)
              if (next === "code") requestAnimationFrame(() => editorRef.current?.focus())
            }}
          />
        )}
        {buffer.truncated === true && <span className="pill is-warn">Read-only (truncated)</span>}
        {conflict && <span className="ide-save-state is-conflict">Conflict</span>}
        {!conflict && saving && <span className="ide-save-state">Saving…</span>}
        {mode === "code" && <div className="ide-lsp-actions">
          {isSvg && viewSvgSource && (
            <Button size="sm" onClick={() => setViewSvgSource(false)}>
              <Eye size={12} /> Preview
            </Button>
          )}
          <IconButton
            label={`Ask Agent or queue review comment (${shortcut("mod+k")})`}
            size="sm"
            disabled={tab.threadId === undefined}
            active={steerOpen}
            onClick={() => (steerOpen ? setSteerOpen(false) : openInlineSteering())}
          >
            <MessageSquarePlus size={13} />
          </IconButton>
          {workspaceRoot !== undefined && !markdown && (
            <>
              <div ref={quickFixBoxRef} className="ide-quickfix-wrap">
                <IconButton
                  label={`Quick Fixes & Code Actions (${shortcut(keymap.fix)})`}
                  size="sm"
                  active={quickFixOpen}
                  className={cx("ide-quickfix-trigger", lineDiagnostics.length > 0 && "has-diag")}
                  onClick={() => (quickFixOpen ? setQuickFixOpen(false) : openQuickFix())}
                >
                  <Lightbulb size={13} />
                </IconButton>
                {quickFixOpen && (
                  <div className="ide-quickfix-popover" role="dialog" aria-label="Quick fixes">
                    <div className="ide-quickfix-head">
                      <span>Quick Fixes · L{quickFixRange.startLine}</span>
                      {quickFixLoading && <Spinner size={11} />}
                    </div>
                    {lineDiagnostics[0] !== undefined && (
                      <div className={cx("ide-quickfix-diag", lineDiagnostics[0].severity.toLowerCase() === "warning" && "is-warning")}>
                        {sanitizeLspText(lineDiagnostics[0].message, 220)}
                      </div>
                    )}
                    <div className="ide-quickfix-list">
                      {quickFixError !== undefined && <div className="sidebar-note">{quickFixError}</div>}
                      {!quickFixLoading && quickFixActions.length === 0 && quickFixError === undefined && (
                        <div className="sidebar-note">No LSP quick fixes at this position.</div>
                      )}
                      {quickFixActions.map((action, idx) => (
                        <button
                          key={`${action.title}:${String(idx)}`}
                          type="button"
                          className="ide-quickfix-item"
                          onClick={() => applyQuickFix(action)}
                        >
                          <Lightbulb size={12} className="ide-quickfix-bulb" />
                          <span className="ide-quickfix-label">
                            {sanitizeLspText(action.title, 140)}
                          </span>
                          {action.is_preferred && <span className="ide-quickfix-badge">preferred</span>}
                        </button>
                      ))}
                      <button type="button" className="ide-quickfix-item is-agent" disabled={tab.threadId === undefined} onClick={handleFixWithAgent}>
                        <Sparkles size={12} className="ide-quickfix-spark" />
                        <span>Fix with Agent</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <IconButton label="Rename symbol (F2)" size="sm" onClick={triggerRenameAtCursor}>
                <PencilLine size={13} />
              </IconButton>
              {canSave && (
                <IconButton label={`Format document (${shortcut(keymap.format)})`} size="sm" disabled={formatting} onClick={() => void formatRef.current(false)}>
                  <AlignLeft size={13} />
                </IconButton>
              )}
            </>
          )}
        </div>}
        {onCloseSplit !== undefined && (
          <IconButton label="Close split pane" size="sm" onClick={onCloseSplit}>
            <X size={13} />
          </IconButton>
        )}
      </div>

      {steerOpen && (
        <div className="ide-steer-bar" role="region" aria-label="Inline Agent steering">
          <span className="ide-steer-loc">
            @{basename(tab.path)}:L{steerRange.startLine}
            {steerRange.endLine > steerRange.startLine ? `-L${steerRange.endLine}` : ""}
          </span>
          <input
            ref={steerInputRef}
            type="text"
            className="ide-steer-input"
            value={steerText}
            placeholder="Ask Agent about these lines or queue a review comment… (Enter to send, ⇧Enter to queue)"
            onChange={(event) => setSteerText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.preventDefault()
                setSteerOpen(false)
                editorRef.current?.focus()
              } else if (event.key === "Enter") {
                event.preventDefault()
                submitSteering(event.shiftKey ? "queue" : "send")
              }
            }}
          />
          <button type="button" className="ide-agent-action" disabled={steerText.trim().length === 0} onClick={() => submitSteering("send")}>
            <Send size={11} /> Send
          </button>
          <button type="button" className="ide-pin-btn" disabled={steerText.trim().length === 0} onClick={() => submitSteering("queue")}>
            Queue
          </button>
          <IconButton label="Close inline steering" size="sm" onClick={() => setSteerOpen(false)}>
            <X size={12} />
          </IconButton>
        </div>
      )}

      {conflict && (
        <div className="file-editor-conflict" role="alert">
          <TriangleAlert size={14} />
          <span>{basename(tab.path)} changed on disk since you opened it (possibly by the agent).</span>
          <div className="file-editor-conflict-actions">
            <Button size="sm" variant="secondary" onClick={() => void reloadFromDisk()}>
              Reload from disk
            </Button>
            <Button
              size="sm"
              onClick={() =>
                confirmAction({
                  title: `Overwrite ${basename(tab.path)}?`,
                  body: "Changes made on disk since you opened this file will be lost.",
                  confirm: "Overwrite",
                  danger: true,
                  onConfirm: () => void overwriteDisk(),
                })
              }
            >
              Overwrite
            </Button>
          </div>
        </div>
      )}

      <div className="ide-cm-host" ref={hostRef} hidden={mode === "preview"} />
      {mode === "preview" && html && (
        <iframe
          className="ide-html-preview"
          title="HTML preview"
          sandbox=""
          referrerPolicy="no-referrer"
          srcDoc={HTML_PREVIEW_PREFIX + (documentText ?? buffer.content ?? "")}
        />
      )}
      {mode === "preview" && markdown && (
        <article className="ide-markdown-preview" aria-label="Markdown preview" tabIndex={0}>
          <Markdown text={documentText ?? buffer.content ?? ""} />
        </article>
      )}
    </div>
  )
}


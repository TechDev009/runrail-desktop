import { AlertCircle, AlertTriangle, AlignLeft, Check, ChevronLeft, ChevronRight, Code2, Columns2, Eye, FileText, GitBranch, GitFork, History, Layers, Lightbulb, MessageSquarePlus, PencilLine, Pin, Play, RotateCcw, ScrollText, Search, SearchCode, Send, ShieldAlert, ShieldCheck, Sparkles, SquareTerminal, TriangleAlert, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { confirmAction, focusComposer, startNewThread } from "../../app/actions"
import { fcgGoToDefinition } from "../../app/fcg"
import { readFileChange } from "../../app/fileChanges"
import { folderRpc } from "../../app/folderGit"
import {
  addIdeReviewComment,
  appendIdeDraftReference,
  clearIdePinnedContext,
  clearIdeReviewComments,
  closeIdeTab,
  formatFencedBlock,
  isSensitiveIdePath,
  openIdeBottomTab,
  openIdeFile,
  removeIdePinnedContext,
  removeIdeReviewComment,
  resolveIdeThreadId,
  setActiveIdeTab,
  setIdeDockOpen,
  setIdeDockWidth,
  setIdeFollowAgent,
  setIdeQuickOpen,
  setIdeSplitTab,
  setIdeTabDirty,
  setIdeTerminalOpen,
  toggleIdePinnedContext,
  useIde,
  type IdeBottomTab,
  type IdePinnedContext,
  type IdeReviewComment,
  type IdeTab,
} from "../../app/ide"
import { logIde, useIdeLogs } from "../../app/ideLogs"
import { installIdeAutoVerifyHook, listRewindCheckpoints, openResolverDraft, protectedPathHits, runIdeAdversarialReview, runIdeVerification, scanSemanticConflicts, toggleIdeSwarmBoard, useIdeSwarm, type SemanticConflict } from "../../app/ideSwarm"
import { openRewind } from "../../app/rewind"
import { get, openThread, set, toast, useApp } from "../../app/store"
import { resetVerificationRetries, setVerifyBeforeDone, useTestingMode } from "../../app/testingMode"
import { getHost, toHostError } from "../../host"
import type { FcgLspCodeAction, FcgLspDiagnostic, FcgLspStatus, FcgLspSymbol } from "../../host/types"
import { basename, shortcut } from "../../lib/format"
import { hasCapability, parseOr, WorkspaceReadSchema, WorkspaceWriteSchema, type GitEntry } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Resizer, Spinner, StatusIcon } from "../common"
import { useGit, useProject, useThread } from "../hooks"
import { diffBufferLines, parsePatchChangedLines, parsePatchHunks, sanitizeLspText, type CodeEditor, type CursorSelectionInfo, type GitDiffHunk, type GitLineChangeKind } from "../inspector/codeEditor"
import { readTerminalText } from "../inspector/TerminalPane"
import { ThreadView } from "../thread/ThreadView"
import { IdeAttentionPopover } from "./IdeAttentionPopover"
import { IdeBottomPanel, type IdeCallsState, type IdeReferencesState } from "./IdeBottomPanel"
import { IdeBreadcrumb } from "./IdeBreadcrumb"
import { IdeQuickOpen } from "./IdeQuickOpen"
import { IdeRenameBar, type RenameTarget } from "./IdeRenameBar"
import { IdeSwarmBoard } from "./IdeSwarmBoard"

/**
 * Full IDE workspace surface: multi-tab CodeMirror 6 editor with FCG LSP hover,
 * inline diagnostics, Go-to-Definition, References, Call Hierarchy, Rename preview,
 * tabbed bottom panel (Terminal · Problems · References · Calls), and right Agent dock.
 *
 * All reads and writes go through the bounded engine (`workspace.read` / `workspace.write`
 * with `baseHash` conflict checks) so agent edits and human edits never silently overwrite.
 */

const unsavedIdeDrafts = new Map<string, { readonly text: string; readonly baseHash: string }>()
const EMPTY_REVIEW_COMMENTS: readonly IdeReviewComment[] = []
const EMPTY_PINNED_CONTEXT: readonly IdePinnedContext[] = []
const FORMAT_ON_SAVE_KEY = "runrail:ide:formatOnSave"
const AUTO_SAVE_DELAY_MS = 750
const LIVE_POLL_MS = 2500

function readFormatOnSave(): boolean {
  try {
    return window.localStorage.getItem(FORMAT_ON_SAVE_KEY) === "1"
  } catch {
    return false
  }
}

interface LoadedBuffer {
  readonly content?: string
  readonly hash?: string
  readonly truncated?: boolean
  readonly error?: string
  readonly loading: boolean
}

async function readBuffer(threadId: string, path: string): Promise<LoadedBuffer> {
  try {
    const parsed = parseOr(WorkspaceReadSchema, await folderRpc(threadId, undefined, "workspace.read", { path, maxBytes: 256 * 1_024 }))
    if (parsed === undefined) return { loading: false, error: "Could not read this file." }
    return {
      loading: false,
      content: parsed.content,
      ...(parsed.hash === undefined ? {} : { hash: parsed.hash }),
      ...(parsed.truncated === undefined ? {} : { truncated: parsed.truncated }),
    }
  } catch (error) {
    return { loading: false, error: toHostError(error).message }
  }
}

export function IdeWorkspace() {
  const threadId = useApp((state) => resolveIdeThreadId(state))
  const thread = useThread(threadId)
  const project = useProject(thread?.projectId ?? useApp.getState().projects[0]?.id)
  const git = useGit(threadId)
  const openTabs = useIde((state) => state.openTabs)
  const activeTabKey = useIde((state) => state.activeTabKey)
  const splitTabKey = useIde((state) => state.splitTabKey)
  const dockOpen = useIde((state) => state.dockOpen)
  const dockWidth = useIde((state) => state.dockWidth)
  const terminalOpen = useIde((state) => state.terminalOpen)
  const bottomTab = useIde((state) => state.bottomTab)
  const terminalHeight = useIde((state) => state.terminalHeight)
  const quickOpen = useIde((state) => state.quickOpen)
  const followAgent = useIde((state) => state.followAgent)
  const swarmBoardOpen = useIdeSwarm((state) => state.boardOpen)
  const reviewComments = useIde((state) => (threadId === undefined ? EMPTY_REVIEW_COMMENTS : state.reviewCommentsByThread[threadId] ?? EMPTY_REVIEW_COMMENTS))
  const pinnedContext = useIde((state) => (threadId === undefined ? EMPTY_PINNED_CONTEXT : state.pinnedContextByThread[threadId] ?? EMPTY_PINNED_CONTEXT))
  const allThreads = useApp((state) => state.threads)
  const allGit = useApp((state) => state.git)
  const activeChangesCount = useApp((state) => (threadId === undefined ? 0 : Object.keys(state.runtime[threadId]?.changes ?? {}).length))
  const siblingRuntimeSig = useApp((state) => {
    const pid = thread?.projectId
    if (pid === undefined) return ""
    return state.threads
      .filter((t) => t.id !== threadId && t.projectId === pid && t.archived !== true)
      .map((t) => {
        const rt = state.runtime[t.id]
        return `${t.id}:${rt?.timeline.status ?? "idle"}:${String(Object.keys(rt?.changes ?? {}).length)}`
      })
      .join("|")
  })

  const [cursor, setCursor] = useState<{ readonly line: number; readonly col: number }>({ line: 1, col: 1 })
  const [lspStatus, setLspStatus] = useState<FcgLspStatus | null>(null)
  const [diagnostics, setDiagnostics] = useState<readonly FcgLspDiagnostic[]>([])
  const [diagNonce, setDiagNonce] = useState(0)
  const [liveDiagText, setLiveDiagText] = useState<string | undefined>(undefined)
  const [references, setReferences] = useState<IdeReferencesState | null>(null)
  const [calls, setCalls] = useState<IdeCallsState | null>(null)
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null)
  const logErrorCount = useIdeLogs((state) => state.entries.filter((e) => e.level === "error").length)
  const [formatOnSave, setFormatOnSave] = useState<boolean>(readFormatOnSave)
  const [outlineOpenNonce, setOutlineOpenNonce] = useState(0)
  const [tabsCanScrollLeft, setTabsCanScrollLeft] = useState(false)
  const [tabsCanScrollRight, setTabsCanScrollRight] = useState(false)
  const testingState = useTestingMode((state) => (threadId === undefined ? undefined : state.byThread[threadId]))
  const guardrails = useIdeSwarm((state) => state.guardrails)
  const [overlapOpen, setOverlapOpen] = useState(false)
  const [verifyOpen, setVerifyOpen] = useState(false)
  const [rewindOpen, setRewindOpen] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [semanticConflicts, setSemanticConflicts] = useState<readonly SemanticConflict[]>([])
  const [semanticLoading, setSemanticLoading] = useState(false)
  const [semanticScanned, setSemanticScanned] = useState(false)
  const [followPulseNonce, setFollowPulseNonce] = useState(0)

  const tabsScrollRef = useRef<HTMLDivElement>(null)
  const overlapBoxRef = useRef<HTMLDivElement>(null)
  const verifyBoxRef = useRef<HTMLDivElement>(null)
  const rewindBoxRef = useRef<HTMLDivElement>(null)
  const semanticSeqRef = useRef(0)

  useEffect(() => installIdeAutoVerifyHook(), [])

  useEffect(() => {
    setVerifyOpen(false)
    setRewindOpen(false)
  }, [threadId])

  useEffect(() => {
    if (!verifyOpen) return
    const onDown = (event: MouseEvent): void => {
      if (verifyBoxRef.current !== null && !verifyBoxRef.current.contains(event.target as Node)) setVerifyOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setVerifyOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    window.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      window.removeEventListener("keydown", onKey)
    }
  }, [verifyOpen])

  useEffect(() => {
    if (!rewindOpen) return
    const onDown = (event: MouseEvent): void => {
      if (rewindBoxRef.current !== null && !rewindBoxRef.current.contains(event.target as Node)) setRewindOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setRewindOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    window.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      window.removeEventListener("keydown", onKey)
    }
  }, [rewindOpen])
  const prevFollowRef = useRef<{ threadId?: string; paths: Set<string>; changeCount: number }>({ paths: new Set(), changeCount: 0 })
  const refsSeqRef = useRef(0)
  const callsSeqRef = useRef(0)
  const lastCallsQueryRef = useRef<{ readonly path: string; readonly line: number; readonly col: number; readonly symbol: string } | null>(null)

  const updateTabsScroll = useCallback((): void => {
    const el = tabsScrollRef.current
    if (el === null) {
      setTabsCanScrollLeft(false)
      setTabsCanScrollRight(false)
      return
    }
    setTabsCanScrollLeft(el.scrollLeft > 2)
    setTabsCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2)
  }, [])

  const activeTab = openTabs.find((tab) => tab.key === activeTabKey)
  const splitTab = splitTabKey !== undefined && splitTabKey !== activeTabKey ? openTabs.find((tab) => tab.key === splitTabKey) : undefined
  const workspaceRoot = project && project.remote === undefined ? thread?.worktree?.cwd ?? project.path : undefined

  const changedPaths = useMemo(
    () => (git.status?.entries ?? []).filter((e) => e.index !== "D" && e.worktree !== "D" && !isSensitiveIdePath(e.path)).map((e) => e.path),
    [git.status?.entries],
  )
  const protectedHits = useMemo(
    () => protectedPathHits(changedPaths, guardrails.protectedPaths),
    [changedPaths, guardrails.protectedPaths],
  )
  const overFileLimit = changedPaths.length > guardrails.maxFilesPerTurn

  // Section 2 + Phase 2: Worktree Collision Radar — track sibling changed paths for both direct overlaps and lazy FCG semantic scans.
  const siblingChanges = useMemo(() => {
    if (threadId === undefined || thread === undefined) return []
    const siblings = allThreads.filter((t) => t.id !== threadId && t.projectId === thread.projectId && t.archived !== true)
    if (siblings.length === 0) return []
    const runtimeSnapshot = get().runtime
    const out: {
      readonly threadId: string
      readonly title: string
      readonly branch: string
      readonly status: ReturnType<typeof useApp.getState>["runtime"][string]["timeline"]["status"]
      readonly paths: readonly string[]
    }[] = []
    for (const sib of siblings) {
      const sibPaths = new Set<string>()
      for (const entry of allGit[sib.id]?.status?.entries ?? []) {
        if (entry.index !== "D" && entry.worktree !== "D" && !isSensitiveIdePath(entry.path)) sibPaths.add(entry.path)
      }
      const changes = runtimeSnapshot[sib.id]?.changes
      if (changes !== undefined) {
        for (const turn of Object.values(changes)) {
          for (const p of turn.paths) {
            if (!isSensitiveIdePath(p)) sibPaths.add(p)
          }
        }
      }
      if (sibPaths.size === 0) continue
      out.push({
        threadId: sib.id,
        title: sib.titled ? sib.title : "New thread",
        branch: sib.worktree?.branch ?? allGit[sib.id]?.status?.branch ?? "HEAD",
        status: runtimeSnapshot[sib.id]?.timeline.status ?? "idle",
        paths: [...sibPaths],
      })
    }
    return out
  }, [threadId, thread, allThreads, allGit, siblingRuntimeSig])

  const worktreeOverlaps = useMemo(() => {
    if (changedPaths.length === 0 || siblingChanges.length === 0) return []
    const mySet = new Set(changedPaths)
    const byFile = new Map<string, { readonly threadId: string; readonly title: string; readonly branch: string; readonly status: ReturnType<typeof useApp.getState>["runtime"][string]["timeline"]["status"] }[]>()
    for (const sib of siblingChanges) {
      for (const path of sib.paths) {
        if (!mySet.has(path)) continue
        const list = byFile.get(path) ?? []
        list.push({ threadId: sib.threadId, title: sib.title, branch: sib.branch, status: sib.status })
        byFile.set(path, list)
      }
    }
    return [...byFile.entries()].map(([path, threads]) => ({ path, threads })).slice(0, 30)
  }, [changedPaths, siblingChanges])

  useEffect(() => {
    semanticSeqRef.current += 1
    setSemanticConflicts([])
    setSemanticScanned(false)
    setSemanticLoading(false)
  }, [threadId, workspaceRoot, changedPaths.length, siblingChanges.length])

  const runSemanticScan = (): void => {
    if (workspaceRoot === undefined || changedPaths.length === 0 || siblingChanges.length === 0) return
    const seq = ++semanticSeqRef.current
    setSemanticLoading(true)
    void scanSemanticConflicts(workspaceRoot, changedPaths, siblingChanges)
      .then((hits) => {
        if (semanticSeqRef.current !== seq) return
        setSemanticConflicts(hits)
        setSemanticScanned(true)
        setSemanticLoading(false)
      })
      .catch(() => {
        if (semanticSeqRef.current !== seq) return
        setSemanticConflicts([])
        setSemanticScanned(true)
        setSemanticLoading(false)
      })
  }

  useEffect(() => {
    if (!overlapOpen) return
    const onDown = (event: MouseEvent): void => {
      if (overlapBoxRef.current !== null && !overlapBoxRef.current.contains(event.target as Node)) setOverlapOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setOverlapOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    window.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      window.removeEventListener("keydown", onKey)
    }
  }, [overlapOpen])

  // Section 1: Follow-the-Agent — open newly modified non-sensitive files and pulse their changed lines.
  useEffect(() => {
    if (threadId === undefined) return
    const activeRuntimeChanges = get().runtime[threadId]?.changes
    const changeEntries = activeRuntimeChanges === undefined ? [] : Object.values(activeRuntimeChanges)
    const totalTurns = activeChangesCount
    const prev = prevFollowRef.current
    if (prev.threadId !== threadId) {
      prevFollowRef.current = { threadId, paths: new Set(changedPaths), changeCount: totalTurns }
      return
    }
    const newlyChanged: string[] = []
    for (const p of changedPaths) {
      if (!prev.paths.has(p)) newlyChanged.push(p)
    }
    if (newlyChanged.length === 0 && totalTurns > prev.changeCount) {
      const latestTurn = changeEntries[changeEntries.length - 1]
      for (const p of latestTurn?.paths ?? []) {
        if (!isSensitiveIdePath(p)) newlyChanged.push(p)
      }
    }
    prevFollowRef.current = { threadId, paths: new Set(changedPaths), changeCount: totalTurns }
    if (!followAgent || newlyChanged.length === 0) return
    const target = newlyChanged[newlyChanged.length - 1]
    if (target !== undefined) {
      openIdeFile(threadId, target)
      setFollowPulseNonce((n) => n + 1)
    }
  }, [threadId, followAgent, changedPaths, activeChangesCount])

  const sendAllReviewComments = (): void => {
    if (threadId === undefined || reviewComments.length === 0) return
    const lines = reviewComments.map((item, idx) => {
      const loc = item.endLine > item.startLine ? `@${item.path}:L${item.startLine}-L${item.endLine}` : `@${item.path}:L${item.startLine}`
      return `${idx + 1}. ${loc} — ${item.comment}`
    })
    const block = `Please address these ${reviewComments.length} inline review comment${reviewComments.length === 1 ? "" : "s"}:\n${lines.join("\n")}`
    const prev = get().drafts[threadId] ?? ""
    const next = prev.trim().length > 0 ? `${prev}\n\n${block}` : block
    if (next.length > 24_000) {
      toast("error", "Draft is too long to append all review comments.")
      return
    }
    set({ drafts: { ...get().drafts, [threadId]: next } })
    clearIdeReviewComments(threadId)
    setIdeDockOpen(true)
    focusComposer()
  }

  const attachPinnedContextToDraft = (): void => {
    if (threadId === undefined || pinnedContext.length === 0) return
    const sections: string[] = []
    for (const item of pinnedContext) {
      if (item.kind === "file" && item.path !== undefined && !isSensitiveIdePath(item.path)) {
        sections.push(`- File: @${item.path}`)
      } else if (item.kind === "symbol" && item.path !== undefined && !isSensitiveIdePath(item.path)) {
        const loc = item.line !== undefined ? `@${item.path}:L${item.line}` : `@${item.path}`
        sections.push(`- Symbol: ${item.symbol ?? item.label} (${loc})`)
      } else if (item.kind === "terminal" && item.terminalId !== undefined) {
        const { text } = readTerminalText(item.terminalId, 50)
        if (text.length > 0) {
          sections.push(`- ${item.label} output:\n${formatFencedBlock(text, 4_000)}`)
        } else {
          sections.push(`- ${item.label} (no output yet)`)
        }
      }
    }
    if (sections.length === 0) return
    const block = `Pinned workspace context:\n${sections.join("\n")}`
    const prev = get().drafts[threadId] ?? ""
    const next = prev.trim().length > 0 ? `${prev}\n\n${block}` : block
    if (next.length > 24_000) {
      toast("error", "Draft is too long to attach all pinned context.")
      return
    }
    set({ drafts: { ...get().drafts, [threadId]: next } })
    setIdeDockOpen(true)
    focusComposer()
    toast("info", `Attached ${sections.length} pinned context item${sections.length === 1 ? "" : "s"} to draft.`)
  }

  const toggleFormatOnSave = useCallback((): void => {
    setFormatOnSave((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(FORMAT_ON_SAVE_KEY, next ? "1" : "0")
      } catch {
        // Ignore storage errors in restricted contexts.
      }
      return next
    })
  }, [])

  // Global IDE shortcuts: Cmd+Shift+F (project search), Cmd+Shift+O (in-file symbol outline).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === "f") {
        if (threadId === undefined) return
        event.preventDefault()
        setIdeQuickOpen(true)
      } else if (key === "o") {
        if (activeTab === undefined) return
        event.preventDefault()
        setOutlineOpenNonce((n) => n + 1)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [threadId, activeTab])

  // Garbage-collect orphaned unsaved drafts whenever tabs are evicted or closed.
  useEffect(() => {
    const liveKeys = new Set(openTabs.map((tab) => tab.key))
    for (const key of unsavedIdeDrafts.keys()) {
      if (!liveKeys.has(key)) unsavedIdeDrafts.delete(key)
    }
  }, [openTabs])

  useEffect(() => {
    const el = tabsScrollRef.current
    if (el === null) return
    updateTabsScroll()
    const observer = new ResizeObserver(updateTabsScroll)
    observer.observe(el)
    return () => observer.disconnect()
  }, [openTabs.length, updateTabsScroll])

  useEffect(() => {
    const el = tabsScrollRef.current
    if (el === null || activeTabKey === undefined) return
    const activeEl = el.querySelector<HTMLElement>(".ide-tab.is-active")
    activeEl?.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" })
    window.requestAnimationFrame(updateTabsScroll)
  }, [activeTabKey, openTabs.length, updateTabsScroll])

  useEffect(() => {
    setRenameTarget(null)
    setLiveDiagText(undefined)
  }, [activeTab?.key])

  useEffect(() => {
    if (workspaceRoot === undefined) {
      setLspStatus(null)
      return
    }
    const host = getHost()
    if (host.fcgLspStatus === undefined) return
    let live = true
    void host
      .fcgLspStatus(workspaceRoot)
      .then((status) => {
        if (live) {
          setLspStatus(status)
          logIde("lsp", "info", "status", status?.available ? `FCG LSP ready (${String(status.active_servers ?? 0)} active)` : "FCG LSP unavailable; using FCG graph")
        }
      })
      .catch(() => {
        if (live) setLspStatus(null)
      })
    return () => {
      live = false
    }
  }, [workspaceRoot])

  useEffect(() => {
    if (workspaceRoot === undefined || activeTab === undefined) {
      setDiagnostics([])
      return
    }
    const host = getHost()
    const fetchDiagnostics = host.fcgLspDiagnostics
    if (fetchDiagnostics === undefined) return
    let live = true
    const delay = liveDiagText === undefined ? 0 : 450
    const timer = window.setTimeout(() => {
      void fetchDiagnostics({
        root: workspaceRoot,
        path: activeTab.path,
        limit: 150,
        ...(liveDiagText === undefined ? {} : { text: liveDiagText }),
      })
        .then((items) => {
          if (live) setDiagnostics(Array.isArray(items) ? items : [])
        })
        .catch(() => {
          if (live) setDiagnostics([])
        })
    }, delay)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [workspaceRoot, activeTab?.path, diagNonce, liveDiagText])

  const handleFindReferences = useCallback(
    (path: string, line: number, col: number, symbol: string): void => {
      if (workspaceRoot === undefined) return
      const host = getHost()
      openIdeBottomTab("references")
      if (host.fcgLspReferences === undefined) {
        setReferences({ symbol, loading: false, items: [], error: "FCG LSP references unavailable in this host." })
        return
      }
      const seq = ++refsSeqRef.current
      setReferences({ symbol, loading: true, items: [] })
      void host
        .fcgLspReferences({ root: workspaceRoot, path, line, col, includeDeclaration: true, limit: 150 })
        .then((items) => {
          if (refsSeqRef.current === seq) setReferences({ symbol, loading: false, items: Array.isArray(items) ? items : [] })
        })
        .catch((err) => {
          if (refsSeqRef.current === seq) setReferences({ symbol, loading: false, items: [], error: toHostError(err).message })
        })
    },
    [workspaceRoot],
  )

  const handleFindCalls = useCallback(
    (path: string, line: number, col: number, symbol: string, direction: "incoming" | "outgoing" = "incoming"): void => {
      if (workspaceRoot === undefined) return
      const host = getHost()
      lastCallsQueryRef.current = { path, line, col, symbol }
      openIdeBottomTab("calls")
      if (host.fcgLspCalls === undefined) {
        setCalls({ symbol, direction, loading: false, items: [], error: "FCG LSP call hierarchy unavailable in this host." })
        return
      }
      const seq = ++callsSeqRef.current
      setCalls({ symbol, direction, loading: true, items: [] })
      void host
        .fcgLspCalls({ root: workspaceRoot, path, line, col, direction, limit: 100 })
        .then((items) => {
          if (callsSeqRef.current === seq) setCalls({ symbol, direction, loading: false, items: Array.isArray(items) ? items : [] })
        })
        .catch((err) => {
          if (callsSeqRef.current === seq) setCalls({ symbol, direction, loading: false, items: [], error: toHostError(err).message })
        })
    },
    [workspaceRoot],
  )

  const requestCloseTab = (tab: IdeTab): void => {
    if (!tab.dirty) {
      unsavedIdeDrafts.delete(tab.key)
      closeIdeTab(tab.key)
      return
    }
    confirmAction({
      title: `Close ${basename(tab.path)}?`,
      body: "Your unsaved edits to this file will be discarded.",
      confirm: "Discard and close",
      danger: true,
      onConfirm: () => {
        unsavedIdeDrafts.delete(tab.key)
        closeIdeTab(tab.key)
      },
    })
  }

  const branchLabel = thread?.worktree?.branch ?? git.status?.branch ?? (project?.git ? "HEAD" : "Local")
  const errorCount = diagnostics.filter((d) => d.severity.toLowerCase() === "error").length
  const warnCount = diagnostics.filter((d) => d.severity.toLowerCase() === "warning").length
  const gitStatusMap = useMemo(() => {
    const map = new Map<string, GitEntry>()
    for (const entry of git.status?.entries ?? []) map.set(entry.path, entry)
    return map
  }, [git.status?.entries])
  const tabGitClass = (entry: GitEntry | undefined): string | undefined => {
    if (entry === undefined) return undefined
    if (entry.conflicted) return "change-U"
    if (entry.untracked) return "change-U"
    const code = entry.index !== "." && entry.index !== " " ? entry.index : entry.worktree
    if (code === "A") return "change-A"
    if (code === "D") return "change-D"
    if (code === "R") return "change-R"
    return "change-M"
  }

  return (
    <div className="ide-workspace">
      <div className="ide-topbar" data-tauri-drag-region>
        <div className="ide-tabs-wrap">
          {tabsCanScrollLeft && (
            <button
              type="button"
              className="ide-tabs-scroll-btn"
              aria-label="Scroll tabs left"
              onClick={() => tabsScrollRef.current?.scrollBy({ left: -220, behavior: "smooth" })}
            >
              <ChevronLeft size={14} />
            </button>
          )}
          <div
            ref={tabsScrollRef}
            className="ide-tabs"
            role="tablist"
            aria-label="Open files"
            onScroll={updateTabsScroll}
            onWheel={(event) => {
              const el = tabsScrollRef.current
              if (el === null || el.scrollWidth <= el.clientWidth) return
              if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
                el.scrollLeft += event.deltaY
                event.preventDefault()
              }
            }}
          >
            {openTabs.map((tab) => {
              const sensitive = isSensitiveIdePath(tab.path)
              const isPinned = !sensitive && pinnedContext.some((p) => p.kind === "file" && p.path === tab.path)
              return (
                <div
                  key={tab.key}
                  role="tab"
                  aria-selected={tab.key === activeTabKey}
                  className={cx("ide-tab", tab.key === activeTabKey && "is-active")}
                  title={tab.path}
                >
                  <button
                    type="button"
                    className="ide-tab-btn"
                    onClick={() => {
                      if (followAgent && tab.key !== activeTabKey) {
                        setIdeFollowAgent(false)
                        toast("info", "Paused Follow-the-Agent.")
                      }
                      setActiveIdeTab(tab.key)
                    }}
                  >
                    <FileText size={13} className="ide-tab-icon" />
                    <span className={cx("ide-tab-label", tabGitClass(gitStatusMap.get(tab.path)))}>{basename(tab.path)}</span>
                    {tab.dirty && <span className="ide-tab-dirty" aria-label="Unsaved changes" />}
                  </button>
                  {!sensitive && (
                    <button
                      type="button"
                      className={cx("ide-tab-pin", isPinned && "is-pinned")}
                      title={isPinned ? `Unpin ${basename(tab.path)} from Agent context` : `Pin ${basename(tab.path)} to Agent context`}
                      aria-label={isPinned ? `Unpin ${basename(tab.path)}` : `Pin ${basename(tab.path)}`}
                      onClick={(event) => {
                        event.stopPropagation()
                        const res = toggleIdePinnedContext(tab.threadId, { kind: "file", label: basename(tab.path), path: tab.path })
                        if (res === "limit") toast("info", "Pinned context limit reached (12 items).")
                      }}
                    >
                      <Pin size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="ide-tab-close"
                    aria-label={`Close ${basename(tab.path)}`}
                    onClick={() => requestCloseTab(tab)}
                  >
                    <X size={12} />
                  </button>
                </div>
              )
            })}
          </div>
          {tabsCanScrollRight && (
            <button
              type="button"
              className="ide-tabs-scroll-btn"
              aria-label="Scroll tabs right"
              onClick={() => tabsScrollRef.current?.scrollBy({ left: 220, behavior: "smooth" })}
            >
              <ChevronRight size={14} />
            </button>
          )}
        </div>

        <div className="ide-topbar-actions">
          <IconButton
            label={swarmBoardOpen ? "Back to Editor" : "Swarm Mission Control"}
            size="sm"
            active={swarmBoardOpen}
            disabled={project === undefined}
            onClick={toggleIdeSwarmBoard}
          >
            <Layers size={14} />
          </IconButton>
          <IconButton
            label="Quick Open files & symbols"
            kbd="mod+p"
            size="sm"
            active={quickOpen}
            disabled={threadId === undefined}
            onClick={() => setIdeQuickOpen(!quickOpen)}
          >
            <Search size={14} />
          </IconButton>
          <IconButton
            label={
              splitTab !== undefined
                ? "Close split editor"
                : openTabs.length < 2
                  ? "Open a second file to split editor"
                  : "Split editor side-by-side"
            }
            size="sm"
            active={splitTab !== undefined}
            disabled={splitTab === undefined && openTabs.length < 2}
            onClick={() => {
              if (splitTab !== undefined) {
                setIdeSplitTab(undefined)
                return
              }
              const other = openTabs.find((tab) => tab.key !== activeTabKey)
              if (other !== undefined) setIdeSplitTab(other.key)
            }}
          >
            <Columns2 size={14} />
          </IconButton>
        </div>
      </div>

      <div className="ide-stage">
        <div className="ide-editor-column">
          {renameTarget !== null && workspaceRoot !== undefined && threadId !== undefined && (
            <IdeRenameBar
              threadId={threadId}
              workspaceRoot={workspaceRoot}
              target={renameTarget}
              onClose={() => setRenameTarget(null)}
            />
          )}

          {threadId !== undefined && reviewComments.length > 0 && (
            <div className="ide-review-queue" role="region" aria-label="Queued review comments">
              <span className="ide-review-queue-label">
                <MessageSquarePlus size={12} />
                <span>{reviewComments.length} queued</span>
              </span>
              <div className="ide-review-chips">
                {reviewComments.map((rc) => (
                  <span key={rc.id} className="ide-review-chip" title={rc.comment}>
                    <button
                      type="button"
                      className="ide-review-chip-btn"
                      onClick={() => openIdeFile(threadId, rc.path, rc.startLine)}
                    >
                      {basename(rc.path)}:{rc.startLine}
                    </button>
                    <button
                      type="button"
                      className="ide-review-chip-rm"
                      aria-label="Remove review comment"
                      onClick={() => removeIdeReviewComment(threadId, rc.id)}
                    >
                      <X size={10} />
                    </button>
                  </span>
                ))}
              </div>
              <div className="ide-review-queue-actions">
                <button type="button" className="ide-agent-action" onClick={sendAllReviewComments}>
                  <Send size={11} /> Send all
                </button>
                <button type="button" className="ide-pin-btn" onClick={() => clearIdeReviewComments(threadId)}>
                  Clear
                </button>
              </div>
            </div>
          )}

          <div className="ide-editor-main">
            {swarmBoardOpen ? (
              <IdeSwarmBoard projectId={project?.id} activeThreadId={threadId} />
            ) : activeTab === undefined ? (
              <EmptyState icon={<Code2 size={22} />} title="Runrail IDE">
                Pick a file from the left tree, press {shortcut("mod+p")} to quick-open files or @symbols, or keep editing alongside your active Agent thread on the right.
                {threadId === undefined && project !== undefined && (
                  <div className="empty-actions">
                    <Button variant="primary" size="sm" onClick={() => startNewThread(project.id)}>
                      New thread in {project.name}
                    </Button>
                  </div>
                )}
              </EmptyState>
            ) : splitTab !== undefined ? (
              <div className="ide-editor-split">
                <div className="ide-editor-pane">
                  <IdeCodeBuffer
                    key={activeTab.key}
                    tab={activeTab}
                    projectId={thread?.projectId}
                    workspaceRoot={workspaceRoot}
                    diagnostics={diagnostics}
                    formatOnSave={formatOnSave}
                    outlineOpenNonce={outlineOpenNonce}
                    followPulseNonce={followPulseNonce}
                    onSaved={() => {
                      setLiveDiagText(undefined)
                      setDiagNonce((n) => n + 1)
                    }}
                    onBufferChange={(text) => {
                      if (followAgent) {
                        setIdeFollowAgent(false)
                        toast("info", "Paused Follow-the-Agent while you edit.")
                      }
                      setLiveDiagText(text)
                    }}
                    onCursorChange={(line, col) => setCursor({ line, col })}
                    onFindReferences={(line, col, symbol) => handleFindReferences(activeTab.path, line, col, symbol)}
                    onRenameSymbol={(line, col, symbol) => setRenameTarget({ path: activeTab.path, line, col, symbol })}
                  />
                </div>
                <div className="ide-editor-pane">
                  <IdeCodeBuffer
                    key={splitTab.key}
                    tab={splitTab}
                    projectId={thread?.projectId}
                    workspaceRoot={workspaceRoot}
                    diagnostics={[]}
                    formatOnSave={formatOnSave}
                    onSaved={() => setDiagNonce((n) => n + 1)}
                    onCursorChange={() => undefined}
                    onFindReferences={(line, col, symbol) => handleFindReferences(splitTab.path, line, col, symbol)}
                    onRenameSymbol={(line, col, symbol) => setRenameTarget({ path: splitTab.path, line, col, symbol })}
                    onCloseSplit={() => setIdeSplitTab(undefined)}
                  />
                </div>
              </div>
            ) : (
              <IdeCodeBuffer
                key={activeTab.key}
                tab={activeTab}
                projectId={thread?.projectId}
                workspaceRoot={workspaceRoot}
                diagnostics={diagnostics}
                formatOnSave={formatOnSave}
                outlineOpenNonce={outlineOpenNonce}
                followPulseNonce={followPulseNonce}
                onSaved={() => {
                  setLiveDiagText(undefined)
                  setDiagNonce((n) => n + 1)
                }}
                onBufferChange={(text) => {
                  if (followAgent) {
                    setIdeFollowAgent(false)
                    toast("info", "Paused Follow-the-Agent while you edit.")
                  }
                  setLiveDiagText(text)
                }}
                onCursorChange={(line, col) => setCursor({ line, col })}
                onFindReferences={(line, col, symbol) => handleFindReferences(activeTab.path, line, col, symbol)}
                onRenameSymbol={(line, col, symbol) => setRenameTarget({ path: activeTab.path, line, col, symbol })}
              />
            )}
          </div>

          {terminalOpen && threadId !== undefined && (
            <IdeBottomPanel
              threadId={threadId}
              height={terminalHeight}
              activeTab={bottomTab}
              activeFilePath={activeTab?.path}
              workspaceRoot={workspaceRoot}
              changedPaths={changedPaths}
              diagnostics={diagnostics}
              references={references}
              calls={calls}
              onCallsDirection={(direction) => {
                const last = lastCallsQueryRef.current
                if (last !== null) handleFindCalls(last.path, last.line, last.col, last.symbol, direction)
              }}
            />
          )}
        </div>

        {dockOpen && (
          <aside className="ide-dock" style={{ width: dockWidth }} aria-label="Agent thread panel">
            <Resizer side="left" width={dockWidth} min={300} max={640} onResize={setIdeDockWidth} />
            {threadId !== undefined && pinnedContext.length > 0 && (
              <div className="ide-pinned-bar" role="region" aria-label="Pinned Agent context">
                <div className="ide-pinned-head">
                  <span className="ide-pinned-title">
                    <Pin size={11} />
                    <span>Pinned context ({pinnedContext.length})</span>
                  </span>
                  <div className="ide-pinned-actions">
                    <button type="button" className="ide-agent-action" onClick={attachPinnedContextToDraft} title="Insert pinned files, symbols, and terminal output into composer">
                      <Sparkles size={11} /> Attach
                    </button>
                    <button type="button" className="ide-pin-btn" onClick={() => clearIdePinnedContext(threadId)}>
                      Clear
                    </button>
                  </div>
                </div>
                <div className="ide-pinned-chips">
                  {pinnedContext.map((item: IdePinnedContext) => (
                    <span key={item.id} className={cx("ide-pinned-chip", `is-${item.kind}`)} title={item.path ?? item.label}>
                      <button
                        type="button"
                        className="ide-pinned-chip-btn"
                        onClick={() => {
                          if (item.path !== undefined) openIdeFile(threadId, item.path, item.line)
                          else if (item.kind === "terminal") openIdeBottomTab("terminal")
                        }}
                      >
                        {item.kind === "terminal" ? <SquareTerminal size={10} /> : <FileText size={10} />}
                        <span>{item.label}</span>
                      </button>
                      <button
                        type="button"
                        className="ide-pinned-chip-rm"
                        aria-label={`Remove ${item.label}`}
                        onClick={() => removeIdePinnedContext(threadId, item.id)}
                      >
                        <X size={10} />
                      </button>
                    </span>
                  ))}
                </div>
              </div>
            )}
            <ThreadView />
          </aside>
        )}
      </div>

      <footer className="ide-statusbar" aria-label="Editor status">
        <div className="ide-sb-group">
          <span className="ide-sb-btn ide-sb-branch" title={`Branch: ${branchLabel}`}>
            <GitBranch size={13} />
            <span>{branchLabel}</span>
          </span>
          <span className="ide-sb-divider" aria-hidden />
          {activeTab !== undefined && (
            <button
              type="button"
              className="ide-sb-btn"
              title="Open Problems"
              onClick={() => openIdeBottomTab("problems")}
            >
              {errorCount === 0 && warnCount === 0 ? (
                <span className="ide-sb-clean">
                  <Check size={12} /> 0
                </span>
              ) : (
                <>
                  {errorCount > 0 && (
                    <span className="ide-sb-err">
                      <AlertCircle size={12} /> {errorCount}
                    </span>
                  )}
                  {warnCount > 0 && (
                    <span className="ide-sb-warn">
                      <AlertTriangle size={12} /> {warnCount}
                    </span>
                  )}
                </>
              )}
            </button>
          )}
          <span
            className={cx("ide-sb-btn", "ide-sb-lsp", lspStatus?.available && "is-ready")}
            title={lspStatus?.available ? `FCG LSP · ${String(lspStatus.active_servers ?? 0)} active` : "FCG Graph"}
          >
            <span className="ide-status-dot" />
            <span>{lspStatus?.available ? "FCG LSP" : "FCG Graph"}</span>
          </span>
          {(worktreeOverlaps.length > 0 || (changedPaths.length > 0 && siblingChanges.length > 0)) && (
            <div ref={overlapBoxRef} className="ide-overlap-wrap">
              <button
                type="button"
                className={cx("ide-sb-btn", (worktreeOverlaps.length > 0 || semanticConflicts.length > 0) && "ide-sb-overlap", overlapOpen && "is-active")}
                title="Worktree Collision Radar & FCG Semantic Conflict Scan"
                aria-expanded={overlapOpen}
                onClick={() => setOverlapOpen((v) => !v)}
              >
                <AlertTriangle size={12} />
                <span>
                  {worktreeOverlaps.length > 0
                    ? `${String(worktreeOverlaps.length)} overlap${worktreeOverlaps.length === 1 ? "" : "s"}`
                    : semanticConflicts.length > 0
                      ? `${String(semanticConflicts.length)} semantic`
                      : "Radar"}
                </span>
              </button>
              {overlapOpen && (
                <div className="ide-overlap-popover" role="dialog" aria-label="Worktree file overlaps">
                  <div className="ide-overlap-head">
                    <span>Worktree Collision Radar</span>
                    {workspaceRoot !== undefined && (
                      <button
                        type="button"
                        className="ide-pin-btn"
                        disabled={semanticLoading}
                        onClick={runSemanticScan}
                      >
                        {semanticLoading ? <Spinner size={10} /> : <Sparkles size={10} />}
                        <span>FCG Scan</span>
                      </button>
                    )}
                  </div>
                  <div className="ide-overlap-list">
                    {worktreeOverlaps.length === 0 && (
                      <div className="sidebar-note">No direct file overlaps with sibling worktrees.</div>
                    )}
                    {worktreeOverlaps.map((ov) => (
                      <div key={ov.path} className="ide-overlap-item">
                        <button
                          type="button"
                          className="ide-overlap-file"
                          onClick={() => {
                            if (threadId !== undefined) openIdeFile(threadId, ov.path)
                            setOverlapOpen(false)
                          }}
                        >
                          <FileText size={12} />
                          <span>{ov.path}</span>
                        </button>
                        <div className="ide-overlap-siblings">
                          {ov.threads.map((sib) => (
                            <div key={sib.threadId} className="ide-overlap-sib-row">
                              <button
                                type="button"
                                className="ide-overlap-sib"
                                title={`Switch to ${sib.title} (${sib.branch})`}
                                onClick={() => {
                                  setOverlapOpen(false)
                                  openThread(sib.threadId)
                                }}
                              >
                                {sib.status !== "idle" && <StatusIcon status={sib.status} size={11} />}
                                <span className="ide-overlap-sib-name">{sib.title}</span>
                                <span className="ide-overlap-sib-branch">{sib.branch}</span>
                              </button>
                              {threadId !== undefined && (
                                <button
                                  type="button"
                                  className="ide-overlap-resolve"
                                  title="Draft reconciliation prompt comparing both diffs"
                                  onClick={() => {
                                    setOverlapOpen(false)
                                    void openResolverDraft(threadId, ov.path, sib.threadId)
                                  }}
                                >
                                  Resolve
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                    {semanticScanned && (
                      <div className="ide-overlap-sec">
                        <div className="ide-overlap-sec-title">FCG Semantic Blast-Radius ({semanticConflicts.length})</div>
                        {semanticConflicts.length === 0 ? (
                          <div className="sidebar-note">No transitive cross-worktree conflicts detected.</div>
                        ) : (
                          semanticConflicts.map((sc) => (
                            <div key={sc.path} className="ide-overlap-item">
                              <button
                                type="button"
                                className="ide-overlap-file"
                                onClick={() => {
                                  if (threadId !== undefined) openIdeFile(threadId, sc.path)
                                  setOverlapOpen(false)
                                }}
                              >
                                <FileText size={12} />
                                <span>{sc.path}</span>
                              </button>
                              <div className="ide-overlap-siblings">
                                {sc.siblings.map((sib) => (
                                  <div key={sib.threadId} className="ide-overlap-sib-row">
                                    <button
                                      type="button"
                                      className="ide-overlap-sib"
                                      onClick={() => {
                                        setOverlapOpen(false)
                                        openThread(sib.threadId)
                                      }}
                                    >
                                      <span className="ide-overlap-sib-name">{sib.title}</span>
                                      <span className="ide-overlap-sib-branch">{sib.branch}</span>
                                    </button>
                                    {threadId !== undefined && (
                                      <button
                                        type="button"
                                        className="ide-overlap-resolve"
                                        onClick={() => {
                                          setOverlapOpen(false)
                                          void openResolverDraft(threadId, sc.path, sib.threadId)
                                        }}
                                      >
                                        Resolve
                                      </button>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
          <button
            type="button"
            className={cx("ide-sb-btn", "ide-sb-follow", followAgent && "is-on")}
            title={followAgent ? "Follow-the-Agent: On (auto-opens files modified by the active agent)" : "Follow-the-Agent: Off"}
            aria-pressed={followAgent}
            disabled={threadId === undefined}
            onClick={() => setIdeFollowAgent(!followAgent)}
          >
            <Eye size={12} />
            <span>Follow</span>
          </button>
          {threadId !== undefined && workspaceRoot !== undefined && (
            <div ref={verifyBoxRef} className="ide-overlap-wrap">
              <button
                type="button"
                className={cx(
                  "ide-sb-btn",
                  "ide-sb-verify",
                  testingState?.status === "passed" && "is-pass",
                  (testingState?.status === "failed" || testingState?.status === "halted") && "is-fail",
                  testingState?.status === "running" && "is-running",
                  testingState?.verifyBeforeDone && testingState.status === "idle" && "is-on",
                  verifyOpen && "is-active",
                )}
                title="Per-worktree Auto-Verify Gate & Adversarial Review"
                aria-expanded={verifyOpen}
                onClick={() => setVerifyOpen((v) => !v)}
              >
                {testingState?.status === "running" ? <Spinner size={11} /> : <ShieldCheck size={12} />}
                <span>
                  {testingState?.status === "running"
                    ? "Verifying…"
                    : testingState?.status === "passed"
                      ? "Verified"
                      : testingState?.status === "halted"
                        ? "Halted"
                        : testingState?.status === "failed"
                          ? `Fail ${String(testingState.retriesUsed)}/${String(testingState.maxRetries)}`
                          : testingState?.verifyBeforeDone
                            ? "Auto-Verify"
                            : "Verify"}
                </span>
              </button>
              {verifyOpen && (
                <div className="ide-overlap-popover ide-verify-popover" role="dialog" aria-label="Verification and review controls">
                  <div className="ide-overlap-head">
                    <span>Verification Gate</span>
                    <span className="muted">{testingState?.status ?? "idle"}</span>
                  </div>
                  <div className="ide-overlap-list">
                    <label className="ide-verify-toggle">
                      <input
                        type="checkbox"
                        checked={testingState?.verifyBeforeDone === true}
                        onChange={(e) => setVerifyBeforeDone(threadId, e.target.checked)}
                      />
                      <span>Auto-verify after every agent turn (max {String(testingState?.maxRetries ?? 3)} retries)</span>
                    </label>
                    {testingState?.haltedReason !== undefined && (
                      <div className="ide-verify-halt">{testingState.haltedReason}</div>
                    )}
                    <div className="ide-verify-actions">
                      <button
                        type="button"
                        className="ide-agent-action"
                        disabled={testingState?.status === "running"}
                        onClick={() => {
                          setVerifyOpen(false)
                          void runIdeVerification(threadId, workspaceRoot, "suite", false)
                        }}
                      >
                        <Play size={11} /> Run Verify
                      </button>
                      <button
                        type="button"
                        className="ide-pin-btn"
                        disabled={reviewing}
                        onClick={() => {
                          setReviewing(true)
                          setVerifyOpen(false)
                          void runIdeAdversarialReview(threadId, workspaceRoot).finally(() => setReviewing(false))
                        }}
                      >
                        <Sparkles size={11} /> Adversarial Review
                      </button>
                      {((testingState?.retriesUsed ?? 0) > 0 || testingState?.status === "halted") && (
                        <button
                          type="button"
                          className="ide-pin-btn"
                          onClick={() => resetVerificationRetries(threadId)}
                        >
                          <RotateCcw size={10} /> Reset
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
          {(protectedHits.length > 0 || overFileLimit) && (
            <button
              type="button"
              className="ide-sb-btn ide-sb-guardrail"
              title={[
                protectedHits.length > 0 ? `Protected paths modified: ${protectedHits.slice(0, 5).join(", ")}` : "",
                overFileLimit ? `${String(changedPaths.length)} files changed (limit ${String(guardrails.maxFilesPerTurn)})` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
              onClick={() => {
                if (!swarmBoardOpen) toggleIdeSwarmBoard()
              }}
            >
              <ShieldAlert size={12} />
              <span>
                {protectedHits.length > 0
                  ? `${String(protectedHits.length)} protected`
                  : `${String(changedPaths.length)}/${String(guardrails.maxFilesPerTurn)} files`}
              </span>
            </button>
          )}
          {threadId !== undefined && (
            <div ref={rewindBoxRef} className="ide-overlap-wrap">
              <button
                type="button"
                className={cx("ide-sb-btn", rewindOpen && "is-active")}
                title="Turn Checkpoints & Instant Rewind"
                aria-expanded={rewindOpen}
                onClick={() => setRewindOpen((v) => !v)}
              >
                <History size={12} />
                <span>Rewind</span>
              </button>
              {rewindOpen && (
                <div className="ide-overlap-popover" role="dialog" aria-label="Turn checkpoints">
                  <div className="ide-overlap-head">
                    <span>Turn Checkpoints</span>
                    <span className="muted">Rewind</span>
                  </div>
                  <div className="ide-overlap-list">
                    {(() => {
                      const checkpoints = listRewindCheckpoints(threadId)
                      if (checkpoints.length === 0) {
                        return <div className="sidebar-note">No turn checkpoints recorded for this thread yet.</div>
                      }
                      return checkpoints.map((cp, idx) => (
                        <button
                          key={cp.key}
                          type="button"
                          className="ide-rewind-item"
                          onClick={() => {
                            setRewindOpen(false)
                            void openRewind(threadId, cp.key, false)
                          }}
                        >
                          <span className="ide-rewind-turn">#{String(checkpoints.length - idx)}</span>
                          <span className="ide-rewind-prompt">{cp.preview}</span>
                        </button>
                      ))
                    })()}
                  </div>
                </div>
              )}
            </div>
          )}
          <IdeAttentionPopover />
        </div>

        <div className="ide-sb-group">
          {activeTab !== undefined && (
            <>
              <span className="ide-sb-meta" title={activeTab.path}>
                {cursor.line}:{cursor.col}
              </span>
              {(() => {
                const ext = activeTab.path.includes(".") ? activeTab.path.slice(activeTab.path.lastIndexOf(".") + 1).toUpperCase() : ""
                return ext.length > 0 && ext.length <= 8 ? <span className="ide-sb-meta">{ext}</span> : null
              })()}
            </>
          )}
          {workspaceRoot !== undefined && (
            <button
              type="button"
              className={cx("ide-sb-btn", "ide-sb-fmt", formatOnSave && "is-on")}
              title={`Format on Save: ${formatOnSave ? "On" : "Off"} (Shift+Alt+F to format now)`}
              onClick={toggleFormatOnSave}
            >
              Fmt
            </button>
          )}
          <span className="ide-sb-divider" aria-hidden />
          {(() => {
            const togglePanel = (tab: IdeBottomTab): void => {
              if (terminalOpen && bottomTab === tab) setIdeTerminalOpen(false)
              else openIdeBottomTab(tab)
            }
            return (
              <>
                <button
                  type="button"
                  className={cx("ide-sb-btn", "ide-sb-icon", terminalOpen && bottomTab === "problems" && "is-active")}
                  title="Problems"
                  aria-label="Problems"
                  aria-pressed={terminalOpen && bottomTab === "problems"}
                  disabled={threadId === undefined}
                  onClick={() => togglePanel("problems")}
                >
                  <AlertCircle size={14} />
                  {errorCount > 0 && <span className="ide-sb-dot" aria-hidden />}
                </button>
                <button
                  type="button"
                  className={cx("ide-sb-btn", "ide-sb-icon", terminalOpen && bottomTab === "references" && "is-active")}
                  title="References"
                  aria-label="References"
                  aria-pressed={terminalOpen && bottomTab === "references"}
                  disabled={threadId === undefined}
                  onClick={() => togglePanel("references")}
                >
                  <SearchCode size={14} />
                </button>
                <button
                  type="button"
                  className={cx("ide-sb-btn", "ide-sb-icon", terminalOpen && bottomTab === "calls" && "is-active")}
                  title="Call Hierarchy"
                  aria-label="Call Hierarchy"
                  aria-pressed={terminalOpen && bottomTab === "calls"}
                  disabled={threadId === undefined}
                  onClick={() => togglePanel("calls")}
                >
                  <GitFork size={14} />
                </button>
                <button
                  type="button"
                  className={cx("ide-sb-btn", "ide-sb-icon", terminalOpen && bottomTab === "output" && "is-active")}
                  title="Output / Logs"
                  aria-label="Output / Logs"
                  aria-pressed={terminalOpen && bottomTab === "output"}
                  disabled={threadId === undefined}
                  onClick={() => togglePanel("output")}
                >
                  <ScrollText size={14} />
                  {logErrorCount > 0 && <span className="ide-sb-dot" aria-hidden />}
                </button>
                <button
                  type="button"
                  className={cx("ide-sb-btn", "ide-sb-icon", terminalOpen && bottomTab === "terminal" && "is-active")}
                  title={`Terminal (${shortcut("mod+j")})`}
                  aria-label="Terminal"
                  aria-pressed={terminalOpen && bottomTab === "terminal"}
                  disabled={threadId === undefined}
                  onClick={() => togglePanel("terminal")}
                >
                  <SquareTerminal size={14} />
                </button>
              </>
            )
          })()}
          <span className="ide-sb-divider" aria-hidden />
          <button
            type="button"
            className={cx("ide-sb-btn", "ide-sb-icon", "ide-sb-agent", dockOpen && "is-active")}
            title={dockOpen ? "Hide Agent Panel" : "Show Agent Panel"}
            aria-label={dockOpen ? "Hide Agent Panel" : "Show Agent Panel"}
            aria-pressed={dockOpen}
            onClick={() => setIdeDockOpen(!dockOpen)}
          >
            <Sparkles size={14} />
          </button>
        </div>
      </footer>

      {quickOpen && threadId !== undefined && <IdeQuickOpen threadId={threadId} projectId={thread?.projectId} workspaceRoot={workspaceRoot} />}
    </div>
  )
}

function IdeCodeBuffer({
  tab,
  projectId,
  workspaceRoot,
  diagnostics,
  formatOnSave = false,
  outlineOpenNonce = 0,
  followPulseNonce = 0,
  onSaved,
  onBufferChange,
  onCursorChange,
  onFindReferences,
  onRenameSymbol,
  onCloseSplit,
}: {
  readonly tab: IdeTab
  readonly projectId?: string
  readonly workspaceRoot?: string
  readonly diagnostics: readonly FcgLspDiagnostic[]
  readonly formatOnSave?: boolean
  readonly outlineOpenNonce?: number
  readonly followPulseNonce?: number
  readonly onSaved: () => void
  readonly onBufferChange?: (text: string) => void
  readonly onCursorChange: (line: number, col: number) => void
  readonly onFindReferences: (line: number, col: number, symbol: string) => void
  readonly onRenameSymbol: (line: number, col: number, symbol: string) => void
  readonly onCloseSplit?: () => void
}) {
  const [buffer, setBuffer] = useState<LoadedBuffer>({ loading: true })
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
  const writable = useApp((state) => hasCapability(state.runtime[tab.threadId]?.contract, "workspace.write"))
  const hostRef = useRef<HTMLDivElement>(null)
  const editorRef = useRef<CodeEditor | undefined>(undefined)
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
    void readFileChange(tab.threadId, tab.path)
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
    let live = true
    setBuffer({ loading: true })
    setConflict(false)
    void readBuffer(tab.threadId, tab.path).then((loaded) => {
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
  }, [tab.key, tab.threadId, tab.path])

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
    editorRef.current?.scrollToLine(sym.line)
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
      const saved = parseOr(WorkspaceWriteSchema, await folderRpc(tab.threadId, undefined, "workspace.write", { path: tab.path, content: text, baseHash }))
      if (saved === undefined) throw new Error("Could not verify saved file.")
      baseHashRef.current = saved.hash
      diskRef.current = text
      unsavedIdeDrafts.delete(tab.key)
      setIdeTabDirty(tab.key, false)
      setConflict(false)
      conflictRef.current = false
      setBuffer((prev) => ({ ...prev, content: text, hash: saved.hash }))
      logIde("editor", "info", "save", `Saved ${tab.path}`)
      setGitNonce((n) => n + 1)
      onSaved()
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
    void import("../inspector/codeEditor").then(({ createCodeEditor }) => {
      if (!live || hostRef.current === null) return
      const editor = createCodeEditor({
        parent: hostRef.current,
        text: initialText,
        path: tab.path,
        ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
        onChange: (text) => {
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
        onInlineSteering: (info) => steerRef.current(info),
        onGitHunkReverted: () => { logIde("editor", "info", "git", `Reverted hunk in ${tab.path}`); toast("info", `Reverted hunk to HEAD (${shortcut("mod+z")} to undo, ${shortcut("mod+s")} to save).`) },
        onGitHunkAsk: (hunk) => askHunkRef.current(hunk),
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
                  if (hit.path === tab.path) editorRef.current?.scrollToLine(hit.line)
                  else openIdeFile(tab.threadId, hit.path, hit.line)
                  return
                }
              }
              const fallback = await fcgGoToDefinition(workspaceRoot, symbol, tab.path)
              if (fallback === null) {
                toast("info", `No definition found for ${symbol}.`)
                return
              }
              if (fallback.path === tab.path) editorRef.current?.scrollToLine(fallback.line)
              else openIdeFile(tab.threadId, fallback.path, fallback.line)
            } catch {
              toast("info", `No definition found for ${symbol}.`)
            }
          }
          void navigate()
        },
      })
      editorRef.current = editor
      if (diagnosticsRef.current.length > 0) editor.setDiagnostics(diagnosticsRef.current)
      if (gitChangesRef.current.size > 0) editor.setGitChanges(gitChangesRef.current)
      if (gitHunksRef.current.length > 0) editor.setGitHunks(gitHunksRef.current)
      if (tab.line !== undefined) editor.scrollToLine(tab.line)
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
      editorRef.current?.scrollToLine(tab.line)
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

  // Live disk sync: silently reload clean buffers when changed by an agent on disk;
  // flag conflict immediately if dirty so auto-save never clobbers external edits.
  useEffect(() => {
    if (buffer.loading || buffer.error !== undefined || buffer.truncated === true) return
    let live = true
    const checkDisk = (): void => {
      if (!live || document.visibilityState !== "visible" || pollInFlightRef.current || savingRef.current) return
      pollInFlightRef.current = true
      void readBuffer(tab.threadId, tab.path)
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
            editorRef.current?.reset(loaded.content)
            if (changedLines.length > 0 && useIde.getState().followAgent) {
              const first = changedLines[0]
              if (first !== undefined) editorRef.current?.scrollToLine(first)
              editorRef.current?.pulseLines(changedLines)
            }
            setBuffer((prev) => ({ ...prev, content: loaded.content, hash: loaded.hash }))
            logIde("editor", "info", "watch", `Reloaded ${tab.path} from disk`)
            setGitNonce((n) => n + 1)
            onSaved()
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
    const loaded = await readBuffer(tab.threadId, tab.path)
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
    onSaved()
  }

  const overwriteDisk = async (): Promise<void> => {
    const loaded = await readBuffer(tab.threadId, tab.path)
    if (loaded.hash === undefined) {
      toast("error", loaded.error ?? `Could not reload ${basename(tab.path)}.`)
      return
    }
    await writeBuffer(loaded.hash, false)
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
      <EmptyState icon={<FileText size={20} />} title={`Could not open ${basename(tab.path)}`}>
        {buffer.error}
      </EmptyState>
    )
  }

  const canSave = writable && buffer.truncated !== true && baseHashRef.current.length > 0

  return (
    <div className="ide-buffer">
      <div className="ide-buffer-bar">
        <IdeBreadcrumb
          threadId={tab.threadId}
          projectId={projectId}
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
        {buffer.truncated === true && <span className="pill is-warn">Read-only (truncated)</span>}
        {conflict && <span className="ide-save-state is-conflict">Conflict</span>}
        {!conflict && saving && <span className="ide-save-state">Saving…</span>}
        <div className="ide-lsp-actions">
          <IconButton
            label={`Ask Agent or queue review comment (${shortcut("mod+k")})`}
            size="sm"
            active={steerOpen}
            onClick={() => (steerOpen ? setSteerOpen(false) : openInlineSteering())}
          >
            <MessageSquarePlus size={13} />
          </IconButton>
          {workspaceRoot !== undefined && (
            <>
              <div ref={quickFixBoxRef} className="ide-quickfix-wrap">
                <IconButton
                  label={`Quick Fixes & Code Actions (${shortcut("mod+.")})`}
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
                          <Lightbulb size={12} style={{ color: "var(--amber)", flexShrink: 0 }} />
                          <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {sanitizeLspText(action.title, 140)}
                          </span>
                          {action.is_preferred && <span className="ide-quickfix-badge">preferred</span>}
                        </button>
                      ))}
                      <button type="button" className="ide-quickfix-item is-agent" onClick={handleFixWithAgent}>
                        <Sparkles size={12} style={{ flexShrink: 0 }} />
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
                <IconButton label="Format document (Shift+Alt+F)" size="sm" disabled={formatting} onClick={() => void formatRef.current(false)}>
                  <AlignLeft size={13} />
                </IconButton>
              )}
            </>
          )}
        </div>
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

      <div className="ide-cm-host" ref={hostRef} />
    </div>
  )
}

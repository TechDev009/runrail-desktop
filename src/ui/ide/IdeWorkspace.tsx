import { AlertCircle, AlertTriangle, Check, ChevronLeft, ChevronRight, Columns2, ExternalLink, Eye, FileText, GitBranch, GitFork, History, Layers, MessageSquarePlus, Pin, Play, RotateCcw, ScrollText, Search, SearchCode, Send, ShieldAlert, ShieldCheck, Sparkles, SquareTerminal, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { confirmAction, focusComposer, startNewThread } from "../../app/actions"
import { FCG_INSTALL_HINT, FCG_REPO_URL, getFcgStatus } from "../../app/fcg"
import { isBusy } from "../../thread/reducer"
import { followTarget } from "../../app/liveFollow"
import { usePresence } from "./usePresence"
import { clearIdePinnedContext, clearIdeReviewComments, closeIdeTab, formatFencedBlock, isSensitiveIdePath, openIdeBottomTab, openIdeFile, removeIdePinnedContext, removeIdeReviewComment, resolveIdeThreadId, setActiveIdeTab, setIdeDockOpen, setIdeDockWidth, setIdeFollowAgent, setIdeQuickOpen, setIdeSplitTab, setIdeTerminalOpen, toggleIdePinnedContext, useIde, type IdeBottomTab, type IdePinnedContext, type IdeTab } from "../../app/ide"
import { logIde, useIdeLogs } from "../../app/ideLogs"
import { installIdeAutoVerifyHook, listRewindCheckpoints, openResolverDraft, protectedPathHits, runIdeAdversarialReview, runIdeVerification, scanSemanticConflicts, toggleIdeSwarmBoard, useIdeSwarm, type SemanticConflict } from "../../app/ideSwarm"
import { openRewind } from "../../app/rewind"
import { get, openThread, set, setPrefs, toast, useApp } from "../../app/store"
import { resetVerificationRetries, setVerifyBeforeDone, useTestingMode } from "../../app/testingMode"
import { getHost, toHostError } from "../../host"
import type { FcgLspDiagnostic, FcgLspStatus } from "../../host/types"
import { basename, shortcut } from "../../lib/format"
import { type GitEntry } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Modal, Resizer, Spinner, StatusIcon } from "../common"
import { useGit, useProject, useThread } from "../hooks"

import { readTerminalText } from "../inspector/TerminalPane"
import { ThreadView } from "../thread/ThreadView"
import { IdeAttentionPopover } from "./IdeAttentionPopover"
import { IdeBottomPanel, type IdeCallsState, type IdeReferencesState } from "./IdeBottomPanel"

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

import { EMPTY_PINNED_CONTEXT, EMPTY_REVIEW_COMMENTS, FORMAT_ON_SAVE_KEY, readFormatOnSave, unsavedIdeDrafts } from "./workspace/shared"
import { IdeCodeBuffer } from "./workspace/IdeCodeBuffer"
import type { BufferDiagnostics } from "./workspace/useBufferDiagnostics"

const EMPTY_DIAGNOSTICS: readonly FcgLspDiagnostic[] = []

function useTabRoot(tab: IdeTab | undefined): string | undefined {
  const owner = useThread(tab?.threadId)
  const project = useProject(owner?.projectId)
  return project && !project.remote ? owner?.worktree?.cwd ?? project.path : undefined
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

  const fcgEnabled = useApp((state) => state.prefs.fcg !== false)
  const fcgWarningDismissed = useApp((state) => state.prefs.fcgIdeWarningDismissed === true)
  const [cursor, setCursor] = useState<{ readonly line: number; readonly col: number }>({ line: 1, col: 1 })
  const [lspStatus, setLspStatus] = useState<FcgLspStatus | null>(null)
  const [fcgAvailable, setFcgAvailable] = useState<boolean | null>(null)
  const [fcgInstallHint, setFcgInstallHint] = useState<string>(FCG_INSTALL_HINT)
  const [fcgDialogOpen, setFcgDialogOpen] = useState(false)
  const [fcgDontShowAgain, setFcgDontShowAgain] = useState(false)
  const fcgPromptedRef = useRef(false)
  const [primaryReport, setPrimaryReport] = useState<BufferDiagnostics>()
  const [splitReport, setSplitReport] = useState<BufferDiagnostics>()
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
  const primaryRoot = useTabRoot(activeTab)
  const splitRoot = useTabRoot(splitTab)
  const primary = primaryReport?.key === activeTab?.key ? primaryReport : undefined
  const secondary = splitReport?.key === splitTab?.key ? splitReport : undefined
  const visibleSplit = splitTab?.threadId === activeTab?.threadId ? secondary : undefined
  const diagnostics = [...(primary?.items ?? []), ...(visibleSplit?.items ?? [])]
  const diagnosticError = primary?.error ?? visibleSplit?.error
  const checking = primary?.pending || visibleSplit?.pending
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

  const tabAgents = usePresence(project?.id, undefined, workspaceRoot)
  const followSignature = useApp((state) => {
    const timeline = threadId === undefined ? undefined : state.runtime[threadId]?.timeline
    const target = !followAgent || timeline === undefined || !isBusy(timeline) ? undefined : followTarget(timeline, workspaceRoot)
    return target === undefined ? "" : `${target.callId}\n${target.landed ? "1" : "0"}\n${target.paths.join("\n")}`
  })
  useEffect(() => {
    if (threadId === undefined || followSignature === "") return
    const [, landed, ...paths] = followSignature.split("\n")
    // Opened last to first, so the call's first file is the one in front.
    if (paths.reverse().filter((path) => openIdeFile(threadId, path)).length === 0) return
    if (landed === "1") setFollowPulseNonce((n) => n + 1)
  }, [threadId, followSignature])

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
  }, [activeTab?.key])

  useEffect(() => {
    if (workspaceRoot === undefined) {
      setLspStatus(null)
      setFcgAvailable(null)
      return
    }
    const host = getHost()
    let live = true
    void getFcgStatus(workspaceRoot).then((status) => {
      if (!live) return
      setFcgAvailable(status.available)
      if (status.installHint !== undefined) setFcgInstallHint(status.installHint)
    })
    if (host.fcgLspStatus !== undefined) {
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
    }
    return () => {
      live = false
    }
  }, [workspaceRoot])

  const fcgMissing = !fcgEnabled || fcgAvailable === false

  useEffect(() => {
    if (!fcgMissing || fcgWarningDismissed || fcgPromptedRef.current) return
    fcgPromptedRef.current = true
    setFcgDontShowAgain(false)
    setFcgDialogOpen(true)
  }, [fcgMissing, fcgWarningDismissed])

  const closeFcgDialog = (): void => {
    if (fcgDontShowAgain !== fcgWarningDismissed) {
      setPrefs({ fcgIdeWarningDismissed: fcgDontShowAgain ? true : undefined })
    }
    setFcgDialogOpen(false)
  }

  const pauseFollow = (): void => {
    if (followAgent) {
      setIdeFollowAgent(false)
      toast("info", "Paused Follow-the-Agent while you edit.")
    }
  }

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
                    {tabAgents.get(tab.path)?.map((agent) => (
                      <span key={agent.key} role="img" aria-label={`${agent.title} is in this file`} title={`${agent.title} (${agent.toolName})`} className={cx("ide-presence-dot", `is-c${String(agent.colorIndex)}`)} />
                    ))}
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
              <EmptyState icon={<img className="ide-empty-icon" src="/runrail-icon.png" width={36} height={36} alt="" />} title="Runrail IDE">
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
                    workspaceRoot={primaryRoot}
                    diagnostics={primary?.items ?? EMPTY_DIAGNOSTICS}
                    formatOnSave={formatOnSave}
                    outlineOpenNonce={outlineOpenNonce}
                    followPulseNonce={followPulseNonce}
                    onDiagnostics={setPrimaryReport}
                    onBufferChange={pauseFollow}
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
                    workspaceRoot={splitRoot}
                    diagnostics={secondary?.items ?? EMPTY_DIAGNOSTICS}
                    formatOnSave={formatOnSave}
                    onDiagnostics={setSplitReport}
                    onBufferChange={pauseFollow}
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
                workspaceRoot={primaryRoot}
                diagnostics={primary?.items ?? EMPTY_DIAGNOSTICS}
                formatOnSave={formatOnSave}
                outlineOpenNonce={outlineOpenNonce}
                followPulseNonce={followPulseNonce}
                onDiagnostics={setPrimaryReport}
                onBufferChange={pauseFollow}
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
              diagnosticError={diagnosticError}
              checking={checking}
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
              {errorCount === 0 && warnCount === 0 && diagnosticError ? (
                <span className="ide-sb-warn" title={diagnosticError}><AlertTriangle size={12} /> Diagnostics</span>
              ) : errorCount === 0 && warnCount === 0 && checking ? (
                <Spinner size={12} />
              ) : errorCount === 0 && warnCount === 0 ? (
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
          {fcgMissing ? (
            <button
              type="button"
              className="ide-sb-btn ide-sb-lsp is-error"
              title={fcgEnabled ? "FCG N/A — IDE intelligence unavailable. Click to download fcg." : "FCG disabled — IDE intelligence unavailable. Click to enable or download fcg."}
              onClick={() => {
                setFcgDontShowAgain(fcgWarningDismissed)
                setFcgDialogOpen(true)
              }}
            >
              <AlertCircle size={12} />
              <span>FCG N/A</span>
            </button>
          ) : (
            <span
              className={cx("ide-sb-btn", "ide-sb-lsp", lspStatus?.available && "is-ready")}
              title={lspStatus?.available ? `FCG LSP · ${String(lspStatus.active_servers ?? 0)} active` : "FCG Graph"}
            >
              <span className="ide-status-dot" />
              <span>{lspStatus?.available ? "FCG LSP" : "FCG Graph"}</span>
            </span>
          )}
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

      {fcgDialogOpen && (
        <Modal
          title="IDE intelligence requires Fast Code Graph (fcg)"
          width={500}
          onClose={closeFcgDialog}
          footer={
            <div className="ide-fcg-modal-foot">
              <label className="ide-fcg-modal-check">
                <input
                  type="checkbox"
                  checked={fcgDontShowAgain}
                  onChange={(event) => setFcgDontShowAgain(event.target.checked)}
                />
                <span>Don&apos;t show again</span>
              </label>
              <div className="ide-fcg-modal-actions">
                {!fcgEnabled && (
                  <Button
                    onClick={() => {
                      setPrefs({ fcg: true })
                      closeFcgDialog()
                    }}
                  >
                    Turn on fcg
                  </Button>
                )}
                <Button variant="primary" onClick={closeFcgDialog}>
                  Continue without fcg
                </Button>
              </div>
            </div>
          }
        >
          <div className="ide-fcg-modal-body">
            <p>
              {fcgEnabled
                ? "Fast Code Graph (fcg) is not installed on this computer. Without it, IDE intelligence features—go-to-definition, references, diagnostics, call hierarchy, rename, and semantic search—will not work."
                : "Fast Code Graph (fcg) is turned off in Runrail. While it is off, IDE intelligence features—go-to-definition, references, diagnostics, call hierarchy, rename, and semantic search—will not work."}
            </p>
            <p>Install fcg independently with Homebrew:</p>
            <code className="ide-fcg-modal-code">{fcgInstallHint}</code>
            <button
              type="button"
              className="ide-fcg-modal-link"
              onClick={() => {
                void getHost().openUrl?.(FCG_REPO_URL)
              }}
            >
              <ExternalLink size={14} />
              <span>View &amp; download Fast Code Graph on GitHub</span>
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}


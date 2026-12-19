import { ChevronDown, ChevronLeft, ChevronRight, Code2, Columns2, FileText, GitBranch, GitFork, Lightbulb, Link2, MessageSquare, PencilLine, PhoneCall, Save, Search, Sparkles, SquareTerminal, TriangleAlert, Wand2, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { confirmAction, focusComposer, startNewThread } from "../../app/actions"
import { fcgGoToDefinition } from "../../app/fcg"
import { readFileChange } from "../../app/fileChanges"
import { folderRpc } from "../../app/folderGit"
import {
  appendIdeDraftReference,
  closeIdeTab,
  openIdeBottomTab,
  openIdeFile,
  resolveIdeThreadId,
  setActiveIdeTab,
  setIdeDockOpen,
  setIdeDockWidth,
  setIdeQuickOpen,
  setIdeSplitTab,
  setIdeTabDirty,
  setIdeTerminalOpen,
  useIde,
  type IdeTab,
} from "../../app/ide"
import { toast, useApp } from "../../app/store"
import { getHost, toHostError } from "../../host"
import type { FcgLspCodeAction, FcgLspDiagnostic, FcgLspStatus, FcgLspSymbol } from "../../host/types"
import { basename } from "../../lib/format"
import { hasCapability, parseOr, WorkspaceReadSchema, WorkspaceWriteSchema, type GitEntry } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Resizer, Spinner } from "../common"
import { useGit, useProject, useThread } from "../hooks"
import { diffBufferLines, parsePatchChangedLines, parsePatchHunks, sanitizeLspText, type CodeEditor, type CursorSelectionInfo, type GitDiffHunk, type GitLineChangeKind } from "../inspector/codeEditor"
import { FileFcgDrawer, type FcgDrawerTab } from "../inspector/FcgWidgets"
import { ThreadView } from "../thread/ThreadView"
import { IdeBottomPanel, type IdeCallsState, type IdeReferencesState } from "./IdeBottomPanel"
import { IdeQuickOpen } from "./IdeQuickOpen"
import { IdeRenameBar, type RenameTarget } from "./IdeRenameBar"

/**
 * Full IDE workspace surface: multi-tab CodeMirror 6 editor with FCG LSP hover,
 * inline diagnostics, Go-to-Definition, References, Call Hierarchy, Rename preview,
 * tabbed bottom panel (Terminal · Problems · References · Calls), and right Harness dock.
 *
 * All reads and writes go through the bounded engine (`workspace.read` / `workspace.write`
 * with `baseHash` conflict checks) so agent edits and human edits never silently overwrite.
 */

const unsavedIdeDrafts = new Map<string, { readonly text: string; readonly baseHash: string }>()
const FORMAT_ON_SAVE_KEY = "runrail:ide:formatOnSave"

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

  const [fcgTab, setFcgTab] = useState<FcgDrawerTab | undefined>(undefined)
  const [cursor, setCursor] = useState<{ readonly line: number; readonly col: number }>({ line: 1, col: 1 })
  const [lspStatus, setLspStatus] = useState<FcgLspStatus | null>(null)
  const [diagnostics, setDiagnostics] = useState<readonly FcgLspDiagnostic[]>([])
  const [diagNonce, setDiagNonce] = useState(0)
  const [liveDiagText, setLiveDiagText] = useState<string | undefined>(undefined)
  const [references, setReferences] = useState<IdeReferencesState | null>(null)
  const [calls, setCalls] = useState<IdeCallsState | null>(null)
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null)
  const [formatOnSave, setFormatOnSave] = useState<boolean>(readFormatOnSave)
  const [searchFocusNonce, setSearchFocusNonce] = useState(0)
  const [outlineOpenNonce, setOutlineOpenNonce] = useState(0)
  const [tabsCanScrollLeft, setTabsCanScrollLeft] = useState(false)
  const [tabsCanScrollRight, setTabsCanScrollRight] = useState(false)

  const tabsScrollRef = useRef<HTMLDivElement>(null)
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
        openIdeBottomTab("search")
        setSearchFocusNonce((n) => n + 1)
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
        if (live) setLspStatus(status)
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
            {openTabs.length === 0 ? (
              <span className="ide-tabs-placeholder">Select a file from the sidebar to start editing</span>
            ) : (
              openTabs.map((tab) => (
                <div
                  key={tab.key}
                  role="tab"
                  aria-selected={tab.key === activeTabKey}
                  className={cx("ide-tab", tab.key === activeTabKey && "is-active")}
                  title={tab.path}
                >
                  <button type="button" className="ide-tab-btn" onClick={() => setActiveIdeTab(tab.key)}>
                    <FileText size={13} className="ide-tab-icon" />
                    <span className={cx("ide-tab-label", tabGitClass(gitStatusMap.get(tab.path)))}>{basename(tab.path)}</span>
                    {tab.dirty && <span className="ide-tab-dirty" aria-label="Unsaved changes" />}
                  </button>
                  <button
                    type="button"
                    className="ide-tab-close"
                    aria-label={`Close ${basename(tab.path)}`}
                    onClick={() => requestCloseTab(tab)}
                  >
                    <X size={12} />
                  </button>
                </div>
              ))
            )}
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
            label={splitTab !== undefined ? "Close split editor" : "Split editor side-by-side"}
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
          {activeTab !== undefined && workspaceRoot !== undefined && (
            <IconButton
              label="FCG Callers & Outline"
              size="sm"
              active={fcgTab !== undefined}
              onClick={() => setFcgTab((current) => (current === undefined ? "callers" : undefined))}
            >
              <GitFork size={14} />
            </IconButton>
          )}
          <IconButton
            label={terminalOpen ? "Hide bottom panel" : "Show bottom panel"}
            kbd="mod+j"
            size="sm"
            active={terminalOpen}
            disabled={threadId === undefined}
            onClick={() => setIdeTerminalOpen(!terminalOpen)}
          >
            <SquareTerminal size={15} />
          </IconButton>
          <IconButton
            label={dockOpen ? "Hide Harness dock" : "Show Harness dock"}
            size="sm"
            active={dockOpen}
            onClick={() => setIdeDockOpen(!dockOpen)}
          >
            <MessageSquare size={15} />
          </IconButton>
        </div>
      </div>

      <div className="ide-stage">
        <div className="ide-editor-column">
          {fcgTab !== undefined && activeTab !== undefined && workspaceRoot !== undefined && (
            <FileFcgDrawer
              root={workspaceRoot}
              path={activeTab.path}
              tab={fcgTab}
              onTab={setFcgTab}
              onClose={() => setFcgTab(undefined)}
              onJump={(targetPath, targetLine) => openIdeFile(activeTab.threadId, targetPath, targetLine)}
            />
          )}

          {renameTarget !== null && workspaceRoot !== undefined && threadId !== undefined && (
            <IdeRenameBar
              threadId={threadId}
              workspaceRoot={workspaceRoot}
              target={renameTarget}
              onClose={() => setRenameTarget(null)}
            />
          )}

          <div className="ide-editor-main">
            {activeTab === undefined ? (
              <EmptyState icon={<Code2 size={22} />} title="Runrail IDE">
                Pick a file from the left tree, press ⌘P to quick-open files or @symbols, or keep editing alongside your active Harness thread on the right.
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
                    workspaceRoot={workspaceRoot}
                    diagnostics={diagnostics}
                    formatOnSave={formatOnSave}
                    outlineOpenNonce={outlineOpenNonce}
                    onSaved={() => {
                      setLiveDiagText(undefined)
                      setDiagNonce((n) => n + 1)
                    }}
                    onBufferChange={(text) => setLiveDiagText(text)}
                    onCursorChange={(line, col) => setCursor({ line, col })}
                    onFindReferences={(line, col, symbol) => handleFindReferences(activeTab.path, line, col, symbol)}
                    onFindCalls={(line, col, symbol) => handleFindCalls(activeTab.path, line, col, symbol, calls?.direction ?? "incoming")}
                    onRenameSymbol={(line, col, symbol) => setRenameTarget({ path: activeTab.path, line, col, symbol })}
                  />
                </div>
                <div className="ide-editor-pane">
                  <IdeCodeBuffer
                    key={splitTab.key}
                    tab={splitTab}
                    workspaceRoot={workspaceRoot}
                    diagnostics={[]}
                    formatOnSave={formatOnSave}
                    onSaved={() => setDiagNonce((n) => n + 1)}
                    onCursorChange={() => undefined}
                    onFindReferences={(line, col, symbol) => handleFindReferences(splitTab.path, line, col, symbol)}
                    onFindCalls={(line, col, symbol) => handleFindCalls(splitTab.path, line, col, symbol, calls?.direction ?? "incoming")}
                    onRenameSymbol={(line, col, symbol) => setRenameTarget({ path: splitTab.path, line, col, symbol })}
                    onCloseSplit={() => setIdeSplitTab(undefined)}
                  />
                </div>
              </div>
            ) : (
              <IdeCodeBuffer
                key={activeTab.key}
                tab={activeTab}
                workspaceRoot={workspaceRoot}
                diagnostics={diagnostics}
                formatOnSave={formatOnSave}
                outlineOpenNonce={outlineOpenNonce}
                onSaved={() => {
                  setLiveDiagText(undefined)
                  setDiagNonce((n) => n + 1)
                }}
                onBufferChange={(text) => setLiveDiagText(text)}
                onCursorChange={(line, col) => setCursor({ line, col })}
                onFindReferences={(line, col, symbol) => handleFindReferences(activeTab.path, line, col, symbol)}
                onFindCalls={(line, col, symbol) => handleFindCalls(activeTab.path, line, col, symbol, calls?.direction ?? "incoming")}
                onRenameSymbol={(line, col, symbol) => setRenameTarget({ path: activeTab.path, line, col, symbol })}
              />
            )}
          </div>

          {terminalOpen && threadId !== undefined && (
            <IdeBottomPanel
              threadId={threadId}
              workspaceRoot={workspaceRoot}
              searchFocusNonce={searchFocusNonce}
              branchLabel={branchLabel}
              height={terminalHeight}
              activeTab={bottomTab}
              activeFilePath={activeTab?.path}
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
          <aside className="ide-dock" style={{ width: dockWidth }} aria-label="Harness thread dock">
            <Resizer side="left" width={dockWidth} min={300} max={640} onResize={setIdeDockWidth} />
            <ThreadView />
          </aside>
        )}
      </div>

      <footer className="ide-statusbar" aria-label="Editor status">
        <div className="ide-status-group">
          <span className="ide-status-pill ide-status-branch">
            <GitBranch size={13} /> {branchLabel}
          </span>
          <span className={cx("ide-status-pill", "ide-status-lsp", lspStatus?.available && "is-ready")}>
            <span className="ide-status-dot" />
            {lspStatus?.available ? `FCG LSP · ${String(lspStatus.active_servers ?? 0)} active` : "FCG Graph"}
          </span>
          {activeTab !== undefined && (
            <button
              type="button"
              className="ide-status-item ide-status-btn"
              title="Open Problems panel"
              onClick={() => openIdeBottomTab("problems")}
            >
              {errorCount === 0 && warnCount === 0 ? (
                <span className="ide-status-clean">0 issues</span>
              ) : (
                <>
                  <span className={errorCount > 0 ? "ide-status-err" : undefined}>{errorCount} errors</span>
                  <span>·</span>
                  <span className={warnCount > 0 ? "ide-status-warn" : undefined}>{warnCount} warnings</span>
                </>
              )}
            </button>
          )}
        </div>
        <div className="ide-status-group">
          {workspaceRoot !== undefined && (
            <button
              type="button"
              className={cx("ide-status-item", "ide-status-btn", "ide-status-fmt", formatOnSave && "is-on")}
              title="Toggle Format on Save (Shift+Alt+F to format manually)"
              onClick={toggleFormatOnSave}
            >
              Fmt on Save: {formatOnSave ? "On" : "Off"}
            </button>
          )}
          {activeTab !== undefined && (
            <>
              <span className="ide-status-item ide-status-path">{activeTab.path}</span>
              <span className="ide-status-item ide-status-pos">
                Ln {cursor.line}, Col {cursor.col}
              </span>
            </>
          )}
        </div>
      </footer>

      {quickOpen && threadId !== undefined && <IdeQuickOpen threadId={threadId} projectId={thread?.projectId} workspaceRoot={workspaceRoot} />}
    </div>
  )
}

function IdeCodeBuffer({
  tab,
  workspaceRoot,
  diagnostics,
  formatOnSave = false,
  outlineOpenNonce = 0,
  onSaved,
  onBufferChange,
  onCursorChange,
  onFindReferences,
  onFindCalls,
  onRenameSymbol,
  onCloseSplit,
}: {
  readonly tab: IdeTab
  readonly workspaceRoot?: string
  readonly diagnostics: readonly FcgLspDiagnostic[]
  readonly formatOnSave?: boolean
  readonly outlineOpenNonce?: number
  readonly onSaved: () => void
  readonly onBufferChange?: (text: string) => void
  readonly onCursorChange: (line: number, col: number) => void
  readonly onFindReferences: (line: number, col: number, symbol: string) => void
  readonly onFindCalls: (line: number, col: number, symbol: string) => void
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
  const [outlineOpen, setOutlineOpen] = useState(false)
  const [outlineQuery, setOutlineQuery] = useState("")
  const [outlineIndex, setOutlineIndex] = useState(0)
  const [quickFixOpen, setQuickFixOpen] = useState(false)
  const [quickFixLoading, setQuickFixLoading] = useState(false)
  const [quickFixActions, setQuickFixActions] = useState<readonly FcgLspCodeAction[]>([])
  const [quickFixError, setQuickFixError] = useState<string | undefined>(undefined)
  const [quickFixRange, setQuickFixRange] = useState<{ readonly startLine: number; readonly endLine: number }>({ startLine: 1, endLine: 1 })
  const outlineBoxRef = useRef<HTMLDivElement>(null)
  const outlineInputRef = useRef<HTMLInputElement>(null)
  const quickFixBoxRef = useRef<HTMLDivElement>(null)
  const quickFixSeqRef = useRef(0)
  const formatOnSaveRef = useRef(formatOnSave)
  formatOnSaveRef.current = formatOnSave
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

  useEffect(() => {
    if (outlineOpenNonce <= 0 || onCloseSplit !== undefined) return
    setOutlineOpen(true)
    setOutlineQuery("")
    setOutlineIndex(0)
  }, [outlineOpenNonce, onCloseSplit])

  useEffect(() => {
    if (!outlineOpen) return
    const raf = window.requestAnimationFrame(() => outlineInputRef.current?.focus())
    const onDown = (event: MouseEvent): void => {
      if (outlineBoxRef.current !== null && !outlineBoxRef.current.contains(event.target as Node)) {
        setOutlineOpen(false)
      }
    }
    document.addEventListener("mousedown", onDown)
    return () => {
      window.cancelAnimationFrame(raf)
      document.removeEventListener("mousedown", onDown)
    }
  }, [outlineOpen])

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
        setQuickFixError(toHostError(err).message)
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

  const filteredSymbols = useMemo(() => {
    const q = outlineQuery.trim().toLowerCase()
    if (q.length === 0) return symbols
    return symbols.filter((sym) => sym.name.toLowerCase().includes(q) || sym.kind.toLowerCase().includes(q))
  }, [symbols, outlineQuery])

  const jumpToSymbol = (sym: FcgLspSymbol): void => {
    setOutlineOpen(false)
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
      if (!silent) toast("error", `Could not format ${basename(tab.path)}: ${toHostError(error).message}`)
    } finally {
      setFormatting(false)
    }
  }

  const writeBuffer = async (baseHash: string): Promise<void> => {
    const current = editorRef.current
    if (current === undefined || saving || !writable || baseHash.length === 0) return
    setSaving(true)
    try {
      if (formatOnSaveRef.current) {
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
      setBuffer((prev) => ({ ...prev, content: text, hash: saved.hash }))
      setGitNonce((n) => n + 1)
      onSaved()
    } catch (error) {
      const failure = toHostError(error)
      if (failure.code === "CONTROL_WORKSPACE_CONFLICT") setConflict(true)
      else toast("error", `Could not save ${basename(tab.path)}: ${failure.message}`)
    } finally {
      setSaving(false)
    }
  }

  const saveRef = useRef(() => Promise.resolve())
  saveRef.current = () => writeBuffer(baseHashRef.current)
  const formatRef = useRef<(silent: boolean) => Promise<void>>(() => Promise.resolve())
  formatRef.current = (silent: boolean) => formatBuffer(silent)
  const quickFixRef = useRef<(info?: CursorSelectionInfo) => void>(() => undefined)
  quickFixRef.current = (info?: CursorSelectionInfo) => openQuickFix(info)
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
        },
        onSave: () => void saveRef.current(),
        onFormatDocument: () => void formatRef.current(false),
        onQuickFix: (info) => quickFixRef.current(info),
        onGitHunkReverted: () => toast("info", "Reverted hunk to HEAD (⌘Z to undo, ⌘S to save)."),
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

  const triggerAtCursor = (action: "references" | "calls" | "rename"): void => {
    const info = editorRef.current?.getSelectionInfo()
    if (info === undefined || info.symbol === null) {
      toast("info", "Place the cursor on a symbol first.")
      return
    }
    if (action === "references") onFindReferences(info.line, info.col, info.symbol)
    else if (action === "calls") onFindCalls(info.line, info.col, info.symbol)
    else onRenameSymbol(info.line, info.col, info.symbol)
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

  const handleAskAgent = (): void => {
    const info = editorRef.current?.getSelectionInfo()
    const ok = appendIdeDraftReference(tab.threadId, tab.path, info?.line ?? 1, info?.endLine)
    if (!ok) {
      toast("error", "Draft is too long to append another code reference.")
      return
    }
    focusComposer()
  }

  const overwriteDisk = async (): Promise<void> => {
    const loaded = await readBuffer(tab.threadId, tab.path)
    if (loaded.hash === undefined) {
      toast("error", loaded.error ?? `Could not reload ${basename(tab.path)}.`)
      return
    }
    await writeBuffer(loaded.hash)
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
        <div ref={outlineBoxRef} style={{ position: "relative", display: "inline-flex", alignItems: "center", gap: "4px", minWidth: 0 }}>
          <span className="ide-breadcrumb" title={tab.path}>
            {tab.path.split("/").join(" › ")}
          </span>
          {workspaceRoot !== undefined && (
            <button
              type="button"
              title="Jump to symbol in file (Cmd+Shift+O)"
              onClick={() => {
                setOutlineOpen((prev) => !prev)
                setOutlineQuery("")
                setOutlineIndex(0)
              }}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "3px",
                padding: "1px 6px",
                border: "1px solid transparent",
                borderRadius: "var(--radius-sm)",
                background: outlineOpen ? "var(--surface-2)" : "transparent",
                color: activeSymbol ? "var(--text-2)" : "var(--text-3)",
                fontSize: "var(--fs-xs)",
                fontFamily: "var(--font-mono)",
                cursor: "pointer",
                maxWidth: "240px",
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
                flexShrink: 0,
              }}
            >
              <span style={{ color: "var(--text-4)" }}>›</span>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
                {activeSymbol ? sanitizeLspText(activeSymbol.name, 80) : "Outline"}
              </span>
              <ChevronDown size={11} style={{ flexShrink: 0, opacity: 0.7 }} />
            </button>
          )}
          {outlineOpen && (
            <div
              role="dialog"
              aria-label="In-file symbol outline"
              style={{
                position: "absolute",
                top: "calc(100% + 4px)",
                left: 0,
                zIndex: 40,
                width: "320px",
                maxHeight: "300px",
                display: "flex",
                flexDirection: "column",
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                borderRadius: "var(--radius-sm)",
                boxShadow: "var(--shadow-2)",
                overflow: "hidden",
              }}
            >
              <div style={{ padding: "6px 8px", borderBottom: "1px solid var(--border)", display: "flex", alignItems: "center", gap: "6px" }}>
                <input
                  ref={outlineInputRef}
                  type="text"
                  value={outlineQuery}
                  onChange={(e) => {
                    setOutlineQuery(e.target.value)
                    setOutlineIndex(0)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.preventDefault()
                      setOutlineOpen(false)
                      editorRef.current?.focus()
                    } else if (e.key === "ArrowDown") {
                      e.preventDefault()
                      setOutlineIndex((i) => Math.min(i + 1, Math.max(0, filteredSymbols.length - 1)))
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault()
                      setOutlineIndex((i) => Math.max(0, i - 1))
                    } else if (e.key === "Enter") {
                      e.preventDefault()
                      const target = filteredSymbols[outlineIndex]
                      if (target !== undefined) jumpToSymbol(target)
                    }
                  }}
                  placeholder="Filter symbols in file…"
                  aria-label="Filter symbols in file"
                  style={{
                    flex: 1,
                    minWidth: 0,
                    background: "var(--surface)",
                    color: "var(--text)",
                    border: "1px solid var(--border)",
                    borderRadius: "var(--radius-sm)",
                    padding: "3px 7px",
                    fontSize: "var(--fs-xs)",
                    fontFamily: "var(--font-mono)",
                    outline: "none",
                  }}
                />
                {symbolsLoading && <Spinner size={11} />}
              </div>
              <div style={{ overflow: "auto", flex: 1, padding: "4px" }}>
                {filteredSymbols.length === 0 ? (
                  <div className="sidebar-note" style={{ padding: "8px" }}>
                    {symbolsLoading ? "Loading symbols…" : "No symbols found in this file."}
                  </div>
                ) : (
                  filteredSymbols.map((sym, idx) => (
                    <button
                      key={`${sym.name}:${String(sym.line)}:${idx}`}
                      type="button"
                      onClick={() => jumpToSymbol(sym)}
                      onMouseEnter={() => setOutlineIndex(idx)}
                      style={{
                        width: "100%",
                        display: "flex",
                        alignItems: "center",
                        gap: "6px",
                        padding: "4px 6px",
                        border: "none",
                        borderRadius: "var(--radius-sm)",
                        background: idx === outlineIndex ? "var(--accent-soft)" : "transparent",
                        color: "var(--text)",
                        fontSize: "var(--fs-xs)",
                        textAlign: "left",
                        cursor: "pointer",
                      }}
                    >
                      <span className="ide-sym-kind">{sanitizeLspText(sym.kind, 20)}</span>
                      <span style={{ flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "var(--font-mono)" }}>
                        {sanitizeLspText(sym.name, 120)}
                      </span>
                      <span style={{ color: "var(--text-3)", fontFamily: "var(--font-mono)", flexShrink: 0 }}>:{sym.line}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </div>
        <div className="pane-toolbar-spacer" />
        <div className="ide-lsp-actions">
          {workspaceRoot !== undefined && (
            <>
              <div ref={quickFixBoxRef} className="ide-quickfix-wrap">
                <IconButton
                  label="Quick Fixes & Code Actions (⌘.)"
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
                        <span>Fix with Agent in Harness dock</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <IconButton label="Find references (Shift+F12)" size="sm" onClick={() => triggerAtCursor("references")}>
                <Link2 size={13} />
              </IconButton>
              <IconButton label="Call hierarchy" size="sm" onClick={() => triggerAtCursor("calls")}>
                <PhoneCall size={13} />
              </IconButton>
              <IconButton label="Rename preview (F2)" size="sm" onClick={() => triggerAtCursor("rename")}>
                <PencilLine size={13} />
              </IconButton>
              {canSave && (
                <IconButton label="Format document (Shift+Alt+F)" size="sm" disabled={formatting} onClick={() => void formatRef.current(false)}>
                  <Wand2 size={13} />
                </IconButton>
              )}
            </>
          )}
          <IconButton label="Ask Agent about selection" size="sm" onClick={handleAskAgent}>
            <Sparkles size={13} />
          </IconButton>
        </div>
        {buffer.truncated === true && <span className="pill is-warn">Read-only (truncated)</span>}
        {canSave && (
          <Button size="sm" variant={tab.dirty ? "primary" : "secondary"} kbd="mod+s" icon={<Save size={12} />} disabled={!tab.dirty || saving} onClick={() => void saveRef.current()}>
            {saving ? "Saving…" : tab.dirty ? "Save" : "Saved"}
          </Button>
        )}
        {onCloseSplit !== undefined && (
          <IconButton label="Close split pane" size="sm" onClick={onCloseSplit}>
            <X size={13} />
          </IconButton>
        )}
      </div>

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

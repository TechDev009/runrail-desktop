import { AlertCircle, AlertTriangle, GitFork, Info, ListTree, Pin, Plus, ScrollText, SearchCode, Sparkles, SquareTerminal, Trash2, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { focusComposer } from "../../app/actions"
import {
  addIdeTerminal,
  closeIdeTerminal,
  defaultIdeTerminal,
  formatFencedBlock,
  isSensitiveIdePath,
  openIdeFile,
  setActiveIdeTerminal,
  setIdeDockOpen,
  setIdeTerminalHeight,
  setIdeTerminalOpen,
  toggleIdePinnedContext,
  useIde,
  type IdeBottomTab,
} from "../../app/ide"
import { clearIdeLogs, useIdeLogs, type IdeLogChannel, type IdeLogEntry } from "../../app/ideLogs"
import { PANEL_LIMITS } from "../../app/persist"
import { get, set, toast } from "../../app/store"
import type { FcgLspCallEdge, FcgLspDiagnostic, FcgLspLocation } from "../../host/types"
import { basename } from "../../lib/format"
import { cx, IconButton, Spinner } from "../common"
import { fcgFetchImpact, fcgFetchOutline, fcgFetchStats, FCG_INSTALL_HINT, getFcgStatus, summarizeImpact, type ImpactSummary } from "../../app/fcg"
import type { FcgOutlineEntry, FcgStatsResult, FcgStatus } from "../../host/types"
import { sanitizeLspText } from "../inspector/codeEditor"
import { readTerminalText, TerminalView } from "../inspector/TerminalPane"
import { closeTerminal } from "../inspector/terminalRegistry"

export interface IdeReferencesState {
  readonly symbol: string
  readonly loading: boolean
  readonly items: readonly FcgLspLocation[]
  readonly error?: string
}

export interface IdeCallsState {
  readonly symbol: string
  readonly direction: "incoming" | "outgoing"
  readonly loading: boolean
  readonly items: readonly FcgLspCallEdge[]
  readonly error?: string
}

interface IdeBottomPanelProps {
  readonly threadId?: string
  readonly projectId: string
  readonly projectStatus?: string
  readonly height: number
  readonly activeTab: IdeBottomTab
  readonly activeFilePath?: string
  readonly workspaceRoot?: string
  readonly changedPaths?: readonly string[]
  readonly diagnostics: readonly FcgLspDiagnostic[]
  readonly diagnosticError: string | undefined
  readonly checking: boolean | undefined
  readonly references: IdeReferencesState | null
  readonly calls: IdeCallsState | null
  readonly onCallsDirection: (direction: "incoming" | "outgoing") => void
}

function formatLogTime(ts: number): string {
  const d = new Date(ts)
  const hh = String(d.getHours()).padStart(2, "0")
  const mm = String(d.getMinutes()).padStart(2, "0")
  const ss = String(d.getSeconds()).padStart(2, "0")
  return `${hh}:${mm}:${ss}`
}

function appendPromptToAgent(threadId: string, snippet: string, tooLongMsg: string): void {
  const prev = get().drafts[threadId] ?? ""
  const next = prev.trim().length > 0 ? `${prev}\n\n${snippet}` : snippet
  if (next.length > 24_000) {
    toast("error", tooLongMsg)
    return
  }
  set({ drafts: { ...get().drafts, [threadId]: next } })
  setIdeDockOpen(true)
  focusComposer()
}

function sendLogToAgent(threadId: string, entry: IdeLogEntry): void {
  const line = `[${formatLogTime(entry.ts)}] [${entry.channel.toUpperCase()} ${entry.level.toUpperCase()}] ${sanitizeLspText(entry.source, 64)}: ${sanitizeLspText(entry.message, 600)}`
  appendPromptToAgent(threadId, `Please investigate this IDE log:\n${formatFencedBlock(line, 2_000)}`, "Draft is too long to append this log entry.")
}

function sendDiagnosticsToAgent(threadId: string, items: readonly FcgLspDiagnostic[], fallbackPath?: string): void {
  if (items.length === 0) return
  const seen = new Set<string>()
  const lines: string[] = []
  for (const diag of items) {
    const file = sanitizeLspText(diag.path || fallbackPath || "file", 256)
    const sev = sanitizeLspText(diag.severity.toLowerCase(), 16)
    const code = [sanitizeLspText(diag.source, 32), sanitizeLspText(diag.code, 32)].filter(Boolean).join(" ")
    const msg = sanitizeLspText(diag.message, 300)
    const line = `- ${file}:${diag.line}:${diag.col} [${sev}${code ? ` ${code}` : ""}] ${msg}`
    if (seen.has(line)) continue
    seen.add(line)
    lines.push(line)
    if (lines.length >= 40) break
  }
  const heading = lines.length === 1 ? "Please fix this diagnostic:" : `Please fix these ${lines.length} diagnostics:`
  appendPromptToAgent(threadId, `${heading}\n${lines.join("\n")}`, "Draft is too long to append these diagnostics.")
}

function sendTerminalToAgent(threadId: string, terminalId: string, label: string): void {
  const { text, fromSelection } = readTerminalText(terminalId, 80)
  if (text.length === 0) {
    toast("info", `${label} has no output yet to send.`)
    return
  }
  const safeLabel = sanitizeLspText(label, 64) || "Terminal"
  const header = fromSelection ? `Selected output from ${safeLabel}:` : `Recent output from ${safeLabel} — please inspect any errors:`
  appendPromptToAgent(threadId, `${header}\n${formatFencedBlock(text, 8_000)}`, "Draft is too long to append terminal output.")
}

const EMPTY_PATHS: readonly string[] = []

interface WorktreeBlastSummary {
  readonly modifiedCount: number
  readonly callerCount: number
  readonly testCount: number
  readonly topCallers: readonly { readonly file: string; readonly line: number; readonly symbol: string; readonly edge: string }[]
  readonly testFiles: readonly string[]
}

/**
 * Vertically resizable IDE bottom drawer (Zed-style Option A):
 * no persistent tab strip—switching happens via the icon-only buttons in the bottom status bar.
 * The header shows only the active panel's title, count, and contextual controls.
 * All LSP strings are sanitized (bidi/control stripped) and rendered as plain text.
 */
export function IdeBottomPanel({
  threadId = "",
  projectId,
  projectStatus,
  height,
  activeTab,
  activeFilePath,
  workspaceRoot,
  changedPaths = EMPTY_PATHS,
  diagnostics,
  diagnosticError,
  checking,
  references,
}: IdeBottomPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<"all" | "error" | "warning">("all")
  const [logChannel, setLogChannel] = useState<"all" | IdeLogChannel>("all")
  const [fcgTab, setFcgTab] = useState<"callers" | "outline">("callers")
  const [fcgIncludeTests, setFcgIncludeTests] = useState(false)
  const [fcgStatus, setFcgStatus] = useState<FcgStatus | undefined>(undefined)
  const [fcgOutline, setFcgOutline] = useState<readonly FcgOutlineEntry[]>([])
  const [fcgImpact, setFcgImpact] = useState<ImpactSummary | undefined>(undefined)
  const [fcgStats, setFcgStats] = useState<FcgStatsResult | null>(null)
  const [fcgLoading, setFcgLoading] = useState(false)
  const [blast, setBlast] = useState<WorktreeBlastSummary | null>(null)
  const safeChangedPaths = useMemo(() => changedPaths.filter((p) => !isSensitiveIdePath(p)), [changedPaths])
  const changedKey = safeChangedPaths.slice(0, 8).join("\n")

  useEffect(() => {
    if (activeTab !== "calls" || workspaceRoot === undefined) return
    let live = true
    void fcgFetchStats(workspaceRoot).then((result) => {
      if (live) setFcgStats(result)
    })
    return () => {
      live = false
    }
  }, [activeTab, workspaceRoot])

  useEffect(() => {
    if (activeTab !== "calls" || workspaceRoot === undefined || activeFilePath === undefined) return
    let live = true
    setFcgLoading(true)
    void (async () => {
      const s = await getFcgStatus(workspaceRoot)
      if (!live) return
      setFcgStatus(s)
      if (!s.available) {
        setFcgStats(null)
        setFcgLoading(false)
        return
      }
      try {
        if (fcgTab === "outline") {
          const entries = await fcgFetchOutline(workspaceRoot, activeFilePath)
          if (live) setFcgOutline(entries)
        } else {
          const res = await fcgFetchImpact(workspaceRoot, activeFilePath, fcgIncludeTests)
          if (live) setFcgImpact(res === null ? undefined : summarizeImpact(res))
        }
      } catch {
        if (live) {
          if (fcgTab === "outline") setFcgOutline([])
          else setFcgImpact(undefined)
        }
      } finally {
        if (live) setFcgLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [activeTab, workspaceRoot, activeFilePath, fcgTab, fcgIncludeTests])

  useEffect(() => {
    if (activeTab !== "calls" || workspaceRoot === undefined || changedKey.length === 0) {
      setBlast(null)
      return
    }
    const paths = changedKey.split("\n").filter((p) => p.length > 0)
    let live = true
    const timer = window.setTimeout(() => {
      void (async () => {
        const s = await getFcgStatus(workspaceRoot)
        if (!live || !s.available) {
          if (live) setBlast(null)
          return
        }
        const results = await Promise.all(
          paths.map((p) => fcgFetchImpact(workspaceRoot, p, true).catch(() => null)),
        )
        if (!live) return
        const callerSeen = new Set<string>()
        const topCallers: { readonly file: string; readonly line: number; readonly symbol: string; readonly edge: string }[] = []
        const testFiles = new Set<string>()
        for (const res of results) {
          if (res === null) continue
          const summary = summarizeImpact(res)
          for (const hit of summary.topCallers) {
            if (isSensitiveIdePath(hit.file_path)) continue
            const isTest = /(?:^|\/|\.)(?:test|spec|__tests__)(?:\.|\/|$)/i.test(hit.file_path)
            if (isTest) testFiles.add(hit.file_path)
            const key = `${hit.file_path}:${hit.line_start}:${hit.symbol ?? ""}`
            if (callerSeen.has(key)) continue
            callerSeen.add(key)
            topCallers.push({
              file: sanitizeLspText(hit.file_path, 256),
              line: hit.line_start,
              symbol: sanitizeLspText(hit.symbol ?? basename(hit.file_path), 120),
              edge: sanitizeLspText(hit.edge_kind, 32),
            })
          }
        }
        setBlast({
          modifiedCount: safeChangedPaths.length,
          callerCount: topCallers.length,
          testCount: testFiles.size,
          topCallers: topCallers.slice(0, 12),
          testFiles: [...testFiles].map((t) => sanitizeLspText(t, 256)).slice(0, 8),
        })
      })()
    }, 300)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [activeTab, workspaceRoot, changedKey, safeChangedPaths.length])
  const resizeCleanupRef = useRef<(() => void) | null>(null)
  const logListRef = useRef<HTMLDivElement>(null)

  const logEntries = useIdeLogs((state) => state.entries)
  const filteredLogs = useMemo(
    () => (logChannel === "all" ? logEntries : logEntries.filter((entry) => entry.channel === logChannel)),
    [logEntries, logChannel],
  )
  const logErrorCount = useMemo(
    () => filteredLogs.filter((entry) => entry.level === "error").length,
    [filteredLogs],
  )

  const rawTerminals = useIde((state) => state.terminalsByThread[threadId])
  const rawActiveTerminalId = useIde((state) => state.activeTerminalByThread[threadId])
  const pinnedItems = useIde((state) => state.pinnedContextByThread[threadId])
  const terminals = useMemo(
    () => (rawTerminals !== undefined && rawTerminals.length > 0 ? rawTerminals : [defaultIdeTerminal(threadId)]),
    [rawTerminals, threadId],
  )
  const activeTerminalId = useMemo(() => {
    if (rawActiveTerminalId !== undefined && terminals.some((t) => t.id === rawActiveTerminalId)) return rawActiveTerminalId
    return terminals[0]?.id ?? defaultIdeTerminal(threadId).id
  }, [rawActiveTerminalId, terminals, threadId])

  useEffect(() => {
    if (activeTab !== "output" || logListRef.current === null) return
    logListRef.current.scrollTop = logListRef.current.scrollHeight
  }, [activeTab, filteredLogs.length])

  useEffect(() => () => {
    resizeCleanupRef.current?.()
    resizeCleanupRef.current = null
  }, [])

  const errorCount = diagnostics.filter((d) => d.severity.toLowerCase() === "error").length
  const warnCount = diagnostics.filter((d) => d.severity.toLowerCase() === "warning").length
  const filteredDiagnostics = diagnostics.filter((d) => {
    if (severityFilter === "all") return true
    return d.severity.toLowerCase() === severityFilter
  })

  const startResize = (event: ReactPointerEvent<HTMLDivElement>): void => {
    event.preventDefault()
    resizeCleanupRef.current?.()
    const startY = event.clientY
    const startHeight = height
    const onMove = (move: PointerEvent): void => {
      setIdeTerminalHeight(startHeight + (startY - move.clientY))
    }
    const stop = (): void => {
      window.removeEventListener("pointermove", onMove)
      window.removeEventListener("pointerup", stop)
      window.removeEventListener("pointercancel", stop)
      resizeCleanupRef.current = null
    }
    resizeCleanupRef.current = stop
    window.addEventListener("pointermove", onMove)
    window.addEventListener("pointerup", stop)
    window.addEventListener("pointercancel", stop)
  }

  return (
    <section className="ide-terminal-drawer" style={{ height }} aria-label="IDE bottom panel">
      <div className="ide-h-resizer" role="separator" aria-orientation="horizontal" aria-label="Resize bottom panel" onPointerDown={startResize} />
      <div className="ide-terminal-head">
        <div className="ide-drawer-title">
          {activeTab === "terminal" && (
            <>
              <SquareTerminal size={13} />
              <div className="ide-term-sessions" role="tablist" aria-label="Terminal sessions">
                {terminals.map((term, idx) => {
                  const active = term.id === activeTerminalId
                  const canClose = idx > 0 && term.sticky !== true
                  return (
                    <div key={term.id} className={cx("ide-term-pill", active && "is-active")}>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className="ide-term-pill-btn"
                        onClick={() => setActiveIdeTerminal(threadId, term.id)}
                      >
                        {term.label}
                      </button>
                      {canClose && (
                        <button
                          type="button"
                          className="ide-term-pill-close"
                          aria-label={`Close ${term.label}`}
                          onClick={() => {
                            if (closeIdeTerminal(threadId, term.id)) closeTerminal(threadId, term.id)
                          }}
                        >
                          <X size={11} />
                        </button>
                      )}
                    </div>
                  )
                })}
                <button
                  type="button"
                  className="ide-term-add"
                  title={terminals.length >= PANEL_LIMITS.terminal ? `Maximum ${String(PANEL_LIMITS.terminal)} terminals` : "New terminal"}
                  aria-label="New terminal"
                  disabled={terminals.length >= PANEL_LIMITS.terminal}
                  onClick={() => addIdeTerminal(threadId)}
                >
                  <Plus size={13} />
                </button>
              </div>
            </>
          )}
          {activeTab === "problems" && (
            <>
              <AlertCircle size={13} />
              <span>Problems</span>
              {diagnostics.length > 0 && (
                <span className={cx("ide-bottom-count", errorCount > 0 && "is-error")}>{diagnostics.length}</span>
              )}
            </>
          )}
          {activeTab === "references" && (
            <>
              <SearchCode size={13} />
              <span>References</span>
              {references !== null && !references.loading && (
                <span className="ide-bottom-count">{references.items.length}</span>
              )}
            </>
          )}
          {activeTab === "calls" && (
            <>
              <GitFork size={13} />
              <span>Calls</span>
              {fcgTab === "callers" && fcgImpact !== undefined && fcgImpact.topCallers.length > 0 && (
                <span className="ide-bottom-count">{fcgImpact.topCallers.length}</span>
              )}
              {fcgTab === "outline" && fcgOutline.length > 0 && (
                <span className="ide-bottom-count">{fcgOutline.length}</span>
              )}
            </>
          )}
          {activeTab === "output" && (
            <>
              <ScrollText size={13} />
              <span>Output</span>
              {filteredLogs.length > 0 && (
                <span className={cx("ide-bottom-count", logErrorCount > 0 && "is-error")}>{filteredLogs.length}</span>
              )}
            </>
          )}
        </div>

        <div className="ide-bottom-actions">
          {activeTab === "terminal" && (
            <>
              {(() => {
                const activeTerm = terminals.find((t) => t.id === activeTerminalId)
                const termLabel = activeTerm?.label ?? "Terminal"
                const isPinned = pinnedItems?.some((p) => p.kind === "terminal" && p.terminalId === activeTerminalId) === true
                return (
                  <button
                    type="button"
                    className={cx("ide-pin-btn", isPinned && "is-pinned")}
                    title={isPinned ? `Unpin ${termLabel} from Agent context` : `Pin ${termLabel} to Agent context`}
                    aria-pressed={isPinned}
                    onClick={() => {
                      const res = toggleIdePinnedContext(threadId, { kind: "terminal", label: termLabel, terminalId: activeTerminalId })
                      if (res === "limit") toast("info", "Pinned context limit reached (12 items).")
                      else toast("info", res === "pinned" ? `Pinned ${termLabel} to Agent context.` : `Unpinned ${termLabel}.`)
                    }}
                  >
                    <Pin size={12} /> {isPinned ? "Pinned" : "Pin"}
                  </button>
                )
              })()}
              <button
                type="button"
                className="ide-agent-action"
                title="Send terminal selection or recent output to Agent"
                onClick={() => {
                  const activeTerm = terminals.find((t) => t.id === activeTerminalId)
                  sendTerminalToAgent(threadId, activeTerminalId, activeTerm?.label ?? "Terminal")
                }}
              >
                <Sparkles size={12} /> Send to Agent
              </button>
            </>
          )}
          {activeTab === "problems" && diagnostics.length > 0 && (
            <>
              <div className="segmented segmented-sm">
                <button type="button" className={cx("segment", severityFilter === "all" && "is-active")} onClick={() => setSeverityFilter("all")}>
                  All
                </button>
                <button type="button" className={cx("segment", severityFilter === "error" && "is-active")} onClick={() => setSeverityFilter("error")}>
                  Errors ({errorCount})
                </button>
                <button type="button" className={cx("segment", severityFilter === "warning" && "is-active")} onClick={() => setSeverityFilter("warning")}>
                  Warnings ({warnCount})
                </button>
              </div>
              <button
                type="button"
                className="ide-agent-action"
                hidden={!threadId}
                disabled={!threadId || filteredDiagnostics.length === 0}
                title="Send visible problems to Agent dock"
                onClick={() => sendDiagnosticsToAgent(threadId, filteredDiagnostics, activeFilePath)}
              >
                <Sparkles size={12} /> Fix with Agent
              </button>
            </>
          )}
          {activeTab === "calls" && (
            <>
              {fcgStatus?.available === true && (fcgStats?.saved_tokens ?? 0) > 0 && (
                <span
                  className="fcg-line"
                  title={`fcg saved ${(fcgStats?.saved_tokens ?? 0).toLocaleString()} tokens across ${fcgStats?.total_calls ?? 0} calls`}
                >
                  {fcgStats?.savings_pct === undefined ? `${(fcgStats?.saved_tokens ?? 0).toLocaleString()} tok saved` : `${Math.round(fcgStats.savings_pct)}% saved`}
                </span>
              )}
              {fcgTab === "callers" && fcgStatus?.available === true && (
                <label className="fcg-test-toggle">
                  <input type="checkbox" checked={fcgIncludeTests} onChange={(e) => setFcgIncludeTests(e.target.checked)} />
                  tests
                </label>
              )}
              <div className="segmented segmented-sm">
                <button type="button" className={cx("segment", fcgTab === "outline" && "is-active")} onClick={() => setFcgTab("outline")}>
                  <ListTree size={11} /> Outline
                </button>
                <button type="button" className={cx("segment", fcgTab === "callers" && "is-active")} onClick={() => setFcgTab("callers")}>
                  <GitFork size={11} /> Callers
                </button>
              </div>
            </>
          )}
          {activeTab === "output" && (
            <>
              <div className="segmented segmented-sm">
                <button type="button" className={cx("segment", logChannel === "all" && "is-active")} onClick={() => setLogChannel("all")}>
                  All
                </button>
                <button type="button" className={cx("segment", logChannel === "lsp" && "is-active")} onClick={() => setLogChannel("lsp")}>
                  LSP
                </button>
                <button type="button" className={cx("segment", logChannel === "editor" && "is-active")} onClick={() => setLogChannel("editor")}>
                  Editor
                </button>
              </div>
              <IconButton
                label="Clear logs"
                size="sm"
                disabled={filteredLogs.length === 0}
                onClick={() => clearIdeLogs(logChannel === "all" ? undefined : logChannel)}
              >
                <Trash2 size={13} />
              </IconButton>
            </>
          )}
          <IconButton label="Close bottom panel" size="sm" onClick={() => setIdeTerminalOpen(false)}>
            <X size={14} />
          </IconButton>
        </div>
      </div>

      <div className="ide-terminal-body">
        {activeTab === "terminal" ? (
          <TerminalView key={activeTerminalId} threadId={threadId} terminalId={activeTerminalId} />
        ) : activeTab === "problems" ? (
          <div className="ide-bottom-list">
            {diagnosticError && <div className="sidebar-note" role="status">FCG diagnostics unavailable. {diagnosticError}</div>}
            {projectStatus && <div className="sidebar-note" role="status">{projectStatus}</div>}
            {!projectStatus && activeFilePath === undefined ? (
              <div className="sidebar-note">Open a file to inspect FCG LSP diagnostics.</div>
            ) : filteredDiagnostics.length === 0 ? (
              diagnostics.length > 0 ? <div className="sidebar-note">No matching problems.</div>
                : checking ? <div className="sidebar-note" role="status">Checking for problems...</div>
                : diagnosticError ? null : <div className="sidebar-note">{projectStatus ? "No problems reported for checked files." : `No diagnostics for ${basename(activeFilePath ?? "")}.`}</div>
            ) : (
              filteredDiagnostics.map((diag, index) => {
                const sev = diag.severity.toLowerCase()
                const msg = sanitizeLspText(diag.message, 400)
                const meta = [sanitizeLspText(diag.source, 48), sanitizeLspText(diag.code, 48)].filter(Boolean).join(" ")
                return (
                  <div key={`${diag.path}:${String(diag.line)}:${String(diag.col)}:${index}`} className="ide-bottom-row-wrap">
                    <button
                      type="button"
                      className="ide-bottom-row"
                      onClick={() => openIdeFile({ projectId, threadId: threadId || undefined }, diag.path, diag.line)}
                    >
                      <span className={cx("ide-diag-icon", sev === "error" ? "is-error" : sev === "warning" ? "is-warning" : "is-info")}>
                        {sev === "error" ? <AlertCircle size={13} /> : sev === "warning" ? <AlertTriangle size={13} /> : <Info size={13} />}
                      </span>
                      <span className="ide-bottom-msg">{msg}</span>
                      {meta.length > 0 && <span className="ide-bottom-meta">{meta}</span>}
                      <span className="ide-bottom-loc">
                        {diag.path}:{diag.line}:{diag.col}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="ide-log-send"
                      hidden={!threadId}
                      disabled={!threadId}
                      title="Fix this problem with Agent"
                      aria-label="Fix this problem with Agent"
                      onClick={() => sendDiagnosticsToAgent(threadId, [diag], activeFilePath)}
                    >
                      <Sparkles size={12} />
                    </button>
                  </div>
                )
              })
            )}
          </div>
        ) : activeTab === "references" ? (
          <div className="ide-bottom-list">
            {references === null ? (
              <div className="sidebar-note">Place the cursor on a symbol and press Shift+F12 (or click References) to find all references via FCG LSP.</div>
            ) : references.loading ? (
              <div className="pane-loading">
                <Spinner size={12} /> Finding references for {references.symbol}…
              </div>
            ) : references.error !== undefined ? (
              <div className="sidebar-note">{references.error}</div>
            ) : references.items.length === 0 ? (
              <div className="sidebar-note">No references found for “{references.symbol}”.</div>
            ) : (
              references.items.map((loc, index) => (
                <button
                  key={`${loc.path}:${String(loc.line)}:${String(loc.col)}:${index}`}
                  type="button"
                  className="ide-bottom-row"
                  disabled={loc.external === true}
                  title={loc.external === true ? "External symbol (outside workspace)" : loc.path}
                  onClick={() => openIdeFile(threadId, loc.path, loc.line)}
                >
                  <SearchCode size={12} className="ide-tree-icon" />
                  <span className="ide-bottom-msg">{sanitizeLspText(loc.path, 512)}</span>
                  {loc.external === true && <span className="ide-bottom-meta">external</span>}
                  <span className="ide-bottom-loc">
                    Ln {loc.line}, Col {loc.col}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : activeTab === "output" ? (
          <div className="ide-bottom-list" ref={logListRef}>
            {filteredLogs.length === 0 ? (
              <div className="sidebar-note">No IDE output logged yet. LSP status, formatting, saves, and errors appear here.</div>
            ) : (
              filteredLogs.map((entry) => (
                <div key={entry.id} className={cx("ide-log-row", `is-${entry.level}`)}>
                  <span className="ide-log-time">{formatLogTime(entry.ts)}</span>
                  <span className={cx("ide-log-level", `is-${entry.level}`)}>{entry.level.toUpperCase()}</span>
                  <span className="ide-log-channel">{entry.channel}</span>
                  <span className="ide-log-source">{entry.source}</span>
                  <span className="ide-log-msg" title={entry.message}>{entry.message}</span>
                  <button
                    type="button"
                    className="ide-log-send"
                    title="Send log line to Agent dock"
                    aria-label="Send log line to Agent dock"
                    onClick={() => sendLogToAgent(threadId, entry)}
                  >
                    <Sparkles size={12} />
                  </button>
                </div>
              ))
            )}
          </div>
        ) : (
          <div className="ide-bottom-list">
            {blast !== null && blast.callerCount > 0 && (
              <div className="ide-blast-bar">
                <span className="ide-blast-stats">
                  <span className="ide-blast-pill">Worktree impact</span>
                  <span>
                    {blast.modifiedCount} modified · {blast.callerCount} caller{blast.callerCount === 1 ? "" : "s"}
                    {blast.testCount > 0 ? ` · ${blast.testCount} test file${blast.testCount === 1 ? "" : "s"}` : ""}
                  </span>
                </span>
                <button
                  type="button"
                  className="ide-agent-action"
                  title="Ask Agent to verify impacted callers and tests"
                  onClick={() => {
                    const callerLines = blast.topCallers.map((c) => `- ${c.file}:${c.line} (${c.edge} ${c.symbol})`).join("\n")
                    const testSection = blast.testFiles.length > 0 ? `\n\nImpacted test files:\n${blast.testFiles.map((t) => `- ${t}`).join("\n")}` : ""
                    appendPromptToAgent(
                      threadId,
                      `Please verify the blast radius of my ${blast.modifiedCount} modified file(s) and check if any of these callers or tests need updates:\n${callerLines}${testSection}`,
                      "Draft is too long to append blast-radius summary.",
                    )
                  }}
                >
                  <Sparkles size={12} /> Check with Agent
                </button>
              </div>
            )}
            {workspaceRoot === undefined || activeFilePath === undefined ? (
              <div className="fcg-empty">Open a local file to inspect its callers and symbol outline.</div>
            ) : fcgLoading ? (
              <div className="fcg-empty">
                <Spinner size={12} /> Loading…
              </div>
            ) : fcgStatus?.available !== true ? (
              <div className="fcg-empty">
                <code>fcg</code> not found. Install independently: <code>{fcgStatus?.installHint ?? FCG_INSTALL_HINT}</code>
              </div>
            ) : fcgTab === "outline" ? (
              fcgOutline.length === 0 ? (
                <div className="fcg-empty">No symbols indexed for {basename(activeFilePath)}.</div>
              ) : (
                <ul className="fcg-list">
                  {fcgOutline.map((entry, idx) => (
                    <li key={`${entry.path}:${entry.line_start}:${String(idx)}`}>
                      <button type="button" className="fcg-row" onClick={() => openIdeFile(threadId, entry.path, entry.line_start)}>
                        <span className="fcg-kind">{entry.kind}</span>
                        <span className="fcg-sig" title={entry.signature}>
                          {entry.signature}
                        </span>
                        <span className="fcg-line">:{entry.line_start}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )
            ) : fcgImpact === undefined || fcgImpact.topCallers.length === 0 ? (
              <div className="fcg-empty">
                No callers found for {basename(activeFilePath)}
                {fcgImpact !== undefined && fcgImpact.hiddenTests > 0 && !fcgIncludeTests ? ` (${fcgImpact.hiddenTests} test callers hidden)` : "."}
              </div>
            ) : (
              <ul className="fcg-list">
                {fcgImpact.topCallers.map((hit, idx) => (
                  <li key={`${hit.file_path}:${hit.line_start}:${String(idx)}`}>
                    <button type="button" className="fcg-row" onClick={() => openIdeFile(threadId, hit.file_path, hit.line_start)}>
                      <span className="fcg-kind">{hit.edge_kind}</span>
                      <span className="fcg-sig" title={`${hit.file_path}:${hit.line_start}`}>
                        {hit.symbol ?? basename(hit.file_path)}
                      </span>
                      <span className="fcg-line">
                        {basename(hit.file_path)}:{hit.line_start}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

import { AlertCircle, AlertTriangle, GitFork, Info, ListTree, Plus, ScrollText, SearchCode, Sparkles, SquareTerminal, Trash2, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { focusComposer } from "../../app/actions"
import {
  addIdeTerminal,
  closeIdeTerminal,
  defaultIdeTerminal,
  openIdeFile,
  setActiveIdeTerminal,
  setIdeTerminalHeight,
  setIdeTerminalOpen,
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
import { TerminalView } from "../inspector/TerminalPane"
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
  readonly threadId: string
  readonly height: number
  readonly activeTab: IdeBottomTab
  readonly activeFilePath?: string
  readonly workspaceRoot?: string
  readonly diagnostics: readonly FcgLspDiagnostic[]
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

function sendLogToAgent(threadId: string, entry: IdeLogEntry): void {
  const line = `[${formatLogTime(entry.ts)}] [${entry.channel.toUpperCase()} ${entry.level.toUpperCase()}] ${entry.source}: ${entry.message}`
  const snippet = `Please investigate this IDE log:\n\`\`\`\n${line}\n\`\`\``
  const prev = get().drafts[threadId] ?? ""
  const next = prev.trim().length > 0 ? `${prev}\n\n${snippet}` : snippet
  if (next.length > 24_000) {
    toast("error", "Draft is too long to append this log entry.")
    return
  }
  set({ drafts: { ...get().drafts, [threadId]: next } })
  focusComposer()
}

/**
 * Vertically resizable IDE bottom drawer (Zed-style Option A):
 * no persistent tab strip—switching happens via the icon-only buttons in the bottom status bar.
 * The header shows only the active panel's title, count, and contextual controls.
 * All LSP strings are sanitized (bidi/control stripped) and rendered as plain text.
 */
export function IdeBottomPanel({
  threadId,
  height,
  activeTab,
  activeFilePath,
  workspaceRoot,
  diagnostics,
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
              <span>Terminal</span>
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
          )}
          {activeTab === "problems" && diagnostics.length > 0 && (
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
            {activeFilePath === undefined ? (
              <div className="sidebar-note">Open a file to inspect FCG LSP diagnostics.</div>
            ) : filteredDiagnostics.length === 0 ? (
              <div className="sidebar-note">No diagnostics for {basename(activeFilePath)}.</div>
            ) : (
              filteredDiagnostics.map((diag, index) => {
                const sev = diag.severity.toLowerCase()
                const msg = sanitizeLspText(diag.message, 400)
                const meta = [sanitizeLspText(diag.source, 48), sanitizeLspText(diag.code, 48)].filter(Boolean).join(" ")
                return (
                  <button
                    key={`${diag.path}:${String(diag.line)}:${String(diag.col)}:${index}`}
                    type="button"
                    className="ide-bottom-row"
                    onClick={() => openIdeFile(threadId, diag.path || activeFilePath, diag.line)}
                  >
                    <span className={cx("ide-diag-icon", sev === "error" ? "is-error" : sev === "warning" ? "is-warning" : "is-info")}>
                      {sev === "error" ? <AlertCircle size={13} /> : sev === "warning" ? <AlertTriangle size={13} /> : <Info size={13} />}
                    </span>
                    <span className="ide-bottom-msg">{msg}</span>
                    {meta.length > 0 && <span className="ide-bottom-meta">{meta}</span>}
                    <span className="ide-bottom-loc">
                      {basename(diag.path || activeFilePath)}:{diag.line}:{diag.col}
                    </span>
                  </button>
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

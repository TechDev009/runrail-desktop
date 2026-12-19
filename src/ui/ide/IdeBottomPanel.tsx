import { AlertCircle, AlertTriangle, ArrowDownLeft, ArrowUpRight, Info, Link2, PhoneCall, Plus, Search, SquareTerminal, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import {
  addIdeTerminal,
  closeIdeTerminal,
  defaultIdeTerminal,
  openIdeFile,
  setActiveIdeTerminal,
  setIdeBottomTab,
  setIdeTerminalHeight,
  setIdeTerminalOpen,
  useIde,
  type IdeBottomTab,
} from "../../app/ide"
import { PANEL_LIMITS } from "../../app/persist"
import { getHost, toHostError } from "../../host"
import type { FcgFindHit, FcgLspCallEdge, FcgLspDiagnostic, FcgLspLocation } from "../../host/types"
import { basename } from "../../lib/format"
import { cx, IconButton, Spinner } from "../common"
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
  readonly workspaceRoot?: string
  readonly searchFocusNonce?: number
  readonly branchLabel: string
  readonly height: number
  readonly activeTab: IdeBottomTab
  readonly activeFilePath?: string
  readonly diagnostics: readonly FcgLspDiagnostic[]
  readonly references: IdeReferencesState | null
  readonly calls: IdeCallsState | null
  readonly onCallsDirection: (direction: "incoming" | "outgoing") => void
}

/**
 * Vertically resizable IDE bottom panel: Terminal · Problems · References · Call Hierarchy · Search.
 * All LSP strings are sanitized (bidi/control stripped) and rendered as plain text.
 */
export function IdeBottomPanel({
  threadId,
  workspaceRoot,
  searchFocusNonce,
  branchLabel,
  height,
  activeTab,
  activeFilePath,
  diagnostics,
  references,
  calls,
  onCallsDirection,
}: IdeBottomPanelProps) {
  const [severityFilter, setSeverityFilter] = useState<"all" | "error" | "warning">("all")
  const [searchQuery, setSearchQuery] = useState("")
  const [searchExact, setSearchExact] = useState(false)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchHits, setSearchHits] = useState<readonly FcgFindHit[]>([])
  const [searchTotal, setSearchTotal] = useState(0)
  const [searchError, setSearchError] = useState<string | undefined>(undefined)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const searchSeqRef = useRef(0)
  const resizeCleanupRef = useRef<(() => void) | null>(null)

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
    if (activeTab !== "search") return
    const id = window.requestAnimationFrame(() => {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
    })
    return () => window.cancelAnimationFrame(id)
  }, [activeTab, searchFocusNonce])

  useEffect(() => {
    if (activeTab !== "search" || workspaceRoot === undefined) return
    const trimmed = searchQuery.trim()
    if (trimmed.length < 2) {
      searchSeqRef.current++
      setSearchLoading(false)
      setSearchHits([])
      setSearchTotal(0)
      setSearchError(undefined)
      return
    }
    const host = getHost()
    const find = host.fcgFind
    if (find === undefined) {
      setSearchError("Project search unavailable in this host.")
      return
    }
    const seq = ++searchSeqRef.current
    setSearchLoading(true)
    setSearchError(undefined)
    const timer = window.setTimeout(() => {
      void find({
        root: workspaceRoot,
        query: trimmed,
        kind: "text",
        exact: searchExact,
        maxTokens: 2000,
      })
        .then((res) => {
          if (searchSeqRef.current !== seq) return
          setSearchHits(Array.isArray(res.hits) ? res.hits : [])
          setSearchTotal(typeof res.total === "number" ? res.total : res.hits.length)
          setSearchLoading(false)
        })
        .catch((err) => {
          if (searchSeqRef.current !== seq) return
          setSearchHits([])
          setSearchTotal(0)
          setSearchError(toHostError(err).message)
          setSearchLoading(false)
        })
    }, 200)
    return () => window.clearTimeout(timer)
  }, [activeTab, workspaceRoot, searchQuery, searchExact])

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
        <div className="ide-bottom-tabs" role="tablist" aria-label="Bottom panel views">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "terminal"}
            className={cx("ide-bottom-tab", activeTab === "terminal" && "is-active")}
            onClick={() => setIdeBottomTab("terminal")}
          >
            <SquareTerminal size={13} /> Terminal · {branchLabel}
            {terminals.length > 1 && <span className="ide-bottom-count">{terminals.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "problems"}
            className={cx("ide-bottom-tab", activeTab === "problems" && "is-active")}
            onClick={() => setIdeBottomTab("problems")}
          >
            <AlertCircle size={13} /> Problems
            {diagnostics.length > 0 && (
              <span className={cx("ide-bottom-count", errorCount > 0 && "is-error")}>{diagnostics.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "references"}
            className={cx("ide-bottom-tab", activeTab === "references" && "is-active")}
            onClick={() => setIdeBottomTab("references")}
          >
            <Link2 size={13} /> References
            {references !== null && !references.loading && (
              <span className="ide-bottom-count">{references.items.length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "calls"}
            className={cx("ide-bottom-tab", activeTab === "calls" && "is-active")}
            onClick={() => setIdeBottomTab("calls")}
          >
            <PhoneCall size={13} /> Calls
            {calls !== null && !calls.loading && <span className="ide-bottom-count">{calls.items.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "search"}
            className={cx("ide-bottom-tab", activeTab === "search" && "is-active")}
            onClick={() => setIdeBottomTab("search")}
          >
            <Search size={13} /> Search
            {searchHits.length > 0 && <span className="ide-bottom-count">{searchTotal || searchHits.length}</span>}
          </button>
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
          {activeTab === "calls" && calls !== null && (
            <div className="segmented segmented-sm">
              <button type="button" className={cx("segment", calls.direction === "incoming" && "is-active")} onClick={() => onCallsDirection("incoming")}>
                <ArrowDownLeft size={11} /> Callers
              </button>
              <button type="button" className={cx("segment", calls.direction === "outgoing" && "is-active")} onClick={() => onCallsDirection("outgoing")}>
                <ArrowUpRight size={11} /> Callees
              </button>
            </div>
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
                  <Link2 size={12} className="ide-tree-icon" />
                  <span className="ide-bottom-msg">{sanitizeLspText(loc.path, 512)}</span>
                  {loc.external === true && <span className="ide-bottom-meta">external</span>}
                  <span className="ide-bottom-loc">
                    Ln {loc.line}, Col {loc.col}
                  </span>
                </button>
              ))
            )}
          </div>
        ) : activeTab === "search" ? (
          <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "6px 10px",
                borderBottom: "1px solid var(--border)",
                flexShrink: 0,
              }}
            >
              <Search size={13} style={{ color: "var(--text-3)", flexShrink: 0 }} />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search across project files (Cmd+Shift+F)…"
                aria-label="Search across project files"
                style={{
                  flex: 1,
                  minWidth: 0,
                  background: "var(--surface)",
                  color: "var(--text)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  padding: "4px 8px",
                  fontSize: "var(--fs-xs)",
                  fontFamily: "var(--font-mono)",
                  outline: "none",
                }}
              />
              <button
                type="button"
                className={cx("segment", searchExact && "is-active")}
                title="Toggle exact match"
                onClick={() => setSearchExact((prev) => !prev)}
                style={{
                  padding: "3px 8px",
                  fontSize: "var(--fs-xs)",
                  border: "1px solid var(--border)",
                  borderRadius: "var(--radius-sm)",
                  background: searchExact ? "var(--accent-soft)" : "var(--surface)",
                  color: searchExact ? "var(--text)" : "var(--text-3)",
                  cursor: "pointer",
                }}
              >
                Exact
              </button>
              {searchLoading ? (
                <Spinner size={12} />
              ) : searchQuery.trim().length >= 2 ? (
                <span style={{ fontSize: "var(--fs-xs)", color: "var(--text-3)", whiteSpace: "nowrap" }}>
                  {searchTotal} {searchTotal === 1 ? "match" : "matches"}
                </span>
              ) : null}
            </div>
            <div className="ide-bottom-list" style={{ flex: 1, minHeight: 0, overflow: "auto" }}>
              {workspaceRoot === undefined ? (
                <div className="sidebar-note">Open a local workspace to search across project files.</div>
              ) : searchQuery.trim().length < 2 ? (
                <div className="sidebar-note">Type at least 2 characters to search across the project via FCG.</div>
              ) : searchError !== undefined ? (
                <div className="sidebar-note">{searchError}</div>
              ) : searchLoading && searchHits.length === 0 ? (
                <div className="pane-loading">
                  <Spinner size={12} /> Searching project…
                </div>
              ) : searchHits.length === 0 ? (
                <div className="sidebar-note">No matches for “{searchQuery.trim()}”.</div>
              ) : (
                searchHits.map((hit, index) => {
                  const hitPath = hit.path ?? hit.file_path ?? ""
                  const hitLine = hit.line ?? hit.line_start ?? 1
                  const snippet = sanitizeLspText(hit.snippet ?? hit.signature ?? hit.symbol ?? "", 240)
                  return (
                    <button
                      key={`${hitPath}:${String(hitLine)}:${index}`}
                      type="button"
                      className="ide-bottom-row"
                      disabled={hitPath.length === 0}
                      onClick={() => {
                        if (hitPath.length > 0) openIdeFile(threadId, hitPath, hitLine)
                      }}
                    >
                      <span className="ide-bottom-meta" style={{ flexShrink: 0 }}>
                        {basename(hitPath)}:{hitLine}
                      </span>
                      <span className="ide-bottom-msg" style={{ fontFamily: "var(--font-mono)", fontSize: "var(--fs-xs)" }}>
                        {snippet || hitPath}
                      </span>
                      <span className="ide-bottom-loc">{hitPath}</span>
                    </button>
                  )
                })
              )}
            </div>
          </div>
        ) : (
          <div className="ide-bottom-list">
            {calls === null ? (
              <div className="sidebar-note">Place the cursor on a function and click Calls to inspect incoming/outgoing call hierarchy via FCG LSP.</div>
            ) : calls.loading ? (
              <div className="pane-loading">
                <Spinner size={12} /> Loading {calls.direction} calls for {calls.symbol}…
              </div>
            ) : calls.error !== undefined ? (
              <div className="sidebar-note">{calls.error}</div>
            ) : calls.items.length === 0 ? (
              <div className="sidebar-note">No {calls.direction} calls found for “{calls.symbol}”.</div>
            ) : (
              calls.items.map((edge, index) => (
                <button
                  key={`${edge.path}:${edge.name}:${String(edge.line)}:${index}`}
                  type="button"
                  className="ide-bottom-row"
                  disabled={edge.external === true}
                  onClick={() => openIdeFile(threadId, edge.path, edge.call_sites[0] ?? edge.line)}
                >
                  <span className="ide-sym-kind">{sanitizeLspText(edge.kind, 24)}</span>
                  <span className="ide-bottom-msg">{sanitizeLspText(edge.name, 160)}</span>
                  <span className="ide-bottom-loc">
                    {basename(edge.path)}:{edge.call_sites[0] ?? edge.line}
                  </span>
                </button>
              ))
            )}
          </div>
        )}
      </div>
    </section>
  )
}

import { AlertCircle, AlertTriangle, ArrowDownLeft, ArrowUpRight, Info, Link2, PhoneCall, SquareTerminal, X } from "lucide-react"
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react"
import { openIdeFile, setIdeBottomTab, setIdeTerminalHeight, setIdeTerminalOpen, type IdeBottomTab } from "../../app/ide"
import type { FcgLspCallEdge, FcgLspDiagnostic, FcgLspLocation } from "../../host/types"
import { basename } from "../../lib/format"
import { cx, IconButton, Spinner } from "../common"
import { sanitizeLspText } from "../inspector/codeEditor"
import { TerminalView } from "../inspector/TerminalPane"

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
 * Vertically resizable IDE bottom panel: Terminal · Problems · References · Call Hierarchy.
 * All LSP strings are sanitized (bidi/control stripped) and rendered as plain text.
 */
export function IdeBottomPanel({
  threadId,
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
  const resizeCleanupRef = useRef<(() => void) | null>(null)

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
            <SquareTerminal size={12} /> Terminal · {branchLabel}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "problems"}
            className={cx("ide-bottom-tab", activeTab === "problems" && "is-active")}
            onClick={() => setIdeBottomTab("problems")}
          >
            <AlertCircle size={12} /> Problems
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
            <Link2 size={12} /> References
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
            <PhoneCall size={12} /> Calls
            {calls !== null && !calls.loading && <span className="ide-bottom-count">{calls.items.length}</span>}
          </button>
        </div>

        <div className="ide-bottom-actions">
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
            <X size={13} />
          </IconButton>
        </div>
      </div>

      <div className="ide-terminal-body">
        {activeTab === "terminal" ? (
          <TerminalView threadId={threadId} terminalId={`ide-term-${threadId}`} />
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

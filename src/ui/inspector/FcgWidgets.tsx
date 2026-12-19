import { GitFork, ListTree, X } from "lucide-react"
import { useEffect, useState } from "react"
import { fcgFetchImpact, fcgFetchOutline, fcgFetchStats, FCG_INSTALL_HINT, getFcgStatus, summarizeImpact, type ImpactSummary } from "../../app/fcg"
import type { FcgOutlineEntry, FcgStatsResult, FcgStatus } from "../../host/types"
import { basename } from "../../lib/format"
import { cx, IconButton, Spinner } from "../common"

export type FcgDrawerTab = "outline" | "callers"

interface FileFcgDrawerProps {
  readonly root: string
  readonly path: string
  readonly tab: FcgDrawerTab
  readonly onTab: (tab: FcgDrawerTab) => void
  readonly onClose: () => void
  readonly onJump: (path: string, line: number) => void
}

/**
 * Collapsible IDE-lite drawer powered by independent `fcg`:
 * shows Symbol Outline and Callers/Impact for the active file, with honest fallback when `fcg` is absent.
 */
export function FileFcgDrawer({ root, path, tab, onTab, onClose, onJump }: FileFcgDrawerProps) {
  const [status, setStatus] = useState<FcgStatus | undefined>(undefined)
  const [outline, setOutline] = useState<readonly FcgOutlineEntry[]>([])
  const [impact, setImpact] = useState<ImpactSummary | undefined>(undefined)
  const [stats, setStats] = useState<FcgStatsResult | null>(null)
  const [includeTests, setIncludeTests] = useState(false)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let live = true
    void fcgFetchStats(root).then((result) => {
      if (live) setStats(result)
    })
    return () => {
      live = false
    }
  }, [root])

  useEffect(() => {
    let live = true
    setLoading(true)
    void (async () => {
      const s = await getFcgStatus(root)
      if (!live) return
      setStatus(s)
      if (!s.available) {
        setStats(null)
        setLoading(false)
        return
      }
      try {
        if (tab === "outline") {
          const entries = await fcgFetchOutline(root, path)
          if (live) setOutline(entries)
        } else {
          const res = await fcgFetchImpact(root, path, includeTests)
          if (live) setImpact(res === null ? undefined : summarizeImpact(res))
        }
      } catch {
        if (live) {
          if (tab === "outline") setOutline([])
          else setImpact(undefined)
        }
      } finally {
        if (live) setLoading(false)
      }
    })()
    return () => {
      live = false
    }
  }, [root, path, tab, includeTests])

  const savedTokens = stats?.saved_tokens ?? 0
  const savingsPct = stats?.savings_pct

  return (
    <div className="fcg-drawer" role="region" aria-label={tab === "outline" ? "Symbol outline" : "Callers"}>
      <div className="fcg-drawer-head">
        <div className="fcg-drawer-tabs">
          <button type="button" className={cx("fcg-tab", tab === "outline" && "is-active")} onClick={() => onTab("outline")}>
            <ListTree size={12} /> Outline
          </button>
          <button type="button" className={cx("fcg-tab", tab === "callers" && "is-active")} onClick={() => onTab("callers")}>
            <GitFork size={12} /> Callers
          </button>
        </div>
        <div className="fcg-drawer-right">
          {status?.available === true && savedTokens > 0 && (
            <span
              className="fcg-line"
              title={`fcg saved ${savedTokens.toLocaleString()} tokens across ${stats?.total_calls ?? 0} calls`}
            >
              {savingsPct === undefined ? `${savedTokens.toLocaleString()} tok saved` : `${Math.round(savingsPct)}% saved`}
            </span>
          )}
          {tab === "callers" && status?.available === true && (
            <label className="fcg-test-toggle">
              <input type="checkbox" checked={includeTests} onChange={(e) => setIncludeTests(e.target.checked)} />
              tests
            </label>
          )}
          <IconButton label="Close code graph drawer" size="sm" onClick={onClose}>
            <X size={12} />
          </IconButton>
        </div>
      </div>

      <div className="fcg-drawer-body">
        {loading ? (
          <div className="fcg-empty">
            <Spinner size={12} /> Loading…
          </div>
        ) : status?.available !== true ? (
          <div className="fcg-empty">
            <code>fcg</code> not found. Install independently: <code>{status?.installHint ?? FCG_INSTALL_HINT}</code>
          </div>
        ) : tab === "outline" ? (
          outline.length === 0 ? (
            <div className="fcg-empty">No symbols indexed for {basename(path)}.</div>
          ) : (
            <ul className="fcg-list">
              {outline.map((entry, idx) => (
                <li key={`${entry.path}:${entry.line_start}:${idx}`}>
                  <button type="button" className="fcg-row" onClick={() => onJump(entry.path, entry.line_start)}>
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
        ) : impact === undefined || impact.topCallers.length === 0 ? (
          <div className="fcg-empty">
            No callers found for {basename(path)}
            {impact !== undefined && impact.hiddenTests > 0 && !includeTests ? ` (${impact.hiddenTests} test callers hidden)` : "."}
          </div>
        ) : (
          <ul className="fcg-list">
            {impact.topCallers.map((hit, idx) => (
              <li key={`${hit.file_path}:${hit.line_start}:${idx}`}>
                <button type="button" className="fcg-row" onClick={() => onJump(hit.file_path, hit.line_start)}>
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
    </div>
  )
}

interface ReviewImpactBadgeProps {
  readonly root: string
  readonly path: string
  readonly sensitive?: boolean
  readonly deleted?: boolean
  readonly onJump: (path: string, line: number) => void
}

/**
 * Compact blast-radius badge for ReviewPane diff headers.
 * Never queries `fcg` on sensitive or deleted files (Security Gate S6).
 */
export function ReviewImpactBadge({ root, path, sensitive, deleted, onJump }: ReviewImpactBadgeProps) {
  const [summary, setSummary] = useState<ImpactSummary | undefined>(undefined)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (sensitive === true || deleted === true) {
      setSummary(undefined)
      return
    }
    let live = true
    const timer = window.setTimeout(() => {
      void (async () => {
        const s = await getFcgStatus(root)
        if (!live || !s.available) return
        try {
          const res = await fcgFetchImpact(root, path, false)
          if (live && res !== null) setSummary(summarizeImpact(res))
        } catch {
          if (live) setSummary(undefined)
        }
      })()
    }, 80)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [root, path, sensitive, deleted])

  if (summary === undefined || summary.callerCount === 0) return null

  return (
    <span className="fcg-impact-wrap" onClick={(e) => e.stopPropagation()}>
      <button
        type="button"
        className={cx("fcg-impact-badge", summary.bridgeCount > 0 && "has-bridge")}
        title={`Blast radius: ${summary.callerCount} caller${summary.callerCount === 1 ? "" : "s"}${summary.bridgeCount > 0 ? ` (${summary.bridgeCount} cross-boundary)` : ""}`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <GitFork size={10} />
        {summary.callerCount}
        {summary.bridgeCount > 0 ? " · bridge" : ""}
      </button>
      {open && (
        <div className="fcg-impact-popover" role="dialog" aria-label={`Callers of ${basename(path)}`}>
          <div className="fcg-impact-pop-head">
            <span>
              {summary.callerCount} caller{summary.callerCount === 1 ? "" : "s"}
              {summary.hiddenTests > 0 ? ` (+${summary.hiddenTests} tests)` : ""}
            </span>
            <IconButton label="Close callers" size="sm" onClick={() => setOpen(false)}>
              <X size={12} />
            </IconButton>
          </div>
          <ul className="fcg-list">
            {summary.topCallers.map((hit, idx) => (
              <li key={`${hit.file_path}:${hit.line_start}:${idx}`}>
                <button
                  type="button"
                  className="fcg-row"
                  onClick={() => {
                    setOpen(false)
                    onJump(hit.file_path, hit.line_start)
                  }}
                >
                  <span className="fcg-kind">{hit.edge_kind}</span>
                  <span className="fcg-sig">{hit.symbol ?? basename(hit.file_path)}</span>
                  <span className="fcg-line">
                    {basename(hit.file_path)}:{hit.line_start}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </span>
  )
}

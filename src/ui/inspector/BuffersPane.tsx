import { Pin, RotateCcw, ShieldAlert, Trash2, Zap } from "lucide-react"
import {
  AUTO_BUFFER_MAX_TOKENS,
  clearContextGroup,
  promoteBuffer,
  resetDismissedAutoBuffers,
  unpinBuffer,
  useContextBuffers,
  type ContextBuffer,
} from "../../app/contextBuffers"
import { compact } from "../../lib/format"
import { cx } from "../common"

const EMPTY: readonly ContextBuffer[] = []
const EMPTY_DISMISSED: readonly string[] = []

/**
 * Dedicated Inspector tab for Compos-style Context Buffers: shows the auto-buffer token budget,
 * active `fcg` skeletons and pinned slices, and one-click promote/dismiss controls.
 */
export function BuffersPane({ threadId }: { readonly threadId: string }) {
  const buffers = useContextBuffers((state) => state.byThread[threadId] ?? EMPTY)
  const dismissed = useContextBuffers((state) => state.dismissedAutoByThread[threadId] ?? EMPTY_DISMISSED)

  const autoBuffers = buffers.filter((b) => b.source === "auto")
  const pinnedBuffers = buffers.filter((b) => b.source !== "auto")
  const autoTokens = autoBuffers.reduce((sum, b) => sum + b.tokens, 0)
  const pinnedTokens = pinnedBuffers.reduce((sum, b) => sum + b.tokens, 0)
  const autoPct = Math.min(100, Math.round((autoTokens / AUTO_BUFFER_MAX_TOKENS) * 100))

  return (
    <div className="buffers-pane">
      <div className="buffers-budget">
        <div className="buffers-budget-row">
          <span className="buffers-budget-title">
            <Zap size={12} /> Auto-Buffer Budget
          </span>
          <span className="mono">
            {compact(autoTokens)} / {compact(AUTO_BUFFER_MAX_TOKENS)} tok
          </span>
        </div>
        <div className="buffers-bar-track" aria-hidden="true">
          <div className="buffers-bar-fill" style={{ width: `${String(autoPct)}%` }} />
        </div>
        <div className="buffers-budget-sub">
          <span>
            {autoBuffers.length} auto · {pinnedBuffers.length} pinned ({compact(pinnedTokens)} tok)
          </span>
          <div className="buffers-budget-actions">
            {dismissed.length > 0 && (
              <button type="button" className="btn-link" onClick={() => resetDismissedAutoBuffers(threadId)}>
                <RotateCcw size={11} /> Restore {dismissed.length} dismissed
              </button>
            )}
            {buffers.length > 0 && (
              <button type="button" className="btn-link" onClick={() => clearContextGroup(threadId)}>
                <Trash2 size={11} /> Clear all
              </button>
            )}
          </div>
        </div>
      </div>

      {buffers.length === 0 ? (
        <div className="inspect-empty pad">
          <p>
            <strong>No active context buffers yet.</strong>
          </p>
          <p className="muted">
            Open any file in <strong>Files</strong> to auto-attach its compact <code>fcg</code> skeleton (~100 tok), or pin a file/diff explicitly.
          </p>
        </div>
      ) : (
        <div className="buffers-list">
          {buffers.map((buf) => {
            const isAuto = buf.source === "auto"
            return (
              <div key={buf.id} className={cx("buffer-card", isAuto ? "is-auto" : "is-pinned", buf.stale === true && "is-stale")}>
                <div className="buffer-card-head">
                  <span className="buffer-card-title">
                    {isAuto ? <Zap size={12} /> : <Pin size={12} />}
                    <span>{buf.label}</span>
                    <span className={cx("pill", isAuto ? "is-accent" : "is-ok")}>{isAuto ? "auto" : "pinned"}</span>
                    {buf.stale === true && <span className="pill is-warn">stale</span>}
                    {buf.redactions > 0 && (
                      <span className="pill is-warn" title={`${String(buf.redactions)} secret(s) redacted`}>
                        <ShieldAlert size={10} /> {buf.redactions}
                      </span>
                    )}
                  </span>
                  <span className="mono muted">{compact(buf.tokens)} tok</span>
                </div>
                {buf.sourcePath !== undefined && <div className="buffer-card-path mono muted">{buf.sourcePath}</div>}
                <pre className="buffer-card-preview">{buf.content.slice(0, 260)}{buf.content.length > 260 ? "\n…" : ""}</pre>
                <div className="buffer-card-actions">
                  {isAuto && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={() => promoteBuffer(threadId, buf.id)}>
                      <Pin size={11} /> Pin permanently
                    </button>
                  )}
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => unpinBuffer(threadId, buf.id)}>
                    {isAuto ? "Dismiss" : "Unpin"}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}

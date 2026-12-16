import { FileCode, FileDiff, GitFork, Globe, MessageSquare, Pin, ShieldAlert, Terminal, X } from "lucide-react"
import { clearContextGroup, unpinBuffer, useContextBuffers, type ContextBuffer, type ContextBufferKind } from "../../app/contextBuffers"
import { compact } from "../../lib/format"
import { cx } from "../common"

const EMPTY: readonly ContextBuffer[] = []

function kindIcon(kind: ContextBufferKind) {
  switch (kind) {
    case "file_slice":
      return <FileCode size={11} />
    case "impact_graph":
      return <GitFork size={11} />
    case "git_diff":
      return <FileDiff size={11} />
    case "terminal_tail":
      return <Terminal size={11} />
    case "browser_snapshot":
      return <Globe size={11} />
    case "pr_thread":
      return <MessageSquare size={11} />
  }
}

/**
 * Displays a thread's pinned Context Group buffers directly above the composer so both the
 * user and the agent see the exact structured context attached to upcoming turns.
 */
export function ContextGroupBar({ threadId }: { readonly threadId: string }) {
  const buffers = useContextBuffers((state) => state.byThread[threadId] ?? EMPTY)
  if (buffers.length === 0) return null

  const totalTokens = buffers.reduce((sum, b) => sum + b.tokens, 0)

  return (
    <div className="context-group-bar" role="region" aria-label="Pinned context buffers">
      <span className="context-group-head" title="Pinned context buffers sent with your next prompt">
        <Pin size={11} />
        {buffers.length} · ~{compact(totalTokens)} tok
      </span>
      <div className="context-group-chips">
        {buffers.map((buf) => (
          <span
            key={buf.id}
            className={cx("context-buffer-chip", buf.stale === true && "is-stale")}
            title={`${buf.label} (~${String(buf.tokens)} tok)${buf.redactions > 0 ? ` · ${String(buf.redactions)} secret(s) redacted` : ""}${buf.stale ? " · modified on disk" : ""}`}
          >
            {kindIcon(buf.kind)}
            <span className="context-buffer-label">{buf.label}</span>
            <span className="context-buffer-tok">{compact(buf.tokens)}</span>
            {buf.redactions > 0 && <ShieldAlert size={10} className="context-buffer-warn" />}
            <button
              type="button"
              className="context-buffer-remove"
              aria-label={`Unpin ${buf.label}`}
              onClick={() => unpinBuffer(threadId, buf.id)}
            >
              <X size={10} />
            </button>
          </span>
        ))}
      </div>
      {buffers.length > 1 && (
        <button type="button" className="context-group-clear" onClick={() => clearContextGroup(threadId)}>
          Clear
        </button>
      )}
    </div>
  )
}

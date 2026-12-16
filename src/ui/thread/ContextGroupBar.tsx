import { FileCode, FileDiff, GitFork, Globe, Layers, MessageSquare, Pin, ShieldAlert, Terminal, X, Zap } from "lucide-react"
import { clearContextGroup, promoteBuffer, unpinBuffer, useContextBuffers, type ContextBuffer, type ContextBufferKind } from "../../app/contextBuffers"
import { openPanel } from "../../app/panels"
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
 * Displays a thread's Context Group buffers (both zero-click `auto` fcg skeletons and `pinned`
 * slices) directly above the composer so both the user and the agent see exact token cost.
 */
export function ContextGroupBar({ threadId }: { readonly threadId: string }) {
  const buffers = useContextBuffers((state) => state.byThread[threadId] ?? EMPTY)

  if (buffers.length === 0) {
    return (
      <div className="context-group-bar is-empty" role="region" aria-label="Context buffers">
        <button
          type="button"
          className="context-group-empty-btn"
          onClick={() => openPanel(threadId, "buffers")}
          title="Open Buffers tab to inspect auto-context and token budget"
        >
          <Zap size={11} />
          <span>Auto-context ready · open a file for fcg skeleton (~100 tok)</span>
          <Layers size={11} />
        </button>
      </div>
    )
  }

  const totalTokens = buffers.reduce((sum, b) => sum + b.tokens, 0)

  return (
    <div className="context-group-bar" role="region" aria-label="Context buffers">
      <button
        type="button"
        className="context-group-head"
        title="Inspect Context Buffers & token budget"
        onClick={() => openPanel(threadId, "buffers")}
      >
        <Pin size={11} />
        {buffers.length} · ~{compact(totalTokens)} tok
      </button>
      <div className="context-group-chips">
        {buffers.map((buf) => {
          const isAuto = buf.source === "auto"
          return (
            <span
              key={buf.id}
              className={cx("context-buffer-chip", isAuto && "is-auto", buf.stale === true && "is-stale")}
              title={`${buf.label} (${isAuto ? "auto fcg" : "pinned"} · ~${String(buf.tokens)} tok)${buf.redactions > 0 ? ` · ${String(buf.redactions)} secret(s) redacted` : ""}${buf.stale ? " · modified on disk" : ""}`}
            >
              {isAuto ? <Zap size={10} /> : kindIcon(buf.kind)}
              <span className="context-buffer-label">{buf.label}</span>
              <span className="context-buffer-tok">{compact(buf.tokens)}</span>
              {buf.redactions > 0 && <ShieldAlert size={10} className="context-buffer-warn" />}
              {isAuto && (
                <button
                  type="button"
                  className="context-buffer-pin"
                  aria-label={`Pin ${buf.label}`}
                  title="Pin permanently"
                  onClick={() => promoteBuffer(threadId, buf.id)}
                >
                  <Pin size={9} />
                </button>
              )}
              <button
                type="button"
                className="context-buffer-remove"
                aria-label={isAuto ? `Dismiss ${buf.label}` : `Unpin ${buf.label}`}
                onClick={() => unpinBuffer(threadId, buf.id)}
              >
                <X size={10} />
              </button>
            </span>
          )
        })}
      </div>
      {buffers.length > 1 && (
        <button type="button" className="context-group-clear" onClick={() => clearContextGroup(threadId)}>
          Clear
        </button>
      )}
    </div>
  )
}

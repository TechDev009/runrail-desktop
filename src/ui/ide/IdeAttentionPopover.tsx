import { AlertCircle, Bell, Check, Clock, ExternalLink, Pause, ShieldAlert, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { APPROVAL_SETTLE_MS, triageKey, type WaitingItem } from "../../app/attention"
import { offersSessionApproval } from "../../app/engines"
import { approve, deny, dismissWaiting, openWaiting, stopQuiet, useWaiting } from "../../app/triage"
import { isQuestion } from "../../thread/reducer"
import { cx } from "../common"

/**
 * Phase 1: IDE Needs-Attention Triage Popover.
 *
 * Surfaces pending approvals, failed turns, quiet threads, and finished turns directly in the
 * IDE status bar without forcing a mode switch back to Harness. Enforces `APPROVAL_SETTLE_MS`
 * (500ms) before keyboard approvals can fire, and never offers blind bulk approval.
 */
export function IdeAttentionPopover() {
  const items = useWaiting()
  const [open, setOpen] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [settled, setSettled] = useState(false)
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)

  const clampedIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1)
  const selected: WaitingItem | undefined = items[clampedIndex]
  const approvalCount = items.filter((i) => i.kind === "approval").length
  const failedCount = items.filter((i) => i.kind === "failed").length
  const urgent = approvalCount > 0 || failedCount > 0

  // Enforce APPROVAL_SETTLE_MS whenever the focused approval changes so held keys never rubber-stamp.
  useEffect(() => {
    if (!open || selected === undefined || selected.kind !== "approval") {
      setSettled(false)
      return
    }
    setSettled(false)
    const timer = window.setTimeout(() => setSettled(true), APPROVAL_SETTLE_MS)
    return () => window.clearTimeout(timer)
  }, [open, selected?.key])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent): void => {
      if (boxRef.current !== null && !boxRef.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener("mousedown", onDown)
    return () => document.removeEventListener("mousedown", onDown)
  }, [open])

  useEffect(() => {
    if (items.length === 0 && open) setOpen(false)
  }, [items.length, open])

  useEffect(() => {
    if (open) popoverRef.current?.focus()
  }, [open])

  const runAction = async (item: WaitingItem, fn: () => Promise<void> | void): Promise<void> => {
    if (busyKey !== null) return
    setBusyKey(item.key)
    try {
      await fn()
    } finally {
      setBusyKey(null)
    }
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const sessionOffered = selected !== undefined && offersSessionApproval(selected.threadId)
    const action = triageKey(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        repeat: event.repeat,
      },
      selected,
      sessionOffered,
      settled,
    )
    if (action === undefined) return
    event.preventDefault()
    event.stopPropagation()
    if (action.kind === "close") {
      setOpen(false)
    } else if (action.kind === "move") {
      setSelectedIndex((i) => Math.max(0, Math.min(items.length - 1, i + action.by)))
    } else if (action.kind === "edge") {
      setSelectedIndex(action.to === "first" ? 0 : Math.max(0, items.length - 1))
    } else if (selected !== undefined) {
      if (action.kind === "open") {
        setOpen(false)
        openWaiting(selected)
      } else if (action.kind === "approve") {
        void runAction(selected, () => approve(selected, action.session === true))
      } else if (action.kind === "deny") {
        void runAction(selected, () => deny(selected))
      } else if (action.kind === "dismiss") {
        dismissWaiting(selected)
      }
    }
  }

  if (items.length === 0) return null

  return (
    <div ref={boxRef} className="ide-overlap-wrap">
      <button
        type="button"
        className={cx("ide-sb-btn", "ide-sb-attention", urgent ? "is-urgent" : "is-calm", open && "is-active")}
        title={`${String(items.length)} item${items.length === 1 ? "" : "s"} need attention across threads`}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {urgent ? <ShieldAlert size={12} /> : <Bell size={12} />}
        <span>{items.length} waiting</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          tabIndex={-1}
          className="ide-overlap-popover ide-attention-popover"
          role="dialog"
          aria-label="Swarm Needs-Attention Queue"
          onKeyDown={onKeyDown}
        >
          <div className="ide-overlap-head">
            <span>Needs Attention</span>
            <span className="muted">j/k · a approve · d deny · o open</span>
          </div>
          <div className="ide-overlap-list">
            {items.map((item, idx) => {
              const isSelected = idx === clampedIndex
              const question = item.approval !== undefined && isQuestion(item.approval)
              const busy = busyKey === item.key
              return (
                <div
                  key={item.key}
                  className={cx("ide-attention-item", isSelected && "is-selected", `is-${item.kind}`)}
                  onMouseEnter={() => setSelectedIndex(idx)}
                >
                  <div className="ide-attention-top">
                    <span className={cx("ide-attention-badge", `is-${item.kind}`)}>
                      {item.kind === "approval" ? (
                        <ShieldAlert size={11} />
                      ) : item.kind === "failed" ? (
                        <AlertCircle size={11} />
                      ) : item.kind === "quiet" ? (
                        <Clock size={11} />
                      ) : (
                        <Check size={11} />
                      )}
                      <span>{question ? "Question" : item.kind}</span>
                    </span>
                    <span className="ide-attention-title" title={item.title}>
                      {item.title}
                    </span>
                  </div>
                  {(item.approval?.action ?? item.tool?.presentation.title ?? item.tool?.name) !== undefined && (
                    <div className="ide-attention-detail">
                      {item.approval?.action ?? item.tool?.presentation.title ?? item.tool?.name}
                    </div>
                  )}
                  <div className="ide-attention-actions">
                    {item.kind === "approval" && !question && (
                      <>
                        <button
                          type="button"
                          className="ide-agent-action"
                          disabled={busy}
                          onClick={() => void runAction(item, () => approve(item, false))}
                        >
                          <Check size={11} /> Approve
                        </button>
                        <button
                          type="button"
                          className="ide-pin-btn"
                          disabled={busy}
                          onClick={() => void runAction(item, () => deny(item))}
                        >
                          <X size={11} /> Deny
                        </button>
                      </>
                    )}
                    {item.kind === "quiet" && (
                      <button
                        type="button"
                        className="ide-pin-btn"
                        disabled={busy}
                        onClick={() => {
                          stopQuiet(item)
                          dismissWaiting(item)
                        }}
                      >
                        <Pause size={11} /> Stop
                      </button>
                    )}
                    <button
                      type="button"
                      className="ide-pin-btn"
                      onClick={() => {
                        setOpen(false)
                        openWaiting(item)
                      }}
                    >
                      <ExternalLink size={11} /> Open
                    </button>
                    {item.kind !== "approval" && (
                      <button
                        type="button"
                        className="ide-pin-btn"
                        onClick={() => dismissWaiting(item)}
                      >
                        Dismiss
                      </button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

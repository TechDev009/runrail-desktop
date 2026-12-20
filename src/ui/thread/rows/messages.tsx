import { notSent } from "./approval"
import { Bot, Brain, ChevronDown, ChevronRight, CircleX, GitBranch, History, Hourglass, MessagesSquare, Pencil, RotateCcw, TriangleAlert } from "lucide-react"
import { memo, useEffect, useState } from "react"

import { askAgain, retry } from "../../../app/engines"

import { forkThread } from "../../../app/workflows"

import { get, openThread, threadById, useApp } from "../../../app/store"
import { openRewind } from "../../../app/rewind"
import { forkAt } from "../../../app/fork"

import { PLAN_LIMIT_CODE } from "../../../app/limitCheck"
import { CLAUDE_SDK_CODE } from "../../../app/claudeSdk"

import { hasCapability } from "../../../protocol/schemas"
import { isBusy } from "../../../thread/reducer"
import { ReadAloudButton } from "../Voice"


import type { AssistantItem, ReasoningItem, UserItem } from "../../../thread/reducer"
import { displayPrompt } from "../../../thread/reducer"
import { ciLogsOf } from "../../../thread/ciLogs"
import { messageFrom, threadsIn } from "../../../thread/threadContext"

import { duration, plural } from "../../../lib/format"
import { Button, CopyButton, cx, IconButton } from "../../common"
import { splitPastes } from "../../../app/paste"
import { PasteAttachment } from "../PasteAttachment"
import { Markdown } from "../Markdown"

export const UserRow = memo(function UserRow({ item, threadId }: { readonly item: UserItem; readonly threadId: string }) {
  const { text, pastes } = splitPastes(displayPrompt(item.text, item.truncated), item.truncated)
  const mentioned = threadsIn(item.text)
  const from = messageFrom(item.text)
  const ci = ciLogsOf(item.text)
  return (
    <div className={cx("row-user", item.state === "sending" && "is-sending", item.state === "failed" && item.errorCode !== CLAUDE_SDK_CODE && "is-failed")}>
      <div className="user-bubble">
        {item.steer === true && <span className="user-tag">Steer</span>}
        {item.images !== undefined && item.images.length > 0 && (
          <div className="user-images">
            {item.images.map((url) => (
              <img key={url} src={url} alt="Attached image" />
            ))}
          </div>
        )}
        {pastes.length > 0 && (
          <div className="user-pastes">
            {pastes.map((block) => <PasteAttachment key={block.id} block={block} />)}
          </div>
        )}
        {text.length > 0 && <div className="user-text">{text}</div>}
        {item.attachments > (item.images?.length ?? 0) && <div className="user-attach">{plural(item.attachments - (item.images?.length ?? 0), "attachment")}</div>}
      </div>
      <div className="row-hover-actions">
        <CopyButton text={[text, ...pastes.map((block) => block.text)].filter(Boolean).join("\n\n")} label="Copy message" />
        {item.state === "sent" && item.steer !== true && (
          <>
            <RewindActions threadId={threadId} itemKey={item.key} />
            <ForkButton threadId={threadId} itemKey={item.key} label="Fork from before this message" />
          </>
        )}
      </div>
      {(item.recalled !== undefined || item.recallNote !== undefined) && <RecallCard recalled={item.recalled ?? []} {...(item.recallNote === undefined ? {} : { note: item.recallNote })} />}
      {from !== undefined && <FromThread id={from.id} title={from.title} />}
      {ci !== undefined && (
        <div className="user-context">
          <CircleX size={12} aria-hidden="true" /> With the failing checks' logs from #{ci.number}
        </div>
      )}
      {mentioned.length > 0 && (
        <div className="user-context">
          <MessagesSquare size={12} aria-hidden="true" /> Context from {mentioned.join(", ")}
        </div>
      )}
      {item.state === "sending" && <div className="user-state">Sending…</div>}
      {item.state === "failed" && item.errorCode === CLAUDE_SDK_CODE && (
        <div className="user-state" role="status">
          <Hourglass size={12} aria-hidden="true" /> Waiting for your answer below
        </div>
      )}
      {item.state === "failed" && item.errorCode !== CLAUDE_SDK_CODE && (
        <div className="user-state is-error" role="alert" title={item.errorCode}>
          <TriangleAlert size={12} /> {notSent(item)}
          {/* A message held for a used-up plan goes on its own when the limit resets; this sends it now regardless. */}
          <Button size="sm" icon={<RotateCcw size={12} />} onClick={() => retry(threadId, item.key, item.errorCode === PLAN_LIMIT_CODE)}>
            {item.errorCode === PLAN_LIMIT_CODE ? "Send anyway" : "Retry"}
          </Button>
        </div>
      )}
    </div>
  )
})

/** A message another thread's agent sent; opens that thread while it still exists. */
function FromThread({ id, title }: { readonly id: string; readonly title: string }) {
  const exists = useApp((state) => state.threads.some((thread) => thread.id === id))
  return (
    <div className="user-context">
      <Bot size={12} aria-hidden="true" /> Sent by the agent in{" "}
      {exists ? (
        <button type="button" className="user-context-link" onClick={() => openThread(id)} title="Open that thread">
          {threadById(id)?.title ?? title}
        </button>
      ) : (
        title
      )}
    </div>
  )
}

/** Edit and go back, on a message that started a turn, while the thread is between turns. */
function RewindActions({ threadId, itemKey }: { readonly threadId: string; readonly itemKey: string }) {
  const ready = useApp((state) => {
    const runtime = state.runtime[threadId]
    return runtime !== undefined && hasCapability(runtime.contract, "session.rewind") && !isBusy(runtime.timeline) && runtime.queue.length === 0
  })
  if (!ready) return null
  return (
    <>
      <IconButton size="sm" label="Edit and resend" onClick={() => void openRewind(threadId, itemKey, true)}>
        <Pencil size={14} />
      </IconButton>
      <IconButton size="sm" label="Go back to before this message" onClick={() => void openRewind(threadId, itemKey, false)}>
        <History size={14} />
      </IconButton>
    </>
  )
}

/**
 * Fork from any message. An engine that lists rewind also copies threads from a
 * cut. A reply in the turn still running is not forked from.
 */
function ForkButton({ threadId, itemKey, turnId, label }: { readonly threadId: string; readonly itemKey: string; readonly turnId?: string; readonly label: string }) {
  const ready = useApp((state) => {
    const runtime = state.runtime[threadId]
    if (runtime?.contract?.capabilities["session.rewind"] === undefined) return false
    return turnId === undefined || !isBusy(runtime.timeline) || runtime.timeline.activeTurnId !== turnId
  })
  if (!ready) return null
  return (
    <IconButton size="sm" label={label} onClick={() => void forkAt(threadId, itemKey)}>
      <GitBranch size={14} />
    </IconButton>
  )
}

/** The memories sent with a message, folded to one line until opened. */
function RecallCard({ recalled, note }: { readonly recalled: readonly { readonly n: number; readonly label: string; readonly text: string }[]; readonly note?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="recall-card">
      {recalled.length > 0 && (
        <button type="button" className="disclosure recall-head" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Brain size={12} aria-hidden="true" /> Recalled {recalled.length === 1 ? "1 memory" : `${String(recalled.length)} memories`}
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      )}
      {open && (
        <ol className="recall-list">
          {recalled.map((memory) => (
            <li key={memory.n}>
              <span className="recall-n">m{memory.n}</span>
              <span className="recall-text">{memory.text}</span>
              <span className="recall-label">{memory.label}</span>
            </li>
          ))}
        </ol>
      )}
      {note !== undefined && (
        <p className="recall-note" role="status">
          <TriangleAlert size={12} aria-hidden="true" /> {note}
        </p>
      )}
    </div>
  )
}

/**
 * A reply. The latest one, once its turn is over, keeps its actions in view: copy, ask again, and
 * continue in a new thread. Older replies show copy, and fork from there, on hover.
 */
export const AssistantRow = memo(function AssistantRow({ item, workspace, threadId, last = false }: { readonly item: AssistantItem; readonly workspace?: string; readonly threadId?: string; readonly last?: boolean }) {
  // Trailing blank lines would draw as empty lines under a paragraph that keeps line breaks.
  const text = item.text.trimEnd()
  return (
    <div className={cx("row-assistant", item.streaming && "is-streaming", last && "is-last")}>
      <Markdown text={text} {...(workspace === undefined ? {} : { workspace })} {...(threadId === undefined ? {} : { threadId, runContext: item.key })} streaming={item.streaming} />
      {!item.streaming && text.length > 0 && (
        <div className="row-hover-actions">
          <CopyButton text={text} label="Copy reply" />
          <ReadAloudButton text={text} itemKey={item.key} />
          {last && threadId !== undefined && (
            <>
              <IconButton size="sm" label="Ask again" onClick={() => askAgain(threadId)}>
                <RotateCcw size={14} />
              </IconButton>
              <IconButton size="sm" label="Continue in a new thread" onClick={() => void forkThread(threadId)}>
                <GitBranch size={14} />
              </IconButton>
            </>
          )}
          {!last && threadId !== undefined && <ForkButton threadId={threadId} itemKey={item.key} {...(item.turnId === undefined ? {} : { turnId: item.turnId })} label="Fork from here" />}
        </div>
      )}
    </div>
  )
})

/** "Thought for 0s" says nothing: under a second, it just thought. */
export function reasoningLabel(item: ReasoningItem): string {
  if (item.streaming) return "Thinking"
  const took = item.endedAt === undefined ? 0 : item.endedAt - item.at
  return took < 1_000 ? "Thought" : `Thought for ${duration(took)}`
}

export const ReasoningRow = memo(function ReasoningRow({ item }: { readonly item: ReasoningItem }) {
  const [toggled, setToggled] = useState<boolean | undefined>()
  const open = toggled ?? (item.streaming && get().prefs.reasoning === "open")
  useEffect(() => {
    if (!item.streaming) setToggled(undefined)
  }, [item.streaming])
  const label = reasoningLabel(item)
  return (
    <div className="row-reasoning">
      <button type="button" className="disclosure" onClick={() => setToggled(!open)} aria-expanded={open}>
        <Brain size={14} />
        <span className={cx(item.streaming && "shimmer")}>{label}</span>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </button>
      {open && <div className="reasoning-text">{item.text}</div>}
    </div>
  )
})


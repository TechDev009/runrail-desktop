import { MessageSquarePlus, RotateCcw } from "lucide-react"
import { useEffect, useState } from "react"
import { workspaceOf } from "../../app/actions"
import { ensureEngine } from "../../app/engines"
import { createThread, useApp } from "../../app/store"
import { Button } from "../common"
import { useRuntime, useThread } from "../hooks"
import { Composer } from "../thread/Composer"
import { Timeline } from "../thread/Timeline"

/**
 * Ephemeral side conversation attached to the current thread, inheriting its
 * context via `parentThreadId` without switching the main view.
 */
export function SideChatPane({ threadId }: { readonly threadId: string }) {
  const parent = useThread(threadId)
  const existing = useApp((state) => {
    const matches = state.threads.filter((item) => item.parentThreadId === threadId && item.title.startsWith("Side chat") && item.archived !== true)
    return matches[0]
  })
  const [sideId, setSideId] = useState<string | undefined>(existing?.id)

  useEffect(() => {
    if (existing !== undefined) {
      setSideId(existing.id)
      return
    }
    if (parent === undefined) return
    const created = createThread({
      projectId: parent.projectId,
      parentThreadId: threadId,
      title: "Side chat",
      select: false,
    })
    setSideId(created.id)
  }, [existing?.id, parent?.projectId, threadId])

  useEffect(() => {
    if (sideId === undefined) return
    void ensureEngine(sideId).catch(() => undefined)
  }, [sideId])

  const runtime = useRuntime(sideId)
  const workspace = sideId === undefined ? undefined : workspaceOf(sideId)

  const startFresh = (): void => {
    if (parent === undefined) return
    const created = createThread({
      projectId: parent.projectId,
      parentThreadId: threadId,
      title: "Side chat",
      select: false,
    })
    setSideId(created.id)
  }

  if (parent === undefined || sideId === undefined) {
    return <div className="inspect-empty pad">Open a thread to start a side chat.</div>
  }

  return (
    <div className="side-chat-pane">
      <div className="side-chat-head">
        <span className="side-chat-meta">
          <MessageSquarePlus size={13} aria-hidden="true" />
          <span>Context from this thread</span>
        </span>
        <Button size="sm" icon={<RotateCcw size={12} />} onClick={startFresh}>
          New side chat
        </Button>
      </div>
      <Timeline key={sideId} threadId={sideId} runtime={runtime} {...(workspace === undefined ? {} : { workspace })} />
      <div className="side-chat-dock">
        <Composer threadId={sideId} projectId={parent.projectId} />
      </div>
    </div>
  )
}

import type { Timeline } from "../thread/reducer"

/* The engine host imports this, so it takes types only: anything more closes an import cycle. */

const SCAN = 200
/** Calls land in bursts; one read of the tree covers a burst. */
const REFRESH_MS = 800
const pending = new Set<string>()

export function soon(threadId: string, refresh: (threadId: string) => Promise<void>): void {
  if (pending.has(threadId)) return
  pending.add(threadId)
  setTimeout(() => {
    pending.delete(threadId)
    void refresh(threadId)
  }, REFRESH_MS)
}

/** A call that may have changed the working tree finished between these two timelines. */
export function treeMayHaveChanged(before: Timeline, after: Timeline): boolean {
  const stop = Math.max(0, after.items.length - SCAN)
  for (let position = after.items.length - 1; position >= stop; position -= 1) {
    const item = after.items[position]
    if (item?.kind !== "tool" || item.status === "running") continue
    const kind = item.presentation.kind
    if (kind !== "write" && kind !== "edit" && kind !== "patch" && kind !== "shell") continue
    const earlier = before.index.get(item.key)
    const was = earlier === undefined ? undefined : before.items[earlier]
    if (was?.kind !== "tool" || was.status === "running") return true
  }
  return false
}

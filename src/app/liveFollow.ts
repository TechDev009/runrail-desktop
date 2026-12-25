import type { ToolKind } from "../protocol/schemas"
import type { Timeline } from "../thread/reducer"
import { extractToolTargetPaths } from "./ideSwarm"

/** The file an agent is in right now, read from its tool calls so Follow need not wait for the turn to end. */

/** Past this many items from the end, an older call is no longer "now". */
const SCAN = 200
const MAX_FOLLOWED = 6
const WRITES: ReadonlySet<ToolKind> = new Set(["write", "edit", "patch"])

export interface FollowTarget {
  readonly callId: string
  /** A patch can change several files at once. */
  readonly paths: readonly string[]
  /** The change has landed, so the lines it touched can be pointed out. */
  readonly landed: boolean
}

/**
 * The newest file call that can be opened. A file that may not exist yet (a new file, or a patch
 * that adds one) waits for the call to finish.
 */
export function followTarget(timeline: Timeline, workspaceRoot?: string): FollowTarget | undefined {
  const turnId = timeline.activeTurnId ?? timeline.lastTurnEnd?.turnId
  const stop = Math.max(0, timeline.items.length - SCAN)
  for (let position = timeline.items.length - 1; position >= stop; position -= 1) {
    const item = timeline.items[position]
    if (item?.kind !== "tool" || item.turnId !== turnId || item.status === "failed") continue
    const kind = item.presentation.kind
    if (kind !== "read" && !WRITES.has(kind)) continue
    if (item.status === "running" && (kind === "write" || kind === "patch")) continue
    const paths = extractToolTargetPaths(item, workspaceRoot).slice(0, MAX_FOLLOWED)
    if (paths.length === 0) continue
    return { callId: item.callId, paths, landed: WRITES.has(kind) && item.status === "ok" }
  }
  return undefined
}

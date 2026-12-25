import { useEffect, useMemo, useState } from "react"
import { buildAgentPresenceMap, presenceSignature, type AgentPresence } from "../../app/ideSwarm"
import { get, useApp } from "../../app/store"

/** Who is in each file of a project now; checked again each second while anyone is, so a mark lapses on its own. */
export function usePresence(projectId: string | undefined, leaveOut: string | undefined, root: string | undefined): ReadonlyMap<string, readonly AgentPresence[]> {
  const [tick, setTick] = useState(0)
  const signature = useApp((state) => presenceSignature(projectId, leaveOut, state.threads, state.runtime))
  useEffect(() => {
    if (signature === "") return
    const timer = window.setTimeout(() => setTick((n) => n + 1), 1_000)
    return () => window.clearTimeout(timer)
  }, [signature, tick])
  return useMemo(() => {
    const state = get()
    return buildAgentPresenceMap(projectId, leaveOut, state.threads, state.runtime, root)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, leaveOut, root, signature])
}

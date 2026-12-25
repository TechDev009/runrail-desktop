import { getHost, HostError, toHostError, type EngineInfo } from "../host"
import { ContractSchema, hasCapability, parseOr } from "../protocol/schemas"
import { projectContract, projectRpc } from "./engines"
import { projectById, threadById } from "./store"

export interface FileWorkspace {
  readonly projectId: string
  readonly threadId: string | undefined
  readonly worktreeId?: string | undefined
}

type FileMethod = "workspace.list" | "workspace.read" | "workspace.write" | "git.diff"

interface WorktreeService {
  readonly start: Promise<EngineInfo>
  readonly workspace: string
  readonly remote: string | undefined
  calls: number
  idle?: ReturnType<typeof setTimeout>
}

const worktrees = new Map<string, WorktreeService>()

export async function workspaceFileRpc(
  target: FileWorkspace,
  method: FileMethod,
  params: Record<string, unknown>,
): Promise<{ value: unknown; writable: boolean }> {
  const { projectId, threadId } = target
  const thread = threadById(threadId)
  if (threadId !== undefined && thread?.projectId !== projectId) throw new HostError("THREAD_NOT_FOUND", "Thread no longer exists.")
  if ("worktreeId" in target && target.worktreeId !== thread?.worktree?.id) {
    throw new HostError("WORKSPACE_MISSING", "This checkout is no longer open.")
  }
  if (!thread?.worktree) {
    const value = await projectRpc(projectId, method, params)
    return { value, writable: hasCapability(projectContract(projectId), "workspace.write") }
  }

  // A worktree needs its own root and session. Sharing the agent's session would stop its engine.
  const project = projectById(projectId)
  if (!project) throw new HostError("PROJECT_NOT_FOUND", "Project no longer exists.")
  const host = getHost()
  const engineId = `files-${thread.id}`
  const workspace = thread.worktree.cwd
  const remote = project.remote?.id
  for (let attempt = 0; ; attempt++) {
    let service = worktrees.get(engineId)
    if (service?.workspace !== workspace || service.remote !== remote) {
      clearTimeout(service?.idle)
      const start = host.engineStart({ engineId, workspace, sessionId: engineId, backend: "replay", ...(remote === undefined ? {} : { remote }) })
      service = { start, calls: 0, workspace, remote }
      worktrees.set(engineId, service)
      start.catch(() => {
        if (worktrees.get(engineId) === service) worktrees.delete(engineId)
      })
    }
    clearTimeout(service.idle)
    service.calls++
    try {
      const info = await service.start
      const value = await host.rpc(info.engineId, method, params)
      return { value, writable: hasCapability(parseOr(ContractSchema, info.contract), "workspace.write") }
    } catch (error) {
      const stopped = toHostError(error).code === "ENGINE_NOT_RUNNING"
      if (stopped && worktrees.get(engineId) === service) worktrees.delete(engineId)
      if (!stopped || attempt > 0) throw error
    } finally {
      service.calls--
      if (service.calls === 0 && worktrees.get(engineId) === service) {
        service.idle = setTimeout(() => {
          worktrees.delete(engineId)
          void host.engineStop(engineId).catch(() => undefined)
        }, 15_000)
      }
    }
  }
}

import { create } from "zustand"
import { getHost, toHostError, type RemoteCheck, type RemoteForward, type RemoteMachine } from "../host"

/**
 * Remote machines: the host keeps the list and shows anything new to the person
 * before saving it; this mirrors it for the screens that pick one.
 */

interface RemotesState {
  readonly machines: readonly RemoteMachine[]
  readonly forwards: readonly RemoteForward[]
  readonly loaded: boolean
  readonly error?: string
}

export const useRemotes = create<RemotesState>()(() => ({ machines: [], forwards: [], loaded: false }))

export async function loadRemotes(): Promise<void> {
  try {
    const host = getHost()
    const [machines, forwards] = await Promise.all([host.remoteList(), host.remoteForwardList()])
    useRemotes.setState({ machines, forwards, loaded: true, error: undefined })
  } catch (error) {
    useRemotes.setState({ loaded: true, error: toHostError(error).message })
  }
}

export async function loadRemoteForwards(remoteId?: string): Promise<readonly RemoteForward[]> {
  const forwards = await getHost().remoteForwardList(remoteId)
  if (remoteId === undefined) {
    useRemotes.setState({ forwards })
  } else {
    useRemotes.setState((state) => ({
      forwards: [...state.forwards.filter((item) => item.remoteId !== remoteId), ...forwards],
    }))
  }
  return forwards
}

export async function addRemoteForward(input: {
  readonly remoteId: string
  readonly remotePort: number
  readonly localPort?: number
  readonly engineId?: string
}): Promise<RemoteForward> {
  const created = await getHost().remoteForwardAdd(input)
  useRemotes.setState((state) => ({
    forwards: [...state.forwards.filter((item) => item.id !== created.id), created],
  }))
  return created
}

export async function removeRemoteForward(id: string): Promise<void> {
  await getHost().remoteForwardRemove(id)
  useRemotes.setState((state) => ({
    forwards: state.forwards.filter((item) => item.id !== id),
  }))
}

/** Saves a machine; the host asks the person first. The saved machine, or undefined if they declined. */
export async function saveRemote(machine: { readonly id?: string; readonly host: string; readonly engine?: string }): Promise<RemoteMachine | undefined> {
  const engine = machine.engine?.trim()
  const machines = await getHost().remoteSave({ ...(machine.id === undefined ? {} : { id: machine.id }), host: machine.host.trim(), ...(engine === undefined || engine.length === 0 ? {} : { engine }) })
  useRemotes.setState({ machines, loaded: true })
  return machines.find((saved) => (machine.id === undefined ? saved.host === machine.host.trim() : saved.id === machine.id))
}

export async function removeRemote(id: string): Promise<void> {
  const machines = await getHost().remoteRemove(id)
  useRemotes.setState((state) => ({
    machines,
    forwards: state.forwards.filter((item) => item.remoteId !== id),
  }))
}

export function checkRemote(id: string, folder?: string): Promise<RemoteCheck> {
  return getHost().remoteCheck(id, folder)
}

/** The last part of a remote path, for a project's name. */
export function remoteFolderName(path: string): string {
  return path.replace(/\/+$/, "").split("/").pop() ?? path
}

/** An absolute path on the remote machine, as the host takes one. */
export function validRemotePath(path: string): boolean {
  return path.startsWith("/") && path.length <= 4_096 && !/[\u0000-\u001f\u007f]/.test(path)
}

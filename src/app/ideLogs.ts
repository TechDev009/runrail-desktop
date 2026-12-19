import { create } from "zustand"

export type IdeLogChannel = "lsp" | "editor"
export type IdeLogLevel = "info" | "warn" | "error"

export interface IdeLogEntry {
  readonly id: number
  readonly ts: number
  readonly channel: IdeLogChannel
  readonly level: IdeLogLevel
  readonly source: string
  readonly message: string
}

const MAX_LOG_ENTRIES = 400
let nextLogId = 1

interface IdeLogsState {
  readonly entries: readonly IdeLogEntry[]
}

export const useIdeLogs = create<IdeLogsState>(() => ({
  entries: [],
}))

/** Append a timestamped entry to the bounded in-memory IDE Output log. */
export function logIde(channel: IdeLogChannel, level: IdeLogLevel, source: string, message: string): void {
  const clean = message.trim()
  if (clean.length === 0) return
  const entry: IdeLogEntry = {
    id: nextLogId++,
    ts: Date.now(),
    channel,
    level,
    source,
    message: clean.slice(0, 600),
  }
  useIdeLogs.setState((state) => {
    const next = [...state.entries, entry]
    return { entries: next.length > MAX_LOG_ENTRIES ? next.slice(next.length - MAX_LOG_ENTRIES) : next }
  })
}

/** Clear all entries or only entries belonging to one channel. */
export function clearIdeLogs(channel?: IdeLogChannel): void {
  if (channel === undefined) {
    useIdeLogs.setState({ entries: [] })
    return
  }
  useIdeLogs.setState((state) => ({
    entries: state.entries.filter((entry) => entry.channel !== channel),
  }))
}

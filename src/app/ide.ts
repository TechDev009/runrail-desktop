import { create } from "zustand"
import { PANEL_LIMITS } from "./persist"
import { get, set, setLayout, threadById, type AppState } from "./store"

/**
 * IDE workspace state (memory-only, per window).
 *
 * The active mode (`workspaceMode: "harness" | "ide"`) lives in persisted `Layout` so the
 * single collapsible sidebar and main stage stay in sync across reloads. Open file tabs,
 * split editor pane, bottom panel tabs, Quick Open overlay, and jump targets live here.
 */

export type WorkspaceMode = "harness" | "ide"
export type IdeSidebarTab = "files" | "search" | "git" | "outline"
export type IdeBottomTab = "problems" | "references" | "calls" | "output" | "terminal"

export const MAX_IDE_TABS = 20
export const MAX_IDE_PATH_CHARS = 1024
export const MAX_ASK_AGENT_DRAFT_CHARS = 16_384

/** Rejects control characters, bidi overrides/isolates, leading slashes, backslashes, and `..` segments. */
const UNSAFE_PATH_CHARS = /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069\\]/

export function sanitizeIdePath(raw: string): string | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_IDE_PATH_CHARS) return null
  if (UNSAFE_PATH_CHARS.test(trimmed)) return null
  if (trimmed.startsWith("/")) return null
  const parts = trimmed.split("/")
  if (parts.some((part) => part.length === 0 || part === "." || part === "..")) return null
  return parts.join("/")
}

/** Validates a rename target identifier before sending to `fcgLspRenamePreview`. */
const VALID_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/

export function sanitizeRenameIdentifier(raw: string): string | null {
  const trimmed = raw.trim()
  return VALID_IDENTIFIER.test(trimmed) ? trimmed : null
}

export interface IdeTab {
  readonly key: string
  readonly threadId: string
  readonly path: string
  readonly dirty: boolean
  readonly line?: number
  readonly jumpNonce: number
}

export interface IdeTerminalTab {
  readonly id: string
  readonly label: string
  readonly sticky?: boolean
}

export interface IdeState {
  readonly sidebarTab: IdeSidebarTab
  readonly openTabs: readonly IdeTab[]
  readonly activeTabKey?: string
  /** Optional second tab shown side-by-side in split editor mode. */
  readonly splitTabKey?: string
  readonly dockOpen: boolean
  readonly dockWidth: number
  readonly terminalOpen: boolean
  readonly bottomTab: IdeBottomTab
  readonly terminalHeight: number
  readonly quickOpen: boolean
  readonly terminalsByThread: Readonly<Record<string, readonly IdeTerminalTab[]>>
  readonly activeTerminalByThread: Readonly<Record<string, string>>
}

export function ideTabKey(threadId: string, path: string): string {
  return `${threadId}:${path}`
}

export function defaultIdeTerminal(threadId: string): IdeTerminalTab {
  return { id: `ide-term-${threadId}`, label: "Terminal 1", sticky: true }
}

export function getIdeTerminals(state: IdeState, threadId: string): readonly IdeTerminalTab[] {
  const list = state.terminalsByThread[threadId]
  return list !== undefined && list.length > 0 ? list : [defaultIdeTerminal(threadId)]
}

export function getActiveIdeTerminalId(state: IdeState, threadId: string): string {
  const list = getIdeTerminals(state, threadId)
  const active = state.activeTerminalByThread[threadId]
  if (active !== undefined && list.some((item) => item.id === active)) return active
  return list[0]?.id ?? defaultIdeTerminal(threadId).id
}

export const useIde = create<IdeState>()(() => ({
  sidebarTab: "files",
  openTabs: [],
  dockOpen: true,
  dockWidth: 380,
  terminalOpen: false,
  bottomTab: "terminal",
  terminalHeight: 210,
  quickOpen: false,
  terminalsByThread: {},
  activeTerminalByThread: {},
}))

export function addIdeTerminal(threadId: string): string | null {
  let createdId: string | null = null
  useIde.setState((state) => {
    const current = getIdeTerminals(state, threadId)
    if (current.length >= PANEL_LIMITS.terminal) return state
    const usedNums = new Set(
      current.map((t) => {
        const m = /(\d+)$/.exec(t.label)
        return m ? Number.parseInt(m[1] ?? "1", 10) : 1
      }),
    )
    let nextNum = current.length + 1
    while (usedNums.has(nextNum)) nextNum++
    const id = `ide-term-${threadId}-${Date.now().toString(36)}-${nextNum}`
    createdId = id
    return {
      terminalOpen: true,
      bottomTab: "terminal",
      terminalsByThread: {
        ...state.terminalsByThread,
        [threadId]: [...current, { id, label: `Terminal ${nextNum}` }],
      },
      activeTerminalByThread: {
        ...state.activeTerminalByThread,
        [threadId]: id,
      },
    }
  })
  return createdId
}

export function setActiveIdeTerminal(threadId: string, terminalId: string): void {
  useIde.setState((state) => {
    const current = getIdeTerminals(state, threadId)
    if (!current.some((item) => item.id === terminalId)) return state
    return {
      activeTerminalByThread: {
        ...state.activeTerminalByThread,
        [threadId]: terminalId,
      },
    }
  })
}

export function closeIdeTerminal(threadId: string, terminalId: string): boolean {
  let closed = false
  useIde.setState((state) => {
    const current = getIdeTerminals(state, threadId)
    const index = current.findIndex((item) => item.id === terminalId)
    if (index <= 0 || current[index]?.sticky === true) return state
    const next = [...current.slice(0, index), ...current.slice(index + 1)]
    const active = state.activeTerminalByThread[threadId]
    const nextActive = active === terminalId ? (next[Math.min(index, next.length - 1)]?.id ?? next[0]?.id ?? defaultIdeTerminal(threadId).id) : active
    closed = true
    return {
      terminalsByThread: {
        ...state.terminalsByThread,
        [threadId]: next,
      },
      activeTerminalByThread: {
        ...state.activeTerminalByThread,
        ...(nextActive === undefined ? {} : { [threadId]: nextActive }),
      },
    }
  })
  return closed
}

export function setIdeSidebarTab(sidebarTab: IdeSidebarTab): void {
  useIde.setState({ sidebarTab })
}

export function setIdeDockOpen(dockOpen: boolean): void {
  useIde.setState({ dockOpen })
}

export function setIdeDockWidth(dockWidth: number): void {
  useIde.setState({ dockWidth: Math.min(640, Math.max(300, Math.round(dockWidth))) })
}

export function setIdeTerminalOpen(terminalOpen: boolean): void {
  useIde.setState({ terminalOpen })
}

export function openIdeBottomTab(bottomTab: IdeBottomTab): void {
  useIde.setState({ terminalOpen: true, bottomTab })
}

export function setIdeBottomTab(bottomTab: IdeBottomTab): void {
  useIde.setState({ bottomTab })
}

export function setIdeTerminalHeight(terminalHeight: number): void {
  useIde.setState({ terminalHeight: Math.min(480, Math.max(120, Math.round(terminalHeight))) })
}

export function setIdeQuickOpen(quickOpen: boolean): void {
  useIde.setState({ quickOpen })
}

export function setIdeSplitTab(key: string | undefined): void {
  useIde.setState((state) => {
    if (key === undefined) return { splitTabKey: undefined }
    if (!state.openTabs.some((tab) => tab.key === key)) return state
    return { splitTabKey: key === state.activeTabKey ? undefined : key }
  })
}

/** Opens a workspace-relative file in the IDE tab strip (or activates and jumps if already open). */
export function openIdeFile(threadId: string, rawPath: string, line?: number): boolean {
  const path = sanitizeIdePath(rawPath)
  if (path === null) return false
  const key = ideTabKey(threadId, path)
  const targetLine = line !== undefined && Number.isFinite(line) && line >= 1 ? Math.trunc(line) : undefined
  useIde.setState((state) => {
    const existing = state.openTabs.find((tab) => tab.key === key)
    if (existing !== undefined) {
      return {
        activeTabKey: key,
        ...(state.splitTabKey === key ? { splitTabKey: undefined } : {}),
        openTabs: state.openTabs.map((tab) =>
          tab.key === key
            ? {
                ...tab,
                ...(targetLine === undefined ? {} : { line: targetLine }),
                jumpNonce: targetLine === undefined ? tab.jumpNonce : tab.jumpNonce + 1,
              }
            : tab,
        ),
      }
    }
    const nextTab: IdeTab = {
      key,
      threadId,
      path,
      dirty: false,
      ...(targetLine === undefined ? {} : { line: targetLine }),
      jumpNonce: targetLine === undefined ? 0 : 1,
    }
    // Evict the oldest clean, non-active, non-split tab if we hit the cap; never silently drop a dirty tab.
    let tabs = state.openTabs
    if (tabs.length >= MAX_IDE_TABS) {
      const evictIndex = tabs.findIndex((tab) => !tab.dirty && tab.key !== state.activeTabKey && tab.key !== state.splitTabKey)
      if (evictIndex >= 0) tabs = [...tabs.slice(0, evictIndex), ...tabs.slice(evictIndex + 1)]
      else tabs = tabs.slice(1)
    }
    return {
      openTabs: [...tabs, nextTab],
      activeTabKey: key,
    }
  })
  return true
}

export function closeIdeTab(key: string): void {
  useIde.setState((state) => {
    const index = state.openTabs.findIndex((tab) => tab.key === key)
    if (index < 0) return state
    const nextTabs = [...state.openTabs.slice(0, index), ...state.openTabs.slice(index + 1)]
    const splitPatch = state.splitTabKey === key ? { splitTabKey: undefined } : {}
    if (state.activeTabKey !== key) return { openTabs: nextTabs, ...splitPatch }
    const fallback = nextTabs[Math.min(index, nextTabs.length - 1)]
    return {
      openTabs: nextTabs,
      ...splitPatch,
      ...(fallback === undefined ? { activeTabKey: undefined } : { activeTabKey: fallback.key }),
    }
  })
}

export function setIdeTabDirty(key: string, dirty: boolean): void {
  useIde.setState((state) => {
    const target = state.openTabs.find((tab) => tab.key === key)
    if (target === undefined || target.dirty === dirty) return state
    return {
      openTabs: state.openTabs.map((tab) => (tab.key === key ? { ...tab, dirty } : tab)),
    }
  })
}

export function setActiveIdeTab(key: string): void {
  useIde.setState((state) => {
    if (!state.openTabs.some((tab) => tab.key === key)) return state
    return { activeTabKey: key, ...(state.splitTabKey === key ? { splitTabKey: undefined } : {}) }
  })
}

/**
 * Appends an `@path:Lstart-Lend` code reference to the thread's composer draft (bounded)
 * and opens the right Harness dock so the user can ask the agent about the selection.
 */
export function appendIdeDraftReference(threadId: string, rawPath: string, startLine: number, endLine?: number, note?: string): boolean {
  const path = sanitizeIdePath(rawPath)
  if (path === null) return false
  const start = Number.isFinite(startLine) && startLine >= 1 ? Math.trunc(startLine) : 1
  const end = endLine !== undefined && Number.isFinite(endLine) && endLine > start ? Math.trunc(endLine) : undefined
  const ref = end === undefined ? `@${path}:L${String(start)}` : `@${path}:L${String(start)}-L${String(end)}`
  const existing = get().drafts[threadId] ?? ""
  const sep = existing.length === 0 || /\s$/.test(existing) ? "" : "\n"
  const cleanNote = note?.trim()
  const chunk = cleanNote && cleanNote.length > 0 ? `${cleanNote} (${ref})` : `${ref} `
  const combined = `${existing}${sep}${chunk}`
  if (combined.length > MAX_ASK_AGENT_DRAFT_CHARS) return false
  set((state) => ({ drafts: { ...state.drafts, [threadId]: combined } }))
  setIdeDockOpen(true)
  return true
}

/** Resolves the thread that backs IDE file/git/terminal RPCs: active thread, or newest active thread in the active project. */
export function resolveIdeThreadId(state: Pick<AppState, "layout" | "threads" | "projects"> = get()): string | undefined {
  const active = state.layout.activeThreadId
  if (active !== undefined && state.threads.some((thread) => thread.id === active && thread.archived !== true)) return active
  const projectId = state.layout.activeProjectId ?? state.projects[0]?.id
  if (projectId === undefined) return undefined
  const candidates = state.threads
    .filter((thread) => thread.projectId === projectId && thread.archived !== true)
    .sort((left, right) => right.updatedAt - left.updatedAt)
  return candidates[0]?.id
}

export function enterIdeMode(options?: { readonly threadId?: string; readonly path?: string; readonly line?: number }): void {
  const state = get()
  const threadId = options?.threadId ?? resolveIdeThreadId(state)
  const thread = threadById(threadId)
  setLayout({
    workspaceMode: "ide",
    ...(threadId === undefined ? {} : { activeThreadId: threadId }),
    ...(thread === undefined ? {} : { activeProjectId: thread.projectId }),
  })
  if (threadId !== undefined && options?.path !== undefined) {
    openIdeFile(threadId, options.path, options.line)
  }
}

export function exitIdeMode(): void {
  useIde.setState({ quickOpen: false })
  setLayout({ workspaceMode: "harness" })
}

export function toggleWorkspaceMode(): void {
  const mode = get().layout.workspaceMode ?? "harness"
  if (mode === "ide") exitIdeMode()
  else enterIdeMode()
}

export function resetIdeStateForTest(): void {
  useIde.setState({
    sidebarTab: "files",
    openTabs: [],
    activeTabKey: undefined,
    splitTabKey: undefined,
    dockOpen: true,
    dockWidth: 380,
    terminalOpen: false,
    bottomTab: "terminal",
    terminalHeight: 210,
    quickOpen: false,
    terminalsByThread: {},
    activeTerminalByThread: {},
  })
}

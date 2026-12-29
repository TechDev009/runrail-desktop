import type { FileWorkspace } from "./workspaceFiles"
import { create } from "zustand"
import { basename } from "../lib/format"
import { confirmAction } from "./actions"
import { PANEL_LIMITS } from "./persist"
import { clearSessionCache, configureSplit, switchSession, trackTabs } from "./ideSessions"
import { get, projectById, set, setLayout, threadById, toast, type AppState } from "./store"

export type WorkspaceMode = "harness" | "ide"
export type IdeSidebarTab = "files" | "search" | "git" | "outline"
export type IdeBottomTab = "problems" | "references" | "calls" | "output" | "terminal"

export const MAX_IDE_TABS = 20
export const MAX_IDE_PATH_CHARS = 1024
export const MAX_ASK_AGENT_DRAFT_CHARS = 16_384
export const MAX_IDE_REVIEW_COMMENTS = 20
export const MAX_IDE_PINNED_CONTEXT = 12
export const MAX_IDE_COMMENT_CHARS = 2_000

/** Rejects control characters, bidi overrides/isolates, leading slashes, backslashes, and `..` segments. */
const UNSAFE_PATH_CHARS = /[\u0000-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069\\]/
/** Strips bidi controls and C0 controls (except newline and tab) from text inserted into agent prompts. */
const UNSAFE_PROMPT_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200E\u200F\u202A-\u202E\u2066-\u2069]/g

/** Security Gate S6: sensitive files that must never be queried via FCG or auto-pinned to agent context. */
const SENSITIVE_FILE_RE =
  /(?:^|\/)(?:\.env(?!\.(?:example|sample|template)$)(?:\.[^/]+)?|\.npmrc|\.netrc|\.pypirc|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials(?:\.[^/]+)?|secrets?(?:\.[^/]+)?)$|\.(?:pem|key|p12|pfx|jks|keystore)$/i

export function isSensitiveIdePath(raw: string): boolean {
  const clean = sanitizeIdePath(raw)
  if (clean === null) return true
  return SENSITIVE_FILE_RE.test(clean)
}

/**
 * Sanitizes untrusted text (terminal/log/diff output) and wraps it in a markdown code fence
 * guaranteed to be longer than any backtick sequence inside the payload.
 */
export function formatFencedBlock(raw: string, maxLen = 8_000, lang = ""): string {
  const cleaned = raw.replace(UNSAFE_PROMPT_CHARS, "")
  const clipped = cleaned.length > maxLen ? cleaned.slice(-maxLen) : cleaned
  let longest = 2
  const matches = clipped.match(/`+/g)
  if (matches !== null) {
    for (const run of matches) {
      if (run.length > longest) longest = run.length
    }
  }
  const fence = "`".repeat(longest + 1)
  const safeLang = /^[A-Za-z0-9_-]{0,24}$/.test(lang) ? lang : ""
  return `${fence}${safeLang}\n${clipped}\n${fence}`
}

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

export interface IdeTab extends FileWorkspace {
  readonly key: string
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

export interface IdeReviewComment {
  readonly id: string
  readonly threadId: string
  readonly path: string
  readonly startLine: number
  readonly endLine: number
  readonly comment: string
  readonly createdAt: number
}

export type IdePinnedContextKind = "file" | "symbol" | "terminal"

export interface IdePinnedContext {
  readonly id: string
  readonly kind: IdePinnedContextKind
  readonly label: string
  readonly path?: string
  readonly line?: number
  readonly symbol?: string
  readonly terminalId?: string
}

export interface IdeState {
  readonly sidebarTab: IdeSidebarTab
  readonly openTabs: readonly IdeTab[]
  readonly activeTabKey?: string
  /** Optional second tab shown side-by-side in split editor mode. */
  readonly splitTabKey?: string
  readonly dockOpen: boolean | undefined
  readonly dockWidth: number
  readonly terminalOpen: boolean
  readonly bottomTab: IdeBottomTab
  readonly terminalHeight: number
  readonly quickOpen: boolean
  readonly followAgent: boolean
  readonly terminalsByThread: Readonly<Record<string, readonly IdeTerminalTab[]>>
  readonly activeTerminalByThread: Readonly<Record<string, string>>
  readonly reviewCommentsByThread: Readonly<Record<string, readonly IdeReviewComment[]>>
  readonly pinnedContextByThread: Readonly<Record<string, readonly IdePinnedContext[]>>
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
  dockOpen: undefined,
  dockWidth: 380,
  terminalOpen: false,
  bottomTab: "terminal",
  terminalHeight: 210,
  quickOpen: false,
  followAgent: false,
  terminalsByThread: {},
  activeTerminalByThread: {},
  reviewCommentsByThread: {},
  pinnedContextByThread: {},
}))

useIde.subscribe(trackTabs)

export function selectIdeCheckout(projectId: string | undefined, threadId: string | undefined) {
  const project = projectById(projectId)
  const thread = threadById(threadId)
  const worktreeId = thread?.worktree?.id
  const owner = { projectId: projectId ?? "", threadId, worktreeId }
  const id = project && JSON.stringify([project.id, project.remote?.id, worktreeId, thread?.worktree?.cwd ?? project.path])
  const scope = threadId ?? `project:${projectId}`
  const tabs = switchSession(id, owner, (path) => sanitizeIdePath(path) === path && !isSensitiveIdePath(path)
    && !path.split("/").some((part) => part === ".git" || part === ".runrail"), (path) => ({
      ...owner, path, key: ideTabKey(worktreeId === undefined ? scope : `${scope}:${worktreeId}`, path),
      dirty: false, jumpNonce: 0,
    }))
  if (tabs) useIde.setState({ ...tabs, quickOpen: false })
}

export function reorderIdeTab(key: string, target: string, after: boolean) {
  useIde.setState((state) => {
    const tab = state.openTabs.find((item) => item.key === key)
    if (!tab || key === target) return state
    const tabs = state.openTabs.filter((item) => item !== tab)
    const index = tabs.findIndex((item) => item.key === target)
    if (index < 0) return state
    tabs.splice(index + Number(after), 0, tab)
    return { openTabs: tabs }
  })
}

export function splitIdeTab(key: string, edge: "left" | "right" | "top" | "bottom") {
  const { openTabs, activeTabKey, splitTabKey } = useIde.getState()
  if (!openTabs.some((tab) => tab.key === key)) return
  const other = key === activeTabKey ? splitTabKey ?? openTabs.find((tab) => tab.key !== key)?.key : activeTabKey
  if (!other) return
  const first = edge === "left" || edge === "top"
  configureSplit({ axis: edge === "top" || edge === "bottom" ? "rows" : "columns" })
  useIde.setState({ activeTabKey: first ? key : other, splitTabKey: first ? other : key })
}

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
    const existingPins = state.pinnedContextByThread[threadId]
    const nextPins = existingPins?.filter((item) => !(item.kind === "terminal" && item.terminalId === terminalId))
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
      ...(existingPins !== undefined && nextPins !== undefined && nextPins.length !== existingPins.length
        ? { pinnedContextByThread: { ...state.pinnedContextByThread, [threadId]: nextPins } }
        : {}),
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
export function openIdeFile(owner: string | FileWorkspace, rawPath: string, line?: number): boolean {
  const path = sanitizeIdePath(rawPath)
  if (path === null) return false
  const threadId = typeof owner === "string" ? owner : owner.threadId
  const thread = threadById(threadId)
  const projectId = typeof owner === "string" ? thread?.projectId : owner.projectId
  if (projectId === undefined || (threadId !== undefined && thread?.projectId !== projectId)) return false
  const worktreeId = thread?.worktree?.id
  if (typeof owner !== "string" && "worktreeId" in owner && owner.worktreeId !== worktreeId) return false
  selectIdeCheckout(projectId, threadId)
  const scope = threadId ?? `project:${projectId}`
  const tabs = useIde.getState().openTabs
  const existingKey = tabs.find((tab) => tab.path === path)?.key
  if (!existingKey && tabs.length >= MAX_IDE_TABS && tabs.every((tab) => tab.dirty)) {
    toast("info", "Save or close a tab before opening another file.")
    return false
  }
  const key = existingKey ?? ideTabKey(worktreeId === undefined ? scope : `${scope}:${worktreeId}`, path)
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
      projectId,
      threadId,
      worktreeId,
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
      else {
        const clean = tabs.find((item) => !item.dirty)
        tabs = tabs.filter((tab) => tab !== clean)
      }
    }
    return {
      openTabs: [...tabs, nextTab],
      activeTabKey: key,
      ...(tabs.some((item) => item.key === state.splitTabKey) ? {} : { splitTabKey: undefined }),
    }
  })
  return true
}

export function closeIdeTab(key: string, scope: "this" | "others" | "all" = "this"): void {
  const { openTabs } = useIde.getState()
  if (!openTabs.some((tab) => tab.key === key)) return
  const targets = openTabs.filter((tab) => scope === "all" || (scope === "others" ? tab.key !== key : tab.key === key))
  const first = targets[0]
  if (!first) return
  const selected = new Map(targets.map((tab) => [tab.key, tab]))
  const dirty = targets.filter((tab) => tab.dirty)
  const close = (): void => {
    useIde.setState((state) => {
      // A file opened or edited while the confirmation was visible wasn't part of the discard.
      const remaining = state.openTabs.filter((tab) => {
        const target = selected.get(tab.key)
        return !target || (tab.dirty && target !== tab)
      })
      const index = state.openTabs.findIndex((tab) => tab.key === state.activeTabKey)
      const active = remaining.find((tab) => tab.key === state.activeTabKey)
        ?? remaining[index] ?? remaining[remaining.length - 1]
      const split = remaining.find((tab) => tab.key === state.splitTabKey && tab !== active)
      return { openTabs: remaining, activeTabKey: active?.key, splitTabKey: split?.key }
    })
  }
  if (!dirty.length) return close()
  confirmAction({
    title: targets.length === 1 ? `Close ${basename(first.path)}?` : `Close ${targets.length} tabs?`,
    body: `Unsaved edits will be discarded in ${dirty.map((tab) => tab.path).join(", ")}.`,
    confirm: "Discard and close",
    danger: true,
    onConfirm: close,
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
  const cleanNote = note?.replace(UNSAFE_PROMPT_CHARS, "").trim().slice(0, MAX_IDE_COMMENT_CHARS)
  const chunk = cleanNote && cleanNote.length > 0 ? `${cleanNote} (${ref})` : `${ref} `
  const combined = `${existing}${sep}${chunk}`
  if (combined.length > MAX_ASK_AGENT_DRAFT_CHARS) return false
  set((state) => ({ drafts: { ...state.drafts, [threadId]: combined } }))
  setIdeDockOpen(true)
  return true
}

/** Prefer the active thread, then the newest active thread in the selected project. */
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

export function setIdeFollowAgent(followAgent: boolean): void {
  useIde.setState({ followAgent })
}

export function addIdeReviewComment(
  threadId: string,
  rawPath: string,
  startLine: number,
  endLine: number,
  rawComment: string,
): IdeReviewComment | null {
  const path = sanitizeIdePath(rawPath)
  const comment = rawComment.replace(UNSAFE_PROMPT_CHARS, "").trim().slice(0, MAX_IDE_COMMENT_CHARS)
  if (path === null || comment.length === 0) return null
  const start = Number.isFinite(startLine) && startLine >= 1 ? Math.trunc(startLine) : 1
  const end = Number.isFinite(endLine) && endLine >= start ? Math.trunc(endLine) : start
  let created: IdeReviewComment | null = null
  useIde.setState((state) => {
    const current = state.reviewCommentsByThread[threadId] ?? []
    if (current.length >= MAX_IDE_REVIEW_COMMENTS) return state
    const item: IdeReviewComment = {
      id: `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      threadId,
      path,
      startLine: start,
      endLine: end,
      comment,
      createdAt: Date.now(),
    }
    created = item
    return {
      reviewCommentsByThread: {
        ...state.reviewCommentsByThread,
        [threadId]: [...current, item],
      },
    }
  })
  return created
}

export function removeIdeReviewComment(threadId: string, commentId: string): void {
  useIde.setState((state) => {
    const current = state.reviewCommentsByThread[threadId]
    if (current === undefined) return state
    return {
      reviewCommentsByThread: {
        ...state.reviewCommentsByThread,
        [threadId]: current.filter((item) => item.id !== commentId),
      },
    }
  })
}

export function clearIdeReviewComments(threadId: string): void {
  useIde.setState((state) => {
    if (state.reviewCommentsByThread[threadId] === undefined) return state
    const { [threadId]: _dropped, ...rest } = state.reviewCommentsByThread
    return { reviewCommentsByThread: rest }
  })
}

export function toggleIdePinnedContext(
  threadId: string,
  rawItem: Omit<IdePinnedContext, "id">,
): "pinned" | "unpinned" | "blocked" | "limit" {
  let cleanPath: string | undefined
  if (rawItem.path !== undefined) {
    const sanitized = sanitizeIdePath(rawItem.path)
    if (sanitized === null || isSensitiveIdePath(sanitized)) return "blocked"
    cleanPath = sanitized
  }
  const cleanLabel = rawItem.label.replace(UNSAFE_PROMPT_CHARS, "").trim().slice(0, 120)
  if (cleanLabel.length === 0) return "blocked"
  const cleanSymbol = rawItem.symbol?.replace(UNSAFE_PROMPT_CHARS, "").trim().slice(0, 120)
  const cleanLine = rawItem.line !== undefined && Number.isFinite(rawItem.line) && rawItem.line >= 1 ? Math.trunc(rawItem.line) : undefined
  const id =
    rawItem.kind === "file"
      ? `file:${cleanPath ?? cleanLabel}`
      : rawItem.kind === "symbol"
        ? `symbol:${cleanPath ?? ""}:${String(cleanLine ?? 1)}:${cleanSymbol ?? cleanLabel}`
        : `terminal:${rawItem.terminalId ?? cleanLabel}`

  let outcome: "pinned" | "unpinned" | "limit" = "pinned"
  useIde.setState((state) => {
    const current = state.pinnedContextByThread[threadId] ?? []
    if (current.some((item) => item.id === id)) {
      outcome = "unpinned"
      return {
        pinnedContextByThread: {
          ...state.pinnedContextByThread,
          [threadId]: current.filter((item) => item.id !== id),
        },
      }
    }
    if (current.length >= MAX_IDE_PINNED_CONTEXT) {
      outcome = "limit"
      return state
    }
    const item: IdePinnedContext = {
      id,
      kind: rawItem.kind,
      label: cleanLabel,
      ...(cleanPath === undefined ? {} : { path: cleanPath }),
      ...(cleanLine === undefined ? {} : { line: cleanLine }),
      ...(cleanSymbol === undefined ? {} : { symbol: cleanSymbol }),
      ...(rawItem.terminalId === undefined ? {} : { terminalId: rawItem.terminalId }),
    }
    outcome = "pinned"
    return {
      pinnedContextByThread: {
        ...state.pinnedContextByThread,
        [threadId]: [...current, item],
      },
    }
  })
  return outcome
}

export function removeIdePinnedContext(threadId: string, id: string): void {
  useIde.setState((state) => {
    const current = state.pinnedContextByThread[threadId]
    if (current === undefined) return state
    return {
      pinnedContextByThread: {
        ...state.pinnedContextByThread,
        [threadId]: current.filter((item) => item.id !== id),
      },
    }
  })
}

export function clearIdePinnedContext(threadId: string): void {
  useIde.setState((state) => {
    if (state.pinnedContextByThread[threadId] === undefined) return state
    const { [threadId]: _dropped, ...rest } = state.pinnedContextByThread
    return { pinnedContextByThread: rest }
  })
}

export function resetIdeStateForTest(): void {
  clearSessionCache()
  useIde.setState({
    sidebarTab: "files",
    openTabs: [],
    activeTabKey: undefined,
    splitTabKey: undefined,
    dockOpen: undefined,
    dockWidth: 380,
    terminalOpen: false,
    bottomTab: "terminal",
    terminalHeight: 210,
    quickOpen: false,
    followAgent: false,
    terminalsByThread: {},
    activeTerminalByThread: {},
    reviewCommentsByThread: {},
    pinnedContextByThread: {},
  })
}

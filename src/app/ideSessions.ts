import { z } from "zod"
import { create } from "zustand"
import type { IdeTab } from "./ide"
import type { FileWorkspace } from "./workspaceFiles"

const file = z.string().min(1).max(1024)
const positive = z.number().int().positive()
const viewSchema = z.object({
  line: positive, col: positive, top: z.number().nonnegative().optional(),
  left: z.number().nonnegative().optional(), page: z.number().int().nonnegative().optional(),
})
const savedSchema = z.object({
  tabs: z.array(file).max(20), active: file.optional(), split: file.optional(),
  recent: z.array(file).max(30), positions: z.array(z.tuple([file, viewSchema])).max(50),
  axis: z.enum(["columns", "rows"]), ratio: z.number().min(20).max(80),
})

export type EditorPosition = z.infer<typeof viewSchema>
type Location = EditorPosition & { path: string }
type Tabs = { openTabs: readonly IdeTab[]; activeTabKey?: string; splitTabKey?: string }
type Layout = Pick<z.infer<typeof savedSchema>, "axis" | "ratio" | "recent">
type Session = Layout & Tabs & {
  id: string
  owner: FileWorkspace
  positions: Map<string, EditorPosition>
  back: Location[]
  forward: Location[]
}
const defaults: Layout = { axis: "columns", ratio: 50, recent: [] }
export const useSession = create<Layout & { canBack: boolean; canForward: boolean }>(() => ({
  ...defaults, canBack: false, canForward: false,
}))
const sessions = new Map<string, Session>()
const prefix = "runrail.ide.session.v1:"
let current: Session | undefined
let timer: ReturnType<typeof setTimeout> | undefined
let navigating: Location | undefined
let safe = (_path: string) => false

function publish(session: Session) {
  const { axis, ratio, recent, back, forward } = session
  useSession.setState({ axis, ratio, recent, canBack: back.length > 0, canForward: forward.length > 0 })
}

function read(id: string) {
  try {
    return savedSchema.safeParse(JSON.parse(localStorage.getItem(prefix + id) ?? "null")).data
  } catch {
    return undefined
  }
}

function selected(session: Tabs, key?: string) {
  return session.openTabs.find((tab) => tab.key === key)
}

export function flushIdeSession() {
  if (current && typeof window !== "undefined") window.dispatchEvent(new Event("ide-capture-position"))
  clearTimeout(timer)
  timer = undefined
  if (!current || typeof window === "undefined") return
  const { id, openTabs, activeTabKey, splitTabKey, positions, recent, axis, ratio } = current
  const tabs = openTabs.map((tab) => tab.path).filter(safe)
  const active = selected(current, activeTabKey)?.path
  const split = selected(current, splitTabKey)?.path
  const saved = {
    tabs, active: active && safe(active) ? active : undefined, split: split && safe(split) ? split : undefined,
    recent: recent.filter(safe), axis, ratio,
    positions: [...new Set([...tabs, ...recent])].filter(safe).flatMap((path) => positions.has(path) ? [[path, positions.get(path)]] : []),
  }
  try {
    localStorage.setItem(prefix + id, JSON.stringify(saved))
  } catch {
    // Storage may be restricted. Keep this window's sessions usable.
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", flushIdeSession)
  window.addEventListener("blur", flushIdeSession)
}

function scheduleSave() {
  if (timer === undefined && typeof window !== "undefined") timer = setTimeout(flushIdeSession, 300)
}

export function switchSession(id: string | undefined, owner: FileWorkspace, valid: (path: string) => boolean,
  tabFor: (path: string) => IdeTab): Tabs | undefined {
  if (current?.id === id && current?.owner.threadId === owner.threadId) return
  flushIdeSession()
  safe = valid
  current = id ? sessions.get(id) : undefined
  if (!id) {
    useSession.setState({ ...defaults, canBack: false, canForward: false })
    return { openTabs: [], activeTabKey: undefined, splitTabKey: undefined }
  }
  if (!current) {
    const stored = read(id)
    const openTabs = [...new Set(stored?.tabs.filter(valid))].map(tabFor)
    const active = openTabs.find((tab) => tab.path === stored?.active) ?? openTabs[0]
    const split = openTabs.find((tab) => tab.path === stored?.split && tab !== active)
    current = {
      id, owner, openTabs, activeTabKey: active?.key, splitTabKey: split?.key,
      axis: stored?.axis ?? "columns", ratio: stored?.ratio ?? 50, recent: stored?.recent.filter(valid) ?? [],
      positions: new Map(stored?.positions.filter(([path]) => valid(path))), back: [], forward: [],
    }
    sessions.set(id, current)
  } else if (current.owner.threadId !== owner.threadId) {
    // Threads sharing a checkout share buffers. Keep draft keys stable when changing the agent.
    current.owner = owner
    current.openTabs = current.openTabs.map((tab) => ({ ...tab, ...owner }))
  }
  publish(current)
  return { openTabs: current.openTabs, activeTabKey: current.activeTabKey, splitTabKey: current.splitTabKey }
}

export function sessionTabKeys() {
  return new Set([...sessions.values()].flatMap((s) => s.openTabs.map((tab) => tab.key)))
}

export function editorPosition(tab: IdeTab) {
  return current?.positions.get(tab.path)
}

export function rememberPosition(tab: IdeTab, position: EditorPosition, jumped = false) {
  if (!current || selected(current, tab.key)?.path !== tab.path) return
  if (jumped && current.activeTabKey === tab.key) {
    const origin = location(current, tab)
    if (Math.abs(origin.line - position.line) >= 10) {
      push(current.back, origin)
      current.forward = []
      publish(current)
    }
  }
  current.positions.set(tab.path, position)
  scheduleSave()
}

function location(session: Session, tab: IdeTab): Location {
  return { path: tab.path, ...(session.positions.get(tab.path) ?? { line: tab.line ?? 1, col: 1 }) }
}

function push(stack: Location[], position: Location) {
  const last = stack[stack.length - 1]
  if (last?.path === position.path && last.line === position.line && last.col === position.col && last.page === position.page) return
  stack.push(position)
  if (stack.length > 100) stack.shift()
}

export function trackTabs(next: Tabs) {
  if (!current || (current.openTabs === next.openTabs && current.activeTabKey === next.activeTabKey && current.splitTabKey === next.splitTabKey)) return
  const old = selected(current, current.activeTabKey)
  const active = selected(next, next.activeTabKey)
  const previous = selected(current, next.activeTabKey)
  const jump = active?.line !== undefined && active.jumpNonce !== previous?.jumpNonce
  if (active && (old?.key !== active.key || jump)) {
    if (!navigating && old && next.openTabs.some((tab) => tab.key === old.key)) {
      push(current.back, location(current, old))
      current.forward = []
    }
    if (navigating) {
      const { path, ...view } = navigating
      current.positions.set(path, view)
    } else if (jump && active.line) current.positions.set(active.path, { line: active.line, col: 1 })
    current.recent = [active.path, ...current.recent.filter((path) => path !== active.path)].slice(0, 30)
    publish(current)
  }
  if (current.positions.size > 80) {
    const live = new Set([...current.recent, ...next.openTabs.map((tab) => tab.path)])
    for (const path of current.positions.keys()) if (!live.has(path)) current.positions.delete(path)
  }
  current.openTabs = next.openTabs
  current.activeTabKey = next.activeTabKey
  current.splitTabKey = next.splitTabKey
  scheduleSave()
}

export function visitHistory(direction: "back" | "forward", open: (owner: FileWorkspace, path: string, line: number) => boolean) {
  const session = current
  if (!session) return
  const target = session[direction].pop()
  if (!target) return
  const active = selected(session, session.activeTabKey)
  const origin = active && location(session, active)
  navigating = target
  try {
    if (!open(session.owner, target.path, target.line)) session[direction].push(target)
    else if (origin) push(direction === "back" ? session.forward : session.back, origin)
  } finally {
    navigating = undefined
    publish(session)
  }
}

export function openRecent(path: string, open: (owner: FileWorkspace, path: string) => boolean) {
  if (current?.recent.includes(path)) open(current.owner, path)
}

export function configureSplit(layout: Partial<Pick<Layout, "axis" | "ratio">>) {
  if (!current) return
  if (layout.axis) current.axis = layout.axis
  if (layout.ratio !== undefined) current.ratio = Math.min(80, Math.max(20, layout.ratio))
  publish(current)
  scheduleSave()
}

export function remapSessionPaths(owner: FileWorkspace, from: string, to?: string) {
  if (!current || current.owner.projectId !== owner.projectId || current.owner.worktreeId !== owner.worktreeId) return
  const remap = (path: string) => path === from || path.startsWith(from + "/") ? to && to + path.slice(from.length) : path
  const history = (entries: Location[]) => entries.flatMap((entry) => {
    const path = remap(entry.path)
    return path ? [{ ...entry, path }] : []
  })
  current.recent = current.recent.flatMap((path) => remap(path) ?? [])
  current.back = history(current.back)
  current.forward = history(current.forward)
  for (const [old, position] of [...current.positions]) {
    const path = remap(old)
    if (old === path) continue
    current.positions.delete(old)
    if (path) current.positions.set(path, position)
  }
  publish(current)
  scheduleSave()
}

export function clearSessionCache() {
  clearTimeout(timer)
  timer = undefined
  sessions.clear()
  current = undefined
  useSession.setState({ ...defaults, canBack: false, canForward: false })
}

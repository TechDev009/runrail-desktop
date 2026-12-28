import { z } from "zod"
import { getHost, type Host } from "../host"
import { WorkspaceReadSchema, WorkspaceWriteSchema } from "../protocol/schemas"
import { ideTabKey, isSensitiveIdePath, sanitizeIdePath, useIde } from "./ide"
import { remapSessionPaths } from "./ideSessions"
import { projectById, threadById } from "./store"
import { refreshProjectDiagnostics } from "./workspaceDiagnostics"
import { workspaceFileRpc, type FileWorkspace } from "./workspaceFiles"

export interface LocalCheckout extends FileWorkspace {
  readonly root: string
}

export type FileChange = Parameters<NonNullable<Host["ideChange"]>>[1]

const offset = z.number().int().nonnegative()
const matchGroup = z.object({
  path: z.string().max(1024).refine((path) => sanitizeIdePath(path) === path),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  hits: z.array(z.object({
    start: offset, end: offset, line: offset.positive(),
    before: z.string(), matched: z.string().min(1), after: z.string(),
  })).min(1).max(2000),
})
export const searchSchema = z.object({
  files: z.array(matchGroup).max(2000), skipped: offset, truncated: z.boolean(),
})
export type SearchResults = z.infer<typeof searchSchema>
export type MatchGroup = z.infer<typeof matchGroup>

function sameCheckout(a: FileWorkspace, b: FileWorkspace): boolean {
  return a.projectId === b.projectId && a.worktreeId === b.worktreeId
}

function guard(target: LocalCheckout, path: string): void {
  const project = projectById(target.projectId)
  const thread = threadById(target.threadId)
  if (!project || project.remote || (target.threadId && thread?.projectId !== project.id)
    || thread?.worktree?.id !== target.worktreeId || (thread?.worktree?.cwd ?? project.path) !== target.root) {
    throw new Error("This checkout is no longer open.")
  }
  if (isSensitiveIdePath(path) || sanitizeIdePath(path) !== path) throw new Error("Choose a valid, unprotected path.")
  const dirty = useIde.getState().openTabs.find((tab) => sameCheckout(target, tab) && tab.dirty && inside(tab.path, path))
  if (dirty) throw new Error(`Save or discard edits in ${dirty.path} first.`)
}

function inside(path: string, parent: string): boolean {
  return path === parent || path.startsWith(`${parent}/`)
}

export function updateFileTabs(target: FileWorkspace, from: string, to?: string): void {
  remapSessionPaths(target, from, to)
  useIde.setState((state) => {
    const keys = new Map<string, string>()
    const openTabs = state.openTabs.flatMap((tab) => {
      if (!sameCheckout(target, tab) || !inside(tab.path, from) || tab.dirty) return [tab]
      if (!to) return []
      const path = to + tab.path.slice(from.length)
      const scope = tab.threadId ?? `project:${tab.projectId}`
      const key = ideTabKey(tab.worktreeId === undefined ? scope : `${scope}:${tab.worktreeId}`, path)
      keys.set(tab.key, key)
      return state.openTabs.some((other) => other.key === key) ? [] : [{ ...tab, key, path, line: undefined, jumpNonce: 0 }]
    })
    const next = (key?: string) => key && openTabs.find((tab) => tab.key === (keys.get(key) ?? key))?.key
    const activeTabKey = next(state.activeTabKey) ?? openTabs[openTabs.length - 1]?.key
    const split = next(state.splitTabKey)
    return { openTabs, activeTabKey, splitTabKey: activeTabKey === split ? undefined : split }
  })
}

export async function changeFile(target: LocalCheckout, change: FileChange): Promise<void> {
  const host = getHost()
  if (!host.ideChange) throw new Error("File management requires the desktop app.")
  guard(target, change.path)
  if (change.kind === "move") guard(target, change.to)
  await host.ideChange(target.root, change)
  if (change.kind === "move") updateFileTabs(target, change.path, change.to)
  if (change.kind === "delete") updateFileTabs(target, change.path)
  refreshProjectDiagnostics(target.root)
}

// Search returns UTF-8 byte offsets. Preserve the original line endings, BOM and literal dollar signs.
export async function replaceMatches(text: string, file: MatchGroup, replacement: string): Promise<string> {
  const encoder = new TextEncoder()
  const bytes = encoder.encode(text)
  const hash = await crypto.subtle.digest("SHA-256", bytes)
  const digest = Array.from(new Uint8Array(hash), (value) => value.toString(16).padStart(2, "0")).join("")
  if (digest !== file.digest) throw new Error("File changed since the preview. Search again.")
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  const pieces: string[] = []
  let cursor = 0
  for (const hit of file.hits) {
    if (hit.start < cursor || hit.end > bytes.length || decoder.decode(bytes.subarray(hit.start, hit.end)) !== hit.matched) {
      throw new Error("Invalid search result. Search again.")
    }
    pieces.push(decoder.decode(bytes.subarray(cursor, hit.start)), replacement)
    cursor = hit.end
  }
  pieces.push(decoder.decode(bytes.subarray(cursor)))
  const content = pieces.join("")
  if (encoder.encode(content).length > 256 * 1024) throw new Error("Result exceeds the editor size limit.")
  return content
}

export async function applyReplacements(target: LocalCheckout, files: MatchGroup[], replacement: string) {
  let applied = 0
  const failures: string[] = []
  for (const file of files) {
    const path = file.path
    try {
      guard(target, path)
      const { value, writable } = await workspaceFileRpc(target, "workspace.read", { path, maxBytes: 256 * 1024 })
      const read = WorkspaceReadSchema.parse(value)
      if (!writable || !read.hash || read.truncated) throw new Error("File is not editable.")
      const content = await replaceMatches(read.content, file, replacement)
      guard(target, path)
      if (content !== read.content) {
        const saved = await workspaceFileRpc(target, "workspace.write", { path, content, baseHash: read.hash })
        WorkspaceWriteSchema.parse(saved.value)
        applied += file.hits.length
      }
    } catch (error) {
      failures.push(`${path} - ${error instanceof Error ? error.message : "Could not update file."}`)
    }
  }
  if (applied) refreshProjectDiagnostics(target.root)
  return { applied, failures }
}

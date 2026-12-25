import { create } from "zustand"
import { openInEditor, remoteHostOf } from "./actions"
import { openFileBrowser, openPanel } from "./panels"
import { get, toast } from "./store"
import type { DiffLine } from "../lib/diff"

export type FileChange = { readonly lines: readonly DiffLine[] } | { readonly patch: string }
export interface PreviewRequest {
  readonly threadId: string
  readonly path: string
  readonly nonce: number
  readonly view?: "changes"
  readonly change?: FileChange
  /** The line to bring into view, from a link such as `src/a.ts:42`. */
  readonly line?: number
  /** A related folder the path is in; the thread's own checkout when unset. */
  readonly folder?: string
}

/** A file another part of the window asked the Files pane to show. */
export const usePreviewRequest = create<{ readonly request?: PreviewRequest }>(() => ({}))
let previewNonce = 0

export function previewFile(threadId: string, path: string, at: { readonly line?: number; readonly folder?: string } = {}): void {
  usePreviewRequest.setState({ request: { threadId, path, nonce: ++previewNonce, ...at } })
  openPanel(threadId, "files")
}

function previewLocalFile(workspace: string, path: string, threadId = get().layout.activeThreadId): void {
  if (!threadId || !path || path.length > 4096 || /[\x00-\x1f]/.test(path)) {
    toast("error", "Choose a valid file in an open thread.")
    return
  }
  if (remoteHostOf(workspace) !== undefined) {
    toast("error", "Runrail can't preview files outside a remote project.")
    return
  }
  void openFileBrowser(threadId, workspace, path)
}

/** Explicit source requests stay in Files, including line jumps in HTML. */
export function previewWorkspaceFile(workspace: string, path: string, at: { readonly threadId?: string; readonly line?: number; readonly folder?: string } = {}): void {
  const inside = insideWorkspace(workspace, path)
  if (inside === undefined) return previewLocalFile(workspace, path, at.threadId)
  const threadId = at.threadId ?? get().layout.activeThreadId
  if (threadId !== undefined) previewFile(threadId, inside, { ...(at.line === undefined ? {} : { line: at.line }), ...(at.folder === undefined ? {} : { folder: at.folder }) })
}

export function isHtmlPage(path: string): boolean {
  return /\.html?$/i.test(path)
}

export function openFileLink(workspace: string, path: string, at: { readonly threadId?: string; readonly line?: number } = {}): void {
  if (at.line === undefined && isHtmlPage(path) && remoteHostOf(workspace) === undefined) return previewLocalFile(workspace, path, at.threadId)
  if (get().prefs.fileLinks !== "editor") return previewWorkspaceFile(workspace, path, at)
  const inside = insideWorkspace(workspace, path)
  if (inside === undefined) return previewLocalFile(workspace, path, at.threadId)
  void openInEditor(workspace, inside)
}

export function previewWorkspaceChanges(workspace: string, path: string, change?: FileChange, threadId = get().layout.activeThreadId): void {
  const inside = insideWorkspace(workspace, path)
  if (inside === undefined) return previewLocalFile(workspace, path, threadId)
  if (threadId === undefined) return
  usePreviewRequest.setState({ request: { threadId, path: inside, nonce: ++previewNonce, view: "changes", ...(change === undefined ? {} : { change }) } })
  openPanel(threadId, "files")
}

/**
 * A path a model named, as one relative to the workspace; none when it leads outside. The model
 * writes these, so they are checked here as well as by the host.
 */
export function insideWorkspace(workspace: string, path: string): string | undefined {
  const root = workspace.replace(/\/+$/, "")
  if (path.length === 0 || path.length > 4_096 || path.includes("\0") || path.startsWith("~")) return undefined
  let relative = path
  if (path.startsWith("/")) {
    if (path !== root && !path.startsWith(`${root}/`)) return undefined
    relative = path.slice(root.length)
  }
  const parts: string[] = []
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") {
      if (parts.length === 0) return undefined
      parts.pop()
    } else parts.push(part)
  }
  return parts.join("/")
}

import type { IdePinnedContext, IdeReviewComment, IdeTab } from "../../../app/ide"
import { workspaceFileRpc } from "../../../app/workspaceFiles"
import { toHostError } from "../../../host"
import { parseOr, WorkspaceReadSchema } from "../../../protocol/schemas"

export const unsavedIdeDrafts = new Map<string, { readonly text: string; readonly baseHash: string }>()
export const EMPTY_REVIEW_COMMENTS: readonly IdeReviewComment[] = []
export const EMPTY_PINNED_CONTEXT: readonly IdePinnedContext[] = []
export const FORMAT_ON_SAVE_KEY = "runrail:ide:formatOnSave"
export const AUTO_SAVE_DELAY_MS = 750
export const LIVE_POLL_MS = 2500

const IDE_IMAGE_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
  "ico",
  "bmp",
  "avif",
  "tif",
  "tiff",
  "heic",
  "heif",
])

export function fileExtension(path: string): string {
  const dot = path.lastIndexOf(".")
  if (dot <= 0 || dot === path.length - 1) return ""
  return path.slice(dot + 1).toLowerCase()
}

export function isIdeImagePath(path: string): boolean {
  return IDE_IMAGE_EXTENSIONS.has(fileExtension(path))
}

export function isIdeSvgPath(path: string): boolean {
  return fileExtension(path) === "svg"
}

export function isIdeMarkdownPath(path: string): boolean {
  return ["md", "markdown", "mdx"].includes(fileExtension(path))
}

export function isIdeHtmlPath(path: string): boolean {
  return ["html", "htm"].includes(fileExtension(path))
}

export function readFormatOnSave(): boolean {
  try {
    return window.localStorage.getItem(FORMAT_ON_SAVE_KEY) === "1"
  } catch {
    return false
  }
}

export interface LoadedBuffer {
  readonly writable?: boolean
  readonly content?: string
  readonly hash?: string
  readonly truncated?: boolean
  readonly error?: string
  readonly loading: boolean
}

export async function readBuffer(tab: IdeTab): Promise<LoadedBuffer> {
  try {
    const { value, writable } = await workspaceFileRpc(tab, "workspace.read", { path: tab.path, maxBytes: 256 * 1_024 })
    const parsed = parseOr(WorkspaceReadSchema, value)
    if (parsed === undefined) return { loading: false, error: "Could not read this file." }
    return {
      loading: false,
      writable,
      content: parsed.content,
      ...(parsed.hash === undefined ? {} : { hash: parsed.hash }),
      ...(parsed.truncated === undefined ? {} : { truncated: parsed.truncated }),
    }
  } catch (error) {
    return { loading: false, error: toHostError(error).message }
  }
}


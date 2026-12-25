import type { IdePinnedContext, IdeReviewComment } from "../../../app/ide"
import { folderRpc } from "../../../app/folderGit"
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

function fileExtension(path: string): string {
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

export function readFormatOnSave(): boolean {
  try {
    return window.localStorage.getItem(FORMAT_ON_SAVE_KEY) === "1"
  } catch {
    return false
  }
}

export interface LoadedBuffer {
  readonly content?: string
  readonly hash?: string
  readonly truncated?: boolean
  readonly error?: string
  readonly loading: boolean
}

export async function readBuffer(threadId: string, path: string): Promise<LoadedBuffer> {
  try {
    const parsed = parseOr(WorkspaceReadSchema, await folderRpc(threadId, undefined, "workspace.read", { path, maxBytes: 256 * 1_024 }))
    if (parsed === undefined) return { loading: false, error: "Could not read this file." }
    return {
      loading: false,
      content: parsed.content,
      ...(parsed.hash === undefined ? {} : { hash: parsed.hash }),
      ...(parsed.truncated === undefined ? {} : { truncated: parsed.truncated }),
    }
  } catch (error) {
    return { loading: false, error: toHostError(error).message }
  }
}


import { z } from "zod"
import type { LineComment } from "../../../app/reviewMemory"
import { GitCommitSchema, type GitDiffFile, type GitEntry } from "../../../protocol/schemas"

const CHANGE_LABEL: Record<string, { readonly letter: string; readonly label: string }> = {
  added: { letter: "A", label: "Added" },
  modified: { letter: "M", label: "Modified" },
  deleted: { letter: "D", label: "Deleted" },
  renamed: { letter: "R", label: "Renamed" },
  copied: { letter: "C", label: "Copied" },
  untracked: { letter: "U", label: "Untracked" },
  "type-changed": { letter: "T", label: "Type changed" },
}

export function changeOf(file: GitDiffFile): { readonly letter: string; readonly label: string } {
  return CHANGE_LABEL[file.change] ?? { letter: "M", label: file.change }
}

/** How many changed files a diff scope holds; an untracked file counts as unstaged. */
export function scopeCount(entries: ReadonlyMap<string, GitEntry>, scope: "staged" | "unstaged"): number {
  let count = 0
  for (const entry of entries.values()) if (scope === "staged" ? entry.staged === true : entry.unstaged === true || entry.untracked === true) count += 1
  return count
}

export function commentPrompt(comments: readonly LineComment[]): string {
  const lines = comments.map((comment) => {
    const excerpt = comment.excerpt.trim().slice(0, 100)
    const from = comment.from === undefined ? "" : ` [${comment.severity === undefined ? "" : `${comment.severity}, `}from the review]`
    return `- ${comment.path}:${String(comment.line)}${excerpt.length > 0 ? ` (\`${excerpt}\`)` : ""}${from}\n  ${comment.text.replace(/\n/g, "\n  ")}`
  })
  return [`Please address these review comments on your changes:`, "", ...lines].join("\n")
}

export const LogSchema = z.looseObject({ commits: z.array(GitCommitSchema).max(200) })
export const PrStatusSchema = z.looseObject({
  pullRequests: z.array(z.looseObject({ number: z.number(), url: z.string().max(2048), title: z.string().max(1024).optional(), state: z.string().max(32).optional(), draft: z.boolean().optional() })).max(50).optional(),
})
export type PullRequest = NonNullable<z.infer<typeof PrStatusSchema>["pullRequests"]>[number]
export type Rpc = (method: string, params?: Record<string, unknown>) => Promise<unknown>

export const EMPTY_COMMENTS: readonly LineComment[] = []
export const EMPTY_VIEWED: readonly string[] = []

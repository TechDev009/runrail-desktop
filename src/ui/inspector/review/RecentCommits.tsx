import { ChevronDown, ChevronRight } from "lucide-react"
import { useState } from "react"
import { relativeTime } from "../../../lib/format"
import type { GitCommit } from "../../../protocol/schemas"

function authoredAt(commit: GitCommit): number | undefined {
  if (typeof commit.authoredAt === "number") return commit.authoredAt < 1e12 ? commit.authoredAt * 1_000 : commit.authoredAt
  if (typeof commit.authoredAt === "string") {
    const parsed = Date.parse(commit.authoredAt)
    return Number.isNaN(parsed) ? undefined : parsed
  }
  return undefined
}

export function RecentCommits({ commits }: { readonly commits: readonly GitCommit[] }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="recent-commits">
      <button type="button" className="recent-commits-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />} Recent commits
      </button>
      {open && (
        <ul className="commit-list">
          {commits.map((commit) => (
            <li key={commit.commit} title={commit.commit}>
              <code>{commit.shortCommit}</code>
              <span className="commit-summary">{commit.summary}</span>
              {authoredAt(commit) !== undefined && <span className="muted">{relativeTime(authoredAt(commit) ?? 0)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

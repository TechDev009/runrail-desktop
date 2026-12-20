import { CircleDot, GitPullRequest } from "lucide-react"
import { useReviews } from "../../app/reviews"
import { set } from "../../app/store"
import { Segmented } from "../common"
import { IssuesView } from "./Issues"
import { ReviewsView } from "./Reviews"

export type GitHubTab = "prs" | "issues"

/**
 * GitHub: unified Pull Requests & Issues workspace under Work.
 * Preserves deep links (`reviews` → Pull requests, `issues` → Issues) while
 * sharing one cohesive rail switcher.
 */
export function GitHubView({ tab }: { readonly tab: GitHubTab }) {
  const waiting = useReviews((state) => state.waiting)
  const switcher = (
    <div className="github-switcher">
      <Segmented<GitHubTab>
        label="GitHub section"
        size="sm"
        value={tab}
        onChange={(next) => set({ view: { kind: next === "prs" ? "reviews" : "issues" } })}
        options={[
          {
            value: "prs",
            label: (
              <span className="github-tab-label">
                <GitPullRequest size={13} aria-hidden />
                Pull requests
                {waiting > 0 && <span className="github-tab-badge">{waiting}</span>}
              </span>
            ),
          },
          {
            value: "issues",
            label: (
              <span className="github-tab-label">
                <CircleDot size={13} aria-hidden />
                Issues
              </span>
            ),
          },
        ]}
      />
    </div>
  )
  return tab === "prs" ? <ReviewsView switcher={switcher} /> : <IssuesView switcher={switcher} />
}

import { Minus, ShieldCheck } from "lucide-react"
import { dismissSelfReview, openSelfReview, reviewMyChanges, useSelfReviews } from "../../../app/selfReview"
import { plural } from "../../../lib/format"
import { Button, cx, IconButton, Spinner } from "../../common"

export function ReviewMyChanges({ threadId }: { readonly threadId: string }) {
  const review = useSelfReviews((state) => state[threadId])
  if (review?.state === "running")
    return (
      <Button size="sm" icon={<Spinner size={12} />} onClick={() => openSelfReview(threadId)} title="Open the review thread">
        Reviewing…
      </Button>
    )
  return (
    <Button size="sm" icon={<ShieldCheck size={12} />} onClick={() => void reviewMyChanges(threadId)} title="A second pass on this thread's model, in Plan mode, with a security checklist. Findings land here as comments.">
      Review my changes
    </Button>
  )
}

/** What the last review said that has no line here: its summary, findings on the change as a whole, and a failure. */
export function SelfReviewNotes({ threadId }: { readonly threadId: string }) {
  const review = useSelfReviews((state) => state[threadId])
  if (review === undefined || review.state === "running") return null
  const failed = review.state === "failed"
  return (
    <div className={cx("review-notes", failed && "is-failed")}>
      <div className="review-notes-head">
        <ShieldCheck size={14} />
        <span>{failed ? "The review ended without findings Runrail could read." : `Review: ${review.placed === 0 ? "no line comments" : plural(review.placed, "comment")} on the changes below${review.general.length === 0 ? "" : `, ${String(review.general.length)} more here`}`}</span>
        <div className="pane-toolbar-spacer" />
        <Button size="sm" onClick={() => openSelfReview(threadId)}>
          Open review
        </Button>
        <IconButton label="Dismiss" size="sm" onClick={() => dismissSelfReview(threadId)}>
          <Minus size={12} />
        </IconButton>
      </div>
      {review.summary !== undefined && <p className="review-notes-summary">{review.summary}</p>}
      {review.general.length > 0 && (
        <ul className="review-notes-list">
          {review.general.map((finding, index) => (
            <li key={`${finding.title}:${String(index)}`}>
              <span className={cx("review-notes-sev", `sev-${finding.severity}`)}>{finding.severity}</span> {finding.title}
              {finding.path !== undefined && (
                <code>
                  {" "}
                  {finding.path}
                  {finding.line === undefined ? "" : `:${String(finding.line)}`}
                </code>
              )}
              {finding.body !== undefined && <div className="muted">{finding.body}</div>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

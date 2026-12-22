import { afterAll, expect, test } from "bun:test"
import { clearDraftReview, getDraftReview } from "../src/app/reviews"
import { useSetups } from "../src/app/setups"
import { keepDraftReview, useWorkflows } from "../src/app/workflowRuns"
import { WorkflowRunSchema } from "../src/protocol/schemas/automation"

const head = "a".repeat(40)
const ref = { owner: "example-org", repo: "web", number: 7 }
const answer = '```json\n{"summary": "Adds a report.", "findings": [{"severity": "high", "title": "Null read"}]}\n```'

// The stores are shared by every test file, and a running workflow counts as work under way.
afterAll(() => {
  useSetups.setState({ runs: {} })
  useWorkflows.setState({ runs: {} })
  clearDraftReview(ref, head)
})

test("a pull request run's findings become a draft in Reviews", () => {
  // Parsed as the engine sends it: the head commit must survive, and a source-sync step must not drop the run.
  const run = WorkflowRunSchema.parse({
    runId: "wr-1",
    workflowId: "wf",
    workflowName: "Review",
    trigger: "pr-opened",
    pr: { number: 7, url: "https://github.com/example-org/web/pull/7", head },
    state: "running",
    startedAt: 1,
    steps: [{ id: "sync", kind: "source-sync", title: "Sync", status: "done" }],
  })
  useSetups.setState({ runs: { "sr-1": { projectId: "p", run: { owner: { kind: "workflow", runId: "wr-1", name: "Review" } } as never } } })
  useWorkflows.setState({ runs: { "wr-1": { projectId: "p", run } } })

  keepDraftReview("sr-1", "th-1", "Nothing structured here.")
  expect(getDraftReview(ref, head)).toBeUndefined()
  keepDraftReview("sr-1", "th-1", answer)
  expect(getDraftReview(ref, head)).toMatchObject({ source: "workflow", workflowRunId: "wr-1", threadId: "th-1", summary: "Adds a report.", findings: [{ title: "Null read" }] })
})

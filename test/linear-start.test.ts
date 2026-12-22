import { expect, test } from "bun:test"
import { linearIssuePointer } from "../src/app/linearIssues"
import { startView } from "../src/app/threadBar"
import { linearBranchNames, startBase, typedLinearIssue } from "../src/app/worktreeStart"

test("a Linear issue starts a worktree from its identifier or link", () => {
  const url = "https://linear.app/example-org/issue/eng-42/fix-login"
  const identifier = typedLinearIssue(url)!
  expect(identifier).toBe("ENG-42")
  const start = { kind: "linear", identifier, url } as const
  expect(linearBranchNames(identifier, undefined, "wt-1")[0]).toBe("runrail/linear-eng-42")
  expect(startBase(start)).toEqual({ kind: "linear", identifier })
  expect(startView(undefined, { worktree: true, start })?.label).toBe("Worktree · ENG-42")
  expect(linearIssuePointer(identifier, url, "")).toStartWith("Work on Linear issue ENG-42.")
  expect(linearIssuePointer(identifier, url, "Add a test")).toStartWith("Add a test\n\nLinear issue ENG-42 (https://linear.app/")
  expect(linearIssuePointer(identifier, "https://elsewhere.invalid/x", "")).not.toContain("elsewhere")
})

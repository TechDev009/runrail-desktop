import { useEffect, useRef, useState } from "react"
import { openUrl } from "../../../app/actions"
import { refreshGit, threadRpc } from "../../../app/engines"
import { notePullRequestCreated, refreshPullRequests } from "../../../app/gitBar"
import type { WorktreeBase } from "../../../app/persist"
import { recordGame } from "../../../app/play"
import { get, patchGit, toast } from "../../../app/store"
import { toHostError } from "../../../host"
import { plural } from "../../../lib/format"
import { GitBranchesSchema, GitStatusSchema, parseOr, type GitBranches, type GitPushPreview } from "../../../protocol/schemas"
import { Button, Modal, Toggle } from "../../common"
import { useThread } from "../../hooks"
import type { PullRequest } from "./shared"

export function PushDialog({ threadId, preview, onClose }: { readonly threadId: string; readonly preview: GitPushPreview; readonly onClose: () => void }) {
  const [pushing, setPushing] = useState(false)
  const push = async (): Promise<void> => {
    setPushing(true)
    try {
      const result = (await threadRpc(threadId, "git.push", { remote: preview.remote, branch: preview.branch, confirmation: preview.confirmation, runHooks: get().prefs.gitHooks })) as { status?: unknown; outcome?: unknown }
      const next = parseOr(GitStatusSchema, result.status)
      if (next !== undefined) patchGit(threadId, { status: next, updatedAt: Date.now(), loading: false })
      else void refreshGit(threadId)
      toast("success", `Pushed to ${preview.remote}/${preview.branch}`)
      recordGame("push", threadId)
      void refreshPullRequests(threadId, "push")
      onClose()
    } catch (failure) {
      const error = toHostError(failure)
      toast("error", error.code === "GIT_PUSH_CONFIRMATION_STALE" ? "The branch changed since this preview. Review the push again." : `Push failed: ${error.message}`)
      setPushing(false)
      if (error.code === "GIT_PUSH_CONFIRMATION_STALE") onClose()
    }
  }
  return (
    <Modal
      title="Push commits"
      onClose={onClose}
      width={520}
      footer={
        <>
          <Button onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={pushing} onClick={() => void push()} disabled={preview.ahead === 0 && !preview.newBranch}>
            Push to {preview.remote}
          </Button>
        </>
      }
    >
      <p className="dialog-lede">
        {preview.newBranch ? (
          <>
            Creates <code>{preview.branch}</code> on <code>{preview.remote}</code>
            {preview.setUpstream === true ? " and sets it as upstream" : ""}.
          </>
        ) : (
          <>
            Pushes {plural(preview.ahead, "commit")} to <code>
              {preview.remote}/{preview.branch}
            </code>
            .
          </>
        )}
      </p>
      <ul className="commit-list">
        {preview.commits.map((commit) => (
          <li key={commit.commit}>
            <code>{commit.shortCommit}</code> <span>{commit.summary}</span>
          </li>
        ))}
        {preview.commitsTruncated === true && <li className="muted">and more…</li>}
      </ul>
    </Modal>
  )
}

const USUAL_BASES = ["main", "master", "trunk", "develop"]

/** The branch a pull request goes into: what the worktree started from, else the repository's usual base. */
export function prBase(started: WorktreeBase | undefined, branches: GitBranches | undefined): string {
  if (started?.kind === "branch") return started.name
  const names = new Set([...(branches?.remote ?? []).filter((branch) => branch.remote === "origin").map((branch) => branch.name), ...(branches?.local ?? []).map((branch) => branch.name)])
  return USUAL_BASES.find((name) => names.has(name) && name !== branches?.current) ?? "main"
}

export function PrDialog({ threadId, onClose, onCreated }: { readonly threadId: string; readonly onClose: () => void; readonly onCreated: (pull: PullRequest) => void }) {
  const thread = useThread(threadId)
  const [title, setTitle] = useState(thread?.title ?? "")
  const [body, setBody] = useState("")
  const started = thread?.worktree?.base
  const [base, setBase] = useState(() => prBase(started, undefined))
  const baseTouched = useRef(false)
  useEffect(() => {
    if (started?.kind === "branch") return
    let live = true
    threadRpc(threadId, "git.branches", { maxBranches: 200 })
      .then((value) => {
        if (live && !baseTouched.current) setBase(prBase(undefined, parseOr(GitBranchesSchema, value)))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [threadId, started])
  const [draft, setDraft] = useState(true)
  const [creating, setCreating] = useState(false)
  const create = async (): Promise<void> => {
    setCreating(true)
    try {
      const result = (await threadRpc(threadId, "git.pr.create", { confirm: true, base: base.trim(), title: title.trim(), ...(body.trim().length > 0 ? { body } : {}), draft })) as {
        number?: unknown
        url?: unknown
        title?: unknown
      }
      if (typeof result.number !== "number" || typeof result.url !== "string") throw new Error("unexpected response")
      toast("success", `Opened pull request #${String(result.number)}`, { label: "View", run: () => void openUrl(result.url as string) })
      recordGame("pr-opened", threadId)
      notePullRequestCreated(threadId, { number: result.number, url: result.url })
      onCreated({ number: result.number, url: result.url, title: title.trim(), state: "open", draft })
    } catch (failure) {
      toast("error", `Could not create pull request: ${toHostError(failure).message}`)
      setCreating(false)
    }
  }
  return (
    <Modal
      title="Create pull request"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={creating} disabled={title.trim().length === 0 || base.trim().length === 0} onClick={() => void create()}>
            {draft ? "Create draft" : "Create"}
          </Button>
        </>
      }
    >
      <label className="field">
        <span className="field-label">Title</span>
        <input className="input" value={title} maxLength={256} onChange={(event) => setTitle(event.target.value)} />
      </label>
      <label className="field">
        <span className="field-label">Description</span>
        <textarea className="input" rows={6} value={body} maxLength={60_000} placeholder="What changed and why" onChange={(event) => setBody(event.target.value)} />
      </label>
      <div className="field-row">
        <label className="field">
          <span className="field-label">Base branch</span>
          <input
            className="input"
            value={base}
            maxLength={255}
            onChange={(event) => {
              baseTouched.current = true
              setBase(event.target.value)
            }}
          />
        </label>
        <div className="field">
          <span className="field-label">Draft</span>
          <Toggle checked={draft} onChange={setDraft} label="Open as draft" />
        </div>
      </div>
      <p className="field-hint">Uses the GitHub CLI signed in on this machine. The branch must be pushed first.</p>
    </Modal>
  )
}

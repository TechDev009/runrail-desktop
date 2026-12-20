import { ArrowUpFromLine, ExternalLink, GitCommitHorizontal, GitPullRequest } from "lucide-react"
import { useEffect, useState } from "react"
import { confirmAction, openUrl } from "../../../app/actions"
import { threadRpc } from "../../../app/engines"
import { noteCommit } from "../../../app/play"
import { useReviewMemory } from "../../../app/reviewMemory"
import { get, toast } from "../../../app/store"
import { toHostError } from "../../../host"
import { plural } from "../../../lib/format"
import { GitPushPreviewSchema, GitStatusSchema, parseOr, type GitPushPreview, type GitStatus } from "../../../protocol/schemas"
import { Button } from "../../common"
import { PrDialog, PushDialog } from "./Dialogs"
import { EMPTY_VIEWED, type PullRequest, type Rpc } from "./shared"

export function CommitBox({
  threadId,
  rpc,
  onStatus,
  refresh,
  memoryKey,
  remote,
  stagedCount,
  changedCount,
  ahead,
  hasUpstream,
  branch,
  conflicted,
  pulls,
  pullsReady,
  refreshedAt,
  onPulls,
}: {
  readonly threadId: string
  readonly rpc: Rpc
  readonly onStatus: (status: GitStatus) => void
  readonly refresh: () => Promise<void>
  /** Where this checkout's viewed marks are kept. */
  readonly memoryKey: string
  /** Push and pull requests: the thread's own checkout only. */
  readonly remote: boolean
  readonly stagedCount: number
  readonly changedCount: number
  readonly ahead: number
  readonly hasUpstream: boolean
  readonly branch?: string
  readonly conflicted: boolean
  readonly pulls: readonly PullRequest[]
  readonly pullsReady: boolean
  /** When the git status was last read; a refresh re-checks the remotes too. */
  readonly refreshedAt?: number
  readonly onPulls: (pulls: readonly PullRequest[]) => void
}) {
  const [message, setMessage] = useState("")
  const [committing, setCommitting] = useState(false)
  const [push, setPush] = useState<GitPushPreview | "loading" | undefined>()
  const [pr, setPr] = useState(false)
  const stageAll = stagedCount === 0 && changedCount > 0
  const canCommit = message.trim().length > 0 && (stagedCount > 0 || changedCount > 0) && !conflicted && !committing

  const commit = async (withNewFiles = false): Promise<void> => {
    if (!canCommit) return
    setCommitting(true)
    try {
      // What this commit takes, read fresh: the game layer counts it as reviewed only if every file was viewed.
      const status = parseOr(GitStatusSchema, await rpc("git.status", { maxEntries: 5_000 }))
      const entries = status?.entries ?? []
      // A new file (a `.env`, a build output) is committed only when the person saw it named and agreed.
      const newFiles = stageAll ? entries.filter((entry) => entry.untracked === true).map((entry) => entry.path) : []
      if (newFiles.length > 0 && !withNewFiles) {
        setCommitting(false)
        confirmAction({
          title: `Commit ${plural(newFiles.length, "new file")} too?`,
          body: `${newFiles.slice(0, 12).join("\n")}${newFiles.length > 12 ? `\n…and ${String(newFiles.length - 12)} more` : ""}\n\nThese are not tracked yet. To leave some out, stage the files you want and commit those.`,
          confirm: "Commit all",
          onConfirm: () => void commit(true),
        })
        return
      }
      const committed = (stageAll ? entries.filter((entry) => entry.unstaged || entry.untracked) : entries.filter((entry) => entry.staged === true)).map((entry) => entry.path)
      if (stageAll && committed.length > 0) await rpc("git.stage", { paths: committed })
      const result = (await rpc("git.commit", { message: message.trim(), runHooks: get().prefs.gitHooks })) as { shortCommit?: unknown; status?: unknown }
      const next = parseOr(GitStatusSchema, result.status)
      if (next !== undefined) onStatus(next)
      else void refresh()
      setMessage("")
      toast("success", `Committed ${typeof result.shortCommit === "string" ? result.shortCommit : ""}`.trim())
      noteCommit(threadId, committed, useReviewMemory.getState().viewed[memoryKey] ?? EMPTY_VIEWED)
    } catch (failure) {
      const error = toHostError(failure)
      toast(
        "error",
        error.code === "CONTROL_GIT_NOTHING_TO_COMMIT"
          ? "Nothing is staged to commit."
          : error.code === "CONTROL_GIT_HOOK_REJECTED"
            ? "A git hook stopped the commit. Commit in the terminal to see what it reported."
            : `Commit failed: ${error.message}`,
      )
    } finally {
      setCommitting(false)
    }
  }

  const previewPush = async (): Promise<void> => {
    setPush("loading")
    try {
      const preview = parseOr(GitPushPreviewSchema, await threadRpc(threadId, "git.push.preview", {}))
      if (preview === undefined) throw new Error("The engine returned a push preview this app cannot read.")
      setPush(preview)
    } catch (failure) {
      setPush(undefined)
      toast("error", `Could not prepare push: ${toHostError(failure).message}`)
    }
  }

  // A branch without an upstream can be published only to a remote the repository already has.
  const [remoteCount, setRemoteCount] = useState<number | undefined>()
  useEffect(() => {
    if (!remote || hasUpstream || branch === undefined) return
    let live = true
    threadRpc(threadId, "git.remote.list", {})
      .then((result) => {
        const remotes = (result as { remotes?: unknown }).remotes
        if (live) setRemoteCount(Array.isArray(remotes) ? remotes.length : undefined)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [threadId, remote, hasUpstream, branch, refreshedAt])
  const noRemote = !hasUpstream && remoteCount === 0

  const open = pulls.find((pull) => pull.state === undefined || pull.state === "open")
  const canPush = remote && (ahead > 0 || (!hasUpstream && branch !== undefined))

  return (
    <div className="commit-box">
      <textarea
        className="commit-input"
        placeholder={stagedCount > 0 ? `Commit message for ${plural(stagedCount, "staged file")}` : changedCount > 0 ? "Commit message (stages all changes)" : "Nothing to commit"}
        value={message}
        rows={2}
        maxLength={10_000}
        aria-label="Commit message"
        disabled={stagedCount === 0 && changedCount === 0}
        onChange={(event) => setMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            void commit()
          }
        }}
      />
      <div className="commit-actions">
        <Button size="sm" variant="primary" icon={<GitCommitHorizontal size={14} />} loading={committing} disabled={!canCommit} onClick={() => void commit()} kbd="mod+enter">
          {stageAll ? "Stage all & commit" : "Commit"}
        </Button>
        <div className="pane-toolbar-spacer" />
        {canPush && (
          <Button size="sm" variant="secondary" icon={<ArrowUpFromLine size={14} />} loading={push === "loading"} disabled={noRemote} title={noRemote ? "This repository has no remote. Add one with git remote add, then refresh." : undefined} onClick={() => void previewPush()}>
            {ahead > 0 ? `Push ${String(ahead)}` : "Publish branch"}
          </Button>
        )}
        {!remote ? null : open !== undefined ? (
          <Button size="sm" icon={<GitPullRequest size={14} />} onClick={() => void openUrl(open.url)} title={open.title}>
            #{open.number}
            <ExternalLink size={12} />
          </Button>
        ) : (
          hasUpstream &&
          ahead === 0 &&
          branch !== undefined && (
            <Button size="sm" icon={<GitPullRequest size={14} />} disabled={!pullsReady} title={pullsReady ? undefined : "Pull requests need a GitHub connector in the engine configuration"} onClick={() => setPr(true)}>
              Create PR
            </Button>
          )
        )}
      </div>
      {push !== undefined && push !== "loading" && <PushDialog threadId={threadId} preview={push} onClose={() => setPush(undefined)} />}
      {pr && (
        <PrDialog
          threadId={threadId}
          onClose={() => setPr(false)}
          onCreated={(pull) => {
            onPulls([pull, ...pulls])
            setPr(false)
          }}
        />
      )}
    </div>
  )
}

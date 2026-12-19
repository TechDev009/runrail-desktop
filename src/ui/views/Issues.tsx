import { CircleCheck, CircleDot, CircleX, ExternalLink, GitBranch, MessageSquare, Pencil, Plus, RefreshCw, Search, Tag, User } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { openUrl } from "../../app/actions"
import { send } from "../../app/engines"
import {
  commentIssue,
  createIssue,
  editIssue,
  issueMessage,
  listIssues,
  readIssue,
  readIssueMeta,
  setIssueState,
} from "../../app/issues"
import { startSelection, toast, useApp } from "../../app/store"
import { createWorktreeThread } from "../../app/workflows"
import { toHostError } from "../../host"
import { relativeTime, timeAgo } from "../../lib/format"
import type { IssueEntry, IssueMeta } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Select, Spinner, Tabs, useTicker } from "../common"
import { Markdown } from "../thread/Markdown"
import { ProjectPicker } from "./ProjectPicker"

type StateFilter = "open" | "closed" | "all"

/**
 * Issues: full GitHub Issues view (list, filter, read, create, edit, comment,
 * close/reopen, and start a worktree thread for an issue). All mutations pass
 * `confirm: true` through the project's engine.
 */
export function IssuesView() {
  const projects = useApp((state) => state.projects)
  const activeProjectId = useApp((state) => state.layout.activeProjectId)
  const gitProjects = useMemo(() => projects.filter((project) => project.git), [projects])

  const [projectId, setProjectId] = useState<string | undefined>(() => {
    if (activeProjectId !== undefined && gitProjects.some((project) => project.id === activeProjectId)) return activeProjectId
    return gitProjects[0]?.id
  })

  useEffect(() => {
    if (projectId !== undefined && gitProjects.some((project) => project.id === projectId)) return
    setProjectId(gitProjects[0]?.id)
  }, [gitProjects, projectId])

  const [stateFilter, setStateFilter] = useState<StateFilter>("open")
  const [searchText, setSearchText] = useState("")
  const [labelFilter, setLabelFilter] = useState("")
  const [assigneeFilter, setAssigneeFilter] = useState("")

  const [ownerRepo, setOwnerRepo] = useState<{ readonly owner: string; readonly repo: string } | undefined>()
  const [issues, setIssues] = useState<readonly IssueEntry[]>([])
  const [meta, setMeta] = useState<IssueMeta | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [readAt, setReadAt] = useState<number | undefined>()

  const [selectedNumber, setSelectedNumber] = useState<number | undefined>()
  const [detail, setDetail] = useState<IssueEntry | undefined>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | undefined>()
  const [creating, setCreating] = useState(false)

  const now = useTicker(true, 30_000)
  const listSeqRef = useRef(0)
  const metaSeqRef = useRef(0)
  const detailSeqRef = useRef(0)

  const loadList = async (targetProjectId: string | undefined = projectId): Promise<void> => {
    if (targetProjectId === undefined) return
    const seq = ++listSeqRef.current
    setLoading(true)
    setError(undefined)
    try {
      const result = await listIssues(targetProjectId, {
        state: stateFilter,
        search: searchText,
        labels: labelFilter.length > 0 ? [labelFilter] : undefined,
        assignee: assigneeFilter.length > 0 ? assigneeFilter : undefined,
        limit: 50,
      })
      if (seq !== listSeqRef.current) return
      setOwnerRepo({ owner: result.owner, repo: result.repo })
      setIssues(result.issues)
      setReadAt(Date.now())
    } catch (caught) {
      if (seq !== listSeqRef.current) return
      setError(toHostError(caught).message)
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }

  const loadMeta = async (targetProjectId: string | undefined = projectId): Promise<void> => {
    if (targetProjectId === undefined) return
    const seq = ++metaSeqRef.current
    try {
      const loaded = await readIssueMeta(targetProjectId)
      if (seq !== metaSeqRef.current) return
      setMeta(loaded)
    } catch {
      // Metadata is optional for browsing; keep the list usable if `gh` lacks it.
    }
  }

  const loadDetail = async (targetProjectId: string, number: number): Promise<void> => {
    const seq = ++detailSeqRef.current
    setDetailLoading(true)
    setDetailError(undefined)
    try {
      const issue = await readIssue(targetProjectId, number)
      if (seq !== detailSeqRef.current) return
      setDetail(issue)
    } catch (caught) {
      if (seq !== detailSeqRef.current) return
      setDetailError(toHostError(caught).message)
    } finally {
      if (seq === detailSeqRef.current) setDetailLoading(false)
    }
  }

  useEffect(() => {
    if (projectId === undefined) return
    setSelectedNumber(undefined)
    setDetail(undefined)
    setMeta(undefined)
    setCreating(false)
    void loadMeta(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId])

  useEffect(() => {
    if (projectId === undefined) return
    void loadList(projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, stateFilter, labelFilter, assigneeFilter])

  useEffect(() => {
    if (projectId === undefined || selectedNumber === undefined) return
    void loadDetail(projectId, selectedNumber)
  }, [projectId, selectedNumber])

  if (gitProjects.length === 0 || projectId === undefined) {
    return (
      <main className="reviews" aria-label="Issues">
        <section className="reviews-detail">
          <div className="reviews-detail-top" data-tauri-drag-region />
          <div className="reviews-empty">
            <EmptyState icon={<CircleDot size={20} />} title="Open a git project first">
              Issues read and update GitHub issues for a project connected to GitHub via <code>gh</code>.
            </EmptyState>
          </div>
        </section>
      </main>
    )
  }

  const handleCreated = async (number: number): Promise<void> => {
    setCreating(false)
    await loadList(projectId)
    setSelectedNumber(number)
  }

  const handleUpdated = async (number: number): Promise<void> => {
    await Promise.all([loadList(projectId), loadDetail(projectId, number)])
  }

  return (
    <main className="reviews" aria-label="Issues">
      <aside className="reviews-list" aria-label="Issue list">
        <div className="reviews-list-top" data-tauri-drag-region>
          <span className="reviews-title">Issues</span>
          <span style={{ display: "flex", gap: 4 }}>
            <IconButton label="Refresh issues" size="sm" disabled={loading} onClick={() => void loadList(projectId)}>
              {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
            </IconButton>
            <IconButton
              label="New issue"
              size="sm"
              active={creating}
              onClick={() => {
                setCreating(true)
                setSelectedNumber(undefined)
                setDetail(undefined)
              }}
            >
              <Plus size={14} />
            </IconButton>
          </span>
        </div>

        <ProjectPicker projects={gitProjects} value={projectId} onChange={setProjectId} />

        <div style={{ padding: "0 8px 8px", display: "flex", flexDirection: "column", gap: 6 }}>
          <Tabs
            label="Issue state"
            value={stateFilter}
            onChange={setStateFilter}
            options={[
              { value: "open", label: "Open" },
              { value: "closed", label: "Closed" },
              { value: "all", label: "All" },
            ]}
          />
          <form
            className="reviews-search"
            style={{ margin: 0 }}
            onSubmit={(event) => {
              event.preventDefault()
              void loadList(projectId)
            }}
          >
            <Search size={14} aria-hidden="true" />
            <input
              value={searchText}
              maxLength={200}
              placeholder="Search issues…"
              aria-label="Search issues"
              onChange={(event) => setSearchText(event.target.value)}
            />
          </form>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
            <Select label="Filter by label" value={labelFilter} onChange={setLabelFilter}>
              <option value="">All labels</option>
              {(meta?.labels ?? []).map((label) => (
                <option key={label.name} value={label.name}>
                  {label.name}
                </option>
              ))}
            </Select>
            <Select label="Filter by assignee" value={assigneeFilter} onChange={setAssigneeFilter}>
              <option value="">Anyone</option>
              {(meta?.assignees ?? []).map((login) => (
                <option key={login} value={login}>
                  {login}
                </option>
              ))}
            </Select>
          </div>
        </div>

        <div className="reviews-groups">
          {error !== undefined ? (
            <div className="reviews-note is-error">{error}</div>
          ) : loading && issues.length === 0 ? (
            <div className="reviews-note">
              <Spinner size={12} /> Reading issues…
            </div>
          ) : issues.length === 0 ? (
            <div className="reviews-note">No issues match these filters.</div>
          ) : (
            <ul className="reviews-rows">
              {issues.map((issue) => {
                const active = !creating && selectedNumber === issue.number
                const state = issue.state ?? "open"
                return (
                  <li key={issue.number}>
                    <button
                      type="button"
                      className={cx("reviews-row", active && "is-active")}
                      aria-current={active ? "true" : undefined}
                      onClick={() => {
                        setCreating(false)
                        setSelectedNumber(issue.number)
                      }}
                    >
                      <span className="reviews-row-title">{issue.title}</span>
                      <span className="reviews-row-meta">
                        <span className={cx("reviews-badge", state === "closed" ? "tone-purple" : "tone-green")}>
                          {state === "closed" ? "Closed" : "Open"}
                        </span>
                        <span>#{issue.number}</span>
                        {issue.author !== undefined && <span>· {issue.author}</span>}
                        {issue.commentsCount !== undefined && issue.commentsCount > 0 && (
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 3 }}>
                            · <MessageSquare size={11} aria-hidden="true" /> {issue.commentsCount}
                          </span>
                        )}
                        {issue.updatedAt !== undefined && <span>· {relativeTime(issue.updatedAt, now)}</span>}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <div className="reviews-foot">
          {ownerRepo !== undefined ? `${ownerRepo.owner}/${ownerRepo.repo}` : "GitHub"}
          {readAt !== undefined ? ` · read ${timeAgo(readAt, now)}` : ""}
        </div>
      </aside>

      <section className="reviews-detail">
        <div className="reviews-detail-top" data-tauri-drag-region />
        {creating ? (
          <CreateIssuePane
            projectId={projectId}
            meta={meta}
            onCancel={() => setCreating(false)}
            onCreated={handleCreated}
          />
        ) : selectedNumber === undefined ? (
          <div className="reviews-empty">
            <EmptyState
              icon={<CircleDot size={20} />}
              title="Pick an issue"
              actions={
                <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
                  New issue
                </Button>
              }
            >
              Read, comment, edit, close, or start a worktree thread for any issue in this repository.
            </EmptyState>
          </div>
        ) : detailLoading && detail === undefined ? (
          <div className="reviews-empty">
            <div className="pane-loading" role="status">
              <Spinner size={12} /> Reading issue #{selectedNumber}…
            </div>
          </div>
        ) : detailError !== undefined ? (
          <div className="reviews-empty">
            <EmptyState
              icon={<CircleX size={20} />}
              title="Could not read this issue"
              actions={<Button size="sm" onClick={() => void loadDetail(projectId, selectedNumber)}>Try again</Button>}
            >
              {detailError}
            </EmptyState>
          </div>
        ) : detail !== undefined ? (
          <IssueDetailPane
            projectId={projectId}
            ownerRepo={ownerRepo}
            issue={detail}
            meta={meta}
            now={now}
            onUpdated={() => handleUpdated(detail.number)}
          />
        ) : null}
      </section>
    </main>
  )
}

function CreateIssuePane({
  projectId,
  meta,
  onCancel,
  onCreated,
}: {
  readonly projectId: string
  readonly meta: IssueMeta | undefined
  readonly onCancel: () => void
  readonly onCreated: (number: number) => Promise<void>
}) {
  const [title, setTitle] = useState("")
  const [body, setBody] = useState("")
  const [labelsText, setLabelsText] = useState("")
  const [selectedLabels, setSelectedLabels] = useState<readonly string[]>([])
  const [selectedAssignees, setSelectedAssignees] = useState<readonly string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const toggle = (list: readonly string[], value: string): readonly string[] =>
    list.includes(value) ? list.filter((item) => item !== value) : [...list, value]

  const submit = async (): Promise<void> => {
    const trimmedTitle = title.trim()
    if (trimmedTitle.length === 0) {
      setError("Title is required.")
      return
    }
    const extraLabels = labelsText
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0)
    const labels = [...new Set([...selectedLabels, ...extraLabels])]

    setSubmitting(true)
    setError(undefined)
    try {
      const created = await createIssue(projectId, {
        title: trimmedTitle,
        body: body.trim().length > 0 ? body : undefined,
        labels: labels.length > 0 ? labels : undefined,
        assignees: selectedAssignees.length > 0 ? selectedAssignees : undefined,
      })
      toast("success", created.number !== undefined ? `Created issue #${created.number}` : "Created issue")
      if (created.number !== undefined) await onCreated(created.number)
      else onCancel()
    } catch (caught) {
      setError(toHostError(caught).message)
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="reviews-body">
      <div className="reviews-summary">
        <form
          className="reviews-main"
          style={{ display: "flex", flexDirection: "column", gap: 12 }}
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <h1 className="reviews-heading">New issue</h1>
          {error !== undefined && <p className="reviews-note is-error">{error}</p>}
          <label className="field">
            <span className="field-label">Title</span>
            <input
              className="input"
              maxLength={256}
              placeholder="Short, specific summary"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Description</span>
            <textarea
              className="textarea"
              rows={8}
              placeholder="Context, expected behavior, and reproduction steps"
              value={body}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Additional labels (comma-separated)</span>
            <input
              className="input"
              placeholder="bug, ui"
              value={labelsText}
              onChange={(event) => setLabelsText(event.target.value)}
            />
          </label>
          <div style={{ display: "flex", gap: 8 }}>
            <Button type="submit" variant="primary" loading={submitting}>
              Create issue
            </Button>
            <Button type="button" onClick={onCancel} disabled={submitting}>
              Cancel
            </Button>
          </div>
        </form>

        <aside className="reviews-side" aria-label="Issue metadata">
          {meta !== undefined && meta.labels.length > 0 && (
            <section>
              <h2>Labels</h2>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {meta.labels.map((label) => {
                  const checked = selectedLabels.includes(label.name)
                  return (
                    <button
                      key={label.name}
                      type="button"
                      className={cx("reviews-badge", checked ? "tone-green" : "tone-gray")}
                      style={{ cursor: "pointer", border: "none" }}
                      onClick={() => setSelectedLabels(toggle(selectedLabels, label.name))}
                    >
                      <Tag size={11} aria-hidden="true" /> {label.name}
                    </button>
                  )
                })}
              </div>
            </section>
          )}
          {meta !== undefined && meta.assignees.length > 0 && (
            <section>
              <h2>Assignees</h2>
              <ul className="reviews-people">
                {meta.assignees.map((login) => (
                  <li key={login}>
                    <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                      <input
                        type="checkbox"
                        checked={selectedAssignees.includes(login)}
                        onChange={() => setSelectedAssignees(toggle(selectedAssignees, login))}
                      />
                      <span>{login}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </div>
  )
}

function IssueDetailPane({
  projectId,
  ownerRepo,
  issue,
  meta,
  now,
  onUpdated,
}: {
  readonly projectId: string
  readonly ownerRepo: { readonly owner: string; readonly repo: string } | undefined
  readonly issue: IssueEntry
  readonly meta: IssueMeta | undefined
  readonly now: number
  readonly onUpdated: () => Promise<void>
}) {
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState(issue.title)
  const [editBody, setEditBody] = useState(issue.body ?? "")
  const [commentBody, setCommentBody] = useState("")
  const [closeReason, setCloseReason] = useState<"completed" | "not planned">("completed")
  const [busy, setBusy] = useState<"save" | "comment" | "state" | "worktree" | undefined>()

  useEffect(() => {
    setEditing(false)
    setEditTitle(issue.title)
    setEditBody(issue.body ?? "")
    setCommentBody("")
  }, [issue.number, issue.title, issue.body])

  const state = issue.state ?? "open"

  const saveEdit = async (): Promise<void> => {
    const trimmedTitle = editTitle.trim()
    if (trimmedTitle.length === 0) {
      toast("error", "Issue title cannot be empty.")
      return
    }
    setBusy("save")
    try {
      await editIssue(projectId, {
        number: issue.number,
        title: trimmedTitle !== issue.title ? trimmedTitle : undefined,
        body: editBody !== (issue.body ?? "") ? editBody : undefined,
      })
      toast("success", `Updated issue #${issue.number}`)
      setEditing(false)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const toggleLabel = async (label: string): Promise<void> => {
    const has = issue.labels.includes(label)
    try {
      await editIssue(projectId, {
        number: issue.number,
        ...(has ? { removeLabels: [label] } : { addLabels: [label] }),
      })
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    }
  }

  const toggleAssignee = async (login: string): Promise<void> => {
    const current = issue.assignees ?? []
    const has = current.includes(login)
    try {
      await editIssue(projectId, {
        number: issue.number,
        ...(has ? { removeAssignees: [login] } : { addAssignees: [login] }),
      })
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    }
  }

  const postComment = async (): Promise<void> => {
    const text = commentBody.trim()
    if (text.length === 0) return
    setBusy("comment")
    try {
      await commentIssue(projectId, issue.number, text)
      setCommentBody("")
      toast("success", `Commented on #${issue.number}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const toggleState = async (): Promise<void> => {
    setBusy("state")
    try {
      const next = state === "open" ? "closed" : "open"
      await setIssueState(projectId, issue.number, next, next === "closed" ? closeReason : undefined)
      toast("success", next === "closed" ? `Closed issue #${issue.number}` : `Reopened issue #${issue.number}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const startWorktree = async (): Promise<void> => {
    setBusy("worktree")
    try {
      const selection = startSelection(useApp.getState().prefs)
      const thread = await createWorktreeThread(
        {
          projectId,
          backend: selection.backend,
          ...(selection.model === undefined ? {} : { model: selection.model }),
          ...(selection.connectionId === undefined ? {} : { connectionId: selection.connectionId }),
          title: `#${issue.number} ${issue.title}`.slice(0, 80),
        },
        { kind: "issue", number: issue.number, title: issue.title },
      )
      send(thread.id, { text: issueMessage(issue, "") })
      toast("success", `Started worktree for issue #${issue.number}`)
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <>
      <div className="reviews-bar">
        <span className={cx("reviews-badge", state === "closed" ? "tone-purple" : "tone-green")}>
          {state === "closed" ? "Closed" : "Open"}
        </span>
        <span className="muted">
          {ownerRepo !== undefined ? `${ownerRepo.owner}/${ownerRepo.repo} ` : ""}#{issue.number}
        </span>
        <span className="reviews-bar-spacer" />
        {issue.url !== undefined && (
          <Button size="sm" icon={<ExternalLink size={14} />} onClick={() => issue.url !== undefined && void openUrl(issue.url)}>
            GitHub
          </Button>
        )}
        <Button size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(!editing)} disabled={busy !== undefined}>
          {editing ? "Cancel edit" : "Edit"}
        </Button>
        {state === "open" && (
          <Select
            label="Close reason"
            value={closeReason}
            onChange={(next) => setCloseReason(next as "completed" | "not planned")}
          >
            <option value="completed">Completed</option>
            <option value="not planned">Not planned</option>
          </Select>
        )}
        <Button
          size="sm"
          icon={state === "open" ? <CircleCheck size={14} /> : <CircleDot size={14} />}
          loading={busy === "state"}
          onClick={() => void toggleState()}
        >
          {state === "open" ? "Close" : "Reopen"}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<GitBranch size={14} />}
          loading={busy === "worktree"}
          onClick={() => void startWorktree()}
        >
          Start worktree
        </Button>
      </div>

      <div className="reviews-body">
        <div className="reviews-summary">
          <article className="reviews-main">
            {editing ? (
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                <input
                  className="input"
                  maxLength={256}
                  aria-label="Edit issue title"
                  value={editTitle}
                  onChange={(event) => setEditTitle(event.target.value)}
                />
                <textarea
                  className="textarea"
                  rows={8}
                  aria-label="Edit issue description"
                  value={editBody}
                  onChange={(event) => setEditBody(event.target.value)}
                />
                <div style={{ display: "flex", gap: 8 }}>
                  <Button size="sm" variant="primary" loading={busy === "save"} onClick={() => void saveEdit()}>
                    Save changes
                  </Button>
                  <Button size="sm" onClick={() => setEditing(false)} disabled={busy === "save"}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <>
                <h1 className="reviews-heading">{issue.title}</h1>
                <p className="reviews-byline">
                  {issue.author ?? "Someone"}
                  {issue.updatedAt !== undefined ? ` · updated ${timeAgo(issue.updatedAt, now)}` : ""}
                  {issue.closedAt !== undefined ? ` · closed ${timeAgo(issue.closedAt, now)}` : ""}
                </p>
                {issue.body === undefined || issue.body.trim().length === 0 ? (
                  <p className="muted">No description.</p>
                ) : (
                  <Markdown text={issue.body} />
                )}
              </>
            )}

            <section style={{ marginTop: 24 }}>
              <h2>Comments ({issue.comments?.length ?? 0})</h2>
              {(issue.comments ?? []).length === 0 ? (
                <p className="muted">No comments yet.</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                  {(issue.comments ?? []).map((comment, index) => (
                    <div
                      key={`${comment.createdAt ?? index}-${index}`}
                      style={{
                        border: "1px solid var(--border, rgba(128,128,128,0.2))",
                        borderRadius: 8,
                        padding: 12,
                      }}
                    >
                      <p className="muted" style={{ marginBottom: 6 }}>
                        {comment.author ?? "Someone"}
                        {comment.createdAt !== undefined ? ` · ${timeAgo(comment.createdAt, now)}` : ""}
                      </p>
                      <Markdown text={comment.body} />
                    </div>
                  ))}
                </div>
              )}

              <form
                style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 8 }}
                onSubmit={(event) => {
                  event.preventDefault()
                  void postComment()
                }}
              >
                <textarea
                  className="textarea"
                  rows={4}
                  placeholder="Write a comment…"
                  aria-label="New comment"
                  value={commentBody}
                  onChange={(event) => setCommentBody(event.target.value)}
                />
                <div>
                  <Button
                    type="submit"
                    size="sm"
                    variant="primary"
                    loading={busy === "comment"}
                    disabled={commentBody.trim().length === 0}
                  >
                    Post comment
                  </Button>
                </div>
              </form>
            </section>
          </article>

          <aside className="reviews-side" aria-label="Issue details">
            <section>
              <h2>Labels</h2>
              {meta !== undefined && meta.labels.length > 0 ? (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {meta.labels.map((label) => {
                    const active = issue.labels.includes(label.name)
                    return (
                      <button
                        key={label.name}
                        type="button"
                        className={cx("reviews-badge", active ? "tone-green" : "tone-gray")}
                        style={{ cursor: "pointer", border: "none" }}
                        onClick={() => void toggleLabel(label.name)}
                      >
                        <Tag size={11} aria-hidden="true" /> {label.name}
                      </button>
                    )
                  })}
                </div>
              ) : issue.labels.length === 0 ? (
                <p className="muted">None</p>
              ) : (
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                  {issue.labels.map((label) => (
                    <span key={label} className="reviews-badge tone-gray">
                      {label}
                    </span>
                  ))}
                </div>
              )}
            </section>

            <section>
              <h2>Assignees</h2>
              {meta !== undefined && meta.assignees.length > 0 ? (
                <ul className="reviews-people">
                  {meta.assignees.map((login) => (
                    <li key={login}>
                      <label style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
                        <input
                          type="checkbox"
                          checked={(issue.assignees ?? []).includes(login)}
                          onChange={() => void toggleAssignee(login)}
                        />
                        <User size={12} aria-hidden="true" />
                        <span>{login}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (issue.assignees ?? []).length === 0 ? (
                <p className="muted">Unassigned</p>
              ) : (
                <ul className="reviews-people">
                  {(issue.assignees ?? []).map((login) => (
                    <li key={login}>
                      <span>{login}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </aside>
        </div>
      </div>
    </>
  )
}

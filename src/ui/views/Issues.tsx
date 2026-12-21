import { Bot, Check, ChevronsUpDown, CircleCheck, CircleDot, CircleX, ExternalLink, FolderGit2, GitBranch, MessageSquare, MoreHorizontal, Pencil, Plus, RefreshCw, Search, SlidersHorizontal, Tag, User, Workflow, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { openUrl, pickProject } from "../../app/actions"
import { send } from "../../app/engines"
import {
  commentIssue,
  createIssue,
  editIssue,
  issueMessage,
  listIssues,
  readIssue,
  readIssueMeta,
  searchIssues,
  setIssueState,
} from "../../app/issues"
import { set, startSelection, toast, useApp } from "../../app/store"
import { createWorktreeThread } from "../../app/workflows"
import { toHostError } from "../../host"
import { relativeTime, shortcut, timeAgo } from "../../lib/format"
import type { Project } from "../../app/persist"
import type { IssueEntry, IssueMeta } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Menu, ProjectBadge, Select, Spinner, useTicker, type MenuEntry } from "../common"
import { Markdown } from "../thread/Markdown"

type StateFilter = "open" | "closed" | "all"

interface ScopedIssue extends IssueEntry {
  /** Local project id when the repository is open in Runrail; undefined for remote-only repositories. */
  readonly projectId?: string
  readonly owner: string
  readonly repo: string
}

function issueSlug(owner: string, repo: string): string {
  return `${owner}/${repo}`
}

function issueKey(issue: Pick<ScopedIssue, "owner" | "repo" | "number">): string {
  return `${issue.owner.toLowerCase()}/${issue.repo.toLowerCase()}#${String(issue.number)}`
}

function entryMatchesProject(owner: string, repo: string, project: Project): boolean {
  const full = `${owner}/${repo}`.toLowerCase()
  const connected = project.connectedTo
  if (connected?.path !== undefined && connected.path.toLowerCase() === full) return true
  if (connected?.upstream !== undefined && connected.upstream.toLowerCase() === full) return true
  return repo.toLowerCase() === project.name.toLowerCase()
}

/**
 * Issues: full GitHub Issues view (list, filter, read, create, edit, comment,
 * close/reopen, and start a worktree thread for an issue). All mutations pass
 * `confirm: true` through the project's engine.
 */
export function IssuesView({ switcher }: { readonly switcher?: ReactNode } = {}) {
  const projects = useApp((state) => state.projects)
  const gitProjects = useMemo(() => projects.filter((project) => project.git), [projects])

  const [repoFilter, setRepoFilter] = useState<string>("all")

  const [repoOptions, setRepoOptions] = useState<readonly string[]>([])

  const localProjectFor = (owner: string, repo: string): Project | undefined =>
    gitProjects.find((project) => entryMatchesProject(owner, repo, project))

  const [stateFilter, setStateFilter] = useState<StateFilter>("open")
  const [searchText, setSearchText] = useState("")
  const [labelFilter, setLabelFilter] = useState("")
  const [assigneeFilter, setAssigneeFilter] = useState("")

  const [issues, setIssues] = useState<readonly ScopedIssue[]>([])
  const [ownerRepo, setOwnerRepo] = useState<{ readonly owner: string; readonly repo: string } | undefined>()
  const [meta, setMeta] = useState<IssueMeta | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [readAt, setReadAt] = useState<number | undefined>()

  const [selectedRef, setSelectedRef] = useState<{ readonly projectId?: string; readonly number: number; readonly owner: string; readonly repo: string } | undefined>()
  const [detail, setDetail] = useState<IssueEntry | undefined>()
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | undefined>()
  const [creating, setCreating] = useState(false)

  const now = useTicker(true, 30_000)
  const listSeqRef = useRef(0)
  const metaSeqRef = useRef(0)
  const detailSeqRef = useRef(0)

  const selectedRepoParts = repoFilter === "all" ? undefined : repoFilter.split("/")
  const selectedProject =
    selectedRepoParts !== undefined && selectedRepoParts.length === 2
      ? localProjectFor(selectedRepoParts[0]!, selectedRepoParts[1]!)
      : undefined
  const activeProjectId = selectedProject?.id ?? selectedRef?.projectId ?? gitProjects[0]?.id

  const loadList = async (targetRepo: string = repoFilter): Promise<void> => {
    const seq = ++listSeqRef.current
    setLoading(true)
    setError(undefined)
    const filter = {
      state: stateFilter,
      search: searchText,
      labels: labelFilter.length > 0 ? [labelFilter] : undefined,
      assignee: assigneeFilter.length > 0 ? assigneeFilter : undefined,
      limit: 50,
    }
    try {
      const result = await searchIssues(
        targetRepo === "all" ? filter : { ...filter, repos: [targetRepo] },
      )
      if (seq !== listSeqRef.current) return
      const mapped = result.issues.map<ScopedIssue>((issue) => ({
        ...issue,
        projectId: localProjectFor(issue.owner, issue.repo)?.id,
        owner: issue.owner,
        repo: issue.repo,
      }))
      if (targetRepo === "all") {
        const discovered = new Map<string, string>()
        for (const issue of mapped) {
          const slug = issueSlug(issue.owner, issue.repo)
          const key = slug.toLowerCase()
          if (!discovered.has(key)) discovered.set(key, slug)
        }
        setRepoOptions((prev) => {
          const next = new Map<string, string>()
          for (const slug of prev) next.set(slug.toLowerCase(), slug)
          for (const [key, slug] of discovered) next.set(key, slug)
          return [...next.values()].sort((a, b) => a.localeCompare(b))
        })
        setOwnerRepo(undefined)
      } else {
        const [owner = "", repo = ""] = targetRepo.split("/")
        setOwnerRepo({ owner, repo })
      }
      setIssues(mapped)
      setReadAt(Date.now())
    } catch (caught) {
      if (seq !== listSeqRef.current) return
      const hostErr = toHostError(caught)
      // Fallback to local fan-out only when connected to an older engine without git.issue.search.
      if (hostErr.code === "CONTROL_UNKNOWN_METHOD" && gitProjects.length > 0) {
        const settled = await Promise.allSettled(
          gitProjects.map(async (project) => {
            const local = await listIssues(project.id, filter)
            return local.issues.map<ScopedIssue>((issue) => ({ ...issue, projectId: project.id, owner: local.owner, repo: local.repo }))
          }),
        )
        if (seq !== listSeqRef.current) return
        const byKey = new Map<string, ScopedIssue>()
        let firstError: string | undefined
        for (const item of settled) {
          if (item.status === "fulfilled") {
            for (const issue of item.value) byKey.set(issueKey(issue), issue)
          } else if (firstError === undefined) {
            firstError = toHostError(item.reason).message
          }
        }
        const merged = [...byKey.values()].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        setRepoOptions([...new Set(merged.map((issue) => issueSlug(issue.owner, issue.repo)))].sort((a, b) => a.localeCompare(b)))
        setOwnerRepo(undefined)
        setIssues(targetRepo === "all" ? merged : merged.filter((issue) => issueSlug(issue.owner, issue.repo).toLowerCase() === targetRepo.toLowerCase()))
        if (merged.length === 0 && firstError !== undefined) setError(firstError)
        setReadAt(Date.now())
      } else {
        setError(hostErr.message)
      }
    } finally {
      if (seq === listSeqRef.current) setLoading(false)
    }
  }

  const loadMeta = async (targetProjectId: string | undefined): Promise<void> => {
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

  const loadDetail = async (targetProjectId: string | undefined, owner: string, repo: string, number: number): Promise<void> => {
    const seq = ++detailSeqRef.current
    if (targetProjectId === undefined) {
      const found = issues.find((item) => item.owner.toLowerCase() === owner.toLowerCase() && item.repo.toLowerCase() === repo.toLowerCase() && item.number === number)
      setDetailLoading(false)
      setDetailError(undefined)
      setDetail(found)
      return
    }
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
    setSelectedRef(undefined)
    setDetail(undefined)
    setMeta(undefined)
    setCreating(false)
    setLabelFilter("")
    setAssigneeFilter("")
    if (selectedProject !== undefined) void loadMeta(selectedProject.id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoFilter])

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadList(repoFilter)
    }, searchText.length === 0 ? 0 : 300)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repoFilter, gitProjects.length, stateFilter, labelFilter, assigneeFilter, searchText])

  useEffect(() => {
    if (selectedRef === undefined) return
    void loadDetail(selectedRef.projectId, selectedRef.owner, selectedRef.repo, selectedRef.number)
    if (repoFilter === "all" && selectedRef.projectId !== undefined) void loadMeta(selectedRef.projectId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedRef?.projectId, selectedRef?.owner, selectedRef?.repo, selectedRef?.number])

  if (gitProjects.length === 0 && issues.length === 0 && repoOptions.length === 0 && !loading && error === undefined) {
    return (
      <main className="reviews" aria-label={switcher !== undefined ? "GitHub" : "Issues"}>
        {switcher !== undefined && (
          <aside className="reviews-list" aria-label="Issues">
            <div className="reviews-list-top" data-tauri-drag-region>
              <span className="reviews-title">GitHub</span>
            </div>
            {switcher}
            <div className="reviews-groups">
              <div className="reviews-note">Add a git repository to browse and triage its issues here.</div>
            </div>
          </aside>
        )}
        <section className="reviews-detail">
          <div className="reviews-detail-top" data-tauri-drag-region />
          <div className="reviews-connect">
            <section className="reviews-connect-card" aria-labelledby="issues-connect-title">
              <div className="reviews-connect-hero">
                <span className="reviews-connect-mark" aria-hidden="true">
                  <CircleDot size={20} />
                </span>
                <h1 id="issues-connect-title">Open a git project for Issues</h1>
                <p>Issues read, create, comment on, and start worktree threads for repositories connected to GitHub through your local <code>gh</code> sign-in.</p>
              </div>
              <div className="reviews-connect-actions">
                <Button variant="primary" icon={<Plus size={14} />} onClick={() => void pickProject()}>
                  Add project
                </Button>
              </div>
            </section>
          </div>
        </section>
      </main>
    )
  }

  const handleCreated = async (projectId: string, number: number): Promise<void> => {
    setCreating(false)
    await loadList(repoFilter)
    const match = issues.find((item) => item.projectId === projectId && item.number === number)
    const owner = match?.owner ?? ownerRepo?.owner ?? ""
    const repo = match?.repo ?? ownerRepo?.repo ?? ""
    setSelectedRef({ projectId, number, owner, repo })
  }

  const handleUpdated = async (projectId: string | undefined, owner: string, repo: string, number: number): Promise<void> => {
    await Promise.all([loadList(repoFilter), loadDetail(projectId, owner, repo, number)])
  }

  const activeFilterCount = (labelFilter.length > 0 ? 1 : 0) + (assigneeFilter.length > 0 ? 1 : 0)
  const filterItems: MenuEntry[] = [
    ...(activeFilterCount > 0
      ? [{ id: "clear", label: "Clear label & assignee filters", onSelect: () => { setLabelFilter(""); setAssigneeFilter("") } }]
      : []),
    { id: "labels-heading", heading: "Label" },
    { id: "label-all", label: "All labels", ...(labelFilter === "" ? { hint: <Check size={14} /> } : {}), onSelect: () => setLabelFilter("") },
    ...(meta?.labels ?? []).map((label) => ({
      id: `label:${label.name}`,
      label: label.name,
      ...(labelFilter === label.name ? { hint: <Check size={14} /> } : {}),
      onSelect: () => setLabelFilter(labelFilter === label.name ? "" : label.name),
    })),
    { id: "assignees-heading", heading: "Assignee" },
    { id: "assignee-all", label: "Anyone", ...(assigneeFilter === "" ? { hint: <Check size={14} /> } : {}), onSelect: () => setAssigneeFilter("") },
    ...(meta?.assignees ?? []).map((login) => ({
      id: `assignee:${login}`,
      label: login,
      ...(assigneeFilter === login ? { hint: <Check size={14} /> } : {}),
      onSelect: () => setAssigneeFilter(assigneeFilter === login ? "" : login),
    })),
  ]

  return (
    <main className="reviews" aria-label={switcher !== undefined ? "GitHub" : "Issues"}>
      <aside className="reviews-list" aria-label="Issue list">
        <div className="reviews-list-top" data-tauri-drag-region>
          <span className="reviews-title">{switcher !== undefined ? "GitHub" : "Issues"}</span>
          <span className="issues-header-actions">
            <IconButton label="Refresh issues" size="sm" disabled={loading} onClick={() => void loadList(repoFilter)}>
              {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
            </IconButton>
            <IconButton
              label="New issue"
              size="sm"
              active={creating}
              onClick={() => {
                setCreating(true)
                setSelectedRef(undefined)
                setDetail(undefined)
              }}
            >
              <Plus size={14} />
            </IconButton>
          </span>
        </div>
        {switcher}

        <label className="agents-project-row" title="Filter issues by repository">
          {selectedProject !== undefined ? <ProjectBadge id={selectedProject.id} name={selectedProject.name} size="sm" /> : <FolderGit2 size={14} aria-hidden />}
          <Select plain className="agents-project-select" label="Repository" value={repoFilter} onChange={setRepoFilter}>
            <option value="all">All repositories</option>
            {repoOptions.map((slug) => (
              <option key={slug} value={slug}>
                {slug}
              </option>
            ))}
          </Select>
          <ChevronsUpDown size={12} className="agents-project-chevron" aria-hidden />
        </label>

        <form
          className="reviews-search"
          onSubmit={(event) => {
            event.preventDefault()
            void loadList(repoFilter)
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
          {searchText.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setSearchText("")}>
              <X size={12} />
            </button>
          )}
        </form>

        <div className="github-filter-bar">
          <div className="github-filter-pills" role="group" aria-label="Issue state">
            {(
              [
                { value: "open", label: "Open" },
                { value: "closed", label: "Closed" },
                { value: "all", label: "All" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={cx("issues-state-pill", stateFilter === opt.value && "is-active")}
                aria-pressed={stateFilter === opt.value}
                onClick={() => setStateFilter(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {repoFilter !== "all" && (
            <Menu
              align="end"
              width={240}
              items={filterItems}
              trigger={({ toggle, ref }) => (
                <button
                  ref={ref}
                  type="button"
                  className={cx("github-filter-toggle", activeFilterCount > 0 && "is-active")}
                  title="Filter by label or assignee"
                  onClick={toggle}
                >
                  <SlidersHorizontal size={12} aria-hidden />
                  {activeFilterCount > 0 ? (
                    <span className="github-filter-badge">{activeFilterCount}</span>
                  ) : (
                    <span>Filter</span>
                  )}
                </button>
              )}
            />
          )}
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
                const active = !creating && selectedRef !== undefined && selectedRef.owner.toLowerCase() === issue.owner.toLowerCase() && selectedRef.repo.toLowerCase() === issue.repo.toLowerCase() && selectedRef.number === issue.number
                const state = issue.state ?? "open"
                return (
                  <li key={issueKey(issue)}>
                    <button
                      type="button"
                      className={cx("reviews-row", active && "is-active")}
                      aria-current={active ? "true" : undefined}
                      onClick={() => {
                        setCreating(false)
                        setSelectedRef({ projectId: issue.projectId, number: issue.number, owner: issue.owner, repo: issue.repo })
                      }}
                    >
                      <span className="reviews-row-title">{issue.title}</span>
                      <span className="reviews-row-meta">
                        <span className="reviews-row-meta-main">
                          <span className={cx("reviews-badge", state === "closed" ? "tone-purple" : "tone-green")}>
                            {state === "closed" ? "Closed" : "Open"}
                          </span>
                          <span className="reviews-meta-id">{repoFilter === "all" ? `${issue.repo} #${issue.number}` : `#${issue.number}`}</span>
                          {issue.author !== undefined && (
                            <span className="reviews-meta-item">
                              <User size={11} aria-hidden="true" />
                              <span>{issue.author}</span>
                            </span>
                          )}
                          {issue.commentsCount !== undefined && issue.commentsCount > 0 && (
                            <span className="reviews-meta-item">
                              <MessageSquare size={11} aria-hidden="true" />
                              <span>{issue.commentsCount}</span>
                            </span>
                          )}
                        </span>
                        <span className="reviews-row-meta-end">
                          {issue.updatedAt !== undefined && <span className="reviews-meta-time">{relativeTime(issue.updatedAt, now)}</span>}
                        </span>
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
        <div className="reviews-foot">
          {ownerRepo !== undefined ? `${ownerRepo.owner}/${ownerRepo.repo}` : `${repoOptions.length} repositories`}
          {issues.length >= 50 ? " · first 50 shown; search to narrow" : ""}
          {readAt !== undefined ? ` · read ${timeAgo(readAt, now)}` : ""}
        </div>
      </aside>

      <section className="reviews-detail">
        <div className="reviews-detail-top" data-tauri-drag-region />
        {creating && activeProjectId !== undefined ? (
          <CreateIssuePane
            projectId={activeProjectId}
            ownerRepo={ownerRepo}
            meta={meta}
            onCancel={() => setCreating(false)}
            onCreated={(number) => handleCreated(activeProjectId, number)}
          />
        ) : selectedRef === undefined ? (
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
              <Spinner size={12} /> Reading issue #{selectedRef.number}…
            </div>
          </div>
        ) : detailError !== undefined ? (
          <div className="reviews-empty">
            <EmptyState
              icon={<CircleX size={20} />}
              title="Could not read this issue"
              actions={<Button size="sm" onClick={() => void loadDetail(selectedRef.projectId, selectedRef.owner, selectedRef.repo, selectedRef.number)}>Try again</Button>}
            >
              {detailError}
            </EmptyState>
          </div>
        ) : detail !== undefined ? (
          <IssueDetailPane
            projectId={selectedRef.projectId}
            ownerRepo={{ owner: selectedRef.owner, repo: selectedRef.repo }}
            issue={detail}
            meta={meta}
            now={now}
            onUpdated={() => handleUpdated(selectedRef.projectId, selectedRef.owner, selectedRef.repo, detail.number)}
          />
        ) : null}
      </section>
    </main>
  )
}

function CreateIssuePane({
  projectId,
  ownerRepo,
  meta,
  onCancel,
  onCreated,
}: {
  readonly projectId: string
  readonly ownerRepo: { readonly owner: string; readonly repo: string } | undefined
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
    <>
      <div className="reviews-bar">
        <span className="issues-bar-title">New issue</span>
        {ownerRepo !== undefined && (
          <span className="workflows-project-badge">
            {ownerRepo.owner}/{ownerRepo.repo}
          </span>
        )}
      </div>
      <div className="reviews-body">
        <div className="reviews-summary is-single">
          <form
            className="reviews-main issues-form-card issues-form-single"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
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
                rows={10}
                placeholder="Context, expected behavior, and reproduction steps"
                value={body}
                onChange={(event) => setBody(event.target.value)}
              />
            </label>
            {meta !== undefined && meta.labels.length > 0 && (
              <div className="field">
                <span className="field-label">Labels</span>
                <div className="issues-labels">
                  {meta.labels.map((label) => {
                    const checked = selectedLabels.includes(label.name)
                    return (
                      <button
                        key={label.name}
                        type="button"
                        className={cx("issues-label-chip", checked && "is-active")}
                        onClick={() => setSelectedLabels(toggle(selectedLabels, label.name))}
                      >
                        <Tag size={12} aria-hidden="true" /> {label.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
            <label className="field">
              <span className="field-label">Additional labels (comma-separated)</span>
              <input
                className="input"
                placeholder="bug, ui"
                value={labelsText}
                onChange={(event) => setLabelsText(event.target.value)}
              />
            </label>
            {meta !== undefined && meta.assignees.length > 0 && (
              <div className="field">
                <span className="field-label">Assignees</span>
                <ul className="reviews-people issues-assignees-list">
                  {meta.assignees.map((login) => (
                    <li key={login}>
                      <label className="issues-assignee-option">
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
              </div>
            )}
            <div className="issues-form-footer">
              <Button type="button" onClick={onCancel} disabled={submitting}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={submitting}>
                Create issue
              </Button>
            </div>
          </form>
        </div>
      </div>
    </>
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
  readonly projectId?: string
  readonly ownerRepo: { readonly owner: string; readonly repo: string } | undefined
  readonly issue: IssueEntry
  readonly meta: IssueMeta | undefined
  readonly now: number
  readonly onUpdated: () => Promise<void>
}) {
  const isLocal = projectId !== undefined
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState(issue.title)
  const [editBody, setEditBody] = useState(issue.body ?? "")
  const [commentBody, setCommentBody] = useState("")
  const [closeReason, setCloseReason] = useState<"completed" | "not planned">("completed")
  const [busy, setBusy] = useState<"save" | "comment" | "state" | "worktree" | undefined>()
  const [mutatingLabels, setMutatingLabels] = useState<ReadonlySet<string>>(() => new Set())
  const [mutatingAssignees, setMutatingAssignees] = useState<ReadonlySet<string>>(() => new Set())

  useEffect(() => {
    setEditing(false)
    setEditTitle(issue.title)
    setEditBody(issue.body ?? "")
    setCommentBody("")
  }, [issue.number, issue.title, issue.body])

  const state = issue.state ?? "open"

  const saveEdit = async (): Promise<void> => {
    if (projectId === undefined) return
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
    if (projectId === undefined || mutatingLabels.has(label)) return
    setMutatingLabels((prev) => new Set(prev).add(label))
    const has = issue.labels.includes(label)
    try {
      await editIssue(projectId, {
        number: issue.number,
        ...(has ? { removeLabels: [label] } : { addLabels: [label] }),
      })
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setMutatingLabels((prev) => {
        const next = new Set(prev)
        next.delete(label)
        return next
      })
    }
  }

  const toggleAssignee = async (login: string): Promise<void> => {
    if (projectId === undefined || mutatingAssignees.has(login)) return
    setMutatingAssignees((prev) => new Set(prev).add(login))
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
    } finally {
      setMutatingAssignees((prev) => {
        const next = new Set(prev)
        next.delete(login)
        return next
      })
    }
  }

  const postComment = async (): Promise<void> => {
    if (projectId === undefined) return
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

  const toggleState = async (reason?: "completed" | "not planned"): Promise<void> => {
    if (projectId === undefined) return
    setBusy("state")
    try {
      const next = state === "open" ? "closed" : "open"
      await setIssueState(projectId, issue.number, next, next === "closed" ? (reason ?? closeReason) : undefined)
      toast("success", next === "closed" ? `Closed issue #${issue.number}` : `Reopened issue #${issue.number}`)
      await onUpdated()
    } catch (caught) {
      toast("error", toHostError(caught).message)
    } finally {
      setBusy(undefined)
    }
  }

  const startWorktree = async (): Promise<void> => {
    if (projectId === undefined) return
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

  const labelMenuItems: MenuEntry[] = (meta?.labels ?? []).map((label) => {
    const active = issue.labels.includes(label.name)
    return {
      id: `label:${label.name}`,
      label: label.name,
      ...(active ? { hint: <Check size={14} /> } : {}),
      onSelect: () => void toggleLabel(label.name),
    }
  })

  const assigneeMenuItems: MenuEntry[] = (meta?.assignees ?? []).map((login) => {
    const active = (issue.assignees ?? []).includes(login)
    return {
      id: `assignee:${login}`,
      label: login,
      ...(active ? { hint: <Check size={14} /> } : {}),
      onSelect: () => void toggleAssignee(login),
    }
  })

  const moreMenuItems: MenuEntry[] = [
    ...(isLocal
      ? [{
          id: "edit",
          label: editing ? "Cancel edit" : "Edit issue",
          icon: <Pencil size={14} />,
          onSelect: () => setEditing(!editing),
        }]
      : []),
    ...(issue.url !== undefined
      ? [{
          id: "github",
          label: "Open on GitHub",
          icon: <ExternalLink size={14} />,
          onSelect: () => issue.url !== undefined && void openUrl(issue.url),
        }]
      : []),
    ...(isLocal && state === "open"
      ? [{
          id: "not-planned",
          label: "Close as not planned",
          icon: <CircleX size={14} />,
          onSelect: () => {
            setCloseReason("not planned")
            void toggleState("not planned")
          },
        }]
      : []),
    ...(isLocal
      ? [
          { id: "auto-heading", heading: "Automate" },
          {
            id: "bot",
            label: "Create a bot…",
            icon: <Bot size={14} />,
            onSelect: () => set({ view: { kind: "bots", projectId, botTemplate: "issue-triager" } }),
          },
          {
            id: "workflow",
            label: "Open Workflows…",
            icon: <Workflow size={14} />,
            onSelect: () => set({ view: { kind: "workflows", projectId } }),
          },
        ]
      : []),
  ]

  return (
    <>
      <div className="reviews-bar issues-bar">
        <div className="issues-bar-id">
          <span className={cx("issues-bar-status", state === "closed" ? "tone-purple" : "tone-green")}>
            {state === "closed" ? <CircleCheck size={12} aria-hidden="true" /> : <CircleDot size={12} aria-hidden="true" />}
            <span>{state === "closed" ? "Closed" : "Open"}</span>
          </span>
          {issue.url !== undefined ? (
            <button
              type="button"
              className="issues-bar-link"
              title="Open issue on GitHub"
              onClick={() => issue.url !== undefined && void openUrl(issue.url)}
            >
              {ownerRepo !== undefined && (
                <>
                  <span className="issues-bar-repo">{ownerRepo.owner}/{ownerRepo.repo}</span>
                  <span className="issues-bar-sep" aria-hidden="true">/</span>
                </>
              )}
              <span className="issues-bar-num">#{issue.number}</span>
              <ExternalLink size={12} className="issues-bar-ext" aria-hidden="true" />
            </button>
          ) : (
            <span className="issues-bar-link is-static">
              {ownerRepo !== undefined && (
                <>
                  <span className="issues-bar-repo">{ownerRepo.owner}/{ownerRepo.repo}</span>
                  <span className="issues-bar-sep" aria-hidden="true">/</span>
                </>
              )}
              <span className="issues-bar-num">#{issue.number}</span>
            </span>
          )}
        </div>
        <span className="reviews-bar-spacer" />
        <div className="issues-bar-actions">
          {isLocal ? (
            <>
              {state === "open" ? (
                <Button
                  size="sm"
                  icon={<CircleCheck size={13} />}
                  loading={busy === "state"}
                  onClick={() => void toggleState("completed")}
                >
                  Close
                </Button>
              ) : (
                <Button
                  size="sm"
                  icon={<CircleDot size={13} />}
                  loading={busy === "state"}
                  onClick={() => void toggleState()}
                >
                  Reopen
                </Button>
              )}
              <Button
                size="sm"
                variant="primary"
                icon={<GitBranch size={13} />}
                loading={busy === "worktree"}
                onClick={() => void startWorktree()}
              >
                Start worktree
              </Button>
            </>
          ) : issue.url !== undefined ? (
            <Button
              size="sm"
              variant="primary"
              icon={<ExternalLink size={13} />}
              onClick={() => issue.url !== undefined && void openUrl(issue.url)}
            >
              Open on GitHub
            </Button>
          ) : null}
          {moreMenuItems.length > 0 && (
            <Menu
              align="end"
              width={220}
              items={moreMenuItems}
              trigger={({ toggle, ref }) => (
                <IconButton ref={ref} label="More actions" size="sm" disabled={busy !== undefined} onClick={toggle}>
                  <MoreHorizontal size={15} />
                </IconButton>
              )}
            />
          )}
        </div>
      </div>

      <div className="reviews-body">
        <div className="reviews-summary is-single">
          <div className="issues-single-stack">
            {editing ? (
              <div className="issues-form issues-form-card">
                <input
                  className="input"
                  maxLength={256}
                  aria-label="Edit issue title"
                  value={editTitle}
                  onChange={(event) => setEditTitle(event.target.value)}
                />
                <textarea
                  className="textarea"
                  rows={16}
                  aria-label="Edit issue description"
                  value={editBody}
                  onChange={(event) => setEditBody(event.target.value)}
                />
              </div>
            ) : (
              <section className="issues-section-card issues-head-card">
                <h1 className="reviews-heading">{issue.title}</h1>
                <div className="reviews-byline">
                  <span className="reviews-byline-author">{issue.author ?? "Someone"}</span>
                  {issue.updatedAt !== undefined && <span>updated {timeAgo(issue.updatedAt, now)}</span>}
                  {issue.closedAt !== undefined && <span>closed {timeAgo(issue.closedAt, now)}</span>}
                </div>
              </section>
            )}

            <section className="issues-section-card issues-meta-card" aria-label="Issue metadata">
              <div className="issues-meta-group">
                <div className="issues-meta-label">
                  <span>Labels</span>
                  {editing && labelMenuItems.length > 0 && (
                    <Menu
                      align="end"
                      width={220}
                      items={labelMenuItems}
                      trigger={({ toggle, ref }) => (
                        <IconButton ref={ref} label="Edit labels" size="sm" onClick={toggle}>
                          <Plus size={12} />
                        </IconButton>
                      )}
                    />
                  )}
                </div>
                {issue.labels.length === 0 ? (
                  <span className="muted issues-meta-empty">None</span>
                ) : (
                  <div className="issues-labels">
                    {issue.labels.map((label) => {
                      const pending = mutatingLabels.has(label)
                      const canRemove = editing && meta !== undefined
                      return canRemove ? (
                        <button
                          key={label}
                          type="button"
                          disabled={pending}
                          className="issues-label-chip is-active"
                          title="Remove label"
                          onClick={() => void toggleLabel(label)}
                        >
                          {pending ? <Spinner size={11} /> : <Tag size={11} aria-hidden="true" />}
                          <span>{label}</span>
                          <X size={11} aria-hidden="true" />
                        </button>
                      ) : (
                        <span key={label} className="issues-label-chip is-active is-static">
                          <Tag size={11} aria-hidden="true" />
                          <span>{label}</span>
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="issues-meta-group">
                <div className="issues-meta-label">
                  <span>Assignees</span>
                  {editing && assigneeMenuItems.length > 0 && (
                    <Menu
                      align="end"
                      width={220}
                      items={assigneeMenuItems}
                      trigger={({ toggle, ref }) => (
                        <IconButton ref={ref} label="Edit assignees" size="sm" onClick={toggle}>
                          <Plus size={12} />
                        </IconButton>
                      )}
                    />
                  )}
                </div>
                {(issue.assignees ?? []).length === 0 ? (
                  <span className="muted issues-meta-empty">Unassigned</span>
                ) : (
                  <div className="issues-labels">
                    {(issue.assignees ?? []).map((login) => {
                      const pending = mutatingAssignees.has(login)
                      const canRemove = editing && meta !== undefined
                      return canRemove ? (
                        <button
                          key={login}
                          type="button"
                          disabled={pending}
                          className="issues-label-chip"
                          title={`Remove ${login}`}
                          onClick={() => void toggleAssignee(login)}
                        >
                          {pending ? <Spinner size={11} /> : <User size={11} aria-hidden="true" />}
                          <span>{login}</span>
                          <X size={11} aria-hidden="true" />
                        </button>
                      ) : (
                        <span key={login} className="issues-label-chip is-static">
                          <User size={11} aria-hidden="true" />
                          <span>{login}</span>
                        </span>
                      )
                    })}
                  </div>
                )}
              </div>
            </section>

            {editing && (
              <div className="issues-edit-actions">
                <Button size="sm" onClick={() => setEditing(false)} disabled={busy === "save"}>
                  Cancel
                </Button>
                <Button size="sm" variant="primary" loading={busy === "save"} onClick={() => void saveEdit()}>
                  Save changes
                </Button>
              </div>
            )}

            {!editing && (
              <section className="issues-section-card issues-body-card">
                <h2 className="issues-section-heading">Description</h2>
                <div className="reviews-description">
                  {issue.body === undefined || issue.body.trim().length === 0 ? (
                    <p className="muted">No description provided.</p>
                  ) : (
                    <Markdown text={issue.body} />
                  )}
                </div>
              </section>
            )}

            {!editing && (
              <section className="issues-section-card issues-comments-card">
                <h2 className="issues-section-heading">
                  <span>Comments</span>
                  {(issue.comments?.length ?? 0) > 0 && <span className="reviews-section-count">{issue.comments?.length}</span>}
                </h2>
                {(issue.comments ?? []).length === 0 ? (
                  <p className="muted">No comments yet.</p>
                ) : (
                  <div className="issues-comment-list">
                    {(issue.comments ?? []).map((comment, index) => (
                      <div key={`${comment.createdAt ?? index}-${index}`} className="issues-comment-card">
                        <div className="issues-comment-head">
                          <span className="issues-comment-author">{comment.author ?? "Someone"}</span>
                          {comment.createdAt !== undefined && <span className="issues-comment-time">{timeAgo(comment.createdAt, now)}</span>}
                        </div>
                        <div className="issues-comment-body">
                          <Markdown text={comment.body} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                <form
                  className="issues-comment-composer"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void postComment()
                  }}
                >
                  <textarea
                    className="issues-composer-input"
                    rows={3}
                    placeholder="Write a comment…"
                    aria-label="New comment"
                    value={commentBody}
                    onChange={(event) => setCommentBody(event.target.value)}
                    onKeyDown={(event) => {
                      if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && commentBody.trim().length > 0 && busy !== "comment") {
                        event.preventDefault()
                        void postComment()
                      }
                    }}
                  />
                  <div className="issues-composer-foot">
                    <span className="issues-composer-hint">{shortcut("mod+enter")} to comment</span>
                    <Button
                      type="submit"
                      size="sm"
                      variant="primary"
                      loading={busy === "comment"}
                      disabled={commentBody.trim().length === 0}
                    >
                      Comment
                    </Button>
                  </div>
                </form>
              </section>
            )}
          </div>
        </div>
      </div>
    </>
  )
}

import { useVirtualizer } from "@tanstack/react-virtual"
import { Check, ChevronDown, ChevronRight, ChevronsUpDown, CircleCheck, CircleDashed, CircleX, ExternalLink, FolderGit2, GitBranch, GitMerge, GitPullRequest, LoaderCircle, MessagesSquare, RefreshCw, ScanSearch, Search, User, Users, X } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { openUrl } from "../../app/actions"
import {
  checksBadge,
  connectGitHub,
  feedbackAddressAction,
  fileGroups,
  loadReviewThreads,
  loadReviews,
  loadTeams,
  mergeLine,
  parsePullRequestLink,
  refreshReviews,
  REVIEW_GROUPS,
  REVIEWS_POLL_MS,
  reviewBadge,
  reviewFeedbackIsStale,
  reviewKey,
  reviewThreadsOf,
  selectReview,
  setReviewQuery,
  setReviewTab,
  setReviewTeam,
  threadForPullRequest,
  clearDraftReview,
  draftReviewKey,
  isDraftReviewStale,
  markDraftFinding,
  toggleViewed,
  useDraftReviews,
  useReviews,
  viewedKey,
  type ReviewGroup,
  type ReviewRef,
  type Tone,
} from "../../app/reviews"
import { send } from "../../app/engines"
import { openThread, useApp } from "../../app/store"
import { relativeTime, timeAgo } from "../../lib/format"
import type { Project } from "../../app/persist"
import type { ReviewDetail, ReviewEntry } from "../../protocol/schemas"
import { Button, CopyButton, cx, EmptyState, IconButton, Menu, ProjectBadge, Select, Spinner, Tabs, useTicker, type MenuEntry } from "../common"
import { patchHeight, patchShape, PatchView, type PatchShape } from "../diff/DiffView"
import { Markdown } from "../thread/Markdown"
import { useListOffset } from "../virtual"
import { MergeDialog, ReviewDialog, ReviewFindings } from "./ReviewActions"

/**
 * Reviews: the person's pull requests across every repository, Codex style, read
 * through their own `gh` on the app-wide engine. Only a confirmed post or merge writes to GitHub.
 */

export function ReviewsView({ switcher }: { readonly switcher?: ReactNode } = {}) {
  const connection = useReviews((state) => state.connection)

  useEffect(() => {
    void loadReviews()
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void refreshReviews()
    }, REVIEWS_POLL_MS)
    return () => clearInterval(timer)
  }, [])

  return (
    <main className="reviews" aria-label={switcher !== undefined ? "GitHub" : "Reviews"}>
      <ReviewList switcher={switcher} />
      <section className="reviews-detail">
        <div className="reviews-detail-top" data-tauri-drag-region />
        {connection.state === "ready" ? <Detail /> : <Connect />}
      </section>
    </main>
  )
}

function entryMatchesProject(entry: ReviewEntry, project: Project): boolean {
  const full = `${entry.owner}/${entry.repo}`.toLowerCase()
  const connected = project.connectedTo
  if (connected?.path !== undefined && connected.path.toLowerCase() === full) return true
  if (connected?.upstream !== undefined && connected.upstream.toLowerCase() === full) return true
  return entry.repo.toLowerCase() === project.name.toLowerCase()
}

interface RepoFilter {
  readonly label: string
  readonly match: (entry: ReviewEntry) => boolean
}

function ReviewList({ switcher }: { readonly switcher?: ReactNode }) {
  const connection = useReviews((state) => state.connection)
  const query = useReviews((state) => state.query)
  const readAt = useReviews((state) => state.readAt)
  const groups = useReviews((state) => state.groups)
  const projects = useApp((state) => state.projects)
  const gitProjects = useMemo(() => projects.filter((project) => project.git), [projects])
  const extraRepos = useMemo(() => {
    const seen = new Map<string, string>()
    for (const def of REVIEW_GROUPS) {
      for (const entry of groups[def.id].entries) {
        if (gitProjects.some((project) => entryMatchesProject(entry, project))) continue
        const full = `${entry.owner}/${entry.repo}`
        const key = full.toLowerCase()
        if (!seen.has(key)) seen.set(key, full)
      }
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b))
  }, [groups, gitProjects])
  const [projectFilterId, setProjectFilterId] = useState<string>("all")
  const [groupFilter, setGroupFilter] = useState<"all" | ReviewGroup>("all")
  const repoFilter = useMemo<RepoFilter | undefined>(() => {
    if (projectFilterId === "all") return undefined
    if (projectFilterId.startsWith("repo:")) {
      const full = projectFilterId.slice(5)
      const target = full.toLowerCase()
      return { label: full, match: (entry) => `${entry.owner}/${entry.repo}`.toLowerCase() === target }
    }
    const project = gitProjects.find((item) => item.id === projectFilterId)
    return project === undefined ? undefined : { label: project.name, match: (entry) => entryMatchesProject(entry, project) }
  }, [gitProjects, projectFilterId])
  const now = useTicker(true, 30_000)
  const [busy, setBusy] = useState(false)
  const [hideDrafts, setHideDrafts] = useState(false)
  const link = parsePullRequestLink(query)

  const refresh = (): void => {
    setBusy(true)
    void refreshReviews().finally(() => setBusy(false))
  }
  const submit = (): void => {
    if (link !== undefined) {
      selectReview(link)
      setReviewQuery("")
      return
    }
    void loadReviews()
  }

  const selected = useReviews((state) => state.selected)
  const visibleEntries = useMemo(() => {
    const activeGroups = REVIEW_GROUPS.filter((group) => groupFilter === "all" || group.id === groupFilter)
    const seen = new Set<string>()
    const merged: ReviewEntry[] = []
    for (const def of activeGroups) {
      for (const entry of groups[def.id].entries) {
        if (hideDrafts && entry.draft) continue
        if (repoFilter !== undefined && !repoFilter.match(entry)) continue
        const key = reviewKey(entry)
        if (seen.has(key)) continue
        seen.add(key)
        merged.push(entry)
      }
    }
    return merged.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
  }, [groups, groupFilter, repoFilter, hideDrafts])
  const activeGroupStates = REVIEW_GROUPS.filter((group) => groupFilter === "all" || group.id === groupFilter).map((def) => groups[def.id])
  const anyLoading = activeGroupStates.some((group) => group.state === "loading")
  const firstError = activeGroupStates.find((group) => group.state === "error")?.message
  const hasMore = repoFilter === undefined && activeGroupStates.some((group) => group.state === "ready" && group.total > group.entries.length)
  const emptyText =
    repoFilter !== undefined
      ? `No pull requests in ${repoFilter.label}`
      : groupFilter === "all"
        ? "No open pull requests"
        : (REVIEW_GROUPS.find((group) => group.id === groupFilter)?.empty ?? "No pull requests")

  return (
    <aside className="reviews-list" aria-label="Pull requests">
      <div className="reviews-list-top" data-tauri-drag-region>
        <span className="reviews-title">{switcher !== undefined ? "GitHub" : "Reviews"}</span>
        <IconButton label="Read again" size="sm" disabled={busy || connection.state !== "ready"} onClick={refresh}>
          {busy ? <Spinner size={14} /> : <RefreshCw size={14} />}
        </IconButton>
      </div>
      {switcher}
      {(gitProjects.length > 0 || extraRepos.length > 0) && (() => {
        const selectedProject = gitProjects.find((project) => project.id === projectFilterId)
        return (
        <label className="agents-project-row" title="Filter pull requests by repository">
          {selectedProject !== undefined ? <ProjectBadge id={selectedProject.id} name={selectedProject.name} size="sm" /> : <FolderGit2 size={14} aria-hidden />}
          <Select plain className="agents-project-select" label="Repository" value={projectFilterId} onChange={setProjectFilterId}>
            <option value="all">All repositories</option>
            {gitProjects.map((project) => (
              <option key={project.id} value={project.id}>
                {project.connectedTo?.path !== undefined ? `${project.name} · ${project.connectedTo.path}` : project.name}
              </option>
            ))}
            {extraRepos.map((full) => (
              <option key={`repo:${full}`} value={`repo:${full}`}>
                {full}
              </option>
            ))}
          </Select>
          <ChevronsUpDown size={12} className="agents-project-chevron" aria-hidden />
        </label>
        )
      })()}
      <form
        className="reviews-search"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Search size={14} aria-hidden="true" />
        <input
          value={query}
          maxLength={200}
          placeholder="Search, or paste a PR link"
          aria-label="Search pull requests, or paste a pull request link"
          disabled={connection.state !== "ready"}
          onChange={(event) => setReviewQuery(event.target.value)}
        />
        {link !== undefined && <span className="reviews-search-hint">Enter opens #{link.number}</span>}
        {query.length > 0 && (
          <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setReviewQuery("")}>
            <X size={12} />
          </button>
        )}
      </form>
      {connection.state === "ready" && (
        <div className="github-filter-bar">
          <div className="github-filter-pills" role="group" aria-label="Pull request group">
            {(
              [
                { value: "all", label: "All" },
                { value: "review-requested", label: "Review" },
                { value: "authored", label: "Mine" },
                { value: "team", label: "Team" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                className={cx("issues-state-pill", groupFilter === opt.value && "is-active")}
                aria-pressed={groupFilter === opt.value}
                onClick={() => setGroupFilter(opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
          {groupFilter === "team" && <TeamFilter />}
          <label className="reviews-viewed" title="Hide draft pull requests">
            <input type="checkbox" checked={hideDrafts} onChange={(event) => setHideDrafts(event.target.checked)} />
            No drafts
          </label>
        </div>
      )}
      <div className="reviews-groups">
        {connection.state === "checking" ? (
          <div className="reviews-note">
            <Spinner size={12} /> Checking GitHub…
          </div>
        ) : connection.state !== "ready" ? (
          <div className="reviews-note">Connect GitHub to see your pull requests here.</div>
        ) : firstError !== undefined && visibleEntries.length === 0 ? (
          <div className="reviews-note is-error">{firstError}</div>
        ) : anyLoading && visibleEntries.length === 0 ? (
          <div className="reviews-note">
            <Spinner size={12} /> Reading pull requests…
          </div>
        ) : visibleEntries.length === 0 ? (
          <div className="reviews-note">{emptyText}</div>
        ) : (
          <ul className="reviews-rows">
            {visibleEntries.map((entry) => (
              <Row
                key={reviewKey(entry)}
                entry={entry}
                showRepo={projectFilterId === "all"}
                active={selected !== undefined && reviewKey(selected) === reviewKey(entry)}
                now={now}
              />
            ))}
            {hasMore && <li className="reviews-more">More on GitHub; search to narrow</li>}
          </ul>
        )}
      </div>
      {connection.state === "ready" && (
        <div className="reviews-foot">
          {readAt === undefined ? "Reading…" : `Read ${timeAgo(readAt, now)} · again every minute while open`}
        </div>
      )}
    </aside>
  )
}

function Row({ entry, showRepo, active, now }: { readonly entry: ReviewEntry; readonly showRepo: boolean; readonly active: boolean; readonly now: number }) {
  const checks = checksBadge(entry.checks)
  const review = reviewBadge(entry)
  return (
    <li>
      <button type="button" className={cx("reviews-row", active && "is-active")} aria-current={active ? "true" : undefined} onClick={() => selectReview(entry)}>
        <span className="reviews-row-title">{entry.title ?? `Pull request #${String(entry.number)}`}</span>
        <span className="reviews-row-meta">
          <span className="reviews-row-meta-main">
            {checks !== undefined && <ChecksIcon state={entry.checks} label={checks.text} />}
            {review !== undefined && <Badge tone={review.tone}>{review.text}</Badge>}
            <span className="reviews-meta-id">{showRepo ? `${entry.repo} #${entry.number}` : `#${entry.number}`}</span>
            {entry.author !== undefined && (
              <span className="reviews-meta-item">
                <User size={11} aria-hidden="true" />
                <span>{entry.author}</span>
              </span>
            )}
          </span>
          <span className="reviews-row-meta-end">
            {entry.updatedAt !== undefined && <span className="reviews-meta-time">{relativeTime(entry.updatedAt, now)}</span>}
          </span>
        </span>
      </button>
    </li>
  )
}

function TeamFilter() {
  const teams = useReviews((state) => state.teams)
  const team = useReviews((state) => state.team)
  const items: MenuEntry[] =
    teams === "scope-missing"
      ? [{ heading: "Listing teams needs the read:org scope: run gh auth refresh -s read:org", id: "scope" }]
      : teams === undefined
        ? [{ heading: "Reading your teams…", id: "loading" }]
        : [
            { id: "all", label: "All my teams", ...(team === undefined ? { hint: <Check size={14} /> } : {}), onSelect: () => setReviewTeam(undefined) },
            ...teams.map((item) => ({ id: `${item.org}/${item.slug}`, label: `${item.org}/${item.slug}`, ...(team?.org === item.org && team.slug === item.slug ? { hint: <Check size={14} /> } : {}), onSelect: () => setReviewTeam(item) })),
          ]
  return (
    <Menu
      align="end"
      width={260}
      items={items}
      trigger={({ open, toggle, ref }) => (
        <IconButton
          ref={ref}
          label={team === undefined ? "Filter by team" : `Team ${team.org}/${team.slug}`}
          size="sm"
          active={open || team !== undefined}
          onClick={() => {
            void loadTeams()
            toggle()
          }}
        >
          <Users size={12} />
        </IconButton>
      )}
    />
  )
}

function Connect() {
  const connection = useReviews((state) => state.connection)
  const steps: readonly { readonly done: boolean; readonly title: string; readonly body: ReactNode }[] = [
    { done: connection.state !== "gh-missing", title: "GitHub CLI installed", body: connection.state === "gh-missing" ? <>Install it with <code>brew install gh</code>, then check again.</> : <>Found <code>gh</code> on this computer.</> },
    {
      done: connection.state === "not-connected",
      title: "Sign in to the GitHub CLI",
      body: (
        <>
          Runrail reads pull requests with your own <code>gh</code> sign-in and keeps no GitHub token.
          {connection.state === "signed-out" && (
            <span className="reviews-command">
              <code>gh auth login</code>
              <CopyButton text="gh auth login" label="Copy the command" />
            </span>
          )}
        </>
      ),
    },
    { done: false, title: "Use it for pull requests on github.com", body: "Applies to every project on github.com, as the switch in Settings → Projects & Git does." },
  ]
  if (connection.state === "unavailable")
    return (
      <div className="reviews-connect">
        <EmptyState icon={<GitPullRequest size={20} />} title="This engine cannot read the inbox">
          The engine running here is older than this screen. Update Runrail, then open Reviews again.
        </EmptyState>
      </div>
    )
  const next = steps.findIndex((step) => !step.done)
  return (
    <div className="reviews-connect">
      <section className="reviews-connect-card" aria-labelledby="reviews-connect-title">
        <div className="reviews-connect-hero">
          <span className="reviews-connect-mark" aria-hidden="true">
            <GitPullRequest size={20} />
          </span>
          <h1 id="reviews-connect-title">See your pull requests in Runrail</h1>
          <p>Reviews lists the pull requests you opened, the ones waiting on your review, and your teams', across every repository your GitHub account can see.</p>
        </div>
        {connection.state === "error" && <p className="reviews-note is-error">{connection.message}</p>}
        <ol className="reviews-steps">
          {steps.map((step, index) => (
            <li key={step.title} className={cx("reviews-step", step.done && "is-done", index === next && "is-next")}>
              <span className="reviews-step-icon" aria-hidden="true">
                {step.done ? <Check size={14} /> : index + 1}
              </span>
              <span className="reviews-step-text">
                <span className="reviews-step-title">
                  {step.title}
                  <span className="sr-only">{step.done ? ", done" : ", to do"}</span>
                </span>
                <span className="reviews-step-body">{step.body}</span>
              </span>
              <span className="reviews-step-state" aria-hidden="true">
                {step.done ? "Done" : index === next ? "Next" : ""}
              </span>
            </li>
          ))}
        </ol>
        <div className="reviews-connect-actions">
          {connection.state === "not-connected" ? (
            <Button variant="primary" icon={<GitPullRequest size={14} />} onClick={() => void connectGitHub()}>
              Connect github.com
            </Button>
          ) : (
            <Button icon={<RefreshCw size={14} />} loading={connection.state === "checking"} onClick={() => void loadReviews()}>
              Check again
            </Button>
          )}
        </div>
      </section>
      <p className="reviews-connect-foot">GitLab and Bitbucket are not supported yet.</p>
    </div>
  )
}

function Detail() {
  const selected = useReviews((state) => state.selected)
  const state = useReviews((value) => (value.selected === undefined ? undefined : value.details[reviewKey(value.selected)]))
  const tab = useReviews((value) => value.tab)
  const [dialog, setDialog] = useState<"review" | "merge">()
  const [focusFile, setFocusFile] = useState<string>()
  if (selected === undefined)
    return (
      <div className="reviews-empty">
        <EmptyState icon={<GitPullRequest size={20} />} title="Pick a pull request">
          Open one from the list, or paste its link in the search box.
        </EmptyState>
      </div>
    )
  const detail = state?.detail
  if (detail === undefined)
    return (
      <div className="reviews-empty">
        {state?.state === "error" ? (
          <EmptyState icon={<CircleX size={20} />} title="Could not read this pull request" actions={<Button size="sm" onClick={() => selectReview(selected)}>Try again</Button>}>
            {state.message}
          </EmptyState>
        ) : (
          <div className="pane-loading" role="status">
            <Spinner size={12} /> Reading {selected.owner}/{selected.repo} #{selected.number}…
          </div>
        )}
      </div>
    )
  return (
    <>
      <div className="reviews-bar">
        <Tabs
          label="Pull request"
          value={tab}
          onChange={setReviewTab}
          options={[
            { value: "summary", label: "Summary" },
            { value: "changes", label: <>Changes <span className="reviews-add">+{detail.additions}</span> <span className="reviews-del">−{detail.deletions}</span></> },
          ]}
        />
        <span className="reviews-bar-spacer" />
        {state?.state === "error" && <span className="reviews-note is-error">Could not read it again: {state.message}</span>}
        {detail.url !== undefined && (
          <IconButton label="Open on GitHub" size="sm" onClick={() => detail.url !== undefined && void openUrl(detail.url)}>
            <ExternalLink size={14} />
          </IconButton>
        )}
        {detail.state === "open" && mayMerge(detail) && (
          <Button size="sm" icon={<GitMerge size={14} />} disabled={detail.draft} title={detail.draft ? "A draft cannot be merged" : undefined} onClick={() => setDialog("merge")}>
            Merge…
          </Button>
        )}
        {detail.state === "open" && (
          <Button size="sm" variant="primary" icon={<ScanSearch size={14} />} onClick={() => setDialog("review")}>
            Review with…
          </Button>
        )}
      </div>
      <div className="reviews-body">
        {tab === "summary" ? (
          <Summary
            detail={detail}
            refOf={selected}
            onOpenFile={(path) => {
              setFocusFile(path)
              setReviewTab("changes")
            }}
          />
        ) : (
          <Changes detail={detail} refOf={selected} focusFile={focusFile} />
        )}
      </div>
      {dialog === "review" && <ReviewDialog detail={detail} refOf={selected} onClose={() => setDialog(undefined)} />}
      {dialog === "merge" && <MergeDialog detail={detail} refOf={selected} onClose={() => setDialog(undefined)} />}
    </>
  )
}

/** GitHub decides; this only hides Merge from a sign-in that can only read. */
function mayMerge(detail: ReviewDetail): boolean {
  return detail.permission === undefined || ["write", "maintain", "admin"].includes(detail.permission)
}

function Summary({ detail, refOf, onOpenFile }: { readonly detail: ReviewDetail; readonly refOf: ReviewRef; readonly onOpenFile: (path: string) => void }) {
  const now = useTicker(true, 60_000)
  const threads = useApp((state) => state.threads)
  const thread = useMemo(() => threadForPullRequest(threads, detail.url), [threads, detail.url])
  const reviews = useMemo(() => reviewThreadsOf(threads, refOf), [threads, refOf])
  const merge = mergeLine(detail)
  const checks = detail.checks
  const total = checks.passed + checks.failed + checks.pending + checks.skipped
  return (
    <div className="reviews-summary is-single">
      <div className="issues-single-stack">
        <section className="issues-section-card issues-head-card">
          <div className="reviews-kicker">
            <Badge tone={detail.state === "merged" ? "purple" : detail.state === "closed" ? "gray" : detail.draft ? "gray" : "green"}>
              {detail.state === "open" ? (detail.draft ? "Draft" : "Open") : detail.state === "merged" ? "Merged" : "Closed"}
            </Badge>
            <span className="reviews-meta-id">
              {detail.owner}/{detail.repo} #{detail.number}
            </span>
          </div>
          <h1 className="reviews-heading">{detail.title ?? `Pull request #${String(detail.number)}`}</h1>
          <div className="reviews-byline">
            <span className="reviews-byline-author">{detail.author ?? "Someone"}</span>
            {detail.createdAt !== undefined && <span>opened {timeAgo(detail.createdAt, now)}</span>}
            {detail.head !== undefined && detail.base !== undefined && (
              <span className="reviews-branch-pill">
                <GitBranch size={11} aria-hidden="true" />
                <code>{detail.headRepository === undefined ? detail.head : `${detail.headRepository}:${detail.head}`}</code>
                <span className="reviews-branch-arrow" aria-hidden="true">→</span>
                <code>{detail.base}</code>
              </span>
            )}
          </div>
        </section>

        <section className="issues-section-card issues-meta-card" aria-label="Pull request status">
          <div className="issues-meta-group">
            <h2 className="issues-section-heading">Merge status</h2>
            <p className={cx("reviews-line", `tone-${merge.tone}`)}>{merge.text}</p>
          </div>
          <div className="issues-meta-group">
            <h2 className="issues-section-heading">Reviewers</h2>
            {detail.reviews.length === 0 && detail.requested.length === 0 ? (
              <span className="muted issues-meta-empty">No reviewers yet</span>
            ) : (
              <ul className="reviews-people">
                {detail.reviews.map((review, index) => (
                  <li key={`r-${String(index)}`}>
                    <span>{review.author ?? "Someone"}</span>
                    <Badge tone={review.state === "approved" ? "green" : review.state === "changes-requested" ? "red" : "gray"}>
                      {review.state === "approved" ? "Approved" : review.state === "changes-requested" ? "Changes" : review.state === "commented" ? "Commented" : review.state === "dismissed" ? "Dismissed" : "Pending"}
                    </Badge>
                  </li>
                ))}
                {detail.requested.map((request) => (
                  <li key={request.kind === "user" ? request.login : `${request.org}/${request.slug}`}>
                    <span>{request.kind === "user" ? request.login : `${request.org}/${request.slug}`}</span>
                    <Badge tone="amber">Requested</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>

        <ReviewFindings detail={detail} refOf={refOf} onOpenFile={onOpenFile} />
        <DraftReviewFindings detail={detail} refOf={refOf} onOpenFile={onOpenFile} />

        <section className="issues-section-card issues-body-card">
          <h2 className="issues-section-heading">Description</h2>
          <div className="reviews-description">
            {detail.body.trim().length === 0 ? <p className="muted">No description provided.</p> : <Markdown text={detail.body} />}
            {detail.bodyTruncated && <p className="setting-hint">The description is longer than this; the rest is on GitHub.</p>}
          </div>
        </section>

        <section className="issues-section-card">
          <h2 className="issues-section-heading">
            <span>Checks</span>
            {total > 0 && <span className="reviews-section-count">{checks.passed + checks.skipped}/{total}</span>}
          </h2>
          {total === 0 ? (
            <p className="muted issues-meta-empty">No checks on head commit</p>
          ) : (
            <ul className="reviews-checks">
              {checks.items.map((item, index) => (
                <li key={`${item.name}-${String(index)}`}>
                  <ChecksIcon state={item.state === "skipped" ? "none" : item.state} label={item.state} />
                  {item.url === undefined ? (
                    <span title={item.name}>{item.name}</span>
                  ) : (
                    <button type="button" className="link-button" title={item.name} onClick={() => item.url !== undefined && void openUrl(item.url)}>
                      {item.name}
                    </button>
                  )}
                  <span className={cx("reviews-check-status", item.state === "passed" ? "tone-green" : item.state === "failed" ? "tone-red" : item.state === "pending" ? "tone-amber" : "muted")}>
                    {item.state === "passed" ? "Passed" : item.state === "failed" ? "Failed" : item.state === "pending" ? "Running" : "Skipped"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <ReviewFeedback detail={detail} refOf={refOf} threads={threads} />

        {(thread !== undefined || reviews.length > 0) && (
          <section className="issues-section-card">
            <h2 className="issues-section-heading">In Runrail</h2>
            <div className="reviews-thread-list">
              {[...(thread === undefined ? [] : [thread]), ...reviews].map((item) => (
                <button key={item.id} type="button" className="reviews-thread" onClick={() => openThread(item.id)}>
                  <MessagesSquare size={13} aria-hidden="true" />
                  <span>{item.title}</span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  )
}

function DraftReviewFindings({
  detail,
  refOf,
  onOpenFile,
}: {
  readonly detail: ReviewDetail
  readonly refOf: ReviewRef
  readonly onOpenFile: (path: string) => void
}) {
  const drafts = useDraftReviews((state) => state.drafts)
  const prefix = `${reviewKey(refOf)}@`.toLowerCase()
  const exactKey = detail.headCommit === undefined ? undefined : draftReviewKey(refOf, detail.headCommit)
  const draft =
    (exactKey !== undefined ? drafts[exactKey] : undefined) ??
    Object.values(drafts)
      .filter((entry) => entry.key.startsWith(prefix))
      .sort((a, b) => b.createdAt - a.createdAt)[0]
  if (draft === undefined) return null
  const stale = isDraftReviewStale(draft, detail.headCommit)
  const includedCount = draft.findings.filter((_, index) => draft.marks[index] === "included").length
  return (
    <section className="issues-section-card issues-comments-card" aria-label="Draft workflow review">
      <h2 className="issues-section-heading">
        <span>Draft review</span>
        <Badge tone={stale ? "amber" : "gray"}>{stale ? "Stale" : draft.source === "workflow" ? "Workflow" : "Draft"}</Badge>
        {draft.findings.length > 0 && (
          <span className="reviews-section-count">
            {includedCount}/{draft.findings.length} included
          </span>
        )}
        <span className="agents-spacer" />
        <Button size="sm" variant="secondary" onClick={() => clearDraftReview(draft.ref, draft.headCommit)}>
          Clear draft
        </Button>
      </h2>
      {stale && (
        <p className="issues-comment-hint">
          This draft was generated for an earlier commit ({draft.headCommit.slice(0, 7)}). Re-run the review before posting to GitHub.
        </p>
      )}
      {draft.summary !== undefined && <p className="reviews-line">{draft.summary}</p>}
      {draft.findings.length === 0 ? (
        <p className="muted issues-meta-empty">No findings recorded in this draft.</p>
      ) : (
        <div className="issues-comment-list">
          {draft.findings.map((finding, index) => {
            const mark = draft.marks[index]
            return (
              <div key={`${draft.key}:${String(index)}`} className="issues-comment-card">
                <div className="issues-comment-head">
                  <Badge tone={finding.severity === "high" ? "red" : finding.severity === "medium" ? "amber" : "gray"}>
                    {finding.severity}
                  </Badge>
                  <span className="issues-comment-author">{finding.title}</span>
                  {finding.path !== undefined && (
                    <button type="button" className="link-button" onClick={() => onOpenFile(finding.path!)}>
                      <code className="reviews-feedback-loc">
                        {finding.path}
                        {finding.line === undefined ? "" : `:${String(finding.line)}`}
                      </code>
                    </button>
                  )}
                  {mark !== undefined && <Badge tone={mark === "included" ? "green" : "gray"}>{mark === "included" ? "Included" : "Dismissed"}</Badge>}
                </div>
                {finding.body !== undefined && (
                  <div className="issues-comment-body">
                    <Markdown text={finding.body} />
                  </div>
                )}
                <div className="issues-comment-actions">
                  <Button
                    size="sm"
                    variant={mark === "included" ? "primary" : "secondary"}
                    onClick={() => markDraftFinding(draft.ref, draft.headCommit, index, mark === "included" ? undefined : "included")}
                  >
                    {mark === "included" ? "Included" : "Include"}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => markDraftFinding(draft.ref, draft.headCommit, index, mark === "dismissed" ? undefined : "dismissed")}
                  >
                    {mark === "dismissed" ? "Undo dismiss" : "Dismiss"}
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function ReviewFeedback({ detail, refOf, threads }: { readonly detail: ReviewDetail; readonly refOf: ReviewRef; readonly threads: ReturnType<typeof useApp.getState>["threads"] }) {
  const state = useReviews((value) => value.reviewThreads[reviewKey(refOf)])
  useEffect(() => {
    void loadReviewThreads(refOf)
  }, [refOf.owner, refOf.repo, refOf.number, detail.headCommit])
  const result = state?.result
  const feedback = result?.threads.flatMap((thread) => thread.comments.map((comment) => ({ thread, comment }))) ?? []
  const owner = threadForPullRequest(threads, detail.url)
  if (result !== undefined && feedback.length === 0 && state?.state !== "error") return null
  return (
    <section className="issues-section-card issues-comments-card">
      <h2 className="issues-section-heading">
        <span>Inline feedback</span>
        {feedback.length > 0 && <span className="reviews-section-count">{feedback.length}</span>}
      </h2>
      {state?.state === "error" && <p className="reviews-note is-error">{state.message ?? "Could not read review feedback."}</p>}
      {(state === undefined || (state.state === "loading" && result === undefined)) && (
        <p className="muted">
          <Spinner size={12} /> Reading inline comments…
        </p>
      )}
      {feedback.length > 0 && result !== undefined && (
        <div className="issues-comment-list">
          {feedback.map(({ thread, comment }) => {
            const line = thread.line ?? thread.originalLine
            const stale = reviewFeedbackIsStale(thread, comment, detail.headCommit, result.headCommit)
            const action = feedbackAddressAction(threads, detail.url, refOf, detail.headCommit, result, thread, comment)
            return (
              <div key={`${thread.id}:${comment.id}`} className="issues-comment-card">
                <div className="issues-comment-head">
                  <span className="issues-comment-author">{comment.author ?? "Someone"}</span>
                  <code className="reviews-feedback-loc">
                    {thread.path}
                    {line === undefined ? "" : `:${String(line)}`}
                  </code>
                  {thread.isResolved && <Badge tone="gray">Resolved</Badge>}
                  {stale && <Badge tone="amber">Stale</Badge>}
                </div>
                <div className="issues-comment-body">
                  <Markdown text={comment.body} />
                </div>
                {stale ? (
                  <p className="issues-comment-hint">The PR head has moved since this comment. Refresh before addressing it.</p>
                ) : thread.isResolved ? null : detail.headCommit === undefined ? (
                  <p className="issues-comment-hint">Current PR head SHA unavailable; refresh before addressing.</p>
                ) : owner === undefined ? null : line === undefined ? null : action !== undefined ? (
                  <div className="issues-comment-actions">
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<MessagesSquare size={12} />}
                      onClick={() => {
                        openThread(action.threadId)
                        send(action.threadId, { text: action.text })
                      }}
                    >
                      Address feedback
                    </Button>
                  </div>
                ) : null}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

function Changes({ detail, refOf, focusFile }: { readonly detail: ReviewDetail; readonly refOf: ReviewRef; readonly focusFile?: string | undefined }) {
  const diff = useReviews((state) => state.diffs[reviewKey(refOf)])
  const key = viewedKey(refOf, detail.headCommit)
  const viewed = useReviews((state) => state.viewed[key] ?? NONE_VIEWED)
  const groups = useMemo(() => fileGroups(detail.files), [detail.files])
  const files = useMemo(() => groups.flatMap((group) => group.files), [groups])
  const [shown, setShown] = useState<string | undefined>()
  // A file is open unless viewed; a toggle holds until its viewed mark changes.
  const [toggled, setToggled] = useState<Readonly<Record<string, boolean>>>({})
  const [large, setLarge] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => setToggled({}), [key])
  const ready = diff?.state === "ready"
  const patches = ready ? diff.files : undefined
  const shapes = useMemo(() => new Map([...(patches ?? NO_PATCHES)].map(([path, patch]) => [path, patchShape(patch)])), [patches])
  const isOpen = (path: string): boolean => toggled[path] ?? !viewed.includes(path)
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const offset = useListOffset(scrollRef, listRef, `${String(ready)}:${String(diff?.truncated)}`)
  const virtualizer = useVirtualizer({
    count: ready ? files.length : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const file = files[index]
      if (file === undefined || !isOpen(file.path)) return DIFF_HEAD
      return DIFF_HEAD + patchHeight(shapes.get(file.path) ?? NO_SHAPE, large.has(file.path))
    },
    getItemKey: (index) => files[index]?.path ?? index,
    overscan: 3,
    gap: 12,
    scrollMargin: offset,
    scrollPaddingStart: 12,
  })
  const jump = (path: string): void => {
    setShown(path)
    const index = files.findIndex((file) => file.path === path)
    if (index >= 0) virtualizer.scrollToIndex(index, { align: "start" })
  }
  useEffect(() => {
    if (ready && focusFile !== undefined) jump(focusFile)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, focusFile, offset])
  return (
    <div className="reviews-changes">
      <nav className="reviews-files" aria-label="Changed files">
        <div className="reviews-files-head">
          {detail.changedFiles} files · {viewed.length} of {detail.files.length} viewed
        </div>
        {groups.map((group) => (
          <div key={group.dir} className="reviews-dir">
            {group.dir.length > 0 && <div className="reviews-dir-name">{group.dir}</div>}
            {group.files.map((file) => (
              <button key={file.path} type="button" className={cx("reviews-file", shown === file.path && "is-active", viewed.includes(file.path) && "is-viewed")} onClick={() => jump(file.path)}>
                <FileChangeBadge change={file.change} />
                <span className="reviews-file-name">{file.path.slice(file.path.lastIndexOf("/") + 1)}</span>
                <span className="reviews-add">+{file.additions}</span>
                {file.deletions > 0 && <span className="reviews-del">−{file.deletions}</span>}
              </button>
            ))}
          </div>
        ))}
        {detail.filesTruncated && <div className="reviews-note">GitHub lists the first 100 files here.</div>}
      </nav>
      <div ref={scrollRef} className="reviews-diffs">
        {diff === undefined || diff.state === "loading" ? (
          <div className="pane-loading" role="status">
            <LoaderCircle size={12} className="spin" /> Reading the changes…
          </div>
        ) : diff.state === "error" ? (
          <div className="reviews-note is-error">{diff.message}</div>
        ) : (
          <>
            {diff.truncated && <div className="reviews-note">The changes are larger than 2 MB; the files past that point are on GitHub.</div>}
            <div ref={listRef} className="virtual-list" style={{ height: virtualizer.getTotalSize() }}>
              {virtualizer.getVirtualItems().map((item) => {
                const file = files[item.index]
                return file === undefined ? null : (
                  <div key={item.key} ref={virtualizer.measureElement} data-index={item.index} className="virtual-row" style={{ top: item.start - offset }}>
                    <FileChanges
                      file={file}
                      patch={diff.files.get(file.path)}
                      viewed={viewed.includes(file.path)}
                      open={isOpen(file.path)}
                      showLarge={large.has(file.path)}
                      onToggle={() => setToggled((current) => ({ ...current, [file.path]: !isOpen(file.path) }))}
                      onViewed={() => {
                        toggleViewed(key, file.path)
                        setToggled((current) => {
                          const next = { ...current }
                          delete next[file.path]
                          return next
                        })
                      }}
                      onShowLarge={() => setLarge((current) => new Set(current).add(file.path))}
                    />
                  </div>
                )
              })}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

function FileChanges({
  file,
  patch,
  viewed,
  open,
  showLarge,
  onToggle,
  onViewed,
  onShowLarge,
}: {
  readonly file: ReviewDetail["files"][number]
  readonly patch: string | undefined
  readonly viewed: boolean
  readonly open: boolean
  readonly showLarge: boolean
  readonly onToggle: () => void
  readonly onViewed: () => void
  readonly onShowLarge: () => void
}) {
  return (
    <section id={fileAnchor(file.path)} className="reviews-diff" aria-label={file.path}>
      <header className="reviews-diff-head">
        <button type="button" className="reviews-diff-toggle" aria-expanded={open} onClick={onToggle}>
          {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <FileChangeBadge change={file.change} />
          <span className="reviews-diff-path">{file.path}</span>
          <span className="reviews-add">+{file.additions}</span>
          <span className="reviews-del">−{file.deletions}</span>
        </button>
        <label className="reviews-viewed">
          <input type="checkbox" checked={viewed} onChange={onViewed} />
          Viewed
        </label>
      </header>
      {open && (patch === undefined ? <div className="diff-empty">Not in the part of the changes that was read</div> : <PatchView patch={patch} path={file.path} showLarge={showLarge} onShowLarge={onShowLarge} />)}
    </section>
  )
}

/** A file's header row, borders included. */
const DIFF_HEAD = 40
const NO_SHAPE: PatchShape = { lines: 0, hunks: 0 }
const NO_PATCHES: ReadonlyMap<string, string> = new Map()

/** One empty list, so the selector above returns the same value while nothing is viewed. */
const NONE_VIEWED: readonly string[] = []

/** An element id per file; the hash keeps `a/b.ts` and `a-b.ts` apart. */
export function fileAnchor(path: string): string {
  let hash = 0x811c9dc5
  for (let index = 0; index < path.length; index += 1) hash = Math.imul(hash ^ path.charCodeAt(index), 0x01000193) >>> 0
  return `review-file-${path.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80)}-${hash.toString(36)}`
}

const FILE_CHANGE_META: Record<ReviewDetail["files"][number]["change"], { readonly code: string; readonly label: string }> = {
  added: { code: "A", label: "Added" },
  deleted: { code: "D", label: "Deleted" },
  modified: { code: "M", label: "Modified" },
  renamed: { code: "R", label: "Renamed" },
  copied: { code: "C", label: "Copied" },
  changed: { code: "M", label: "Modified" },
}

function FileChangeBadge({ change }: { readonly change: ReviewDetail["files"][number]["change"] }) {
  const meta = FILE_CHANGE_META[change]
  return (
    <span className={cx("reviews-change-badge", `is-${change}`)} title={meta.label} aria-label={meta.label}>
      {meta.code}
    </span>
  )
}

function Badge({ tone, children }: { readonly tone: Tone; readonly children: ReactNode }) {
  return <span className={cx("reviews-badge", `tone-${tone}`)}>{children}</span>
}

function ChecksIcon({ state, label }: { readonly state: ReviewEntry["checks"]; readonly label: string }) {
  const icon = state === "passed" ? <CircleCheck size={12} /> : state === "failed" ? <CircleX size={12} /> : state === "pending" ? <CircleDashed size={12} /> : <CircleDashed size={12} />
  return (
    <span className={cx("reviews-checks-icon", `tone-${state === "passed" ? "green" : state === "failed" ? "red" : state === "pending" ? "amber" : "gray"}`)} role="img" aria-label={label} title={label}>
      {icon}
    </span>
  )
}

import {
  ChevronDown,
  CircleAlert,
  FileDiff,
  GitBranch,
  MessageSquare,
  Minus,
  Plus,
  RefreshCw,
} from "lucide-react"
import { useVirtualizer } from "@tanstack/react-virtual"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { confirmAction, focusComposer } from "../../../app/actions"
import { mergeDiff, PARTIAL_LIMIT } from "../../../app/diffRefresh"
import { refreshGit, send, steer, threadRpc } from "../../../app/engines"
import { folderKey, folderRpc, NOT_A_REPOSITORY, patchFolderGit, refreshFolderGit, useFolderGit, type FolderGitView } from "../../../app/folderGit"
import { useReviewScopeRequest } from "../../../app/panels"
import { addComments, useReviewMemory, type LineComment } from "../../../app/reviewMemory"
import { patchGit, runtimeOf, setPrefs, toast, useApp } from "../../../app/store"
import { toHostError } from "../../../host"
import { basename, plural } from "../../../lib/format"
import { GitDiffSchema, GitStatusSchema, hasCapability, parseOr, type GitCommit, type GitDiff, type GitDiffFile, type GitEntry } from "../../../protocol/schemas"
import { isBusy, type TurnEndItem } from "../../../thread/reducer"
import { Button, cx, EmptyState, IconButton, Menu, Segmented, Spinner, type MenuEntry } from "../../common"
import { DIFF_LAYOUTS, patchHeight, patchShape, type PatchShape } from "../../diff/DiffView"
import { useGit, useProject, useThread } from "../../hooks"
import { keepMounted, useListOffset } from "../../virtual"
import { FolderSwitch } from "../FolderSwitch"
import { TestingBar } from "../TestingBar"
import { CommitBox } from "./CommitBox"
import { RecentCommits } from "./RecentCommits"
import { ReviewMyChanges, SelfReviewNotes } from "./SelfReview"
import { ReviewFileRow } from "./ReviewFileRow"
import { commentPrompt, EMPTY_COMMENTS, EMPTY_VIEWED, LogSchema, PrStatusSchema, scopeCount, type PullRequest, type Rpc } from "./shared"

type Scope = "head" | "unstaged" | "staged" | "turn"
const AUTO_EXPAND_FILES = 12
const AUTO_EXPAND_LINES = 600
const FILE_HEAD = 34
const NO_SHAPE: PatchShape = { lines: 0, hunks: 0 }
const NO_FILES: readonly GitDiffFile[] = []

export function ReviewChanges({ threadId, folder }: { readonly threadId: string; readonly folder?: string }) {
  const runtime = useApp((state) => state.runtime[threadId])
  const reviewScopeRequest = useReviewScopeRequest((state) => state.request?.threadId === threadId ? state.request : undefined)
  const latestTurn = [...(runtime?.timeline.items.filter((item): item is TurnEndItem => item.kind === "turn-end") ?? [])]
    .reverse()
    .find((item) => (runtime?.changes[item.turnId]?.files ?? 0) > 0)
  const [selectedTurnId, setSelectedTurnId] = useState<string | undefined>()
  const activeTurnId = selectedTurnId ?? latestTurn?.turnId
  const turnChanges = activeTurnId === undefined ? undefined : runtime?.changes[activeTurnId]
  const thread = useThread(threadId)
  const project = useProject(thread?.projectId)
  const ownGit = useGit(threadId)
  const folderGit = useFolderGit(threadId, folder)
  const git: FolderGitView = folder === undefined ? ownGit : folderGit
  const rpc = useCallback<Rpc>((method, params = {}) => folderRpc(threadId, folder, method, params), [threadId, folder])
  const refresh = useCallback((): Promise<void> => (folder === undefined ? refreshGit(threadId) : refreshFolderGit(threadId, folder)), [threadId, folder])
  const patchStatus = (patch: Partial<FolderGitView>): void => (folder === undefined ? patchGit(threadId, patch) : patchFolderGit(threadId, folder, patch))
  /** Comments and viewed marks on a related folder are its own. */
  const memoryKey = folder === undefined ? threadId : folderKey(threadId, folder)
  const diffView = useApp((state) => state.prefs.diffView)
  const [scope, setScope] = useState<Scope>("head")
  const [diff, setDiff] = useState<GitDiff | undefined>()
  const [diffKey, setDiffKey] = useState<string | undefined>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({})
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())
  const [commits, setCommits] = useState<readonly GitCommit[]>([])
  const [pulls, setPulls] = useState<readonly PullRequest[]>([])
  const request = useRef(0)
  const shown = useRef<GitDiff | undefined>(undefined)
  const fullRead = useRef(false)
  /** Paths this pane just staged, unstaged or discarded, and the status time that wrote. */
  const touched = useRef<{ readonly at: number; readonly paths: readonly string[] } | undefined>(undefined)
  const [pinned, setPinned] = useState<string | undefined>()
  const [large, setLarge] = useState<ReadonlySet<string>>(new Set())
  const scrollRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const comments = useReviewMemory((state) => state.comments[memoryKey] ?? EMPTY_COMMENTS)
  const viewed = useReviewMemory((state) => state.viewed[memoryKey] ?? EMPTY_VIEWED)
  const workspace = project && project.remote === undefined ? folder ?? thread?.worktree?.cwd ?? project.path : undefined
  const status = git.status
  // Pull requests need a GitHub connector in the engine; without one the engine refuses the call.
  const pullsReady = useApp((state) => hasCapability(state.runtime[threadId]?.contract, "git.pr"))

  useEffect(() => {
    if (folder !== undefined || reviewScopeRequest === undefined) return
    setSelectedTurnId(reviewScopeRequest.scope === "turn" ? reviewScopeRequest.turnId : undefined)
    setScope(reviewScopeRequest.scope === "turn" ? "turn" : "head")
    useReviewScopeRequest.setState((state) => state.request?.requestId === reviewScopeRequest.requestId ? { request: undefined } : state)
  }, [folder, reviewScopeRequest])

  // A stage, unstage or discard reads only the files it touched; while a whole read is on its way, that read covers them.
  const load = useCallback(async (paths?: readonly string[]): Promise<void> => {
    const id = ++request.current
    const base = shown.current
    const targetKey = scope === "turn" ? `turn:${activeTurnId ?? ""}` : scope
    const turnPaths = scope === "turn" ? turnChanges?.paths : undefined
    if (scope === "turn" && (turnPaths === undefined || turnPaths.length === 0)) {
      shown.current = undefined
      setDiff(undefined)
      setDiffKey(targetKey)
      setError(undefined)
      setLoading(false)
      fullRead.current = false
      return
    }
    const partial = scope !== "turn" && paths !== undefined && paths.length <= PARTIAL_LIMIT && base !== undefined && !fullRead.current
    if (!partial) fullRead.current = true
    setLoading(true)
    try {
      const diffScope = scope === "turn" ? "head" : scope
      const diffPaths = scope === "turn" ? turnPaths : partial ? paths : undefined
      const value = await rpc("git.diff", { scope: diffScope, contextLines: 3, maxFiles: 500, maxBytes: 8 * 1_024 * 1_024, includeUntracked: diffScope !== "staged", ...(diffPaths === undefined ? {} : { paths: diffPaths }) })
      if (id !== request.current) return
      const parsed = parseOr(GitDiffSchema, value)
      const next = partial && parsed !== undefined ? mergeDiff(base, paths, parsed) : parsed
      if (partial && next === undefined) {
        void load()
        return
      }
      shown.current = next
      setDiff(next)
      setDiffKey(targetKey)
      setError(next === undefined ? "The engine returned a diff this app cannot read." : undefined)
    } catch (failure) {
      if (id === request.current) setError(toHostError(failure).message)
    } finally {
      if (id === request.current) {
        setLoading(false)
        fullRead.current = false
      }
    }
  }, [rpc, scope, turnChanges?.paths, activeTurnId])

  // A related folder's status is read when it is shown; the thread's own is kept fresh by the engine's events.
  useEffect(() => {
    if (folder !== undefined) void refreshFolderGit(threadId, folder)
  }, [threadId, folder])

  // Edits made outside the agent (an editor, a terminal) show when the person comes back to the window.
  useEffect(() => {
    if (git.error === NOT_A_REPOSITORY) return
    const onFocus = (): void => {
      if (document.visibilityState === "visible") void refresh()
    }
    window.addEventListener("focus", onFocus)
    return () => window.removeEventListener("focus", onFocus)
  }, [refresh, git.error])

  // Another scope's files are not shown under this one while it loads.
  useEffect(() => {
    shown.current = undefined
    setDiff(undefined)
    setDiffKey(undefined)
    setError(undefined)
  }, [threadId, scope, activeTurnId])

  useEffect(() => {
    if (git.error === NOT_A_REPOSITORY) return
    const local = touched.current
    touched.current = undefined
    void load(local !== undefined && local.at === git.updatedAt ? local.paths : undefined)
  }, [load, git.updatedAt, git.error])

  useEffect(() => {
    if (git.error === NOT_A_REPOSITORY) return
    let live = true
    rpc("git.log", { limit: 8 })
      .then((value) => live && setCommits(parseOr(LogSchema, value)?.commits ?? []))
      .catch(() => live && setCommits([]))
    return () => {
      live = false
    }
  }, [rpc, git.updatedAt, git.error])

  useEffect(() => {
    if (git.error === NOT_A_REPOSITORY || !pullsReady || folder !== undefined) return
    let live = true
    threadRpc(threadId, "git.pr.status", {})
      .then((value) => live && setPulls(parseOr(PrStatusSchema, value)?.pullRequests ?? []))
      .catch(() => live && setPulls([]))
    return () => {
      live = false
    }
  }, [threadId, git.error, status?.branch, pullsReady, folder])

  const entries = useMemo(() => {
    const map = new Map<string, GitEntry>()
    for (const entry of status?.entries ?? []) map.set(entry.path, entry)
    return map
  }, [status])

  const mutate = async (method: "git.stage" | "git.unstage" | "git.discard", paths: readonly string[], options: Readonly<Record<string, unknown>> = {}): Promise<void> => {
    if (paths.length === 0) return
    setPending((current) => new Set([...current, ...paths]))
    try {
      const result = (await rpc(method, { paths, ...options })) as { status?: unknown; skippedConflicted?: unknown }
      if (typeof result.skippedConflicted === "number" && result.skippedConflicted > 0) toast("info", `${plural(result.skippedConflicted, "conflicted file")} left untouched. Resolve the conflict first.`)
      const next = parseOr(GitStatusSchema, result.status)
      if (next !== undefined) {
        const at = Date.now()
        touched.current = { at, paths: [...(touched.current?.paths ?? []), ...paths] }
        patchStatus({ status: next, updatedAt: at, loading: false, error: undefined })
      } else await refresh()
    } catch (failure) {
      const verb = method === "git.stage" ? "stage" : method === "git.unstage" ? "unstage" : "discard"
      toast("error", `Could not ${verb}: ${toHostError(failure).message}`)
    } finally {
      setPending((current) => {
        const next = new Set(current)
        for (const path of paths) next.delete(path)
        return next
      })
    }
  }

  const discard = (paths: readonly string[]): void => {
    const untracked = paths.some((path) => entries.get(path)?.untracked === true)
    confirmAction({
      title: paths.length === 1 ? `Discard changes to ${basename(paths[0] ?? "")}?` : `Discard changes to ${plural(paths.length, "file")}?`,
      body: `${untracked ? "New files will be deleted. " : ""}This restores the files to the last commit and cannot be undone.`,
      confirm: "Discard",
      danger: true,
      // The engine keeps staged changes and new files unless asked; the dialog promises the last commit.
      onConfirm: () => void mutate("git.discard", paths, { scope: "all", includeUntracked: true }),
    })
  }

  const addComment = (comment: Omit<LineComment, "id">): void =>
    addComments(memoryKey, [comment])
  const removeComment = (id: string): void =>
    useReviewMemory.setState((state) => ({ comments: { ...state.comments, [memoryKey]: (state.comments[memoryKey] ?? []).filter((comment) => comment.id !== id) } }))
  const clearComments = (): void => useReviewMemory.setState((state) => ({ comments: { ...state.comments, [memoryKey]: [] } }))
  const toggleViewed = (path: string): void => {
    const next = viewed.includes(path) ? viewed.filter((item) => item !== path) : [...viewed, path]
    useReviewMemory.setState((state) => ({ viewed: { ...state.viewed, [memoryKey]: next } }))
    if (!viewed.includes(path)) setExpanded((current) => ({ ...current, [path]: false }))
  }

  const sendComments = async (): Promise<void> => {
    // The agent works from the thread's checkout, so a related folder's files go by their full path.
    const text = commentPrompt(folder === undefined ? comments : comments.map((comment) => ({ ...comment, path: `${folder}/${comment.path}` })))
    // Cleared once the message is on its way; a failed send keeps them, and its bubble can be retried.
    if (isBusy(runtimeOf(threadId).timeline)) await steer(threadId, { text, trackUsage: true })
    else send(threadId, { text, trackUsage: true })
    clearComments()
    focusComposer()
  }

  const diffScopeKey = scope === "turn" ? `turn:${activeTurnId ?? ""}` : scope
  const shownDiff = diffKey === diffScopeKey ? diff : undefined
  const files = shownDiff?.files ?? NO_FILES
  const shapes = useMemo(() => new Map(files.map((file) => [file.path, patchShape(file.patch)])), [files])
  const autoOpen = files.length <= AUTO_EXPAND_FILES
  const isOpen = (file: GitDiffFile): boolean => expanded[file.path] ?? (autoOpen && !viewed.includes(file.path) && (shapes.get(file.path)?.lines ?? 0) <= AUTO_EXPAND_LINES)
  const offset = useListOffset(scrollRef, listRef, files.length > 0)
  const pinnedIndex = pinned === undefined ? undefined : files.findIndex((file) => file.path === pinned)
  const virtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const file = files[index]
      if (file === undefined || !isOpen(file)) return FILE_HEAD
      const hidden = file.sensitive === true || file.binary === true
      return FILE_HEAD + patchHeight(hidden ? NO_SHAPE : (shapes.get(file.path) ?? NO_SHAPE), large.has(file.path)) + (file.truncated === true && file.patch !== undefined ? patchHeight(NO_SHAPE) : 0)
    },
    getItemKey: (index) => files[index]?.path ?? index,
    overscan: 3,
    gap: 6,
    scrollMargin: offset,
    rangeExtractor: keepMounted(pinnedIndex),
  })

  if (folder !== undefined && git.error === NOT_A_REPOSITORY)
    return (
      <div className="review">
        <FolderSwitch threadId={threadId} />
        <EmptyState icon={<GitBranch size={20} />} title="Not a git repository">
          {basename(folder)} is not in a git repository. Its files are in the Files pane.
        </EmptyState>
      </div>
    )
  if (folder === undefined && project?.git === false && thread?.worktree === undefined)
    return (
      <EmptyState icon={<GitBranch size={20} />} title="Not a git repository">
        Review, staging, and commits need git. Run <code>git init</code> in {project.name} and reopen the project.
      </EmptyState>
    )

  const totals = shownDiff?.totals
  const unstagedPaths = files.filter((file) => entries.get(file.path)?.unstaged === true || entries.get(file.path)?.untracked === true).map((file) => file.path)
  const stagedPaths = files.filter((file) => entries.get(file.path)?.staged === true).map((file) => file.path)
  const conflicted = status?.counts.conflicted ?? 0
  const latestTurnChanges = latestTurn === undefined ? undefined : runtime?.changes[latestTurn.turnId]
  const selectedOlderTurn = folder === undefined && selectedTurnId !== undefined && selectedTurnId !== latestTurn?.turnId
  const scopeLabel = scope === "head" ? "All Changes" : scope === "turn" ? (selectedOlderTurn ? "Selected Turn" : "Last Turn") : scope === "unstaged" ? "Unstaged Changes" : "Staged Changes"
  const turnScopeItems: MenuEntry[] = []
  if (selectedOlderTurn) turnScopeItems.push({ id: "selected-turn", label: "Selected Turn", icon: <FileDiff size={14} />, hint: <span className="menu-hint-text">{turnChanges?.files ?? 0}</span>, description: "The turn selected in the timeline", checked: scope === "turn", onSelect: () => setScope("turn") })
  if (folder === undefined && latestTurn !== undefined) turnScopeItems.push({ id: "last-turn", label: "Last Turn", icon: <FileDiff size={14} />, hint: <span className="menu-hint-text">{latestTurnChanges?.files ?? 0}</span>, description: "Files changed in the most recent turn", checked: scope === "turn" && !selectedOlderTurn, onSelect: () => { setSelectedTurnId(undefined); setScope("turn") } })
  const scopeItems: readonly MenuEntry[] = [
    { id: "all", label: "All Changes", icon: <FileDiff size={14} />, hint: <span className="menu-hint-text">{entries.size}</span>, description: "All uncommitted changes", checked: scope === "head", onSelect: () => setScope("head") },
    ...turnScopeItems,
    { id: "scope-separator", separator: true },
    { id: "unstaged", label: "Unstaged Changes", hint: <span className="menu-hint-text">{scopeCount(entries, "unstaged")}</span>, checked: scope === "unstaged", onSelect: () => setScope("unstaged") },
    { id: "staged", label: "Staged Changes", hint: <span className="menu-hint-text">{scopeCount(entries, "staged")}</span>, checked: scope === "staged", onSelect: () => setScope("staged") },
  ]

  const renderFile = (file: GitDiffFile): ReactNode => (
    <ReviewFileRow
      file={file}
      threadId={threadId}
      folder={folder}
      workspace={workspace}
      entry={entries.get(file.path)}
      open={isOpen(file)}
      busy={pending.has(file.path)}
      seen={viewed.includes(file.path)}
      pinned={pinned}
      fileComments={comments.filter((comment) => comment.path === file.path)}
      scope={scope}
      diffView={diffView}
      showLarge={large.has(file.path)}
      onFocus={() => setPinned(file.path)}
      onToggle={() => setExpanded((current) => ({ ...current, [file.path]: !isOpen(file) }))}
      onDiscard={() => void discard([file.path])}
      onToggleViewed={() => toggleViewed(file.path)}
      onToggleStage={(fullyStaged) => void mutate(fullyStaged ? "git.unstage" : "git.stage", [file.path])}
      onComment={addComment}
      onRemoveComment={removeComment}
      onShowLarge={() => setLarge((current) => new Set(current).add(file.path))}
    />
  )

  return (
    <div className="review">
      {scope !== "turn" && <FolderSwitch threadId={threadId} />}
      <div className="pane-toolbar">
        <Menu
          width={240}
          items={scopeItems}
          trigger={({ toggle, ref, open }) => (
            <Button ref={ref} size="sm" variant="secondary" className={cx("review-scope-trigger", open && "is-active")} icon={<FileDiff size={14} />} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
              {scopeLabel} <ChevronDown size={12} aria-hidden />
            </Button>
          )}
        />
        <div className="pane-toolbar-spacer" />
        <Segmented
          size="sm"
          iconOnly
          label="Diff layout"
          value={diffView}
          onChange={(value) => setPrefs({ diffView: value })}
          options={DIFF_LAYOUTS}
        />
        <IconButton label="Refresh" size="sm" onClick={() => void refresh()} disabled={loading}>
          {loading ? <Spinner size={14} /> : <RefreshCw size={14} />}
        </IconButton>
      </div>

      <div className="review-summary">
        {scope !== "turn" && status?.branch !== undefined && status.branch !== null && (
          <span className="review-branch" title={status.upstream ?? "No upstream"}>
            <GitBranch size={12} /> {status.branch}
            {(status.ahead ?? 0) > 0 && <span className="review-ahead">↑{status.ahead}</span>}
            {(status.behind ?? 0) > 0 && <span className="review-behind">↓{status.behind}</span>}
          </span>
        )}
        {totals !== undefined && totals.files > 0 && (
          <span className="review-totals">
            {plural(totals.files, "file")} <span className="add">+{totals.additions}</span> <span className="del">-{totals.deletions}</span>
          </span>
        )}
        <div className="pane-toolbar-spacer" />
        {scope !== "turn" && files.length > 0 && folder === undefined && <ReviewMyChanges threadId={threadId} />}
        {scope !== "turn" && scope !== "staged" && unstagedPaths.length > 0 && (
          <Button size="sm" icon={<Plus size={12} />} onClick={() => void mutate("git.stage", unstagedPaths)}>
            Stage all
          </Button>
        )}
        {scope !== "turn" && scope !== "unstaged" && stagedPaths.length > 0 && (
          <Button size="sm" icon={<Minus size={12} />} onClick={() => void mutate("git.unstage", stagedPaths)}>
            Unstage all
          </Button>
        )}
      </div>

      {scope !== "turn" && conflicted > 0 && (
        <div className="strip is-error">
          <CircleAlert size={14} />
          <span className="strip-text">{plural(conflicted, "file")} with merge conflicts. Resolve them before committing.</span>
        </div>
      )}
      {scope !== "turn" && status?.truncated === true && <div className="strip">Showing the first part of a very large change set.</div>}

      {error !== undefined && shownDiff !== undefined && (
        <div className="strip" role="alert">
          Could not refresh the changes: {error}{" "}
          <Button size="sm" onClick={() => void load()}>
            Try again
          </Button>
        </div>
      )}
      {folder === undefined && project?.remote === undefined && workspace !== undefined && <TestingBar threadId={threadId} workspace={workspace} />}
      {scope !== "turn" && folder === undefined && <SelfReviewNotes threadId={threadId} />}
      <div ref={scrollRef} className="review-files">
        {error !== undefined && shownDiff === undefined ? (
          <EmptyState icon={<CircleAlert size={20} />} title="Could not load changes" actions={<Button size="sm" onClick={() => void load()}>Try again</Button>}>
            {error}
          </EmptyState>
        ) : shownDiff === undefined && scope === "turn" && (turnChanges === undefined || turnChanges.paths.length === 0) && !loading ? (
          <EmptyState icon={<FileDiff size={20} />} title={turnChanges === undefined ? "No turn selected" : "No files changed in this turn"}>
            {turnChanges === undefined ? "Select a turn from its timeline summary to review its changes." : "This turn has no changed files to show."}
          </EmptyState>
        ) : shownDiff === undefined ? (
          <div className="pane-loading">
            <Spinner size={14} /> Loading changes…
          </div>
        ) : files.length === 0 ? (
          <EmptyState icon={<FileDiff size={20} />} title={scope === "turn" ? "No remaining changes from this turn" : scope === "staged" ? "Nothing staged" : "No changes"}>
            {scope === "turn" ? "The files touched in this turn no longer have changes in the current checkout." : scope === "staged" ? "Stage files from the All or Unstaged view to include them in the next commit." : "Edits the agent makes show up here for review before you commit."}
          </EmptyState>
        ) : (
          <div ref={listRef} className="virtual-list" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const file = files[item.index]
              return file === undefined ? null : (
                <div key={item.key} ref={virtualizer.measureElement} data-index={item.index} className="virtual-row" style={{ top: item.start - offset }}>
                  {renderFile(file)}
                </div>
              )
            })}
          </div>
        )}
        {shownDiff?.truncated === true && <div className="diff-note">Only the first {files.length} files are shown.</div>}
      </div>

      {comments.length > 0 && (
        <div className="review-comments-bar">
          <MessageSquare size={14} />
          <span>{plural(comments.length, "comment")}</span>
          <div className="pane-toolbar-spacer" />
          <Button size="sm" onClick={clearComments}>
            Clear
          </Button>
          <Button size="sm" variant="primary" onClick={() => void sendComments()}>
            Send to agent
          </Button>
        </div>
      )}

      {scope !== "turn" && <CommitBox threadId={threadId} rpc={rpc} onStatus={(next) => patchStatus({ status: next, updatedAt: Date.now(), loading: false })} refresh={refresh} memoryKey={memoryKey} remote={folder === undefined} stagedCount={status?.counts.staged ?? 0} changedCount={(status?.counts.unstaged ?? 0) + (status?.counts.untracked ?? 0)} ahead={status?.ahead ?? 0} hasUpstream={typeof status?.upstream === "string"} branch={status?.branch ?? undefined} conflicted={conflicted > 0} pulls={pulls} pullsReady={pullsReady} onPulls={setPulls} refreshedAt={git.updatedAt} />}

      {scope !== "turn" && commits.length > 0 && <RecentCommits commits={commits} />}
    </div>
  )
}



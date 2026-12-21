import { parseList } from "./platform"
import { z } from "zod"
import { Id, MAX_PATH, PathText } from "./core"

export const GitEntrySchema = z.looseObject({
  path: PathText,
  originalPath: PathText.optional(),
  index: z.string().max(32),
  worktree: z.string().max(32),
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
  conflicted: z.boolean(),
  sensitive: z.boolean().optional(),
})
export type GitEntry = z.infer<typeof GitEntrySchema>

export const GitStatusSchema = z.looseObject({
  branch: z.string().max(512).nullish(),
  detached: z.boolean().optional(),
  initial: z.boolean().optional(),
  head: z.string().max(128).nullish(),
  ahead: z.number().int().nullish(),
  behind: z.number().int().nullish(),
  upstream: z.string().max(512).nullish(),
  entries: z.array(GitEntrySchema).max(10_000),
  counts: z.looseObject({ staged: z.number(), unstaged: z.number(), untracked: z.number(), conflicted: z.number() }),
  truncated: z.boolean().optional(),
})
export type GitStatus = z.infer<typeof GitStatusSchema>

export const GitDiffFileSchema = z.looseObject({
  path: PathText,
  originalPath: PathText.optional(),
  change: z.string().max(32),
  additions: z.number().int(),
  deletions: z.number().int(),
  binary: z.boolean().optional(),
  sensitive: z.boolean().optional(),
  truncated: z.boolean().optional(),
  patch: z.string().max(16 * 1024 * 1024).optional(),
})
export type GitDiffFile = z.infer<typeof GitDiffFileSchema>

export const GitDiffSchema = z.looseObject({
  scope: z.string().max(32).optional(),
  files: z.array(GitDiffFileSchema).max(1000),
  totals: z.looseObject({ files: z.number(), additions: z.number(), deletions: z.number() }),
  truncated: z.boolean().optional(),
})
export type GitDiff = z.infer<typeof GitDiffSchema>

export const GitCommitSchema = z.looseObject({
  commit: z.string().max(128),
  shortCommit: z.string().max(64),
  summary: z.string().max(2048),
  authorName: z.string().max(512).optional(),
  authoredAt: z.union([z.number(), z.string().max(64)]).optional(),
})
export type GitCommit = z.infer<typeof GitCommitSchema>

export const GitPushPreviewSchema = z.looseObject({
  remote: z.string().max(256),
  branch: z.string().max(512),
  localBranch: z.string().max(512).optional(),
  head: z.string().max(128),
  remoteHead: z.string().max(128).optional(),
  newBranch: z.boolean(),
  setUpstream: z.boolean().optional(),
  ahead: z.number().int(),
  commits: z.array(GitCommitSchema).max(1000),
  commitsTruncated: z.boolean().optional(),
  confirmation: z.string().regex(/^[0-9a-f]{32}$/),
})
export type GitPushPreview = z.infer<typeof GitPushPreviewSchema>

export const WorktreeSchema = z.looseObject({
  id: Id,
  path: PathText,
  cwd: PathText,
  head: z.string().max(128).optional(),
  branch: z.string().max(512).optional(),
  detached: z.boolean().optional(),
  locked: z.boolean().optional(),
  prunable: z.boolean().optional(),
})
export type Worktree = z.infer<typeof WorktreeSchema>

const BranchName = z.string().min(1).max(255)

export const GitBranchesSchema = z.looseObject({
  current: BranchName.optional(),
  local: z.array(z.looseObject({ name: BranchName, commit: z.string().max(128), updatedAt: z.number(), upstream: z.string().max(384).optional() })).max(500),
  remote: z.array(z.looseObject({ remote: z.string().min(1).max(128), name: BranchName, commit: z.string().max(128), updatedAt: z.number() })).max(500),
  truncated: z.boolean().optional(),
})
export type GitBranches = z.infer<typeof GitBranchesSchema>

export const GitFetchSchema = z.looseObject({
  remote: z.string().min(1).max(128),
  revision: z.string().min(1).max(512),
  commit: z.string().max(128),
  branch: BranchName.optional(),
  pullRequest: z.number().int().positive().optional(),
})

export const PullRequestEntrySchema = z.looseObject({
  number: z.number().int().positive(),
  url: z.string().max(2048).optional(),
  draft: z.boolean().optional(),
  title: z.string().max(256).optional(),
  head: z.string().max(256).optional(),
  base: z.string().max(256).optional(),
  author: z.string().max(64).optional(),
  updatedAt: z.number().optional(),
})
export type PullRequestEntry = z.infer<typeof PullRequestEntrySchema>

export const IssueCommentSchema = z.looseObject({
  author: z.string().max(64).optional(),
  body: z.string().max(8_000),
  createdAt: z.number().optional(),
  url: z.string().max(2048).optional(),
})
export type IssueComment = z.infer<typeof IssueCommentSchema>

export const IssueLabelSchema = z.looseObject({
  name: z.string().min(1).max(50),
  color: z.string().max(16).optional(),
  description: z.string().max(256).optional(),
})
export type IssueLabelEntry = z.infer<typeof IssueLabelSchema>

export const IssueEntrySchema = z.looseObject({
  number: z.number().int().positive(),
  url: z.string().max(2048).optional(),
  title: z.string().min(1).max(256),
  state: z.enum(["open", "closed"]).optional().catch(undefined),
  author: z.string().max(64).optional(),
  labels: z.array(z.string().max(50)).max(20).catch([]),
  assignees: z.array(z.string().max(64)).max(20).optional().catch(undefined),
  commentsCount: z.number().int().nonnegative().optional().catch(undefined),
  updatedAt: z.number().optional(),
  closedAt: z.number().optional(),
  body: z.string().max(8_000).optional(),
  comments: z.array(IssueCommentSchema).max(50).optional().catch(undefined),
})
export type IssueEntry = z.infer<typeof IssueEntrySchema>

export const IssueListSchema = z.looseObject({
  owner: z.string().max(100),
  repo: z.string().max(100),
  issues: z.array(IssueEntrySchema).max(100),
})

export const IssueSearchEntrySchema = IssueEntrySchema.extend({
  owner: z.string().max(100),
  repo: z.string().max(100),
})
export type IssueSearchEntry = z.infer<typeof IssueSearchEntrySchema>

export const IssueSearchSchema = z.looseObject({
  total: z.number().int().nonnegative(),
  issues: z.array(IssueSearchEntrySchema).max(100),
})
export type IssueSearch = z.infer<typeof IssueSearchSchema>

export const IssueViewSchema = z.looseObject({ owner: z.string().max(100), repo: z.string().max(100), issue: IssueEntrySchema })

export const IssueMetaSchema = z.looseObject({
  owner: z.string().max(100),
  repo: z.string().max(100),
  labels: z.array(IssueLabelSchema).max(100).catch([]),
  assignees: z.array(z.string().max(64)).max(100).catch([]),
})
export type IssueMeta = z.infer<typeof IssueMetaSchema>

export const IssueWriteResultSchema = z.looseObject({
  owner: z.string().max(100).optional(),
  repo: z.string().max(100).optional(),
  number: z.number().int().positive().optional(),
  url: z.string().max(2048).optional(),
  state: z.enum(["open", "closed"]).optional().catch(undefined),
})
export type IssueWriteResult = z.infer<typeof IssueWriteResultSchema>

/** `.runrail/worktree.json` as the engine read it, and the hash a person approves. */
export const WorktreeScriptsSchema = z.looseObject({
  scripts: z.looseObject({ setup: z.string().max(4_000).optional(), run: z.string().max(4_000).optional(), archive: z.string().max(4_000).optional() }),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
})
export type WorktreeScripts = z.infer<typeof WorktreeScriptsSchema>

export const WorktreeScriptResultSchema = z.looseObject({
  kind: z.enum(["setup", "archive"]),
  ok: z.boolean(),
  exitCode: z.number().int(),
  timedOut: z.boolean(),
  truncated: z.boolean(),
  output: z.string().max(70_000),
  durationMs: z.number().nonnegative(),
})
export type WorktreeScriptResult = z.infer<typeof WorktreeScriptResultSchema>

const CheckState = z.enum(["passed", "failed", "pending", "skipped"])

export const PullRequestStatusEntrySchema = PullRequestEntrySchema.extend({
  state: z.enum(["open", "closed", "merged"]).catch("open"),
  headCommit: z.string().regex(/^[0-9a-f]{40}$/).optional().catch(undefined),
  merged: z.boolean().optional(),
  mergedAt: z.number().optional(),
  closedAt: z.number().optional(),
  review: z.enum(["approved", "changes-requested", "required", "none"]).optional().catch(undefined),
  mergeable: z.enum(["yes", "conflicts", "unknown"]).optional().catch(undefined),
  checks: z
    .looseObject({
      passed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
      items: z.array(z.looseObject({ name: z.string().max(120), state: CheckState, url: z.string().max(2048).optional() })).max(20),
    })
    .optional()
    .catch(undefined),
})
export type PullRequestStatusEntry = z.infer<typeof PullRequestStatusEntrySchema>

/** What `git.pr.checks.logs` answers: the failing checks, with the end of each Actions job's log. */
export const FailedChecksSchema = z.looseObject({
  number: z.number().int().positive(),
  headCommit: z.string().regex(/^[0-9a-f]{40}$/).optional().catch(undefined),
  failed: z.number().int().nonnegative(),
  checks: z.array(z.looseObject({ name: z.string().max(120), url: z.string().max(2048).optional(), log: z.string().max(20_000).optional(), cut: z.boolean().optional() })).max(10),
})
export type FailedChecks = z.infer<typeof FailedChecksSchema>

export const PullRequestStatusSchema = z.looseObject({
  owner: z.string().max(100),
  repo: z.string().max(100),
  remote: z.string().max(256).optional(),
  head: z.string().max(512).optional(),
  source: z.enum(["gh", "connector"]).optional().catch(undefined),
  pullRequests: z.array(PullRequestStatusEntrySchema).max(10),
})

export const PullRequestListSchema = z.looseObject({
  owner: z.string().max(100),
  repo: z.string().max(100),
  pullRequests: z.array(PullRequestEntrySchema).max(100),
})

const REVIEW_DECISION = z.enum(["approved", "changes-requested", "required", "none"]).catch("none")
const CHECKS_STATE = z.enum(["passed", "failed", "pending", "none"]).catch("none")

export const ReviewEntrySchema = z.looseObject({
  owner: z.string().min(1).max(100),
  repo: z.string().min(1).max(100),
  number: z.number().int().positive(),
  url: z.string().max(2048).optional(),
  title: z.string().max(256).optional(),
  author: z.string().max(64).optional(),
  updatedAt: z.number().optional(),
  draft: z.boolean().catch(false),
  review: REVIEW_DECISION,
  checks: CHECKS_STATE,
})
export type ReviewEntry = z.infer<typeof ReviewEntrySchema>

export const ReviewSearchSchema = z.looseObject({
  total: z.number().int().nonnegative(),
  pullRequests: z.array(z.unknown()).max(50).transform((items) => parseList(ReviewEntrySchema, items, 50)),
})

export const ReviewTeamsSchema = z.looseObject({
  teams: z.array(z.unknown()).max(100).transform((items) => parseList(z.looseObject({ org: z.string().min(1).max(100), slug: z.string().min(1).max(100), name: z.string().max(120).optional() }), items, 100)),
})
export type ReviewTeam = z.infer<typeof ReviewTeamsSchema>["teams"][number]

export const ReviewDetailSchema = z.looseObject({
  owner: z.string().min(1).max(100),
  repo: z.string().min(1).max(100),
  number: z.number().int().positive(),
  url: z.string().max(2048).optional(),
  title: z.string().max(256).optional(),
  body: z.string().max(20_000).catch(""),
  bodyTruncated: z.boolean().catch(false),
  state: z.enum(["open", "closed", "merged"]).catch("open"),
  draft: z.boolean().catch(false),
  author: z.string().max(64).optional(),
  createdAt: z.number().optional(),
  updatedAt: z.number().optional(),
  base: z.string().max(256).optional(),
  head: z.string().max(256).optional(),
  headCommit: z.string().regex(/^[0-9a-f]{40}$/).optional().catch(undefined),
  headRepository: z.string().max(201).optional(),
  crossRepository: z.boolean().catch(false),
  mergeable: z.enum(["yes", "conflicts", "unknown"]).catch("unknown"),
  mergeState: z.string().max(32).catch("unknown"),
  review: REVIEW_DECISION,
  additions: z.number().int().nonnegative().catch(0),
  deletions: z.number().int().nonnegative().catch(0),
  changedFiles: z.number().int().nonnegative().catch(0),
  files: z
    .array(z.unknown())
    .max(100)
    .catch([])
    .transform((items) => parseList(z.looseObject({ path: z.string().min(1).max(1024), additions: z.number().int().nonnegative(), deletions: z.number().int().nonnegative(), change: z.enum(["added", "deleted", "modified", "renamed", "copied", "changed"]).catch("changed") }), items, 100)),
  filesTruncated: z.boolean().catch(false),
  reviews: z
    .array(z.unknown())
    .max(20)
    .catch([])
    .transform((items) => parseList(z.looseObject({ author: z.string().max(64).optional(), state: z.enum(["approved", "changes-requested", "commented", "dismissed", "pending"]), submittedAt: z.number().optional() }), items, 20)),
  requested: z
    .array(z.unknown())
    .max(20)
    .catch([])
    .transform((items) => parseList(z.union([z.looseObject({ kind: z.literal("user"), login: z.string().min(1).max(64) }), z.looseObject({ kind: z.literal("team"), org: z.string().min(1).max(100), slug: z.string().min(1).max(100) })]), items, 20)),
  checks: z
    .looseObject({
      passed: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
      pending: z.number().int().nonnegative(),
      skipped: z.number().int().nonnegative(),
      items: z.array(z.unknown()).max(20).catch([]).transform((items) => parseList(z.looseObject({ name: z.string().max(120), state: z.enum(["passed", "failed", "pending", "skipped"]), url: z.string().max(2048).optional() }), items, 20)),
    })
    .catch({ passed: 0, failed: 0, pending: 0, skipped: 0, items: [] }),
  checksState: CHECKS_STATE,
  mergeMethods: z.array(z.enum(["merge", "squash", "rebase"])).max(3).catch([]),
  permission: z.string().max(20).optional().catch(undefined),
})
export type ReviewDetail = z.infer<typeof ReviewDetailSchema>

export const ReviewDiffSchema = z.looseObject({ diff: z.string(), truncated: z.boolean().catch(false), found: z.boolean().optional() })

const ReviewCommitSha = z.string().regex(/^[0-9a-f]{40}$/)
export const ReviewThreadCommentSchema = z.looseObject({
  id: z.string().min(1).max(256),
  body: z.string().max(20_000),
  author: z.string().max(64).optional().catch(undefined),
  url: z.string().max(2048).optional().catch(undefined),
  commit: ReviewCommitSha.optional().catch(undefined),
  originalCommit: ReviewCommitSha.optional().catch(undefined),
  createdAt: z.number().finite().optional().catch(undefined),
})
export type ReviewThreadComment = z.infer<typeof ReviewThreadCommentSchema>

export const ReviewThreadSchema = z.looseObject({
  id: z.string().min(1).max(256),
  path: z.string().min(1).max(1024),
  line: z.number().int().positive().nullish().transform((line) => line ?? undefined),
  originalLine: z.number().int().positive().nullish().transform((line) => line ?? undefined),
  isResolved: z.boolean().catch(false),
  isOutdated: z.boolean().catch(false),
  comments: z.array(z.unknown()).max(100).transform((items) => parseList(ReviewThreadCommentSchema, items, 100)),
})
export type ReviewThread = z.infer<typeof ReviewThreadSchema>

/** Review conversations read for exactly one PR; the head SHA binds the snapshot to its feedback. */
export const ReviewThreadsSchema = z.looseObject({
  owner: z.string().min(1).max(100),
  repo: z.string().min(1).max(100),
  number: z.number().int().positive(),
  headCommit: ReviewCommitSha,
  threads: z.array(z.unknown()).max(100).transform((items) => parseList(ReviewThreadSchema, items, 100)),
})
export type ReviewThreads = z.infer<typeof ReviewThreadsSchema>

export const GIT_SERVICES = ["github", "gitlab", "bitbucket", "unknown"] as const
export type GitService = (typeof GIT_SERVICES)[number]

export const GitRemoteSchema = z.looseObject({
  name: z.string().min(1).max(256),
  url: z.string().max(2048),
  host: z.string().max(256).optional(),
  owner: z.string().max(100).optional(),
  repo: z.string().max(100).optional(),
  path: z.string().max(2048).optional(),
  // A service this app does not know yet reads as unknown, not as a broken list.
  service: z.enum(GIT_SERVICES).optional().catch("unknown"),
  serviceFrom: z.enum(["host", "path", "name", "ci", "user"]).optional().catch(undefined),
})
export type GitRemote = z.infer<typeof GitRemoteSchema>
export const GitRemoteListSchema = z.looseObject({ remotes: z.array(GitRemoteSchema).max(256) })
/** `codehost.remotes`: a project folder's remotes and checked-out branch, read without a thread there. */
export const ProjectRemotesSchema = z.looseObject({
  git: z.boolean(),
  remotes: z.array(GitRemoteSchema).max(256).optional(),
  // An engine before the branch was added answers none of these.
  branch: z.string().max(512).optional().catch(undefined),
  detached: z.boolean().optional().catch(undefined),
  initial: z.boolean().optional().catch(undefined),
  head: z.string().max(128).optional().catch(undefined),
})

export const GitPullSchema = z.looseObject({
  remote: z.string().max(256),
  branch: z.string().max(512),
  upstream: z.string().max(512),
  pulled: z.number().int().nonnegative(),
  outcome: z.enum(["fast-forwarded", "up-to-date"]),
  status: z.unknown().optional(),
})

export const CodeHostRecordSchema = z.looseObject({
  host: z.string().min(1).max(260),
  service: z.enum(GIT_SERVICES).optional().catch(undefined),
  connection: z.looseObject({ via: z.literal("gh"), enabled: z.boolean(), addedAt: z.number() }).optional().catch(undefined),
})
export type CodeHostRecord = z.infer<typeof CodeHostRecordSchema>
export const CodeHostListSchema = z.looseObject({ hosts: z.array(CodeHostRecordSchema).max(64), problem: z.string().max(64).optional() })
export const CodeHostStatusSchema = z.looseObject({ state: z.enum(["ready", "signed-out", "missing"]), login: z.string().max(64).optional() })
export type CodeHostStatus = z.infer<typeof CodeHostStatusSchema>

export const WorktreeApplySchema = z.looseObject({
  files: z.array(PathText).max(10_000),
  conflicts: z.array(PathText).max(10_000),
  base: z.string().max(128).optional(),
})
export type WorktreeApply = z.infer<typeof WorktreeApplySchema>

/** The coding tools whose sessions the engine can import. */
export const EXTERNAL_SOURCES = ["claude-code", "codex", "pi", "opencode", "gemini", "goose", "copilot"] as const
export const ExternalSessionSchema = z.looseObject({
  source: z.enum(EXTERNAL_SOURCES),
  id: z.string().min(1).max(256),
  title: z.string().max(512).optional(),
  updatedAt: z.number(),
  messages: z.number().int().nonnegative().optional(),
  bytes: z.number().int().nonnegative().optional(),
  branch: z.string().max(512).optional(),
  /** The folder the tool recorded it in; listing every folder, `missing` when that folder is gone. */
  cwd: z.string().min(1).max(MAX_PATH).optional(),
  missing: z.literal(true).optional(),
})
export type ExternalSession = z.infer<typeof ExternalSessionSchema>
export const UpdateStatusSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("unavailable") }),
  z.object({ state: z.literal("current"), version: z.string().min(1).max(64) }),
  z.object({
    state: z.literal("available"),
    version: z.string().min(1).max(64),
    current: z.string().min(1).max(64),
    date: z.string().max(64).optional(),
    notes: z.string().max(8_000).optional(),
  }),
])

export const ExternalSessionListSchema = z.looseObject({ sessions: z.array(ExternalSessionSchema).max(1_000), truncated: z.boolean().optional() })
/** `session.external.refresh`: the turns an imported session gained in its tool. */
export const ExternalRefreshSchema = z.looseObject({ source: z.enum(EXTERNAL_SOURCES), turns: z.number().int().min(0), imported: z.number().int().min(0) })

export const WorkspaceEntrySchema = z.looseObject({ path: PathText, type: z.enum(["file", "directory"]), bytes: z.number().optional() })
export const WorkspaceListSchema = z.looseObject({ path: z.string().max(MAX_PATH), entries: z.array(WorkspaceEntrySchema).max(4096), truncated: z.boolean().optional() })
export type WorkspaceEntry = z.infer<typeof WorkspaceEntrySchema>

import { z } from "zod"
import { parseList } from "./platform"

export const SetupRoleSchema = z.looseObject({
  route: z.enum(["native", "claude-code", "codex", "pi", "copilot", "opencode", "gemini", "goose", "grok", "replay"]),
  model: z.string().max(200).optional(),
  connectionId: z.string().max(128).optional(),
  effort: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]).optional(),
  access: z.enum(["ask", "auto-edit", "auto", "full"]).optional(),
})
export type SetupRole = z.infer<typeof SetupRoleSchema>

/** One setup from `setup.list`. */
export const SetupSchema = z.looseObject({
  id: z.string().max(64),
  name: z.string().max(80),
  description: z.string().max(500).optional(),
  source: z.enum(["user", "project"]).catch("user"),
  /** A project's setup that runs a check or with full access runs once the person trusts this version. */
  trust: z.looseObject({ digest: z.string().regex(/^[0-9a-f]{64}$/), trusted: z.boolean() }).optional().catch(undefined),
  roles: z.looseObject({ planner: SetupRoleSchema.optional(), executor: SetupRoleSchema, reviewer: SetupRoleSchema.optional() }),
  rules: z.looseObject({
    approvePlan: z.boolean(),
    reviewRounds: z.number().int().min(0).max(5),
    check: z.string().max(4_000).optional(),
    budget: z.looseObject({ maxTurns: z.number().int().positive(), maxMinutes: z.number().int().positive(), maxTokens: z.number().int().positive().optional().catch(undefined) }),
  }),
})
export type SetupInfo = z.infer<typeof SetupSchema>
export const SetupListSchema = z.looseObject({ setups: z.array(z.unknown()).max(128), skipped: z.number().int().catch(0) })
/** `setup.run.saved`: the projects whose engines kept runs to continue. */
export const SavedSetupRunsSchema = z.looseObject({ projects: z.array(z.looseObject({ root: z.string().max(4_096), runs: z.number().int().nonnegative() })).max(256) })

const SetupPlanSchema = z.looseObject({ summary: z.string().max(2_000).optional(), steps: z.array(z.looseObject({ title: z.string().max(200), detail: z.string().max(4_000).optional() })).max(20) })
export type SetupPlanInfo = z.infer<typeof SetupPlanSchema>

export const SetupRunSchema = z.looseObject({
  runId: z.string().max(80),
  setupId: z.string().max(64),
  setupName: z.string().max(80),
  task: z.string().max(20_000),
  state: z.enum(["running", "waiting", "succeeded", "failed", "stopped"]),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  turns: z.number().int(),
  /** Tokens across the run's threads, once one has reported any. */
  tokens: z.number().int().nonnegative().optional().catch(undefined),
  worktree: z.string().max(64).optional(),
  checkout: z.boolean().optional(),
  plan: SetupPlanSchema.optional().catch(undefined),
  steps: z.array(
    z.looseObject({
      id: z.string().max(16),
      kind: z.enum(["plan", "approve", "step", "check", "review", "fix"]),
      title: z.string().max(240),
      status: z.enum(["running", "done", "failed", "skipped"]),
      role: z.enum(["planner", "executor", "reviewer"]).optional(),
      note: z.string().max(200).optional(),
    }),
  ).max(400),
  waiting: z
    .discriminatedUnion("kind", [
      z.looseObject({
        kind: z.literal("turn"),
        stepId: z.string().max(40),
        role: z.enum(["planner", "executor", "reviewer"]),
        thread: z.string().max(120),
        runsOn: SetupRoleSchema,
        mode: z.enum(["plan", "agent"]),
        access: z.enum(["ask", "auto-edit", "auto", "full"]),
        title: z.string().max(200),
        prompt: z.string().max(300_000),
        /** An eval's run names the worktree every role works in. */
        worktree: z.looseObject({ id: z.string().max(64), path: z.string().max(4_096), cwd: z.string().max(4_096), branch: z.string().max(256).optional() }).optional().catch(undefined),
        /** A workflow that runs in the project's checkout asks for its turns there, not in a worktree. */
        checkout: z.literal(true).optional().catch(undefined),
      }),
      z.looseObject({ kind: z.literal("approve"), stepId: z.string().max(40), plan: SetupPlanSchema }),
    ])
    .optional(),
  error: z.looseObject({ code: z.string().max(64), message: z.string().max(500) }).optional(),
  /** The workflow or bot run whose step this is. */
  owner: z.looseObject({ kind: z.enum(["workflow", "bot"]), runId: z.string().max(80), name: z.string().max(80) }).optional().catch(undefined),
})
export type SetupRun = z.infer<typeof SetupRunSchema>
export const SetupRunListSchema = z.looseObject({ runs: z.array(SetupRunSchema).max(64) })

/** Evals: cases mined from a project's history, suites, and runs of setups against them. */
const Commit = z.string().regex(/^[0-9a-f]{40,64}$/)
export const EvalCaseSchema = z.looseObject({ id: z.string().max(64), base: Commit, fix: Commit, tests: z.array(z.string().max(1_024)).min(1).max(20) })
export type EvalCaseInfo = z.infer<typeof EvalCaseSchema>
export const EvalCandidatesSchema = z.looseObject({ candidates: z.array(z.unknown()).max(50) })
export const EvalVerdictSchema = z.looseObject({ id: z.string().max(64), verdict: z.enum(["valid", "passes-before", "fails-after", "error"]) })
export const EvalSuiteListSchema = z.looseObject({ suites: z.array(z.looseObject({ name: z.string().max(64), cases: z.number().int().nonnegative(), check: z.string().max(4_000) })).max(100), skipped: z.array(z.string().max(256)).max(100).catch([]) })
export const EvalSuiteSchema = z.looseObject({ name: z.string().max(64), check: z.string().max(4_000), cases: z.array(EvalCaseSchema).max(200) })
export type EvalSuiteInfo = z.infer<typeof EvalSuiteSchema>
const EvalCountsSchema = z.object({ runner: z.string().max(20), passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
export const EvalRunSchema = z.looseObject({
  runId: z.string().max(80),
  suite: z.string().max(64),
  setups: z.array(z.looseObject({ id: z.string().max(64), name: z.string().max(80) })).max(4),
  cases: z.array(z.string().max(64)).max(200),
  repeats: z.number().int().positive(),
  state: z.enum(["running", "succeeded", "stopped", "failed"]),
  startedAt: z.number(),
  endedAt: z.number().optional(),
  jobs: z
    .array(
      z.looseObject({
        index: z.number().int().nonnegative(),
        caseId: z.string().max(64),
        setupId: z.string().max(64),
        candidateKind: z.enum(["setup", "workflow"]).optional().catch(undefined),
        repeat: z.number().int().positive(),
        state: z.enum(["queued", "running", "checking", "passed", "failed", "skipped", "error"]),
        setupRunId: z.string().max(80).optional(),
        workflowRunId: z.string().max(80).optional(),
        setupState: z.string().max(20).optional(),
        worktree: z.string().max(64).optional(),
        turns: z.number().int().nonnegative().optional(),
        tokens: z.number().int().nonnegative().optional().catch(undefined),
        durationMs: z.number().nonnegative().optional(),
        check: z.looseObject({ exitCode: z.number().int().optional(), timedOut: z.boolean().catch(false), counts: EvalCountsSchema.optional().catch(undefined) }).optional().catch(undefined),
        error: z.string().max(64).optional().catch(undefined),
      }),
    )
    .max(400),
  error: z.looseObject({ code: z.string().max(64), message: z.string().max(500) }).optional(),
})
export type EvalRun = z.infer<typeof EvalRunSchema>
export type EvalJob = EvalRun["jobs"][number]
export const EvalRunListSchema = z.looseObject({ runs: z.array(z.unknown()).max(500) })

/** Memory. A scope arrives by name; another project's never does. */
// Workflows ---------------------------------------------------------------------------

export const ScheduleSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("interval"), minutes: z.number().int().min(5).max(10_080) }),
  z.looseObject({ kind: z.literal("daily"), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
  z.looseObject({ kind: z.literal("weekdays"), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
  z.looseObject({ kind: z.literal("weekly"), day: z.number().int().min(0).max(6), hour: z.number().int().min(0).max(23), minute: z.number().int().min(0).max(59) }),
])
export type WorkflowSchedule = z.infer<typeof ScheduleSchema>

const TriggerSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("manual") }),
  z.looseObject({ kind: z.literal("schedule"), schedule: ScheduleSchema }),
  z.looseObject({ kind: z.literal("pr-review-requested") }),
  z.looseObject({ kind: z.literal("pr-opened") }),
  z.looseObject({ kind: z.literal("github-issue-opened"), labels: z.array(z.string().max(64)).max(12).optional().catch(undefined) }),
  z.looseObject({ kind: z.literal("webhook") }),
])
export type WorkflowTrigger = z.infer<typeof TriggerSchema>

const StepBase = { id: z.string().max(64), title: z.string().max(80) }
const WorkflowStepSchema = z.union([
  z.looseObject({ ...StepBase, kind: z.literal("agent"), prompt: z.string().max(16_000), runsOn: SetupRoleSchema, readOnly: z.boolean().optional().catch(undefined) }),
  z.looseObject({ ...StepBase, kind: z.literal("setup"), setupId: z.string().max(64), task: z.string().max(16_000) }),
  z.looseObject({
    ...StepBase,
    kind: z.literal("roles"),
    task: z.string().max(16_000).optional(),
    planner: SetupRoleSchema.optional(),
    executor: SetupRoleSchema,
    reviewer: SetupRoleSchema.optional(),
    approvePlan: z.boolean().optional(),
    reviewRounds: z.number().int().min(0).max(5).optional(),
    check: z.string().max(4_000).optional(),
  }),
  z.looseObject({ ...StepBase, kind: z.literal("check"), command: z.string().max(4_000), repeat: z.number().int().min(1).max(10), timeoutMinutes: z.number().int().min(1).max(120), retry: z.looseObject({ step: z.string().max(64), times: z.number().int().min(1).max(5) }).optional() }),
  z.looseObject({ ...StepBase, kind: z.literal("source-sync"), source: z.string().max(64) }),
  z.looseObject({ ...StepBase, kind: z.literal("decision"), question: z.string().max(300), stopWhen: z.enum(["yes", "no"]) }),
  z.looseObject({ ...StepBase, kind: z.literal("approval"), detail: z.string().max(500).optional() }),
  z.looseObject({ ...StepBase, kind: z.literal("action"), action: z.literal("open-pr"), draft: z.boolean() }),
  z.looseObject({ ...StepBase, kind: z.literal("action"), action: z.literal("notify"), text: z.string().max(500) }),
  z.looseObject({ ...StepBase, kind: z.literal("action"), action: z.literal("slack"), channel: z.string().max(80), text: z.string().max(4_000) }),
])
export type WorkflowStep = z.infer<typeof WorkflowStepSchema>

export const RunState = z.enum(["running", "waiting", "succeeded", "failed", "stopped"])

const WorkflowTriggerKindSchema = z.enum(["manual", "schedule", "pr-review-requested", "pr-opened", "github-issue-opened", "webhook"])

const WorkflowRunRecordSchema = z.looseObject({
  runId: z.string().max(80),
  trigger: WorkflowTriggerKindSchema.catch("manual"),
  pr: z.number().int().optional().catch(undefined),
  issue: z.number().int().optional().catch(undefined),
  state: RunState,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  steps: z.array(z.looseObject({ id: z.string().max(64), status: z.string().max(16), note: z.string().max(200).optional() })).max(40),
  error: z.string().max(64).optional(),
})
export type WorkflowRunRecord = z.infer<typeof WorkflowRunRecordSchema>

const SkippedPullRequestSchema = z.looseObject({ number: z.number().int().positive(), reason: z.enum(["draft", "too-large", "rate-limited"]), at: z.number() })

export const WorkflowPersonaSchema = z.looseObject({
  soul: z.string().max(16_000),
  memoryScope: z.string().max(80).optional().catch(undefined),
})
export type WorkflowPersona = z.infer<typeof WorkflowPersonaSchema>

export const WorkflowBudgetSchema = z.looseObject({
  maxMinutes: z.number().int().positive(),
  maxTurns: z.number().int().positive().optional().catch(undefined),
  maxTokens: z.number().int().positive().optional().catch(undefined),
  maxRunsPerHour: z.number().int().positive().optional().catch(undefined),
})
export type WorkflowBudget = z.infer<typeof WorkflowBudgetSchema>

/** One workflow from `workflow.list`, with the store's fields beside it. */
export const WorkflowSchema = z.looseObject({
  id: z.string().max(64),
  name: z.string().max(80),
  description: z.string().max(500).optional(),
  kind: z.enum(["workflow", "setup", "bot"]).optional().catch(undefined),
  input: z.enum(["none", "task"]).optional().catch(undefined),
  readOnly: z.boolean().optional().catch(undefined),
  persona: WorkflowPersonaSchema.optional().catch(undefined),
  evalEligible: z.boolean().optional().catch(undefined),
  state: z.enum(["proposed", "on", "off"]),
  trigger: TriggerSchema,
  where: z.enum(["worktree", "checkout"]),
  steps: z.array(WorkflowStepSchema).min(1).max(20),
  budget: WorkflowBudgetSchema,
  proposedBy: z.looseObject({ thread: z.string().max(120) }).optional().catch(undefined),
  root: z.string().max(4_096),
  createdAt: z.number(),
  updatedAt: z.number(),
  enabledAt: z.number().optional(),
  /** The pull requests a PR trigger left alone, and why; one that does not read is left out. */
  watch: z
    .looseObject({
      skipped: z
        .array(z.unknown())
        .max(10)
        .catch([])
        .transform((items) => parseList(SkippedPullRequestSchema, items, 10)),
    })
    .optional()
    .catch(undefined),
  /** The runs that still read; one that does not is left out, not the workflow. */
  runs: z
    .array(z.unknown())
    .max(20)
    .catch([])
    .transform((items) => parseList(WorkflowRunRecordSchema, items, 20)),
})
export type WorkflowInfo = z.infer<typeof WorkflowSchema>
export const WorkflowListSchema = z.looseObject({ workflows: z.array(z.unknown()).max(256) })

export const WorkflowTemplateSchema = z.looseObject({
  id: z.string().max(64),
  name: z.string().max(80),
  description: z.string().max(500),
  category: z.enum(["setup", "bot", "workflow"]),
  workflow: z.looseObject({
    id: z.string().max(64),
    name: z.string().max(80),
    description: z.string().max(500).optional(),
    kind: z.enum(["workflow", "setup", "bot"]).optional().catch(undefined),
    input: z.enum(["none", "task"]).optional().catch(undefined),
    readOnly: z.boolean().optional().catch(undefined),
    persona: WorkflowPersonaSchema.optional().catch(undefined),
    evalEligible: z.boolean().optional().catch(undefined),
    state: z.enum(["proposed", "on", "off"]),
    trigger: TriggerSchema,
    where: z.enum(["worktree", "checkout"]),
    steps: z.array(WorkflowStepSchema).min(1).max(20),
    budget: WorkflowBudgetSchema,
  }),
})
export type WorkflowTemplate = z.infer<typeof WorkflowTemplateSchema>
export const WorkflowTemplateListSchema = z.looseObject({ templates: z.array(z.unknown()).max(32) })

/** Mirrors engine's `isWorkflowEvalEligible`: can be benchmarked against code-fix eval cases. */
export function isWorkflowEvalEligible(workflow: Omit<Pick<WorkflowInfo, "state" | "input" | "readOnly" | "evalEligible">, "steps"> & { readonly steps: readonly WorkflowStep[] }): boolean {
  if (workflow.state === "proposed") return false
  if (workflow.evalEligible === false) return false
  if (workflow.readOnly === true) return false
  if (workflow.input !== "task" && workflow.evalEligible !== true) return false
  if (workflow.steps.some((step) => step.kind === "approval" || step.kind === "action")) return false
  return workflow.steps.some((step) => step.kind === "agent" || step.kind === "setup" || step.kind === "roles")
}

export function parseWorkflowInfo(value: unknown): WorkflowInfo | undefined {
  const parsed = WorkflowSchema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}

const PullRequestRefSchema = z.looseObject({ number: z.number().int().positive(), title: z.string().max(200).optional(), url: z.string().max(500).optional(), head: z.string().max(64).optional().catch(undefined) })
export type PullRequestRef = z.infer<typeof PullRequestRefSchema>

const IssueRefSchema = z.looseObject({
  number: z.number().int().positive(),
  title: z.string().max(200).optional(),
  url: z.string().max(500).optional(),
  body: z.string().max(8_000).optional(),
  labels: z.array(z.string().max(64)).max(20).optional(),
})
export type IssueRef = z.infer<typeof IssueRefSchema>

export const WorkflowRunSchema = z.looseObject({
  runId: z.string().max(80),
  workflowId: z.string().max(64),
  workflowName: z.string().max(80),
  trigger: WorkflowTriggerKindSchema.catch("manual"),
  pr: PullRequestRefSchema.optional().catch(undefined),
  issue: IssueRefSchema.optional().catch(undefined),
  state: RunState,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  worktree: z.string().max(64).optional(),
  turns: z.number().int().nonnegative().optional().catch(undefined),
  tokens: z.number().int().nonnegative().optional().catch(undefined),
  steps: z.array(
    z.looseObject({
      id: z.string().max(64),
      kind: z.enum(["agent", "setup", "roles", "check", "decision", "approval", "action", "source-sync"]),
      title: z.string().max(80),
      status: z.enum(["pending", "running", "done", "failed", "skipped"]),
      note: z.string().max(200).optional(),
      setupRuns: z.array(z.string().max(80)).max(20).catch([]),
    }),
  ).max(20),
  waiting: z
    .discriminatedUnion("kind", [
      z.looseObject({ kind: z.literal("approve"), stepId: z.string().max(64), title: z.string().max(80), detail: z.string().max(500).optional() }),
      z.looseObject({ kind: z.literal("slack"), stepId: z.string().max(64), title: z.string().max(80), channel: z.string().max(80), text: z.string().max(8_000) }),
    ])
    .optional()
    .catch(undefined),
  notices: z.array(z.looseObject({ stepId: z.string().max(64), text: z.string().max(1_000) })).max(40).catch([]),
  openedPr: z.looseObject({ number: z.number().int(), url: z.string().max(500).optional() }).optional().catch(undefined),
  error: z.looseObject({ code: z.string().max(64), message: z.string().max(500) }).optional(),
})
export type WorkflowRun = z.infer<typeof WorkflowRunSchema>
export const WorkflowRunListSchema = z.looseObject({ runs: z.array(z.unknown()).max(64) })
/** `workflow.upcoming`: workflows that start by themselves, and the next scheduled start. */
export const WorkflowUpcomingSchema = z.looseObject({
  armed: z.number().int().min(0),
  next: z.looseObject({ workflowId: z.string().max(64), name: z.string().max(80), root: z.string().max(4_096), at: z.number() }).optional().catch(undefined),
})
export type WorkflowUpcoming = z.infer<typeof WorkflowUpcomingSchema>

export const WorkflowDueSchema = z.looseObject({
  due: z.array(z.looseObject({
    workflowId: z.string().max(64),
    name: z.string().max(80),
    root: z.string().max(4_096),
    trigger: z.enum(["schedule", "pr-review-requested", "pr-opened", "github-issue-opened", "manual"]),
    pr: PullRequestRefSchema.optional().catch(undefined),
    issue: IssueRefSchema.optional().catch(undefined),
  })).max(64),
})

export const MemorySchema = z.looseObject({
  id: z.string().max(80),
  scope: z.enum(["project", "person", "external", "other"]).catch("other"),
  text: z.string().max(4_000),
  source: z.looseObject({ kind: z.enum(["manual", "suggested", "folder", "github", "feed", "mcp"]).catch("manual"), id: z.string().max(80).optional(), ref: z.string().max(1_024).optional() }).catch({ kind: "manual" }),
  pinned: z.boolean().optional().catch(undefined),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type MemoryInfo = z.infer<typeof MemorySchema>
export const MemoryListSchema = z.looseObject({
  memories: z.array(z.unknown()).max(500),
  total: z.number().int().nonnegative().optional().catch(undefined),
})
export const RecallHitSchema = MemorySchema.extend({
  score: z.number().min(0).max(1).catch(0),
  from: z.enum(["local", "mcp"]).catch("local"),
  match: z.enum(["keyword", "meaning", "both"]).optional().catch(undefined),
  wouldAttach: z.boolean().optional().catch(undefined),
})
export type RecallHitInfo = z.infer<typeof RecallHitSchema>
export const RecallResultSchema = z.looseObject({
  hits: z.array(z.unknown()).max(20),
  fellBack: z.string().max(500).optional().catch(undefined),
})
export const MemoryStatusSchema = z.looseObject({
  provider: z.looseObject({ kind: z.enum(["local", "mcp"]), name: z.string().max(80).optional() }),
  health: z.looseObject({ ok: z.boolean(), detail: z.string().max(500).optional() }),
  counts: z.looseObject({
    project: z.number().int().nonnegative(),
    person: z.number().int().nonnegative(),
    pinned: z.number().int().nonnegative().optional().catch(undefined),
    curatedProject: z.number().int().nonnegative().optional().catch(undefined),
    curatedPerson: z.number().int().nonnegative().optional().catch(undefined),
    sources: z.number().int().nonnegative().optional().catch(undefined),
  }),
  /** Recall by meaning, when an embedding model is picked: memories with a vector, those still waiting, and why the model last failed. */
  semantic: z
    .looseObject({ connectionId: z.string().max(256), model: z.string().max(256), indexed: z.number().int().nonnegative(), pending: z.number().int().nonnegative(), indexing: z.boolean().catch(false), problem: z.string().max(500).optional() })
    .optional()
    .catch(undefined),
})
export type MemoryStatus = z.infer<typeof MemoryStatusSchema>
export const MemorySourceSchema = z.looseObject({
  id: z.string().max(80),
  kind: z.enum(["folder", "github", "feed"]),
  scope: z.enum(["project", "person", "external", "other"]).catch("other"),
  name: z.string().max(80),
  target: z.string().max(4_096),
  addedAt: z.number(),
  entries: z.number().int().nonnegative().catch(0),
  lastSync: z.looseObject({ at: z.number(), ok: z.boolean(), error: z.string().max(500).optional(), added: z.number().int(), removed: z.number().int(), kept: z.number().int() }).optional().catch(undefined),
})
export type MemorySourceInfo = z.infer<typeof MemorySourceSchema>
export const MemorySourceListSchema = z.looseObject({ sources: z.array(z.unknown()).max(50) })
export const MemorySettingsSchema = z.looseObject({
  provider: z.union([z.literal("local"), z.looseObject({ kind: z.literal("mcp"), name: z.string().max(80), command: z.string().max(1_024).optional(), args: z.array(z.string().max(4_096)).max(64).optional(), inherit: z.array(z.string().max(128)).max(32).optional(), url: z.string().max(4_096).optional(), mapping: z.unknown() })]),
  embeddings: z.looseObject({ connectionId: z.string().max(256), model: z.string().max(256) }).optional().catch(undefined),
})
export type MemorySettings = z.infer<typeof MemorySettingsSchema>

/** `check.run`: one check of a worktree. */

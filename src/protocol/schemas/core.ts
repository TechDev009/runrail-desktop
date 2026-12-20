import { z } from "zod"

/**
 * Bounded schemas for everything the renderer reads from the host. Every engine payload is
 * parsed before use; unknown event types are rejected (counted, never rendered).
 */

export const MAX_TEXT = 1024 * 1024
export const MAX_PATH = 4096

export const Id = z.string().min(1).max(256)
export const Code = z.string().max(128)
/** Lines a file write added or removed. */
const LineCount = z.number().int().min(0).max(10_000_000)
export const PathText = z.string().max(MAX_PATH)

export const ErrorSchema = z.looseObject({ code: Code.optional(), message: z.string().max(4096).optional() })

// The optional extras below drop on their own when malformed, so one bad field never turns the questions into a plain approval.
const QuestionNumber = z.number().optional().catch(undefined)

export const QuestionOptionSchema = z.looseObject({
  label: z.string().min(1).max(200),
  description: z.string().max(500).optional(),
  recommended: z.literal(true).optional().catch(undefined),
  preview: z.string().max(8000).optional().catch(undefined),
})
export type QuestionOption = z.infer<typeof QuestionOptionSchema>

/** A question a coding tool asks the person (Claude Code's AskUserQuestion, Codex's request_user_input, an MCP form's field). */
export const QuestionSchema = z.looseObject({
  id: Id,
  question: z.string().min(1).max(1000),
  header: z.string().max(64).optional(),
  description: z.string().max(500).optional().catch(undefined),
  // Absent is a choice question; an unknown kind is asked as one.
  kind: z.enum(["text", "number"]).optional().catch(undefined),
  options: z.array(QuestionOptionSchema).max(8),
  multiSelect: z.boolean().optional(),
  other: z.boolean().optional(),
  secret: z.boolean().optional(),
  placeholder: z.string().max(200).optional().catch(undefined),
  min: QuestionNumber,
  max: QuestionNumber,
  step: z.number().positive().optional().catch(undefined),
  defaultValue: QuestionNumber,
  unit: z.string().max(16).optional().catch(undefined),
})
export type Question = z.infer<typeof QuestionSchema>
// Malformed questions leave a plain approval, never a dropped one nobody can answer.
const Questions = z.array(QuestionSchema).min(1).max(8).optional().catch(undefined)
const Answers = z.record(Id, z.array(z.string().max(2000)).max(9)).optional().catch(undefined)
const Withdrawn = z.literal(true).optional().catch(undefined)
/** The tool may be asked for more questions instead of all the answers; the person did, with an optional note. */
const TakesFollowUp = z.literal(true).optional().catch(undefined)
const FollowedUp = z.literal(true).optional().catch(undefined)
const FollowUpNote = z.string().max(2000).optional().catch(undefined)

export const SessionStatusSchema = z.enum(["idle", "running", "waiting", "completed", "failed", "stopped"])
export type SessionStatus = z.infer<typeof SessionStatusSchema>

export const SnapshotSchema = z.looseObject({
  id: Id,
  backend: z.string().max(128),
  cwd: PathText.optional(),
  status: SessionStatusSchema,
  createdAt: z.number().optional(),
  updatedAt: z.number().optional(),
  lastSeq: z.number().int().optional(),
  activeTurnId: Id.optional(),
  capabilities: z.array(z.string().max(128)).max(512).optional(),
})
export type Snapshot = z.infer<typeof SnapshotSchema>

export const TOOL_KINDS = ["read", "write", "edit", "patch", "shell", "search", "list", "web", "agent", "plan", "verify", "mcp", "other"] as const
export type ToolKind = (typeof TOOL_KINDS)[number]
/** What a shell or verify call is for; the engine names it only when the call's status is that work's. */
export const COMMAND_INTENTS = ["test", "build", "lint", "typecheck", "commit", "push", "pr"] as const
export type CommandIntent = (typeof COMMAND_INTENTS)[number]

export const PlanStepSchema = z.looseObject({
  text: z.string().max(2048),
  status: z.enum(["pending", "in_progress", "completed"]).catch("pending"),
})
export type PlanStep = z.infer<typeof PlanStepSchema>

export const ToolPresentationSchema = z.looseObject({
  kind: z.enum(TOOL_KINDS).catch("other"),
  title: z.string().max(1024),
  path: PathText.optional(),
  paths: z.array(PathText).max(256).optional(),
  command: z.string().max(16 * 1024).optional(),
  intent: z.enum(COMMAND_INTENTS).optional().catch(undefined),
  query: z.string().max(4096).optional(),
  url: z.string().max(MAX_PATH).optional(),
  server: z.string().max(256).optional(),
  tool: z.string().max(256).optional(),
  edits: z.array(z.looseObject({ oldText: z.string().max(128 * 1024), newText: z.string().max(128 * 1024) })).max(32).optional(),
  content: z.string().max(128 * 1024).optional(),
  plan: z.array(PlanStepSchema).max(128).optional(),
  // Lines a coding tool's file change adds and removes; a bad count is dropped, not the row.
  additions: LineCount.optional().catch(undefined),
  deletions: LineCount.optional().catch(undefined),
  truncated: z.boolean().optional(),
})
export type ToolPresentation = z.infer<typeof ToolPresentationSchema>

const EventBase = {
  sessionId: z.string().max(256).optional(),
  seq: z.number().int().min(0),
  at: z.number(),
}

const Reviewer = z.enum(["codex", "claude-code"])

/** A call the coding tool's own reviewer, rules, or mode decided without asking the person. */
const ReviewFields = {
  reviewId: Id,
  reviewer: Reviewer,
  decision: z.enum(["reviewing", "approved", "denied", "timed-out", "aborted"]),
  action: z.string().max(64),
  capability: z.string().max(256),
  risk: z.enum(["low", "medium", "high", "critical"]).optional().catch(undefined),
  source: z.enum(["reviewer", "rule", "mode"]).optional().catch(undefined),
  detail: z.string().max(1024).optional(),
  rationale: z.string().max(4096).optional(),
}
const ReviewerNoticeKind = z.enum(["unavailable", "warning"])

/** A coding tool's retry of a failed request: counts, the HTTP status, and the tool's kind of error. */
const ApiRetryFields = {
  attempt: z.number().int().min(1).max(1_000),
  maxRetries: z.number().int().min(0).max(1_000),
  delayMs: z.number().int().min(0).max(86_400_000),
  status: z.number().int().min(100).max(599).optional().catch(undefined),
  error: z.string().regex(/^[a-z_]{1,40}$/).optional().catch(undefined),
  waitedMs: z.number().int().min(0).max(86_400_000).optional().catch(undefined),
}
export type ApiRetry = { readonly attempt: number; readonly maxRetries: number; readonly delayMs: number; readonly status?: number; readonly error?: string; readonly waitedMs?: number }

export const AgentEventSchema = z.discriminatedUnion("type", [
  z.looseObject({ ...EventBase, type: z.literal("session.started"), snapshot: SnapshotSchema }),
  z.looseObject({ ...EventBase, type: z.literal("session.updated"), snapshot: SnapshotSchema }),
  z.looseObject({ ...EventBase, type: z.literal("session.completed"), snapshot: SnapshotSchema }),
  z.looseObject({
    ...EventBase,
    type: z.literal("turn.started"),
    turnId: Id,
    prompt: z.string().max(MAX_TEXT),
    /** Selection used for this run. Older engines omit these fields. */
    backend: z.string().max(128).optional(),
    model: z.string().max(256).optional(),
    connectionId: z.string().max(256).optional(),
  }),
  z.looseObject({ ...EventBase, type: z.literal("assistant.delta"), turnId: Id, text: z.string().max(MAX_TEXT) }),
  z.looseObject({ ...EventBase, type: z.literal("assistant.message"), turnId: Id, text: z.string().max(MAX_TEXT) }),
  z.looseObject({
    ...EventBase,
    type: z.literal("tool.started"),
    turnId: Id,
    callId: Id,
    name: z.string().max(256),
    input: z.unknown().optional(),
    presentation: ToolPresentationSchema.optional(),
  }),
  z.looseObject({ ...EventBase, type: z.literal("tool.delta"), turnId: Id, callId: Id, text: z.string().max(MAX_TEXT) }),
  z.looseObject({
    ...EventBase,
    type: z.literal("tool.completed"),
    turnId: Id,
    callId: Id,
    name: z.string().max(256),
    ok: z.boolean(),
    output: z.unknown().optional(),
    error: ErrorSchema.optional(),
  }),
  z.looseObject({
    ...EventBase,
    type: z.literal("approval.required"),
    turnId: Id,
    approvalId: Id,
    action: z.string().max(16 * 1024),
    capability: z.string().max(256),
    reason: z.string().max(4096).optional(),
    questions: Questions,
    takesFollowUp: TakesFollowUp,
  }),
  z.looseObject({
    ...EventBase,
    type: z.literal("approval.resolved"),
    turnId: Id.optional(),
    approvalId: Id,
    approved: z.boolean(),
    reason: z.string().max(4096).optional(),
    answers: Answers,
    withdrawn: Withdrawn,
    followUp: FollowedUp,
    note: FollowUpNote,
  }),
  z.looseObject({
    ...EventBase,
    type: z.literal("repair.required"),
    turnId: Id.optional(),
    task: z.looseObject({ id: z.string().max(256).optional(), reason: z.string().max(4096).optional(), verification: z.string().max(64).optional() }),
  }),
  z.looseObject({ ...EventBase, type: z.literal("verification.completed"), name: z.string().max(256), ok: z.boolean(), report: z.unknown().optional() }),
  z.looseObject({ ...EventBase, type: z.literal("memory.compacted"), before: z.number(), after: z.number(), reason: z.string().max(64) }),
  z.looseObject({ ...EventBase, type: z.literal("extension.reloaded"), revision: z.string().max(256).optional(), rolledBack: z.boolean().optional() }),
  z.looseObject({ ...EventBase, type: z.literal("session.failed"), error: ErrorSchema, recoverable: z.boolean().optional() }),
  z.looseObject({ ...EventBase, type: z.literal("session.stopped"), reason: z.string().max(4096).optional() }),
])
export type AgentEvent = z.infer<typeof AgentEventSchema>

const LiveBase = {
  version: z.unknown().optional(),
  sessionId: z.string().max(256).optional(),
  liveSeq: z.number().int().min(0),
  at: z.number().optional(),
  afterSeq: z.number().int().optional(),
}

const Count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER)

/** Work an agent left running (a subagent or a shell command). The engine redacts labels before they leave it. */
export const BackgroundEntrySchema = z.object({
  id: Id,
  kind: z.enum(["agent", "command"]),
  status: z.enum(["running", "completed", "failed", "stopped", "unknown"]),
  label: z.string().min(1).max(512),
  detail: z.string().max(2_048).optional(),
  agentType: z.string().max(128).optional(),
  callId: Id.optional(),
  foreground: z.boolean().optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
  exitCode: z.number().int().optional(),
  tokens: Count.optional(),
  toolUses: Count.optional(),
  durationMs: Count.optional(),
  stoppable: z.boolean(),
  stopHint: z.literal("turn").optional(),
  hasOutput: z.boolean(),
})
export type BackgroundEntry = z.infer<typeof BackgroundEntrySchema>

export const ListeningServerSchema = z.object({ port: z.number().int().min(1).max(65_535), host: z.string().max(256), process: z.string().max(256) })
export type ListeningServer = z.infer<typeof ListeningServerSchema>

export const BackgroundListSchema = z.object({
  entries: z.array(BackgroundEntrySchema).max(128),
  servers: z.array(ListeningServerSchema).max(256).optional(),
  serversAvailable: z.boolean().optional(),
  lastLiveSeq: z.number().int().optional(),
})

export const BackgroundOutputSchema = z.looseObject({ id: Id, text: z.string().max(MAX_TEXT), truncated: z.boolean().optional() })

export const BROWSER_ACTIONS = ["open", "snapshot", "screenshot", "click", "type", "press", "console", "network", "eval"] as const
export type BrowserAction = (typeof BROWSER_ACTIONS)[number]
const BrowserRequestId = z.string().regex(/^br-[0-9a-f]{32}$/)

/** What `browser.take` hands over: the parameters the engine checked, once. */
export const BrowserTaskSchema = z.looseObject({
  requestId: BrowserRequestId,
  action: z.enum(BROWSER_ACTIONS),
  params: z.record(z.string(), z.unknown()),
  expiresAt: z.number(),
  anySite: z.boolean().optional(),
})
export type BrowserTask = z.infer<typeof BrowserTaskSchema>

export const THREADS_ACTIONS = ["list", "read", "send"] as const
const ThreadsRequestId = z.string().regex(/^tr-[0-9a-f]{32}$/)

/** What `threads.take` hands over: the parameters the engine checked, once. */
export const ThreadsTaskSchema = z.looseObject({
  requestId: ThreadsRequestId,
  action: z.enum(THREADS_ACTIONS),
  params: z.record(z.string(), z.unknown()),
  expiresAt: z.number(),
})
export type ThreadsTask = z.infer<typeof ThreadsTaskSchema>

export const COMPUTER_ACTIONS = ["apps", "screenshot", "click", "type", "key", "scroll"] as const
const ComputerRequestId = z.string().regex(/^cu-[0-9a-f]{32}$/)
export const ComputerTaskSchema = z.looseObject({
  requestId: ComputerRequestId,
  action: z.enum(COMPUTER_ACTIONS),
  params: z.record(z.string(), z.unknown()),
  expiresAt: z.number(),
})
export type ComputerTask = z.infer<typeof ComputerTaskSchema>

export const LiveFrameSchema = z.discriminatedUnion("type", [
  /** The agent asked for the browser; the frame carries no parameters, and a replay finds nothing to take. */
  z.looseObject({ ...LiveBase, type: z.literal("browser.request"), requestId: BrowserRequestId, action: z.enum(BROWSER_ACTIONS) }),
  /** Browser use is on, but this Codex conversation started without the tools. */
  z.looseObject({ ...LiveBase, type: z.literal("browser.notice"), code: z.literal("BROWSER_TOOLS_UNAVAILABLE") }),
  /** The agent asked about or messaged another thread; like `browser.request`, it carries no parameters. */
  z.looseObject({ ...LiveBase, type: z.literal("threads.request"), requestId: ThreadsRequestId, action: z.enum(THREADS_ACTIONS) }),
  /** The agent asked to see or use an app on this Mac; like `browser.request`, it carries no parameters. */
  z.looseObject({ ...LiveBase, type: z.literal("computer.request"), requestId: ComputerRequestId, action: z.enum(COMPUTER_ACTIONS) }),
  z.looseObject({ ...LiveBase, type: z.literal("reasoning.delta"), turnId: Id.optional(), parentCallId: Id.optional(), itemId: Id.optional(), text: z.string().max(MAX_TEXT) }),
  z.looseObject({ ...LiveBase, type: z.literal("reasoning.completed"), turnId: Id.optional(), parentCallId: Id.optional(), itemId: Id.optional(), text: z.string().max(MAX_TEXT).optional() }),
  z.looseObject({
    ...LiveBase,
    type: z.literal("plan.updated"),
    turnId: Id.optional(),
    callId: Id.optional(),
    explanation: z.string().max(8192).optional(),
    steps: z.array(PlanStepSchema).max(128),
  }),
  z.looseObject({
    ...LiveBase,
    type: z.literal("agent.spawned"),
    turnId: Id.optional(),
    callId: Id,
    parentCallId: Id.optional(),
    title: z.string().max(1024),
    agentType: z.string().max(128).optional(),
  }),
  z.looseObject({ ...LiveBase, type: z.literal("agent.completed"), turnId: Id.optional(), callId: Id, ok: z.boolean() }),
  z.looseObject({ ...LiveBase, type: z.literal("lineage"), parentCallId: Id, callId: Id.optional(), eventSeq: z.number().int().optional() }),
  z.looseObject({ ...LiveBase, type: z.literal("background.state"), entry: BackgroundEntrySchema }),
  /** A reasoning level the model refused; the turn went out without one. */
  z.looseObject({ ...LiveBase, type: z.literal("model.notice"), turnId: Id.optional(), code: z.literal("THINKING_REFUSED"), thinking: z.enum(["off", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"]) }),
  /** A coding tool's request Runrail refused without asking. Codex shows only its own fixed words, so this line is the why. */
  z.looseObject({ ...LiveBase, type: z.literal("request.refused"), turnId: Id.optional(), source: z.enum(["codex", "claude-code"]), message: z.string().min(1).max(1024) }),
  /** The shared protocol takes only its own event types, so a coding tool's reviews come as live frames; the engine records them too. */
  z.looseObject({ ...LiveBase, type: z.literal("approval.reviewed"), turnId: Id.optional(), ...ReviewFields }),
  z.looseObject({ ...LiveBase, type: z.literal("reviewer.notice"), turnId: Id.optional(), reviewer: Reviewer, notice: ReviewerNoticeKind, message: z.string().max(4096).optional() }),
  /** Claude Code waiting to retry a request; recorded by the engine like a review. */
  z.looseObject({ ...LiveBase, type: z.literal("api.retry"), turnId: Id.optional(), source: z.literal("claude-code"), ...ApiRetryFields }),
  /** Counts only: the latest request's prompt plus answer, against the model's window. */
  z.looseObject({ ...LiveBase, type: z.literal("context.usage"), turnId: Id.optional(), usedTokens: z.number().int().min(0).max(20_000_000), windowTokens: z.number().int().min(1).max(20_000_000).optional(), autoCompactAt: z.number().int().min(1).max(20_000_000).optional(), estimated: z.boolean() }),
  /** Shares of a Codex or Claude Code subscription used, per window. Account-wide, so no turn. */
  z.looseObject({
    ...LiveBase,
    type: z.literal("plan.limits"),
    source: z.enum(["codex", "claude-code"]),
    plan: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
    windows: z
      .array(
        z
          .object({
            id: z.enum(["five-hour", "weekly", "weekly-opus", "weekly-sonnet", "weekly-model", "primary", "secondary"]),
            /** A `weekly-model` window's model, as the vendor's server names it, such as `Fable`. */
            model: z
              .string()
              .min(1)
              .max(40)
              .regex(/^[^\p{C}]+$/u)
              .optional(),
            usedPercent: z.number().min(0).max(100),
            resetsAt: z.number().int().positive().optional(),
            windowMinutes: z.number().int().positive().max(44_640).optional(),
          })
          .refine((window) => (window.id === "weekly-model") === (window.model !== undefined)),
      )
      .min(1)
      .max(12),
    /** Whether extra usage can serve requests past a used-up window, when the tool says. */
    extraUsage: z.boolean().optional().catch(undefined),
  }),
])
export type LiveFrame = z.infer<typeof LiveFrameSchema>
export type ReviewFrame = Extract<LiveFrame, { readonly type: "approval.reviewed" }>

/** Items from `session.conversation.read`, rebuilt by the engine from its transcript store. */
const ConversationBase = {
  id: Id,
  seq: z.number().int(),
  at: z.number(),
  turnId: Id.optional(),
  /** Selection used for this run when the engine recorded it. */
  backend: z.string().max(128).optional(),
  model: z.string().max(256).optional(),
  connectionId: z.string().max(256).optional(),
}
export const ConversationItemSchema = z.discriminatedUnion("kind", [
  z.looseObject({ ...ConversationBase, kind: z.literal("user"), text: z.string().max(MAX_TEXT), attachments: z.number().int().min(0).max(64).optional(), steer: z.boolean().optional() }),
  z.looseObject({ ...ConversationBase, kind: z.literal("assistant"), text: z.string().max(MAX_TEXT), partial: z.boolean().optional() }),
  z.looseObject({
    ...ConversationBase,
    kind: z.literal("tool"),
    callId: Id,
    name: z.string().max(256),
    presentation: ToolPresentationSchema,
    status: z.enum(["running", "ok", "failed"]),
    errorCode: Code.optional(),
    output: z.string().max(MAX_TEXT).optional(),
    additions: LineCount.optional(),
    deletions: LineCount.optional(),
    created: z.boolean().optional(),
  }),
  z.looseObject({
    ...ConversationBase,
    kind: z.literal("approval"),
    approvalId: Id,
    action: z.string().max(16 * 1024),
    capability: z.string().max(256),
    reason: z.string().max(4096).optional(),
    status: z.enum(["pending", "approved", "rejected"]),
    questions: Questions,
    answers: Answers,
    withdrawn: Withdrawn,
    denial: z.string().max(4096).optional().catch(undefined),
    takesFollowUp: TakesFollowUp,
    followUp: FollowedUp,
    note: FollowUpNote,
  }),
  z.looseObject({ ...ConversationBase, kind: z.literal("review"), ...ReviewFields }),
  z.looseObject({ ...ConversationBase, kind: z.literal("notice"), level: z.enum(["info", "error"]), code: Code, name: z.string().max(256).optional(), message: z.string().max(4096).optional(), inTool: z.literal(true).optional(), turns: z.number().int().min(1).optional(), retry: z.object(ApiRetryFields).optional().catch(undefined) }),
])
export type ConversationItem = z.infer<typeof ConversationItemSchema>

export const ConversationSchema = z.looseObject({
  sessionId: z.string().max(256).optional(),
  source: z.enum(["live", "transcript"]).optional(),
  items: z.array(z.unknown()).max(8192),
  truncated: z.boolean().optional(),
  lastSeq: z.number().int(),
})
export type Conversation = z.infer<typeof ConversationSchema>

/** `session.snapshot`: whether the engine is in a turn right now. */
export const ControlStateSchema = z.looseObject({ active: z.boolean(), historyUnavailable: z.boolean().optional().catch(undefined) })

/** `live.frames`, read for its cursor only. */
export const LiveCursorSchema = z.looseObject({ lastLiveSeq: z.number().int().min(0) })


import { z } from "zod"
import { PathText } from "./core"
import { RunState, ScheduleSchema, SetupRoleSchema } from "./automation"

export const CheckResultSchema = z.looseObject({
  id: z.string().max(64),
  exitCode: z.number().int().optional(),
  passed: z.boolean(),
  timedOut: z.boolean().catch(false),
  stopped: z.boolean().catch(false),
  durationMs: z.number().nonnegative(),
  tail: z.string().max(256 * 1024).catch(""),
  truncated: z.boolean().catch(false),
  counts: z
    .object({ runner: z.string().max(20), passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), total: z.number().int().nonnegative() })
    .optional()
    .catch(undefined),
})
export type CheckResult = z.infer<typeof CheckResultSchema>

export const TextHash = z.string().regex(/^[0-9a-f]{64}$/)
export const WorkspaceReadSchema = z.looseObject({ path: PathText, bytes: z.number().optional(), content: z.string().max(16 * 1024 * 1024), truncated: z.boolean().optional(), hash: TextHash.optional() })
/** What `workspace.write` answers: the saved text's hash, the base for the next save. */
export const WorkspaceWriteSchema = z.looseObject({ path: PathText, bytes: z.number(), hash: TextHash })

export const CAPABILITY_STATES = ["available", "configurable", "unavailable"] as const
export type CapabilityState = (typeof CAPABILITY_STATES)[number]

function capabilityState(value: unknown): CapabilityState {
  const status = typeof value === "object" && value !== null && "status" in value ? (value as { status?: unknown }).status : value
  if (status === true || status === "available") return "available"
  return status === "configurable" ? "configurable" : "unavailable"
}

/**
 * The handshake contract. The engine sends capability names as a list plus a `capabilityStatus`
 * map; both (and the older name-to-status record) are normalized to one name-to-state record.
 */
export const ContractSchema = z
  .looseObject({
    protocol: z.number().optional(),
    apiVersion: z.string().max(32).optional(),
    runrailVersion: z.string().max(64).optional(),
    capabilities: z.union([z.array(z.string().max(128)).max(512), z.record(z.string().max(128), z.unknown())]).optional(),
    capabilityStatus: z.record(z.string().max(128), z.unknown()).optional(),
  })
  .transform(({ capabilities, capabilityStatus, ...rest }) => {
    const states: Record<string, CapabilityState> = {}
    if (Array.isArray(capabilities)) for (const name of capabilities) states[name] = "available"
    else for (const [name, value] of Object.entries(capabilities ?? {})) states[name] = capabilityState(value)
    for (const [name, value] of Object.entries(capabilityStatus ?? {})) states[name] = capabilityState(value)
    return { ...rest, capabilities: states }
  })
export type Contract = z.infer<typeof ContractSchema>

/** Returns whether a contract capability is available. Unknown capabilities are unavailable. */
export function hasCapability(contract: Contract | undefined, name: string): boolean {
  return contract?.capabilities[name] === "available"
}

export function parseOr<T>(schema: z.ZodType<T>, value: unknown): T | undefined {
  const result = schema.safeParse(value)
  return result.success ? result.data : undefined
}

export const SkillSchema = z.looseObject({
  id: z.string().min(1).max(256),
  name: z.string().max(256).optional(),
  description: z.string().max(2048).optional(),
  scope: z.string().max(64).optional(),
  enabled: z.boolean().optional(),
})
export type Skill = z.infer<typeof SkillSchema>

export const AgentInfoSchema = z.looseObject({
  id: z.string().min(1).max(256),
  role: z.string().max(128).optional(),
  description: z.string().max(2048).optional(),
  capabilities: z.array(z.string().max(64)).max(64).optional(),
})
export type AgentInfo = z.infer<typeof AgentInfoSchema>

export const PluginEntrySchema = z.looseObject({
  manifest: z.looseObject({
    id: z.string().min(1).max(256),
    version: z.string().max(64).optional(),
    mode: z.string().max(64).optional(),
    description: z.string().max(2048).optional(),
    icon: z.string().max(2_048).optional(),
    capabilities: z.array(z.string().max(128)).max(128).optional(),
    permissions: z.array(z.enum(["filesystem.read", "filesystem.write", "process.exec", "network.request", "credentials.read"])).max(16).optional(),
    contributes: z.array(z.string().max(64)).max(64).optional(),
  }),
  enabled: z.boolean().optional(),
  previousVersion: z.string().max(64).optional(),
})
export type PluginEntry = z.infer<typeof PluginEntrySchema>

export const PiMigrationPlanSchema = z.object({
  version: z.literal(1),
  packageId: z.string().min(1).max(128),
  packageVersion: z.string().min(1).max(64),
  nativeResources: z.number().int().nonnegative().max(16_384),
  callerOwnedResources: z.number().int().nonnegative().max(16_384),
  requiresManualMigration: z.boolean(),
  nextAction: z.enum(["load-native-resources", "author-runrail-plugin-or-use-pi-pass-through"]),
  steps: z.array(z.object({
    id: z.string().min(1).max(4_128),
    kind: z.enum(["extension", "skill", "prompt", "theme"]),
    path: z.string().min(1).max(4_096),
    activation: z.enum(["native", "caller-owned"]),
    status: z.enum(["ready", "manual-review"]),
    action: z.enum(["load-skill", "map-prompt-template", "load-theme", "author-runrail-plugin"]),
    target: z.string().min(1).max(256),
    reason: z.string().max(512).optional(),
  })).max(16_384),
})
export type PiMigrationPlan = z.infer<typeof PiMigrationPlanSchema>
export const PiMigrationResponseSchema = z.object({ migration: PiMigrationPlanSchema })

export const PiRuntimeStatusSchema = z.object({
  available: z.boolean(),
  revision: z.string().max(64).optional(),
  discovered: z.array(z.string().max(4_096)).max(256).default([]),
  installedPackages: z.array(z.object({
    source: z.string().max(512),
    scope: z.enum(["project", "user"]),
    version: z.string().max(64).optional(),
    description: z.string().max(512).optional(),
    icon: z.string().max(100_000).optional(),
    extensionPaths: z.array(z.string().max(1_024)).max(32).optional(),
  })).max(256).default([]),
  extensions: z.array(z.object({
    id: z.string().max(128),
    path: z.string().max(4_096).optional(),
    active: z.boolean(),
  })).max(64).default([]),
  commands: z.array(z.object({ name: z.string().max(128) })).max(256).default([]),
  shortcuts: z.array(z.object({ key: z.string().max(64) })).max(256).default([]),
  tools: z.array(z.object({
    name: z.string().max(128),
    active: z.boolean(),
  })).max(256).default([]),
  providers: z.array(z.object({
    name: z.string().max(128),
    hasAdapter: z.boolean(),
  })).max(256).default([]),
  renderers: z.array(z.object({ id: z.string().max(128), kind: z.enum(["message", "entry", "markdown"]) })).max(256).default([]),
  uiContributions: z.number().int().nonnegative().max(256).default(0),
  ui: z.object({
    header: z.string().max(512).optional(),
    title: z.string().max(256).optional(),
    workingMessage: z.string().max(512).optional(),
    theme: z.string().max(128).optional(),
  }).optional(),
  entriesCount: z.number().int().nonnegative().default(0),
})
export type PiRuntimeStatus = z.infer<typeof PiRuntimeStatusSchema>

export const PiRegistryPackageSchema = z.object({
  name: z.string().min(1).max(256),
  version: z.string().min(1).max(64),
  description: z.string().max(1_024).optional(),
  author: z.string().max(128).optional(),
  date: z.string().max(64).optional(),
  keywords: z.array(z.string().max(64)).max(16).default([]),
  links: z.object({
    npm: z.string().max(2_048).optional(),
    repository: z.string().max(2_048).optional(),
    homepage: z.string().max(2_048).optional(),
  }).default({}),
})
export type PiRegistryPackage = z.infer<typeof PiRegistryPackageSchema>

export const PiRegistrySearchResponseSchema = z.object({
  total: z.number().int().nonnegative(),
  packages: z.array(PiRegistryPackageSchema).max(50),
})

export const PiRegistryInstallResponseSchema = z.object({
  source: z.string().max(516),
  output: z.string().max(32_000),
  discovered: z.array(z.string().max(4_096)).max(256).default([]),
  installedPackages: z.array(z.object({
    source: z.string().max(512),
    scope: z.enum(["project", "user"]),
    version: z.string().max(64).optional(),
    description: z.string().max(512).optional(),
    icon: z.string().max(100_000).optional(),
    extensionPaths: z.array(z.string().max(1_024)).max(32).optional(),
  })).max(256).default([]),
})

export const PackageEntrySchema = z.looseObject({
  manifest: z.looseObject({
    id: z.string().min(1).max(256),
    version: z.string().max(64).optional(),
    displayName: z.string().max(256).optional(),
    packageType: z.string().max(64).optional(),
    description: z.string().max(2048).optional(),
    publisher: z.string().max(256).optional(),
    tags: z.array(z.string().max(64)).max(32).optional(),
  }),
  enabled: z.boolean().optional(),
  active: z.boolean().optional(),
})
export type PackageEntry = z.infer<typeof PackageEntrySchema>

export const MetricsSchema = z.looseObject({
  modelCalls: z.number().optional(),
  cacheHits: z.number().optional(),
  cacheMisses: z.number().optional(),
  runs: z.number().optional(),
  successfulRuns: z.number().optional(),
  repairs: z.number().optional(),
  inputTokens: z.number().optional(),
  outputTokens: z.number().optional(),
  costUsd: z.number().optional(),
  toolCalls: z.number().optional(),
  elapsedMs: z.number().optional(),
})
export type Metrics = z.infer<typeof MetricsSchema>

/** Parses a list response, dropping malformed entries instead of failing the whole list. */
export function parseList<T>(schema: z.ZodType<T>, value: unknown, max = 1_000): T[] {
  const items = Array.isArray(value) ? value : typeof value === "object" && value !== null && Array.isArray((value as { items?: unknown }).items) ? (value as { items: unknown[] }).items : []
  const out: T[] = []
  for (const item of items.slice(0, max)) {
    const parsed = schema.safeParse(item)
    if (parsed.success) out.push(parsed.data)
  }
  return out
}

/** GitHub webhook metadata accepted by the desktop relay client; log bodies and credentials are excluded. */
export const GithubRelayEventSchema = z.looseObject({
  deliveryId: z.string().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  event: z.enum(["check_run.completed", "workflow_run.completed", "pull_request.closed", "pull_request.synchronize"]),
  repository: z.string().min(3).max(205).regex(/^[A-Za-z0-9_.-]+[/][A-Za-z0-9_.-]+$/),
  prNumber: z.number().int().positive(),
  headSha: z.string().regex(/^[a-fA-F0-9]{40,64}$/),
  runId: z.number().int().positive().optional(),
  attempt: z.number().int().positive().optional(),
  conclusion: z.string().max(64).optional(),
  occurredAt: z.string().max(40).refine((value) => Number.isFinite(Date.parse(value))),
})
export type GithubRelayEvent = z.infer<typeof GithubRelayEventSchema>

export const GithubRelayEventsSchema = z.looseObject({ events: z.array(z.unknown()).max(100) })

// Bots --------------------------------------------------------------------------------

export const BotTriggerKindSchema = z.enum(["manual", "schedule", "github-issue-opened", "pr-opened", "pr-review-requested", "webhook"])
export type BotTriggerKind = z.infer<typeof BotTriggerKindSchema>

export const BotTriggerSchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("manual") }),
  z.looseObject({ kind: z.literal("schedule"), schedule: ScheduleSchema }),
  z.looseObject({ kind: z.literal("github-issue-opened"), labels: z.array(z.string().max(64)).max(10).optional().catch(undefined) }),
  z.looseObject({ kind: z.literal("pr-opened") }),
  z.looseObject({ kind: z.literal("pr-review-requested") }),
  z.looseObject({ kind: z.literal("webhook") }),
])
export type BotTrigger = z.infer<typeof BotTriggerSchema>

export const BotBudgetSchema = z.looseObject({
  maxMinutes: z.number().int().min(1).max(240),
  maxRunsPerHour: z.number().int().min(1).max(60),
})
export type BotBudget = z.infer<typeof BotBudgetSchema>

export const BotRunRecordSchema = z.looseObject({
  runId: z.string().max(128),
  trigger: BotTriggerKindSchema.catch("manual"),
  ref: z.string().max(128).optional().catch(undefined),
  state: RunState,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  error: z.string().max(64).optional().catch(undefined),
})
export type BotRunRecord = z.infer<typeof BotRunRecordSchema>

export const BotSchema = z.looseObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  state: z.enum(["on", "off"]),
  trigger: BotTriggerSchema,
  role: SetupRoleSchema,
  where: z.enum(["worktree", "checkout"]),
  readOnly: z.literal(true).optional().catch(undefined),
  budget: BotBudgetSchema,
  project: z.string().max(256).optional(),
  root: z.string().max(1_024).optional(),
  memoryScope: z.string().min(1).max(80),
  createdAt: z.number(),
  updatedAt: z.number(),
  enabledAt: z.number().optional(),
  firedAt: z.number().optional(),
  runs: z
    .array(z.unknown())
    .max(30)
    .catch([])
    .transform((items) => parseList(BotRunRecordSchema, items, 30)),
})
export type BotInfo = z.infer<typeof BotSchema>

export const BotListSchema = z.looseObject({
  bots: z.array(z.unknown()).max(128).transform((items) => parseList(BotSchema, items, 128)),
})

export const BotDetailSchema = z.looseObject({
  bot: BotSchema,
  soul: z.string().max(16_000),
})
export type BotDetail = z.infer<typeof BotDetailSchema>

export const BotEnableSchema = z.looseObject({ bot: BotSchema })

export const BotSoulSchema = z.looseObject({
  id: z.string().min(1).max(64),
  soul: z.string().max(16_000),
})

export const BotTemplateSchema = z.looseObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  description: z.string().max(500),
  trigger: BotTriggerSchema,
  role: SetupRoleSchema,
  where: z.enum(["worktree", "checkout"]),
  readOnly: z.literal(true).optional().catch(undefined),
  budget: BotBudgetSchema,
  soul: z.string().max(16_000),
})
export type BotTemplate = z.infer<typeof BotTemplateSchema>

export const BotTemplatesSchema = z.looseObject({
  templates: z.array(z.unknown()).max(32).transform((items) => parseList(BotTemplateSchema, items, 32)),
})

export const BotRunStatusSchema = z.looseObject({
  runId: z.string().max(128),
  botId: z.string().max(64),
  botName: z.string().max(80),
  memoryScope: z.string().max(80),
  trigger: BotTriggerKindSchema.catch("manual"),
  ref: z.string().max(128).optional().catch(undefined),
  state: RunState,
  startedAt: z.number(),
  endedAt: z.number().optional(),
  worktree: z.string().max(64).optional(),
  setupRunId: z.string().max(80).optional(),
  error: z.looseObject({ code: z.string().max(64), message: z.string().max(500) }).optional(),
})
export type BotRunStatus = z.infer<typeof BotRunStatusSchema>

export const BotRunListSchema = z.looseObject({
  runs: z.array(z.unknown()).max(64).transform((items) => parseList(BotRunStatusSchema, items, 64)),
})

export const BotDeleteSchema = z.looseObject({ deleted: z.boolean() })

// Orca Plugins ------------------------------------------------------------------------

export const OrcaExecutionProfileSchema = z.enum(["data", "declarative", "sandboxed-ui", "trusted-worker"])
export type OrcaExecutionProfile = z.infer<typeof OrcaExecutionProfileSchema>

export const OrcaCompatibilityLevelSchema = z.enum(["supported", "partial", "unsupported"])
export type OrcaCompatibilityLevel = z.infer<typeof OrcaCompatibilityLevelSchema>

export const OrcaCatalogSourceSchema = z.looseObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  url: z.string().min(1).max(2_048),
  ref: z.string().min(1).max(128),
  builtIn: z.boolean(),
})
export type OrcaCatalogSource = z.infer<typeof OrcaCatalogSourceSchema>

export const OrcaCatalogReleaseSchema = z.looseObject({
  version: z.string().min(1).max(64),
  commit: z.string().min(1).max(64),
  contentHash: z.string().min(1).max(128),
  execution: OrcaExecutionProfileSchema.optional(),
  minOrca: z.string().max(64).optional(),
  contributions: z.array(z.string().max(64)).max(32).default([]),
  capabilities: z.array(z.string().max(64)).max(64).default([]),
})
export type OrcaCatalogRelease = z.infer<typeof OrcaCatalogReleaseSchema>

export const OrcaCatalogPluginSchema = z.looseObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  description: z.string().max(1_024).optional(),
  catalogId: z.string().min(1).max(64),
  catalogName: z.string().min(1).max(128),
  categories: z.array(z.string().max(64)).max(16).default([]),
  source: z.looseObject({
    kind: z.literal("git"),
    url: z.string().min(1).max(2_048),
    ref: z.string().max(128).optional(),
    path: z.string().max(256).optional(),
  }),
  latest: OrcaCatalogReleaseSchema,
  compatibility: OrcaCompatibilityLevelSchema,
  compatibilityReason: z.string().max(512).optional(),
})
export type OrcaCatalogPlugin = z.infer<typeof OrcaCatalogPluginSchema>

export const OrcaCatalogSearchResponseSchema = z.looseObject({
  total: z.number().int().nonnegative(),
  plugins: z.array(OrcaCatalogPluginSchema).max(50).default([]),
  catalogs: z.array(OrcaCatalogSourceSchema).max(32).default([]),
})
export type OrcaCatalogSearchResponse = z.infer<typeof OrcaCatalogSearchResponseSchema>

export const OrcaInstalledPluginSchema = z.looseObject({
  id: z.string().min(1).max(128),
  scope: z.enum(["project", "user"]),
  enabled: z.boolean(),
  dir: z.string().max(4_096).optional(),
  contentHash: z.string().max(128),
  installedAt: z.number(),
  sourceUrl: z.string().max(2_048).optional(),
  commit: z.string().max(64).optional(),
  manifest: z.looseObject({
    manifestVersion: z.literal(2),
    id: z.string().min(1).max(128),
    name: z.string().min(1).max(128),
    version: z.string().min(1).max(64),
    execution: OrcaExecutionProfileSchema,
    description: z.string().max(1_024).optional(),
    capabilities: z.array(z.string().max(64)).max(64).default([]),
    contributes: z.looseObject({
      themes: z.array(z.looseObject({ id: z.string(), label: z.string(), path: z.string(), appearance: z.enum(["dark", "light"]).optional() })).default([]),
      syntaxes: z.array(z.looseObject({ id: z.string(), scopeName: z.string(), path: z.string(), extensions: z.array(z.string()).default([]), filenames: z.array(z.string()).default([]) })).default([]),
      mcpServers: z.array(z.looseObject({ name: z.string(), transport: z.enum(["http", "stdio"]), url: z.string().optional(), command: z.string().optional() })).default([]),
      agentHarnesses: z.array(z.looseObject({ id: z.string(), name: z.string(), command: z.string() })).default([]),
      panels: z.array(z.looseObject({ id: z.string(), title: z.string(), entry: z.string(), ui: z.enum(["html", "components"]), icon: z.string().optional() })).default([]),
      settings: z.array(z.looseObject({ key: z.string(), title: z.string(), type: z.enum(["boolean", "string", "number"]) })).default([]),
    }).default({ themes: [], syntaxes: [], mcpServers: [], agentHarnesses: [], panels: [], settings: [] }),
  }),
  compatibility: z.looseObject({
    level: OrcaCompatibilityLevelSchema,
    reasons: z.array(z.string().max(512)).default([]),
  }),
  settings: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])).default({}),
})
export type OrcaInstalledPlugin = z.infer<typeof OrcaInstalledPluginSchema>

export const OrcaPluginStatusSchema = z.looseObject({
  plugins: z.array(OrcaInstalledPluginSchema).max(256).default([]),
  mcpServers: z.array(z.looseObject({ pluginId: z.string(), name: z.string(), transport: z.enum(["http", "stdio"]), url: z.string().optional(), command: z.string().optional() })).default([]),
  harnesses: z.array(z.looseObject({ pluginId: z.string(), id: z.string(), name: z.string(), command: z.string(), tier: z.literal("terminal-only"), approvals: z.literal(false), evidence: z.literal(false) })).default([]),
  themes: z.array(z.looseObject({ pluginId: z.string(), id: z.string(), label: z.string(), path: z.string(), appearance: z.enum(["dark", "light"]).optional() })).default([]),
  syntaxes: z.array(z.looseObject({ pluginId: z.string(), id: z.string(), scopeName: z.string(), path: z.string(), extensions: z.array(z.string()).default([]), filenames: z.array(z.string()).default([]) })).default([]),
  panels: z.array(z.looseObject({ pluginId: z.string(), id: z.string(), title: z.string(), entry: z.string(), ui: z.literal("html"), capabilities: z.array(z.string()).default([]) })).default([]),
})
export type OrcaPluginStatus = z.infer<typeof OrcaPluginStatusSchema>

export const OrcaAssetResultSchema = z.looseObject({
  pluginId: z.string(),
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  mediaType: z.string(),
  content: z.string(),
})
export type OrcaAssetResult = z.infer<typeof OrcaAssetResultSchema>

export const OrcaPanelLoadResultSchema = z.looseObject({
  pluginId: z.string(),
  panelId: z.string(),
  title: z.string(),
  entry: z.string(),
  html: z.string(),
  capabilities: z.array(z.string()).default([]),
  settings: z.record(z.string(), z.union([z.boolean(), z.string(), z.number()])).default({}),
})
export type OrcaPanelLoadResult = z.infer<typeof OrcaPanelLoadResultSchema>

// MCP Registry ------------------------------------------------------------------------

export const McpRegistryServerSchema = z.looseObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  description: z.string().max(1_024).optional(),
  version: z.string().max(64).optional(),
  transport: z.enum(["http", "stdio"]),
  url: z.string().max(2_048).optional(),
  command: z.string().max(256).optional(),
  args: z.array(z.string().max(4_096)).max(32).optional(),
  envVars: z.array(z.string().max(64)).max(16).default([]),
  sourceUrl: z.string().max(2_048).optional(),
  packageIdentifier: z.string().max(256).optional(),
})
export type McpRegistryServer = z.infer<typeof McpRegistryServerSchema>

export const McpRegistrySearchResponseSchema = z.looseObject({
  total: z.number().int().nonnegative(),
  registryUrl: z.string().max(2_048),
  servers: z.array(McpRegistryServerSchema).max(50).default([]),
})
export type McpRegistrySearchResponse = z.infer<typeof McpRegistrySearchResponseSchema>

export const McpInstalledServerRecordSchema = z.looseObject({
  scope: z.enum(["project", "user"]),
  server: z.looseObject({
    name: z.string().min(1).max(64),
    transport: z.enum(["http", "stdio"]),
    url: z.string().max(2_048).optional(),
    bearerEnv: z.string().max(64).optional(),
    command: z.string().max(256).optional(),
    args: z.array(z.string()).optional(),
    env: z.array(z.string()).optional(),
    enabled: z.boolean().default(true),
  }),
})
export type McpInstalledServerRecord = z.infer<typeof McpInstalledServerRecordSchema>

// Skills Marketplace ------------------------------------------------------------------

export const SkillCatalogSourceSchema = z.looseObject({
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(128),
  url: z.string().min(1).max(2_048),
  ref: z.string().min(1).max(128),
  builtIn: z.boolean(),
})
export type SkillCatalogSource = z.infer<typeof SkillCatalogSourceSchema>

export const SkillCatalogEntrySchema = z.looseObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  description: z.string().max(1_024).optional(),
  catalogId: z.string().min(1).max(64),
  catalogName: z.string().min(1).max(128),
  tags: z.array(z.string().max(48)).max(16).default([]),
  version: z.string().max(64).optional(),
  hasScripts: z.boolean().optional(),
  source: z.looseObject({
    kind: z.enum(["git", "local"]),
    url: z.string().max(2_048).optional(),
    ref: z.string().max(128).optional(),
    path: z.string().max(256).optional(),
  }),
})
export type SkillCatalogEntry = z.infer<typeof SkillCatalogEntrySchema>

export const SkillCatalogSearchResponseSchema = z.looseObject({
  total: z.number().int().nonnegative(),
  skills: z.array(SkillCatalogEntrySchema).max(50).default([]),
  catalogs: z.array(SkillCatalogSourceSchema).max(32).default([]),
})
export type SkillCatalogSearchResponse = z.infer<typeof SkillCatalogSearchResponseSchema>


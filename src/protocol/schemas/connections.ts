import { z } from "zod"
import { Code } from "./core"

/** Same pattern the engine enforces for a connection id. */
export const ConnectionId = z.string().regex(/^[A-Za-z][A-Za-z0-9._:-]{0,255}$/)

/**
 * A stored connection (an API key, a shell variable, or a subscription sign-in) as the engine
 * reports it. The record never carries the key itself.
 */
export const ConnectionSchema = z.looseObject({
  reference: z.looseObject({
    accountId: ConnectionId,
    provider: z.string().min(1).max(128),
    label: z.string().max(256),
    authMode: z.string().min(1).max(64),
    preset: z.string().max(128).optional(),
    environmentName: z.string().max(128).optional(),
    baseUrl: z.string().max(2_048).optional(),
  }),
  status: z.enum(["unconfigured", "ready", "expired", "refreshing", "error", "revoked"]),
  statusCode: Code.optional(),
  expiresAt: z.number().optional(),
})
export type ConnectionRecord = z.infer<typeof ConnectionSchema>

/** A connection's chosen models, the first being its default. Absent: every model it lists. */
const ChosenModels = z.array(z.string().min(1).max(256)).min(1).max(256)

/**
 * `connection.list`: each connection's settings. A provider entry adds them to an account the
 * account methods also report; a tool entry is a coding tool with the login it runs as.
 */
export const ConnectionEntrySchema = z.discriminatedUnion("kind", [
  z.looseObject({ kind: z.literal("provider"), connectionId: ConnectionId, enabled: z.boolean(), models: ChosenModels.optional() }),
  z.looseObject({
    kind: z.literal("tool"),
    connectionId: ConnectionId,
    tool: z.string().min(1).max(64),
    label: z.string().min(1).max(160),
    authMode: z.enum(["subscription", "api-key"]),
    separateAccount: z.boolean().catch(false),
    enabled: z.boolean(),
    models: ChosenModels.optional(),
  }),
])
export type ConnectionEntry = z.infer<typeof ConnectionEntrySchema>

export const ConnectionDefaultSchema = z.looseObject({ connectionId: ConnectionId, model: z.string().min(1).max(256), usable: z.boolean().catch(true) })

/** How the engine asks an image model for a picture: OpenAI's images API, or a chat answer with an image. */
export const ImageRouteSchema = z.enum(["images", "chat"])

/** The image model the person picked from one of their connections. */
export const ImageChoiceSchema = z.looseObject({ connectionId: ConnectionId, model: z.string().min(1).max(256), route: ImageRouteSchema, usable: z.boolean().catch(true) })

export const ConnectionListingSchema = z.looseObject({
  connections: z.array(z.unknown()).max(4_352),
  default: ConnectionDefaultSchema.optional().catch(undefined),
  image: ImageChoiceSchema.optional().catch(undefined),
})

/**
 * `connection.status` for a coding-tool connection. It says whether the tool is installed and
 * signed in, or whether a key is stored, and never which account.
 */
export const ToolConnectionStatusSchema = z.looseObject({
  connectionId: ConnectionId,
  keyStored: z.boolean().optional(),
  installed: z.boolean().optional(),
  version: z.string().max(128).optional(),
  signedIn: z.boolean().optional(),
})

/**
 * `connection.loginCommand`: the tool's own sign-in for a terminal the person sees. Each part is
 * typed into a shell, so anything but a plain word or an absolute path is refused here.
 */
export const LoginCommandSchema = z.looseObject({
  command: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  args: z.array(z.string().regex(/^[A-Za-z0-9._=-]{1,64}$/)).max(8),
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/), z.string().min(1).max(4_096).regex(/^\/[^\0\n\r]*$/)).refine((env) => Object.keys(env).length <= 4),
})
export type LoginCommand = z.infer<typeof LoginCommandSchema>

/** `connection.loginRead`: what the tool's sign-in printed since `afterSeq`, for a terminal on screen. */
export const ToolLoginReadSchema = z.looseObject({
  chunks: z.array(z.looseObject({ seq: z.number().int().min(0), data: z.string().max(64 * 1024) })).max(2_048),
  nextSeq: z.number().int().min(0),
  closed: z.boolean(),
})

export const ConnectionModelSchema = z.looseObject({
  id: z.string().min(1).max(256),
  name: z.string().max(256).optional(),
  contextTokens: z.number().optional(),
  maxOutputTokens: z.number().optional(),
  reasoning: z.boolean().optional(),
  images: z.boolean().optional(),
  /** List price in US dollars per million tokens. A malformed price is dropped, not the model. */
  pricing: z
    .object({ inputUsdPerMillionTokens: z.number().min(0).max(100_000).optional(), outputUsdPerMillionTokens: z.number().min(0).max(100_000).optional() })
    .optional()
    .catch(undefined),
  /** `live`: the endpoint listed it. `snapshot`: only the engine's bundled data knows it. */
  source: z.enum(["live", "snapshot"]).optional(),
})
export type ConnectionModel = z.infer<typeof ConnectionModelSchema>

/** An image generator a connection's own list names. */
export const ImageModelSchema = z.looseObject({ id: z.string().min(1).max(256), name: z.string().max(256).optional(), route: ImageRouteSchema })
export type ImageModel = z.infer<typeof ImageModelSchema>

/** An embedding model a connection's own list names, for recall by meaning. */
export const EmbeddingModelSchema = z.looseObject({ id: z.string().min(1).max(256), name: z.string().max(256).optional() })
export type EmbeddingModel = z.infer<typeof EmbeddingModelSchema>

/** `connection.models`: what one connection can run, and whether its endpoint answered. */
export const ConnectionModelsSchema = z.looseObject({
  connectionId: ConnectionId,
  presetId: z.string().max(128),
  models: z.array(z.unknown()).max(2_000),
  /** Absent from an engine without image tools. */
  images: z.array(z.unknown()).max(500).optional().catch(undefined),
  /** Absent from an engine without recall by meaning. */
  embeddings: z.array(z.unknown()).max(500).optional().catch(undefined),
  live: z.looseObject({ ok: z.boolean(), code: Code }),
})

/** A provider a key can be added for. Its address is fixed by the engine, never by this window. */
export const ConnectionPresetSchema = z.looseObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(160),
  protocol: z.string().max(64).optional(),
  baseUrl: z.string().max(2_048).optional(),
  /** The shell variable this provider's key is conventionally kept in. */
  environment: z.string().max(128).optional(),
  models: z.enum(["list", "none"]).optional(),
  /** True for an address a plan sign-in leads to. It takes no pasted key, so it has no key form. */
  signInOnly: z.boolean().optional(),
})
export type ConnectionPreset = z.infer<typeof ConnectionPresetSchema>

/** A kind of custom address: which request format it speaks. */
export const CustomPresetSchema = z.looseObject({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(160),
  protocol: z.string().max(64).optional(),
})
export type CustomPreset = z.infer<typeof CustomPresetSchema>

/** `connection.presets`. */
export const ConnectionPresetsSchema = z.looseObject({
  presets: z.array(z.unknown()).max(512),
  custom: z.array(z.unknown()).max(32),
})

/** `connection.detect`: provider keys already set in the login shell. Names only, never values. */
export const DetectedConnectionSchema = z.looseObject({
  presetId: z.string().min(1).max(128),
  name: z.string().min(1).max(160),
  environmentName: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/),
})
export type DetectedConnection = z.infer<typeof DetectedConnectionSchema>
export const DetectedConnectionsSchema = z.looseObject({ detected: z.array(z.unknown()).max(512) })

/** A provider another coding tool is set up with. Addresses, model ids, and a variable name only. */
export const ImportableConnectionSchema = z.looseObject({
  source: z.enum(["codex", "pi", "opencode"]),
  id: z.string().min(1).max(64),
  name: z.string().min(1).max(80),
  baseUrl: z.string().regex(/^https?:\/\//).max(2_048),
  kind: z.enum(["preset", "local", "remote"]),
  presetId: z.string().min(1).max(128).optional(),
  environmentName: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/).optional(),
  environmentSet: z.boolean().optional(),
  models: z.array(z.string().min(1).max(256)).max(64).catch([]),
})
export type ImportableConnection = z.infer<typeof ImportableConnectionSchema>
export const ImportableConnectionsSchema = z.looseObject({ candidates: z.array(z.unknown()).max(64) })

/** `connection.test`: one live check of a connection. */
export const ConnectionTestSchema = z.looseObject({
  connectionId: ConnectionId,
  status: z.enum(["ok", "unverified", "failed"]),
  code: Code,
  modelCount: z.number().int().min(0).optional(),
})
export type ConnectionTest = z.infer<typeof ConnectionTestSchema>

/** `auth.flows`: one subscription sign-in the engine can run. */
export const SignInFlowSchema = z.looseObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(160),
  preset: z.string().min(1).max(128),
  kind: z.enum(["browser", "device-code"]),
  /** How the resulting connection holds its sign-in: `oauth` or `device`. */
  authMode: z.string().max(64).optional(),
  /** True when the vendor does not document this sign-in for third-party tools. */
  unofficial: z.boolean(),
  browserHosts: z.array(z.string().min(1).max(253)).max(16),
})
export type SignInFlow = z.infer<typeof SignInFlowSchema>

const LoginId = z.string().regex(/^login-[0-9a-f-]{36}$/)
const Seq = z.number().int().min(1).max(1_000_000)

/**
 * One step of a running sign-in. Unknown kinds are rejected. The page address of `open-url` is
 * dropped on purpose: the host opens it, this window never handles it.
 */
export const SignInEventSchema = z.discriminatedUnion("type", [
  z.object({ seq: Seq, type: z.literal("open-url"), redirect: z.enum(["loopback", "manual"]), notice: Code.optional() }),
  z.object({ seq: Seq, type: z.literal("device-code"), userCode: z.string().min(1).max(64), verificationUrl: z.string().max(2_048), expiresAt: z.number() }),
  z.object({ seq: Seq, type: z.literal("waiting") }),
  z.object({ seq: Seq, type: z.literal("finishing") }),
  z.object({ seq: Seq, type: z.literal("done"), accountId: ConnectionId }),
  z.object({ seq: Seq, type: z.literal("failed"), code: Code }),
])
export type SignInEvent = z.infer<typeof SignInEventSchema>

/** `auth.login.start`, `auth.login.status`, and `auth.login.cancel`. */
export const SignInSnapshotSchema = z.looseObject({
  loginId: LoginId,
  flow: z.string().max(64),
  accountId: ConnectionId,
  state: z.enum(["starting", "waiting", "finishing", "done", "failed", "cancelled"]),
  code: Code.optional(),
  acceptsInput: z.boolean(),
  events: z.array(z.unknown()).max(1_000),
  lastSeq: z.number().int().min(0).max(1_000_000),
  expiresAt: z.number(),
})
export type SignInSnapshot = z.infer<typeof SignInSnapshotSchema>

export const HarnessSchema = z.looseObject({
  id: z.string().min(1).max(128),
  name: z.string().max(256).optional(),
  version: z.string().max(128).optional(),
  kind: z.string().max(64).optional(),
  firstParty: z.boolean().optional(),
})
export type Harness = z.infer<typeof HarnessSchema>

/** Effort names a tool lists. Ones Runrail does not know are dropped later, so they never cost the model its place. */
const EffortList = z.array(z.unknown()).max(16)

/** One model a coding tool offers. The id is what the tool is started with. */
export const ToolModelSchema = z.looseObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._\-:/@+[\]]{0,127}$/),
  name: z.string().min(1).max(128).optional(),
  /** The effort levels this model takes, when the tool lists them per model. */
  efforts: EffortList.optional(),
  /** False when the tool says the model does not reason. */
  reasoning: z.boolean().optional(),
  /** The exact model an alias runs, as the tool reported it (`opus` -> `claude-opus-5-5`). */
  resolved: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._\-:/@+[\]]{0,127}$/).optional().catch(undefined),
  /** The model the tool starts on when none is named. */
  default: z.boolean().optional().catch(undefined),
  /** Not in the tool's own list: from the engine's model catalog, run by its id. The account may not have it. */
  catalog: z.boolean().optional().catch(undefined),
})

/**
 * What the engine learned by asking an installed coding tool about itself. It says whether someone
 * is signed in and never who: no account name, plan, or address is in it.
 */
export const HarnessStatusSchema = z.looseObject({
  descriptor: HarnessSchema,
  available: z.boolean(),
  version: z.string().max(128).optional(),
  signedIn: z.boolean().optional(),
  // Read one by one, so a model the app cannot use never hides the tool. Pi lists up to 256.
  models: z.array(z.unknown()).max(256).optional(),
  efforts: EffortList.optional(),
  freeTextModel: z.boolean().optional(),
  // Host and port only: the engine leaves out a path or query, which can carry a key.
  proxy: z.looseObject({ address: z.string().min(1).max(260), name: z.string().max(80).optional() }).optional(),
})
export type HarnessStatus = z.infer<typeof HarnessStatusSchema>

export const BackendInfoSchema = z.looseObject({ name: z.string().min(1).max(128), version: z.string().max(128).optional() })


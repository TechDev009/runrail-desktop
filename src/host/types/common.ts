/**
 * The renderer's only door to the machine. The Tauri host implements it with typed commands;
 * the preview host implements it with a scripted in-memory engine for browser development.
 * Tokens never cross this boundary.
 */

export type BackendId = "native" | "replay" | "pi" | "codex" | "claude-code" | "copilot" | "opencode" | "gemini" | "goose" | "grok"
export const BACKENDS: readonly BackendId[] = ["native", "claude-code", "codex", "copilot", "opencode", "gemini", "goose", "grok", "pi", "replay"]

/**
 * The engine that owns connections and sign-ins. The host starts it with no project, so keys and
 * subscriptions can be set up before any project is open. Only `account.*`, `connection.*` and
 * `auth.*` methods reach it.
 */
export const SYSTEM_ENGINE_ID = "system"

/** Same pattern the engine enforces for a connection id. */
export const CONNECTION_ID = /^[A-Za-z][A-Za-z0-9._:-]{0,255}$/

/** `xhigh`, `max`, and `ultra` are the top levels some coding tools take; a connected model runs them as high. */
export type Thinking = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra"
export type BehaviorMode = "ask" | "auto" | "plan"
export type PermissionPolicy = "allow" | "ask" | "deny"

export interface PermissionRule {
  readonly tool: string
  readonly match: string
  readonly policy: PermissionPolicy
}

export interface Behavior {
  readonly mode: BehaviorMode
  readonly effort: "off" | "low" | "medium" | "high" | "xhigh" | "max"
  readonly permissionDefault: PermissionPolicy
  readonly rules: readonly PermissionRule[]
  /** Instructions every turn starts with; the host bounds them to 8 KiB. */
  readonly instructions?: string
  /** The terminal shell; the host refuses one the system does not list as a login shell. */
  readonly shell?: string
  /** Who may use what: the thread's grant per connector id or `mcp:<server>`; one left out is Write. */
  readonly integrations?: Readonly<Record<string, "off" | "read" | "ask" | "write">>
}

/** Whose key: an account's, a coding-tool connection's, or a built-in connector's (named by its kind). */
/** `mcp-client`: the secret of the app a remote MCP server signs in with, named by the engine's id for that server. `mcp-variable`: a value for a variable an MCP server names, as `mcp-var:<server>:<NAME>`. */
export type SecretTarget = "account" | "tool" | "connector" | "mcp-client" | "mcp-variable"

export interface EngineStartInput {
  readonly engineId: string
  readonly workspace: string
  readonly backend: BackendId
  readonly sessionId: string
  readonly behavior?: Behavior
  readonly model?: string
  /** The stored connection the model is reached through. Runrail's own loop only. */
  readonly connectionId?: string
  /** The coding-tool connection a tool runs as: its login, its own folder or key, and its models. */
  readonly toolConnectionId?: string
  readonly thinking?: Thinking
  readonly fastMode?: boolean
  /** The thread this one continues: the engine copies its conversation in the first time it starts. */
  readonly continueFrom?: string
  /** Lets the agent use the thread's browser preview; pages on this computer only unless `browserAnySite`. */
  readonly browserTools?: boolean
  readonly browserAnySite?: boolean
  /** Lets the agent list, read and message the person's other threads. */
  readonly threadTools?: boolean
  /** The project's related folders; each must be a folder the person picked. */
  readonly folders?: readonly string[]
  /** The agent may see and use apps the person allowed; Codex and Claude Code only. */
  readonly computerTools?: boolean
  /** The agent may make pictures with the image model the person picked. */
  readonly imageTools?: boolean
  /** Leaves out Nifra's tools, instructions, and check, which a Nifra project gets otherwise. */
  readonly noNifra?: boolean
  /** The remote machine the engine runs on, by id; `workspace` is then a path there. */
  readonly remote?: string
}

/** A machine a project can live on, reached with the person's own `ssh`. */
export interface RemoteMachine {
  readonly id: string
  /** An alias from ~/.ssh/config, a host name, or user@host. */
  readonly host: string
  /** How that machine's login shell starts Runrail's engine; `runrail` when unset. */
  readonly engine?: string
}

export interface RemoteCheck {
  /** The engine's version there. */
  readonly version?: string
  /** Whether the folder asked about is there, and a git repository. */
  readonly folder?: boolean
  readonly git?: boolean
}

export interface RemoteForward {
  readonly id: string
  readonly remoteId: string
  readonly host: string
  readonly remotePort: number
  readonly localPort: number
  readonly engineId: string
}

/** Computer use: what Runrail may do on this computer, as the system says. */
export interface ComputerAccess {
  readonly supported: boolean
  readonly screen: boolean
  readonly accessibility: boolean
  /** Linux: the desktop session. */
  readonly session?: "x11" | "wayland"
  /** Linux on Wayland: the desktop's portal is missing, ready for the person to share a window, or has one shared. */
  readonly portal?: "missing" | "ready" | "shared"
  /** Why agents cannot use apps here, when they cannot. */
  readonly reason?: string
}

export interface ComputerApp {
  readonly bundleId: string
  readonly name: string
}

export interface RunningComputerApp extends ComputerApp {
  /** Refused for every agent: password managers, security settings, terminals. */
  readonly never: boolean
}

/** iOS Simulator: Xcode's tools, idb for input, and whether agents may use simulators. */
export interface SimulatorStatus {
  readonly supported: boolean
  readonly xcode: boolean
  readonly idb: boolean
  readonly agents: boolean
}

export interface SimulatorDevice {
  readonly udid: string
  readonly name: string
  readonly runtime: string
  readonly booted: boolean
}

export interface SimulatorApp {
  readonly bundleId: string
  readonly name: string
}

export interface SimulatorScreen {
  readonly mediaType: string
  readonly dataBase64: string
  readonly width: number
  readonly height: number
}

/** Places are fractions of the screen, 0 to 1, so any size the image is shown at maps the same. */
export type SimulatorInput =
  | { readonly kind: "tap"; readonly x: number; readonly y: number }
  | { readonly kind: "swipe"; readonly x: number; readonly y: number; readonly toX: number; readonly toY: number }
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "key"; readonly key: string }
  | { readonly kind: "button"; readonly button: "home" | "lock" | "siri" }

/** Android emulators: the SDK's `adb` and `emulator`, KVM on Linux, and whether agents may use emulators. */
export interface AndroidStatus {
  readonly supported: boolean
  readonly sdk: boolean
  readonly emulator: boolean
  readonly kvm: boolean
  readonly agents: boolean
}

export interface AndroidDevice {
  /** The virtual device's name in the SDK, which starts it. */
  readonly avd: string
  readonly name: string
  /** `emulator-<port>` while it runs; every other call takes it. */
  readonly serial?: string | null
  readonly booted: boolean
}

export interface AndroidApp {
  /** Empty when an install could not name the package. */
  readonly package: string
  readonly name: string
}

export type AndroidInput =
  | Exclude<SimulatorInput, { readonly kind: "button" }>
  | { readonly kind: "button"; readonly button: "back" | "home" | "recents" | "power" }

export interface EngineInfo {
  readonly engineId: string
  readonly state: "running" | "exited"
  readonly workspace: string
  readonly backend: string
  readonly sessionId: string
  readonly behavior: Behavior
  readonly model?: string
  readonly connectionId?: string
  readonly instance: number
  readonly contract: unknown
}

export interface WorkspaceInfo {
  readonly path: string
  readonly name: string
  readonly git: boolean
}

export interface WorkspacePickOptions {
  /** A folder the dialog opens at, such as where an imported session was recorded; the person still chooses. */
  readonly near?: string
  /** The folder is to be a project's related folder; the dialog says so. */
  readonly related?: boolean
}

export interface HostInfo {
  readonly version: string
  readonly platform: string
  readonly terminal: boolean
  /** True when this build can check for and install signed updates. */
  readonly updates?: boolean
  /** Where keys are kept. `file` means a development build that does not use the OS keychain. */
  readonly credentialStore?: "keychain" | "file"
  /** True when the host can read a key from the clipboard itself, so it never enters the page. */
  readonly clipboardSecrets?: boolean
}

/** How long the last launch took, from process start to saved state on screen. */
export interface StartupTiming {
  readonly readyMs: number
  readonly at: number
}

export type UpdateStatus =
  | { readonly state: "unavailable" }
  | { readonly state: "current"; readonly version: string }
  | { readonly state: "available"; readonly version: string; readonly current: string; readonly date?: string; readonly notes?: string }

export interface StreamFrame {
  readonly kind: "event" | "live"
  readonly data: unknown
}

export type StreamState = "connected" | "reconnecting"

/** An MCP server Runrail's own loop starts. Variables are named, never valued. */
export interface McpServer {
  readonly name: string
  /** The program a local server runs; empty for one reached by `url`. */
  readonly command: string
  readonly args: readonly string[]
  readonly env: readonly string[]
  /** A server reached over HTTP: `https`, or `http` on this computer. */
  readonly url?: string
  /** The shell variable whose value is sent to `url` as the access token. */
  readonly bearerEnv?: string
  /** The project folder the server belongs to; unset means every project. */
  readonly project?: string
  /** Tool names explicitly confirmed as read-only for `read` role grants. */
  readonly readOnlyTools?: readonly string[]
  readonly enabled: boolean
}

/** A skill folder the host copied into the project. */
export interface ImportedSkill {
  readonly name: string
  readonly path: string
  readonly files: number
}

/** Another coding tool whose settings the host can read. `shared` is `~/.agents/skills`. */
export type OtherTool = "claude-code" | "claude-desktop" | "codex" | "copilot" | "cursor" | "gemini" | "opencode" | "pi" | "shared"

/** An instruction file another tool reads. */
export interface FoundInstructions {
  readonly tool: OtherTool
  readonly scope: "global" | "project"
  /** Where it is, with the home folder shown as `~`. */
  readonly place: string
  readonly text: string
}

export interface FoundSkill {
  readonly tool: OtherTool
  readonly name: string
  readonly description?: string
  /** The folder; the import names it and the host checks it is one it found. */
  readonly path: string
  readonly place: string
}

/** An MCP server from another tool, converted to Runrail's rules. Values of variables never come along. */
export interface FoundServer {
  readonly tool: OtherTool
  readonly scope: "global" | "project"
  readonly place: string
  /** Absent when it cannot run here as written; `leftOut` says why. */
  readonly server?: McpServer
  readonly original: string
  readonly leftOut: readonly string[]
}

export interface FoundAgent {
  readonly tool: OtherTool
  readonly name: string
  readonly description: string
  readonly path: string
  readonly place: string
}

export interface OtherTools {
  readonly instructions: readonly FoundInstructions[]
  readonly skills: readonly FoundSkill[]
  readonly servers: readonly FoundServer[]
  readonly agents: readonly FoundAgent[]
}

/** A subagent definition in the project's `.claude/agents`. */
export interface AgentDefinition {
  readonly name: string
  readonly description: string
  readonly tools: readonly string[]
  readonly model?: string
  readonly prompt: string
}

/** A project's `AGENTS.md` as the host read it. */
export interface ProjectInstructions {
  readonly exists: boolean
  readonly text: string
  /** The project also has a `CLAUDE.md`; the agent reads both. */
  readonly claudeFile: boolean
}

/** macOS's fixed "Open in" list, then the Linux file manager, terminals and IDEs. */
export const EDITOR_IDS = [
  "vscode",
  "cursor",
  "zed",
  "xcode",
  "terminal",
  "iterm",
  "ghostty",
  "finder",
  "files",
  "gnome-terminal",
  "gnome-console",
  "ptyxis",
  "konsole",
  "xfce4-terminal",
  "kitty",
  "wezterm",
  "alacritty",
  "idea",
  "pycharm",
  "webstorm",
  "goland",
  "clion",
  "rustrover",
  "phpstorm",
  "rider",
  "rubymine",
] as const
export type EditorId = (typeof EDITOR_IDS)[number]

/** Whether saved browser sign-ins work here; Linux needs a Secret Service. */
export interface SignInsSupport {
  readonly available: boolean
  readonly reason?: string
}

/** Content-free error from the host: a stable code, a short message, and an HTTP status if any. */
export class HostError extends Error {
  readonly code: string
  readonly status?: number
  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = "HostError"
    this.code = code
    this.status = status
  }
}

export function toHostError(error: unknown): HostError {
  if (error instanceof HostError) return error
  if (typeof error === "object" && error !== null) {
    const value = error as { code?: unknown; message?: unknown; status?: unknown }
    const code = typeof value.code === "string" && /^[A-Z0-9_]{1,64}$/.test(value.code) ? value.code : "HOST_ERROR"
    const message = typeof value.message === "string" ? value.message.slice(0, 512) : "request failed"
    const status = typeof value.status === "number" ? value.status : undefined
    return new HostError(code, message, status)
  }
  return new HostError("HOST_ERROR", typeof error === "string" ? error.slice(0, 512) : "request failed")
}

/** True when the engine does not implement a method or capability (older engine, other launch path). */
export function isUnsupported(code: string | undefined): boolean {
  return code === "CONTROL_UNKNOWN_METHOD" || code === "CONTROL_METHOD_UNKNOWN" || code === "CONTROL_CAPABILITY_UNAVAILABLE" || (code !== undefined && /_(UNAVAILABLE|UNSUPPORTED)$/.test(code) && code !== "PLUGIN_ROLLBACK_UNAVAILABLE")
}

export type Unsubscribe = () => void

export interface NotifyStatus {
  /** Only the installed app can post; a development build cannot. */
  readonly available: boolean
  readonly permission: "unknown" | "granted" | "denied"
}

export interface SystemNote {
  readonly threadId: string
  readonly title: string
  readonly body: string
  readonly sound: boolean
}

export interface VoiceDevice {
  readonly id: string
  readonly name: string
  readonly default: boolean
}

export interface VoiceModel {
  readonly id: string
  readonly label: string
  readonly size: number
  readonly englishOnly: boolean
  readonly installed: boolean
  readonly downloading: boolean
}

export interface ListenInput {
  readonly engine: "apple" | "whisper"
  /** A microphone from `voiceDevices`; unset uses the system's input. */
  readonly device?: string
  readonly language: string
  /** Apple's recognizer must stay on this Mac. */
  readonly onDevice: boolean
  /** A Whisper model id from `voiceModels`. */
  readonly model?: string
  /** Names and terms to listen for. */
  readonly words: readonly string[]
  /** The host ends the session once speech stops. */
  readonly untilSilence: boolean
}

export type VoiceEvent =
  | { readonly session: number; readonly kind: "level"; readonly level: number }
  | { readonly session: number; readonly kind: "partial" | "final"; readonly text: string }
  | { readonly session: number; readonly kind: "transcribing" | "ended" }
  | { readonly session: number; readonly kind: "error"; readonly code: string; readonly message: string }

export interface ModelProgress {
  readonly id: string
  readonly state: "downloading" | "verifying" | "done" | "failed" | "cancelled"
  readonly received?: number
  readonly total?: number
  readonly code?: string
  readonly message?: string
}


export interface PreviewBounds {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface CustomScreenSource {
  readonly html: string
  readonly css: string
  readonly javascript: string
}

export interface CustomScreenRequest {
  readonly id: string
  readonly method: string
  readonly args: unknown
}

export type PreviewAction = "back" | "forward" | "reload" | "stop"

export type PreviewScript =
  | { readonly action: "snapshot" }
  | { readonly action: "console" }
  | { readonly action: "network" }
  | { readonly action: "verifyReport" }
  | { readonly action: "pickStart" }
  | { readonly action: "pickRead" }
  | { readonly action: "pickStop" }
  | { readonly action: "click"; readonly ref: string }
  | { readonly action: "type"; readonly ref: string; readonly text: string; readonly submit?: boolean }
  | { readonly action: "press"; readonly key: string }

/** What a preview's page is doing. The address and title come from the host, as the page reports them. */
export interface PreviewState {
  readonly tab: string
  readonly url?: string
  readonly title?: string
  readonly loading?: boolean
  /** The page was closed to make room for others; showing the tab loads it again. */
  readonly unloaded?: boolean
}

/** Unavailable outside the installed app; needs-approval waits on System Settings > General > Login Items. */
export type LoginItemStatus = "on" | "off" | "needs-approval" | "unavailable"
/** `no-systemd`: a Linux without systemd's user services, which keep the helper running. */
export type WakeServiceStatus = "on" | "off" | "unavailable" | "no-systemd"

export interface PhoneDevice {
  readonly id: string
  readonly name: string
  readonly addedAt: number
  readonly seenAt: number
  /** It asked for notifications. */
  readonly notifies: boolean
}

export interface PhonePushTarget {
  readonly device: string
  readonly subscription: unknown
  readonly origin: string
}

export interface PhoneStatus {
  readonly enabled: boolean
  readonly running: boolean
  /** The loopback port `tailscale serve` points at; the same from launch to launch. */
  readonly port: number
  readonly problem?: string
  readonly devices: readonly PhoneDevice[]
  readonly pairing?: { readonly code: string; readonly expiresAt: number }
  readonly shares: readonly PhoneShare[]
  readonly hooks: readonly PhoneHook[]
}

export interface QuickStatus {
  readonly enabled: boolean
  /** In the shortcut plugin's words, such as `Alt+Space`. */
  readonly shortcut: string
  readonly problem?: string
  /** `Alt+Space` on macOS, `Ctrl+Alt+Space` on Linux. */
  readonly defaultShortcut?: string
  /** A Wayland desktop holds the shortcut through its portal; `trigger` is its keys once it said. */
  readonly desktop?: boolean
  readonly trigger?: string
}

export interface QuickMessage {
  readonly text: string
  readonly image?: { readonly dataBase64: string; readonly mediaType: string; readonly width: number; readonly height: number; readonly name: string }
}

/** A workflow's webhook link, `POST /hook/<token>`. Only a fingerprint of the token is kept. */
export interface PhoneHook {
  readonly id: string
  readonly projectId: string
  readonly workflowId: string
  readonly createdAt: number
  readonly usedAt?: number
}

export interface NewPhoneHook extends PhoneHook {
  /** The link's secret, shown once. */
  readonly token: string
}

/** A read-only link: a thread at `/s/<token>`, or a published page at `/p/<token>/`. */
export interface PhoneShare {
  readonly id: string
  /** The secret in the link's address. */
  readonly token: string
  readonly kind: "thread" | "page"
  readonly title: string
  readonly threadId?: string
  readonly files?: number
  readonly bytes?: number
  readonly createdAt: number
}

export interface TailscaleStatus {
  readonly installed: boolean
  /** Connected to a tailnet. */
  readonly running: boolean
  /** This Mac's name on the tailnet, such as `mac.tail1234.ts.net`. */
  readonly name?: string
  /** The tailnet gives out HTTPS certificates, which `tailscale serve --https` needs. */
  readonly https: boolean
  /** The tailnet's port 8443 on this Mac goes to phone access. */
  readonly served: boolean
}

/** A paired phone's call: `device` is the phone's id, never its token. */
export interface PhoneCall {
  readonly id: number
  readonly device: string
  readonly method: string
  readonly params: Readonly<Record<string, unknown>>
}

export interface GithubRelayStatus {
  readonly state: "not-configured" | "unpaired" | "paired" | "unavailable"
  readonly installationId?: string
  readonly message?: string
}

/** Minimal webhook metadata; never contains CI logs, credentials, or webhook payloads. */
export interface GithubRelayEvent {
  readonly deliveryId: string
  readonly event: "check_run.completed" | "workflow_run.completed" | "pull_request.closed" | "pull_request.synchronize"
  readonly repository: string
  readonly prNumber: number
  readonly headSha: string
  readonly runId?: number
  readonly attempt?: number
  readonly conclusion?: string
  readonly occurredAt: string
}


export interface FcgStatus {
  readonly available: boolean
  readonly version?: string
  readonly installHint?: string
  readonly freshness?: {
    readonly state?: string
    readonly syncing?: boolean
    readonly initial_indexing?: boolean
  }
  readonly status?: {
    readonly indexed_files?: number
    readonly is_git_repo?: boolean
  }
}

export interface FcgFindHit {
  readonly kind?: string
  readonly path?: string
  readonly file_path?: string
  readonly line?: number
  readonly line_start?: number
  readonly line_end?: number
  readonly score?: number
  readonly signature?: string
  readonly symbol?: string
  readonly snippet?: string
}

export interface FcgFindResult {
  readonly query: string
  readonly total: number
  readonly omitted: number
  readonly truncated: boolean
  readonly hits: readonly FcgFindHit[]
}

export interface FcgOutlineEntry {
  readonly kind: string
  readonly path: string
  readonly line_start: number
  readonly line_end: number
  readonly signature: string
}

export interface FcgOutlineResult {
  readonly entries: readonly FcgOutlineEntry[]
}

export interface FcgImpactHit {
  readonly edge_kind: string
  readonly file_path: string
  readonly hop: number
  readonly is_test: boolean
  readonly line_start: number
  readonly line_end: number
  readonly score: number
  readonly signature?: string
  readonly symbol?: string
}

export interface FcgImpactResult {
  readonly hits: readonly FcgImpactHit[]
  readonly hidden_tests?: number
}

export interface FcgSliceResult {
  readonly slices?: readonly {
    readonly path?: string
    readonly line_start?: number
    readonly line_end?: number
    readonly content?: string
  }[]
  readonly text?: string
}


export interface FcgAffectedTest {
  readonly path: string
  readonly hops?: number
  readonly reason?: string
}

export interface FcgAffectedResult {
  readonly direct?: readonly { readonly file_path: string }[]
  readonly transitive?: readonly { readonly file_path: string }[]
  readonly affected_tests?: readonly (string | FcgAffectedTest)[]
  readonly tests?: readonly (string | FcgAffectedTest)[]
  readonly files?: readonly string[]
}

export interface FcgStatsResult {
  readonly baseline_tokens?: number
  readonly emitted_tokens?: number
  readonly saved_tokens?: number
  readonly savings_pct?: number
  readonly total_calls?: number
  readonly per_op?: Readonly<Record<string, unknown>>
}

export interface FcgLspServerStatus {
  readonly language: string
  readonly server_name: string
  readonly available: boolean
  readonly running: boolean
  readonly binary_path?: string
  readonly server_version?: string
  readonly install_hint?: string
  readonly unhealthy: boolean
}

export interface FcgLspStatus {
  readonly available: boolean
  readonly installHint?: string
  readonly workspace_root?: string
  readonly active_servers?: number
  readonly max_servers?: number
  readonly servers: readonly FcgLspServerStatus[]
}

export interface FcgLspLocation {
  readonly path: string
  readonly line: number
  readonly col: number
  readonly end_line: number
  readonly end_col: number
  readonly external?: boolean
}

export interface FcgLspHover {
  readonly contents: string
  readonly line?: number
  readonly end_line?: number
}

export interface FcgLspDiagnostic {
  readonly path: string
  readonly line: number
  readonly col: number
  readonly end_line: number
  readonly end_col: number
  readonly severity: string
  readonly code?: string
  readonly source?: string
  readonly message: string
}

export interface FcgLspCompletionItem {
  readonly label: string
  readonly kind: string
  readonly detail?: string
  readonly documentation?: string
  readonly insert_text?: string
  readonly sort_text?: string
  readonly filter_text?: string
}

export interface FcgLspSignatureParameter {
  readonly label: string
  readonly documentation?: string
}

export interface FcgLspSignatureInfo {
  readonly label: string
  readonly documentation?: string
  readonly parameters?: readonly FcgLspSignatureParameter[]
}

export interface FcgLspSignatureHelp {
  readonly signatures: readonly FcgLspSignatureInfo[]
  readonly active_signature: number
  readonly active_parameter: number
}

export interface FcgLspTextEdit {
  readonly line: number
  readonly col: number
  readonly end_line: number
  readonly end_col: number
  readonly new_text: string
}

export interface FcgLspCodeAction {
  readonly title: string
  readonly kind?: string
  readonly is_preferred?: boolean
  readonly edits: readonly FcgLspTextEdit[]
}

export interface FcgLspSymbol {
  readonly name: string
  readonly kind: string
  readonly path: string
  readonly line: number
  readonly end_line: number
  readonly detail?: string
}

export interface FcgLspCallEdge {
  readonly name: string
  readonly kind: string
  readonly path: string
  readonly line: number
  readonly col: number
  readonly call_sites: readonly number[]
  readonly external?: boolean
}

export interface FcgLspRenameFilePreview {
  readonly path: string
  readonly edit_count: number
  readonly old_hash: string
  readonly new_hash: string
  readonly diff: string
}

export interface FcgLspRenamePreview {
  readonly new_name: string
  readonly applied: boolean
  readonly total_files: number
  readonly total_edits: number
  readonly files: readonly FcgLspRenameFilePreview[]
}

export interface TestingConfig {
  readonly unit?: string
  readonly typecheck?: string
  readonly devServer?: string
  readonly e2eSmoke?: string
}

export interface TestingConfigResponse {
  readonly exists: boolean
  readonly hash?: string
  readonly config?: TestingConfig
}

export interface TestingRunResponse {
  readonly ok: boolean
  readonly exitCode: number
  readonly timedOut: boolean
  readonly truncated: boolean
  readonly durationMs: number
  readonly output: string
}

export interface BrowserVerifyReport {
  readonly ok: boolean
  readonly url: string
  readonly title: string
  readonly readyState: string
  readonly hasBodyText: boolean
  readonly consoleErrorCount: number
  readonly consoleWarnCount: number
  readonly consoleErrors: readonly string[]
  readonly networkTotal: number
  readonly networkErrorCount: number
  readonly networkErrors: readonly string[]
}


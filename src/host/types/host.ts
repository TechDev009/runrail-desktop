import type {
  AgentDefinition, AndroidApp, AndroidDevice, AndroidInput, AndroidStatus,
  ComputerAccess, ComputerApp, EditorId, EngineInfo, EngineStartInput,
  HostInfo, ImportedSkill, ListenInput, McpServer, ModelProgress, NotifyStatus,
  OtherTools, ProjectInstructions, RemoteCheck, RemoteForward, RemoteMachine, RunningComputerApp,
  SecretTarget, SignInsSupport, SimulatorApp, SimulatorDevice, SimulatorInput,
  SimulatorScreen, SimulatorStatus, StartupTiming, StreamFrame, StreamState,
  SystemNote, Unsubscribe, VoiceDevice, VoiceEvent, VoiceModel, WorkspaceInfo,
  WorkspacePickOptions,
} from "./common"
import type {
  CustomScreenRequest, CustomScreenSource, FcgAffectedResult, FcgFindResult,
  FcgImpactResult, FcgLspCallEdge, FcgLspCodeAction, FcgLspCompletionItem,
  FcgLspDiagnostic, FcgLspHover, FcgLspLocation, FcgLspRenamePreview,
  FcgLspSignatureHelp, FcgLspStatus, FcgLspSymbol, FcgLspTextEdit, FcgOutlineResult,
  FcgSliceResult, FcgStatsResult, FcgStatus, GithubRelayEvent, GithubRelayStatus,
  LoginItemStatus, NewPhoneHook, PhoneCall, PhonePushTarget, PhoneShare,
  PhoneStatus, PreviewAction, PreviewBounds, PreviewScript, PreviewState,
  QuickMessage, QuickStatus, TailscaleStatus, TestingConfigResponse,
  TestingRunResponse, WakeServiceStatus,
} from "./extensions"

export type WorkspaceLspRequest =
  | { action: "open" }
  | { action: "read"; session: string; since: number }
  | { action: "close" | "refresh"; session: string }
  | { action: "didChange" | "didOpen"; session: string; path: string; documentVersion: number; text: string; fromDisk: boolean }
  | { action: "didSave" | "didClose"; session: string; path: string; documentVersion: number }

export interface Host {
  fcgLspWorkspace?(root: string, input: WorkspaceLspRequest, onEvent?: () => void): Promise<unknown>
  readonly kind: "tauri" | "preview"
  info(): Promise<HostInfo>
  fcgStatus?(root: string): Promise<FcgStatus>
  fcgFind?(input: { root: string; query: string; kind?: "all" | "symbol" | "file" | "text"; pathPrefix?: string; compact?: boolean; exact?: boolean; maxTokens?: number }): Promise<FcgFindResult>
  fcgOutline?(input: { root: string; paths: readonly string[]; depth?: 1 | 2; maxTokens?: number }): Promise<FcgOutlineResult>
  fcgImpact?(input: { root: string; target: string; direction?: "callers" | "callees" | "both"; hops?: number; includeTests?: boolean; bundle?: boolean; maxTokens?: number }): Promise<FcgImpactResult>
  fcgSlice?(input: { root: string; spans: readonly string[]; contextLines?: number; maxTokens?: number }): Promise<FcgSliceResult>
  fcgAffected?(input: { root: string; targets?: readonly string[]; maxHops?: number; maxTokens?: number }): Promise<FcgAffectedResult>
  fcgDiff?(input: { root: string; paths?: readonly string[]; gitRef?: string; context?: number; summary?: boolean; maxTokens?: number }): Promise<Record<string, unknown>>
  fcgReview?(input: { root: string; gitRef?: string; hops?: number; markdown?: boolean }): Promise<Record<string, unknown>>
  fcgConflicts?(input: { root: string; paths?: readonly string[]; context?: number; maxTokens?: number }): Promise<Record<string, unknown>>
  fcgStats?(root: string): Promise<FcgStatsResult>
  fcgLspStatus?(root: string): Promise<FcgLspStatus>
  fcgLspDefinition?(input: { root: string; path: string; line: number; col: number; limit?: number }): Promise<readonly FcgLspLocation[]>
  fcgLspReferences?(input: { root: string; path: string; line: number; col: number; includeDeclaration?: boolean; limit?: number }): Promise<readonly FcgLspLocation[]>
  fcgLspHover?(input: { root: string; path: string; line: number; col: number }): Promise<FcgLspHover | null>
  fcgLspDiagnostics?(input: { root: string; path: string; severity?: string; limit?: number; text?: string }): Promise<readonly FcgLspDiagnostic[]>
  fcgLspCompletion?(input: { root: string; path: string; line: number; col: number; limit?: number; text?: string }): Promise<readonly FcgLspCompletionItem[]>
  fcgLspSignatureHelp?(input: { root: string; path: string; line: number; col: number; text?: string }): Promise<FcgLspSignatureHelp | null>
  fcgLspFormatting?(input: { root: string; path: string; tabSize?: number; insertSpaces?: boolean; text?: string }): Promise<readonly FcgLspTextEdit[]>
  fcgLspCodeActions?(input: { root: string; path: string; line: number; col: number; endLine?: number; endCol?: number; limit?: number; text?: string }): Promise<readonly FcgLspCodeAction[]>
  fcgLspSymbols?(input: { root: string; path: string; limit?: number }): Promise<readonly FcgLspSymbol[]>
  fcgLspCalls?(input: { root: string; path: string; line: number; col: number; direction?: "incoming" | "outgoing"; limit?: number }): Promise<readonly FcgLspCallEdge[]>
  fcgLspRenamePreview?(input: { root: string; path: string; line: number; col: number; newName: string }): Promise<FcgLspRenamePreview>
  contextPathIgnored?(root: string, path: string): Promise<boolean>
  testingReadConfig?(root: string): Promise<TestingConfigResponse>
  ideFilePage?(root: string, path: string, index?: number): Promise<unknown>
  ideFindPage?(root: string, path: string, query: string, from: number): Promise<unknown>
  ideSavePage?(root: string, path: string, index: number, revision: string, text: string): Promise<unknown>
  ideSearch?(input: { root: string; query: string; matchCase: boolean }): Promise<unknown>
  ideChange?(root: string, change: { kind: "file" | "folder" | "delete"; path: string } | { kind: "move"; path: string; to: string }): Promise<void>
  testingRun?(input: { root: string; profile: "unit" | "typecheck" | "e2eSmoke"; approvedHash: string; timeoutSecs?: number }): Promise<TestingRunResponse>
  /** Tells the host the window is ready; it keeps the first answer per launch. */
  startupReady(): Promise<StartupTiming | null>
  engineStart(input: EngineStartInput): Promise<EngineInfo>
  engineStop(engineId: string): Promise<void>
  engineList(): Promise<readonly EngineInfo[]>
  /**
   * Generic engine call. It never carries a credential: the host refuses secret methods, raw
   * credential fields, and sign-in input here. Those have the dedicated calls below.
   */
  rpc(engineId: string, method: string, params?: Record<string, unknown>): Promise<unknown>
  /** Starts (or returns) the system engine. Its id is `SYSTEM_ENGINE_ID`. */
  systemEngine(): Promise<EngineInfo>
  /** GitHub event relay credentials are held only by the native OS credential store. */
  githubRelayStatus(): Promise<GithubRelayStatus>
  githubRelayPair(): Promise<GithubRelayStatus>
  githubRelayUnpair(): Promise<GithubRelayStatus>
  githubRelayFetchEvents(): Promise<readonly GithubRelayEvent[]>
  githubRelayAcknowledge(deliveryIds: readonly string[]): Promise<void>
  /**
   * Write-only: stores a key for a connection. Returns the connection record, never the key. A
   * coding-tool connection's key is stored under its own id (`target: "tool"`).
   */
  connectionSecretSet(connectionId: string, secret: string, target?: SecretTarget): Promise<unknown>
  /** Same, but the host reads the clipboard itself. */
  connectionSecretFromClipboard(connectionId: string, target?: SecretTarget): Promise<unknown>
  /** Opens the sign-in page of a running sign-in. The page address comes from the engine. */
  authOpen(loginId: string): Promise<void>
  /** Hands over the address or code a person pasted to finish a sign-in. Returns its status. */
  authSubmitInput(loginId: string, input: string): Promise<unknown>
  streamStart(engineId: string, afterSeq: number, afterLiveSeq?: number): Promise<void>
  streamStop(engineId: string): Promise<void>
  threadForget(sessionId: string): Promise<void>
  workspacePick(options?: WorkspacePickOptions): Promise<WorkspaceInfo | null>
  /** The starters `runrail new` offers, as the engine lists them. */
  appStarters(): Promise<unknown>
  /** Makes a new app from a starter where the person picks in the system's dialog; null when they cancel. */
  appCreate(name: string, starter: string): Promise<unknown>
  /** The system, architecture, and the engine's `runrail doctor` checks by name and level only, for a problem report. */
  problemReport(): Promise<unknown>
  computerAccess(): Promise<ComputerAccess>
  /** Shows the system's own request; the person answers it in System Settings. */
  computerRequestAccess(kind: "screen" | "accessibility"): Promise<ComputerAccess>
  computerOpenSettings(kind: "screen" | "accessibility"): Promise<void>
  computerRunningApps(): Promise<readonly RunningComputerApp[]>
  computerAllowed(): Promise<readonly ComputerApp[]>
  /** Adds an app once the person agrees in a dialog the page cannot draw; refused otherwise. */
  computerAllow(bundleId: string): Promise<readonly ComputerApp[]>
  computerDisallow(bundleId: string): Promise<readonly ComputerApp[]>
  /** One agent request, as taken from its engine; the answer goes back with `computer.respond`. */
  computerAct(action: string, params: Readonly<Record<string, unknown>>): Promise<unknown>
  simulatorStatus(): Promise<SimulatorStatus>
  simulatorDevices(): Promise<readonly SimulatorDevice[]>
  simulatorBoot(udid: string): Promise<void>
  simulatorShutdown(udid: string): Promise<void>
  /** Shows the device in Xcode's Simulator app. */
  simulatorOpen(udid: string): Promise<void>
  simulatorScreenshot(udid: string): Promise<SimulatorScreen>
  /** The apps the person installed on the device. */
  simulatorApps(udid: string): Promise<readonly SimulatorApp[]>
  /** Installs a built app the person picks in the system's file dialog; null when they cancel. */
  simulatorInstall(udid: string): Promise<SimulatorApp | null>
  simulatorLaunch(udid: string, bundleId: string): Promise<void>
  simulatorOpenUrl(udid: string, url: string): Promise<void>
  /** Needs idb; refused with `SIMULATOR_FAILED` otherwise. */
  simulatorInput(udid: string, input: SimulatorInput): Promise<void>
  /** Turning it on asks the person in a dialog the page cannot draw. */
  simulatorAgents(on: boolean): Promise<SimulatorStatus>
  androidStatus(): Promise<AndroidStatus>
  androidDevices(): Promise<readonly AndroidDevice[]>
  /** Resolves once Android has booted, with the emulator's serial. */
  androidBoot(avd: string): Promise<string>
  androidShutdown(serial: string): Promise<void>
  androidScreenshot(serial: string): Promise<SimulatorScreen>
  androidApps(serial: string): Promise<readonly AndroidApp[]>
  /** Installs an APK picked in the native file dialog; null when the person cancels. */
  androidInstall(serial: string): Promise<AndroidApp | null>
  androidLaunch(serial: string, packageName: string): Promise<void>
  androidOpenUrl(serial: string, url: string): Promise<void>
  androidInput(serial: string, input: AndroidInput): Promise<void>
  /** Turning it on asks the person in a dialog the page cannot draw. */
  androidAgents(on: boolean): Promise<AndroidStatus>
  /** A plugin archive's path from the native file picker; null when the person cancels. */
  archivePick(): Promise<string | null>
  workspaceInspect(path: string): Promise<WorkspaceInfo>
  workspaceReveal(workspace: string, relative?: string): Promise<void>
  workspaceOpenIn(workspace: string, relative: string | undefined, editor: EditorId): Promise<void>
  /** Reads a workspace image as a bounded base64 data URL for the IDE image viewer. */
  workspaceReadImage?(workspace: string, relative: string): Promise<{ readonly dataUrl: string; readonly mime: string; readonly bytes: number }>
  /** The "Open in" choices: macOS's fixed list, or what is installed on Linux, in menu order. */
  openInApps(): Promise<readonly EditorId[]>
  attachmentSave(workspace: string, mediaType: string, data: Uint8Array): Promise<string>
  /** The project's `AGENTS.md`. The host fixes the file name and refuses links. */
  instructionsRead(workspace: string): Promise<ProjectInstructions>
  instructionsWrite(workspace: string, text: string): Promise<ProjectInstructions>
  mcpList(): Promise<readonly McpServer[]>
  /**
   * Adds a server, or replaces the one named `previous`. A command not confirmed before is shown
   * in a native dialog first; declining fails with `MCP_DECLINED`.
   */
  mcpSave(server: McpServer, previous?: string): Promise<readonly McpServer[]>
  mcpSetEnabled(name: string, enabled: boolean): Promise<readonly McpServer[]>
  mcpRemove(name: string): Promise<readonly McpServer[]>
  /** Holds off idle sleep while on; returns whether the host is holding it. */
  keepAwake(on: boolean, display?: boolean): Promise<boolean>
  /** While on, quitting or closing the window asks first. */
  quitGuard(on: boolean): Promise<void>
  /** Quits as the app menu's Quit does: asked first while work runs. Linux's Ctrl+Q, which has no app menu. */
  appQuit(): Promise<void>
  /** Why the app stays in the menu bar when its window closes, none letting a close quit; and what its menu says. */
  backgroundHold(reasons: readonly string[], lines?: readonly string[]): Promise<void>
  /** The window closed into the menu bar, or came back; `tray` is false on a Linux desktop that shows no tray icon. */
  onBackground(listener: (hidden: boolean, tray: boolean) => void): Unsubscribe
  /** "Start in the menu bar at login", as System Settings holds it. */
  loginItem(): Promise<LoginItemStatus>
  setLoginItem(on: boolean): Promise<LoginItemStatus>
  /** The helper that opens Runrail in the menu bar when work is due after Quit. */
  wakeService(): Promise<WakeServiceStatus>
  setWakeService(on: boolean): Promise<WakeServiceStatus>
  /** Whether that helper opened this launch, to run what is due and quit when done. */
  launchWoken(): Promise<boolean>
  /** Remote machines over SSH. Saving shows anything new to the person in a native dialog. */
  remoteList(): Promise<readonly RemoteMachine[]>
  remoteSave(machine: { readonly id?: string; readonly host: string; readonly engine?: string }): Promise<readonly RemoteMachine[]>
  remoteRemove(id: string): Promise<readonly RemoteMachine[]>
  /** Reaches the machine, asks its engine for its version, and looks at `folder` there. */
  remoteCheck(id: string, folder?: string): Promise<RemoteCheck>
  /** Active SSH port forwards on a remote machine (or all machines). */
  remoteForwardList(remoteId?: string): Promise<readonly RemoteForward[]>
  remoteForwardAdd(input: { readonly remoteId: string; readonly remotePort: number; readonly localPort?: number; readonly engineId?: string }): Promise<RemoteForward>
  remoteForwardRemove(id: string): Promise<void>
  /** The host aliases in ~/.ssh/config. */
  sshHosts(): Promise<readonly string[]>
  /**
   * Phone access: a server on 127.0.0.1 for paired phones, which the person's own
   * `tailscale serve` brings to their tailnet. A phone's calls come to `onPhoneCall`, and each is
   * answered once with `phoneAnswer`; the host gives up on one after 30 seconds.
   */
  phoneStatus(): Promise<PhoneStatus>
  setPhone(on: boolean): Promise<PhoneStatus>
  /** A one-time code, good for five minutes and five tries. */
  phonePair(): Promise<PhoneStatus>
  phoneForget(id: string): Promise<PhoneStatus>
  phoneAnswer(id: number, ok: boolean, body: unknown): Promise<void>
  onPhoneCall(listener: (call: PhoneCall) => void): Unsubscribe
  /** A phone paired, or asked for notifications. */
  onPhoneChanged(listener: (status: PhoneStatus) => void): Unsubscribe
  /** A paired phone's Web Push subscription and its page's origin, or null to stop. */
  phoneSetPush(device: string, push: { readonly subscription: unknown; readonly origin: string } | null): Promise<void>
  /** The phones that asked for notifications. */
  phonePushTargets(): Promise<readonly PhonePushTarget[]>
  /** A thread's read-only link on the tailnet, made the first time it is asked for. */
  phoneShareThread(threadId: string, title: string): Promise<PhoneShare>
  /** Picks a folder in a native dialog, says what it holds, and publishes a copy; null when cancelled. */
  phonePublish(): Promise<PhoneShare | null>
  /** Revokes a thread link or unpublishes a page. */
  phoneUnshare(id: string): Promise<PhoneStatus>
  /** A new webhook link for a workflow, replacing its old one; its secret comes only here. */
  phoneHookCreate(projectId: string, workflowId: string): Promise<NewPhoneHook>
  phoneHookRemove(id: string): Promise<PhoneStatus>
  /** Quick chat's global shortcut. */
  quickStatus(): Promise<QuickStatus>
  /** Turns the shortcut on or off or changes it; one another app holds fails with `QUICK_SHORTCUT_TAKEN`. */
  quickSet(enabled: boolean, shortcut: string): Promise<QuickStatus>
  /** A message from the quick window, with a picture of the window in front when the person asked for one. */
  onQuickSubmit(listener: (message: QuickMessage) => void): Unsubscribe
  /** The person's own Tailscale, as phone access needs it. Reads its status only. */
  tailscaleStatus(): Promise<TailscaleStatus>
  /** Shares phone access on the tailnet with `tailscale serve` after a native confirmation, or stops; declining fails with `TAILSCALE_DECLINED`. */
  tailscaleServe(on: boolean): Promise<TailscaleStatus>
  /** The login shells the system lists. */
  shellsList(): Promise<readonly string[]>
  /** Opens the system's folder dialog and copies the chosen skill in; null when cancelled. */
  skillImport(workspace: string): Promise<ImportedSkill | null>
  agentsList(workspace: string): Promise<readonly AgentDefinition[]>
  agentSave(workspace: string, agent: AgentDefinition, previous?: string): Promise<readonly AgentDefinition[]>
  agentRemove(workspace: string, name: string): Promise<readonly AgentDefinition[]>
  /** What Claude Code, Codex, and other tools on this computer are set up with. Reads only. */
  otherToolsScan(workspace?: string): Promise<OtherTools>
  /** Copies a skill `otherToolsScan` found into the project's `.agents/skills`. */
  otherSkillImport(workspace: string, path: string): Promise<ImportedSkill>
  /** Copies a subagent `otherToolsScan` found into the project's `.claude/agents`. */
  otherAgentImport(workspace: string, path: string): Promise<readonly AgentDefinition[]>
  /** Adds several new servers after one native confirmation; declining fails with `MCP_DECLINED`. */
  mcpImport(servers: readonly McpServer[]): Promise<readonly McpServer[]>
  stateLoad(): Promise<unknown>
  stateSave(value: unknown): Promise<void>
  /** The app is quitting: `save` runs, then the host quits; it quits anyway after a short wait. */
  onQuit(save: () => Promise<void>): Unsubscribe
  /**
   * Browser previews: each tab's page in its own webview over the side panel, with no access to
   * the app. Bounds are in the window's CSS pixels; `null` hides the page. False `reachable` means
   * nothing answers at a local address, and nothing was loaded.
   */
  readonly previewNative: boolean
  /** Prepares a private preview for this tab only. A declined native permission prompt returns null. */
  previewFile(tab: string, workspace: string, path: string): Promise<string | null>
  /** `hidden` loads the page without showing it, for the agent in a tab not on screen. */
  /** `project` names a project that keeps its browser sign-ins; a new preview starts with them. */
  previewOpen(tab: string, url: string, bounds: PreviewBounds, hidden?: boolean, project?: string): Promise<{ readonly reachable: boolean }>
  /** Whether a project has browser sign-ins saved. */
  signInsSaved(project: string): Promise<boolean>
  signInsSupport(): Promise<SignInsSupport>
  /** Removes a project's saved browser sign-ins and stops saving them. */
  signInsForget(project: string): Promise<void>
  previewBounds(tab: string, bounds: PreviewBounds | null): Promise<void>
  previewAction(tab: string, action: PreviewAction): Promise<void>
  /** Opens the page's current address in the default browser. */
  previewExternal(tab: string): Promise<void>
  previewClose(tab: string): Promise<void>
  /** Closes every preview whose tab is not listed. */
  previewRetain(tabs: readonly string[]): Promise<void>
  onPreview(listener: (state: PreviewState) => void): Unsubscribe
  /**
   * A fixed page action for the agent: read the page, click or type by ref, press a key, or read the
   * console. Without `anySite`, the host refuses a page not on this computer with `BROWSER_SITE_REFUSED`.
   */
  previewScript(tab: string, script: PreviewScript, anySite?: boolean): Promise<{ readonly text: string }>
  /** The agent's own script. The host asks the person in a native dialog every time; a no fails with `PREVIEW_DENIED`. */
  previewEval(tab: string, expression: string, anySite?: boolean): Promise<{ readonly text: string }>
  /** The visible page as a JPEG, at most 1600 pixels wide, or `width` pixels wide for an artboard. */
  previewScreenshot(tab: string, anySite?: boolean, width?: number): Promise<{ readonly mediaType: "image/jpeg" | "image/png"; readonly dataBase64: string }>
  /** Scales a preview's page, so a view narrower than `width` points lays the page out `width` CSS pixels wide (0.1 to 1). */
  previewZoom(tab: string, scale: number): Promise<void>
  openUrl(url: string): Promise<void>
  /** Asks the signed update feed for a newer build. Downloads nothing. */
  updateCheck(): Promise<unknown>
  /** Downloads, verifies, and installs the newest build, then restarts the app. */
  updateInstall(): Promise<void>
  onBatch(listener: (engineId: string, frames: readonly StreamFrame[]) => void): Unsubscribe
  onStream(listener: (engineId: string, state: StreamState, code?: string) => void): Unsubscribe
  /** An engine ended without being asked to. No code means it never exited on its own: a signal, or unknown. */
  onEngineExit(listener: (engineId: string, code: number | null, signal?: number) => void): Unsubscribe
  notifyStatus(): Promise<NotifyStatus>
  /** Shows macOS's permission prompt the first time; later calls return the answer. */
  notifyRequest(): Promise<NotifyStatus>
  notifySend(note: SystemNote): Promise<void>
  /** Clears the thread's notifications from Notification Center. */
  notifyClear(threadId: string): Promise<void>
  /** A thread a notification click opened before the window was listening, once. */
  notifyTakeOpened(): Promise<string | null>
  onNotificationOpen(listener: (threadId: string) => void): Unsubscribe
  voiceDevices(): Promise<readonly VoiceDevice[]>
  voiceModels(): Promise<readonly VoiceModel[]>
  /** Starts downloading a model from the host's fixed list; progress comes through `onVoiceModel`. */
  voiceModelDownload(id: string): Promise<void>
  voiceModelCancel(id: string): Promise<void>
  voiceModelRemove(id: string): Promise<readonly VoiceModel[]>
  /** Resolves with a session id once the microphone and recognizer run. */
  voiceStart(input: ListenInput): Promise<number>
  /** Ends listening; the text arrives as a `final` event. */
  voiceStop(session: number): Promise<void>
  /** Ends listening and drops what was heard. */
  voiceCancel(session: number): Promise<void>
  onVoice(listener: (event: VoiceEvent) => void): Unsubscribe
  onVoiceModel(listener: (progress: ModelProgress) => void): Unsubscribe
  customScreenOpen(source: CustomScreenSource, bounds: PreviewBounds): Promise<void>
  customScreenBounds(bounds: PreviewBounds | null): Promise<void>
  customScreenClose(): Promise<void>
  onCustomScreenRequest(listener: (request: CustomScreenRequest) => void): Unsubscribe
  customScreenReply(id: string, response: unknown): Promise<void>
}


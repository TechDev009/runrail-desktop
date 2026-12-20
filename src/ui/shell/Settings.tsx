import { ArrowLeft, AudioLines, Bot, Cable, Check, ChevronDown, ChevronRight, CircleAlert, Cpu, Download, FileText, FolderOpen, GitBranch, GitPullRequest, History, Keyboard, Mic, Minus, Plus, RotateCcw, Search, Settings2, ShieldCheck, Sparkles, SquareTerminal, Trash, Wrench, X } from "lucide-react"
import { Fragment, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react"
import { useShallow } from "zustand/react/shallow"
import { confirmAction, EDITOR_LABELS, openDialog, openUrl, pickProject, reveal, useEditors } from "../../app/actions"
import { useCatalog } from "../../app/catalog"
import { resetDiagnostics, useDiagnostics } from "../../app/diagnostics"
import { installClaudeSdkEverywhere, projectCapability, projectContract, restartEngines, closeProject } from "../../app/engines"
import { readClaudeSdk, useClaudeSdk } from "../../app/claudeSdk"
import { NIFRA_SETTING_HINT, nifraOn } from "../../app/nifra"
import { readAllProjectGit } from "../../app/projectGit"
import { setPlanLimits } from "../../app/planUsage"
import { setUsageEnabled } from "../../app/usageHistory"
import { reportProblem } from "../../app/report"
import { MAX_CHAIN, SENDS_PER_TURN } from "../../app/threadAgent"
import { BACKEND_LABELS, glassAvailable, MAX_INSTRUCTIONS, MAX_VOICE_WORD, MAX_VOICE_WORDS, PASTE_THRESHOLDS, QUIET_MINUTES, VOICE_RATES, type NotifyOn, type VoicePrefs, type PasteThreshold, type Prefs, type QuietMinutes } from "../../app/persist"
import { ACCESS_LABELS, ACCESS_ORDER, accessOf, type Access } from "../../app/access"
import { selectionProblem, TOOL_BACKENDS, toolState, type ToolState } from "../../app/picker"
import { setStartDefault } from "../../app/connectionSettings"
import { COMMON_RULE_TOOLS, isValidPermissionRule, MAX_PERMISSION_RULES, PRESET_GUARDRAILS, ruleKey } from "../../app/approvalRules"
import { get, runtimeOf, set, setGlobalPermissionRules, setPrefs, setProjectPermissionRules, startSelection, toast, useApp, type SettingsSection } from "../../app/store"
import type { PermissionPolicy, PermissionRule } from "../../host/types"
import { OTHER_TOOL_LABELS, useImportRevision, withImported } from "../../app/otherTools"
import { checkForUpdates, installUpdate, useUpdates } from "../../app/updates"
import { BACKENDS, getHost, toHostError, type BackendId, type EditorId, type EngineInfo, type FoundInstructions, type GithubRelayStatus, type LoginItemStatus, type ModelProgress, type ProjectInstructions, type Thinking, type VoiceDevice, type VoiceModel, type WakeServiceStatus } from "../../host"
import { compactPath, plural, relativeTime } from "../../lib/format"
import type { CapabilityState, Contract } from "../../protocol/schemas"
import { Button, cx, CopyButton, IconButton, Kbd, Menu, ProjectBadge, Segmented, Select, Spinner, Toggle } from "../common"
import { playTone, type Tone } from "../../lib/tones"
import { readNotifyStatus, requestNotifications, useNotifyStatus } from "../../app/notifications"
import { resetLessons } from "../../app/learning"
import { learnLevel } from "../../app/lessons"
import { gameOn } from "../../app/play"
import { useWords } from "../../app/platformWords"
import { setOfficeMode } from "../../app/office"
import { dictationAvailable, hostListens, readAloudAvailable, speak, startTalking, systemVoices, useVoice, voiceEngine, type SystemVoice } from "../../app/voice"
import { ConnectionsPage } from "../connections/ConnectionsPage"
import { ComputerSettings } from "./ComputerSettings"
import { DIFF_LAYOUTS } from "../diff/DiffView"
import { ModelPicker } from "../thread/ModelPicker"
import { ProjectSkills } from "../views/Extensions"
import { ThemeCards, ThemeProfiles } from "./appearance"
import { ImportProviders } from "./ImportSettings"
import { ProjectFolders } from "./ProjectFolders"
import { PhoneAccess } from "./PhoneAccess"
import { projectGitRow } from "../../app/gitHosts"
import { QuickChat } from "./QuickChat"
import { ProjectSignIns } from "./ProjectSignIns"
import { GithubCliSettings, ProjectGitLine, useCodeHostRecords } from "./ProjectGit"
import { revealSetting } from "./revealSetting"
import { McpSection } from "./McpSettings"
import { searchSettings, SECTION_LABELS, type PageSection, type SettingEntry } from "./settingsIndex"
import { SHORTCUTS } from "./shortcuts"
import { SubagentEditor } from "./SubagentSettings"

/**
 * Settings, as a page of its own (PI and Codex both do this): a rail of sections with a search box
 * and a way back, and one section at a time beside it. Search finds any row by its label.
 */

/** The engine reads at most this much of a context file. */
const MAX_PROJECT_INSTRUCTIONS = 256 * 1024

const SECTION_ICON: Readonly<Record<PageSection, ReactNode>> = {
  general: <Settings2 size={14} />,
  ai: <SquareTerminal size={14} />,
  voice: <Mic size={14} />,
  instructions: <FileText size={14} />,
  mcp: <Cable size={14} />,
  models: <Cpu size={14} />,
  permissions: <ShieldCheck size={14} />,
  skills: <Sparkles size={14} />,
  agents: <Bot size={14} />,
  projects: <FolderOpen size={14} />,
  import: <History size={14} />,
  shortcuts: <Keyboard size={14} />,
  developer: <Wrench size={14} />,
}

const NAV: readonly (readonly PageSection[])[] = [
  ["general", "ai", "voice", "models", "permissions"],
  ["instructions", "skills", "mcp", "agents"],
  ["projects", "import", "shortcuts", "developer"],
]

/** "connections" is a place inside Models, not a section of its own. */
function pageOf(section: SettingsSection): PageSection {
  return section === "connections" ? "models" : section
}

export function SettingsPage() {
  const section = useApp((state) => state.settings)
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement | null>(null)
  const close = (): void => {
    if (unsavedEditors.size === 0) return void set({ settings: false })
    confirmAction({
      title: "Leave without saving?",
      body: "Your changes to the instructions are not saved.",
      confirm: "Discard changes",
      danger: true,
      onConfirm: () => {
        unsavedEditors.clear()
        set({ settings: false })
      },
    })
  }

  // "Connections" from the model menu or the palette lands on that part of Models.
  useEffect(() => {
    if (section === "connections") revealSetting("connections")
  }, [section])

  // Escape goes back to the app, unless a dialog or a field's own Escape handles it first.
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented && get().dialog === undefined) {
        if (document.activeElement === search.current && query.length > 0) setQuery("")
        else close()
      }
      if (event.key === "f" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [query])

  if (section === false) return null
  const page = pageOf(section)
  const results = searchSettings(query)
  const go = (entry: SettingEntry): void => {
    setQuery("")
    set({ settings: entry.section })
    revealSetting(entry.id)
  }

  return (
    <div className="settings-shell">
      <nav className="settings-rail" aria-label="Settings sections">
        <div className="settings-rail-top" data-tauri-drag-region />
        <button type="button" className="settings-back" onClick={close}>
          <ArrowLeft size={14} /> Back to app
        </button>
        <label className="settings-search">
          <Search size={14} />
          <input
            ref={search}
            type="search"
            value={query}
            maxLength={80}
            placeholder="Search settings"
            aria-label="Search settings"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              const first = results[0]
              if (event.key === "Enter" && first !== undefined) go(first)
            }}
          />
          {query.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
        {NAV.map((group, index) => (
          <div key={index} className="settings-nav-group">
            {group.map((id) => (
              <button key={id} type="button" className={cx("settings-nav-item", query.length === 0 && page === id && "is-active")} aria-current={query.length === 0 && page === id ? "page" : undefined} onClick={() => {
                setQuery("")
                set({ settings: id })
              }}>
                {SECTION_ICON[id]}
                {SECTION_LABELS[id]}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <main className="settings-main" aria-label="Settings">
        <div className="settings-main-top" data-tauri-drag-region />
        <div className="settings-column" key={query.length > 0 ? "search" : page}>
          {query.length > 0 ? (
            <SearchResults query={query} results={results} onPick={go} />
          ) : (
            <>
              {page === "general" && <General />}
              {page === "ai" && <AgentSection />}
              {page === "voice" && <VoiceSection />}
              {page === "instructions" && <InstructionsSection />}
              {page === "mcp" && <McpSection />}
              {page === "models" && <Models />}
              {page === "permissions" && <Permissions />}
              {page === "skills" && <SkillsSection />}
              {page === "agents" && <Subagents />}
              {page === "projects" && <Projects />}
              {page === "import" && <ImportSection />}
              {page === "shortcuts" && <Shortcuts />}
              {page === "developer" && <Developer />}
            </>
          )}
        </div>
      </main>
    </div>
  )
}

function SearchResults({ query, results, onPick }: { readonly query: string; readonly results: readonly SettingEntry[]; readonly onPick: (entry: SettingEntry) => void }) {
  return (
    <div className="settings-page">
      <h2>Results</h2>
      {results.length === 0 ? (
        <p className="settings-lead">No setting matches "{query.trim()}".</p>
      ) : (
        <ul className="settings-results">
          {results.map((entry) => (
            <li key={entry.id}>
              <button type="button" className="settings-result" onClick={() => onPick(entry)}>
                <span className="settings-result-icon">{SECTION_ICON[entry.section]}</span>
                <span className="settings-result-label">{entry.label}</span>
                <span className="settings-result-section">{SECTION_LABELS[entry.section]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function Row({ id, label, hint, children }: { readonly id?: string; readonly label: string; readonly hint?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="setting-row" {...(id === undefined ? {} : { "data-setting": id })}>
      <div className="setting-text">
        <div className="setting-label">{label}</div>
        {hint !== undefined && <div className="setting-hint">{hint}</div>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

/** A section's own heading and lead line. */
function Head({ title, lead }: { readonly title: string; readonly lead?: ReactNode }) {
  return (
    <>
      <h2>{title}</h2>
      {lead !== undefined && <p className="settings-lead">{lead}</p>}
    </>
  )
}

function usePrefs(): Prefs {
  return useApp(useShallow((state) => state.prefs))
}

function LearnRows() {
  const level = useApp((state) => learnLevel(state.prefs))
  const seen = useApp((state) => state.learning.seen.length)
  return (
    <>
      <Row id="learn-mode" label="Learn mode" hint="A short note beside the agent's steps saying what it is doing, from a fixed list written for Runrail, never generated. Brief shows a title, Standard a sentence or two, Deep adds a fact and what to watch for.">
        <Segmented
          label="Learn mode"
          value={level}
          onChange={(learn) => setPrefs({ learn })}
          options={[
            { value: "off", label: "Off" },
            { value: "brief", label: "Brief" },
            { value: "standard", label: "Standard" },
            { value: "deep", label: "Deep" },
          ]}
        />
      </Row>
      {seen > 0 && (
        <Row id="lessons-seen" label="Lessons seen" hint={`Each lesson shows once at each level. ${plural(seen, "lesson")} seen so far.`}>
          <Button size="sm" onClick={resetLessons}>
            Show them again
          </Button>
        </Row>
      )}
    </>
  )
}

function GameRow() {
  const on = useApp((state) => gameOn(state.prefs))
  return (
    <Row id="game-layer" label="Game layer" hint="XP, levels, and daily quests for what you confirm: answering requests, reviewing diffs before you commit, reading lessons. A repository can add its own quests in .runrail/quests.md, which you accept first. It all stays on this machine.">
      <Toggle label="Game layer" checked={on} onChange={(game) => setPrefs({ game })} />
    </Row>
  )
}

function General() {
  const prefs = usePrefs()
  const themeProfiles = useApp((state) => state.themeProfiles)
  const activeThemeProfileId = useApp((state) => state.activeThemeProfileId)
  const usageEnabled = useApp((state) => state.usageHistory.enabled)
  const platform = useApp((state) => state.platform)
  const words = useWords()
  const editors = useEditors()
  const desktopRows = platform === "macos" || platform === "linux" || getHost().kind === "preview"
  return (
    <div className="settings-page">
      <Head title="General" />
      <div className="setting-block" data-setting="theme">
        <div className="setting-label">Appearance</div>
        <ThemeCards value={prefs.theme} onChange={(theme) => setPrefs({ theme })} />
      </div>
      <ThemeProfiles profiles={themeProfiles} activeId={activeThemeProfileId} />
      <Row id="text-size" label="Text size" hint="For the whole window: messages, code, and controls.">
        <Segmented
          label="Text size"
          value={prefs.textSize}
          onChange={(textSize) => setPrefs({ textSize })}
          options={[
            { value: "small", label: "Small" },
            { value: "default", label: "Default" },
            { value: "large", label: "Large" },
          ]}
        />
      </Row>
      <Row
        id="glass"
        label="Translucent window"
        hint={glassAvailable(platform)
          ? "Tinted frosted sidebar and translucent canvas. The desktop shows through when the window matches your system appearance."
          : "Use translucent panels and frosted menus and dialogs. System accessibility settings take priority."}
      >
        <Toggle label="Translucent window" checked={prefs.sidebarGlass} onChange={(sidebarGlass) => setPrefs({ sidebarGlass })} />
      </Row>
      {prefs.sidebarGlass && (
        <Row
          id="glass-transparency"
          label="Transparency"
          hint="Adjusts how see-through the center and right panels appear."
        >
          <span className="setting-value">{prefs.glassTransparency}%</span>
          <input
            type="range"
            className="volume-range"
            style={{ "--range-fill": `${String((prefs.glassTransparency / 80) * 100)}%` } as CSSProperties}
            min={0}
            max={80}
            step={5}
            value={prefs.glassTransparency}
            aria-label="Transparency"
            onChange={(event) => setPrefs({ glassTransparency: Number(event.target.value) })}
          />
        </Row>
      )}
      <Row id="density" label="Density" hint="Compact fits more of the timeline and sidebar on screen.">
        <Segmented
          label="Density"
          value={prefs.density}
          onChange={(density) => setPrefs({ density })}
          options={[
            { value: "comfortable", label: "Comfortable" },
            { value: "compact", label: "Compact" },
          ]}
        />
      </Row>
      <Row id="thread-timestamps" label="Thread timestamps" hint="Show the last activity time beside threads in the sidebar.">
        <Toggle label="Thread timestamps" checked={prefs.showThreadTimestamps} onChange={(showThreadTimestamps) => setPrefs({ showThreadTimestamps })} />
      </Row>
      <Row id="ui-font" label="Interface font" hint="Rounded uses the system's rounded face for menus, messages, and controls.">
        <Segmented
          label="Interface font"
          value={prefs.uiFont}
          onChange={(uiFont) => setPrefs({ uiFont })}
          options={[
            { value: "system", label: "System" },
            { value: "rounded", label: "Rounded" },
          ]}
        />
      </Row>
      <Row id="code-font" label="Code font" hint="For code, diffs, and the terminal.">
        <Segmented
          label="Code font"
          value={prefs.codeFont}
          onChange={(codeFont) => setPrefs({ codeFont })}
          options={[
            { value: "sf-mono", label: "SF Mono" },
            { value: "menlo", label: "Menlo" },
            { value: "monaco", label: "Monaco" },
          ]}
        />
      </Row>
      <Row id="editor" label="Open files in">
        <Select value={editors.editor} onChange={(next) => setPrefs({ editor: next as EditorId })} label="Editor">
          {(Object.keys(EDITOR_LABELS) as EditorId[])
            .filter((id) => editors.list.includes(id))
            .map((id) => (
              <option key={id} value={id}>
                {EDITOR_LABELS[id]}
              </option>
            ))}
        </Select>
      </Row>
      <Row id="motion" label="Reduce motion" hint="Follows the system's Reduce motion setting, or always keeps animations to a minimum.">
        <Segmented
          label="Reduce motion"
          value={prefs.motion}
          onChange={(motion) => setPrefs({ motion })}
          options={[
            { value: "system", label: "System" },
            { value: "reduce", label: "Always" },
          ]}
        />
      </Row>
      <Row id="usage-history" label="Local usage history" hint="Counts future messages, turns, active days, and model selections on this computer. Prompts, transcripts, files, paths, and account details are never stored.">
        <Toggle label="Local usage history" checked={usageEnabled} onChange={setUsageEnabled} />
      </Row>
      <h3>Office</h3>
      <Row id="office-mode" label="Office mode" hint="Each project is a room and each thread a person at a desk. People move only while their thread works, and clicking one opens the thread beside the floor.">
        <Toggle label="Office mode" checked={prefs.officeMode !== "off"} onChange={(on) => setOfficeMode(on)} />
      </Row>
      {prefs.officeMode !== "off" && (
        <Row id="office-open-on" label="Open on" hint="What Runrail shows when it starts. The sidebar's Office item and the floor's List switch move between them any time.">
          <Segmented
            label="Open on"
            value={prefs.officeMode}
            onChange={(officeMode) => setPrefs({ officeMode })}
            options={[
              { value: "office", label: "Office floor" },
              { value: "list", label: "Thread list" },
            ]}
          />
        </Row>
      )}
      {prefs.officeMode !== "off" && <GameRow />}
      <LearnRows />
      <h3>While threads run</h3>
      <Row id="notifications" label="Notes in the window" hint="A note in the corner when a thread you are not looking at finishes or needs approval. The inbox in the bottom-left menu keeps them either way.">
        <Toggle label="Notes in the window" checked={prefs.notifications} onChange={(notifications) => setPrefs({ notifications })} />
      </Row>
      <SystemNotificationsRow />
      <Row id="notify-on" label="Notify about" hint={`For notes, ${words.notificationsInText}, and sounds alike.`}>
        <div className="check-group">
          {NOTIFY_CHOICES.map(([key, label]) => (
            <label key={key} className="check-inline">
              <input type="checkbox" checked={prefs.notifyOn[key]} onChange={(event) => setPrefs({ notifyOn: { ...prefs.notifyOn, [key]: event.target.checked } })} />
              {label}
            </label>
          ))}
        </div>
      </Row>
      <Row id="sounds" label="Sounds" hint="A soft tone when a thread you are not looking at finishes, fails, or needs approval, for the events chosen above. A thread asking for approval raises its hand with three rising notes.">
        <Toggle label="Sounds" checked={prefs.sounds} onChange={(sounds) => setPrefs({ sounds })} />
      </Row>
      {prefs.sounds && (
        <Row id="sound-volume" label="Volume" hint="Play a tone to hear it at this level.">
          <div className="tone-previews">
            {TONE_PREVIEWS.map(([tone, label]) => (
              <Button key={tone} size="sm" onClick={() => playTone(tone, prefs.volume)}>
                {label}
              </Button>
            ))}
          </div>
          <input type="range" className="volume-range" style={{ "--range-fill": `${String(prefs.volume * 100)}%` } as CSSProperties} min={0} max={1} step={0.05} value={prefs.volume} aria-label="Volume" onChange={(event) => setPrefs({ volume: Number(event.target.value) })} />
        </Row>
      )}
      <Row id="quiet-minutes" label="Flag quiet threads after" hint="A running thread that sends nothing for this long shows in Waiting on you, with what it was running. Long builds and test runs can be quiet too, so nothing is stopped.">
        <Select value={prefs.quietMinutes} onChange={(next) => setPrefs({ quietMinutes: Number(next) as QuietMinutes })} label="Flag quiet threads after">
          {QUIET_MINUTES.map((value) => (
            <option key={value} value={value}>
              {value === 0 ? "Never" : `${String(value)} minutes`}
            </option>
          ))}
        </Select>
      </Row>
      {desktopRows && (
        <>
          <Row id="keep-awake" label={`Keep the ${words.computer} awake while working`} hint={`While any thread is running, the ${words.computer} does not go to sleep on its own.`}>
            <Toggle label={`Keep the ${words.computer} awake while working`} checked={prefs.keepAwake} onChange={(keepAwake) => setPrefs({ keepAwake })} />
          </Row>
          {prefs.keepAwake && (
            <Row id="keep-display-awake" label="Keep the display on too" hint={`Otherwise the display can still dim and turn off while the ${words.computer} keeps working.`}>
              <Toggle label="Keep the display on too" checked={prefs.keepDisplayAwake} onChange={(keepDisplayAwake) => setPrefs({ keepDisplayAwake })} />
            </Row>
          )}
        </>
      )}
      {desktopRows && <LoginItemRow />}
      {desktopRows && <WakeServiceRow />}
      <Row id="confirm-quit" label="Ask before quitting while threads or runs go" hint="Quitting stops running turns and workflow and eval runs; a setup run you started picks up where it stopped when Runrail opens again. A stopped thread can be continued later.">
        <Toggle label="Ask before quitting while threads or runs go" checked={prefs.confirmQuit} onChange={(confirmQuit) => setPrefs({ confirmQuit })} />
      </Row>
      <Row id="nifra" label="Nifra in Nifra projects" hint={`${NIFRA_SETTING_HINT} Turning it off or on restarts each thread's engine when it is idle.`}>
        <Toggle
          label="Nifra in Nifra projects"
          checked={nifraOn(prefs)}
          onChange={(nifra) => {
            setPrefs({ nifra })
            restartEngines()
          }}
        />
      </Row>
      <Row id="run-setup" label="Setup" hint="Walks through your coding tools, plan limits, how much agents do on their own, and what to bring over from other tools. Nothing changes until you pick it.">
        <Button size="sm" onClick={() => {
            set({ settings: false })
            setPrefs({ onboarded: false })
          }}>
          Run setup again
        </Button>
      </Row>
      <QuickChat />
      <PhoneAccess />
      <div data-setting="updates">
        <Updates />
      </div>
    </div>
  )
}

/** System Settings holds the answer, so it is read each time Settings opens. */
function LoginItemRow() {
  const words = useWords()
  const [status, setStatus] = useState<LoginItemStatus>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    getHost()
      .loginItem()
      .then(setStatus, () => setStatus("unavailable"))
  }, [])
  const hint =
    status === "unavailable"
      ? "Only the installed app can start at login."
      : status === "needs-approval"
        ? `Allow Runrail in ${words.settingsApp}, General, Login Items.`
        : (error ?? `At login, Runrail opens with no window and keeps schedules and runs going ${words.fromMenuBar}. With nothing to do, it quits after a minute.`)
  return (
    <Row id="login-item" label={`Start ${words.inMenuBar} at login`} hint={hint}>
      <Toggle
        label={`Start ${words.inMenuBar} at login`}
        checked={status === "on" || status === "needs-approval"}
        disabled={status === undefined || status === "unavailable"}
        onChange={(on) => {
          setError(undefined)
          getHost()
            .setLoginItem(on)
            .then(setStatus, (failure: unknown) => setError(toHostError(failure).message))
        }}
      />
    </Row>
  )
}

/** The helper that opens Runrail when work is due after Quit; launchd holds the answer. */
function WakeServiceRow() {
  const words = useWords()
  const [status, setStatus] = useState<WakeServiceStatus>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    getHost()
      .wakeService()
      .then(setStatus, () => setStatus("unavailable"))
  }, [])
  const hint =
    status === "unavailable"
      ? "Only the installed app can run after Quit."
      : status === "no-systemd"
        ? "Running after Quit needs systemd's user service manager, which this computer does not run."
        : (error ?? `After you quit, a small helper opens Runrail ${words.inMenuBar} when a schedule or a pull request trigger is due, or memory sources need their hourly sync. Runrail quits again once that work is done. ${words.wakeHelper}`)
  return (
    <Row id="wake-service" label="Run schedules after Quit" hint={hint}>
      <Toggle
        label="Run schedules after Quit"
        checked={status === "on"}
        disabled={status === undefined || status === "unavailable" || status === "no-systemd"}
        onChange={(on) => {
          setError(undefined)
          getHost()
            .setWakeService(on)
            .then(setStatus, (failure: unknown) => setError(toHostError(failure).message))
        }}
      />
    </Row>
  )
}

const TONE_PREVIEWS: readonly (readonly [Tone, string])[] = [
  ["done", "Finished"],
  ["attention", "Failed"],
  ["raise", "Needs approval"],
]

const NOTIFY_CHOICES: readonly (readonly [keyof NotifyOn, string])[] = [
  ["finished", "Finished"],
  ["failed", "Failed"],
  ["approvals", "Needs approval"],
]

function SystemNotificationsRow() {
  const words = useWords()
  const mode = useApp((state) => state.prefs.systemNotifications)
  const status = useNotifyStatus((state) => state.status)
  useEffect(() => {
    void readNotifyStatus().catch(() => undefined)
  }, [])
  const hint =
    status === undefined
      ? "Checking…"
      : !status.available
        ? words.notificationsUnavailable
        : status.permission === "denied"
          ? `Turned off for Runrail in ${words.settingsApp} > Notifications.`
          : "A click on one opens its thread. In the background posts only while Runrail is not the app in front."
  const test = async (): Promise<void> => {
    try {
      let next = status ?? (await readNotifyStatus())
      if (next.permission === "unknown") next = await requestNotifications()
      if (next.permission !== "granted") {
        toast("error", `${words.notifications} are turned off for Runrail. Turn them on in ${words.settingsApp} > Notifications.`)
        return
      }
      await getHost().notifySend({ threadId: "test", title: "Runrail", body: "Notifications are on.", sound: get().prefs.sounds })
    } catch (caught) {
      toast("error", toHostError(caught).message)
    }
  }
  return (
    <Row id="system-notifications" label={words.notifications} hint={hint}>
      <Button size="sm" disabled={status?.available !== true} onClick={() => void test()}>
        Send a test
      </Button>
      <Segmented
        label={words.notifications}
        value={mode}
        onChange={(systemNotifications) => {
          setPrefs({ systemNotifications })
          if (systemNotifications !== "off" && status?.available === true && status.permission === "unknown") void requestNotifications().catch(() => undefined)
        }}
        options={[
          { value: "off", label: "Off" },
          { value: "background", label: "In background" },
          { value: "always", label: "Always" },
        ]}
      />
    </Row>
  )
}

function AgentSection() {
  const prefs = usePrefs()
  const words = useWords()
  const { editor } = useEditors()
  return (
    <div className="settings-page">
      <Head title="Agent" lead="How threads start, how they take your messages, and how their work shows. A thread's own model and permissions are set from its composer." />
      <h3>Starting a thread</h3>
      <Row id="worktree" label="New threads use a worktree" hint="Each thread gets its own branch and checkout, so parallel threads never touch each other's files.">
        <Toggle label="Worktree by default" checked={prefs.worktreeByDefault} onChange={(worktreeByDefault) => setPrefs({ worktreeByDefault })} />
      </Row>
      <Row
        id="thread-messages"
        label="Agents reach other threads"
        hint={`An agent can list your other threads, read one, and send one a message without asking. The message runs there with that thread's own permissions. A turn sends at most ${String(SENDS_PER_TURN)}, and threads messaging threads stop at ${String(MAX_CHAIN)} in a row.`}
      >
        <Segmented
          label="Agents reach other threads"
          value={prefs.threadMessages}
          onChange={(threadMessages) => {
            const restart = (threadMessages === "off") !== (prefs.threadMessages === "off")
            setPrefs({ threadMessages })
            // An engine starts with the thread tools or without them; a running turn finishes first.
            if (restart) restartEngines()
          }}
          options={[
            { value: "off", label: "Off" },
            { value: "project", label: "Same project" },
            { value: "all", label: "Any project" },
          ]}
        />
      </Row>
      <h3>Sending</h3>
      <Row id="send-key" label="Send with" hint="The other combination inserts a new line.">
        <Segmented
          label="Send key"
          value={prefs.sendKey}
          onChange={(sendKey) => setPrefs({ sendKey })}
          options={[
            { value: "enter", label: <Kbd keys="enter" />, title: `${words.returnKey} sends; Shift-${words.returnKey} adds a line` },
            { value: "mod-enter", label: <Kbd keys="mod+enter" />, title: `${words.command}-${words.returnKey} sends; ${words.returnKey} adds a line` },
          ]}
        />
      </Row>
      <Row
        id="follow-up"
        label="Sending while the agent works"
        hint={
          <>
            Queue holds the message until the turn ends. Steer hands it to the turn under way, which reads it at its next step; only threads on Runrail's own loop can be steered, so the others always queue. <Kbd keys={prefs.sendKey === "enter" ? "mod+enter" : "mod+alt+enter"} /> does the other one.
          </>
        }
      >
        <Segmented
          label="Sending while the agent works"
          value={prefs.followUp}
          onChange={(followUp) => setPrefs({ followUp })}
          options={[
            { value: "queue", label: "Queue" },
            { value: "steer", label: "Steer" },
          ]}
        />
      </Row>
      <Row id="continue-after-limit" label="Continue after a usage limit" hint="When a coding tool's plan or a provider stops a turn at its usage limit, the thread waits for the reset and goes on by itself, as if you had chosen that on the limit's card.">
        <Toggle label="Continue after a usage limit" checked={prefs.continueAfterLimit} onChange={(continueAfterLimit) => setPrefs({ continueAfterLimit })} />
      </Row>
      <Row id="paste-threshold" label="Attach long pastes" hint="Long pastes appear as .txt files you can preview or remove. Their full text goes with your message.">
        <Select value={prefs.pasteThreshold} onChange={(next) => setPrefs({ pasteThreshold: Number(next) as PasteThreshold })} label="Attach long pastes">
          {PASTE_THRESHOLDS.map((value) => (
            <option key={value} value={value}>
              {value === 0 ? "Never" : `Over ${value.toLocaleString("en-US")} characters`}
            </option>
          ))}
        </Select>
      </Row>
      <h3>In the thread</h3>
      <Row id="show-reasoning" label="Reasoning" hint="The model's thinking, as a line you can open, open as it streams, or left out of the timeline.">
        <Segmented
          label="Reasoning"
          value={prefs.reasoning}
          onChange={(reasoning) => setPrefs({ reasoning })}
          options={[
            { value: "hidden", label: "Hidden" },
            { value: "folded", label: "Folded" },
            { value: "open", label: "Open" },
          ]}
        />
      </Row>
      <Row id="context-display" label="Context usage" hint="The ring shows the share used, colored green, yellow, or red as context fills. Show it always or once it passes 80%.">
        <Segmented
          label="Context usage"
          value={prefs.contextDisplay}
          onChange={(contextDisplay) => setPrefs({ contextDisplay })}
          options={[
            { value: "used", label: "Used" },
            { value: "near-full", label: "Near full" },
          ]}
        />
      </Row>
      <Row
        id="plan-limits"
        label="Show plan limits"
        hint="Shows how much of your Claude Code and Codex plans you have used. To find out, Runrail starts Claude Code and Codex signed in as you and asks for their usage: at start, when you press Refresh, and for Codex when you come back to the window. Claude Code's usage is read through the Claude Agent SDK, so it shows once that is installed. Turned off, nothing more is read."
      >
        <Toggle label="Show plan limits" checked={prefs.planLimits === "on"} onChange={setPlanLimits} />
      </Row>
      <ClaudeSdkRow />
      <Row id="file-links" label="Files named in answers open in" hint={`A file the agent names in an answer opens in Runrail's Files pane at its line, or in ${EDITOR_LABELS[editor]}. Right-click one for the other.`}>
        <Segmented
          label="Files named in answers open in"
          value={prefs.fileLinks}
          onChange={(fileLinks) => setPrefs({ fileLinks })}
          options={[
            { value: "app", label: "Runrail" },
            { value: "editor", label: EDITOR_LABELS[editor] },
          ]}
        />
      </Row>
      <Row id="diff-layout" label="Diff layout" hint="A file that was only added or only deleted always shows as one column.">
        <Segmented label="Diff layout" value={prefs.diffView} onChange={(diffView) => setPrefs({ diffView })} options={DIFF_LAYOUTS} />
      </Row>
      <h3>Commands and git</h3>
      <TerminalShellRow />
      <Row id="git-hooks" label="Run git hooks" hint="Commits and pushes from the Review pane run the repository's own hooks (lint, format, tests), as git does in a terminal.">
        <Toggle label="Run git hooks" checked={prefs.gitHooks} onChange={(gitHooks) => setPrefs({ gitHooks })} />
      </Row>
      <GithubCliSettings />
      <GithubEventRelaySettings />
    </div>
  )
}

/** The Claude Agent SDK: installed, or a way to install it after "Continue without it". */
function ClaudeSdkRow() {
  const { status, installing, error } = useClaudeSdk()
  useEffect(() => {
    void readClaudeSdk()
  }, [])
  // An engine that cannot say, or one with the SDK built in, has nothing to offer here.
  if (status === undefined || status.source === "registered") return null
  return (
    <Row
      id="claude-sdk"
      label="Claude Agent SDK"
      hint={
        <>
          Lets Claude Code ask before it edits files or runs commands; without it, Claude Code refuses anything it would ask about. Runrail downloads it once from{" "}
          <button type="button" className="link-button" onClick={() => void openUrl(status.npmUrl)}>
            npm
          </button>{" "}
          into its own folder. It is Anthropic's package, under{" "}
          <button type="button" className="link-button" onClick={() => void openUrl(status.termsUrl)}>
            Anthropic's terms
          </button>
          .{error !== undefined && !installing && ` Couldn't download it: ${error}`}
        </>
      }
    >
      {status.ready ? (
        <span className="setting-value">{status.source === "downloaded" ? `Installed, ${status.version}` : "Installed"}</span>
      ) : status.source === "installable" ? (
        <Button size="sm" icon={<Download size={14} />} loading={installing} onClick={() => void installClaudeSdkEverywhere()}>
          {error === undefined ? "Install" : "Try again"}
        </Button>
      ) : (
        <span className="setting-value">Not installed</span>
      )}
    </Row>
  )
}

/** Languages macOS can dictate in; the list the system offers changes little between releases. */
const DICTATION_LANGUAGES = ["en-US", "en-GB", "en-AU", "en-IN", "es-ES", "es-MX", "fr-FR", "de-DE", "it-IT", "pt-BR", "pt-PT", "nl-NL", "sv-SE", "da-DK", "nb-NO", "fi-FI", "pl-PL", "tr-TR", "ru-RU", "uk-UA", "hi-IN", "ja-JP", "ko-KR", "zh-CN", "zh-TW", "yue-CN", "ar-SA", "he-IL", "th-TH", "vi-VN", "id-ID", "ms-MY"] as const

function languageName(tag: string): string {
  try {
    const names = new Intl.DisplayNames(["en"], { type: "language" })
    return tag === "yue-CN" ? "Cantonese (China mainland)" : (names.of(tag) ?? tag)
  } catch {
    return tag
  }
}

/** The system's voices; WebKit lists them only after a moment. */
function useSystemVoices(): readonly SystemVoice[] {
  const [voices, setVoices] = useState(systemVoices)
  useEffect(() => {
    if (!readAloudAvailable()) return
    const refresh = (): void => setVoices(systemVoices())
    speechSynthesis.addEventListener("voiceschanged", refresh)
    const timer = setTimeout(refresh, 300)
    return () => {
      speechSynthesis.removeEventListener("voiceschanged", refresh)
      clearTimeout(timer)
    }
  }, [])
  return voices
}

function MicrophoneRow({ value, onChange }: { readonly value: string | undefined; readonly onChange: (device: string | undefined) => void }) {
  const words = useWords()
  const [devices, setDevices] = useState<readonly VoiceDevice[] | undefined>()
  const [error, setError] = useState<string | undefined>()
  useEffect(() => {
    let live = true
    const read = (): void => {
      getHost()
        .voiceDevices()
        .then((list) => live && setDevices(list))
        .catch((caught: unknown) => live && setError(toHostError(caught).message))
    }
    read()
    // A microphone plugged in while Settings is open shows up when the window comes back.
    window.addEventListener("focus", read)
    return () => {
      live = false
      window.removeEventListener("focus", read)
    }
  }, [])
  const fallback = devices?.find((device) => device.default)
  const missing = value !== undefined && devices !== undefined && !devices.some((device) => device.id === value)
  return (
    <Row id="voice-microphone" label="Microphone" hint={error ?? (missing ? "That microphone is not connected; dictation uses the system's input until it is." : `Dictation listens on this input. The system's input is the one chosen in ${words.settingsApp} > Sound.`)}>
      <Select value={value ?? ""} onChange={(next) => onChange(next.length === 0 ? undefined : next)} label="Microphone" disabled={devices === undefined}>
        <option value="">System input{fallback === undefined ? "" : ` (${fallback.name})`}</option>
        {missing && <option value={value}>Not connected</option>}
        {devices?.map((device) => (
          <option key={device.id} value={device.id}>
            {device.name}
          </option>
        ))}
      </Select>
    </Row>
  )
}

function WordsRow({ words, onChange }: { readonly words: readonly string[]; readonly onChange: (words: readonly string[]) => void }) {
  const [draft, setDraft] = useState(words.join("\n"))
  useEffect(() => setDraft(words.join("\n")), [words])
  const save = (): void => {
    const next = [...new Set(draft.split("\n").map((word) => word.trim()).filter((word) => word.length > 0 && word.length <= MAX_VOICE_WORD))].slice(0, MAX_VOICE_WORDS)
    if (next.join("\n") !== words.join("\n")) onChange(next)
  }
  return (
    <div className="setting-block" data-setting="voice-words">
      <div>
        <div className="setting-label">Words to recognize</div>
        <div className="setting-hint">Names, products, and terms the recognizer should expect, one per line (up to {MAX_VOICE_WORDS}).</div>
      </div>
      <textarea className="textarea mono" rows={4} value={draft} placeholder={"Runrail\nKubernetes\nPriya"} spellCheck={false} onChange={(event) => setDraft(event.target.value)} onBlur={save} aria-label="Words to recognize" />
    </div>
  )
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1_000_000).toLocaleString("en-US")} MB`
}

/** Whisper models: download once, pick one, remove to free the space. */
function WhisperModels({ selected, onSelect }: { readonly selected: string | undefined; readonly onSelect: (model: string) => void }) {
  const [models, setModels] = useState<readonly VoiceModel[] | undefined>()
  const [progress, setProgress] = useState<Readonly<Record<string, ModelProgress>>>({})
  const [error, setError] = useState<string | undefined>()
  useEffect(() => {
    let live = true
    const host = getHost()
    const read = (): void => {
      host
        .voiceModels()
        .then((list) => live && setModels(list))
        .catch((caught: unknown) => live && setError(toHostError(caught).message))
    }
    read()
    const stop = host.onVoiceModel((update) => {
      if (!live) return
      setProgress((current) => ({ ...current, [update.id]: update }))
      if (update.state === "done" || update.state === "failed" || update.state === "cancelled") read()
      if (update.state === "failed") toast("error", `The model did not download: ${update.message ?? "unknown error"}`)
    })
    return () => {
      live = false
      stop()
    }
  }, [])
  // The first model downloaded becomes the one in use.
  useEffect(() => {
    if (models === undefined) return
    const usable = models.filter((model) => model.installed)
    if (usable.length > 0 && !usable.some((model) => model.id === selected)) onSelect(usable[0]?.id ?? "")
  }, [models, selected, onSelect])
  const run = (work: Promise<unknown>): void => {
    work.catch((caught: unknown) => toast("error", toHostError(caught).message))
  }
  return (
    <div className="setting-block" data-setting="voice-models">
      <div>
        <div className="setting-label">Whisper models</div>
        <div className="setting-hint">Downloaded once from Hugging Face (ggerganov/whisper.cpp) and checked against a fixed SHA-256 before use. Larger models are more accurate and slower; English models are better at English.</div>
      </div>
      {error !== undefined ? (
        <div className="setting-hint is-error">{error}</div>
      ) : models === undefined ? (
        <div className="pane-loading">
          <Spinner size={12} /> Reading models…
        </div>
      ) : (
        <ul className="model-list">
          {models.map((model) => {
            const update = progress[model.id]
            const downloading = model.downloading || update?.state === "downloading" || update?.state === "verifying"
            const share = update?.state === "downloading" && update.total !== undefined && update.total > 0 ? Math.min(1, (update.received ?? 0) / update.total) : undefined
            return (
              <li key={model.id} className={cx("model-row", selected === model.id && model.installed && "is-selected")}>
                <label className="model-pick">
                  <input type="radio" name="whisper-model" checked={selected === model.id && model.installed} disabled={!model.installed} onChange={() => onSelect(model.id)} />
                  <span className="model-name">{model.label}</span>
                  <span className="model-size">{megabytes(model.size)}</span>
                </label>
                {downloading ? (
                  <span className="model-progress">
                    <span className="progress-bar" aria-label={`Downloading ${model.label}`}>
                      <span className="progress-fill" style={{ width: `${String(Math.round((share ?? 0) * 100))}%` }} />
                    </span>
                    <span className="model-size">{update?.state === "verifying" ? "Checking…" : `${String(Math.round((share ?? 0) * 100))}%`}</span>
                    <Button size="sm" onClick={() => run(getHost().voiceModelCancel(model.id))}>
                      Cancel
                    </Button>
                  </span>
                ) : model.installed ? (
                  <Button size="sm" onClick={() => run(getHost().voiceModelRemove(model.id).then(setModels))}>
                    Remove
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => run(getHost().voiceModelDownload(model.id).then(() => setModels((list) => list?.map((item) => (item.id === model.id ? { ...item, downloading: true } : item)))))}>
                    Download
                  </Button>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function VoiceSection() {
  const words = useWords()
  const voice = useApp((state) => state.prefs.voice)
  const platform = useApp((state) => state.platform)
  const engine = voiceEngine(voice.engine, platform)
  const speaking = useVoice((state) => state.speaking === "voice-sample")
  const voices = useSystemVoices()
  const setVoice = (patch: Partial<VoicePrefs>): void => setPrefs({ voice: { ...get().prefs.voice, ...patch } })
  const language = voice.language ?? navigator.language
  const base = language.split("-")[0]?.toLowerCase() ?? ""
  const matching = voices.filter((item) => item.lang.toLowerCase().startsWith(base)).sort((left, right) => left.name.localeCompare(right.name))
  const canDictate = dictationAvailable()
  const canRead = readAloudAvailable()
  const activeThread = useApp((state) => state.layout.activeThreadId)
  const native = hostListens()
  return (
    <div className="settings-page">
      <Head
        title="Voice"
        lead="Talk to the agent and hear its answers. Audio is never recorded or kept: it goes to the recognizer while you speak and is gone when the words are in the composer."
      />
      <h3>Dictation</h3>
      <Row
        id="voice-dictation"
        label="Dictation"
        hint={
          canDictate ? (
            <>
              A microphone beside the send button. <Kbd keys="mod+shift+m" /> starts and stops it; Escape stops it.{words.micPermission === undefined ? "" : ` ${words.micPermission}`}
            </>
          ) : (
            "This window has no speech recognition."
          )
        }
      >
        <Toggle label="Dictation" checked={voice.dictation && canDictate} disabled={!canDictate} onChange={(dictation) => setVoice({ dictation })} />
      </Row>
      {native && (
        <Row
          id="voice-engine"
          label="Recognition"
          hint={
            engine === "whisper"
              ? `Whisper runs on this ${words.computer} with a model you download once. Nothing leaves the ${words.computer}, and it works offline. The words appear when you stop speaking.`
              : "Apple's recognizer shows words as you speak. Depending on the language and your Mac, Apple may process the audio on its servers unless you keep it on this Mac below."
          }
        >
          {words.mac ? (
            <Segmented
              label="Recognition"
              value={voice.engine}
              onChange={(engine) => setVoice({ engine })}
              options={[
                { value: "apple", label: "Apple" },
                { value: "whisper", label: "Whisper" },
              ]}
            />
          ) : (
            <span className="setting-value">Whisper</span>
          )}
        </Row>
      )}
      {native && engine === "apple" && (
        <Row id="voice-on-device" label="Keep speech on this Mac" hint="macOS recognizes on this Mac only and works offline. Needs the language's on-device model, added under System Settings > Keyboard > Dictation.">
          <Toggle label="Keep speech on this Mac" checked={voice.onDevice} onChange={(onDevice) => setVoice({ onDevice })} />
        </Row>
      )}
      {native && engine === "whisper" && <WhisperModels selected={voice.model} onSelect={(model) => setVoice({ model })} />}
      <Row id="voice-language" label="Language" hint="The language you speak, for dictation and for reading answers aloud.">
        <Select value={voice.language ?? ""} onChange={(next) => setVoice(next.length === 0 ? { language: undefined } : { language: next })} label="Language">
          <option value="">Same as the system ({languageName(navigator.language)})</option>
          {DICTATION_LANGUAGES.map((tag) => (
            <option key={tag} value={tag}>
              {languageName(tag)}
            </option>
          ))}
        </Select>
      </Row>
      <Row id="voice-auto-send" label="Send when you stop talking" hint="Otherwise the words wait in the composer for you to read, change, and send.">
        <Toggle label="Send when you stop talking" checked={voice.autoSend} onChange={(autoSend) => setVoice({ autoSend })} />
      </Row>
      <Row id="voice-sounds" label="Listening tones" hint="A soft tone when listening starts and stops.">
        <Toggle label="Listening tones" checked={voice.sounds} onChange={(sounds) => setVoice({ sounds })} />
      </Row>
      {native ? (
        <MicrophoneRow value={voice.device} onChange={(device) => setVoice(device === undefined ? { device: undefined } : { device })} />
      ) : (
        <Row id="voice-microphone" label="Microphone" hint={`Dictation listens on the input chosen in ${words.settingsApp} > Sound.`}>
          <span className="setting-value">System input</span>
        </Row>
      )}
      {native && <WordsRow words={voice.words} onChange={(words) => setVoice({ words })} />}
      <h3>Reading aloud</h3>
      <Row id="voice-read-aloud" label="Read answers aloud" hint="Each finished answer in the thread on screen is read out. Any answer can be read from its Read aloud button.">
        <Toggle label="Read answers aloud" checked={voice.readAloud && canRead} disabled={!canRead} onChange={(readAloud) => setVoice({ readAloud })} />
      </Row>
      <Row id="voice-voice" label="Reading voice" hint={`Voices on this ${words.computer} for ${languageName(language)}.${words.moreVoices === undefined ? "" : ` ${words.moreVoices}`}`}>
        <Select value={voice.voiceId ?? ""} onChange={(next) => setVoice(next.length === 0 ? { voiceId: undefined } : { voiceId: next })} label="Reading voice" disabled={!canRead}>
          <option value="">System default</option>
          {voice.voiceId !== undefined && !matching.some((item) => item.id === voice.voiceId) && <option value={voice.voiceId}>{voices.find((item) => item.id === voice.voiceId)?.name ?? "A voice for another language"}</option>}
          {matching.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name} ({item.lang})
            </option>
          ))}
        </Select>
      </Row>
      <Row id="voice-rate" label="Reading speed">
        <Button size="sm" disabled={!canRead} onClick={() => speak("This is how answers will sound when they are read aloud.", "voice-sample")}>
          {speaking ? "Playing…" : "Play a sample"}
        </Button>
        <Select value={voice.rate} onChange={(next) => setVoice({ rate: Number(next) })} label="Reading speed" disabled={!canRead}>
          {VOICE_RATES.map((rate) => (
            <option key={rate} value={rate}>
              {rate === 1 ? "Normal" : `${String(rate)}×`}
            </option>
          ))}
        </Select>
      </Row>
      <h3>Talk mode</h3>
      <Row
        id="voice-talk"
        label="Talk in a thread"
        hint={
          <>
            In a thread, <AudioLines size={12} className="inline-icon" /> beside the microphone goes back and forth by voice: speak, it sends when you pause, reads the answer, and listens again. Escape or the button ends it, and so does leaving the thread. Approvals still wait for you.
          </>
        }
      >
        <Button size="sm" disabled={!(canDictate && canRead) || activeThread === undefined} title={!(canDictate && canRead) ? "Needs dictation on and a voice to read answers" : activeThread === undefined ? "Open a thread first" : undefined} onClick={() => activeThread !== undefined && (set({ settings: false }), startTalking(activeThread))}>
          Try it in this thread
        </Button>
      </Row>
    </div>
  )
}

function TerminalShellRow() {
  const words = useWords()
  const shell = useApp((state) => state.prefs.terminalShell)
  const [shells, setShells] = useState<readonly string[]>([])
  useEffect(() => {
    let live = true
    getHost()
      .shellsList()
      .then((list) => live && setShells(list))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])
  const choose = (value: string): void => {
    setPrefs({ terminalShell: value === "" ? undefined : value })
    // Idle threads restart now; a running one waits for its turn to end.
    restartEngines()
  }
  return (
    <Row id="terminal-shell" label="Terminal shell" hint={`The shell a thread's terminal opens. Only the login shells this ${words.computer} lists in /etc/shells.`}>
      <Select value={shell ?? ""} onChange={choose} label="Terminal shell">
        <option value="">Your login shell</option>
        {shells.map((path) => (
          <option key={path} value={path}>
            {path}
          </option>
        ))}
        {shell !== undefined && !shells.includes(shell) && <option value={shell}>{shell}</option>}
      </Select>
    </Row>
  )
}

/** The project Settings speaks about when a section is per project: the open one, else the first. */
function useSettingsProject(): { readonly id: string; readonly name: string; readonly path: string } | undefined {
  return useApp(useShallow((state) => {
    const project = state.projects.find((item) => item.id === (state.layout.activeProjectId ?? state.projects[0]?.id))
    return project === undefined ? undefined : { id: project.id, name: project.name, path: project.path }
  }))
}

/** Text boxes holding changes not saved yet; leaving Settings asks first. */
const unsavedEditors = new Set<string>()

/** A text box with Save and Discard that only saves on request, and other tools' text to start from. */
function TextEditor({ id, label, badge, meta, hint, value, max, placeholder, saving = false, onSave, extra, sources = [] }: { readonly id: string; readonly label: string; readonly badge: ReactNode; readonly meta?: ReactNode; readonly hint: ReactNode; readonly value: string; readonly max: number; readonly placeholder: string; readonly saving?: boolean; readonly onSave: (text: string) => void; readonly extra?: ReactNode; readonly sources?: readonly FoundInstructions[] }) {
  const [draft, setDraft] = useState(value)
  useEffect(() => setDraft(value), [value])
  const changed = draft !== value
  useEffect(() => {
    if (changed) unsavedEditors.add(id)
    else unsavedEditors.delete(id)
    return () => void unsavedEditors.delete(id)
  }, [changed, id])
  return (
    <div className="instructions-card" data-setting={id}>
      <div className="instructions-bar">
        <div className="instructions-bar-meta">
          {badge}
          {meta}
        </div>
        <div className="instructions-bar-actions">
          {sources.length > 0 && (
            <Menu
              align="end"
              width={320}
              items={[
                { heading: "Add the text from", id: "heading" },
                ...sources.map((source) => ({
                  id: source.place,
                  label: OTHER_TOOL_LABELS[source.tool],
                  hint: source.place,
                  onSelect: () => setDraft((current) => withImported(current, source.text).slice(0, max)),
                })),
              ]}
              trigger={({ toggle, ref, open }) => (
                <Button ref={ref} size="sm" icon={<Download size={12} />} className={cx(open && "is-active")} onClick={toggle}>
                  Import from…
                </Button>
              )}
            />
          )}
          {extra}
        </div>
      </div>
      <textarea
        className="textarea instructions-editor"
        value={draft}
        maxLength={max}
        rows={14}
        spellCheck={false}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "s" && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            if (changed) onSave(draft)
          }
        }}
      />
      <div className="instructions-foot">
        <span className="instructions-count">
          {draft.length.toLocaleString()} / {max.toLocaleString()}
        </span>
        {changed && <span className="instructions-unsaved">Unsaved changes</span>}
        <span className="instructions-spacer" />
        <Button size="sm" disabled={!changed || saving} onClick={() => setDraft(value)}>
          Discard
        </Button>
        <Button size="sm" variant="primary" disabled={!changed} loading={saving} kbd="mod+s" onClick={() => onSave(draft)}>
          Save
        </Button>
      </div>
      {hint !== undefined && (
        <div className="instructions-foot">
          <span className="setting-hint">{hint}</span>
        </div>
      )}
    </div>
  )
}

/**
 * One editor for the two places instructions live, as Codex, Claude Code, and Pi keep them too:
 * text every project gets (Runrail keeps it), and the open project's own AGENTS.md.
 */
function InstructionsSection() {
  const saved = useApp((state) => state.prefs.instructions ?? "")
  const project = useSettingsProject()
  const [scope, setScope] = useState<"all" | "project">("all")
  const [found, setFound] = useState<readonly FoundInstructions[]>([])
  useEffect(() => {
    let live = true
    getHost()
      .otherToolsScan(project?.path)
      .then((result) => live && setFound(result.instructions))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [project?.path])
  const shown = project === undefined ? "all" : scope
  return (
    <div className="settings-page">
      <div className="settings-head-row" data-setting="instructions-scope">
        <h2>Instructions</h2>
        <div className="settings-head-actions">
          <Segmented
            label="Applies to"
            value={shown}
            disabled={project === undefined}
            onChange={setScope}
            options={[
              { value: "all", label: "All projects" },
              { value: "project", label: project === undefined ? "This project" : project.name, title: project === undefined ? "Open a project first" : `Saved as AGENTS.md in ${project.name}` },
            ]}
          />
        </div>
      </div>
      <p className="settings-lead">
        {shown === "all" ? "Applied to every thread across all projects (Runrail, Claude Code, and Codex)." : `Applied to threads in ${project?.name ?? "this project"} after global instructions.`}
      </p>
      {shown === "all" || project === undefined ? (
        <TextEditor
          key="all"
          id="global-instructions"
          label="Instructions for all projects"
          badge={<span className="settings-pill">Global · Runrail</span>}
          hint="Plain text or Markdown. Running agents pick up changes after their current turn."
          value={saved}
          max={MAX_INSTRUCTIONS}
          placeholder={"Prefer small, reviewable changes.\nRun the tests before saying a change works."}
          sources={found.filter((item) => item.scope === "global")}
          onSave={(text) => {
            setPrefs({ instructions: text })
            restartEngines()
            toast("success", "Instructions saved")
          }}
        />
      ) : (
        <ProjectInstructionsEditor key={project.id} project={project} sources={found.filter((item) => item.scope === "project")} />
      )}
    </div>
  )
}

function ProjectInstructionsEditor({ project, sources }: { readonly project: { readonly id: string; readonly name: string; readonly path: string }; readonly sources: readonly FoundInstructions[] }) {
  const words = useWords()
  const [file, setFile] = useState<ProjectInstructions | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let live = true
    getHost()
      .instructionsRead(project.path)
      .then((value) => live && setFile(value))
      .catch((caught: unknown) => live && setError(toHostError(caught).message))
    return () => {
      live = false
    }
  }, [project.path])
  if (error !== undefined && file === undefined) return <p className="setting-hint is-error" data-setting="project-instructions">AGENTS.md in {project.name}: {error}</p>
  if (file === undefined)
    return (
      <div className="pane-loading" data-setting="project-instructions">
        <Spinner size={12} /> Reading AGENTS.md…
      </div>
    )
  return (
    <TextEditor
      id="project-instructions"
      label={`Instructions for ${project.name}`}
      badge={<span className="settings-pill is-mono">AGENTS.md</span>}
      meta={
        <>
          {!file.exists && <span className="settings-pill">Not created yet</span>}
          {file.claudeFile && <span className="settings-pill is-mono">+ CLAUDE.md</span>}
        </>
      }
      hint={
        <>
          Saved in {project.name}, read by Runrail, Codex, and other agents.{file.claudeFile ? " Both AGENTS.md and CLAUDE.md are loaded." : ""}
          {error !== undefined && <span className="is-error"> {error}</span>}
        </>
      }
      value={file.text}
      max={MAX_PROJECT_INSTRUCTIONS}
      placeholder={"## Commands\n- Test: bun test\n\n## Conventions\n- ..."}
      saving={saving}
      sources={sources}
      extra={
        file.exists ? (
          <Button size="sm" icon={<FolderOpen size={12} />} onClick={() => void reveal(project.path, "AGENTS.md")}>
            {words.showIn}
          </Button>
        ) : undefined
      }
      onSave={(text) => {
        setSaving(true)
        setError(undefined)
        getHost()
          .instructionsWrite(project.path, text)
          .then((value) => {
            setFile(value)
            restartEngines(project.id)
            toast("success", `AGENTS.md saved in ${project.name}`)
          })
          .catch((caught: unknown) => setError(toHostError(caught).message))
          .finally(() => setSaving(false))
      }}
    />
  )
}

function SkillsSection() {
  const project = useSettingsProject()
  const revision = useImportRevision((state) => state.skills)
  const [importing, setImporting] = useState(false)
  const [imported, setImported] = useState(0)
  const [skillCount, setSkillCount] = useState<number | undefined>()
  const importFolder = (): void => {
    if (project === undefined) return
    setImporting(true)
    getHost()
      .skillImport(project.path)
      .then((skill) => {
        if (skill === null) return
        toast("success", `${skill.name} copied into ${skill.path}.`)
        setImported((count) => count + 1)
      })
      .catch((caught: unknown) => toast("error", `Could not import the skill: ${toHostError(caught).message}`))
      .finally(() => setImporting(false))
  }
  return (
    <div className="settings-page" data-setting="skills">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Skills</h2>
          {skillCount !== undefined && <span className="settings-pill is-accent is-count">{skillCount}</span>}
        </div>
        {project !== undefined && (
          <div className="settings-head-actions">
            <Button size="sm" icon={<Download size={14} />} onClick={() => openDialog({ kind: "other-tools", section: "skills", projectId: project.id })} data-setting="skill-from-tools" title="Skills set up in Claude Code, Codex, opencode, and Pi">
              From other tools…
            </Button>
            <Button size="sm" icon={<FolderOpen size={14} />} loading={importing} onClick={importFolder} data-setting="skill-import" title="Copy a folder with a SKILL.md into this project's .agents/skills">
              Import folder…
            </Button>
          </div>
        )}
      </div>
      <p className="settings-lead">
        {project === undefined ? "Open a project to manage its skills." : `Reusable playbooks for ${project.name} and your global library. Toggle off to exclude from this project.`}
      </p>
      {project !== undefined && <ProjectSkills projectId={project.id} reloadSignal={imported + revision} onCountChange={setSkillCount} />}
    </div>
  )
}

function Subagents() {
  const project = useSettingsProject()
  const catalog = useCatalog(project?.id)
  const [creating, setCreating] = useState(false)
  const [agentCount, setAgentCount] = useState<number | undefined>()
  const totalCount = agentCount === undefined ? undefined : agentCount + catalog.agents.length
  return (
    <div className="settings-page" data-setting="subagents">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Subagents</h2>
          {totalCount !== undefined && <span className="settings-pill is-accent is-count">{totalCount}</span>}
        </div>
        {project !== undefined && (
          <div className="settings-head-actions">
            <Button size="sm" icon={<Download size={14} />} disabled={creating} title="Subagents set up in Claude Code and opencode" onClick={() => openDialog({ kind: "other-tools", section: "agents", projectId: project.id })} data-setting="subagent-import">
              From other tools…
            </Button>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} disabled={creating} onClick={() => setCreating(true)}>
              Add subagent
            </Button>
          </div>
        )}
      </div>
      <p className="settings-lead">Specialists the main agent can delegate tasks to with their own context. Used by Claude Code threads.</p>
      {project === undefined ? (
        <p className="setting-hint">Open a project to manage its subagents.</p>
      ) : (
        <SubagentEditor project={project} creating={creating} onCreatingChange={setCreating} onCountChange={setAgentCount} />
      )}
      {project !== undefined && catalog.agents.length > 0 && (
        <>
          <h3>Offered by the engine</h3>
          <ul className="entry-list">
            {catalog.agents.map((agent) => (
              <li key={agent.id} className="entry-row">
                <span className="entry-mark" aria-hidden="true">
                  <Bot size={14} />
                </span>
                <span className="entry-text">
                  <span className="entry-head">
                    <span className="entry-name">{agent.role ?? agent.id}</span>
                    {agent.capabilities !== undefined && agent.capabilities.length > 0 && (
                      <span className="settings-pill is-info">{agent.capabilities.length === 1 ? "1 capability" : `${String(agent.capabilities.length)} capabilities`}</span>
                    )}
                  </span>
                  {agent.description !== undefined && <span className="entry-scope">{agent.description}</span>}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

function GithubEventRelaySettings() {
  const [status, setStatus] = useState<GithubRelayStatus>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const reload = (): void => {
    void getHost().githubRelayStatus().then(setStatus).catch((value: unknown) => setError(toHostError(value).message))
  }
  useEffect(reload, [])
  const pair = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const next = await getHost().githubRelayPair()
      setStatus(next)
      if (next.state === "paired") toast("success", "GitHub CI event relay connected")
      else if (next.message !== undefined) setError(next.message)
    } catch (value) {
      setError(toHostError(value).message)
    } finally {
      setBusy(false)
    }
  }
  const unpair = async (): Promise<void> => {
    setBusy(true)
    setError(undefined)
    try {
      const next = await getHost().githubRelayUnpair()
      setStatus(next)
      if (next.message !== undefined) setError(next.message)
      else toast("info", "GitHub event relay disconnected; local CI polling continues")
    } catch (value) {
      setError(toHostError(value).message)
      reload()
    } finally {
      setBusy(false)
    }
  }
  const detail = status?.state === "paired"
    ? `Connected to installation ${status.installationId}. The relay keeps only CI event metadata. When you click Fix or enable Watch, selected log excerpts are added to the thread and sent to its connected model provider or coding tool; they remain in local thread history. GitHub credentials stay on this computer.`
    : status?.state === "unpaired"
      ? "Off by default. Connect the GitHub App only if you want CI event notices while Runrail is closed; local polling remains the fallback."
      : status?.message ?? "Checking GitHub event relay configuration…"
  return (
    <div className="settings-card" data-setting="github-event-relay" aria-label="GitHub CI event relay">
      <div className="settings-card-row">
        <div className="settings-card-row-main">
          <span className="entry-mark" aria-hidden="true">
            <GitPullRequest size={14} />
          </span>
          <div className="settings-card-row-copy">
            <div className="settings-card-row-title">
              <span>GitHub CI event relay</span>
              {status?.state === "paired" && <span className="settings-pill is-ok">Connected</span>}
            </div>
            <span className="settings-card-row-hint">{detail}</span>
            {error !== undefined && <span className="setting-hint is-error" role="alert">{error}</span>}
          </div>
        </div>
        {status?.state === "paired" ? (
          <Button size="sm" disabled={busy} loading={busy} onClick={() => void unpair()}>
            Disconnect
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={busy || status?.state === "not-configured"} loading={busy} onClick={() => void pair()}>
            Connect GitHub App
          </Button>
        )}
      </div>
    </div>
  )
}

function Projects() {
  const words = useWords()
  const projects = useApp((state) => state.projects)
  const threads = useApp((state) => state.threads)
  const hosts = useCodeHostRecords()
  const [expanded, setExpanded] = useState<string | undefined>()
  // Opening the page reads each folder's remotes again, so a remote added on disk shows up.
  useEffect(() => {
    void readAllProjectGit(30_000)
  }, [])
  return (
    <div className="settings-page" data-setting="projects">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Projects</h2>
          {projects.length > 0 && <span className="settings-pill is-accent is-count">{projects.length}</span>}
        </div>
        <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => void pickProject()}>
          Add project
        </Button>
      </div>
      <p className="settings-lead" data-setting="browser-sign-ins">
        Folders Runrail works in. Expand a project to add related folders, keep browser preview sign-ins, or confirm a git host. Removing one only takes it out of the sidebar.
      </p>
      {projects.length === 0 ? (
        <div className="entry-empty">
          <FolderOpen size={18} />
          <span>No projects yet. Add a folder to start working in it.</span>
        </div>
      ) : (
        <ul className="entry-list project-compact-list">
          {projects.map((project) => {
            const count = threads.filter((thread) => thread.projectId === project.id && thread.archived !== true).length
            const gitRow = projectGitRow(project, hosts.records)
            const folderCount = project.folders?.length ?? 0
            const isOpen = expanded === project.id
            const pathLabel = project.remote === undefined ? compactPath(project.path) : `${project.remote.host}:${project.path}`
            return (
              <li key={project.id} className={cx("project-compact-item", isOpen && "is-open")} data-setting={`project-${project.id}`}>
                <div className="project-compact-row">
                  <button
                    type="button"
                    className="project-compact-toggle"
                    aria-expanded={isOpen}
                    aria-label={`${isOpen ? "Collapse" : "Configure"} ${project.name}`}
                    onClick={() => setExpanded(isOpen ? undefined : project.id)}
                  >
                    <ProjectBadge id={project.id} name={project.name} size="md" />
                    <span className="entry-text">
                      <span className="entry-head">
                        <span className="entry-name">{project.name}</span>
                        {gitRow.host !== undefined && (
                          <span className={cx("settings-pill", gitRow.answer === "ask" && "is-warn")}>
                            <GitBranch size={11} />
                            {gitRow.answer === "ask" ? "Confirm host" : gitRow.text}
                          </span>
                        )}
                        {folderCount > 0 && <span className="settings-pill is-info">+{plural(folderCount, "folder")}</span>}
                        {project.browserSignIns === true && <span className="settings-pill is-ok">Saved sign-ins</span>}
                      </span>
                      <span className="entry-scope" title={project.remote === undefined ? project.path : `${project.remote.host}:${project.path}`}>
                        {pathLabel} · {count === 0 ? "no threads" : plural(count, "thread")}
                      </span>
                    </span>
                    <span className="project-compact-chevron" aria-hidden="true">
                      {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </span>
                  </button>
                  <span className="entry-actions">
                    {project.remote === undefined && (
                      <IconButton label={words.reveal} size="sm" onClick={() => void reveal(project.path)}>
                        <FolderOpen size={14} />
                      </IconButton>
                    )}
                    <IconButton
                      label={`Remove ${project.name}`}
                      size="sm"
                      onClick={() =>
                        confirmAction({
                          title: `Remove ${project.name}?`,
                          body: "The project and its threads leave the sidebar. Files on disk and engine history are not deleted.",
                          confirm: "Remove",
                          danger: true,
                          onConfirm: () => void closeProject(project.id),
                        })
                      }
                    >
                      <Trash size={14} />
                    </IconButton>
                  </span>
                </div>
                {isOpen && (
                  <div className="project-compact-drawer">
                    <ProjectGitLine project={project} records={hosts.records} onChanged={hosts.reload} />
                    {project.remote === undefined && <ProjectFolders project={project} />}
                    {project.remote === undefined && <ProjectSignIns project={project} />}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      {hosts.problem !== undefined && <p className="setting-hint is-error">{hosts.problem}</p>}
    </div>
  )
}

function ImportSection() {
  const project = useSettingsProject()
  const tiles = [
    { id: "skills" as const, title: "Skills", hint: "Claude Code, Codex, opencode, Pi", icon: <Sparkles size={14} />, action: () => project !== undefined && openDialog({ kind: "other-tools", section: "skills", projectId: project.id }), needsProject: true },
    { id: "servers" as const, title: "MCP servers", hint: "Claude Code, Codex, Cursor, Gemini CLI", icon: <Cable size={14} />, action: () => project !== undefined && openDialog({ kind: "other-tools", section: "servers", projectId: project.id }), needsProject: true },
    { id: "agents" as const, title: "Subagents", hint: "Claude Code, opencode", icon: <Bot size={14} />, action: () => project !== undefined && openDialog({ kind: "other-tools", section: "agents", projectId: project.id }), needsProject: true },
    { id: "instructions" as const, title: "Instructions", hint: "Import global or project rules", icon: <FileText size={14} />, action: () => set({ settings: "instructions" }), needsProject: false },
  ]
  return (
    <div className="settings-page">
      <Head title="Import" lead="Bring over sessions, tools, and providers from other coding apps. Originals are never modified and secrets are never copied." />
      <h3>Past coding sessions</h3>
      <div className="settings-card" data-setting="import-sessions">
        <div className="settings-card-row">
          <div className="settings-card-row-main">
            <span className="entry-mark" aria-hidden="true">
              <History size={14} />
            </span>
            <div className="settings-card-row-copy">
              <div className="settings-card-row-title">Import sessions</div>
              <span className="settings-card-row-hint">
                {project === undefined ? "Open a project first; sessions are listed per folder." : `Copy transcripts recorded by other tools for ${project.name} into new threads.`}
              </span>
            </div>
          </div>
          <Button size="sm" variant="primary" disabled={project === undefined} onClick={() => project !== undefined && openDialog({ kind: "import", projectId: project.id })}>
            Choose sessions…
          </Button>
        </div>
      </div>
      <h3 data-setting="import-from-tools">Bring over from other tools</h3>
      <div className="import-grid">
        {tiles.map((tile) => (
          <div key={tile.id} className="import-tile">
            <span className="entry-mark" aria-hidden="true">
              {tile.icon}
            </span>
            <div className="import-tile-copy">
              <span className="import-tile-title">{tile.title}</span>
              <span className="import-tile-hint">{tile.hint}</span>
            </div>
            <Button size="sm" disabled={tile.needsProject && project === undefined} title={tile.needsProject && project === undefined ? "Open a project first" : undefined} onClick={tile.action}>
              {tile.id === "instructions" ? "Open" : "Import…"}
            </Button>
          </div>
        ))}
      </div>
      <h3 data-setting="import-providers">Providers from other tools</h3>
      <p className="setting-hint">Addresses and environment variable names found in Codex, Pi, and opencode.</p>
      <ImportProviders />
    </div>
  )
}

function Updates() {
  const prefs = usePrefs()
  const version = useApp((state) => state.hostVersion)
  const { supported, status } = useUpdates()
  if (!supported) {
    return (
      <Row label="Updates" hint="This build does not update itself. Release builds check a signed update feed and verify every download before installing.">
        <span className="setting-value">{version.length === 0 ? "Development build" : `Version ${version}`}</span>
      </Row>
    )
  }
  const update = status.phase === "idle" || status.phase === "current" ? undefined : status.update
  const busy = status.phase === "checking" || status.phase === "installing"
  return (
    <>
      <Row label="Check for updates automatically" hint="Checks a signed feed at launch and every few hours. Nothing is downloaded until you choose to install.">
        <Toggle label="Check for updates automatically" checked={prefs.checkUpdates} onChange={(checkUpdates) => setPrefs({ checkUpdates })} />
      </Row>
      <Row label="Version" hint={updateHint(status, version)}>
        <Button size="sm" loading={status.phase === "checking"} disabled={busy} onClick={() => void checkForUpdates()}>
          Check now
        </Button>
      </Row>
      {update !== undefined && (
        <div className="update-card" role="status">
          <div className="update-card-head">
            <Download size={14} aria-hidden />
            <strong>Runrail {update.version}</strong>
            <span className="update-card-meta">
              You have {update.current}
              {update.date === undefined ? "" : ` · released ${update.date.slice(0, 10)}`}
            </span>
          </div>
          {update.notes !== undefined && <pre className="update-notes">{update.notes}</pre>}
          {status.phase === "failed" && (
            <div className="update-error">
              <CircleAlert size={14} aria-hidden /> {status.message}
            </div>
          )}
          <div className="update-actions">
            <span className="setting-hint">Running threads stop when the app restarts. Their history is kept.</span>
            <Button variant="primary" size="sm" loading={status.phase === "installing"} disabled={busy} onClick={() => void installUpdate()}>
              {status.phase === "installing" ? "Installing" : status.phase === "failed" ? "Try again" : "Install and restart"}
            </Button>
          </div>
        </div>
      )}
    </>
  )
}

function updateHint(status: ReturnType<typeof useUpdates.getState>["status"], version: string): ReactNode {
  const current = version.length === 0 ? "This build" : `Version ${version}`
  switch (status.phase) {
    case "checking":
      return `${current}. Checking for updates.`
    case "current":
      return `${current} is the latest. Checked ${relativeTime(status.checkedAt)}.`
    case "available":
      return `${current}. An update is ready to install.`
    case "installing":
      return "Downloading and verifying the update. The app restarts when it is installed."
    case "failed":
      return status.update === undefined ? (
        <span className="setting-hint is-error">
          <CircleAlert size={12} aria-hidden /> Could not check for updates: {status.message}
        </span>
      ) : (
        `${current}. The update did not install.`
      )
    default:
      return `${current}.`
  }
}

function Models() {
  const prefs = usePrefs()
  const project = useApp((state) => state.projects.find((item) => item.id === (state.layout.activeProjectId ?? state.projects[0]?.id)))
  const catalog = useCatalog(project?.id)
  const start = startSelection(prefs)
  const known = catalog.loading || catalog.connectionsError !== undefined ? undefined : catalog.connections
  // Only tools the app can start; ones it cannot (no launch command yet) would only be noise here.
  // With connection settings, the providers list above offers every tool found here instead.
  const tools = catalog.tools !== undefined ? [] : catalog.harnesses.filter((tool) => listedTool(tool.id) && (TOOL_BACKENDS as readonly string[]).includes(tool.id))
  return (
    <div className="settings-page">
      <Head title="Models" lead="What a new thread starts with, and the connections models come through. Every thread changes its model and reasoning from the model menu in the composer." />
      <Row
        id="start-on"
        label="Default model and reasoning"
        hint={catalog.tools === undefined ? "What a new thread starts on, and how hard it thinks. Follows the model you last picked for a new thread. Claude Code, Codex, GitHub Copilot, and Pi run with the login they already have." : "What a new thread starts on, and how hard it thinks. Follows the model you last picked for a new thread; adding a provider never changes it."}
      >
        <ModelPicker
          className="is-field"
          side="bottom"
          align="end"
          catalog={catalog}
          value={{ ...start, thinking: prefs.defaultThinking }}
          problem={selectionProblem(start, known, prefs.developer, known === undefined ? undefined : catalog.tools)}
          busy={false}
          onPick={setStartDefault}
          onThinking={(defaultThinking: Thinking) => setPrefs({ defaultThinking })}
        />
      </Row>

      <div className="settings-embed" data-setting="connections">
        <ConnectionsPage />
      </div>

      {tools.length > 0 && (
        <>
          <h3 data-setting="coding-tools">Coding tools on this computer</h3>
          <ul className="provider-list">
            {tools.map((tool) => {
              // The model menu offers only the tools the app knows how to start.
              const offered = (TOOL_BACKENDS as readonly string[]).includes(tool.id)
              // What the engine found when it asked the tool about itself. Tools the app cannot start are listed as they are.
              const state: ToolState | "other" = offered ? toolState(catalog.harnesses, tool.id as BackendId) : "other"
              const usable = state === "ready" || state === "unknown"
              // A tool that was found but never said whether someone is signed in is not called ready.
              const unasked = state === "ready" && catalog.harnesses.find((item) => item.id === tool.id)?.signedIn === undefined
              const found = typeof tool.version === "string" && tool.version.length > 0 ? `Version ${tool.version}. ` : ""
              return (
                <li key={tool.id} className="provider-row">
                  <span className={cx("provider-state", usable ? "is-ok" : state === "signed-out" ? "is-warn" : "is-off")}>
                    {usable ? <Check size={12} /> : state === "signed-out" ? <CircleAlert size={12} /> : <Minus size={12} />}
                    {unasked ? "Installed" : TOOL_STATE_TEXT[state]}
                  </span>
                  <span className="provider-name">{offered ? BACKEND_LABELS[tool.id as BackendId] : (tool.name ?? tool.id)}</span>
                  <span className="provider-hint">
                    {state === "other"
                      ? "Needs a launch command, which the app cannot set yet."
                      : state === "missing"
                        ? "Not found on this computer."
                        : state === "signed-out"
                          ? "Sign in with the tool in a terminal, then refresh."
                          : unasked
                            ? `${found}Its login is not checked here.`
                            : `${found}Runs with its own login.`}
                  </span>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

/**
 * The engine also reports its own loop, the recorded-session player, and the generic PTY adapter
 * for any command that prints JSON lines. None is a tool someone installs, so none is listed.
 */
const NOT_TOOLS: ReadonlySet<string> = new Set(["native", "replay", "pty"])

export function listedTool(id: string): boolean {
  return !NOT_TOOLS.has(id)
}

const TOOL_STATE_TEXT: Record<ToolState | "other", string> = {
  ready: "Ready",
  unknown: "In the model menu",
  missing: "Not installed",
  "signed-out": "Not signed in",
  other: "Not in the app",
}

const PERMISSION_TEXT: Record<Access, string> = {
  plan: "The agent reads the project and proposes steps. It changes nothing until you leave Plan.",
  ask: "The agent reads freely and asks before every edit, command, or network call.",
  "auto-edit": "Edits inside the workspace apply without asking. Commands and network calls still ask.",
  auto: "Claude Code's auto mode or Codex's Approve for me: the tool's own reviewer approves routine actions and stops risky ones. Other tools, and Claude Code where its auto mode is unavailable, ask instead.",
  full: "Everything runs without asking. Use only for workspaces you can throw away.",
}

function ScopedRulesEditor() {
  const prefs = usePrefs()
  const project = useSettingsProject()
  const projectRules = useApp((state) => (project === undefined ? undefined : state.projects.find((item) => item.id === project.id)?.permissionRules))
  const [scope, setScope] = useState<"global" | "project">(() => (project !== undefined ? "project" : "global"))
  const effectiveScope = scope === "project" && project !== undefined ? "project" : "global"
  const rules: readonly PermissionRule[] = effectiveScope === "project" ? (projectRules ?? []) : (prefs.permissionRules ?? [])
  const [policy, setPolicy] = useState<PermissionPolicy>("ask")
  const [tool, setTool] = useState("run_command")
  const [match, setMatch] = useState("")
  const [error, setError] = useState<string | undefined>()

  const save = (next: readonly PermissionRule[]): void => {
    if (effectiveScope === "project" && project !== undefined) {
      setProjectPermissionRules(project.id, next)
      restartEngines(project.id)
    } else {
      setGlobalPermissionRules(next)
      restartEngines()
    }
  }

  const addRule = (candidate: PermissionRule): void => {
    if (!isValidPermissionRule(candidate)) {
      setError("Enter a valid tool name (letters, numbers, _, ., :, or -) and a non-empty pattern without control characters.")
      return
    }
    const key = ruleKey(candidate)
    const filtered = rules.filter((item) => ruleKey(item) !== key)
    if (filtered.length >= MAX_PERMISSION_RULES) {
      setError(`You can save up to ${String(MAX_PERMISSION_RULES)} rules per scope.`)
      return
    }
    setError(undefined)
    save([...filtered, candidate])
    setMatch("")
  }

  const removeRule = (target: PermissionRule): void => {
    const key = ruleKey(target)
    save(rules.filter((item) => ruleKey(item) !== key))
  }

  const existingKeys = new Set(rules.map(ruleKey))

  return (
    <section className="scoped-rules" data-setting="scoped-approval-rules">
      <div className="scoped-rules-head">
        <div>
          <h3>Scoped approval rules</h3>
          <p className="setting-hint">Use * for any text and ? for one character. Deny takes priority. Rules apply when the native engine restarts after running work finishes.</p>
        </div>
        {project !== undefined && (
          <div className="segmented" role="tablist" aria-label="Rule scope">
            <button type="button" role="tab" aria-selected={effectiveScope === "project"} className={cx("segment", effectiveScope === "project" && "is-active")} onClick={() => setScope("project")}>
              {project.name}
            </button>
            <button type="button" role="tab" aria-selected={effectiveScope === "global"} className={cx("segment", effectiveScope === "global" && "is-active")} onClick={() => setScope("global")}>
              Global
            </button>
          </div>
        )}
      </div>
      <div className="scoped-rules-presets" aria-label="Quick-add guardrails">
        {PRESET_GUARDRAILS.map((preset) => {
          const added = existingKeys.has(ruleKey(preset.rule))
          return (
            <button
              key={preset.id}
              type="button"
              className={cx("preset-rule-chip", added && "is-added")}
              disabled={added}
              title={preset.description}
              onClick={() => addRule(preset.rule)}
            >
              <span className={cx("rule-badge", `is-${preset.rule.policy}`)}>{preset.rule.policy}</span>
              <span>{preset.label}</span>
            </button>
          )
        })}
      </div>
      <form
        className="scoped-rules-form"
        onSubmit={(event) => {
          event.preventDefault()
          addRule({ tool: tool.trim(), match: match.trim(), policy })
        }}
      >
        <Select label="Rule policy" value={policy} onChange={(next) => setPolicy(next as PermissionPolicy)}>
          <option value="ask">Always ask</option>
          <option value="deny">Deny</option>
          <option value="allow">Allow</option>
        </Select>
        <Select label="Tool" value={tool} onChange={setTool}>
          {COMMON_RULE_TOOLS.map((item) => (
            <option key={item} value={item}>
              {item}
            </option>
          ))}
        </Select>
        <input
          type="text"
          className="scoped-rules-input"
          aria-label="Pattern"
          placeholder="Pattern, e.g. git push* or .github/workflows/*"
          value={match}
          maxLength={256}
          onChange={(event) => {
            setMatch(event.target.value)
            if (error !== undefined) setError(undefined)
          }}
        />
        <Button type="submit" size="sm" variant="secondary" disabled={match.trim().length === 0}>
          Add rule
        </Button>
      </form>
      {error !== undefined && <p className="setting-error">{error}</p>}
      {rules.length === 0 ? (
        <p className="setting-hint">No {effectiveScope === "project" ? "project" : "global"} rules yet. Pick a guardrail above or add a custom pattern.</p>
      ) : (
        <div className="scoped-rules-list" role="list">
          {rules.map((rule) => (
            <div key={ruleKey(rule)} className="scoped-rule-row" role="listitem">
              <span className={cx("rule-badge", `is-${rule.policy}`)}>{rule.policy}</span>
              <code className="scoped-rule-code">
                {rule.tool}: {rule.match}
              </code>
              <IconButton label={`Remove ${rule.tool} ${rule.match}`} size="sm" onClick={() => removeRule(rule)}>
                <X size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function Permissions() {
  const prefs = usePrefs()
  return (
    <div className="settings-page">
      <Head title="Permissions" lead="Where new threads start. Change it per thread from the composer toolbar, or with Shift-Tab while typing." />
      <div className="choice-list" role="radiogroup" aria-label="Default permissions" data-setting="default-permissions">
        {ACCESS_ORDER.map((id) => {
          const active = accessOf(prefs.defaultMode, prefs.defaultPermission) === id
          return (
            <button key={id} type="button" role="radio" aria-checked={active} className={cx("choice", active && "is-active", id === "full" && "is-danger")} onClick={() => {
                const choose = (): void => setPrefs(id === "plan" ? { defaultMode: "plan" } : { defaultMode: "agent", defaultPermission: id })
                if (id !== "full" || active) choose()
                else confirmAction({ title: "Start every new thread with full access?", body: PERMISSION_TEXT.full, confirm: "Use full access", danger: true, onConfirm: choose })
              }}>
              <span className="choice-radio" aria-hidden />
              <span className="choice-text">
                <span className="choice-label">{ACCESS_LABELS[id]}</span>
                <span className="choice-hint">{PERMISSION_TEXT[id]}</span>
              </span>
            </button>
          )
        })}
      </div>
      <ScopedRulesEditor />
      <div className="callout">
        <ShieldCheck size={14} />
        <span>Approvals gate what the agent may do, but the agent still runs as your user. Local processes are not a sandbox for untrusted code; use a worktree or a container for risky work.</span>
      </div>
      <ComputerSettings />
    </div>
  )
}

function Shortcuts() {
  const sendKey = useApp((state) => state.prefs.sendKey)
  const [query, setQuery] = useState("")
  const composer = [
    { id: "composer-send", keys: sendKey === "enter" ? "enter" : "mod+enter", label: "Send, or queue while the agent works" },
    { id: "composer-newline", keys: "shift+enter", label: "New line" },
    { id: "composer-steer", keys: sendKey === "enter" ? "mod+enter" : "mod+alt+enter", label: "Steer the running turn" },
    { id: "composer-stop", keys: "escape", label: "Stop the agent" },
    { id: "composer-mention", keys: "@", label: "Mention a file" },
    { id: "composer-slash", keys: "/", label: "Slash commands" },
    { id: "composer-mode", keys: "shift+tab", label: "Switch between Ask, Auto-edit, and Plan" },
  ]
  const q = query.trim().toLowerCase()
  const matches = (item: { readonly label: string; readonly keys: string }): boolean => q.length === 0 || item.label.toLowerCase().includes(q) || item.keys.toLowerCase().includes(q)
  const sections = [
    ...(["General", "Go to", "Layout", "Threads"] as const).map((group) => ({
      title: group,
      items: SHORTCUTS.filter((item) => item.group === group && matches(item)),
    })),
    { title: "Composer", items: composer.filter(matches) },
  ].filter((section) => section.items.length > 0)
  return (
    <div className="settings-page" data-setting="shortcuts">
      <Head title="Shortcuts" lead="Keyboard shortcuts across navigation, inspector panels, threads, and the composer." />
      <label className="skills-search">
        <Search size={14} aria-hidden="true" />
        <input value={query} placeholder="Filter shortcuts…" aria-label="Filter shortcuts" onChange={(event) => setQuery(event.target.value)} />
        {query.length > 0 && (
          <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
            <X size={12} />
          </button>
        )}
      </label>
      {sections.length === 0 ? (
        <div className="entry-empty">
          <Keyboard size={16} />
          <span>No shortcuts match “{query.trim()}”.</span>
        </div>
      ) : (
        sections.map((section) => (
          <section key={section.title}>
            <h3>
              <span>{section.title}</span>
              <span className="settings-pill is-count">{section.items.length}</span>
            </h3>
            <div className="settings-card">
              <dl className="shortcut-list">
                {section.items.map((item) => (
                  <div key={item.id} className="shortcut-row">
                    <dt>{item.label}</dt>
                    <dd>
                      <Kbd keys={item.keys} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        ))
      )}
    </div>
  )
}

function Developer() {
  const prefs = usePrefs()
  const { hostVersion, platform, startupMs, activeThreadId, projectId } = useApp(
    useShallow((state) => ({ hostVersion: state.hostVersion, platform: state.platform, startupMs: state.startupMs, activeThreadId: state.layout.activeThreadId, projectId: state.layout.activeProjectId ?? state.projects[0]?.id })),
  )
  const [serviceContract, setServiceContract] = useState<Contract | undefined>(() => (projectId === undefined ? undefined : projectContract(projectId)))
  const runtime = useApp((state) => (activeThreadId === undefined ? undefined : state.runtime[activeThreadId]))
  const diagnostics = useDiagnostics()
  const [engines, setEngines] = useState<{ list?: readonly EngineInfo[]; error?: string; loading: boolean }>({ loading: true })
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let live = true
    setEngines((current) => ({ ...current, loading: true }))
    getHost()
      .engineList()
      .then((list) => live && setEngines({ list, loading: false }))
      .catch((error: unknown) => live && setEngines({ error: toHostError(error).code, loading: false }))
    return () => {
      live = false
    }
  }, [nonce])

  // Without an open thread the project's own engine answers; both speak the same contract.
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    projectCapability(projectId, "control")
      .then(() => live && setServiceContract(projectContract(projectId)))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [projectId])

  const contract = runtime?.contract ?? serviceContract
  const contractSource = runtime?.contract !== undefined ? " (open thread)" : serviceContract !== undefined ? " (project engine)" : ""
  const capabilities = Object.entries(contract?.capabilities ?? {}).sort(([left], [right]) => left.localeCompare(right))
  const counters = Object.entries(diagnostics.counters).sort(([left], [right]) => left.localeCompare(right))
  const report = JSON.stringify(
    {
      host: { kind: getHost().kind, version: hostVersion, platform, ...(startupMs === undefined ? {} : { startupMs }) },
      contract: contract === undefined ? undefined : { protocol: contract.protocol, apiVersion: contract.apiVersion, runrailVersion: contract.runrailVersion },
      engines: engines.list?.map((engine) => ({ state: engine.state, backend: engine.backend, instance: engine.instance })),
      counters: diagnostics.counters,
      recentErrors: diagnostics.lastCodes.map((entry) => entry.code),
      threadOpens: diagnostics.opens.map(({ backend, totalMs, items, steps }) => ({ backend, totalMs, items, steps: Object.fromEntries(steps) })),
      historyDrawn: diagnostics.paints.map(({ kind, ms, items }) => ({ kind, ms, items })),
      uptimeMs: Date.now() - diagnostics.startedAt,
    },
    null,
    2,
  )

  return (
    <div className="settings-page">
      <Head title="Advanced" lead="For trying Runrail without a model, and for reporting a problem. Nothing here changes how your threads run unless you turn it on." />
      <Row id="developer-mode" label="Developer mode" hint="Adds the tools below to the app. Turn it off to hide them again; threads you started with them keep working.">
        <Toggle label="Developer mode" checked={prefs.developer} onChange={(developer) => setPrefs({ developer })} />
      </Row>
      <ul className="advanced-list" aria-label="What developer mode adds">
        {DEVELOPER_ADDS.map((item) => (
          <li key={item.title} className={cx(!prefs.developer && "is-off")}>
            <span className="advanced-title">{item.title}</span>
            <span className="advanced-text">{item.text}</span>
          </li>
        ))}
      </ul>
      {prefs.developer && (
        <Row label="New threads start on" hint="Replay plays a recorded session back. Runrail with no model picked uses the test model. Both cost nothing.">
          <Select value={prefs.defaultBackend} onChange={(next) => setPrefs({ defaultBackend: next as BackendId })} label="New threads start on">
            {BACKENDS.map((id) => (
              <option key={id} value={id}>
                {BACKEND_LABELS[id]}
              </option>
            ))}
          </Select>
        </Row>
      )}

      <h3 data-setting="diagnostics">Troubleshooting</h3>
      <Row id="report-problem" label="Report a problem" hint="Shows you a report of versions, your system, the engine's checks, and counts of error codes. Nothing leaves until you copy it or open it as a GitHub issue.">
        <Button size="sm" onClick={reportProblem}>
          Report…
        </Button>
      </Row>
      <Row label="Details for a bug report" hint="Versions, engine states, and counts of error codes. No prompts, file paths, keys, or model output are ever recorded here.">
        <CopyButton text={report} label="Copy details" />
      </Row>
      <details className="advanced-details">
        <summary>Show the details</summary>
      <h3>Host</h3>
      <dl className="kv">
        <dt>Shell</dt>
        <dd>{getHost().kind === "tauri" ? "Desktop" : "Browser preview"}</dd>
        <dt>Version</dt>
        <dd>{hostVersion === "" ? "-" : hostVersion}</dd>
        <dt>Platform</dt>
        <dd>{platform}</dd>
        <dt>This launch</dt>
        <dd title="From the moment the app's process started to saved state on screen">{startupMs === undefined ? "-" : `Ready in ${String(startupMs)} ms`}</dd>
        <dt>Counting since</dt>
        <dd>{relativeTime(diagnostics.startedAt)}</dd>
      </dl>

      <h3>Thread opens</h3>
      {diagnostics.opens.length === 0 ? (
        <p className="setting-hint">No thread has started its engine since the app opened.</p>
      ) : (
        <dl className="kv">
          {diagnostics.opens.map((open, index) => (
            <Fragment key={`${String(open.at)}-${String(index)}`}>
              <dt>{BACKEND_LABELS[open.backend as BackendId] ?? open.backend}</dt>
              <dd title={open.steps.map(([step, ms]) => `${step} ${String(ms)} ms`).join("\n")}>
                {`${String(open.totalMs)} ms, ${String(open.items)} items: ${open.steps.map(([step, ms]) => `${step} ${String(ms)}`).join(" · ")}`}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
      {diagnostics.paints.length > 0 && (
        <dl className="kv">
          {diagnostics.paints.map((paint, index) => (
            <Fragment key={`${String(paint.at)}-${String(index)}`}>
              <dt>{paint.kind === "first" ? "History drawn, first open" : "History drawn, revisit"}</dt>
              <dd>{`${String(paint.ms)} ms from the click, ${String(paint.items)} items`}</dd>
            </Fragment>
          ))}
        </dl>
      )}

      <h3>Engine contract{contractSource}</h3>
      {contract === undefined ? (
        <p className="setting-hint">{projectId === undefined ? "Open a project to inspect its engine contract." : activeThreadId !== undefined && runtimeOf(activeThreadId).engine === "ready" ? "The engine did not report a contract." : "Waiting for the project engine."}</p>
      ) : (
        <>
          <dl className="kv">
            <dt>Runrail</dt>
            <dd>{contract.runrailVersion ?? "-"}</dd>
            <dt>API</dt>
            <dd>{contract.apiVersion ?? "-"}</dd>
            <dt>Protocol</dt>
            <dd>{contract.protocol ?? "-"}</dd>
          </dl>
          {capabilities.length > 0 && (
            <div className="capability-grid">
              {capabilities.map(([name, state]) => (
                <span key={name} className={cx("capability", `is-${state}`)} title={`${name}: ${CAPABILITY_TEXT[state]}`}>
                  {state === "available" ? <Check size={10} /> : state === "configurable" ? <CircleAlert size={10} /> : <Minus size={10} />}
                  {name}
                  {state !== "available" && <span className="capability-state">{CAPABILITY_TEXT[state]}</span>}
                </span>
              ))}
            </div>
          )}
        </>
      )}

      <h3>
        Engines
        <IconButton label="Refresh engines" size="sm" onClick={() => setNonce((value) => value + 1)} disabled={engines.loading}>
          {engines.loading ? <Spinner size={12} /> : <RotateCcw size={12} />}
        </IconButton>
      </h3>
      {engines.error !== undefined ? (
        <p className="setting-hint is-error">Could not list engines ({engines.error}).</p>
      ) : engines.list === undefined ? null : engines.list.length === 0 ? (
        <p className="setting-hint">No engines are running.</p>
      ) : (
        <table className="diag-table">
          <thead>
            <tr>
              <th>Kind</th>
              <th>Backend</th>
              <th>State</th>
              <th>Instance</th>
            </tr>
          </thead>
          <tbody>
            {engines.list.map((engine) => (
              <tr key={engine.engineId}>
                <td>{engine.engineId.startsWith("svc-") ? "Project service" : "Thread"}</td>
                <td>{BACKEND_LABELS[engine.backend as BackendId] ?? engine.backend}</td>
                <td className={cx(engine.state === "exited" && "is-muted")}>{engine.state}</td>
                <td>{engine.instance}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h3>
        Counters
        <IconButton label="Reset counters" size="sm" onClick={resetDiagnostics}>
          <RotateCcw size={12} />
        </IconButton>
      </h3>
      {counters.length === 0 ? (
        <p className="setting-hint">Nothing recorded yet.</p>
      ) : (
        <table className="diag-table">
          <tbody>
            {counters.map(([code, count]) => (
              <tr key={code}>
                <td className="mono">{code}</td>
                <td className="num">{count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {diagnostics.lastCodes.length > 0 && (
        <>
          <h3>Recent error codes</h3>
          <ul className="diag-codes">
            {diagnostics.lastCodes.map((entry, index) => (
              <li key={`${entry.code}-${String(entry.at)}-${String(index)}`}>
                <code>{entry.code}</code>
                <span className="muted">{relativeTime(entry.at)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      </details>
    </div>
  )
}

/** What turning on developer mode adds, one line each, so the switch says what it does. */
const DEVELOPER_ADDS: readonly { readonly title: string; readonly text: string }[] = [
  { title: "Test model", text: "A scripted stand-in that answers without any provider, for trying the app. It is not an AI and does not read your code." },
  { title: "Recorded sessions", text: "Play a saved session back step by step instead of calling a model." },
  { title: "Share record", text: "A summary of a thread with its status and timings and none of its messages, to attach to a bug report." },
  { title: "Engine names", text: "The model menu and thread details show the engine's own names for what a thread runs on." },
]

const CAPABILITY_TEXT: Record<CapabilityState, string> = { available: "available", configurable: "needs setup", unavailable: "unavailable" }

import { CircleAlert, Download } from "lucide-react"
import { useEffect, useState, type CSSProperties, type ReactNode } from "react"
import { EDITOR_LABELS, useEditors } from "../../../app/actions"
import { resetLessons } from "../../../app/learning"
import { learnLevel } from "../../../app/lessons"
import { readNotifyStatus, requestNotifications, useNotifyStatus } from "../../../app/notifications"
import { setOfficeMode } from "../../../app/office"
import { glassAvailable, QUIET_MINUTES, type NotifyOn, type QuietMinutes } from "../../../app/persist"
import { useWords } from "../../../app/platformWords"
import { gameOn } from "../../../app/play"
import { get, set, setPrefs, toast, useApp } from "../../../app/store"
import { checkForUpdates, installUpdate, useUpdates } from "../../../app/updates"
import { setUsageEnabled } from "../../../app/usageHistory"
import { getHost, toHostError, type EditorId, type LoginItemStatus, type WakeServiceStatus } from "../../../host"
import { plural, relativeTime } from "../../../lib/format"
import { playTone, type Tone } from "../../../lib/tones"
import { Button, Segmented, Select, Toggle } from "../../common"
import { ThemeCards, ThemeProfiles } from "../appearance"
import { PhoneAccess } from "../PhoneAccess"
import { QuickChat } from "../QuickChat"
import { OpenSourceLibrariesRow } from "./OpenSourceLibraries"
import { Head, Row, Section, usePrefs } from "./shared"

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

export function General() {
  const prefs = usePrefs()
  const themeProfiles = useApp((state) => state.themeProfiles)
  const activeThemeProfileId = useApp((state) => state.activeThemeProfileId)
  const platform = useApp((state) => state.platform)
  const editors = useEditors()
  return (
    <div className="settings-page">
      <Head title="Appearance" lead="Theme, typography, density, and optional workspace modes." />
      <Section title="Theme">
        <div className="setting-block" data-setting="theme">
          <div className="setting-label">Appearance</div>
          <ThemeCards value={prefs.theme} onChange={(theme) => setPrefs({ theme })} />
        </div>
        <ThemeProfiles profiles={themeProfiles} activeId={activeThemeProfileId} />
      </Section>
      <Section title="Typography & Layout">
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
      </Section>
      <Section title="Window & Motion">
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
      </Section>
      <Section title="Office & learning">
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
      </Section>
    </div>
  )
}

export function NotificationsSection() {
  const prefs = usePrefs()
  const words = useWords()
  return (
    <div className="settings-page">
      <Head title="Notifications & Sound" lead="When Runrail alerts you about finished runs, failures, approvals, and quiet threads." />
      <Section title="Alerts">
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
      </Section>
      <Section title="Sound">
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
      </Section>
      <Section title="Threads">
        <Row id="quiet-minutes" label="Flag quiet threads after" hint="A running thread that sends nothing for this long shows in Waiting on you, with what it was running. Long builds and test runs can be quiet too, so nothing is stopped.">
          <Select value={prefs.quietMinutes} onChange={(next) => setPrefs({ quietMinutes: Number(next) as QuietMinutes })} label="Flag quiet threads after">
            {QUIET_MINUTES.map((value) => (
              <option key={value} value={value}>
                {value === 0 ? "Never" : `${String(value)} minutes`}
              </option>
            ))}
          </Select>
        </Row>
      </Section>
    </div>
  )
}

export function BackgroundSection() {
  const prefs = usePrefs()
  const platform = useApp((state) => state.platform)
  const words = useWords()
  const desktopRows = platform === "macos" || platform === "linux" || getHost().kind === "preview"
  return (
    <div className="settings-page">
      <Head title="Remote & Background" lead="Keep work running when the app is closed or away, plus Quick chat and Phone access." />
      <Section title="Power & Startup">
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
      </Section>
      <Section>
        <QuickChat />
      </Section>
      <Section>
        <PhoneAccess />
      </Section>
    </div>
  )
}

export function UpdatesSection() {
  const usageEnabled = useApp((state) => state.usageHistory.enabled)
  return (
    <div className="settings-page">
      <Head title="Usage & Updates" lead="Local usage tracking, onboarding setup, and app updates." />
      <Section title="Tracking">
        <Row id="usage-history" label="Local usage history" hint="Counts future messages, turns, active days, and model selections on this computer. Prompts, transcripts, files, paths, and account details are never stored.">
          <Toggle label="Local usage history" checked={usageEnabled} onChange={setUsageEnabled} />
        </Row>
      </Section>
      <Section id="updates" title="Updates">
        <Updates />
      </Section>
      <Section title="Setup">
        <Row id="run-setup" label="Setup" hint="Walks through your coding tools, plan limits, how much agents do on their own, and what to bring over from other tools. Nothing changes until you pick it.">
          <Button size="sm" onClick={() => {
              set({ settings: false })
              setPrefs({ onboarded: false })
            }}>
            Run setup again
          </Button>
        </Row>
      </Section>
      <Section title="Open source">
        <OpenSourceLibrariesRow />
      </Section>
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

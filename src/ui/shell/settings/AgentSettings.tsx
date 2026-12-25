import { Download, GitPullRequest } from "lucide-react"
import { useEffect, useState } from "react"
import { EDITOR_LABELS, openUrl, useEditors } from "../../../app/actions"
import { readClaudeSdk, useClaudeSdk } from "../../../app/claudeSdk"
import { installClaudeSdkEverywhere, restartEngines } from "../../../app/engines"
import { PASTE_THRESHOLDS, type PasteThreshold } from "../../../app/persist"
import { setPlanLimits } from "../../../app/planUsage"
import { useWords } from "../../../app/platformWords"
import { setPrefs, toast, useApp } from "../../../app/store"
import { MAX_CHAIN, SENDS_PER_TURN } from "../../../app/threadAgent"
import { getHost, toHostError, type GithubRelayStatus } from "../../../host"
import { Button, Kbd, Segmented, Select, Toggle } from "../../common"
import { DIFF_LAYOUTS } from "../../diff/DiffView"
import { GithubCliSettings } from "../ProjectGit"
import { Head, Row, Section, usePrefs } from "./shared"

export function AgentSection() {
  const prefs = usePrefs()
  const words = useWords()
  const { editor } = useEditors()
  return (
    <div className="settings-page">
      <Head title="Composer & Threads" lead="How threads start, how they take your messages, and how their work shows. A thread's own model and permissions are set from its composer." />
      <Section title="Starting a thread">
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
      </Section>
      <Section title="Sending">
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
      </Section>
      <Section title="In the thread">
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
        <Row id="file-links" label="Files named in answers open in" hint={`Source links open in Files or ${EDITOR_LABELS[editor]}. Local HTML pages open in Runrail's browser. Files outside the project ask for one-time access.`}>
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
      </Section>
      <Section title="Commands">
        <TerminalShellRow />
      </Section>
    </div>
  )
}

export function GitSettings() {
  const prefs = usePrefs()
  return (
    <>
      <Section title="Git & GitHub">
        <Row id="git-hooks" label="Run git hooks" hint="Commits and pushes from the Review pane run the repository's own hooks (lint, format, tests), as git does in a terminal.">
          <Toggle label="Run git hooks" checked={prefs.gitHooks} onChange={(gitHooks) => setPrefs({ gitHooks })} />
        </Row>
        <GithubCliSettings />
      </Section>
      <GithubEventRelaySettings />
    </>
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

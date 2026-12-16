import { Laptop, Plus, RefreshCw, Server, Trash, Waypoints } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import { connectModel } from "../../app/actions"
import { detectTools } from "../../app/connectionSettings"
import { harnessRows, machineCards, type HarnessRow, type MachineCard, type Reach, type Readiness } from "../../app/machines"
import type { CodingTool } from "../../app/picker"
import { checkRemote, loadRemotes, removeRemote, useRemotes } from "../../app/remotes"
import { useWords } from "../../app/platformWords"
import { toast, useApp } from "../../app/store"
import { getHost, toHostError, type TailscaleStatus } from "../../host"
import { timeAgo } from "../../lib/format"
import { Button, cx, EmptyState, IconButton, Spinner } from "../common"
import { MachineForm } from "../shell/RemoteMachines"

const READINESS: Readonly<Record<Readiness, string>> = { ready: "Ready", "signed-out": "Sign-in needed", missing: "Not installed", unknown: "Checking" }
const SHOWN_PROJECTS = 3

export function MachinesView() {
  const words = useWords()
  const { projects, threads, runtime } = useApp(useShallow((state) => ({ projects: state.projects, threads: state.threads, runtime: state.runtime })))
  const { machines, loaded, error } = useRemotes()
  const [reach, setReach] = useState<Readonly<Record<string, Reach>>>({})
  const [tools, setTools] = useState<readonly CodingTool[] | undefined>(undefined)
  const [refreshing, setRefreshing] = useState(false)
  const [adding, setAdding] = useState(false)
  const [tailscale, setTailscale] = useState<TailscaleStatus | undefined>(undefined)
  const form = useRef<HTMLDivElement>(null)

  const readTools = useCallback((refresh: boolean): void => {
    setRefreshing(true)
    void detectTools(refresh)
      .then(setTools, () => setTools([]))
      .finally(() => setRefreshing(false))
  }, [])

  useEffect(() => {
    void loadRemotes()
    readTools(false)
    void getHost()
      .tailscaleStatus()
      .then(setTailscale, () => undefined)
  }, [readTools])

  useEffect(() => {
    if (adding) form.current?.querySelector("input")?.focus()
  }, [adding])

  const check = useCallback(async (id: string): Promise<void> => {
    setReach((current) => ({ ...current, [id]: { state: "checking" } }))
    try {
      const answer = await checkRemote(id)
      setReach((current) => ({ ...current, [id]: { state: "ok", at: Date.now(), ...(answer.version === undefined ? {} : { version: answer.version }) } }))
    } catch (failure) {
      setReach((current) => ({ ...current, [id]: { state: "failed", at: Date.now(), message: toHostError(failure).message } }))
    }
  }, [])

  const cards = useMemo(() => machineCards({ machines, projects, threads, runtime, reach, localName: `This ${words.computer}` }), [machines, projects, threads, runtime, reach, words.computer])
  const rows = useMemo(() => (tools === undefined ? undefined : harnessRows(tools, threads)), [tools, threads])
  const checking = cards.some((card) => card.reach.state === "checking")

  return (
    <main className="view machines" aria-label="Machines">
      <header className="view-header" data-tauri-drag-region>
        <div className="pane-toolbar-spacer" data-tauri-drag-region />
      </header>
      <div className="machines-scroll">
        <div className="machines-page">
          <header className="machines-head">
            <div className="machines-head-text">
              <h1>Machines</h1>
              <p>Where your projects live and which coding tools can run on them.</p>
            </div>
            <div className="machines-actions">
              <Button size="sm" variant="secondary" icon={<RefreshCw size={14} />} disabled={checking || machines.length === 0} onClick={() => void Promise.all(machines.map((machine) => check(machine.id)))}>
                Check all
              </Button>
              <Button size="sm" variant="primary" icon={<Plus size={14} />} disabled={adding} onClick={() => setAdding(true)}>
                Add machine
              </Button>
            </div>
          </header>

          {adding && (
            <div className="machines-form" ref={form}>
              <MachineForm
                onDone={(saved) => {
                  setAdding(false)
                  if (saved !== undefined) void check(saved.id)
                }}
              />
            </div>
          )}
          {error !== undefined && <p className="machines-error">{error}</p>}

          <section aria-label="Machines">
            <div className="machines-label">
              <h2>Machines</h2>
              <span className="machines-count">{cards.length}</span>
            </div>
            {!loaded ? (
              <div className="machines-loading" role="status">
                <Spinner size={12} /> Loading…
              </div>
            ) : (
              <ul className="machines-grid">
                {cards.map((card, index) => (
                  <li key={card.id} style={{ animationDelay: `${String(Math.min(index, 6) * 40)}ms` }}>
                    <MachineTile card={card} tailscale={card.local ? tailscale : undefined} onCheck={() => void check(card.id)} />
                  </li>
                ))}
              </ul>
            )}
            {loaded && machines.length === 0 && !adding && (
              <p className="machines-hint">
                Add a machine you reach with <code>ssh</code> to run a project there. Runrail uses your own SSH settings and keys.
              </p>
            )}
          </section>

          <section aria-label="Coding tools">
            <div className="machines-label">
              <h2>Coding tools</h2>
              {rows !== undefined && <span className="machines-count">{rows.length}</span>}
              <Button size="sm" variant="ghost" className="machines-refresh" icon={refreshing ? <Spinner size={12} /> : <RefreshCw size={14} />} disabled={refreshing} onClick={() => readTools(true)}>
                Refresh
              </Button>
            </div>
            {rows === undefined ? (
              <div className="machines-loading" role="status">
                <Spinner size={12} /> Asking each tool…
              </div>
            ) : rows.length === 0 ? (
              <div className="machines-empty">
                <EmptyState icon={<Waypoints size={18} />} title="No coding tools found">
                  Install Claude Code, Codex or another supported tool, then refresh.
                </EmptyState>
              </div>
            ) : (
              <HarnessTable rows={rows} words={words.computer} />
            )}
            <p className="machines-hint">Versions shown are what is installed on this {words.computer}. A thread on a remote machine runs on the tools signed in there.</p>
          </section>
        </div>
      </div>
    </main>
  )
}

function reachText(reach: Reach, local: boolean): { readonly tone: "ok" | "idle" | "bad" | "busy"; readonly text: string } {
  if (local) return { tone: "ok", text: "This computer" }
  switch (reach.state) {
    case "checking":
      return { tone: "busy", text: "Checking…" }
    case "ok":
      return { tone: "ok", text: reach.version === undefined ? "Reachable" : `Reachable · Runrail ${reach.version}` }
    case "failed":
      return { tone: "bad", text: "Unreachable" }
    default:
      return { tone: "idle", text: "Not checked" }
  }
}

function MachineTile({ card, tailscale, onCheck }: { readonly card: MachineCard; readonly tailscale: TailscaleStatus | undefined; readonly onCheck: () => void }) {
  const status = reachText(card.reach, card.local)
  const extra = card.projects.length - SHOWN_PROJECTS
  const busy = card.reach.state === "checking"
  return (
    <article className="machine" aria-label={card.name}>
      <div className="machine-top">
        <span className={cx("machine-icon", card.local && "is-local")} aria-hidden>
          {card.local ? <Laptop size={17} /> : <Server size={17} />}
        </span>
        <div className="machine-title">
          <strong title={card.name}>{card.name}</strong>
          <span className={cx("machine-status", `is-${status.tone}`)}>
            <span className="machine-pulse" aria-hidden />
            {status.text}
          </span>
        </div>
        {!card.local && <RemoveButton card={card} />}
      </div>
      {card.reach.state === "failed" && (
        <p className="machine-problem" role="alert">
          {card.reach.message}
        </p>
      )}
      <dl className="machine-stats">
        <div>
          <dt>Projects</dt>
          <dd>{card.projects.length}</dd>
        </div>
        <div>
          <dt>Threads</dt>
          <dd>{card.threads}</dd>
        </div>
        <div className={cx(card.running > 0 && "is-live")}>
          <dt>Running</dt>
          <dd>{card.running}</dd>
        </div>
        <div className={cx(card.waiting > 0 && "is-waiting")}>
          <dt>Waiting</dt>
          <dd>{card.waiting}</dd>
        </div>
      </dl>
      {card.projects.length === 0 && <p className="machine-none">No projects here yet.</p>}
      {card.projects.length > 0 && (
        <ul className="machine-projects" aria-label="Projects">
          {card.projects.slice(0, SHOWN_PROJECTS).map((project) => (
            <li key={project.id} title={project.name}>
              {project.name}
            </li>
          ))}
          {extra > 0 && <li className="is-more">+{extra}</li>}
        </ul>
      )}
      <div className="machine-foot">
        {card.local ? (
          <span className="machine-tag">{tailscale?.running === true ? `Tailscale${tailscale.name === undefined ? "" : ` · ${tailscale.name}`}` : "Runs here"}</span>
        ) : (
          <>
            <span className="machine-tag" title="How its shell starts Runrail">
              {card.engine ?? "runrail"}
            </span>
            <span className="machine-when">{card.reach.state === "ok" || card.reach.state === "failed" ? `Checked ${timeAgo(card.reach.at)}` : ""}</span>
            <Button size="sm" variant="ghost" loading={busy} disabled={busy} onClick={onCheck}>
              Check
            </Button>
          </>
        )}
      </div>
    </article>
  )
}

function RemoveButton({ card }: { readonly card: MachineCard }) {
  const used = card.projects.length
  return (
    <IconButton
      label={used > 0 ? `Remove ${card.name}'s projects first` : `Remove ${card.name}`}
      size="sm"
      className="machine-remove"
      disabled={used > 0}
      onClick={() => void removeRemote(card.id).catch((failure: unknown) => toast("error", toHostError(failure).message))}
    >
      <Trash size={14} />
    </IconButton>
  )
}

function HarnessTable({ rows, words }: { readonly rows: readonly HarnessRow[]; readonly words: string }) {
  const now = Date.now()
  return (
    <div className="toolrow-table" role="table" aria-label={`Coding tools on this ${words}`}>
      <div className="toolrow-row is-head" role="row">
        <span role="columnheader">Tool</span>
        <span role="columnheader">Version</span>
        <span role="columnheader">Status</span>
        <span role="columnheader" className="toolrow-narrow">
          Models
        </span>
        <span role="columnheader">Threads</span>
        <span role="columnheader" className="toolrow-narrow">
          Last used
        </span>
        <span role="columnheader" className="sr-only">
          Action
        </span>
      </div>
      {rows.map((row) => (
        <div key={row.id} className={cx("toolrow-row", `is-${row.readiness}`)} role="row">
          <span role="cell" className="toolrow-name">
            <span className="toolrow-tile" aria-hidden>
              {row.name.slice(0, 1).toUpperCase()}
            </span>
            {row.name}
          </span>
          <span role="cell" className="toolrow-version">
            {row.version ?? "-"}
          </span>
          <span role="cell">
            <span className={cx("toolrow-pill", `is-${row.readiness}`)}>
              <span className="machine-pulse" aria-hidden />
              {READINESS[row.readiness]}
            </span>
          </span>
          <span role="cell" className="toolrow-narrow toolrow-num">
            {row.models === 0 ? "-" : row.models}
          </span>
          <span role="cell" className="toolrow-num">
            {row.threads}
          </span>
          <span role="cell" className="toolrow-narrow toolrow-when">
            {row.lastUsed === undefined ? "-" : timeAgo(row.lastUsed, now)}
          </span>
          <span role="cell" className="toolrow-action">
            {row.readiness === "signed-out" && (
              <Button size="sm" variant="secondary" onClick={() => connectModel({ tool: row.id })}>
                Sign in
              </Button>
            )}
          </span>
        </div>
      ))}
    </div>
  )
}

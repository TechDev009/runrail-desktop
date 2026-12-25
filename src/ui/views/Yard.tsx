import { ArrowUpRight, Bot, CircleAlert, FileSearch, FilePen, Globe, ShieldAlert, SquareTerminal, TrainTrack, Wrench, X } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { useShallow } from "zustand/react/shallow"
import { useBackground } from "../../app/background"
import { enterIdeMode } from "../../app/ide"
import { extractToolTargetPaths } from "../../app/ideSwarm"
import { openThread, useApp } from "../../app/store"
import { yardModel, type StopKind, type Track, type TrackState, type YardFile, type YardThread } from "../../app/yard"
import { basename } from "../../lib/format"
import { pendingApprovals } from "../../thread/reducer"
import { Button, cx, EmptyState, IconButton, ProjectBadge, Segmented, Select, StatusIcon, useTicker } from "../common"
import { ApprovalCard } from "../thread/rows/approval"
import { ToolBody, ToolSummary } from "../thread/rows/tools"

const ICONS: Readonly<Record<StopKind, ReactNode>> = {
  read: <FileSearch size={14} />,
  search: <FileSearch size={14} />,
  edit: <FilePen size={14} />,
  command: <SquareTerminal size={14} />,
  web: <Globe size={14} />,
  agent: <Bot size={14} />,
  tool: <Wrench size={14} />,
  approval: <ShieldAlert size={14} />,
}

const KIND_NAMES: Readonly<Record<StopKind, string>> = {
  read: "Read",
  search: "Search",
  edit: "Edit",
  command: "Command",
  web: "Web",
  agent: "Subagent",
  tool: "Tool",
  approval: "Approval",
}

const STATE_NAMES: Readonly<Record<TrackState, string>> = { running: "Working", waiting: "Waiting on you", done: "Done", failed: "Failed", stopped: "Stopped" }
const STATUS = { running: "running", waiting: "waiting", done: "completed", failed: "failed", stopped: "stopped" } as const

type Filter = "all" | "waiting" | "running" | "finished"

const inFilter = (state: TrackState, filter: Filter): boolean => filter === "all" || (filter === "finished" ? state !== "running" && state !== "waiting" : state === filter)

/** The website's locomotive and wagon, in the agent's color. */
function Train() {
  return (
    <svg className="yard-train" viewBox="0 0 112 34" aria-hidden="true">
      <rect x="1" y="9" width="46" height="18" rx="4" fill="currentColor" opacity="0.72" />
      <path className="yard-window" d="M7 13h9v7H7zm13 0h9v7h-9zm13 0h9v7h-9z" />
      <path className="yard-coupler" d="M47 22h6" />
      <path fill="currentColor" d="M53 7a4 4 0 0 1 4-4h18a4 4 0 0 1 4 4v20H53zM79 12h22a9 9 0 0 1 9 9v6H79zM91 4h9l-2 8h-5z" />
      <path className="yard-window" d="M58 8h16v9H58z" />
      <circle className="yard-lamp" cx="107" cy="19" r="2.5" />
      <g className="yard-wheels">
        {[11, 37, 62, 77, 100].map((x) => (
          <circle key={x} cx={x} cy="28" r="4" />
        ))}
      </g>
    </svg>
  )
}

interface Selection {
  readonly threadId: string
  readonly key: string
}

function TrackRow({ track, selected, onSelect }: { readonly track: Track; readonly selected: Selection | undefined; readonly onSelect: (selection: Selection) => void }) {
  const last = track.stops[track.stops.length - 1]
  return (
    <div className={cx("yard-track", `is-${track.state}`, `is-c${String(track.colorIndex)}`)} data-depth={track.depth}>
      <div className="yard-agent">
        <span className="yard-agent-mark" />
        <span className="yard-agent-text">
          <span className="yard-agent-name" title={track.label}>
            {track.label}
          </span>
          <span className="yard-agent-detail">{track.detail}</span>
        </span>
      </div>
      <div className="yard-run">
        <div className="yard-rail">
          {track.earlier > 0 && <span className="yard-earlier">+{track.earlier}</span>}
          <ol className={cx("yard-stops", track.stops.length > 18 && "is-long")} aria-label={`${track.label}: ${STATE_NAMES[track.state]}`}>
            {track.stops.map((stop) => {
              const picked = selected?.key === stop.key && selected.threadId === track.threadId
              return (
                <li key={stop.key}>
                  <button
                    type="button"
                    className={cx("yard-stop", `is-${stop.kind}`, `is-${stop.status}`, picked && "is-selected")}
                    title={stop.title}
                    aria-label={`${KIND_NAMES[stop.kind]}: ${stop.title}`}
                    aria-pressed={picked}
                    onClick={() => onSelect({ threadId: track.threadId, key: stop.key })}
                  >
                    {ICONS[stop.kind]}
                  </button>
                </li>
              )
            })}
          </ol>
          {/* A new step remounts the train, which rolls it up to the new stop. */}
          <span key={last?.key} className="yard-head" title={STATE_NAMES[track.state]}>
            <Train />
            <span className="yard-signal" />
          </span>
        </div>
        <span className="yard-now">
          {/* The signal's color is never the only sign of a track's state. */}
          {track.state !== "running" && `${STATE_NAMES[track.state]} · `}
          {track.opaque ? "Reports only that it is running" : (last?.title ?? "No steps yet")}
        </span>
      </div>
    </div>
  )
}

function ThreadYard({ thread, selected, onSelect }: { readonly thread: YardThread; readonly selected: Selection | undefined; readonly onSelect: (selection: Selection) => void }) {
  const steps = thread.tracks.reduce((sum, track) => sum + track.stops.length + track.earlier, 0)
  return (
    <section className={cx("yard-thread", `is-${thread.state}`)} aria-label={thread.title}>
      <header className="yard-thread-head">
        <ProjectBadge id={thread.projectId} name={thread.projectName} size="lg" />
        <span className="yard-thread-text">
          <button type="button" className="yard-thread-title" onClick={() => openThread(thread.threadId)}>
            {thread.title}
          </button>
          <span className="yard-thread-meta">
            {thread.projectName} · {steps} {steps === 1 ? "step" : "steps"}
            {thread.tracks.length > 1 ? ` · ${String(thread.tracks.length)} agents` : ""}
          </span>
        </span>
        <span className={cx("yard-state", `is-${thread.state}`)}>
          <StatusIcon status={STATUS[thread.state]} size={12} />
          {STATE_NAMES[thread.state]}
        </span>
        <IconButton label="Open thread" size="sm" onClick={() => openThread(thread.threadId)}>
          <ArrowUpRight size={14} />
        </IconButton>
      </header>
      {thread.tracks.map((track) => (
        <TrackRow key={track.key} track={track} selected={selected} onSelect={onSelect} />
      ))}
    </section>
  )
}

function Files({ files }: { readonly files: readonly YardFile[] }) {
  return (
    <section className="yard-card" aria-label="Files in play">
      <h2>
        Files in play <span className="yard-count">{files.length}</span>
      </h2>
      {files.length === 0 ? (
        <p className="yard-note">No files opened yet.</p>
      ) : (
        <ul className="yard-files">
          {files.slice(0, 60).map((file) => {
            const name = basename(file.path)
            const folder = file.path.slice(0, -name.length).replace(/\/$/, "")
            return (
              <li key={file.key}>
                <button type="button" className={cx("yard-file", file.conflict && "is-conflict")} title={`${file.projectName}: ${file.path}. Open in IDE.`} onClick={() => enterIdeMode({ threadId: file.agents[0]?.threadId ?? "", path: file.path })}>
                  <span className="yard-file-text">
                    <span className="yard-file-name">{name}</span>
                    <span className="yard-file-folder">{folder === "" ? file.projectName : folder}</span>
                    {file.conflict && (
                      <span className="yard-file-warn">
                        <CircleAlert size={12} aria-hidden /> {file.agents.length} agents in this file
                      </span>
                    )}
                  </span>
                  <span className="yard-file-agents">
                    {file.agents.map((agent) => (
                      <span key={agent.trackKey} title={`${agent.label}${agent.edits ? " is changing it" : " read it"}`} className={cx("yard-file-dot", `is-c${String(agent.colorIndex)}`, agent.edits && "is-editing")} />
                    ))}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

/** The step drawn with the thread's own rows, so a diff, an output or an approval reads as it does there. */
function Details({ selection, onClose }: { readonly selection: Selection; readonly onClose: () => void }) {
  const root = useApp((state) => {
    const thread = state.threads.find((entry) => entry.id === selection.threadId)
    return thread?.worktree?.cwd ?? state.projects.find((entry) => entry.id === thread?.projectId)?.path
  })
  const timeline = useApp((state) => state.runtime[selection.threadId]?.timeline)
  const position = timeline?.index.get(selection.key)
  const item = position === undefined ? undefined : timeline?.items[position]
  const tool = item?.kind === "tool" ? item : undefined
  const approval = item?.kind === "approval" ? item : timeline === undefined ? undefined : pendingApprovals(timeline).find((entry) => entry.callKey === selection.key)
  const paths = tool === undefined ? [] : extractToolTargetPaths(tool, root)
  return (
    <section className="yard-card" aria-label="Step details">
      <div className="yard-card-head">
        <h2>Step</h2>
        <IconButton label="Close details" size="sm" onClick={onClose}>
          <X size={14} />
        </IconButton>
      </div>
      {tool === undefined && approval === undefined && <p className="yard-note">That step is no longer in the thread.</p>}
      {approval !== undefined && <ApprovalCard item={approval} threadId={selection.threadId} primary={false} {...(tool === undefined ? {} : { gate: tool })} />}
      {/* The approval card already shows the call it holds. */}
      {tool !== undefined && approval === undefined && (
        <div className="row-tool">
          <div className="tool-head yard-tool-head">
            <ToolSummary item={tool} />
          </div>
          <ToolBody item={tool} />
        </div>
      )}
      {paths.length > 0 && (
        <div className="tool-files">
          {paths.slice(0, 16).map((path) => (
            <button key={path} type="button" className="chip" title={`Open ${path} in the IDE`} onClick={() => enterIdeMode({ threadId: selection.threadId, path })}>
              {basename(path)}
            </button>
          ))}
        </div>
      )}
      <div>
        <Button size="sm" icon={<ArrowUpRight size={14} />} onClick={() => openThread(selection.threadId)}>
          Open thread
        </Button>
      </div>
    </section>
  )
}

export function YardView() {
  const { projects, threads, runtime } = useApp(useShallow((state) => ({ projects: state.projects, threads: state.threads, runtime: state.runtime })))
  const background = useBackground()
  const now = useTicker(true, 30_000)
  const [projectId, setProjectId] = useState("")
  const [filter, setFilter] = useState<Filter>("all")
  const [selected, setSelected] = useState<Selection>()
  const yard = useMemo(
    () => yardModel({ projects, threads, runtime, background, now: Math.max(now, Date.now()), ...(projectId === "" ? {} : { projectId }) }),
    [projects, threads, runtime, background, now, projectId],
  )
  const count = (which: Filter): number => yard.threads.filter((thread) => inFilter(thread.state, which)).length
  const shown = yard.threads.filter((thread) => inFilter(thread.state, filter))
  const agents = yard.threads.flatMap((thread) => thread.tracks).filter((track) => track.state === "running").length
  const waiting = count("waiting")

  return (
    <main className="view yard" aria-label="Rail Yard">
      <header className="view-header" data-tauri-drag-region>
        <div className="pane-toolbar-spacer" data-tauri-drag-region />
      </header>
      <div className="yard-scroll">
        <div className="yard-page">
          <div className="yard-hero">
            <div className="page-head-text">
              <h1 className="page-title">Rail Yard</h1>
              <p className="page-lead">
                {agents} {agents === 1 ? "agent" : "agents"} working
                {waiting > 0 ? `, ${String(waiting)} waiting on you` : ""}. Every step, as it happens.
              </p>
            </div>
            <Select label="Project" value={projectId} onChange={setProjectId}>
              <option value="">All projects</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </Select>
          </div>
          {yard.threads.length === 0 ? (
            <EmptyState icon={<TrainTrack size={22} />} title="No agents on the rails">
              Start a thread and its steps appear here as it works.
            </EmptyState>
          ) : (
            <>
              <div className="yard-toolbar">
                <Segmented<Filter>
                  label="Show threads"
                  size="sm"
                  value={filter}
                  onChange={setFilter}
                  options={[
                    { value: "all", label: "All", count: count("all") },
                    { value: "waiting", label: "Needs you", count: waiting },
                    { value: "running", label: "Working", count: count("running") },
                    { value: "finished", label: "Finished", count: count("finished") },
                  ]}
                />
              </div>
              <div className={cx("yard-grid", selected !== undefined && "has-selection")}>
                <div className="yard-threads">
                  {shown.length === 0 && <EmptyState title="Nothing here right now" />}
                  {shown.map((thread) => (
                    <ThreadYard key={thread.threadId} thread={thread} selected={selected} onSelect={setSelected} />
                  ))}
                </div>
                <aside className="yard-side">{selected === undefined ? <Files files={yard.files} /> : <Details selection={selected} onClose={() => setSelected(undefined)} />}</aside>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  )
}

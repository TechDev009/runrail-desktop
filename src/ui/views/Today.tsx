import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, CircleDot, Clock3, GitBranch, GitPullRequest, MessageSquareText, SquarePen, Users } from "lucide-react"
import { useMemo, useState, type ReactNode } from "react"
import { useShallow } from "zustand/react/shallow"
import { startNewThread } from "../../app/actions"
import { useBotsStatus } from "../../app/bots"
import { useReviews } from "../../app/reviews"
import { useSetups } from "../../app/setups"
import { openThread, set, useApp } from "../../app/store"
import { dayKey, shiftDay, todayModel, type GroupBy, type TodayGroup, type TodayItem, type TodayStats } from "../../app/today"
import { useWorkflows } from "../../app/workflowRuns"
import { duration } from "../../lib/format"
import { Button, cx, EmptyState, IconButton, ProjectBadge, Segmented, StatusIcon, statusLabel, useTicker } from "../common"

const GROUPS: readonly { readonly value: GroupBy; readonly label: string }[] = [
  { value: "status", label: "Status" },
  { value: "project", label: "Project" },
  { value: "none", label: "None" },
]

function clock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
}

function hourName(hour: number): string {
  return `${String(hour % 12 === 0 ? 12 : hour % 12)} ${hour < 12 ? "AM" : "PM"}`
}

function dayHeading(day: string, now: number): { readonly eyebrow: string; readonly title: string } {
  const date = new Date(`${day}T12:00:00`)
  const today = dayKey(now)
  const eyebrow = day === today ? "Today" : day === shiftDay(today, -1) ? "Yesterday" : date.toLocaleDateString(undefined, { weekday: "long" })
  return { eyebrow, title: date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }) }
}

export function TodayView({ day }: { readonly day?: string }) {
  const { projects, threads, runtime, usage } = useApp(
    useShallow((state) => ({ projects: state.projects, threads: state.threads, runtime: state.runtime, usage: state.usageHistory })),
  )
  const [groupBy, setGroupBy] = useState<GroupBy>("status")
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const now = useTicker(true, 30_000)
  const today = dayKey(now)
  const shown = day ?? today
  const model = useMemo(
    () => todayModel({ projects, threads, runtime, day: shown, groupBy, now, usage: usage.enabled ? usage.days.find((entry) => entry.day === shown) : undefined }),
    [projects, threads, runtime, shown, groupBy, now, usage],
  )
  const heading = dayHeading(model.day, now)
  const go = (next: string): void => {
    if (next.length > 0 && next <= today) set({ view: { kind: "today", ...(next === today ? {} : { day: next }) } })
  }
  const toggle = (key: string): void =>
    setCollapsed((current) => {
      const next = new Set(current)
      if (!next.delete(key)) next.add(key)
      return next
    })

  return (
    <main className="view today" aria-label="Today">
      <header className="view-header" data-tauri-drag-region>
        <div className="pane-toolbar-spacer" data-tauri-drag-region />
      </header>
      <div className="today-scroll">
        <div className="today-page">
          <section className="today-hero" aria-label="Day">
            <div className="today-hero-text">
              <span className="today-eyebrow">{heading.eyebrow}</span>
              <h1 className="today-date">{heading.title}</h1>
              {model.isToday ? <LiveClock /> : <span className="today-clock">{new Date(`${model.day}T12:00:00`).getFullYear()}</span>}
            </div>
            <div className="today-nav" role="group" aria-label="Choose a day">
              <IconButton label="Previous day" onClick={() => go(shiftDay(model.day, -1))}>
                <ChevronLeft size={16} />
              </IconButton>
              <input className="today-picker" type="date" aria-label="Day" value={model.day} max={today} onChange={(event) => go(event.target.value)} />
              <IconButton label="Next day" disabled={model.day >= today} onClick={() => go(shiftDay(model.day, 1))}>
                <ChevronRight size={16} />
              </IconButton>
              {!model.isToday && (
                <Button size="sm" variant="secondary" onClick={() => go(today)}>
                  Today
                </Button>
              )}
            </div>
          </section>

          <div className="today-grid">
            <section className="today-chats" aria-label="Chats">
              {model.isToday && <AttentionStrip />}
              <div className="today-chats-head">
                <h2>
                  Chats <span className="today-count">{model.stats.chats}</span>
                </h2>
                <div className="today-group">
                  <Segmented<GroupBy> label="Group chats by" size="sm" value={groupBy} options={GROUPS} onChange={setGroupBy} />
                </div>
              </div>
              {model.items.length === 0 ? (
                <div className="today-empty">
                  <EmptyState
                    icon={<CalendarDays size={18} />}
                    title={model.isToday ? "Nothing yet today" : "No chats on this day"}
                    actions={
                      model.isToday ? (
                        <Button variant="primary" icon={<SquarePen size={14} />} onClick={() => startNewThread()}>
                          New thread
                        </Button>
                      ) : undefined
                    }
                  >
                    {model.isToday ? "Threads you start or continue show up here, grouped the way you choose." : "A day lists the threads that began or last moved on it."}
                  </EmptyState>
                </div>
              ) : (
                model.groups.map((group) => <Group key={group.key} group={group} labelled={groupBy !== "none"} open={!collapsed.has(group.key)} onToggle={() => toggle(group.key)} now={now} />)
              )}
            </section>
            <aside className="today-side" aria-label="Day summary">
              <ActivityCard stats={model.stats} isToday={model.isToday} now={now} />
              <ChatsCard stats={model.stats} />
              <MessagesCard stats={model.stats} usageOn={usage.enabled} />
              <GitHubCard />
            </aside>
          </div>
        </div>
      </div>
    </main>
  )
}

function LiveClock() {
  const now = useTicker(true, 1_000)
  return <span className="today-clock">{new Date(now).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" })}</span>
}

function CardTitle({ icon, tone, children }: { readonly icon: ReactNode; readonly tone: "amber" | "blue" | "purple" | "green"; readonly children: ReactNode }) {
  return (
    <h3 className="today-card-title">
      <span className={cx("today-card-icon", `is-${tone}`)} aria-hidden>
        {icon}
      </span>
      {children}
    </h3>
  )
}

function Group({ group, labelled, open, onToggle, now }: { readonly group: TodayGroup; readonly labelled: boolean; readonly open: boolean; readonly onToggle: () => void; readonly now: number }) {
  return (
    <div className={cx("today-set", group.bucket !== undefined && `is-${group.bucket}`)}>
      {labelled && (
        <button type="button" className="today-set-head" aria-expanded={open} onClick={onToggle}>
          <ChevronDown size={14} className={cx("today-chevron", !open && "is-closed")} />
          <span className="today-dot" aria-hidden />
          <span className="today-set-label">{group.label}</span>
          <span className="today-set-count">{group.items.length}</span>
        </button>
      )}
      {open && (
        <ul className="today-list">
          {group.items.map((item) => (
            <Row key={item.thread.id} item={item} now={now} />
          ))}
        </ul>
      )}
    </div>
  )
}

function Row({ item, now }: { readonly item: TodayItem; readonly now: number }) {
  const { thread, project, status } = item
  const branch = thread.worktree?.branch
  const unread = thread.unread === true
  return (
    <li>
      <button type="button" className={cx("today-row", unread && "is-unread")} onClick={() => openThread(thread.id)}>
        <ProjectBadge id={project.id} name={project.name} size="lg" />
        <span className="today-row-main">
          <span className="today-row-title">{thread.titled ? thread.title : "New thread"}</span>
          <span className="today-row-meta">
            <span className="today-row-project">{project.name}</span>
            {branch !== undefined && (
              <span className="today-row-branch">
                <GitBranch size={12} aria-hidden /> {branch}
              </span>
            )}
            {thread.model !== undefined && <span className="today-row-model">{thread.model}</span>}
          </span>
        </span>
        <span className="today-row-end">
          <span className="today-row-time">{item.at > now ? clock(now) : clock(item.at)}</span>
          <span className={cx("today-row-status", `is-${status}`)} title={statusLabel(status)}>
            {status === "idle" ? <span className="today-idle" aria-label="Idle" /> : <StatusIcon status={status} size={14} />}
            {unread && <span className="today-unread" aria-label="Unread" />}
          </span>
        </span>
      </button>
    </li>
  )
}

function ActivityCard({ stats, isToday, now }: { readonly stats: TodayStats; readonly isToday: boolean; readonly now: number }) {
  const max = Math.max(1, ...stats.hours)
  const span = stats.first !== undefined && stats.last !== undefined ? stats.last - stats.first : 0
  const current = isToday ? new Date(now).getHours() : -1
  return (
    <section className="today-card" aria-label="Active hours">
      <CardTitle icon={<Clock3 size={14} />} tone="amber">{isToday ? "Active so far" : "Active"}</CardTitle>
      <strong className="today-figure">{stats.first === undefined ? "None" : duration(Math.max(span, 60_000)).replace(/\s\d+s$/, "")}</strong>
      <span className="today-card-note">{stats.first === undefined || stats.last === undefined ? "No activity recorded" : `First ${clock(stats.first)} · last ${clock(stats.last)}`}</span>
      <div className="today-hours" role="img" aria-label={`Activity by hour: ${stats.hours.map((count, hour) => (count > 0 ? `${hourName(hour)} ${String(count)}` : "")).filter(Boolean).join(", ") || "none"}`}>
        {stats.hours.map((count, hour) => (
          <span key={hour} title={`${hourName(hour)}: ${String(count)}`} className={cx("today-hour", count > 0 && `level-${String(Math.min(3, Math.ceil((count / max) * 3)))}`, hour === current && "is-now")} />
        ))}
      </div>
      <div className="today-hours-scale" aria-hidden>
        <span>0</span>
        <span>6</span>
        <span>12</span>
        <span>18</span>
        <span>24</span>
      </div>
    </section>
  )
}

function ChatsCard({ stats }: { readonly stats: TodayStats }) {
  const rows: readonly { readonly key: string; readonly label: string; readonly value: number }[] = [
    { key: "needs", label: "Needs you", value: stats.needs },
    { key: "working", label: "Working", value: stats.working },
    { key: "failed", label: "Failed", value: stats.failed },
    { key: "done", label: "Done", value: stats.done },
  ]
  const share = stats.chats === 0 ? 0 : Math.round((stats.done / stats.chats) * 100)
  return (
    <section className="today-card" aria-label="Chats">
      <CardTitle icon={<Users size={14} />} tone="purple">Chats</CardTitle>
      <div className="today-pair">
        <strong className="today-figure">{stats.chats}</strong>
        <span className="today-pair-note">
          {stats.began} started · {stats.projects} {stats.projects === 1 ? "project" : "projects"}
        </span>
      </div>
      <div className="today-meter" role="img" aria-label={`${String(share)}% done`}>
        <span style={{ width: `${String(share)}%` }} />
      </div>
      <ul className="today-tally">
        {rows.map((row) => (
          <li key={row.key} className={cx("is-" + row.key, row.value === 0 && "is-zero")}>
            <span className="today-dot" aria-hidden />
            <span>{row.label}</span>
            <strong>{row.value}</strong>
          </li>
        ))}
      </ul>
    </section>
  )
}

function MessagesCard({ stats, usageOn }: { readonly stats: TodayStats; readonly usageOn: boolean }) {
  return (
    <section className="today-card" aria-label="Messages">
      <CardTitle icon={<MessageSquareText size={14} />} tone="blue">Messages</CardTitle>
      {stats.messages === undefined ? (
        <>
          <span className="today-card-note">{usageOn ? "Nothing recorded on this day." : "Counts come from local usage history, which is off."}</span>
          {!usageOn && (
            <Button size="sm" variant="secondary" onClick={() => set({ view: { kind: "usage" } })}>
              Open usage history
            </Button>
          )}
        </>
      ) : (
        <div className="today-duo">
          <div>
            <strong className="today-figure">{stats.messages}</strong>
            <span className="today-card-note">sent</span>
          </div>
          <div>
            <strong className="today-figure today-figure-quiet">{stats.turns}</strong>
            <span className="today-card-note">agent turns</span>
          </div>
        </div>
      )}
    </section>
  )
}

function GitHubCard() {
  const connection = useReviews((state) => state.connection)
  const waiting = useReviews((state) => state.waiting)
  const groups = useReviews((state) => state.groups)
  const waitingCount = groups["review-requested"].state === "ready" ? groups["review-requested"].total : waiting
  const mineCount = groups.authored.state === "ready" ? groups.authored.total : undefined
  const teamCount = groups.team.state === "ready" ? groups.team.total : undefined
  return (
    <section className="today-card" aria-label="GitHub">
      <CardTitle icon={<GitPullRequest size={14} />} tone="green">GitHub</CardTitle>
      {connection.state === "ready" || waitingCount > 0 ? (
        <>
          <div className="today-pair">
            <strong className="today-figure">{waitingCount}</strong>
            <span className="today-pair-note">review{waitingCount === 1 ? "" : "s"} waiting</span>
          </div>
          <ul className="today-tally">
            <li className={cx("is-needs", waitingCount === 0 && "is-zero")}>
              <span className="today-dot" aria-hidden />
              <span>Waiting on you</span>
              <strong>{waitingCount}</strong>
            </li>
            {mineCount !== undefined && (
              <li className={cx("is-working", mineCount === 0 && "is-zero")}>
                <span className="today-dot" aria-hidden />
                <span>Your open PRs</span>
                <strong>{mineCount}</strong>
              </li>
            )}
            {teamCount !== undefined && (
              <li className={cx("is-done", teamCount === 0 && "is-zero")}>
                <span className="today-dot" aria-hidden />
                <span>Team PRs</span>
                <strong>{teamCount}</strong>
              </li>
            )}
          </ul>
        </>
      ) : (
        <span className="today-card-note">
          {connection.state === "checking" ? "Checking GitHub status…" : "Review pull requests and manage issues in one place."}
        </span>
      )}
      <div className="today-github-actions">
        <Button size="sm" variant="secondary" icon={<GitPullRequest size={13} />} onClick={() => set({ view: { kind: "reviews" } })}>
          PRs
        </Button>
        <Button size="sm" variant="secondary" icon={<CircleDot size={13} />} onClick={() => set({ view: { kind: "issues" } })}>
          Issues
        </Button>
      </div>
    </section>
  )
}

function AttentionStrip() {
  const reviewsWaiting = useReviews((state) => state.waiting)
  const workflowsWaiting = useWorkflows((state) => Object.values(state.runs).filter((entry) => entry.run.waiting !== undefined).length)
  const agentsWaiting = useSetups((state) => Object.values(state.runs).filter((entry) => entry.run.waiting?.kind === "approve").length)
  const botsRunning = useBotsStatus((state) => Object.values(state.runningByProject).reduce((sum, count) => sum + count, 0))
  const items: readonly { readonly id: string; readonly label: string; readonly onClick: () => void }[] = [
    ...(reviewsWaiting > 0 ? [{ id: "reviews", label: `${String(reviewsWaiting)} PR review${reviewsWaiting === 1 ? "" : "s"} waiting`, onClick: () => set({ view: { kind: "reviews" } }) }] : []),
    ...(workflowsWaiting > 0 ? [{ id: "workflows", label: `${String(workflowsWaiting)} workflow${workflowsWaiting === 1 ? "" : "s"} waiting`, onClick: () => set({ view: { kind: "workflows" } }) }] : []),
    ...(agentsWaiting > 0 ? [{ id: "agents", label: `${String(agentsWaiting)} setup plan${agentsWaiting === 1 ? "" : "s"} to approve`, onClick: () => set({ view: { kind: "agents" } }) }] : []),
    ...(botsRunning > 0 ? [{ id: "bots", label: `${String(botsRunning)} bot run${botsRunning === 1 ? "" : "s"} active`, onClick: () => set({ view: { kind: "bots" } }) }] : []),
  ]
  if (items.length === 0) return null
  return (
    <div className="today-attention" role="region" aria-label="Needs attention">
      <span className="today-eyebrow">Needs attention</span>
      <div className="agents-row">
        {items.map((item) => (
          <Button key={item.id} size="sm" variant="secondary" onClick={item.onClick}>
            {item.label}
          </Button>
        ))}
      </div>
    </div>
  )
}

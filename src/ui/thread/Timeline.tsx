import { useVirtualizer } from "@tanstack/react-virtual"
import { ArrowDown, History, MessageSquare } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { pinsFor, useLessonPins } from "../../app/learning"
import { learnLevel, placeLessons } from "../../app/lessons"
import { offersSuggestions, useMemory } from "../../app/memory"
import { paneFocused, useApp, type ThreadRuntime } from "../../app/store"
import { useTaskRows, type TaskRow } from "../../app/tasks"
import { findMatches, stepMatch } from "../../thread/find"
import { isBusy, type ApprovalItem, type ToolItem } from "../../thread/reducer"
import { cx, EmptyState } from "../common"
import { FlowerMark } from "../seasonal"
import { FindBar } from "./FindBar"
import { clearFind, paintFind, revealRange } from "./findPaint"
import { LessonCard } from "./Lesson"
import { PullRequestCard } from "./PullRequests"
import { QuestionCard } from "./QuestionCard"
import { RememberCard } from "./Remember"
import { AgentRow, ApprovalCard, AssistantRow, NoticeRow, PlanCard, ReasoningRow, ReviewRow, ToolRow, toolTitle, TurnEndRow, UserRow } from "./rows"
import { useTimelineScroll } from "./useTimelineScroll"
import { AgentActivitySummary, setBoundedFlag, StepsRow, useOpenSteps, useOpenWork, WorkRow } from "./timeline/FoldRows"
import { buildRows, NO_LESSONS, rowIndex, rowKind, SHOW_PR_CARDS, withPullRequestCards, type Row } from "./timeline/rowsModel"
import { estimate, WorkingFooter } from "./timeline/WorkingFooter"

export { buildRows, rowIndex, withPullRequestCards, type Row, type RowPlace } from "./timeline/rowsModel"
export { AgentActivitySummary, summarizeWork, type WorkSummary } from "./timeline/FoldRows"
export { WorkingFooter } from "./timeline/WorkingFooter"

export function Timeline({ threadId, runtime, workspace }: { readonly threadId: string; readonly runtime: ThreadRuntime; readonly workspace?: string }) {
  const tasks = useTaskRows(threadId)
  const agentTurn = runtime.timeline.activeTurnId ?? runtime.timeline.lastTurnEnd?.turnId
  const agents = useMemo<TaskRow[]>(() => {
    const agentItems = runtime.timeline.items.filter((item): item is ToolItem => item.kind === "tool" && (item.agent !== undefined || item.presentation.kind === "agent") && item.turnId === agentTurn)
    const result: TaskRow[] = agentItems.map((item) => ({ id: item.callId, kind: "agent", status: (item.agentStatus ?? item.status) === "running" ? "running" : (item.agentStatus ?? item.status) === "failed" ? "failed" : "completed", label: item.agent?.title ?? item.presentation.title }))
    const seenIds = new Set(agentItems.map((item) => item.callId))
    for (const task of tasks.running) if (task.kind === "agent" && (task.callId === undefined || !seenIds.has(task.callId))) result.push(task)
    return result
  }, [runtime.timeline.items, agentTurn, tasks.running])
  const showReasoning = useApp((state) => state.prefs.reasoning !== "hidden")
  const compact = useApp((state) => state.prefs.density === "compact")
  const palette = useApp((state) => state.prefs.palette)
  const timeline = runtime.timeline
  const firstPending = useMemo(() => timeline.items.find((item): item is ApprovalItem => item.kind === "approval" && item.status === "pending")?.key, [timeline.items])
  // A pending approval card says what the agent waits for; the working line would only repeat it.
  const footer = (isBusy(timeline) && firstPending === undefined) || runtime.engine === "starting"
  const activeTurnId = isBusy(timeline) ? timeline.activeTurnId : undefined
  const level = useApp((state) => learnLevel(state.prefs))
  const seen = useApp((state) => state.learning.seen)
  const pins = useLessonPins()
  const lessons = useMemo(() => (level === "off" ? NO_LESSONS : placeLessons(timeline.items, { level, seen: new Set(seen), pinned: pinsFor(pins, threadId) })), [timeline.items, level, seen, pins, threadId])
  const cards = useApp((state) => (SHOW_PR_CARDS ? state.threads.find((thread) => thread.id === threadId)?.pullRequests : undefined))
  const suggestions = useMemory((state) => state.suggestions[threadId])
  const remember = suggestions !== "dismissed" && (suggestions !== undefined || (!isBusy(timeline) && offersSuggestions(threadId, timeline.items)))
  const lastUser = useMemo(() => {
    for (let index = timeline.items.length - 1; index >= 0; index -= 1) {
      const item = timeline.items[index]
      if (item?.kind === "user") return item.key
    }
    return undefined
  }, [timeline.items])
  const { scrollRef, detached, readingTurn, followingRef, ready, syncToBottom, pause, jump } = useTimelineScroll(threadId, runtime.historyLoaded, lastUser, activeTurnId, timeline.items.length > 0 || footer)
  const rows = useMemo(() => {
    const built = withPullRequestCards(buildRows(timeline.items, showReasoning, timeline.historyTruncated, footer, activeTurnId, lessons, readingTurn), cards)
    return remember ? [...built, { type: "memory" as const, key: "memory" }] : built
  }, [timeline.items, showReasoning, timeline.historyTruncated, footer, activeTurnId, lessons, cards, remember, readingTurn])

  const getItemKey = useCallback((index: number) => rows[index]?.key ?? index, [rows])
  const virtualizer = useVirtualizer({
    useAnimationFrameWithResizeObserver: false,
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimate(rows[index]),
    getItemKey,
    overscan: 12,
    paddingStart: 20,
    paddingEnd: 24,
  })
  // Keep scroll anchored only when the user is detached; never let item re-measurements fight live bottom-pinning.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => !followingRef.current

  const total = virtualizer.getTotalSize()
  useLayoutEffect(() => {
    syncToBottom()
  }, [total, syncToBottom])

  // The latest reply of a thread at rest keeps its actions in view.
  const lastAnswer = useMemo(() => {
    if (isBusy(timeline)) return undefined
    for (let index = timeline.items.length - 1; index >= 0; index -= 1) {
      const item = timeline.items[index]
      if (item?.kind === "user") return undefined
      if (item?.kind === "assistant" && item.text.trim().length > 0) return item.key
    }
    return undefined
  }, [timeline])

  // Find in thread: the shortcut opens the bar on the thread on screen.
  const findSignal = useApp((state) => state.findSignal)
  const asked = useRef(findSignal)
  const [find, setFind] = useState<{ readonly query: string; readonly current: number; readonly focus: number } | undefined>(undefined)
  useEffect(() => {
    if (findSignal === asked.current) return
    asked.current = findSignal
    if (!paneFocused(threadId)) return
    setFind((open) => ({ query: open?.query ?? "", current: open?.current ?? 0, focus: (open?.focus ?? 0) + 1 }))
  }, [findSignal])
  useEffect(() => setFind(undefined), [threadId])
  const where = useMemo(() => rowIndex(rows), [rows])
  const findQuery = find?.query ?? ""
  const matches = useMemo(() => findMatches(timeline.items, findQuery, toolTitle).filter((match) => where.has(match.key)), [timeline.items, findQuery, where])
  const current = find === undefined || matches.length === 0 ? undefined : Math.min(find.current, matches.length - 1)
  const match = current === undefined ? undefined : matches[current]
  const found = match === undefined ? undefined : where.get(match.key)
  // Which of the matches drawn in the current row this one is.
  const rank = current === undefined || found === undefined ? 0 : matches.slice(0, current).filter((other) => where.get(other.key)?.index === found.index).length

  useEffect(() => {
    if (found === undefined) return
    if (found.turnId !== undefined) setBoundedFlag(useOpenWork, found.turnId, true)
    if (found.group !== undefined) setBoundedFlag(useOpenSteps, found.group, true)
    pause()
    virtualizer.scrollToIndex(found.index, { align: "center" })
    const frame = requestAnimationFrame(() => {
      const el = scrollRef.current
      if (el && el.scrollHeight - el.scrollTop - el.clientHeight <= 1) jump()
    })
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [match?.key, match?.nth, findQuery])

  // Rows mount as they scroll into view, so the marks are drawn again after each render. Each
  // match's words are brought into view once, the first time they are drawn.
  const revealed = useRef<string | undefined>(undefined)
  const matchId = match === undefined ? undefined : `${findQuery}\u0000${match.key}\u0000${String(match.nth)}`
  useEffect(() => {
    const element = scrollRef.current
    if (find === undefined || element === null) return
    const frame = requestAnimationFrame(() => {
      const range = paintFind(element, find.query, found?.index, rank)
      if (range === undefined || matchId === undefined || revealed.current === matchId) return
      revealed.current = matchId
      revealRange(element, range)
    })
    return () => cancelAnimationFrame(frame)
  }, [find, found?.index, rank, matchId, rows, virtualizer.range?.startIndex, virtualizer.range?.endIndex])
  useEffect(() => {
    if (find === undefined) clearFind()
  }, [find === undefined])
  useEffect(() => clearFind, [])

  const onFindQuery = (query: string): void => {
    const next = findMatches(timeline.items, query, toolTitle).filter((other) => where.has(other.key))
    // The search starts at the top of the view, as a browser's does.
    const top = virtualizer.getVirtualItems().find((virtual) => virtual.end > (virtualizer.scrollOffset ?? 0))?.index ?? 0
    const from = next.findIndex((other) => (where.get(other.key)?.index ?? 0) >= top)
    setFind((open) => ({ query, current: Math.max(0, from < 0 ? next.length - 1 : from), focus: open?.focus ?? 0 }))
  }

  const renderRow = (row: Row): ReactNode => {
    switch (row.type) {
      case "work":
        return <WorkRow row={row} render={renderRow} />
      case "history":
        return (
          <div className="row-history">
            <History size={14} /> Earlier messages are not shown. The agent still has the full context.
          </div>
        )
      case "footer":
        return <WorkingFooter threadId={threadId} runtime={runtime} />
      case "pr":
        return <PullRequestCard threadId={threadId} number={row.number} />
      case "memory":
        return <RememberCard threadId={threadId} />
      case "lesson":
        return level === "off" ? null : <LessonCard threadId={threadId} anchor={row.anchor} lesson={row.lesson} level={level} />
      case "steps":
        return <StepsRow row={row} {...(workspace === undefined ? {} : { workspace })} />
      case "tool":
        return row.item.agent !== undefined || row.item.presentation.kind === "agent" ? (
          <AgentRow item={row.item} childItems={row.children ?? []} {...(workspace === undefined ? {} : { workspace })} />
        ) : (
          <ToolRow item={row.item} approved={row.approved === true} {...(row.children === undefined ? {} : { childItems: row.children.filter((child): child is ToolItem => child.kind === "tool") })} {...(workspace === undefined ? {} : { workspace })} />
        )
      case "item": {
        const item = row.item
        switch (item.kind) {
          case "user":
            return <UserRow item={item} threadId={threadId} />
          case "assistant":
            return <AssistantRow item={item} threadId={threadId} last={item.key === lastAnswer} {...(workspace === undefined ? {} : { workspace })} />
          case "reasoning":
            return <ReasoningRow item={item} />
          case "approval": {
            if (item.questions !== undefined) return <QuestionCard item={item} />
            const position = item.callKey === undefined ? undefined : timeline.index.get(item.callKey)
            const gate = position === undefined ? undefined : timeline.items[position]
            return <ApprovalCard item={item} threadId={threadId} primary={item.key === firstPending} {...(gate?.kind === "tool" ? { gate } : {})} />
          }
          case "plan":
            return <PlanCard item={item} />
          case "review":
            return <ReviewRow item={item} />
          case "notice":
            return <NoticeRow item={item} threadId={threadId} />
          case "turn-end": {
            const changes = runtime.changes[item.turnId]
            return <TurnEndRow item={item} threadId={threadId} folded={row.folded === true} {...(changes === undefined ? {} : { changes })} {...(row.checks === undefined ? {} : { checks: row.checks })} />
          }
        }
      }
    }
  }

  const userRows = useMemo(() => {
    const list: { readonly key: string; readonly index: number; readonly number: number; readonly label: string }[] = []
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index]
      if (row?.type !== "item" || row.item.kind !== "user") continue
      const compactText = row.item.text.replace(/\s+/g, " ").trim()
      const label = compactText.length > 72 ? `${compactText.slice(0, 72)}…` : compactText || "Message"
      list.push({ key: row.key, index, number: list.length + 1, label })
    }
    return list
  }, [rows])

  const [viewportHeight, setViewportHeight] = useState(0)
  useEffect(() => {
    const el = scrollRef.current
    if (el === null) return
    const update = (): void => setViewportHeight(el.clientHeight)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [scrollRef, rows.length > 0])

  const visibleItems = virtualizer.getVirtualItems()
  const scrollOffset = virtualizer.scrollOffset ?? 0
  const scrollHeight = viewportHeight || scrollRef.current?.clientHeight || 0
  const showMessageRail = userRows.length >= 4 && scrollHeight > 0 && total > scrollHeight + 120
  const activeUserKeys = useMemo(() => {
    const active = new Set<string>()
    if (userRows.length === 0) return active
    const viewStart = scrollOffset
    const viewEnd = scrollOffset + scrollHeight
    for (const virtual of visibleItems) {
      if (virtual.end < viewStart || virtual.start > viewEnd) continue
      const row = rows[virtual.index]
      if (row?.type === "item" && row.item.kind === "user") active.add(row.key)
    }
    if (active.size === 0) {
      const firstVisible = visibleItems.find((virtual) => virtual.end > viewStart)?.index ?? 0
      let fallback = userRows[0]!
      for (const entry of userRows) {
        if (entry.index <= firstVisible) fallback = entry
        else break
      }
      active.add(fallback.key)
    }
    return active
  }, [userRows, visibleItems, rows, scrollOffset, scrollHeight])

  const railTicks = useMemo(() => {
    if (!showMessageRail) return []
    const MAX_TICKS = 20
    if (userRows.length <= MAX_TICKS) return userRows
    const stride = Math.ceil((userRows.length - 1) / (MAX_TICKS - 1))
    return userRows.filter(
      (entry, index) =>
        index === 0 ||
        index === userRows.length - 1 ||
        index % stride === 0 ||
        activeUserKeys.has(entry.key),
    )
  }, [showMessageRail, userRows, activeUserKeys])

  const timelineRef = useRef<HTMLDivElement | null>(null)
  const [hoveredRail, setHoveredRail] = useState<{ readonly key: string; readonly label: string; readonly number: number; readonly top: number } | undefined>(undefined)

  const showRailPreview = (event: { readonly currentTarget: HTMLButtonElement }, entry: { readonly key: string; readonly label: string; readonly number: number }): void => {
    const container = timelineRef.current
    if (container === null) return
    const box = container.getBoundingClientRect()
    const tick = event.currentTarget.getBoundingClientRect()
    const rawTop = tick.top - box.top + tick.height / 2
    const clampedTop = Math.max(28, Math.min(box.height - 28, rawTop))
    setHoveredRail({ key: entry.key, label: entry.label, number: entry.number, top: clampedTop })
  }

  const jumpToUserRow = (index: number): void => {
    pause()
    virtualizer.scrollToIndex(index, { align: "center" })
  }

  if (!runtime.historyLoaded && runtime.engine !== "failed" && timeline.items.length === 0)
    return (
      <div className="timeline" aria-busy>
        <div className="timeline-skeleton" aria-label="Loading conversation">
          <div className="skeleton skeleton-user" />
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
          <div className="skeleton skeleton-tool" />
          <div className="skeleton skeleton-line" />
        </div>
      </div>
    )

  if (rows.length === 0)
    return (
      <div className="timeline is-empty">
        <EmptyState icon={<MessageSquare size={18} />} {...(palette === "default" ? {} : { art: <FlowerMark flower={palette} /> })} title="No messages yet">
          Describe the change below. Type @ to attach files or / for commands.
        </EmptyState>
      </div>
    )

  return (
    <div ref={timelineRef} className={cx("timeline", compact && "is-compact")}>
      <AgentActivitySummary threadId={threadId} agents={agents} />
      {find !== undefined && (
        <FindBar
          query={find.query}
          count={matches.length}
          current={current ?? 0}
          focus={find.focus}
          onQuery={onFindQuery}
          onStep={(step) => setFind((open) => (open === undefined ? open : { ...open, current: stepMatch(matches.length, current ?? 0, step) }))}
          onClose={() => setFind(undefined)}
        />
      )}
      <div ref={scrollRef} className="timeline-scroll" role="log" aria-live="polite" aria-relevant="additions" aria-label="Conversation">
        <div className={cx("timeline-canvas", !ready && "is-settling")} style={{ height: total }}>
          {visibleItems.map((virtual) => {
            const row = rows[virtual.index]
            if (row === undefined) return null
            return (
              <div key={virtual.key} ref={virtualizer.measureElement} data-index={virtual.index} data-kind={rowKind(row)} className={cx("timeline-row", found?.index === virtual.index && "is-find-current")} style={{ transform: `translateY(${String(virtual.start)}px)` }}>
                <div className="timeline-column">{renderRow(row)}</div>
              </div>
            )
          })}
        </div>
      </div>
      {showMessageRail && (
        <nav className="message-rail" aria-label="Jump to message" onMouseLeave={() => setHoveredRail(undefined)}>
          {railTicks.map((entry) => {
            const isActive = activeUserKeys.has(entry.key)
            const isMilestone = entry.number === 1 || entry.number === userRows.length || entry.number % 5 === 0
            return (
              <button
                key={entry.key}
                type="button"
                className={cx("message-rail-tick", isMilestone && "is-milestone", isActive && "is-active")}
                aria-label={`Jump to message ${String(entry.number)}: ${entry.label}`}
                aria-current={isActive ? "location" : undefined}
                onMouseEnter={(event) => showRailPreview(event, entry)}
                onFocus={(event) => showRailPreview(event, entry)}
                onBlur={() => setHoveredRail(undefined)}
                onClick={() => jumpToUserRow(entry.index)}
              >
                <span className="message-rail-bar" aria-hidden="true" />
              </button>
            )
          })}
        </nav>
      )}
      {showMessageRail && hoveredRail !== undefined && (
        <div className="message-rail-preview" role="tooltip" style={{ top: hoveredRail.top }}>
          <span className="message-rail-preview-index">Message {hoveredRail.number} of {userRows.length}</span>
          <span className="message-rail-preview-text">{hoveredRail.label}</span>
        </div>
      )}
      {detached && (
        <button
          type="button"
          className="jump-latest"
          onClick={jump}
        >
          <ArrowDown size={14} /> Jump to latest
        </button>
      )}
    </div>
  )
}

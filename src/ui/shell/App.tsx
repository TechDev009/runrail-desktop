import { lazy, Suspense, useEffect, useState, type CSSProperties } from "react"
import { focusComposer, openUrl, pickProject, startNewThread } from "../../app/actions"
import { cancel } from "../../app/engines"
import { closeWindow, installAppMenu, setOfficeInMenu } from "../../app/appMenu"
import { activeTab, closePanelTab, cyclePanelTab, forgetPanel, openPanel, panelOf, requestLauncher, shownKind } from "../../app/panels"
import { answerCustomScreenRequest } from "../../app/harnessApi"
import { listenPreviewShortcuts } from "../../app/previewKeys"
import { pageTabs, placeOf } from "../../app/nav"
import { showList, showOffice } from "../../app/office"
import { showYard } from "../../app/yardNav"
import { pendingQuestionQueue } from "../../app/pendingQuestions"
import { readWaiting, REVIEWS_BADGE_MS } from "../../app/reviews"
import { sidebarModel, steppedThread } from "../../app/sidebar"
import { get, openThread, set, setLayout, useApp } from "../../app/store"
import { MEDIUM, NARROW } from "../../app/overlays"
import { setTrayOpen, useTray } from "../../app/triage"
import { menuKey, toggleFullscreen, type MenuKey } from "../../app/windowKeys"
import { getHost } from "../../host"
import { bindings, useIdeKeymap } from "../../app/ideKeymap"
import { matches } from "../../lib/format"
import { Spinner } from "../common"
import { threadStatuses } from "../hooks"
import { DialogHost } from "../dialogs/Dialogs"
import { Inspector } from "../inspector/Inspector"
import { closeThreadTerminals } from "../inspector/terminalRegistry"
import { Tray } from "../office/Tray"
import { SplitView, ThreadView } from "../thread/ThreadView"
import { shownPanes } from "../../app/split"
import { useShallow } from "zustand/react/shallow"
import { InboxPanel } from "./Account"
import { Palette } from "./Palette"
import { PageTabs, SidebarReveal } from "./PageTabs"
import { SHORTCUTS, type ShortcutId } from "./shortcuts"
import { Sidebar, SIDEBAR_SEARCH_ID } from "./Sidebar"
import { Toasts } from "./Toasts"
import { Onboarding } from "../onboarding/Onboarding"
import { closeIdeTab, exitIdeMode, openIdeBottomTab, setIdeQuickOpen, setIdeSidebarTab, setIdeTerminalOpen, toggleWorkspaceMode, useIde } from "../../app/ide"
import { setIdeSwarmBoardOpen, useIdeSwarm } from "../../app/ideSwarm"

// Secondary surfaces load on first use to keep the first paint small.
const IdeWorkspace = lazy(() => import("../ide/IdeWorkspace").then((module) => ({ default: module.IdeWorkspace })))
const IdeSwarmBoard = lazy(() => import("../ide/IdeSwarmBoard").then((module) => ({ default: module.IdeSwarmBoard })))
const GitHubView = lazy(() => import("../views/GitHub").then((module) => ({ default: module.GitHubView })))
const AgentsView = lazy(() => import("../views/Agents").then((module) => ({ default: module.AgentsView })))
const EvalsView = lazy(() => import("../views/Evals").then((module) => ({ default: module.EvalsView })))
const MemoryView = lazy(() => import("../views/Memory").then((module) => ({ default: module.MemoryView })))
const TodayView = lazy(() => import("../views/Today").then((module) => ({ default: module.TodayView })))
const MachinesView = lazy(() => import("../views/Machines").then((module) => ({ default: module.MachinesView })))
const YardView = lazy(() => import("../views/Yard").then((module) => ({ default: module.YardView })))
const UsageView = lazy(() => import("../views/Usage").then((module) => ({ default: module.UsageView })))
const WorkflowsView = lazy(() => import("../views/Workflows").then((module) => ({ default: module.WorkflowsView })))
const BotsView = lazy(() => import("../views/Bots").then((module) => ({ default: module.BotsView })))
const CompareView = lazy(() => import("../views/Compare").then((module) => ({ default: module.CompareView })))
const OfficeView = lazy(() => import("../office/Office").then((module) => ({ default: module.OfficeView })))
const ArchivedView = lazy(() => import("../views/Archived").then((module) => ({ default: module.ArchivedView })))
const IntegrationsView = lazy(() => import("../views/Integrations").then((module) => ({ default: module.IntegrationsView })))
const CustomScreenView = lazy(() => import("../views/CustomScreen").then((module) => ({ default: module.CustomScreenView })))
const SettingsPage = lazy(() => import("./Settings").then((module) => ({ default: module.SettingsPage })))

/**
 * The window: sidebar, main view, and inspector, plus the overlays (palette, settings, dialogs,
 * toasts). Narrow windows turn the sidebar and inspector into overlays instead of squeezing the
 * conversation.
 */

function useMedia(query: string): boolean {
  const [value, setValue] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = (): void => setValue(media.matches)
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [query])
  return value
}

export function App() {
  const loaded = useApp((state) => state.loaded)
  const onboarded = useApp((state) => state.prefs.onboarded)
  const view = useApp((state) => state.view)
  const workspaceMode = useApp((state) => state.layout.workspaceMode ?? "harness")
  const list = useApp((state) => state.layout.sidebarOpen)
  const inspectorOpen = useApp((state) => state.layout.inspectorOpen)
  const activeThreadId = useApp((state) => (state.threads.some((thread) => thread.id === state.layout.activeThreadId) ? state.layout.activeThreadId : undefined))
  const activeProjectId = useApp((state) => state.threads.find((thread) => thread.id === state.layout.activeThreadId)?.projectId ?? state.layout.activeProjectId ?? state.projects[0]?.id)
  const swarmBoardOpen = useIdeSwarm((state) => state.boardOpen)
  const palette = useApp((state) => state.palette)
  const settings = useApp((state) => state.settings)
  const narrow = useMedia(NARROW)
  const medium = useMedia(MEDIUM)
  const inspectorWidth = useApp((state) => state.layout.inspectorWidth)
  const officeDrawer = useApp((state) => state.officeDrawer)
  const panelMaximized = useApp((state) => state.panelMaximized)
  const threadShown = view.kind === "thread" || view.kind === "custom-screen" || (view.kind === "office" && officeDrawer)
  const panes = useApp(useShallow((state) => shownPanes(state.layout.panes, state.layout.activeThreadId, (id) => state.threads.some((thread) => thread.id === id))))
  const previewShown = useApp((state) => (state.view.kind === "thread" || state.view.kind === "custom-screen" || (state.view.kind === "office" && state.officeDrawer)) && shownKind(state.layout, activeThreadId) === "browser")

  useGlobalKeys()
  useMenuShortcuts()
  useWindowTitle()
  useTerminalCleanup()
  useReviewsWaiting(loaded)

  useEffect(() => getHost().onCustomScreenRequest((request) => void answerCustomScreenRequest(request)), [])

  // On narrow windows the sidebar is an overlay: going somewhere closes it.
  useEffect(() => {
    if (narrow && get().layout.sidebarOpen) setLayout({ sidebarOpen: false })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [narrow, activeThreadId, view.kind])

  // Going somewhere else shows it: a maximized panel would hide what was just opened.
  useEffect(() => {
    set({ panelMaximized: false })
  }, [activeThreadId, view.kind, inspectorOpen, workspaceMode, swarmBoardOpen])

  // The splash index.html draws covers the window until the saved state is in (main.tsx).
  if (!loaded) return null
  if (!onboarded)
    return (
      <>
        <Onboarding />
        <DialogHost />
        <Toasts />
      </>
    )

  const showInspector = workspaceMode !== "ide" && !swarmBoardOpen && inspectorOpen && activeThreadId !== undefined && threadShown
  const main =
    workspaceMode === "ide" ? (
      <IdeWorkspace />
    ) : swarmBoardOpen ? (
      <IdeSwarmBoard projectId={activeProjectId} activeThreadId={activeThreadId} />
    ) : view.kind === "reviews" ? (
      <GitHubView tab="prs" />
    ) : view.kind === "issues" ? (
      <GitHubView tab="issues" />
    ) : view.kind === "agents" ? (
      view.runId !== undefined || view.setupId !== undefined ? (
        <AgentsView projectId={view.projectId} setupId={view.setupId} runId={view.runId} />
      ) : (
        <WorkflowsView projectId={view.projectId} initialFilter="task" />
      )
    ) : view.kind === "evals" ? (
      <EvalsView projectId={view.projectId} runId={view.runId} />
    ) : view.kind === "memory" ? (
      <MemoryView projectId={view.projectId} scope={view.scope} />
    ) : view.kind === "today" ? (
      <TodayView day={view.day} />
    ) : view.kind === "machines" ? (
      <MachinesView />
    ) : view.kind === "usage" ? (
      <UsageView />
    ) : view.kind === "workflows" ? (
      <WorkflowsView projectId={view.projectId} workflowId={view.workflowId} runId={view.runId} />
    ) : view.kind === "bots" ? (
      view.botId !== undefined ? (
        <BotsView projectId={view.projectId} botId={view.botId} botTemplate={view.botTemplate} />
      ) : (
        <WorkflowsView projectId={view.projectId} initialFilter="always-on" initialTemplate={view.botTemplate} />
      )
    ) : view.kind === "integrations" ? (
      <IntegrationsView section={view.section} />
    ) : view.kind === "compare" ? (
      <CompareView groupId={view.groupId} />
    ) : view.kind === "office" ? (
      <OfficeView />
    ) : view.kind === "yard" ? (
      <YardView />
    ) : view.kind === "custom-screen" ? (
      <CustomScreenView />
    ) : view.kind === "archived" ? (
      <ArchivedView />
    ) : panes.length > 1 && !narrow ? (
      // Below the narrow width one pane shows: the focused one.
      <SplitView panes={panes} />
    ) : (
      <ThreadView />
    )

  // Settings is a page of its own: it takes the window, with its own rail and a way back.
  if (settings !== false)
    return (
      <div className="app is-settings">
        <Suspense fallback={<ViewLoading />}>
          <SettingsPage />
        </Suspense>
        {palette && <Palette />}
        <DialogHost />
        <Toasts />
      </div>
    )

  return (
    <div
      className={`app${narrow ? " is-narrow" : ""}${medium ? " is-medium" : ""}${!list || narrow ? " no-sidebar" : ""}${showInspector && previewShown ? " has-preview" : ""}${showInspector && panelMaximized ? " has-max-panel" : ""}`}
      style={{ "--panel-w": `${String(inspectorWidth)}px` } as CSSProperties}
    >
      {list && (
        <>
          {narrow && <div className="scrim" aria-hidden onClick={() => setLayout({ sidebarOpen: false })} />}
          <Sidebar />
        </>
      )}
      {(!list || narrow) && <SidebarReveal />}
      <div className={workspaceMode !== "ide" && pageTabs(view).length > 0 ? "main has-tabs" : "main"}>
        {workspaceMode !== "ide" && <PageTabs />}
        <Suspense fallback={<ViewLoading />}>{main}</Suspense>
      </div>
      {showInspector && (
        <>
          {medium && <div className="scrim is-inspector" aria-hidden onClick={() => setLayout({ inspectorOpen: false })} />}
          <Inspector threadId={activeThreadId} />
        </>
      )}
      {palette && <Palette />}

      <InboxPanel />
      <Tray />
      <DialogHost />
      <Toasts />
    </div>
  )
}

/** Holds the view area while a lazily loaded surface arrives. */
function ViewLoading() {
  return (
    <div className="pane-loading" role="status">
      <Spinner size={12} /> Loading…
    </div>
  )
}

function useWindowTitle(): void {
  const title = useApp((state) => {
    if (state.layout.workspaceMode === "ide") {
      const project = state.projects.find((item) => item.id === state.layout.activeProjectId)
      return project === undefined ? "IDE" : `${project.name} · IDE`
    }
    if (state.view.kind === "reviews") return "GitHub · Pull requests"
    if (state.view.kind === "issues") return "GitHub · Issues"
    if (state.view.kind === "agents") return state.view.runId !== undefined || state.view.setupId !== undefined ? "Setups" : "Workflows"
    if (state.view.kind === "workflows") return "Workflows"
    if (state.view.kind === "bots") return state.view.botId !== undefined ? "Bots" : "Workflows"
    if (state.view.kind === "evals") return "Evals"
    if (state.view.kind === "memory") return "Memory"
    if (state.view.kind === "today") return "Today"
    if (state.view.kind === "yard") return "Rail Yard"
    if (state.view.kind === "machines") return "Machines"
    if (state.view.kind === "usage") return "Usage"
    if (state.view.kind === "custom-screen") return state.customScreen.name
    if (state.view.kind === "integrations") return "Apps & MCP"
    if (state.view.kind === "archived") return "Archived threads"
    if (state.view.kind === "office" && !state.officeDrawer) return "Office"
    if (state.view.kind === "compare") {
      const groupId = state.view.groupId
      return state.threads.find((thread) => thread.group?.id === groupId)?.group?.label ?? "Compare"
    }
    const thread = state.threads.find((item) => item.id === state.layout.activeThreadId)
    if (thread !== undefined) return thread.titled ? thread.title : "New thread"
    return state.projects.find((project) => project.id === state.layout.activeProjectId)?.name
  })
  useEffect(() => {
    const bounded = title === undefined ? undefined : title.length > 80 ? `${title.slice(0, 79)}…` : title
    document.title = bounded === undefined ? "Runrail" : `${bounded} - Runrail`
  }, [title])
}

/** The rail's count on Reviews: one small search now and then while the app is open. */
function useReviewsWaiting(loaded: boolean): void {
  useEffect(() => {
    if (!loaded) return
    void readWaiting()
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void readWaiting()
    }, REVIEWS_BADGE_MS)
    return () => clearInterval(timer)
  }, [loaded])
}

/** Terminals and previews belong to threads: archiving ends the terminals, deleting closes every tab. */
function useTerminalCleanup(): void {
  useEffect(
    () =>
      useApp.subscribe((state, previous) => {
        if (state.threads === previous.threads) return
        const live = new Map(state.threads.map((thread) => [thread.id, thread]))
        for (const thread of previous.threads) {
          const next = live.get(thread.id)
          if (next === undefined) forgetPanel(thread.id)
          if (next === undefined || (next.archived === true && thread.archived !== true)) closeThreadTerminals(thread.id)
        }
      }),
    [],
  )
}

/** Previous and next walk the threads in the order the sidebar shows them. */
function orderedThreads(): readonly string[] {
  const state = get()
  const view = state.layout.sidebarView
  return sidebarModel({
    projects: state.projects, threads: state.threads, view, collapsed: state.layout.collapsedProjects, now: Date.now(),
    ...(view.organize === "inbox" ? { statuses: threadStatuses(state, true), expandedInbox: state.expandedInbox ?? [], query: state.sidebarQuery ?? "" } : {}),
  }).order
}

function run(id: ShortcutId): void {
  const state = get()
  const threadId = state.threads.some((thread) => thread.id === state.layout.activeThreadId) ? state.layout.activeThreadId : undefined
  switch (id) {
    case "palette":
      if (!state.palette) setIdeQuickOpen(false)
      set({ palette: !state.palette })
      return
    case "new-thread":
      startNewThread()
      return
    case "open-project":
      void pickProject()
      return
    case "settings":
      set({ settings: state.settings === false ? "general" : false })
      return
    case "shortcuts":
      set({ settings: "shortcuts" })
      return
    case "sidebar":
      setLayout({ sidebarOpen: !state.layout.sidebarOpen })
      return
    case "toggle-ide":
      toggleWorkspaceMode()
      return
    case "search":
      setLayout({ sidebarOpen: true })
      if (state.layout.workspaceMode === "ide") {
        setIdeQuickOpen(false)
        setIdeSidebarTab("search")
        window.dispatchEvent(new Event("ide-find"))
        return
      }
      requestAnimationFrame(() => document.getElementById(SIDEBAR_SEARCH_ID)?.focus())
      return
    case "inspector":
      if (threadId !== undefined) setLayout({ inspectorOpen: !state.layout.inspectorOpen })
      return
    case "review":
      if (state.layout.workspaceMode === "ide") {
        setLayout({ sidebarOpen: true })
        setIdeSidebarTab("git")
        return
      }
      if (threadId === undefined) return
      showThreadSurface()
      openPanel(threadId, id, { toggle: true })
      return
    case "files":
      if (state.layout.workspaceMode === "ide") {
        if (state.projects.length > 0) setIdeQuickOpen(!useIde.getState().quickOpen)
        return
      }
      if (threadId === undefined) return
      showThreadSurface()
      openPanel(threadId, id, { toggle: true })
      return
    case "terminal":
      if (state.layout.workspaceMode === "ide") {
        if (threadId === undefined) return
        if (!useIde.getState().terminalOpen) openIdeBottomTab("terminal")
        else setIdeTerminalOpen(false)
        return
      }
      if (threadId === undefined) return
      showThreadSurface()
      openPanel(threadId, id, { toggle: true })
      return
    case "tasks":
    case "browser":
      if (threadId === undefined) return
      showThreadSurface()
      openPanel(threadId, id, { toggle: true })
      return
    case "simulator":
      if (threadId === undefined || (state.platform !== "macos" && state.platform !== "browser")) return
      showThreadSurface()
      openPanel(threadId, "simulator", { toggle: true })
      return
    case "android":
      if (threadId === undefined || (state.platform !== "macos" && state.platform !== "linux" && state.platform !== "browser")) return
      showThreadSurface()
      openPanel(threadId, "android", { toggle: true })
      return
    case "new-tab":
      if (threadId === undefined) return
      showThreadSurface()
      requestLauncher(threadId)
      return
    case "close-tab": {
      if (state.layout.workspaceMode === "ide") {
        const ide = useIde.getState()
        const active = ide.openTabs.find((tab) => tab.key === ide.activeTabKey)
        if (active !== undefined) {
          closeIdeTab(active.key)
          return
        }
      }
      const shown = threadId === undefined || !state.layout.inspectorOpen ? undefined : activeTab(panelOf(threadId))
      // A browser preview holding the keyboard leaves this page without focus.
      if (threadId !== undefined && shown !== undefined && (focusInPanel() || !document.hasFocus())) closePanelTab(threadId, shown.id)
      else void closeWindow()
      return
    }
    case "next-tab":
    case "prev-tab":
      if (threadId !== undefined && state.layout.inspectorOpen) cyclePanelTab(threadId, id === "next-tab" ? 1 : -1)
      return
    case "prev-thread":
    case "next-thread": {
      const next = steppedThread(orderedThreads(), threadId, id === "next-thread" ? 1 : -1)
      if (next !== undefined) openThread(next)
      return
    }
    case "composer":
      showThreadSurface()
      focusComposer()
      return
    case "find":
      // The side panel keeps its own keys, as the browser preview's page does.
      if (threadId === undefined || focusInPanel()) return
      showThreadSurface()
      set({ findSignal: state.findSignal + 1 })
      return
    case "stop":
      if (threadId !== undefined) void cancel(threadId)
      return
    case "dictate":
      showThreadSurface()
      set({ dictateSignal: state.dictateSignal + 1 })
      return
    case "waiting":
      setTrayOpen(!useTray.getState().open)
      return
    case "go-threads":
      // Already on the threads: the same key shows or hides the sidebar.
      if (placeOf(state.view) === "threads") setLayout({ sidebarOpen: !state.layout.sidebarOpen })
      else if (state.prefs.officeMode !== "off") showList()
      else set({ view: { kind: "thread" } })
      return
    case "go-reviews":
      set({ view: { kind: "reviews" } })
      return
    case "go-issues":
      set({ view: { kind: "issues" } })
      return
    case "go-agents":
      set({ view: { kind: "agents" } })
      return
    case "go-workflows":
      set({ view: { kind: "workflows" } })
      return
    case "go-bots":
      set({ view: { kind: "bots" } })
      return
    case "go-evals":
      set({ view: { kind: "evals" } })
      return
    case "go-memory":
      set({ settings: "memory" })
      return
    case "go-today":
      set({ view: { kind: "today" } })
      return
    case "go-machines":
      exitIdeMode()
      set({ view: { kind: "machines" } })
      return
    case "go-usage":
      exitIdeMode()
      set({ view: { kind: "usage" } })
      return
    case "go-integrations":
      set({ settings: "mcp" })
      return
    case "go-office":
      showOffice()
      return
    case "go-yard":
      showYard()
      return
  }
}

/** Keys that act on the open thread show it: in the thread view, or in the office's open drawer. */
function showThreadSurface(): void {
  if (useIdeSwarm.getState().boardOpen) setIdeSwarmBoardOpen(false)
  const state = get()
  if (state.view.kind === "thread" || (state.view.kind === "office" && state.officeDrawer)) return
  set({ view: { kind: "thread" } })
}

function focusInPanel(): boolean {
  return document.activeElement?.closest(".inspector") != null
}

/** The last shortcut this page handled, so the menu item for the same keys does not run it twice. */
let lastKey: { readonly id: ShortcutId; readonly at: number } | undefined

function runFromMenu(id: ShortcutId): void {
  if (lastKey !== undefined && lastKey.id === id && performance.now() - lastKey.at < 250) return
  // The same rule as the key handler: while a modal is up only the palette toggle and settings pass.
  const state = get()
  if (pendingQuestionQueue(state.threads, state.runtime).length > 0) return
  const quickOpen = state.layout.workspaceMode === "ide" && useIde.getState().quickOpen
  const modal = state.dialog !== undefined || state.settings !== false || state.palette || quickOpen
  if (quickOpen && id === "files") {
    run(id)
    return
  }
  if (modal && id !== "palette" && id !== "settings") return
  if (modal && id === "palette" && (state.dialog !== undefined || state.settings !== false)) return
  run(id)
}

function runMenuKey(key: MenuKey): void {
  if (key === "quit") void getHost().appQuit().catch(() => undefined)
  else if (key === "close-window") void closeWindow()
  else void toggleFullscreen().catch(() => undefined)
}

/**
 * The app menu on macOS, or the host's hand-over elsewhere, so shortcuts also work while a browser
 * preview has the keyboard. It waits for boot to say which platform this is: App mounts before that.
 */
function useMenuShortcuts(): void {
  const platform = useApp((state) => state.platform)
  useEffect(() => {
    if (platform === "unknown") return undefined
    if (platform !== "macos") {
      void listenPreviewShortcuts(runFromMenu).catch(() => undefined)
      return undefined
    }
    void setOfficeInMenu(get().prefs.officeMode !== "off").catch(() => undefined)
    void installAppMenu(runFromMenu, (url) => void openUrl(url)).catch(() => undefined)
    return useApp.subscribe((state, previous) => {
      if (state.prefs.officeMode !== previous.prefs.officeMode) void setOfficeInMenu(state.prefs.officeMode !== "off").catch(() => undefined)
    })
  }, [platform])
}

/** One window-level handler for every shortcut in SHORTCUTS. Overlays keep their own keys. */
function useGlobalKeys(): void {
  useEffect(() => {
    const handle = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return
      const state = get()
      if ((event.ctrlKey || event.metaKey) && state.layout.workspaceMode === "ide"
        && !state.dialog && state.settings === false && !state.palette && !useIde.getState().quickOpen) {
        const keys = bindings(useIdeKeymap.getState().preset)
        const action = matches(event, keys.files) ? "files" : matches(event, keys.search) ? "search" : matches(event, keys.outline) ? "outline" : undefined
        if (action) {
          if (pendingQuestionQueue(state.threads, state.runtime).length) return
          event.preventDefault()
          event.stopPropagation()
          if (action === "outline") window.dispatchEvent(new Event("ide-outline"))
          else run(action)
          return
        }
      }
      const linux = document.documentElement.dataset.platform === "linux"
      const key = linux ? menuKey(event) : undefined
      if (key !== undefined) {
        event.preventDefault()
        event.stopPropagation()
        runMenuKey(key)
        return
      }
      for (const shortcut of SHORTCUTS) {
        if (!matches(event, shortcut.keys)) continue
        // Outside the side panel (or an open IDE tab) ⌘W is the menu's (it closes the window), or the browser's own; Linux has no such menu.
        const hasIdeTab = state.layout.workspaceMode === "ide" && useIde.getState().activeTabKey !== undefined
        if (shortcut.id === "close-tab" && !focusInPanel() && !hasIdeTab && !linux) return
        if (pendingQuestionQueue(state.threads, state.runtime).length > 0) return
        // While a modal is up only its own toggle and settings pass through.
        const quickOpen = state.layout.workspaceMode === "ide" && useIde.getState().quickOpen
        const modal = state.dialog !== undefined || state.settings !== false || state.palette || quickOpen
        if (modal && !(quickOpen && shortcut.id === "files") && shortcut.id !== "palette" && shortcut.id !== "settings") return
        if (modal && shortcut.id === "palette" && (state.dialog !== undefined || state.settings !== false)) return
        event.preventDefault()
        event.stopPropagation()
        lastKey = { id: shortcut.id, at: performance.now() }
        run(shortcut.id)
        return
      }
    }
    window.addEventListener("keydown", handle)
    return () => window.removeEventListener("keydown", handle)
  }, [])
}

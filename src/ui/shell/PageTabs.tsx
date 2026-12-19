import { PanelLeft, SquarePen } from "lucide-react"
import { startNewThread } from "../../app/actions"
import { pageTabs } from "../../app/nav"
import { set, setLayout, useApp } from "../../app/store"
import { cx, IconButton } from "../common"
import { ModeSwitch } from "../ide/ModeSwitch"

/** Switches between the pages that share one sidebar row. */
export function PageTabs() {
  const view = useApp((state) => state.view)
  const tabs = pageTabs(view)
  if (tabs.length === 0) return null
  return (
    <nav className="section-tabs" aria-label="Pages" data-tauri-drag-region>
      {tabs.map((tab) => (
        <button
          key={tab.view.kind}
          type="button"
          className={cx("section-tab", tab.view.kind === view.kind && "is-active")}
          aria-current={tab.view.kind === view.kind ? "page" : undefined}
          onClick={() => set({ view: tab.view })}
        >
          {tab.label}
        </button>
      ))}
    </nav>
  )
}

/** The way back to the sidebar while it takes no room of its own. */
export function SidebarReveal() {
  return (
    <div className="sidebar-reveal">
      <IconButton label="Show sidebar" kbd="mod+b" size="sm" onClick={() => setLayout({ sidebarOpen: true })}>
        <PanelLeft size={16} />
      </IconButton>
      <ModeSwitch compact />
      <IconButton label="New thread" kbd="mod+n" size="sm" onClick={() => startNewThread()}>
        <SquarePen size={16} />
      </IconButton>
    </div>
  )
}

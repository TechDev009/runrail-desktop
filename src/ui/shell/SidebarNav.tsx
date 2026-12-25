import { Building2, CalendarDays, Gauge, Search, Server, Settings, TrainTrack, Workflow } from "lucide-react"
import type { ReactNode } from "react"
import { useBotsStatus } from "../../app/bots"
import { useEvals } from "../../app/evals"
import { exitIdeMode } from "../../app/ide"
import { unreadCount, useInbox } from "../../app/inbox"
import { ariaKeys, navItems, navSections, type PinnedPlace } from "../../app/nav"
import { showOffice } from "../../app/office"
import { showYard } from "../../app/yardNav"
import { useReviews } from "../../app/reviews"
import { useSetups } from "../../app/setups"
import { set, useApp, type View } from "../../app/store"
import { useWorkflows } from "../../app/workflowRuns"
import { isMac } from "../../lib/format"
import { cx, IconButton, Kbd, Menu, type MenuEntry } from "../common"
import { SidebarUsage } from "../thread/PlanUsage"
import { Mark, useMenuItems } from "./Account"

const ICONS: Readonly<Record<PinnedPlace, ReactNode>> = {
  inbox: <CalendarDays size={16} />,
  automations: <Workflow size={16} />,
}

const ACCOUNT_ICONS: Readonly<Partial<Record<View["kind"], ReactNode>>> = {
  usage: <Gauge size={14} />,
  machines: <Server size={14} />,
}

/** The rows pinned above the threads. */
export function SidebarNav() {
  const view = useApp((state) => state.view)
  const reviewsWaiting = useReviews((state) => state.waiting)
  const agentsWaiting = useSetups((state) => Object.values(state.runs).filter((entry) => entry.run.waiting?.kind === "approve").length)
  const evalsRunning = useEvals((state) => Object.values(state.runs).filter((entry) => entry.run.state === "running").length)
  const workflowsWaiting = useWorkflows((state) => Object.values(state.runs).filter((entry) => entry.run.waiting !== undefined).length)
  const botsRunning = useBotsStatus((state) => Object.values(state.runningByProject).reduce((sum, count) => sum + count, 0))
  return (
    <nav className="sidebar-nav" aria-label="Primary">
      {/* Always here: choosing it turns Office mode on if it was off. */}
      <NavRow icon={<Building2 size={16} />} label="Office" keys="mod+8" active={view.kind === "office"} onClick={showOffice} />
      <NavRow icon={<TrainTrack size={16} />} label="Rail Yard" keys="mod+shift+y" active={view.kind === "yard"} onClick={showYard} />
      <NavRow icon={<Search size={16} />} label="Search" keys="mod+k" onClick={() => set({ palette: true })} />
      {navItems({ view, reviewsWaiting, agentsWaiting, evalsRunning, workflowsWaiting, botsRunning }).map((item) => (
        <NavRow key={item.place} icon={ICONS[item.place]} label={item.label} keys={item.keys} active={item.active} {...(item.badge === undefined ? {} : { badge: item.badge })} onClick={() => set({ view: item.view })} />
      ))}
    </nav>
  )
}

function NavRow({
  icon,
  label,
  keys,
  active,
  badge,
  note,
  onClick,
}: {
  readonly icon: ReactNode
  readonly label: string
  readonly keys: string
  readonly active?: boolean
  readonly badge?: number
  /** Why the row is off; it disables the row and is its tooltip. */
  readonly note?: string
  readonly onClick: () => void
}) {
  const spoken = badge === undefined ? label : `${label}, ${String(badge)} waiting`
  return (
    <button
      type="button"
      className={cx("sidebar-nav-row", active === true && "is-active")}
      aria-label={note === undefined ? spoken : `${spoken}. ${note}`}
      aria-current={active === true ? "page" : undefined}
      aria-keyshortcuts={note === undefined ? ariaKeys(keys, isMac) : undefined}
      title={note}
      disabled={note !== undefined}
      onClick={onClick}
    >
      {icon}
      <span className="sidebar-nav-label">{label}</span>
      {badge === undefined ? (
        <span className="sidebar-nav-keys" aria-hidden="true">
          <Kbd keys={keys} />
        </span>
      ) : (
        <span className="sidebar-nav-badge" aria-hidden="true">
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </button>
  )
}

/** The sidebar's last row: the Runrail menu, plan usage, and settings. */
export function SidebarAccount() {
  const view = useApp((state) => state.view)
  const unread = useInbox(unreadCount)
  const appItems = useMenuItems()
  const items: MenuEntry[] = [
    ...navSections("account").map((section) => ({
      id: section.view.kind,
      label: section.label,
      icon: ACCOUNT_ICONS[section.view.kind],
      checked: section.view.kind === view.kind,
      hint: <Kbd keys={section.keys} />,
      onSelect: () => {
        exitIdeMode()
        set({ view: section.view })
      },
    })),
    { separator: true, id: "separator-pages" },
    ...appItems,
  ]
  return (
    <div className="sidebar-account">
      <Menu
        side="top"
        align="start"
        width={248}
        className="account-menu"
        items={items}
        trigger={({ open, toggle, ref }) => (
          <button ref={ref} type="button" className={cx("sidebar-account-menu", open && "is-active")} onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label={unread > 0 ? `Runrail menu, ${String(unread)} new notifications` : "Runrail menu"}>
            <Mark unread={unread > 0} />
            <span className="sidebar-nav-label">Runrail</span>
          </button>
        )}
      />
      <SidebarUsage />
      <IconButton label="Settings" kbd="mod+," size="sm" onClick={() => set({ settings: "general" })}>
        <Settings size={16} />
      </IconButton>
    </div>
  )
}

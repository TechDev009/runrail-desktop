import type { View } from "./store"

/**
 * Where the sidebar's pinned rows and the account menu lead. Threads are the sidebar's own list;
 * related pages share one row and switch with tabs on the page.
 */
export type NavPlace = "threads" | "office" | "inbox" | "automations" | "customize" | "account"

export interface Destination {
  readonly view: View
  readonly label: string
  readonly keys: string
}

/** The places that have a pinned sidebar row. */
export type PinnedPlace = Exclude<NavPlace, "threads" | "office" | "account">

const sections: Readonly<Record<Exclude<NavPlace, "threads">, readonly Destination[]>> = {
  office: [{ view: { kind: "office" }, label: "Office", keys: "mod+8" }],
  inbox: [
    { view: { kind: "today" }, label: "Today", keys: "mod+shift+t" },
    { view: { kind: "reviews" }, label: "Reviews", keys: "mod+2" },
    { view: { kind: "issues" }, label: "Issues", keys: "mod+shift+i" },
  ],
  automations: [
    { view: { kind: "workflows" }, label: "Workflows", keys: "mod+4" },
    { view: { kind: "bots" }, label: "Bots", keys: "mod+9" },
    { view: { kind: "evals" }, label: "Evals", keys: "mod+5" },
  ],
  customize: [
    { view: { kind: "agents" }, label: "Agents", keys: "mod+3" },
    { view: { kind: "integrations" }, label: "Apps & MCP", keys: "mod+6" },
    { view: { kind: "memory" }, label: "Memory", keys: "mod+7" },
  ],
  account: [
    { view: { kind: "usage" }, label: "Usage", keys: "mod+0" },
    { view: { kind: "machines" }, label: "Machines", keys: "mod+shift+e" },
  ],
}

export function navSections(place: Exclude<NavPlace, "threads">): readonly Destination[] {
  return sections[place]
}

export function placeOf(view: View): NavPlace {
  switch (view.kind) {
    case "thread":
    case "compare":
    case "archived":
    case "custom-screen":
      return "threads"
    case "today":
    case "reviews":
    case "issues":
      return "inbox"
    case "workflows":
    case "bots":
    case "evals":
      return "automations"
    case "agents":
    case "integrations":
    case "memory":
      return "customize"
    case "office":
      return "office"
    case "usage":
    case "machines":
      return "account"
  }
}

/** The tabs atop the page: the pages that share its sidebar row. */
export function pageTabs(view: View): readonly Destination[] {
  const place = placeOf(view)
  return place === "threads" || place === "office" || place === "account" ? [] : sections[place]
}

export interface NavInput {
  readonly view: View
  readonly reviewsWaiting?: number
  /** Setup runs whose plan waits for the person's approval. */
  readonly agentsWaiting?: number
  /** Evals running now. */
  readonly evalsRunning?: number
}

export interface NavItem {
  readonly place: PinnedPlace
  readonly label: string
  readonly keys: string
  readonly active: boolean
  /** Where choosing the row goes: the page its badge counts, else its first page. */
  readonly view: View
  readonly badge?: number
}

const PINNED: readonly { readonly place: PinnedPlace; readonly label: string; readonly keys: string }[] = [
  { place: "inbox", label: "Inbox", keys: "mod+shift+t" },
  { place: "automations", label: "Automations", keys: "mod+4" },
  { place: "customize", label: "Customize", keys: "mod+3" },
]

export function navItems({ view, reviewsWaiting = 0, agentsWaiting = 0, evalsRunning = 0 }: NavInput): readonly NavItem[] {
  const current = placeOf(view)
  const counts: Readonly<Record<PinnedPlace, { readonly badge: number; readonly view: View }>> = {
    inbox: { badge: reviewsWaiting, view: { kind: reviewsWaiting > 0 ? "reviews" : "today" } },
    automations: { badge: evalsRunning, view: { kind: evalsRunning > 0 ? "evals" : "workflows" } },
    customize: { badge: agentsWaiting, view: { kind: "agents" } },
  }
  return PINNED.map((item) => {
    const { badge, view: target } = counts[item.place]
    return { ...item, view: target, active: item.place === current, ...(badge > 0 ? { badge } : {}) }
  })
}

/** The `aria-keyshortcuts` value for "mod+1": "Meta+1" on macOS, "Control+1" elsewhere. */
export function ariaKeys(keys: string, mac: boolean): string {
  return keys
    .split("+")
    .map((part) => (part === "mod" ? (mac ? "Meta" : "Control") : part === "shift" ? "Shift" : part === "alt" ? "Alt" : part === "ctrl" ? "Control" : part.length === 1 ? part.toUpperCase() : part))
    .join("+")
}

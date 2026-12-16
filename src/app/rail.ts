import type { View } from "./store"

/**
 * Navigation places in the consolidated left rail. All 12+ workspace destinations
 * roll up into 4 primary hubs (Work, Triage, Build, Office), with section menus on the rail.
 */
export type RailPlace = "threads" | "triage" | "build" | "office"

export interface RailItem {
  readonly place: RailPlace
  readonly label: string
  readonly keys: string
  readonly active: boolean
  /** Pending approvals, reviews, or live agents waiting on the person. */
  readonly badge?: number
}

export interface RailInput {
  readonly view: View
  readonly office: boolean
  readonly waiting: number
  readonly reviewsWaiting?: number
  /** Setup runs whose plan waits for the person's approval. */
  readonly agentsWaiting?: number
  /** Evals running now. */
  readonly evalsRunning?: number
  readonly customLabel?: string
}

const PLACES: readonly { readonly place: RailPlace; readonly label: string; readonly keys: string }[] = [
  { place: "threads", label: "Work", keys: "mod+1" },
  { place: "triage", label: "Triage", keys: "mod+2" },
  { place: "build", label: "Build", keys: "mod+4" },
  { place: "office", label: "Office", keys: "mod+8" },
]

interface Destination {
  readonly view: View
  readonly label: string
  readonly keys: string
}

const sections: Record<Exclude<RailPlace, "threads">, readonly Destination[]> = {
  triage: [
    { view: { kind: "today" }, label: "Today", keys: "mod+shift+t" },
    { view: { kind: "reviews" }, label: "Reviews", keys: "mod+2" },
    { view: { kind: "machines" }, label: "Machines", keys: "mod+shift+e" },
  ],
  build: [
    { view: { kind: "workflows" }, label: "Workflows", keys: "mod+4" },
    { view: { kind: "evals" }, label: "Evals", keys: "mod+5" },
    { view: { kind: "agents" }, label: "Agents", keys: "mod+3" },
    { view: { kind: "integrations" }, label: "Apps & MCP", keys: "mod+6" },
  ],
  office: [
    { view: { kind: "office" }, label: "Live Office", keys: "mod+8" },
    { view: { kind: "usage" }, label: "Usage", keys: "mod+0" },
    { view: { kind: "memory" }, label: "Memory", keys: "mod+7" },
  ],
}

export function railSections(place: Exclude<RailPlace, "threads">, office: boolean): readonly Destination[] {
  return sections[place].filter(({ view }) => office || view.kind !== "office")
}

export function placeOf(view: View): RailPlace {
  switch (view.kind) {
    case "thread":
    case "compare":
    case "archived":
    case "custom-screen":
      return "threads"
    case "today":
    case "reviews":
    case "machines":
      return "triage"
    case "workflows":
    case "evals":
    case "agents":
    case "integrations":
      return "build"
    case "office":
    case "usage":
    case "memory":
      return "office"
  }
}

export function railItems({ view, office, waiting, reviewsWaiting = 0, agentsWaiting = 0, evalsRunning = 0 }: RailInput): readonly RailItem[] {
  const current = placeOf(view)
  const badges: Partial<Record<RailPlace, number>> = {
    triage: reviewsWaiting,
    build: agentsWaiting + evalsRunning,
    office: office ? waiting : 0,
  }
  return PLACES.map((item) => {
    const badge = badges[item.place] ?? 0
    return {
      ...item,
      active: item.place === current,
      ...(badge > 0 ? { badge } : {}),
    }
  })
}

/** The threads list sits beside the rail on the Work place only, when the person keeps it open. */
export function listShown(view: View, open: boolean): boolean {
  return open && placeOf(view) === "threads"
}

/** The `aria-keyshortcuts` value for "mod+1": "Meta+1" on macOS, "Control+1" elsewhere. */
export function ariaKeys(keys: string, mac: boolean): string {
  return keys
    .split("+")
    .map((part) => (part === "mod" ? (mac ? "Meta" : "Control") : part === "shift" ? "Shift" : part === "alt" ? "Alt" : part === "ctrl" ? "Control" : part.length === 1 ? part.toUpperCase() : part))
    .join("+")
}

/**
 * What choosing a place does. Choosing the place already shown toggles the threads list for
 * Work and does nothing elsewhere.
 */
export function railAction(place: RailPlace, input: { readonly view: View; readonly office: boolean }): "show" | "toggle-list" | "none" {
  if (placeOf(input.view) !== place) return "show"
  return place === "threads" ? "toggle-list" : "none"
}

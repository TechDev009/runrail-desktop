import type { RemoteMachine } from "../host"
import type { Project, ThreadMeta } from "./persist"
import type { CodingTool } from "./picker"
import type { ThreadRuntime } from "./store"
import { liveStatus } from "./today"

/**
 * What the Machines view draws, worked out apart from React: each machine with its projects and
 * running threads, and each coding tool with how ready it is here and how much it is used. A
 * remote machine's own tools are not asked about; only its engine's version is, by Check.
 */

export type Reach = { readonly state: "unchecked" } | { readonly state: "checking" } | { readonly state: "ok"; readonly version?: string; readonly at: number } | { readonly state: "failed"; readonly message: string; readonly at: number }

export interface MachineCard {
  /** `local` for this computer. */
  readonly id: string
  readonly local: boolean
  readonly name: string
  readonly engine?: string
  readonly projects: readonly { readonly id: string; readonly name: string }[]
  readonly threads: number
  readonly running: number
  readonly waiting: number
  readonly reach: Reach
}

export interface MachinesInput {
  readonly machines: readonly RemoteMachine[]
  readonly projects: readonly Project[]
  readonly threads: readonly ThreadMeta[]
  readonly runtime: Readonly<Record<string, ThreadRuntime>>
  readonly reach: Readonly<Record<string, Reach>>
  readonly localName: string
}

const UNCHECKED: Reach = { state: "unchecked" }

export function machineCards(input: MachinesInput): readonly MachineCard[] {
  const live = input.threads.filter((thread) => thread.archived !== true)
  const card = (id: string, local: boolean, name: string, engine: string | undefined, projects: readonly Project[]): MachineCard => {
    const ids = new Set(projects.map((project) => project.id))
    const here = live.filter((thread) => ids.has(thread.projectId))
    const states = here.map((thread) => liveStatus(thread, input.runtime[thread.id]))
    return {
      id,
      local,
      name,
      ...(engine === undefined ? {} : { engine }),
      projects: projects.map((project) => ({ id: project.id, name: project.name })),
      threads: here.length,
      running: states.filter((state) => state === "running").length,
      waiting: states.filter((state) => state === "waiting").length,
      // This computer is where the app runs: there is nothing to reach.
      reach: local ? { state: "ok", at: 0 } : (input.reach[id] ?? UNCHECKED),
    }
  }
  return [
    card("local", true, input.localName, undefined, input.projects.filter((project) => project.remote === undefined)),
    ...input.machines.map((machine) => card(machine.id, false, machine.host, machine.engine, input.projects.filter((project) => project.remote?.id === machine.id))),
  ]
}

export type Readiness = "ready" | "signed-out" | "missing" | "unknown"

export interface HarnessRow {
  readonly id: string
  readonly name: string
  readonly version?: string
  readonly readiness: Readiness
  readonly models: number
  readonly threads: number
  readonly lastUsed?: number
}

export function readinessOf(tool: Pick<CodingTool, "available" | "signedIn">): Readiness {
  if (tool.available === false) return "missing"
  if (tool.available === undefined) return "unknown"
  return tool.signedIn === false ? "signed-out" : "ready"
}

const ORDER: Readonly<Record<Readiness, number>> = { ready: 0, "signed-out": 1, unknown: 2, missing: 3 }

/** Ready tools first, then by how much they are used, then by name. */
export function harnessRows(tools: readonly CodingTool[], threads: readonly ThreadMeta[]): readonly HarnessRow[] {
  const live = threads.filter((thread) => thread.archived !== true)
  return tools
    .map((tool): HarnessRow => {
      const used = live.filter((thread) => thread.backend === tool.id)
      const last = used.reduce((newest, thread) => Math.max(newest, thread.updatedAt), 0)
      return {
        id: tool.id,
        name: tool.name ?? tool.id,
        ...(tool.version === undefined ? {} : { version: tool.version }),
        readiness: readinessOf(tool),
        models: tool.models?.filter((model) => model.catalog !== true).length ?? 0,
        threads: used.length,
        ...(last === 0 ? {} : { lastUsed: last }),
      }
    })
    .sort((left, right) => ORDER[left.readiness] - ORDER[right.readiness] || right.threads - left.threads || left.name.localeCompare(right.name))
}

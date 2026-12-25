import { exitIdeMode } from "./ide"
import { setIdeSwarmBoardOpen } from "./ideSwarm"
import { set } from "./store"

/** The rail yard takes the main pane, so the IDE and the swarm board give it up. */
export function showYard(): void {
  exitIdeMode()
  setIdeSwarmBoardOpen(false)
  set({ view: { kind: "yard" }, officeDrawer: false, settings: false })
}

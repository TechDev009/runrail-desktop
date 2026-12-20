import { HostError } from "../host"
import {
  BotDeleteSchema,
  BotDetailSchema,
  BotEnableSchema,
  BotListSchema,
  BotRunListSchema,
  BotRunStatusSchema,
  BotTemplatesSchema,
  parseOr,
  type BotBudget,
  type BotDetail,
  type BotInfo,
  type BotRunStatus,
  type BotTemplate,
  type BotTrigger,
  type SetupRole,
} from "../protocol/schemas"
import { create } from "zustand"
import { projectRpc } from "./engines"

interface BotsStatusState {
  readonly runningByProject: Readonly<Record<string, number>>
  readonly setRunning: (projectId: string, count: number) => void
}

/** Tracks active bot run counts reported by the Bots view so navigation badges stay live. */
export const useBotsStatus = create<BotsStatusState>((set) => ({
  runningByProject: {},
  setRunning: (projectId, count) =>
    set((state) => (state.runningByProject[projectId] === count ? state : { runningByProject: { ...state.runningByProject, [projectId]: count } })),
}))

export interface SaveBotInput {
  readonly id: string
  readonly name: string
  readonly description?: string
  readonly state: "on" | "off"
  readonly trigger: BotTrigger
  readonly role: SetupRole
  readonly where: "worktree" | "checkout"
  readonly readOnly?: true
  readonly budget: BotBudget
}

/** Lists bots visible to a project (this project's bots + global bots). */
export async function listBots(projectId: string, all = false): Promise<readonly BotInfo[]> {
  const parsed = parseOr(BotListSchema, await projectRpc(projectId, "bot.list", all ? { all: true } : {}))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot list response was malformed")
  return parsed.bots
}

/** Reads one bot's manifest and SOUL.md. */
export async function getBot(projectId: string, id: string): Promise<BotDetail> {
  const parsed = parseOr(BotDetailSchema, await projectRpc(projectId, "bot.get", { id }))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot detail response was malformed")
  return parsed
}

/** Lists starter bot templates shipped by the engine. */
export async function listBotTemplates(projectId: string): Promise<readonly BotTemplate[]> {
  const parsed = parseOr(BotTemplatesSchema, await projectRpc(projectId, "bot.templates", {}))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot templates response was malformed")
  return parsed.templates
}

/** Creates or updates a bot manifest and optional SOUL.md. */
export async function saveBot(projectId: string, bot: SaveBotInput, soul?: string): Promise<BotDetail> {
  const params: Record<string, unknown> = { bot, ...(soul === undefined ? {} : { soul }) }
  const parsed = parseOr(BotDetailSchema, await projectRpc(projectId, "bot.save", params))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot save response was malformed")
  return parsed
}

/** Updates only a bot's SOUL.md persona instructions. */
export async function saveBotSoul(projectId: string, id: string, soul: string): Promise<BotDetail> {
  const parsed = parseOr(BotDetailSchema, await projectRpc(projectId, "bot.soul.set", { id, soul }))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot soul response was malformed")
  return parsed
}

/** Turns a bot on or off. */
export async function setBotEnabled(projectId: string, id: string, on: boolean): Promise<BotInfo> {
  const parsed = parseOr(BotEnableSchema, await projectRpc(projectId, "bot.enable", { id, on }))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot enable response was malformed")
  return parsed.bot
}

/** Deletes a bot (stopping any active run first on the engine). */
export async function deleteBot(projectId: string, id: string): Promise<boolean> {
  const parsed = parseOr(BotDeleteSchema, await projectRpc(projectId, "bot.delete", { id }))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot delete response was malformed")
  return parsed.deleted
}

/** Starts a manual bot run with optional prompt input. */
export async function startBotRun(projectId: string, id: string, input?: string): Promise<BotRunStatus> {
  const params: Record<string, unknown> = { id, trigger: "manual", ...(input !== undefined && input.trim().length > 0 ? { input: input.trim() } : {}) }
  const parsed = parseOr(BotRunStatusSchema, await projectRpc(projectId, "bot.run.start", params))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot run start response was malformed")
  return parsed
}

/** Reads the live status of a bot run. */
export async function getBotRunStatus(projectId: string, runId: string): Promise<BotRunStatus> {
  const parsed = parseOr(BotRunStatusSchema, await projectRpc(projectId, "bot.run.status", { runId }))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot run status response was malformed")
  return parsed
}

/** Lists in-memory bot runs on this project's engine. */
export async function listBotRuns(projectId: string): Promise<readonly BotRunStatus[]> {
  const parsed = parseOr(BotRunListSchema, await projectRpc(projectId, "bot.run.list", {}))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot run list response was malformed")
  return parsed.runs
}

/** Stops an active bot run. */
export async function stopBotRun(projectId: string, runId: string): Promise<BotRunStatus> {
  const parsed = parseOr(BotRunStatusSchema, await projectRpc(projectId, "bot.run.stop", { runId }))
  if (parsed === undefined) throw new HostError("CONTROL_INVALID_RESPONSE", "bot run stop response was malformed")
  return parsed
}

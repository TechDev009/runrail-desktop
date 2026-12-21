import { create } from "zustand"
import { getHost, toHostError, type NewPhoneHook, type PhoneCall, type PhoneShare, type PhoneStatus, type TailscaleStatus, type Unsubscribe } from "../host"
import type { Question } from "../protocol/schemas"
import { isQuestion, pendingApprovals, type TimelineItem } from "../thread/reducer"
import { systemRpc } from "./connections"
import { archiveThread, cancel, ensureEngine, renameThread, resolveApproval, send, threadStatus } from "./engines"
import type { ThreadMeta } from "./persist"
import { words } from "./platformWords"
import { createThread, get, projectById, runtimeOf, threadById, toast } from "./store"
import { loadWorkflows, runWorkflow, useWorkflows } from "./workflowRuns"

/**
 * Phone access: what a paired phone may do, run here with the window's own code.
 * A phone lists/creates/renames/archives threads, reads one, sends a message, stops a turn,
 * answers approvals and non-secret questions; nothing else. Calls and their answers are never logged.
 */

export const PHONE_PROTOCOL_VERSION = 3

const MAX_THREADS = 100
const DEFAULT_THREAD_LIMIT = 40
const MAX_ITEMS = 200
const DEFAULT_ITEM_LIMIT = 60
const MAX_TEXT = 20_000
const MAX_TOOL_DETAIL = 24_000
const MAX_TITLE = 120
const MAX_CLIENT_IDS = 256
const MAX_ANSWER_LENGTH = 2_000
const MAX_ANSWERS_PER_QUESTION = 9
const MAX_CHANGES = 100

const recentClientMessages = new Map<string, string>()

function rememberClientMessage(clientMessageId: string, threadId: string): void {
  recentClientMessages.set(clientMessageId, threadId)
  if (recentClientMessages.size > MAX_CLIENT_IDS) {
    const oldest = recentClientMessages.keys().next().value
    if (oldest !== undefined) recentClientMessages.delete(oldest)
  }
}

export class PhoneError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
  }
}

export type PhoneItem =
  | { readonly kind: "user"; readonly key: string; readonly text: string; readonly failed?: true }
  | { readonly kind: "assistant"; readonly key: string; readonly text: string; readonly streaming?: true; readonly clipped?: true }
  | {
      readonly kind: "tool"
      readonly key: string
      readonly title: string
      readonly status: string
      readonly hasOutput?: true
      readonly hasDiff?: true
      readonly additions?: number
      readonly deletions?: number
    }
  | {
      readonly kind: "approval"
      readonly key: string
      readonly approvalId: string
      readonly action: string
      readonly reason?: string
      readonly status: "pending" | "approved" | "rejected"
      readonly question?: true
      readonly questions?: readonly Question[]
      readonly hasSecret?: true
    }
  | { readonly kind: "notice"; readonly key: string; readonly text: string }

function clip(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text
}

function cleanClientMessageId(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return /^[A-Za-z0-9._:-]{1,128}$/.test(trimmed) ? trimmed : undefined
}

function cleanTitle(value: unknown): string {
  if (typeof value !== "string") return ""
  return value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TITLE)
}

/** The conversation as a phone shows it: messages, tool calls by title, approvals, questions, and errors. */
export function phoneItems(items: readonly TimelineItem[]): readonly PhoneItem[] {
  const shown: PhoneItem[] = []
  for (const item of items.slice(-MAX_ITEMS)) {
    switch (item.kind) {
      case "user":
        shown.push({ kind: "user", key: item.key, text: clip(item.text), ...(item.state === "failed" ? { failed: true as const } : {}) })
        break
      case "assistant":
        if (item.text.length > 0) {
          shown.push({
            kind: "assistant",
            key: item.key,
            text: clip(item.text),
            ...(item.streaming ? { streaming: true as const } : {}),
            ...(item.text.length > MAX_TEXT ? { clipped: true as const } : {}),
          })
        }
        break
      case "tool": {
        const hasOutput = (item.output !== undefined && item.output.length > 0) || (item.errorMessage !== undefined && item.errorMessage.length > 0)
        const hasDiff = (item.presentation.edits !== undefined && item.presentation.edits.length > 0) || (item.presentation.content !== undefined && item.presentation.content.length > 0)
        shown.push({
          kind: "tool",
          key: item.key,
          title: item.presentation.title.slice(0, 300),
          status: item.status,
          ...(hasOutput ? { hasOutput: true as const } : {}),
          ...(hasDiff ? { hasDiff: true as const } : {}),
          ...(item.additions === undefined ? {} : { additions: item.additions }),
          ...(item.deletions === undefined ? {} : { deletions: item.deletions }),
        })
        break
      }
      case "approval":
        if (item.withdrawn !== true) {
          const question = isQuestion(item)
          const hasSecret = item.questions?.some((q) => q.secret === true) === true
          shown.push({
            kind: "approval",
            key: item.key,
            approvalId: item.approvalId,
            action: item.action.slice(0, 2_000),
            ...(item.reason === undefined ? {} : { reason: item.reason.slice(0, 2_000) }),
            status: item.status,
            ...(question ? { question: true as const } : {}),
            ...(question && item.questions !== undefined ? { questions: item.questions } : {}),
            ...(hasSecret ? { hasSecret: true as const } : {}),
          })
        }
        break
      case "notice":
        if (item.level === "error") shown.push({ kind: "notice", key: item.key, text: (item.message ?? item.code).slice(0, 2_000) })
        break
      default:
        break
    }
  }
  return shown
}

function summary(thread: ThreadMeta) {
  const runtime = get().runtime[thread.id]
  const project = projectById(thread.projectId)
  return {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    project: project?.name ?? "",
    ...(project?.remote === undefined ? {} : { machine: project.remote.host }),
    status: threadStatus(thread, runtime),
    updatedAt: thread.updatedAt,
  }
}

function threadParam(params: Readonly<Record<string, unknown>>): ThreadMeta {
  const thread = typeof params.threadId === "string" ? threadById(params.threadId) : undefined
  if (thread === undefined || thread.archived === true) throw new PhoneError("PHONE_NO_THREAD", `That thread is not on your ${words().computer} any more.`)
  return thread
}

/** What only a paired phone may call; the host relays them from paired phones alone, and this checks again. */
const PAIRED_METHODS: ReadonlySet<string> = new Set([
  "push.key",
  "push.subscribe",
  "push.unsubscribe",
  "projects",
  "threads",
  "thread",
  "thread.create",
  "thread.rename",
  "thread.archive",
  "thread.changes",
  "item.expand",
  "tool.detail",
  "commands",
  "send",
  "stop",
  "approve",
  "question.answer",
])

function validateAnswers(questions: readonly Question[], rawAnswers: unknown): Readonly<Record<string, readonly string[]>> {
  if (typeof rawAnswers !== "object" || rawAnswers === null || Array.isArray(rawAnswers)) {
    throw new PhoneError("PHONE_BAD_ANSWER", "Provide answers for the questions.")
  }
  const byId = new Map(questions.map((q) => [q.id, q]))
  const validated: Record<string, readonly string[]> = {}
  for (const [id, value] of Object.entries(rawAnswers as Record<string, unknown>)) {
    const question = byId.get(id)
    if (question === undefined) continue
    if (question.secret === true) {
      throw new PhoneError("PHONE_QUESTION_SECRET", `This question asks for a secret. Answer it on your ${words().computer}.`)
    }
    if (!Array.isArray(value)) throw new PhoneError("PHONE_BAD_ANSWER", "Each answer must be a list of values.")
    const cleaned = value
      .filter((entry): entry is string => typeof entry === "string")
      .map((entry) => entry.trim().slice(0, MAX_ANSWER_LENGTH))
      .filter((entry) => entry.length > 0)
      .slice(0, MAX_ANSWERS_PER_QUESTION)
    if (cleaned.length > 0) validated[id] = cleaned
  }
  if (Object.keys(validated).length === 0) throw new PhoneError("PHONE_BAD_ANSWER", "Choose or enter at least one answer.")
  return validated
}

/** Runs one call from paired phone `device`; a refusal is a `PhoneError` the phone shows as it is. */
export async function runPhoneCall(method: string, params: Readonly<Record<string, unknown>>, device: string): Promise<unknown> {
  if (PAIRED_METHODS.has(method) && !device.startsWith("ph-")) throw new PhoneError("PHONE_UNKNOWN_METHOD", "Runrail does not do that from a phone.")
  switch (method) {
    case "push.key": {
      const answer = (await systemRpc("push.vapid").catch(() => undefined)) as { publicKey?: unknown } | undefined
      if (typeof answer?.publicKey !== "string") throw new PhoneError("PHONE_PUSH_UNAVAILABLE", `Runrail on your ${words().computer} cannot send notifications yet. Update it and try again.`)
      return { publicKey: answer.publicKey }
    }
    case "push.subscribe": {
      const { subscription, origin } = params
      if (typeof subscription !== "object" || subscription === null || typeof origin !== "string") throw new PhoneError("PHONE_PUSH_INVALID", "That notification subscription is not valid.")
      await getHost().phoneSetPush(device, { subscription, origin })
      return { subscribed: true }
    }
    case "push.unsubscribe":
      await getHost().phoneSetPush(device, null)
      return { subscribed: false }
    case "projects": {
      const projects = get().projects.map((project) => ({
        id: project.id,
        name: project.name,
        ...(project.remote === undefined ? {} : { machine: project.remote.host }),
      }))
      const prefs = get().prefs
      return {
        protocolVersion: PHONE_PROTOCOL_VERSION,
        projects,
        defaultBackend: prefs.defaultBackend,
        ...(prefs.defaultModel === undefined ? {} : { defaultModel: prefs.defaultModel }),
      }
    }
    case "threads": {
      const allActive = get()
        .threads.filter((thread) => thread.archived !== true)
        .sort((left, right) => right.updatedAt - left.updatedAt)
      const counts = { all: allActive.length, waiting: 0, running: 0, failed: 0 }
      for (const t of allActive) {
        const st = threadStatus(t, get().runtime[t.id])
        if (st === "waiting") counts.waiting += 1
        else if (st === "running") counts.running += 1
        else if (st === "failed") counts.failed += 1
      }
      const statusFilter = typeof params.status === "string" ? params.status : undefined
      const projectFilter = typeof params.projectId === "string" && params.projectId.length > 0 ? params.projectId : undefined
      const queryFilter = typeof params.query === "string" ? params.query.trim().toLowerCase() : ""
      const filtered = allActive.filter((t) => {
        if (projectFilter !== undefined && t.projectId !== projectFilter) return false
        if (statusFilter !== undefined && statusFilter !== "all" && threadStatus(t, get().runtime[t.id]) !== statusFilter) return false
        if (queryFilter.length > 0) {
          const proj = projectById(t.projectId)
          const hay = `${t.title} ${proj?.name ?? ""} ${proj?.remote?.host ?? ""}`.toLowerCase()
          if (!hay.includes(queryFilter)) return false
        }
        return true
      })
      const rawLimit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.floor(params.limit) : DEFAULT_THREAD_LIMIT
      const limit = Math.max(1, Math.min(MAX_THREADS, rawLimit))
      const offset = typeof params.cursor === "string" && /^\d+$/.test(params.cursor) ? Number(params.cursor) : 0
      const slice = filtered.slice(offset, offset + limit)
      const nextCursor = offset + slice.length < filtered.length ? String(offset + slice.length) : undefined
      return {
        protocolVersion: PHONE_PROTOCOL_VERSION,
        threads: slice.map(summary),
        counts,
        ...(nextCursor === undefined ? {} : { nextCursor }),
      }
    }
    case "thread.create": {
      const projectId = typeof params.projectId === "string" ? params.projectId : undefined
      const project = projectId === undefined ? undefined : projectById(projectId)
      if (project === undefined) throw new PhoneError("PHONE_NO_PROJECT", `That project is not on your ${words().computer} any more.`)
      const clientMessageId = cleanClientMessageId(params.clientMessageId)
      if (clientMessageId !== undefined) {
        const existingId = recentClientMessages.get(clientMessageId)
        const existing = existingId === undefined ? undefined : threadById(existingId)
        if (existing !== undefined && existing.archived !== true) {
          return { protocolVersion: PHONE_PROTOCOL_VERSION, thread: summary(existing), deduplicated: true }
        }
      }
      const title = cleanTitle(params.title)
      const model = typeof params.model === "string" && params.model.trim().length > 0 && params.model.trim().length <= 160 ? params.model.trim() : undefined
      const prompt = typeof params.prompt === "string" ? params.prompt.trim() : ""
      if (prompt.length > MAX_TEXT) throw new PhoneError("PHONE_BAD_MESSAGE", "Write a message of up to 20,000 characters.")
      const thread = createThread({
        projectId: project.id,
        ...(title.length === 0 ? {} : { title }),
        ...(model === undefined ? {} : { model }),
        select: false,
      })
      if (clientMessageId !== undefined) rememberClientMessage(clientMessageId, thread.id)
      if (prompt.length > 0) send(thread.id, { text: prompt, trackUsage: true })
      return { protocolVersion: PHONE_PROTOCOL_VERSION, thread: summary(thread) }
    }
    case "thread.rename": {
      const thread = threadParam(params)
      const title = cleanTitle(params.title)
      if (title.length === 0) throw new PhoneError("PHONE_BAD_TITLE", "Enter a thread title.")
      renameThread(thread.id, title)
      return { renamed: true, title }
    }
    case "thread.archive": {
      const thread = typeof params.threadId === "string" ? threadById(params.threadId) : undefined
      if (thread === undefined) throw new PhoneError("PHONE_NO_THREAD", `That thread is not on your ${words().computer} any more.`)
      const archived = params.archived !== false
      await archiveThread(thread.id, archived)
      return { archived }
    }
    case "share.thread": {
      // Someone with the thread's read-only link: what it says, and nothing to act on.
      if (!device.startsWith("sh-")) throw new PhoneError("PHONE_UNKNOWN_METHOD", "Runrail does not do that from a phone.")
      const thread = threadParam(params)
      if (runtimeOf(thread.id).timeline.items.length === 0) await ensureEngine(thread.id).catch(() => undefined)
      const items = phoneItems(runtimeOf(thread.id).timeline.items).map((item) =>
        item.kind === "approval" && item.status === "pending"
          ? { kind: "approval" as const, key: item.key, approvalId: item.approvalId, action: item.action, ...(item.reason === undefined ? {} : { reason: item.reason }), status: item.status, question: true as const }
          : item,
      )
      return { protocolVersion: PHONE_PROTOCOL_VERSION, title: thread.title, status: threadStatus(thread, get().runtime[thread.id]), items }
    }
    case "thread": {
      const thread = threadParam(params)
      // A thread not opened since launch has no conversation here until its engine loads it.
      if (runtimeOf(thread.id).timeline.items.length === 0) await ensureEngine(thread.id).catch(() => undefined)
      const all = runtimeOf(thread.id).timeline.items
      const rawLimit = typeof params.limit === "number" && Number.isFinite(params.limit) ? Math.floor(params.limit) : DEFAULT_ITEM_LIMIT
      const limit = Math.max(1, Math.min(MAX_ITEMS, rawLimit))
      const beforeKey = typeof params.beforeKey === "string" ? params.beforeKey : undefined
      const endIdx = beforeKey === undefined ? all.length : all.findIndex((item) => item.key === beforeKey)
      const sliceEnd = endIdx === -1 ? all.length : endIdx
      const sliceStart = Math.max(0, sliceEnd - limit)
      const windowItems = all.slice(sliceStart, sliceEnd)
      const hasMore = sliceStart > 0
      const nextBeforeKey = hasMore && windowItems.length > 0 ? windowItems[0]!.key : undefined
      return {
        protocolVersion: PHONE_PROTOCOL_VERSION,
        ...summary(thread),
        items: phoneItems(windowItems),
        hasMore,
        ...(nextBeforeKey === undefined ? {} : { nextBeforeKey }),
      }
    }
    case "item.expand": {
      const thread = threadParam(params)
      const key = typeof params.key === "string" ? params.key : undefined
      if (key === undefined) throw new PhoneError("PHONE_BAD_REQUEST", "Missing item key.")
      const found = runtimeOf(thread.id).timeline.items.find((item) => item.key === key && item.kind === "assistant")
      if (found === undefined || found.kind !== "assistant") throw new PhoneError("PHONE_NOT_FOUND", "That message is no longer available.")
      const offset = typeof params.offset === "number" && Number.isFinite(params.offset) ? Math.max(0, Math.floor(params.offset)) : MAX_TEXT
      const chunk = found.text.slice(offset, offset + MAX_TEXT)
      const nextOffset = offset + chunk.length < found.text.length ? offset + chunk.length : undefined
      return { key, text: chunk, totalLength: found.text.length, ...(nextOffset === undefined ? {} : { nextOffset }) }
    }
    case "tool.detail": {
      const thread = threadParam(params)
      const key = typeof params.toolKey === "string" ? params.toolKey : undefined
      if (key === undefined) throw new PhoneError("PHONE_BAD_REQUEST", "Missing tool key.")
      const found = runtimeOf(thread.id).timeline.items.find((item) => item.key === key && item.kind === "tool")
      if (found === undefined || found.kind !== "tool") throw new PhoneError("PHONE_NOT_FOUND", "That tool call is no longer available.")
      const rawOutput = [found.errorMessage, found.output].filter((part): part is string => typeof part === "string" && part.length > 0).join("\n\n")
      const output = rawOutput.length > MAX_TOOL_DETAIL ? `${rawOutput.slice(0, MAX_TOOL_DETAIL)}\n… (truncated)` : rawOutput
      const edits = (found.presentation.edits ?? []).slice(0, 12).map((edit) => ({
        oldText: edit.oldText.slice(0, 4_000),
        newText: edit.newText.slice(0, 4_000),
      }))
      return {
        key,
        title: found.presentation.title.slice(0, 300),
        status: found.status,
        ...(found.presentation.path === undefined ? {} : { path: found.presentation.path }),
        ...(found.presentation.command === undefined ? {} : { command: found.presentation.command.slice(0, 2_000) }),
        ...(output.length === 0 ? {} : { output }),
        ...(edits.length === 0 ? {} : { edits }),
        ...(found.additions === undefined ? {} : { additions: found.additions }),
        ...(found.deletions === undefined ? {} : { deletions: found.deletions }),
      }
    }
    case "thread.changes": {
      const thread = threadParam(params)
      const byPath = new Map<string, { path: string; additions: number; deletions: number; created: boolean }>()
      for (const item of runtimeOf(thread.id).timeline.items) {
        if (item.kind !== "tool") continue
        const path = item.presentation.path
        if (path === undefined || path.length === 0) continue
        const hasChange = (item.additions ?? 0) > 0 || (item.deletions ?? 0) > 0 || item.created === true || item.presentation.kind === "edit" || item.presentation.kind === "write" || item.presentation.kind === "patch"
        if (!hasChange) continue
        const prev = byPath.get(path) ?? { path, additions: 0, deletions: 0, created: false }
        prev.additions += item.additions ?? 0
        prev.deletions += item.deletions ?? 0
        prev.created = prev.created || item.created === true
        byPath.set(path, prev)
      }
      const changes = [...byPath.values()].slice(0, MAX_CHANGES)
      return { protocolVersion: PHONE_PROTOCOL_VERSION, changes }
    }
    case "commands": {
      return {
        commands: [
          { name: "/plan", description: "Plan the approach before editing" },
          { name: "/review", description: "Review changes and look for bugs" },
          { name: "/compact", description: "Compact conversation context" },
          { name: "/status", description: "Summarize current progress" },
          { name: "/test", description: "Run relevant tests and checks" },
        ],
      }
    }
    case "send": {
      const thread = threadParam(params)
      const text = typeof params.text === "string" ? params.text.trim() : ""
      if (text.length === 0 || text.length > MAX_TEXT) throw new PhoneError("PHONE_BAD_MESSAGE", "Write a message of up to 20,000 characters.")
      const clientMessageId = cleanClientMessageId(params.clientMessageId)
      if (clientMessageId !== undefined && recentClientMessages.has(clientMessageId)) {
        return { sent: true, deduplicated: true }
      }
      if (clientMessageId !== undefined) rememberClientMessage(clientMessageId, thread.id)
      send(thread.id, { text, trackUsage: true })
      return { sent: true }
    }
    case "stop": {
      const thread = threadParam(params)
      await cancel(thread.id)
      return { stopped: true }
    }
    case "approve": {
      const thread = threadParam(params)
      const pending = pendingApprovals(runtimeOf(thread.id).timeline).find((item) => item.approvalId === params.approvalId)
      if (pending === undefined) throw new PhoneError("PHONE_NOT_WAITING", "That is no longer waiting for an answer.")
      if (isQuestion(pending)) throw new PhoneError("PHONE_QUESTION", `Use the question form to answer this.`)
      if (typeof params.approved !== "boolean") throw new PhoneError("PHONE_BAD_ANSWER", "Say yes or no.")
      if (!(await resolveApproval(thread.id, pending.approvalId, params.approved))) throw new PhoneError("PHONE_ANSWER_FAILED", "The answer did not go through.")
      return { answered: true }
    }
    case "question.answer": {
      const thread = threadParam(params)
      const pending = pendingApprovals(runtimeOf(thread.id).timeline).find((item) => item.approvalId === params.approvalId)
      if (pending === undefined) throw new PhoneError("PHONE_NOT_WAITING", "That question is no longer waiting for an answer.")
      if (!isQuestion(pending) || pending.questions === undefined) {
        throw new PhoneError("PHONE_BAD_ANSWER", `Answer this question on your ${words().computer}.`)
      }
      if (pending.questions.some((q) => q.secret === true)) {
        throw new PhoneError("PHONE_QUESTION_SECRET", `This question asks for a secret. Answer it on your ${words().computer}.`)
      }
      const answers = validateAnswers(pending.questions, params.answers)
      if (!(await resolveApproval(thread.id, pending.approvalId, true, undefined, undefined, answers))) {
        throw new PhoneError("PHONE_ANSWER_FAILED", "The answer did not go through.")
      }
      return { answered: true }
    }
    case "hook.fire": {
      // A call to a workflow's link; the host names the workflow, not the caller.
      if (!device.startsWith("hk-")) throw new PhoneError("PHONE_UNKNOWN_METHOD", "Runrail does not do that from a phone.")
      const project = typeof params.projectId === "string" ? projectById(params.projectId) : undefined
      // Only a list that was read, or projects that were, can show the workflow is gone; anything
      // less is answered with a retry, so a passing failure never removes the link.
      const unsure = new PhoneError("PHONE_HOOK_UNAVAILABLE", `Runrail on the ${words().computer} could not read its workflows just now. Try again in a minute.`)
      if (project === undefined) {
        if (!get().loaded || get().stateHeld !== undefined) throw unsure
        throw await hookGone(device)
      }
      await loadWorkflows(project.id)
      const listed = useWorkflows.getState().byProject[project.id]
      if (listed?.state !== "ready") throw unsure
      const workflow = listed.workflows.find((item) => item.id === params.workflowId)
      if (workflow === undefined) throw await hookGone(device)
      if (workflow.trigger.kind !== "webhook" || workflow.state !== "on") throw new PhoneError("PHONE_HOOK_OFF", `This workflow is off or no longer starts from its link. Turn it on in Runrail on the ${words().computer}.`)
      const input = typeof params.input === "string" && params.input.length > 0 ? params.input : undefined
      const run = await runWorkflow(project.id, workflow.id, "webhook", undefined, input)
      return { started: true, runId: run.runId }
    }
    default:
      throw new PhoneError("PHONE_UNKNOWN_METHOD", `This phone page is newer or older than Runrail on your ${words().computer}. Reload it.`)
  }
}

/** Removes a link whose workflow is gone for certain; the refusal its caller is answered with. */
async function hookGone(device: string): Promise<PhoneError> {
  // A link that could not be removed now is tried again on its next call.
  await getHost()
    .phoneHookRemove(device)
    .catch(() => undefined)
  return new PhoneError("PHONE_HOOK_GONE", `This workflow is not on the ${words().computer} any more.`)
}

/** Answers paired phones' calls while the app runs, and keeps phone access's state current. */
export function initPhone(): Unsubscribe {
  const host = getHost()
  void loadPhone()
  const watching = watchPhone()
  const answering = host.onPhoneCall((call: PhoneCall) => {
    void runPhoneCall(call.method, call.params, call.device).then(
      (result) => host.phoneAnswer(call.id, true, result ?? null),
      (error: unknown) => {
        const { code, message } = error instanceof PhoneError ? error : toHostError(error)
        return host.phoneAnswer(call.id, false, { code, message })
      },
    )
  })
  return () => {
    watching()
    answering()
  }
}

/** The HTTPS port on the tailnet; 443 is left for whatever else the person serves. */
export const PHONE_HTTPS_PORT = 8443

/** What brings the loopback server to the person's tailnet. */
export function serveCommand(port: number): string {
  return `tailscale serve --bg --https=${String(PHONE_HTTPS_PORT)} http://127.0.0.1:${String(port)}`
}

/**
 * The address a phone opens to pair: the code rides in the fragment, which the browser never sends,
 * and the page drops it from the address once paired.
 */
export function pairingUrl(name: string, code: string): string {
  return `https://${name}:${String(PHONE_HTTPS_PORT)}/#pair=${code}`
}

/** Phone access as Settings shows it, with the person's Tailscale. */
export const usePhone = create<{ readonly status?: PhoneStatus; readonly tailscale?: TailscaleStatus; readonly error?: string }>()(() => ({}))

export function loadTailscale(): Promise<void> {
  return getHost()
    .tailscaleStatus()
    .then(
      (tailscale) => usePhone.setState({ tailscale }),
      () => usePhone.setState({ tailscale: undefined }),
    )
}

/** Shares phone access on the tailnet, which the host asks the person about first, or stops. */
export async function shareOnTailnet(on: boolean): Promise<void> {
  try {
    usePhone.setState({ tailscale: await getHost().tailscaleServe(on), error: undefined })
  } catch (error) {
    const failure = toHostError(error)
    if (failure.code !== "TAILSCALE_DECLINED") usePhone.setState({ error: failure.message })
  }
}

function track(next: Promise<PhoneStatus>): Promise<void> {
  return next.then(
    (status) => usePhone.setState({ status, error: undefined }),
    (error: unknown) => usePhone.setState({ error: toHostError(error).message }),
  )
}

export function loadPhone(): Promise<void> {
  return track(getHost().phoneStatus())
}

export function setPhone(on: boolean): Promise<void> {
  return track(getHost().setPhone(on))
}

export function pairPhone(): Promise<void> {
  return track(getHost().phonePair())
}

export function forgetPhone(id: string): Promise<void> {
  return track(getHost().phoneForget(id))
}

/** Keeps Settings current when a phone pairs. */
export function watchPhone(): Unsubscribe {
  return getHost().onPhoneChanged((status) => usePhone.setState({ status, error: undefined }))
}

/** A link's address on the tailnet, or just its path when this Mac's tailnet name is not known. */
export function shareUrl(share: Pick<PhoneShare, "kind" | "token">, name: string | undefined): string {
  const path = share.kind === "thread" ? `/s/${share.token}` : `/p/${share.token}/`
  return name === undefined ? path : `https://${name}:${String(PHONE_HTTPS_PORT)}${path}`
}

async function copyLink(share: PhoneShare, said: string): Promise<void> {
  await loadPhone()
  if (usePhone.getState().tailscale === undefined) await loadTailscale()
  const url = shareUrl(share, usePhone.getState().tailscale?.name)
  const copied = await Promise.resolve()
    .then(() => navigator.clipboard.writeText(url))
    .then(
    () => true,
    () => false,
  )
  toast("success", copied ? said : `Copy this link: ${url}`)
}

/** Copies a thread's read-only link, making it the first time. */
export async function copyThreadLink(threadId: string): Promise<void> {
  const thread = threadById(threadId)
  if (thread === undefined) return
  try {
    await copyLink(await getHost().phoneShareThread(threadId, thread.title), "Read-only link copied. Anyone on your tailnet with it can read this thread until you revoke it in Settings, General, Phone access.")
  } catch (error) {
    toast("error", toHostError(error).message)
  }
}

/** Publishes a folder the person picks as a read-only page, and copies its link. */
export async function publishPage(): Promise<void> {
  try {
    const share = await getHost().phonePublish()
    if (share !== null) await copyLink(share, "Page published and its link copied. Anyone on your tailnet with it can open it until you unpublish it.")
  } catch (error) {
    usePhone.setState({ error: toHostError(error).message })
  }
}

export function unshare(id: string): Promise<void> {
  return track(getHost().phoneUnshare(id))
}

/** A workflow's webhook address: this Mac's tailnet name, or just the path when it is not known. */
export function hookUrl(token: string, name: string | undefined): string {
  const path = `/hook/${token}`
  return name === undefined ? path : `https://${name}:${String(PHONE_HTTPS_PORT)}${path}`
}

/** Makes a workflow's link, ending its old one; the secret is returned only here, to show once. */
export async function makeHook(projectId: string, workflowId: string): Promise<NewPhoneHook | undefined> {
  try {
    const made = await getHost().phoneHookCreate(projectId, workflowId)
    await loadPhone()
    if (usePhone.getState().tailscale === undefined) await loadTailscale()
    return made
  } catch (error) {
    toast("error", toHostError(error).message)
    return undefined
  }
}

export function removeHook(id: string): Promise<void> {
  return track(getHost().phoneHookRemove(id))
}

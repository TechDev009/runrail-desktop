/**
 * Drives the real desktop app end to end: a debug build started with RUNRAIL_AUTOMATION=1 under
 * an identifier of its own, checked through the automation socket (scripts/automation.ts), then
 * stopped. Exits 1 when a check fails, keeping its temp folder and the app's log.
 *
 *   bun scripts/e2e-native.ts                 no model, and none of your accounts
 *   bun scripts/e2e-native.ts --ide-only      editor, files and diagnostics with fcg and typescript-language-server
 *     --workspace-diagnostics                 include unopened files (fcg 0.14.0 or later)
 *     --gigabyte                              edit and verify a 1 GiB file instead of 1 MiB
 *   bun scripts/e2e-native.ts --model-runs    also a Best of 2 on Claude Code's Haiku: uses your
 *                                             Claude Code login and spends two small turns
 *   bun scripts/e2e-native.ts --setup-run     also a plan, execute, review setup run on Haiku in a
 *                                             scratch repo, with its plan approved here: uses your
 *                                             Claude Code login and up to 12 turns
 *
 * Without a model flag the app runs with a home folder of its own, whose login shell finds bun
 * and git but no coding tool, and with no keys in its environment: it reads no plan usage and
 * fetches no Agent SDK. With one, the app needs your Claude Code, so it keeps your home folder and
 * starts from an empty com.runrail.desktop.e2e data folder; the engine's own files in ~/.runrail
 * are then yours (the setup run uses the scratch repo's own setup, so your setups.json is only
 * read). Your com.runrail.desktop is never used.
 */

import { spawn, spawnSync } from "node:child_process"
import { closeSync, fstatSync, readSync, writeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { basename, join } from "node:path"
import { automation, type Automation, type AutomationAnswer } from "./automation"
import { linuxChecks, prepareLinux } from "./e2e-linux"

const IDENTIFIER = "com.runrail.desktop.e2e"
const FILES = 300
const START_TIMEOUT_MS = 15 * 60_000
const MODEL_RUN_TIMEOUT_MS = 8 * 60_000
const SETUP_RUN_TIMEOUT_MS = 25 * 60_000
const SETUP_NAME = "E2E plan, execute, review"

const modelRuns = process.argv.includes("--model-runs")
const setupRun = process.argv.includes("--setup-run")
const customScreenOnly = process.argv.includes("--custom-screen-only")
const ideOnly = process.argv.includes("--ide-only")
const ownAccounts = modelRuns || setupRun
const root = join(import.meta.dir, "..")
const realHome = homedir()
const tmp = realpathSync(mkdtempSync(join(tmpdir(), "runrail-e2e-")))
const home = ownAccounts ? realHome : join(tmp, "home")
// Where Tauri keeps an identifier's data: ~/Library/Application Support on macOS, the XDG data folder on Linux.
const dataRoot = (base: string): string => (process.platform === "darwin" ? join(base, "Library", "Application Support") : join(base, ".local", "share"))
const appData = join(home === realHome && process.platform !== "darwin" && process.env.XDG_DATA_HOME ? process.env.XDG_DATA_HOME : dataRoot(home), IDENTIFIER)
const project = join(tmp, "e2e-project")
const sibling = join(tmp, "e2e-project-sibling")
const setupProject = join(tmp, "e2e-setup")
const appsParent = join(tmp, "apps")
const newApp = join(appsParent, "e2e-shop")
const log = join(tmp, "app.log")

interface Result {
  readonly name: string
  readonly ok: boolean
  readonly detail: string
}
const results: Result[] = []

function expect(condition: boolean, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

async function check(name: string, run: () => Promise<string>): Promise<boolean> {
  process.stdout.write(`- ${name} ... `)
  try {
    const detail = await run()
    results.push({ name, ok: true, detail })
    console.log("ok")
    return true
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    results.push({ name, ok: false, detail })
    console.log(`FAILED: ${detail}`)
    return false
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** The page browser previews load: one colour, a button, a field, a request, a console line, a click count in its title, and the keys it saw. */
const PREVIEW_PAGE = `<!doctype html><html><head><title>e2e page</title><style>html,body{margin:0;height:100%;background:rgb(200,30,30)}</style></head>
<body><button id="go" onclick="document.title='went'">Go</button> <input id="name" placeholder="Name">
<script>
let clicks = 0
addEventListener("mousedown", () => { document.title = "clicked " + String(++clicks) })
const keys = []
addEventListener("keydown", (event) => { keys.push((event.metaKey ? "mod+" : "") + event.key.toLowerCase()); document.documentElement.dataset.keys = keys.join(",") })
console.error("e2e console line")
fetch("/api/ping").then(() => fetch("/missing"))
</script></body></html>`

function servePreviewPage(): { readonly url: string; readonly stop: () => void } {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const path = new URL(request.url).pathname
      if (path === "/") return new Response(PREVIEW_PAGE, { headers: { "content-type": "text/html; charset=utf-8" } })
      if (path === "/api/ping") return Response.json({ pong: true })
      return new Response("missing", { status: 404 })
    },
  })
  return { url: `http://127.0.0.1:${String(server.port)}/`, stop: () => void server.stop(true) }
}

interface Box {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}
interface PreviewFrame extends Box {
  /** Null where the platform does not say (macOS). */
  readonly visible: boolean | null
}

const near = (a: Box, b: Box): boolean => Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1 && Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1
const boxText = (box: Box): string => `${String(box.x)},${String(box.y)} ${String(box.width)}x${String(box.height)}`
/** X11 under Xvfb: input can be sent to the real window, so the click and key checks run. */
const x11Input = process.platform === "linux" && process.env.DISPLAY !== undefined && process.env.WAYLAND_DISPLAY === undefined && Bun.which("xdotool") !== null

function xdotool(...args: string[]): string {
  const run = spawnSync("xdotool", args, { encoding: "utf8" })
  if (run.status !== 0) throw new Error(`xdotool ${args.join(" ")} failed: ${run.stderr.trim()}`)
  return run.stdout
}

function git(cwd: string, ...args: string[]): string {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" })
  if (run.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${run.stderr.trim()}`)
  return run.stdout
}

/** A repository with FILES committed files, every one of them changed and not yet staged. */
function makeProject(): void {
  mkdirSync(join(project, "src"), { recursive: true })
  mkdirSync(sibling)
  git(project, "init", "-q", "-b", "main")
  git(project, "config", "user.email", "e2e@example.invalid")
  git(project, "config", "user.name", "e2e")
  for (let index = 1; index <= FILES; index += 1) writeFileSync(join(project, "src", `file${String(index)}.ts`), `export const v${String(index)} = ${String(index)}\n`)
  writeFileSync(join(project, "README.md"), "# e2e\n")
  writeFileSync(join(project, ".gitignore"), "private.txt\n")
  git(project, "add", "-A")
  git(project, "commit", "-qm", "init")
  for (let index = 1; index <= FILES; index += 1) writeFileSync(join(project, "src", `file${String(index)}.ts`), `export const v${String(index)} = ${String(index * 2)}\nexport const w${String(index)} = "changed"\n`)
}

/** A small bun project with one tested function, and a setup of its own for the run to use. */
function makeSetupProject(): void {
  mkdirSync(join(setupProject, "src"), { recursive: true })
  mkdirSync(join(setupProject, ".runrail"))
  git(setupProject, "init", "-q", "-b", "main")
  git(setupProject, "config", "user.email", "e2e@example.invalid")
  git(setupProject, "config", "user.name", "e2e")
  writeFileSync(join(setupProject, "package.json"), `${JSON.stringify({ name: "e2e-setup", private: true, scripts: { test: "bun test" } }, null, 2)}\n`)
  writeFileSync(join(setupProject, "src", "math.ts"), "export function add(a: number, b: number): number {\n  return a + b\n}\n")
  writeFileSync(join(setupProject, "src", "math.test.ts"), 'import { expect, test } from "bun:test"\nimport { add } from "./math"\n\ntest("add", () => {\n  expect(add(2, 3)).toBe(5)\n})\n')
  const haiku = { route: "claude-code", model: "haiku" }
  const setup = { id: "e2e-p4", name: SETUP_NAME, roles: { planner: haiku, executor: { ...haiku, access: "auto-edit" }, reviewer: haiku }, rules: { approvePlan: true, reviewRounds: 1, check: "bun test", budget: { maxTurns: 12, maxMinutes: 20 } } }
  writeFileSync(join(setupProject, ".runrail", "setups.json"), `${JSON.stringify({ version: 1, setups: [setup] }, null, 2)}\n`)
  git(setupProject, "add", "-A")
  git(setupProject, "commit", "-qm", "init")
}

/** The environment `tauri dev` and the app get: the variables a build needs, nothing that signs in. */
function appEnvironment(): Record<string, string> {
  const base: Record<string, string> = { RUNRAIL_AUTOMATION: "1" }
  if (ownAccounts) return { ...(process.env as Record<string, string>), ...base }
  // The display and session bus variables let the window open on Linux; the rest come from
  // scripts/linux.ts (WebKitGTK without its sandbox in Docker, the shared Cargo build cache).
  const keep = ["RUNRAIL_FCG_BIN", "PATH", "USER", "LOGNAME", "LANG", "LC_ALL", "TERM", "TMPDIR", "DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "GDK_BACKEND", "GTK_THEME", "WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS", "CARGO_TARGET_DIR", "RUSTFLAGS"]
  const shell = existsSync("/bin/zsh") ? "/bin/zsh" : "/bin/bash"
  const env: Record<string, string> = { ...base, HOME: home, SHELL: shell, CARGO_HOME: process.env.CARGO_HOME ?? join(realHome, ".cargo") }
  if (process.env.RUSTUP_HOME !== undefined || existsSync(join(realHome, ".rustup"))) env.RUSTUP_HOME = process.env.RUSTUP_HOME ?? join(realHome, ".rustup")
  for (const name of keep) if (process.env[name] !== undefined) env[name] = process.env[name]
  // Engines take the login shell's PATH: this home's shell finds bun and git, and no coding tool.
  // Set again in .zshrc and .bash_profile, after /etc/zprofile or /etc/profile has added the system's folders.
  const bin = join(tmp, "bin")
  mkdirSync(dataRoot(home), { recursive: true })
  mkdirSync(bin)
  symlinkSync(process.execPath, join(bin, "bun"))
  const gitPath = Bun.which("git")
  if (gitPath !== null) symlinkSync(gitPath, join(bin, "git"))
  // A starter's first commit needs an author, as on any machine that commits; Nifra's own CLI, when
  // this machine has one, is what the engine finds for Nifra's tools and check.
  writeFileSync(join(home, ".gitconfig"), "[user]\n\tname = e2e\n\temail = e2e@example.invalid\n[commit]\n\tgpgsign = false\n")
  const nifraPath = Bun.which("nifra")
  if (nifraPath !== null) symlinkSync(realpathSync(nifraPath), join(bin, "nifra"))
  const path = `export PATH="${bin}:/usr/bin:/bin:/usr/sbin:/sbin"\n`
  writeFileSync(join(home, ".zshenv"), path)
  writeFileSync(join(home, ".zshrc"), path)
  writeFileSync(join(home, ".bash_profile"), path)
  return env
}

function resetModelProfile(): void {
  const expected = join(process.platform === "darwin" ? dataRoot(realHome) : (process.env.XDG_DATA_HOME ?? dataRoot(realHome)), "com.runrail.desktop.e2e")
  expect(appData === expected, "refusing to reset anything but the e2e data folder")
  rmSync(appData, { recursive: true, force: true })
}

function startApp(): { readonly pid: number; readonly exited: () => boolean } {
  const out = openSync(log, "w")
  const child = spawn("bun", ["run", "tauri", "dev", "--config", JSON.stringify({ identifier: IDENTIFIER })], { cwd: root, env: appEnvironment(), detached: true, stdio: ["ignore", out, out] })
  let exited = false
  child.on("exit", () => {
    exited = true
  })
  expect(child.pid !== undefined, "tauri dev did not start")
  return { pid: child.pid, exited: () => exited }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}

async function stopApp(pid: number): Promise<void> {
  try {
    process.kill(-pid, "SIGTERM")
  } catch {
    return
  }
  for (let waited = 0; waited < 15_000 && groupAlive(pid); waited += 250) await sleep(250)
  if (groupAlive(pid)) process.kill(-pid, "SIGKILL")
}

/** Processes still naming this run's data or temp folder: engines the app should have stopped. */
function leftovers(): string[] {
  const listed = spawnSync("ps", ["-Ao", "pid=,command="], { encoding: "utf8" }).stdout
  return listed.split("\n").filter((line) => line.includes(appData) || line.includes(tmp))
}

async function waitForAutomation(app: { readonly exited: () => boolean }): Promise<Automation> {
  const info = join(appData, "automation.json")
  const deadline = Date.now() + START_TIMEOUT_MS
  while (!existsSync(info)) {
    expect(!app.exited(), `tauri dev exited before the app started; see ${log}`)
    expect(Date.now() < deadline, `the app did not open its automation socket in time; see ${log}`)
    await sleep(500)
  }
  await sleep(500)
  return automation(info)
}

type Page = <T>(source: string, timeoutMs?: number) => Promise<T>

/** Adds `folder` the way a person does: Add project, the folder dialog (answered by the socket), Create. */
async function addThroughDialog(page: Page, client: Automation, folder: string): Promise<readonly string[]> {
  expect((await client.pick(folder)).ok, "the pick was not queued")
  return page<readonly string[]>(`
    button("Add project").click()
    const dialog = await until(() => document.querySelector(".create-project"), 10000, "the create project dialog")
    button("Add", dialog).click()
    await until(() => dialog.innerText.includes(${JSON.stringify(basename(folder))}) && !button("Create project", dialog).disabled, 10000, "the picked folder")
    button("Create project", dialog).click()
    const { useApp } = await import("/src/app/store.ts")
    await until(() => useApp.getState().projects.some((item) => item.path === ${JSON.stringify(folder)}), 10000, "the new project")
    return useApp.getState().projects.map((item) => item.path)`)
}

interface SetupSnapshot {
  readonly state: string
  readonly turns: number
  readonly steps: readonly { readonly kind: string; readonly title: string; readonly status: string; readonly note?: string }[]
  readonly approvedPlan?: readonly string[]
  readonly toolAnswers: readonly string[]
  readonly worktree?: string
}

/**
 * A real setup run: the project's own setup started from the Agents view on a small task, its
 * plan approved on the approval card, then watched until it ends. A command the executor asks for
 * is allowed only when it is the tests. The socket answers within two minutes, so the run is
 * polled in short steps.
 */
async function runSetup(page: Page, client: Automation): Promise<string> {
  const projects = await addThroughDialog(page, client, setupProject)
  expect(projects.includes(setupProject), "the setup project was not added")
  const task = "Add a subtract(a, b) function to src/math.ts next to add, and a test for it in src/math.test.ts. Keep the change small. The setup runs the tests after each step, so do not run commands yourself."
  const runId = await page<string>(`
    const { useApp } = await import("/src/app/store.ts")
    const { useSetups } = await import("/src/app/setups.ts")
    const project = useApp.getState().projects.find((item) => item.path === ${JSON.stringify(setupProject)})
    ;[...document.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") || node.innerText.trim()).startsWith("Agents")).click()
    const list = await until(() => document.querySelector("main.agents .agents-list"), 15000, "the Agents view")
    const select = list.querySelector(".agents-project-select")
    if (select) {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(select, project.id)
      select.dispatchEvent(new Event("change", { bubbles: true }))
    }
    const item = await until(() => [...list.querySelectorAll(".agents-item")].find((node) => node.innerText.includes(${JSON.stringify(SETUP_NAME)})), 30000, "the project's setup")
    item.click()
    const launch = await until(() => document.querySelector(".agents-launch"), 10000, "the run launcher")
    const input = launch.querySelector("textarea")
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, ${JSON.stringify(task)})
    input.dispatchEvent(new Event("input", { bubbles: true }))
    ;[...launch.querySelectorAll("button")].find((node) => node.innerText.includes("New worktree")).click()
    const start = await until(() => [...launch.querySelectorAll("button")].find((node) => node.innerText.trim().startsWith("Start in") && !node.disabled), 10000, "the start button")
    const before = new Set(Object.keys(useSetups.getState().runs))
    start.click()
    return await until(() => Object.keys(useSetups.getState().runs).find((id) => !before.has(id)), 30000, "the new run")`)
  const deadline = Date.now() + SETUP_RUN_TIMEOUT_MS
  let snapshot: SetupSnapshot | undefined
  for (;;) {
    snapshot = await page<SetupSnapshot>(`
      const { useApp, runtimeOf } = await import("/src/app/store.ts")
      const { useSetups } = await import("/src/app/setups.ts")
      const { resolveApproval } = await import("/src/app/engines.ts")
      window.__e2eSetup ??= { toolAnswers: [] }
      const memo = window.__e2eSetup
      const run = useSetups.getState().runs[${JSON.stringify(runId)}]?.run
      if (!run) throw new Error("the run is gone")
      const card = document.querySelector(".agents-approval")
      if (card && memo.approvedPlan === undefined) {
        memo.approvedPlan = [...card.querySelectorAll(".agents-approval-steps input")].map((node) => node.value)
        const approve = [...card.querySelectorAll("button")].find((node) => node.innerText.trim() === "Approve")
        await until(() => !approve.disabled, 10000, "the Approve button")
        approve.click()
      }
      const threads = useApp.getState().threads.filter((thread) => thread.projectId === useApp.getState().projects.find((item) => item.path === ${JSON.stringify(setupProject)})?.id)
      for (const thread of threads) {
        for (const item of runtimeOf(thread.id)?.timeline.items ?? []) {
          if (item.kind !== "approval" || item.status !== "pending" || memo[item.approvalId]) continue
          memo[item.approvalId] = true
          const what = JSON.stringify(item).slice(0, 400)
          const allowed = /bun test/.test(what)
          memo.toolAnswers.push((allowed ? "allowed: " : "denied: ") + (item.action || "").slice(0, 80))
          await resolveApproval(thread.id, item.approvalId, allowed, allowed ? undefined : "The setup runs the tests; do not run other commands.")
        }
      }
      const worktree = threads.find((thread) => thread.worktree)?.worktree?.path
      return { state: run.state, turns: run.turns, steps: run.steps.map((step) => ({ kind: step.kind, title: step.title, status: step.status, ...(step.note ? { note: step.note } : {}) })), approvedPlan: memo.approvedPlan, toolAnswers: memo.toolAnswers, worktree }`)
    if (["succeeded", "failed", "stopped"].includes(snapshot.state)) break
    expect(Date.now() < deadline, `the run did not end in time; it is ${snapshot.state} after ${String(snapshot.turns)} turns`)
    await sleep(3000)
  }
  const steps = snapshot.steps.map((step) => `${step.kind}:${step.status}`).join(", ")
  expect(snapshot.state === "succeeded", `the run ended ${snapshot.state} (${steps}; ${snapshot.steps.map((step) => step.note ?? "").filter(Boolean).join(" | ")})`)
  expect(snapshot.approvedPlan !== undefined && snapshot.approvedPlan.length > 0, "the plan never reached the approval card")
  for (const kind of ["plan", "approve", "step", "check", "review"]) expect(snapshot.steps.some((step) => step.kind === kind && step.status === "done"), `no ${kind} step finished (${steps})`)
  expect(snapshot.worktree !== undefined, "the run's worktree is unknown")
  const worktree = snapshot.worktree
  expect(/export function subtract/.test(readFileSync(join(worktree, "src", "math.ts"), "utf8")), "src/math.ts has no subtract")
  expect(/subtract/.test(readFileSync(join(worktree, "src", "math.test.ts"), "utf8")), "src/math.test.ts does not test subtract")
  const tests = spawnSync(process.execPath, ["test"], { cwd: worktree, encoding: "utf8" })
  expect(tests.status === 0, `bun test fails in the worktree: ${(tests.stderr || tests.stdout).slice(-300)}`)
  const checkout = readFileSync(join(setupProject, "src", "math.ts"), "utf8")
  expect(!checkout.includes("subtract"), "the run changed the project checkout instead of its worktree")
  return `plan (${snapshot.approvedPlan.join(" / ")}) approved; ${String(snapshot.turns)} turns; steps ${steps}; ${snapshot.toolAnswers.length === 0 ? "no command asked for" : snapshot.toolAnswers.join(" | ")}; bun test passes in the worktree; checkout untouched`
}

const HELPERS = `
window.__e2e ??= (() => {
  const errors = []
  const original = console.error
  console.error = (...args) => { errors.push(args.map(String).join(" ").slice(0, 300)); original(...args) }
  window.addEventListener("error", (event) => errors.push("error: " + String(event.message).slice(0, 300)))
  window.addEventListener("unhandledrejection", (event) => errors.push("rejection: " + String(event.reason && (event.reason.message || event.reason)).slice(0, 300)))
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  return {
    errors,
    wait,
    frame: (ms) => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, ms))),
    button: (label, scope = document) => [...scope.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") || node.innerText.trim()) === label),
    until: async (test, ms = 15000, what = "condition") => {
      const end = Date.now() + ms
      for (;;) {
        const value = await test()
        if (value) return value
        if (Date.now() > end) throw new Error("timed out waiting for " + what)
        await wait(200)
      }
    },
    invoke: async (command, args) => { try { return { ok: await window.__TAURI_INTERNALS__.invoke(command, args) } } catch (error) { return { code: error && error.code, message: String((error && error.message) || error) } } },
  }
})()
const { errors, wait, frame, button, until, invoke } = window.__e2e
`

async function filePreviewCheck(page: Page, client: Automation): Promise<void> {
  await check("a design outside the project needs one-time consent and renders in the browser", async () => {
    const path = join(sibling, "my design.html")
    writeFileSync(path, '<!doctype html><h1>Design</h1><script>document.title = document.querySelector("h1").textContent + " rendered"</script>')
    for (const answer of ["decline", "accept"] as const) expect((await client.dialog(answer)).ok, "could not queue consent")
    const result = await page<boolean>(`
      const { useApp, createThread, set, runtimeOf, patchRuntime } = await import("/src/app/store.ts")
      const { applyFrames } = await import("/src/thread/reducer.ts")
      const { panelOf, activeTab, closePanelTab } = await import("/src/app/panels.ts")
      const { usePreviews } = await import("/src/app/previews.ts")
      const project = useApp.getState().projects.find((item) => item.path === ${JSON.stringify(project)})
      set({ view: { kind: "thread" }, settings: false })
      const thread = createThread({ projectId: project.id, backend: "native", title: "e2e design" })
      await until(() => runtimeOf(thread.id).engine === "ready", 60000, "the thread's engine")
      const text = ${JSON.stringify(`[Preview my design](file://${encodeURI(path)})`)}
      const frames = ["turn.started", "assistant.message", "turn.completed"].map((type, index) => ({ kind: "event", data: { version: 1, sessionId: "e2e-design", seq: 900000 + index, at: Date.now(), type, turnId: "e2e-design", ...(type === "assistant.message" ? { text } : {}) } }))
      patchRuntime(thread.id, { timeline: applyFrames(runtimeOf(thread.id).timeline, frames) })
      const link = await until(() => [...document.querySelectorAll(".file-link")].find((a) => a.textContent === "Preview my design"), 10000, "the design link")
      const cancelled = await invoke("preview_file", { tab: "cancelled", workspace: project.path, path: ${JSON.stringify(path)} })
      if (cancelled.ok !== null) throw new Error("the host did not cancel the preview")
      if (activeTab(panelOf(thread.id))?.kind === "browser") throw new Error("declined preview opened")
      link.click()
      const tab = await until(() => activeTab(panelOf(thread.id))?.kind === "browser" && activeTab(panelOf(thread.id)), 10000, "the preview tab")
      if (tab?.kind !== "browser") throw new Error("approved preview did not open")
      await until(() => usePreviews.getState()[tab.id]?.title === "Design rendered", 15000, "the design in the native browser")
      closePanelTab(thread.id, tab.id)
      return (await invoke("workspace_inspect", { path: ${JSON.stringify(sibling)} })).code === "WORKSPACE_NOT_APPROVED"
    `)
    expect(result, "previewing a file granted access to the folder")
    return "cancel left the tab alone, allow rendered the page, the folder stayed private"
  })
}

async function ideChecks(page: Page): Promise<void> {
  writeFileSync(join(project, "index.html"), "<main></main>")
  const setup = `
    const { useApp, createThread, runtimeOf, set } = await import("/src/app/store.ts")
    const { enterIdeMode, openIdeBottomTab, openIdeFile, setIdeSplitTab, useIde } = await import("/src/app/ide.ts")
    const project = useApp.getState().projects.find((item) => item.path === ${JSON.stringify(project)})
    set({ view: { kind: "thread" }, settings: false })
    const thread = useApp.getState().threads.find(item => item.projectId === project.id && item.title === "IDE test")
      ?? createThread({ projectId: project.id, backend: "native", title: "IDE test" })
    const editor = (index = 0) => document.querySelectorAll(".ide-cm-host .cm-content")[index]?.cmTile?.root?.view
    const replace = (view, insert) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert } })
    const typeError = async (view) => {
      view.focus()
      view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } })
      document.execCommand("insertText", false, "export const test: number = 'wrong'")
      await until(() => view.state.doc.toString().includes("'wrong'"), 3000, "text entered in the editor")
    }
    const underline = async (view) => {
      const mark = await until(() => view.dom.querySelector(".cm-diag-error"), 10000, "the inline TypeScript error")
      const style = getComputedStyle(mark)
      const red = document.createElement("span")
      red.style.color = "var(--red)"
      document.body.append(red)
      const expected = getComputedStyle(red).color
      red.remove()
      if (!mark.getBoundingClientRect().width || !style.textDecorationLine.includes("underline") || style.textDecorationStyle !== "wavy" || style.textDecorationColor !== expected) {
        throw new Error("Missing red wavy underline: " + [style.textDecorationLine, style.textDecorationStyle, style.textDecorationColor].join(" / "))
      }
    }
  `
  await check("Files beside chat shows a TypeScript underline before saving", async () => {
    await page(setup + `
      await until(() => runtimeOf(thread.id).engine === "ready", 60000, "the thread's engine")
      const { previewWorkspaceFile } = await import("/src/app/filePreview.ts")
      previewWorkspaceFile(project.path, "src/file2.ts", { threadId: thread.id })
      const edit = await until(() => document.querySelector('[aria-label="Edit file"]'), 10000, "the Edit file button")
      edit.click()
      const view = await until(() => document.querySelector(".file-editor-body .cm-content")?.cmTile?.root?.view, 5000, "Files editor")
      await typeError(view)
      await underline(view)
      replace(view, "export const test: number = 1")
      await until(() => !view.dom.querySelector(".cm-diag-error"), 5000, "the correction in Files")
      return true
    `)
    return "an unsaved type mismatch is underlined and clears after correction"
  })
  if (process.argv.includes("--workspace-diagnostics")) {
    await check("project diagnostics include unopened files and follow external edits", async () => {
      const path = join(project, "src", "unopened.ts")
      writeFileSync(path, "export const value: number = 'broken'")
      await page(setup + `
        enterIdeMode({ threadId: thread.id })
        openIdeBottomTab("problems")
        const row = await until(() => [...document.querySelectorAll(".ide-bottom-loc")].find(el => el.textContent.includes("unopened.ts")), 60000, "unopened TypeScript error")
        if (useIde.getState().openTabs.some(tab => tab.path === "src/unopened.ts")) throw new Error("File already open")
        row.closest("button").click()
        await until(() => editor()?.state.doc.toString().includes("broken"), 10000, "open project problem")
        return true
      `, 120_000)
      writeFileSync(path, "export const value: number = 1")
      await page(`
        await until(() => ![...document.querySelectorAll(".ide-bottom-loc")].some(el => el.textContent.includes("unopened.ts")), 20000, "external correction")
        return true
      `)
      return "unopened error, navigation, and external correction"
    })
  }
  await check("FCG reports and clears live TypeScript errors in both IDE panes", async () => {
    await page(setup + `
      enterIdeMode({ threadId: thread.id, path: "src/file1.ts" })
      openIdeBottomTab("problems")
      const view = await until(() => editor()?.state.doc.toString().includes("export const v1 =") && editor(), 10000, "the TypeScript editor")
      await typeError(view)
      try {
        await underline(view)
        await until(() => document.querySelector(".ide-sb-err") && document.querySelector(".cm-diag-error") && document.querySelector(".ide-bottom-msg")?.textContent.includes("assignable"), 10000, "the type error in the editor and Problems")
      } catch (cause) {
        throw new Error(String(cause) + " - " + document.querySelector(".ide-bottom-list")?.textContent + " - " + editor()?.state.doc.toString())
      }
      const { getHost } = await import("/src/host/index.ts")
      const host = getHost()
      const diagnostics = host.fcgLspDiagnostics
      let delayed = false
      host.fcgLspDiagnostics = async (request) => {
        if (delayed) return diagnostics(request)
        delayed = true
        await new Promise((resolve) => setTimeout(resolve, 1850))
        return [{ path: request.path, line: 1, col: 1, end_line: 1, end_col: 2, severity: "error", message: "Stale cached result" }]
      }
      try {
        replace(view, "export const test: number = 1")
        const { useProjectDiagnostics } = await import("/src/app/workspaceDiagnostics.ts")
        await until(() => {
          const state = useProjectDiagnostics.getState()
          if (!state.connection) return delayed && !document.querySelector(".cm-diag-error") && document.querySelector(".ide-sb-clean")
          const row = state.rows.get("src/file1.ts")
          return row?.status === "ready" && row.diagnostics.length === 0 && !document.querySelector(".cm-diag-error")
        }, 20000, "cleared diagnostics after a correction")
      } finally {
        host.fcgLspDiagnostics = diagnostics
      }
      const key = useIde.getState().activeTabKey
      openIdeFile(thread.id, "src/file2.ts")
      setIdeSplitTab(key)
      const split = await until(() => editor(1), 10000, "the split editor")
      replace(split, "export const test: number = ;")
      await underline(split)
      await until(() => [...document.querySelectorAll(".ide-bottom-loc")].some((loc) => loc.textContent.includes("file1.ts")), 10000, "the split file in Problems")
      replace(split, "export const test: number = 1")
      setIdeSplitTab(undefined)
      return true
    `)
    return "type errors, corrections and split-pane syntax errors"
  })
  await check("Missing language servers are visible and local syntax checks still work", async () => {
    await page(setup + `
      const { getHost } = await import("/src/host/index.ts")
      const host = getHost()
      const diagnostics = host.fcgLspDiagnostics
      host.fcgLspDiagnostics = async () => { throw new Error("Missing HTML language server") }
      try {
        enterIdeMode({ threadId: thread.id, path: "index.html" })
        openIdeBottomTab("problems")
        const html = await until(() => editor()?.state.doc.toString() === "<main></main>" && editor(), 10000, "the HTML editor")
      const htmlProblem = () => [...document.querySelectorAll(".ide-bottom-loc")].some((loc) => loc.textContent.includes("index.html:"))
        replace(html, "<main></div>")
      await until(() => html.dom.querySelector(".cm-diag-error") && htmlProblem(), 5000, "a mismatched closing tag")
        replace(html, "<main></main>")
      await until(() => !html.dom.querySelector(".cm-diag-error") && !htmlProblem() && /Missing HTML language server|Missing language server for this file/.test(document.querySelector(".ide-bottom-list")?.textContent ?? "") && !document.querySelector(".ide-sb-clean"), 20000, "fixed HTML with a language server warning")
      } finally {
        host.fcgLspDiagnostics = diagnostics
      }
      return true
    `)
    return "HTML corrections clear local errors and keep the warning"
  })
  await check("HTML preview isolates unsaved markup and preserves the editor", async () => {
    await page(setup + `
      setIdeSplitTab(undefined)
      enterIdeMode({ threadId: thread.id, path: "index.html" })
      const view = await until(() => editor()?.state.doc.toString().includes("<main>") && editor(), 10000, "the HTML editor")
      const markup = "<style>main{color:red}</style><main>Unsaved HTML</main>"
      replace(view, markup)
      const mode = (name) => [...document.querySelectorAll(".ide-buffer-bar .segment")].find((node) => node.textContent.trim() === name)
      mode("Preview").click()
      const preview = await until(() => document.querySelector('iframe[title="HTML preview"]'), 3000, "the HTML preview")
      if (preview.getAttribute("sandbox") !== "" || !preview.srcdoc.includes("default-src 'none'") || !preview.srcdoc.endsWith(markup)) throw new Error("Incomplete or unisolated preview")
      if (!view.dom.closest("[hidden]") || !preview.clientHeight) throw new Error("Expected only the preview to be visible")
      mode("Code").click()
      await until(() => editor() === view && view.dom.clientHeight > 0 && view.state.doc.toString() === markup, 3000, "the HTML editor with its edits")
      return true
    `)
    return "Code and sandboxed Preview use the same document"
  })
  await check("Markdown preview shows unsaved edits and preserves the editor", async () => {
    await page(setup + `
      setIdeSplitTab(undefined)
      enterIdeMode({ threadId: thread.id, path: "README.md" })
      const view = await until(() => editor()?.state.doc.toString().startsWith("# e2e") && editor(), 10000, "the Markdown editor")
      replace(view, "# Unsaved heading\\n\\n**Bold**")
      const mode = (name) => [...document.querySelectorAll(".ide-buffer-bar .segment")].find((node) => node.textContent.trim() === name)
      mode("Preview").click()
      await until(() => document.querySelector(".ide-buffer .markdown h1")?.textContent === "Unsaved heading" && document.querySelector(".ide-buffer .markdown strong"), 3000, "rendered Markdown")
      mode("Code").click()
      await until(() => editor() === view && view.dom.clientHeight > 0 && view.state.doc.toString().includes("**Bold**"), 3000, "the original editor")
      return true
    `)
    return "Code and Preview use the same document"
  })
  await check("IDE tree creates, renames and moves a file without losing its tab", async () => {
    await page(setup + `
      const { setLayout } = await import("/src/app/store.ts")
      setLayout({ sidebarOpen: true })
      const filesTab = await until(() => document.querySelector('.ide-strip-btn[title="Files"]'), 5000, "Files tab")
      filesTab.click()
      const row = (path) => [...document.querySelectorAll(".ide-tree-row")].find(el => el.title === path)
      const submitName = async (name) => {
        const field = await until(() => document.querySelector("#ide-filename"), 3000, "the filename field")
        field.focus()
        field.select()
        document.execCommand("insertText", false, name)
        await wait(100)
        document.querySelector('.ide-file-form [aria-label="Apply"]').click()
        await until(() => !document.querySelector("#ide-filename"), 5000, "file operation")
      }
      const create = await until(() => document.querySelector('[aria-label="New folder"]'), 3000, "new folder")
      create.click()
      await submitName("drafts")
      await until(() => row("drafts"), 5000, "new folder in tree")
      document.querySelector('[aria-label="New file"]').click()
      await submitName("a.txt")
      const source = await until(() => row("a.txt"), 5000, "new file in tree")
      source.dispatchEvent(new KeyboardEvent("keydown", {key: "F2", bubbles: true}))
      await submitName("b.txt")
      await until(() => row("b.txt"), 5000, "renamed file")
      document.querySelector(".ide-file-tree").scrollTop = 0
      const topFolder = await until(() => row("src"), 3000, "source folder")
      if (topFolder.getAttribute("aria-expanded") === "true") topFolder.click()
      await until(() => row("drafts") && row("b.txt"), 5000, "visible drag targets")
      const transfer = new DataTransfer()
      const sendDrag = (el, name) => el.dispatchEvent(new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: transfer }))
      sendDrag(row("b.txt"), "dragstart")
      await wait(100)
      sendDrag(row("drafts"), "dragover")
      await wait(100)
      sendDrag(row("drafts"), "drop")
      await until(() => row("drafts/b.txt") && useIde.getState().openTabs.some(tab => tab.path === "drafts/b.txt"), 5000, "moved file and tab")
      row("drafts/b.txt").dispatchEvent(new KeyboardEvent("keydown", {key: "Delete", bubbles: true}))
      const cancelTrash = await until(() => document.querySelector('[role="dialog"]')?.textContent.includes("Move to Trash") && button("Cancel"), 3000, "trash confirmation")
      cancelTrash.click()
      return true
    `)
    expect(existsSync(join(project, "drafts/b.txt")), "Move failed or cancel deleted the file")
    return "new folder, new file, F2, drag and drop, cancel trash"
  })
  await check("IDE previews and replaces saved text across unopened files", async () => {
    writeFileSync(join(project, "drafts/b.txt"), "☀ ideNeedle ideNeedle")
    writeFileSync(join(project, "more.txt"), "IDENEEDLE")
    await page(setup + `
      document.querySelector('.ide-strip-btn[title="Search and replace"]').click()
      const findInput = await until(() => document.querySelector('[aria-label="Find in files"]'), 3000, "find field")
      findInput.focus()
      document.execCommand("insertText", false, "ideNeedle")
      await until(() => document.querySelectorAll(".ide-find-hit").length === 3, 5000, "three matches")
      document.querySelector('[aria-label="Replace with"]').focus()
      document.execCommand("insertText", false, "done")
      await until(() => document.querySelectorAll(".ide-find-hit ins").length === 3, 3000, "replacement preview")
      button("Replace all").click()
      const prompt = await until(() => document.querySelector('[role="dialog"]'), 3000, "replacement confirmation")
      button("Replace all", prompt).click()
      await until(() => document.querySelector('.ide-tab-panel [role="status"]')?.textContent.includes("0 matches"), 8000, "refreshed search")
      return true
    `)
    expect(readFileSync(join(project, "drafts/b.txt"), "utf8") === "☀ done done" && readFileSync(join(project, "more.txt"), "utf8") === "done", "Unexpected replacements")
    return "three literal matches across two files"
  })
  await check("IDE keymap changes take effect in the open editor", async () => {
    writeFileSync(join(project, "keys.txt"), "hello hello")
    await page(setup + `
      const { setIdeKeymap, useIdeKeymap } = await import("/src/app/ideKeymap.ts")
      openIdeFile(thread.id, "keys.txt")
      const view = await until(() => editor()?.state.doc.toString() === "hello hello" && editor(), 5000, "keymap fixture")
      const original = useIdeKeymap.getState().preset
      const pressD = () => {
        view.focus()
        const mac = /Mac/.test(navigator.platform)
        view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", {key:"d", code:"KeyD", keyCode:68, ctrlKey:!mac, metaKey:mac, bubbles:true, cancelable:true}))
      }
      try {
        setIdeKeymap("intellij")
        pressD()
        if (view.state.doc.lines !== 2) throw new Error("IntelliJ duplicate line failed")
        setIdeKeymap("eclipse")
        pressD()
        if (view.state.doc.toString() !== "hello hello") throw new Error("Eclipse delete line failed")
        view.dispatch({selection:{anchor:0, head:5}})
        setIdeKeymap("vscode")
        pressD()
        if (view.state.selection.ranges.length !== 2 || editor() !== view) throw new Error("VS Code select next occurrence failed")
      } finally {
        setIdeKeymap(original)
      }
      return true
    `)
    return "duplicate, delete and select next occurrence without remounting"
  })
  await check("paged editing preserves bytes beyond the editor window", async () => {
    const path = join(project, "paged.txt")
    const mib = process.argv.includes("--gigabyte") ? 1024 : 1
    const block = Buffer.from(("a".repeat(127) + "\n").repeat(8192))
    const fd = openSync(path, "w")
    try {
      for (let i = 0; i < mib; i++) expect(writeSync(fd, block) === block.length, "short fixture write")
      writeSync(fd, Buffer.from("last line"))
    } finally {
      closeSync(fd)
    }
    const started = Date.now()
    await page(setup + `
      openIdeFile(thread.id, "paged.txt")
      await until(() => document.querySelector(".ide-paged") && editor()?.state.doc.length === 131072, 15000, "first bounded page")
      const entire = document.querySelector('[aria-label="Find in entire file"]')
      entire.focus()
      document.execCommand("insertText", false, "last line")
      await wait(100)
      document.querySelector(".ide-find-next").click()
      await until(() => editor()?.state.selection.main.to === 9 && editor().state.doc.toString() === "last line", 30000, "whole file search")
      document.querySelector('[aria-label="First page"]').click()
      await until(() => editor()?.state.doc.length === 131072, 5000, "first page after search")
      document.querySelector('[aria-label="Last page"]').click()
      const last = await until(() => editor()?.state.doc.toString() === "last line" && editor(), 5000, "last page")
      replace(last, "edited end")
      await until(() => document.querySelector('[aria-label="Previous page"]').disabled, 3000, "locked navigation")
      openIdeFile(thread.id, "keys.txt")
      await until(() => !document.querySelector(".ide-paged"), 3000, "another tab")
      openIdeFile(thread.id, "paged.txt")
      await until(() => editor()?.state.doc.toString() === "edited end", 5000, "restored page draft")
      button("Save page").click()
      await until(() => !document.querySelector('[aria-label="Previous page"]')?.disabled && !useIde.getState().openTabs.find(t => t.path === "paged.txt")?.dirty, 60000, "completed save")
      document.querySelector('[aria-label="First page"]').click()
      await until(() => editor()?.state.doc.length === 131072, 5000, "return to first page")
      return true
    `)
    const checkFd = openSync(path, "r")
    try {
      expect(fstatSync(checkFd).size === mib * block.length + 10, "wrong file size after editing")
      const bytes = Buffer.alloc(block.length)
      for (let i = 0; i < mib; i++) {
        expect(readSync(checkFd, bytes, 0, bytes.length, null) === bytes.length && bytes.equals(block), "unchanged prefix was damaged")
      }
      expect(readSync(checkFd, bytes, 0, 10, null) === 10 && bytes.toString("utf8", 0, 10) === "edited end", "missing page edit")
    } finally {
      closeSync(checkFd)
    }
    return `${mib} MiB edited and verified in ${Date.now() - started} ms`
  })
  await check("IDE navigation and split sessions restore positions from storage", async () => {
    const rows = Array.from({length: 500}, (_, i) => "line number " + (i + 1)).join("\n")
    writeFileSync(join(project, "first.txt"), rows)
    writeFileSync(join(project, "second.txt"), rows)
    await page(setup + `
      const ideState = await import("/src/app/ide.ts")
      const sessions = await import("/src/app/ideSessions.ts")
      enterIdeMode({ threadId: thread.id })
      const goto = (name, n) => openIdeFile(thread.id, name, n)
      const lineAt = (v) => v?.state.doc.lineAt(v.state.selection.main.head).number
      goto("first.txt", 80)
      const primary = await until(() => lineAt(editor()) === 80 && editor(), 6000, "line 80")
      primary.dispatch({ selection: { anchor: primary.state.doc.line(80).from + 5 } })
      primary.scrollDOM.scrollTop = 1620
      await wait(250)
      goto("second.txt", 130)
      await until(() => lineAt(editor()) === 130, 6000, "line 130")
      document.querySelector('[aria-label="Go back"]').click()
      await until(() => lineAt(editor()) === 80 && editor().state.selection.main.head === editor().state.doc.line(80).from + 5, 6000, "back with column")
      document.querySelector('[aria-label="Go forward"]').click()
      await until(() => lineAt(editor()) === 130, 6000, "forward to line 130")
      const first = document.querySelector('.ide-tab[title="first.txt"]')
      const second = document.querySelector('.ide-tab[title="second.txt"]')
      const drag = async (source, selector, bottom) => {
        const dataTransfer = new DataTransfer()
        const send = (el, type, point) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, ...point }))
        send(source, "dragstart")
        const target = await until(() => source.classList.contains("is-dragging") && document.querySelector(selector), 3000, "drop target")
        const rect = target.getBoundingClientRect()
        const point = bottom ? { clientX: rect.left + rect.width / 2, clientY: rect.bottom - 2 } : { clientX: rect.left + 2, clientY: rect.top + rect.height / 2 }
        send(target, "dragover", point)
        await until(() => bottom ? target.querySelector('[data-edge="bottom"]') : target.dataset.insert === "before", 3000, "drop indicator")
        send(target, "drop", point)
        send(source, "dragend")
      }
      await drag(second, '.ide-tab[title="first.txt"]', false)
      await until(() => second.nextElementSibling === first, 3000, "reordered tabs")
      await drag(first, ".ide-drop-surface", true)
      await until(() => lineAt(editor(1)) === 80 && lineAt(editor()) === 130, 6000, "both restored views")
      const separator = document.querySelector(".ide-split-divider")
      separator.dispatchEvent(new KeyboardEvent("keydown", {key:"ArrowDown", bubbles:true}))
      await until(() => separator.getAttribute("aria-valuenow") === "55", 3000, "divider keyboard resize")
      await wait(350)
      editor(1).scrollDOM.scrollTop = 1600
      await wait(500)
      sessions.flushIdeSession()
      const savedScroll = sessions.editorPosition(useIde.getState().openTabs.find(tab => tab.path === "first.txt"))?.top
      if (savedScroll === undefined || Math.abs(savedScroll - 1600) >= 5) throw new Error("Saved " + savedScroll + " with DOM scroll at " + editor(1).scrollDOM.scrollTop)
      ideState.exitIdeMode()
      await until(() => !document.querySelector(".ide-editor-main"), 5000, "leaving the IDE")
      ideState.resetIdeStateForTest()
      return true
    `)
    writeFileSync(join(project, "second.txt"), "shorter file")
    await page(setup + `
      enterIdeMode({ threadId: thread.id })
      const divider = await until(() => document.querySelector(".ide-split-divider") && editor(1) && editor() && document.querySelector(".ide-split-divider"), 10000, "restored split")
      await wait(500)
      const actualScroll = editor(1).scrollDOM.scrollTop
      if (Math.abs(actualScroll - 1600) >= 5) throw new Error("Restored scroll was " + actualScroll)
      const tabs = useIde.getState().openTabs.slice(-2).map(tab => tab.path).join(",")
      if (tabs !== "second.txt,first.txt" || divider.getAttribute("aria-orientation") !== "horizontal" || divider.getAttribute("aria-valuenow") !== "55") throw new Error("Restored layout incorrect " + tabs)
      if (editor().state.doc.toString() !== "shorter file" || editor(1).state.selection.main.head !== editor(1).state.doc.line(80).from + 5) throw new Error("Incorrect restored positions or stale text")
      if (!document.querySelector('[aria-label="Recent files"]:enabled')) throw new Error("Missing recent files")
      return true
    `)
    return "history, order, resized stacked panes, caret, scroll and changed disk contents"
  })
}

async function main(): Promise<number> {
  console.log(`Runrail native e2e (${ownAccounts ? "with model runs, your Claude Code login" : "no model, isolated home"})\n  temp: ${tmp}`)
  makeProject()
  if (setupRun) makeSetupProject()
  if (ownAccounts) resetModelProfile()
  // On Linux, the desktop around the app, in the isolated home only.
  const desktop = process.platform === "linux" && !ownAccounts ? prepareLinux(home) : undefined
  const app = startApp()
  let client: Automation | undefined
  try {
    client = await waitForAutomation(app)
    const automationClient = client
    const page: Page = async <T>(source: string, timeoutMs = 130_000): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<AutomationAnswer>((resolve) => {
        timer = setTimeout(() => resolve({ ok: false, error: "no answer from the page" }), timeoutMs)
      })
      const answer = await Promise.race([automationClient.eval(HELPERS + source), late]).finally(() => clearTimeout(timer))
      if (!answer.ok) throw new Error(answer.error ?? "the page script failed")
      return answer.value as T
    }

    const loaded = async (): Promise<void> => {
      const deadline = Date.now() + 120_000
      let title = ""
      while (title !== "Runrail") {
        expect(Date.now() < deadline, "the page did not load")
        title = await page<string>(`await until(() => document.querySelector("button"), 30000, "the page"); return document.title`, 40_000).catch(() => "")
      }
    }

    await check("the app opens, and its socket takes only the exact token", async () => {
      await loaded()
      // WebKit keeps an identifier's storage in the real ~/Library/WebKit whatever HOME is, so an
      // earlier run's plan readings would come back; the run starts from none.
      await page(`localStorage.clear(); sessionStorage.clear(); setTimeout(() => location.reload(), 100); return true`)
      await sleep(1000)
      await loaded()
      for (const header of ["Bearer wrong", ""]) {
        const status = await automationClient.probe(header)
        expect(status === 401, `a request with ${header === "" ? "no token" : "a wrong token"} got ${String(status)}`)
      }
      return "page loaded; wrong and missing tokens get 401"
    })

    await check("first run walks onboarding, reads no plan without a yes, and ends in the app", async () => {
      const seen = await page<readonly string[]>(`
        await until(() => document.querySelector(".onboarding"), 15000, "onboarding")
        const titles = []
        for (let step = 0; step < 8 && document.querySelector(".onboarding"); step += 1) {
          const title = document.querySelector(".onboarding h1")?.textContent ?? ""
          titles.push(title)
          const foot = document.querySelector(".onboarding-foot")
          // Plan limits are declined and nothing found in other tools is brought over.
          const target = title.startsWith("Show your plan limits") ? button("Not now", foot) : title === "Bring your setup" ? button("Skip", foot) : [...foot.querySelectorAll("button")].at(-1)
          await until(() => target && !target.disabled, 30000, "the button on " + title)
          target.click()
          await until(() => !document.querySelector(".onboarding") || document.querySelector(".onboarding h1")?.textContent !== title, 15000, "the step after " + title)
        }
        await until(() => !document.querySelector(".onboarding") && document.querySelector(".sidebar"), 15000, "the app after onboarding")
        const { useApp } = await import("/src/app/store.ts")
        const prefs = useApp.getState().prefs
        return [...titles, "onboarded " + String(prefs.onboarded), "plan limits " + prefs.planLimits]
      `, 120_000)
      expect(seen[0] === "Welcome to Runrail" && seen.includes("Your coding tools"), `the steps were ${seen.join(", ")}`)
      expect(seen.includes("onboarded true") && !seen.includes("plan limits on"), `onboarding ended with ${seen.slice(-2).join(", ")}`)
      return seen.join(" > ")
    })

    if (ideOnly) {
      await addThroughDialog(page, automationClient, project)
      await ideChecks(page)
      return app.pid
    }

    await check("the hidden custom screen edits, and uses its isolated Runrail API", async () => {
      const apiScript = "runrail.catalog().then((catalog) => { const ready = catalog.version === 1 && catalog.features.includes('integrations') && catalog.methods.includes('threads.send'); return runrail.app.open(ready ? 'integrations' : 'memory') }).catch(() => runrail.app.open('memory'))"
      const result = await page<{ readonly label: string; readonly tabs: readonly string[]; readonly guide: boolean; readonly view: string; readonly closed: boolean; readonly aiFirst: boolean; readonly aiApplied: boolean }>(`
        const { set, setCustomScreen, useApp } = await import("/src/app/store.ts")
        const { createThread, patchRuntime } = await import("/src/app/store.ts")
        const { applyFrames, emptyTimeline } = await import("/src/thread/reducer.ts")
        const { railItems } = await import("/src/app/rail.ts")
        if (button("Custom screen") || railItems({ view: useApp.getState().view, office: true, waiting: 0 }).some((item) => item.place === "custom")) throw new Error("the unreleased screen must stay off the rail")
        set({ view: { kind: "custom-screen" }, settings: false })
        await until(() => document.querySelector(".custom-screen-view"), 15000, "the custom screen")
        const designer = await until(() => document.querySelector(".custom-screen-designer"), 10000, "the AI harness builder")
        const aiFirst = designer.querySelector("#screen-description") !== null
          && designer.querySelector("h2")?.textContent === "What should this screen do?"
          && document.querySelector(".custom-screen-editor") === null
        button("Edit code").click()
        const editor = await until(() => document.querySelector(".custom-screen-editor"), 10000, "the custom screen editor")
        const tabs = [...editor.querySelectorAll(".custom-screen-tabs button")].map((node) => node.innerText.trim())
        button("Runrail API", editor).click()
        const guide = await until(() => document.querySelector(".custom-screen-api-guide h2")?.innerText === "Runrail API v1", 10000, "the API guide").then(() => true)
        const replace = async (tab, field, value) => {
          button(tab, editor).click()
          const content = await until(() => {
            const candidate = editor.querySelector(".cm-content")
            const view = candidate?.cmTile?.root?.view
            return view?.state.doc.toString() === useApp.getState().customScreen[field] ? candidate : undefined
          }, 10000, tab + " editor content")
          const view = content.cmTile?.root?.view
          if (!view) throw new Error(tab + " editor instance is missing")
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value } })
          await until(() => useApp.getState().customScreen[field] === value, 5000, tab + " source update")
        }
        await replace("HTML", "html", "<main><h1>Harness runtime</h1></main>")
        await replace("CSS", "css", "body{margin:0}")
        await replace("JavaScript", "javascript", ${JSON.stringify(apiScript)})
        setCustomScreen({
          name: "E2E harness",
          icon: "workflow",
        })
        const label = await until(() => useApp.getState().customScreen.name === "E2E harness" && useApp.getState().customScreen.name, 5000, "the updated screen name")
        button("Run", editor.closest(".custom-screen-view")).click()
        await until(() => useApp.getState().view.kind === "integrations" || useApp.getState().view.kind === "memory", 20000, "the custom screen API response")
        const view = useApp.getState().view.kind
        if (view !== "integrations") throw new Error("the custom screen did not receive the API catalog response")
        const screen = useApp.getState().customScreen
        if (screen.name !== "E2E harness" || screen.icon !== "workflow" || !screen.javascript.includes("runrail.catalog()")) throw new Error("custom screen settings were not saved")
        set({ view: { kind: "custom-screen" }, settings: false })
        await until(() => document.querySelector(".custom-screen-designer"), 10000, "the AI builder after preview navigation")
        const designerThread = createThread({ projectId: "e2e-harness-project", title: "Screen designer", permission: "ask", select: false })
        setCustomScreen({ designerThreadId: designerThread.id, designerProjectId: designerThread.projectId, designerPending: true, designerPendingStartedAt: Date.now() })
        const generated = JSON.stringify({ name: "AI generated E2E", icon: "layout", html: "<main><h1>AI built this</h1></main>", css: "body{margin:0}", javascript: "" })
        const at = Date.now()
        const timeline = applyFrames(emptyTimeline(), [
          { kind: "event", data: { seq: 0, at, type: "turn.started", turnId: "e2e-ai-turn", prompt: "Build a test harness" } },
          { kind: "event", data: { seq: 1, at: at + 1, type: "assistant.message", turnId: "e2e-ai-turn", text: generated } },
          { kind: "event", data: { seq: 2, at: at + 2, type: "session.completed", snapshot: { id: "e2e-ai-session", backend: "native", status: "idle" } } },
        ])
        patchRuntime(designerThread.id, { timeline })
        await until(() => useApp.getState().customScreen.name === "AI generated E2E" && useApp.getState().customScreen.designerPending !== true, 10000, "the AI response to update the screen")
        const generatedScreen = useApp.getState().customScreen
        if (generatedScreen.icon !== "layout" || generatedScreen.html !== "<main><h1>AI built this</h1></main>" || generatedScreen.javascript !== "") throw new Error("the AI response was not applied to the saved screen")
        set({ view: { kind: "thread" }, settings: false })
        await wait(1000)
        const closed = await until(async () => {
          const webviews = (await invoke("plugin:webview|get_all_webviews", {})).ok
          return Array.isArray(webviews) && !webviews.some((webview) => webview.label === "custom-screen-runtime")
        }, 10000, "the custom screen to close")
        return { label: label ?? "", tabs, guide, view, closed, aiFirst, aiApplied: true }
      `)
      expect(result.label === "E2E harness", `the screen name is ${result.label}`)
      expect(result.tabs.join(",") === "HTML,CSS,JavaScript,Runrail API", `the editor tabs are ${result.tabs.join(", ")}`)
      expect(result.aiFirst, "the AI description builder is not the primary screen workflow")
      expect(result.aiApplied, "the completed assistant response did not update the screen")
      expect(result.guide && result.view === "integrations" && result.closed, `the API guide rendered ${String(result.guide)}, the API opened ${result.view}, and close was ${String(result.closed)}`)
      return `the unreleased screen stays off the rail; AI description builder is primary; simulated assistant response updates the saved screen; advanced code editors save changes; API guide rendered; isolated screen queries the API catalog and opens Integrations; child webview closes on navigation`
    })

    if (customScreenOnly) {
      await check("no page errors", async () => {
        const errors = await page<readonly string[]>(`return errors`)
        expect(errors.length === 0, errors.join(" | "))
        return "none"
      })
      return app.pid
    }

    await check("folders nobody picked are refused", async () => {
      const refused = await page<Record<string, string>>(`
        const codes = {}
        for (const [name, path] of Object.entries(${JSON.stringify({ project, sibling, etc: "/etc", home: realHome })})) codes[name] = (await invoke("workspace_inspect", { path })).code
        const root = ${JSON.stringify(sibling)}
        codes.config = (await invoke("testing_read_config", { root })).code
        codes.run = (await invoke("testing_run", { root, profile: "unit", approvedHash: "invalid" })).code
        codes.ignore = (await invoke("context_path_ignored", { root, path: "a.ts" })).code
        codes.engine = (await invoke("engine_start", { input: { engineId: "e2e-probe", sessionId: "e2e-probe", workspace: ${JSON.stringify(sibling)}, backend: "native" } })).code
        codes.system = (await invoke("workspace_inspect", { path: ${JSON.stringify(join(appData, "system", "workspace"))} })).ok?.path ? "allowed" : "refused"
        return codes`)
      const { system, ...rest } = refused
      for (const [name, code] of Object.entries(rest)) expect(code === "WORKSPACE_NOT_APPROVED", `${name} gave ${String(code)}`)
      expect(system === "allowed", "the host's own system folder was refused")
      return "project, sibling, /etc, home and an engine start refused; the system folder allowed"
    })

    const created = await check("a folder picked in the dialog becomes a project", async () => {
      const projects = await addThroughDialog(page, automationClient, project)
      expect(projects.includes(project), `the project list is ${JSON.stringify(projects)}`)
      const approved = JSON.parse(readFileSync(join(appData, "approved-folders.json"), "utf8")) as { readonly folders: readonly string[] }
      expect(approved.folders.includes(project), "the picked folder is not in approved-folders.json")
      return "created through the real dialog flow; recorded in approved-folders.json"
    })

    if (created) {
      await check("pinned files respect Git ignore rules", async () => {
        const checked = await page<boolean[]>(`
          const root = ${JSON.stringify(project)}
          return Promise.all(["private.txt", "README.md"].map(async path => (await invoke("context_path_ignored", { root, path })).ok))`)
        expect(checked[0] === true && checked[1] === false, "expected only private.txt to be ignored")
        return "ignored and tracked files distinguished"
      })
      await check("folders inside a project are allowed, look-alikes are not", async () => {
        const codes = await page<Record<string, string>>(`
          const inside = await invoke("workspace_inspect", { path: ${JSON.stringify(join(project, "src"))} })
          const sibling = await invoke("workspace_inspect", { path: ${JSON.stringify(sibling)} })
          return { inside: inside.ok ? "allowed" : inside.code, sibling: sibling.ok ? "allowed" : sibling.code }`)
        expect(codes.inside === "allowed", `src gave ${String(codes.inside)}`)
        expect(codes.sibling === "WORKSPACE_NOT_APPROVED", `the sibling gave ${String(codes.sibling)}`)
        return "src allowed; project-sibling refused"
      })

      await check(`the review list mounts only what is in view of ${String(FILES)} files`, async () => {
        const list = await page<{ readonly summary: string; readonly mounted: number; readonly middle: readonly number[]; readonly end: readonly number[]; readonly headOffset: number; readonly fileOffset: number }>(`
          const { useApp, createThread } = await import("/src/app/store.ts")
          const { openPanel } = await import("/src/app/panels.ts")
          const thread = createThread({ projectId: useApp.getState().projects[0].id, backend: "native", title: "e2e review" })
          await wait(1000)
          openPanel(thread.id, "review")
          const scroller = await until(() => document.querySelector(".review-files"), 30000, "the review pane")
          await until(() => document.querySelector(".review-summary")?.innerText.includes("${String(FILES)} files"), 60000, "the change summary")
          const summary = document.querySelector(".review-summary").innerText.replace(/\\s+/g, " ")
          const rows = () => [...scroller.querySelectorAll(".virtual-row")].map((row) => Number(row.dataset.index))
          const mounted = rows().length
          scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2
          await frame(300)
          const middle = rows()
          scroller.scrollTop = scroller.scrollHeight
          await frame(300)
          const end = rows()
          scroller.scrollTop = 0
          await frame(300)
          const head = scroller.querySelector(".review-file-head")
          const toggle = head.querySelector(".review-file-toggle")
          if (toggle.getAttribute("aria-expanded") !== "true") toggle.click()
          const file = head.closest(".review-file")
          await until(() => file.querySelector(".review-file-body"), 15000, "the first file's diff")
          await frame(300)
          scroller.scrollTop += 20
          await frame(300)
          const top = scroller.getBoundingClientRect().top
          return { summary, mounted, middle, end, headOffset: Math.round(head.getBoundingClientRect().top - top), fileOffset: Math.round(file.getBoundingClientRect().top - top) }`)
        expect(list.mounted > 0 && list.mounted < 60, `${String(list.mounted)} rows mounted at the top`)
        expect(list.middle.length > 0 && list.middle.every((index) => index > 60 && index < FILES - 60), `mid-list rows were ${JSON.stringify(list.middle)}`)
        expect(list.end.includes(FILES - 1), `the last row was not mounted at the end: ${JSON.stringify(list.end)}`)
        expect(Math.abs(list.headOffset) <= 8 && list.fileOffset < list.headOffset, `the file header did not stick (header ${String(list.headOffset)}, file ${String(list.fileOffset)})`)
        return `${list.summary.trim()}; ${String(list.mounted)} rows mounted; middle ${String(list.middle[0])}-${String(list.middle.at(-1))}; end ${String(list.end[0])}-${String(list.end.at(-1))}; header pinned while its file scrolls`
      })

      await check("GitHub writes wait for the native confirmation", async () => {
        for (const answer of ["decline", "accept", "decline", "accept"] as const) expect((await automationClient.dialog(answer)).ok, "an answer was not queued")
        const codes = await page<Record<string, string | undefined>>(`
          const engineId = (await invoke("engine_list")).ok.find((engine) => engine.engineId.startsWith("e-th-")).engineId
          const target = { host: "github.invalid", owner: "runrail-e2e", repo: "nothing", number: 7 }
          const merge = { ...target, method: "squash", headCommit: "0123456789abcdef0123456789abcdef01234567", subject: "Ship it", deleteBranch: true }
          const call = async (method, params) => (await invoke("control_rpc", { engineId, method, params })).code
          return {
            invalid: await call("git.pr.merge", { ...target, method: "fast-forward", headCommit: "0123456" }),
            declined: await call("git.pr.merge", merge),
            unconfirmed: await call("git.pr.merge", merge),
            review: await call("git.pr.review.post", { ...target, event: "COMMENT", body: "Looks good\\u202e hidden", comments: [{ path: "a.ts", line: 1, body: "x" }, { path: "b.ts", line: 2, body: "y" }] }),
            confirmed: await call("git.pr.merge", { ...merge, confirm: true }),
          }`)
        expect(codes.invalid === "CONTROL_INVALID_INPUT", `an invalid merge gave ${String(codes.invalid)}`)
        expect(codes.declined === "PR_WRITE_DECLINED", `a declined merge gave ${String(codes.declined)}`)
        expect(codes.unconfirmed === "CONTROL_CONFIRMATION_REQUIRED", `an accepted merge without the page's confirm gave ${String(codes.unconfirmed)}`)
        expect(codes.review === "PR_WRITE_DECLINED", `a declined review gave ${String(codes.review)}`)
        expect(codes.confirmed === "CONTROL_PR_NOT_CONNECTED", `a confirmed merge gave ${String(codes.confirmed)}`)
        const answered = (await automationClient.dialogs()).value as readonly { readonly title: string; readonly message: string; readonly accepted: boolean }[]
        expect(answered.length === 4, `${String(answered.length)} confirmations were shown, not 4: the invalid write must not ask`)
        expect(answered[0]?.message.includes("Merge pull request runrail-e2e/nothing #7 on github.invalid?") === true && answered[0].message.includes("The branch is deleted after merging."), "the merge confirmation text is wrong")
        expect(answered[2]?.message.includes("2 comments on lines.") === true && answered[2].message.includes("\\u{202E}"), "the review confirmation does not show its hidden character")
        return "declined writes stop in the host; accepted ones still need the page's confirm and end at 'not connected'; text names target, method and hidden characters"
      })

      await filePreviewCheck(page, automationClient)
      await check("file links in an answer open in the Files pane at their line, and their menu lists this Mac's editors", async () => {
        const seen = await page<{ readonly name: string; readonly line: string; readonly marked: number; readonly second: string; readonly external: number; readonly menu: readonly string[]; readonly editors: readonly string[] }>(`
          const { useApp, createThread, runtimeOf, patchRuntime, set } = await import("/src/app/store.ts")
          const { applyFrames } = await import("/src/thread/reducer.ts")
          const { getHost } = await import("/src/host/index.ts")
          const { fileMenuItems } = await import("/src/app/fileMenu.ts")
          set({ view: { kind: "thread" }, settings: false })
          const project = useApp.getState().projects.find((item) => item.path === ${JSON.stringify(project)})
          const thread = createThread({ projectId: project.id, backend: "native", title: "e2e links" })
          await until(() => runtimeOf(thread.id).engine === "ready", 60000, "the thread's engine")
          // An answer naming a file and line in code, and one as a markdown link, as models write them.
          const at = Date.now()
          const text = "The second file is \`src/file2.ts:2\`, and the readme is [here](README.md)."
          const frames = ["turn.started", "assistant.message", "turn.completed"].map((type, index) => ({ kind: "event", data: { version: 1, sessionId: "e2e-links", seq: 900000 + index, at, type, turnId: "e2e-links", ...(type === "assistant.message" ? { text } : {}) } }))
          patchRuntime(thread.id, { timeline: applyFrames(runtimeOf(thread.id).timeline, frames) })
          const host = getHost()
          const saved = { open: host.workspaceOpenIn, reveal: host.workspaceReveal }
          let external = 0
          host.workspaceOpenIn = async () => { external += 1 }
          host.workspaceReveal = async () => { external += 1 }
          try {
            const link = await until(() => document.querySelector(".inline-path"), 10000, "the file link")
            link.click()
            const name = await until(() => document.querySelector(".file-preview-name")?.innerText, 20000, "the Files pane")
            const line = await until(() => document.querySelector(".file-preview-line")?.innerText, 5000, "the line")
            const marked = await until(() => document.querySelector(".file-line-target")?.getBoundingClientRect().height, 5000, "the line mark")
            document.querySelector(".file-link").click()
            const second = await until(() => document.querySelector(".file-preview-name")?.innerText === "README.md" && "README.md", 20000, "the readme")
            const menu = fileMenuItems(project.path, "src/file2.ts").map((item) => ("separator" in item ? "-" : item.label))
            return { name, line, marked, second, external, menu, editors: useApp.getState().openIn ?? [] }
          } finally {
            host.workspaceOpenIn = saved.open
            host.workspaceReveal = saved.reveal
          }`)
        expect(seen.name === "file2.ts" && seen.line === "Line 2" && seen.marked > 0, `the link opened ${seen.name} at ${seen.line}`)
        expect(seen.second === "README.md", "the markdown link did not open the readme")
        expect(seen.external === 0, `${String(seen.external)} clicks went to another app`)
        expect(seen.menu[0] === "Open in Runrail" && seen.menu.includes("Reveal in Finder") && seen.menu.at(-1) === "Copy relative path", `the menu is ${JSON.stringify(seen.menu)}`)
        expect(!seen.menu.some((label) => /Open in (Terminal|Finder|iTerm|Ghostty)$/.test(label)), `the file menu offers a folder app: ${JSON.stringify(seen.menu)}`)
        return `file2.ts at line 2 and README.md opened in the Files pane, none in another app; menu: ${seen.menu.filter((label) => label !== "-").join(", ")} (this Mac has ${seen.editors.join(", ")})`
      })
    }

    await check("side panels resize by drag and by keys, within their limits", async () => {
      const handles = await page<readonly { readonly side: string; readonly before: number; readonly dragged: number; readonly keyed: number; readonly clamped: number; readonly min: number; readonly max: number; readonly stuck: boolean }[]>(`
        const out = []
        for (const handle of document.querySelectorAll(".resizer")) {
          const side = handle.classList.contains("resizer-left") ? "left" : "right"
          const value = () => Number(handle.getAttribute("aria-valuenow"))
          const before = value()
          const box = handle.getBoundingClientRect()
          const x = box.left + box.width / 2
          const pointer = (type, clientX) => handle.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX, clientY: box.top + box.height / 2, button: 0, buttons: type === "pointerup" ? 0 : 1 }))
          pointer("pointerdown", x); pointer("pointermove", x - 60); pointer("pointerup", x - 60)
          await frame(100)
          const dragged = value()
          handle.focus()
          handle.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }))
          await frame(100)
          const keyed = value()
          pointer("pointerdown", x); pointer("pointermove", x + 5000)
          await frame(100)
          const clamped = value()
          pointer("pointercancel", x + 5000)
          await frame(50)
          out.push({ side, before, dragged, keyed, clamped, min: Number(handle.getAttribute("aria-valuemin")), max: Number(handle.getAttribute("aria-valuemax")), stuck: document.body.classList.contains("is-resizing") })
          handle.dispatchEvent(new KeyboardEvent("keydown", { key: side === "left" ? "ArrowRight" : "ArrowLeft", shiftKey: true, bubbles: true }))
        }
        return out`)
      expect(handles.length > 0, "no resizer is on screen")
      for (const handle of handles) {
        const grow = handle.side === "right" ? -60 : 60
        expect(handle.dragged === Math.max(handle.min, Math.min(handle.max, handle.before + grow)), `the ${handle.side} panel went ${String(handle.before)} to ${String(handle.dragged)} on a 60px drag`)
        expect(handle.keyed === Math.max(handle.min, Math.min(handle.max, handle.dragged + (handle.side === "right" ? 48 : -48))), `the ${handle.side} panel went ${String(handle.dragged)} to ${String(handle.keyed)} on shift+ArrowRight`)
        expect(handle.clamped === (handle.side === "right" ? handle.max : handle.min), `the ${handle.side} panel did not stop at its limit (${String(handle.clamped)})`)
        expect(!handle.stuck, "a cancelled drag left the app in resize mode")
      }
      return handles.map((handle) => `${handle.side}: ${String(handle.before)} drag ${String(handle.dragged)} key ${String(handle.keyed)} limit ${String(handle.clamped)}`).join("; ")
    })

    await check("every main view renders", async () => {
      const views = await page<Record<string, number | string>>(`
        const out = {}
        for (const name of ["Reviews", "Agents", "Workflows", "Evals", "Integrations", "Memory", "Settings"]) {
          const target = [...document.querySelectorAll("button")].find((node) => (node.getAttribute("aria-label") || node.innerText.trim()).startsWith(name))
          if (!target) { out[name] = "no button"; continue }
          target.click()
          await wait(1200)
          const text = (document.querySelector("main") || document.body).innerText
          out[name] = /something went wrong/i.test(text) ? "crashed" : text.trim().length
          document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))
          await wait(200)
        }
        const { set } = await import("/src/app/store.ts")
        set({ view: { kind: "thread" } })
        return out`)
      for (const [name, value] of Object.entries(views)) expect(typeof value === "number" && value > 50, `${name}: ${String(value)}`)
      return Object.entries(views)
        .map(([name, value]) => `${name} ${String(value)}`)
        .join(", ")
    })

    const made = await check("a new app from the Nifra starter: the dialog, the folder dialog, npm, the first commit", async () => {
      mkdirSync(appsParent, { recursive: true })
      expect((await automationClient.pick(appsParent)).ok, "the pick was not queued")
      const shown = await page<{ readonly cards: readonly string[]; readonly chosen: string; readonly slug: string; readonly note: string }>(`
        const { set } = await import("/src/app/store.ts")
        set({ view: { kind: "thread" }, settings: false })
        await frame(200)
        button("Add project").click()
        const dialog = await until(() => document.querySelector(".create-project"), 10000, "the create project dialog")
        ;[...dialog.querySelectorAll("button")].find((node) => node.innerText.trim() === "New app").click()
        await until(() => dialog.querySelectorAll(".starter-card:not(.is-loading)").length === 4, 30000, "the starters")
        const input = dialog.querySelector("input[aria-label='App name']")
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "E2E Shop")
        input.dispatchEvent(new Event("input", { bubbles: true }))
        const slug = (await until(() => dialog.querySelector(".create-project-slug"), 5000, "the folder name")).innerText.trim()
        const text = (node) => node.innerText.replace(/\\s+/g, " ").trim()
        const cards = [...dialog.querySelectorAll(".starter-card")].map(text)
        const chosen = text(dialog.querySelector(".starter-card.is-chosen"))
        const note = text(dialog.querySelector(".starter-note"))
        button("Choose where and create", dialog).click()
        await until(() => dialog.querySelector(".starter-making"), 10000, "the making status")
        return { cards, chosen, slug, note }`)
      expect(shown.cards.length === 4 && ["Nifra", "Vite + React", "Next.js", "Empty"].every((label, index) => shown.cards[index]?.includes(label) === true), `the starters are ${JSON.stringify(shown.cards)}`)
      expect(shown.chosen.includes("Nifra") && shown.chosen.includes("Recommended") && shown.chosen.includes("By the authors of Runrail"), `the default is ${shown.chosen}`)
      expect(shown.slug === "e2e-shop", `the folder name shown is ${shown.slug}`)
      expect(shown.note.includes("create-nifra@5.19.0 from npm"), `the dialog says ${shown.note}`)
      const started = Date.now()
      for (;;) {
        const state = await page<{ readonly added: boolean; readonly failure?: string }>(`
          const { useApp } = await import("/src/app/store.ts")
          return { added: useApp.getState().projects.some((item) => item.path === ${JSON.stringify(newApp)}), failure: document.querySelector(".create-project .form-error")?.innerText }`)
        if (state.added) break
        expect(state.failure === undefined, `the starter failed: ${String(state.failure)}`)
        expect(Date.now() - started < 12 * 60_000, "the app was not made within 12 minutes")
        await sleep(3000)
      }
      const seconds = Math.round((Date.now() - started) / 1000)
      const manifest = JSON.parse(readFileSync(join(newApp, "package.json"), "utf8")) as { readonly dependencies?: Record<string, string>; readonly devDependencies?: Record<string, string> }
      const nifra = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).filter((name) => name === "nifra" || name.startsWith("@nifrajs/"))
      expect(nifra.length > 0, "the app names no Nifra package")
      expect(existsSync(join(newApp, "node_modules")), "the packages were not installed")
      const history = git(newApp, "log", "--format=%s").trim().split("\n")
      expect(history.length === 1 && history[0] === "Start from create-nifra@5.19.0", `the history is ${JSON.stringify(history)}`)
      expect(git(newApp, "status", "--porcelain").trim() === "", "the new app has files left out of its first commit")
      const approved = JSON.parse(readFileSync(join(appData, "approved-folders.json"), "utf8")) as { readonly folders: readonly string[] }
      expect(approved.folders.includes(newApp) && !approved.folders.includes(appsParent), "only the folder the starter made may be approved")
      return `${shown.slug} made in ${String(seconds)}s: create-nifra@5.19.0, packages installed, one commit, nothing left over; ${nifra.join(", ")}; only the app's folder approved`
    })

    if (made)
      await check("a thread in the Nifra app says what Nifra adds, and the setting turns it off and on", async () => {
        if (Bun.which("nifra") === null) return "skipped: this machine has no nifra on PATH"
        // Each step leaves Settings closed, so a failure here leaves the thread view to the checks after it.
        const flip = (want: "off" | "on") => `
          const { runtimeOf, set } = await import("/src/app/store.ts")
          set({ settings: "general" })
          try {
            const toggle = await until(() => document.querySelector('[data-setting="nifra"] [role=switch]'), 10000, "the Nifra switch")
            if (toggle.getAttribute("aria-checked") !== ${JSON.stringify(want === "off" ? "true" : "false")}) throw new Error("the switch was not ${want === "off" ? "on" : "off"}")
            toggle.click()
          } finally {
            set({ settings: false })
          }
          const id = window.__e2eNifraThread
          await until(() => { const use = runtimeOf(id).nifra; return use !== undefined && ${want === "off" ? "!use.mcp && !use.pi && !use.check" : "use.mcp"} }, 100000, "Nifra ${want} in the restarted engine")
          await frame(300)
          return { use: runtimeOf(id).nifra, chip: document.querySelector(".header-nifra") !== null }`
        try {
          const shown = await page<{ readonly use: unknown; readonly summary: string; readonly found: boolean; readonly on: string }>(`
            const { useApp, createThread, runtimeOf, set } = await import("/src/app/store.ts")
            set({ view: { kind: "thread" }, settings: false })
            const project = useApp.getState().projects.find((item) => item.path === ${JSON.stringify(newApp)})
            const thread = createThread({ projectId: project.id, backend: "native", title: "e2e nifra" })
            window.__e2eNifraThread = thread.id
            const chip = await until(() => document.querySelector(".header-nifra"), 100000, "the Nifra chip")
            const summary = chip.getAttribute("title")
            chip.click()
            const row = await until(() => document.querySelector('[data-setting="nifra"]'), 10000, "the Nifra setting")
            const found = await until(() => row.classList.contains("is-found"), 3000, "the setting marked").then(() => true, () => false)
            const on = row.querySelector("[role=switch]").getAttribute("aria-checked")
            set({ settings: false })
            return { use: runtimeOf(thread.id).nifra, summary, found, on }`)
          const use = shown.use as { readonly mcp: boolean; readonly pi: boolean; readonly check: boolean }
          // The desktop's engines run the after-turn check only when asked, so Nifra adds its MCP tools here.
          expect(use.mcp, `a Nifra app with nifra installed has no Nifra MCP: ${JSON.stringify(use)}`)
          expect(shown.summary.includes("Nifra is made by the authors of Runrail") && shown.summary.includes("turn this off in Settings"), `the chip says ${shown.summary}`)
          expect(shown.found && shown.on === "true", "the chip did not open Settings at the Nifra switch, on")
          const off = await page<{ readonly use: unknown; readonly chip: boolean }>(flip("off"))
          expect(!off.chip, "the chip still shows with Nifra off")
          const back = await page<{ readonly use: unknown; readonly chip: boolean }>(flip("on"))
          expect(back.chip, "the chip did not come back")
          return `chip: "${shown.summary}"; in use ${JSON.stringify(use)}; off ${JSON.stringify(off.use)} with no chip; back on ${JSON.stringify(back.use)}`
        } finally {
          await page(`const { set } = await import("/src/app/store.ts"); set({ settings: false }); return true`).catch(() => undefined)
        }
      })

    if (created) {
      const pages = servePreviewPage()
      try {
        await previewChecks(automationClient, page, pages.url)
      } finally {
        pages.stop()
      }
    }

    await computerChecks(automationClient, page)

    if (desktop !== undefined) await linuxChecks(page, check, { home, project, identifier: IDENTIFIER, created })

    if (modelRuns && created) {
      await check("Best of 2 on Claude Code: approve in the comparison, check, apply", async () => {
        // The app answers one page script for at most two minutes, so the runs start here and are watched in short calls.
        const watch = async <T>(source: string, timeoutMs: number, what: string): Promise<T> => {
          const deadline = Date.now() + timeoutMs
          for (;;) {
            const value = await page<T | null>(source)
            if (value !== null) return value
            if (Date.now() >= deadline) throw new Error(`timed out waiting for ${what}; the runs show ${await page<string>(describe).catch(() => "nothing")}`)
            await sleep(2000)
          }
        }
        const describe = `const grid = document.querySelector(".compare-grid")
          if (!grid) return "no comparison"
          const { useApp, runtimeOf } = await import("/src/app/store.ts")
          const cards = [...grid.querySelectorAll(".candidate")].map((card) => [".candidate-status", ".candidate-check", ".candidate-files"].map((selector) => (card.querySelector(selector)?.innerText ?? "-").replace(/\\s+/g, " ").trim().slice(0, 140)).join(" / "))
          const ends = useApp.getState().threads.filter((thread) => thread.group !== undefined).map((thread) => (runtimeOf(thread.id)?.timeline.items ?? []).filter((item) => item.kind === "notice" || item.kind === "turn-end" || item.kind === "tool").map((item) => item.kind === "notice" ? "notice " + item.code + ": " + (item.message ?? "").slice(0, 300) : item.kind === "tool" ? "tool " + item.name + " " + item.status : "end " + item.status).join("; "))
          return cards.join(" | ") + " || " + ends.join(" | ") + " || " + (window.__e2eBest?.approvals ?? []).join("; ")`
        await page(`
          const { useApp } = await import("/src/app/store.ts")
          const { startBestOf } = await import("/src/app/workflows.ts")
          window.__e2eBest = { approvals: [] }
          await startBestOf({
            projectId: useApp.getState().projects[0].id,
            prompt: "Use your file writing tool to create NOTE.md in the current folder containing exactly one line: hello from a run. Do not run commands or read other files.",
            runs: [{ backend: "claude-code", model: "haiku" }, { backend: "claude-code", model: "haiku" }],
            check: "test -f NOTE.md",
          })
          await until(() => document.querySelector(".compare-grid"), 30000, "the comparison")
          return true`)
        const grid = `const grid = document.querySelector(".compare-grid"); if (!grid) throw new Error("the comparison closed")`
        const statuses = await watch<readonly string[]>(
          `${grid}
          for (const card of grid.querySelectorAll(".candidate-approval")) {
            const what = card.querySelector(".candidate-approval-action")?.innerText ?? ""
            const answer = button(what.includes("NOTE.md") ? "Approve" : "Deny", card)
            if (answer && !answer.disabled) { window.__e2eBest.approvals.push((what.includes("NOTE.md") ? "approved: " : "denied: ") + what.slice(0, 80)); answer.click() }
          }
          const statuses = [...grid.querySelectorAll(".candidate-status")].map((node) => node.innerText.trim())
          return statuses.length === 2 && statuses.every((status) => ["Done", "Failed", "Stopped"].includes(status)) ? statuses : null`,
          MODEL_RUN_TIMEOUT_MS,
          "both runs to finish",
        )
        if (!statuses.every((status) => status === "Done")) throw new Error(`the runs ended ${JSON.stringify(statuses)}; ${await page<string>(describe).catch(() => "")}`)
        await watch<boolean>(`${grid}
          const checked = [...grid.querySelectorAll(".candidate-check")].every((node) => /Passed|Failed|Could not/.test(node.innerText))
          return checked && [...grid.querySelectorAll(".candidate")].every((card) => card.querySelector(".candidate-file-list, .pane-note")) ? true : null`, 180_000, "both checks and change sets")
        const result = await page<{ readonly files: readonly string[]; readonly checks: readonly string[] }>(`${grid}
          const files = [...grid.querySelectorAll(".candidate")].map((card) => [...card.querySelectorAll(".candidate-file-path")].map((node) => node.innerText).join(",") || "none")
          const checks = [...grid.querySelectorAll(".candidate-check")].map((node) => node.innerText.replace(/\\s+/g, " ").trim())
          const cards = [...grid.querySelectorAll(".candidate")]
          const winner = cards.find((card) => card.querySelector(".candidate-check .pill")) ?? cards[0]
          button("Apply", winner).click()
          const confirm = await until(() => [...document.querySelectorAll("[role=dialog]")].find((node) => node.innerText.includes("Apply this run")), 10000, "the apply confirmation")
          button("Apply", confirm).click()
          return { files, checks }`)
        const applied = await watch<string>(`const banner = document.querySelector(".apply-banner"); return banner ? banner.innerText.replace(/\\s+/g, " ").trim() : null`, 60_000, "the apply result")
        const approvals = await page<readonly string[]>(`return window.__e2eBest.approvals`)
        const seen = { approvals, statuses, files: result.files, checks: result.checks, applied }
        expect(seen.statuses.every((status) => status === "Done"), `the runs ended ${JSON.stringify(seen.statuses)}`)
        // Your own Claude Code may bring tools that write into any folder it opens (Serena's .serena/), so NOTE.md must be there, not alone.
        expect(seen.files.every((files) => files.split(",").includes("NOTE.md")), `the runs changed ${JSON.stringify(seen.files)}`)
        expect(seen.checks.every((line) => line.includes("Passed")), `the checks said ${JSON.stringify(seen.checks)}`)
        const staged = git(project, "status", "--porcelain", "--", "NOTE.md").trim()
        expect(staged.startsWith("A"), `NOTE.md in the project is '${staged}', not staged as new`)
        expect(readFileSync(join(project, "NOTE.md"), "utf8").includes("hello from a run"), "NOTE.md does not hold the run's line")
        const extra = [...new Set(seen.files.flatMap((files) => files.split(",")).filter((file) => file !== "NOTE.md"))]
        return `${String(seen.approvals.length)} approvals (${seen.approvals.join(" | ")}); checks ${seen.checks.join(" / ")}; ${seen.applied}${extra.length === 0 ? "" : `; also written by your tools: ${extra.join(", ")}`}`
      })
    }

    if (setupRun && created) {
      await check("a setup run plans, waits for approval, executes, checks and reviews", async () => runSetup(page, automationClient))
    }

    if (!ownAccounts) {
      await check("the run touched none of your accounts", async () => {
        const usage = await page<number>(`return document.querySelectorAll("[aria-label^='Plan usage']").length`)
        expect(usage === 0, "plan usage from a real account is on screen")
        expect(!existsSync(join(appData, "agent-sdk")), "the Agent SDK was fetched")
        return "no plan usage read, no Agent SDK fetched"
      })
    }

    await check("no page errors", async () => {
      const errors = await page<readonly string[]>(`return errors`)
      expect(errors.length === 0, errors.join(" | "))
      return "none"
    })
  } finally {
    await stopApp(app.pid)
    desktop?.stop()
  }
  return app.pid
}

type PageRunner = <T>(source: string, timeoutMs?: number) => Promise<T>

/** Browser previews: placed over their panel, following it, several at once, hidden and shown, pictured, used by the agent. */
async function previewChecks(client: Automation, page: PageRunner, url: string): Promise<void> {
  const frames = async (): Promise<Readonly<Record<string, PreviewFrame>>> => {
    const answer = await client.previews()
    expect(answer.ok, answer.error ?? "the previews could not be read")
    return Object.fromEntries((answer.value as readonly { readonly tab: string; readonly frame: PreviewFrame }[]).map((entry) => [entry.tab, entry.frame]))
  }
  /** Waits until every named preview sits at its box and shows, or for `hidden` ones, does not. */
  const settle = async (boxes: Readonly<Record<string, Box>>, hidden: readonly string[] = []): Promise<Readonly<Record<string, PreviewFrame>>> => {
    const deadline = Date.now() + 15_000
    for (;;) {
      const seen = await frames()
      const placed = Object.entries(boxes).every(([tab, box]) => seen[tab] !== undefined && near(seen[tab], box) && seen[tab].visible !== false)
      const gone = hidden.every((tab) => seen[tab] === undefined || seen[tab].visible !== true)
      if (placed && gone) return seen
      if (Date.now() > deadline) throw new Error(`previews did not settle: wanted ${Object.entries(boxes).map(([tab, box]) => `${tab} ${boxText(box)}`).join("; ")}${hidden.length > 0 ? ` and ${hidden.join(", ")} hidden` : ""}; have ${Object.entries(seen).map(([tab, frame]) => `${tab} ${boxText(frame)} ${String(frame.visible)}`).join("; ")}`)
      await sleep(250)
    }
  }
  // A fixed string: nothing is spliced into the page script.
  const BROWSER_FRAME_BOX = `(() => { const box = document.querySelector(".browser-frame").getBoundingClientRect(); return { x: Math.max(0, Math.round(box.left)), y: Math.max(0, Math.round(box.top)), width: Math.round(box.width), height: Math.round(box.height) } })()`

  let tab = ""
  let threadId = ""
  await check("a browser preview sits over its panel, and follows it and the window", async () => {
    // A covered window, or one on another Space, draws no frames, so placement never settles.
    const shown = await page<string>(`return document.visibilityState`)
    expect(shown === "visible", "the window is covered or on another Space; previews are placed only while it shows")
    const opened = await page<{ readonly tab: string; readonly threadId: string; readonly box: Box }>(`
      const { useApp, createThread } = await import("/src/app/store.ts")
      const { newPanelTab } = await import("/src/app/panels.ts")
      const { usePreviews } = await import("/src/app/previews.ts")
      const thread = createThread({ projectId: useApp.getState().projects[0].id, backend: "native", title: "e2e browser" })
      await wait(800)
      const tab = newPanelTab(thread.id, "browser", ${JSON.stringify(url)}, { show: true })
      await until(() => usePreviews.getState()[tab]?.title === "e2e page", 30000, "the page to load")
      await frame(300)
      return { tab, threadId: thread.id, box: ${BROWSER_FRAME_BOX} }`)
    tab = opened.tab
    threadId = opened.threadId
    await settle({ [tab]: opened.box })
    const handle = await page<Box>(`
      const handle = [...document.querySelectorAll(".resizer-left")].find((node) => node.parentElement.contains(document.querySelector(".browser-frame")))
      const box = handle.getBoundingClientRect()
      const x = box.left + box.width / 2
      const pointer = (type, clientX) => handle.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX, clientY: box.top + box.height / 2, button: 0, buttons: type === "pointerup" ? 0 : 1 }))
      pointer("pointerdown", x); pointer("pointermove", x - 120); pointer("pointerup", x - 120)
      await frame(400)
      return ${BROWSER_FRAME_BOX}`)
    expect(handle.width >= opened.box.width + 100, `the panel did not widen: ${boxText(handle)}`)
    const widened = await settle({ [tab]: handle })
    const before = await page<{ readonly width: number; readonly height: number }>(`return { width: innerWidth, height: innerHeight }`)
    expect((await client.windowSize(before.width - 160, before.height - 100)).ok, "the window was not resized")
    const smaller = await page<Box>(`await until(() => innerWidth <= ${String(before.width - 150)}, 10000, "the smaller window"); await frame(400); return ${BROWSER_FRAME_BOX}`)
    await settle({ [tab]: smaller })
    expect((await client.windowSize(before.width, before.height)).ok, "the window was not resized back")
    const back = await page<Box>(`await until(() => innerWidth >= ${String(before.width - 1)}, 10000, "the window back"); await frame(400); return ${BROWSER_FRAME_BOX}`)
    await settle({ [tab]: back })
    return `${boxText(opened.box)}; panel dragged ${boxText(widened[tab] ?? handle)}; window -160x-100 ${boxText(smaller)}; back ${boxText(back)}`
  })
  if (tab === "") return

  await check("previews hide with their tab, show again, and three artboards sit side by side at their own widths", async () => {
    const box = await page<Box>(`return ${BROWSER_FRAME_BOX}`)
    await page(`
      const { newPanelTab } = await import("/src/app/panels.ts")
      newPanelTab(${JSON.stringify(threadId)}, "files", undefined, { show: true })
      await frame(300)
      return true`)
    await settle({}, [tab])
    await page(`const { selectPanelTab } = await import("/src/app/panels.ts"); selectPanelTab(${JSON.stringify(threadId)}, ${JSON.stringify(tab)}); await frame(300); return true`)
    await settle({ [tab]: box })
    const boards = await page<Readonly<Record<string, Box>>>(`
      const { setArtboards, artboardTab, ARTBOARDS } = await import("/src/app/artboards.ts")
      const { usePreviews } = await import("/src/app/previews.ts")
      setArtboards(${JSON.stringify(tab)}, true)
      const ids = ARTBOARDS.map((board) => artboardTab(${JSON.stringify(tab)}, board.id))
      await until(() => ids.every((id) => usePreviews.getState()[id]?.title === "e2e page") && document.querySelectorAll(".artboard").length === ids.length, 30000, "the artboards to load")
      await frame(400)
      const boxes = {}
      ;[...document.querySelectorAll(".artboard")].forEach((node, index) => {
        const box = node.getBoundingClientRect()
        boxes[ids[index]] = { x: Math.round(box.left), y: Math.round(box.top), width: Math.round(box.width), height: Math.round(box.height) }
      })
      return boxes`)
    await settle(boards, [tab])
    const ids = Object.keys(boards)
    const widths: number[] = []
    for (const id of ids) {
      expect((await client.dialog("accept")).ok, "an answer was not queued")
      const answer = await page<{ readonly ok?: { readonly text: string }; readonly code?: string }>(`return await invoke("preview_eval", { tab: ${JSON.stringify(id)}, expression: "innerWidth", anySite: false })`)
      expect(answer.ok !== undefined, `${id}: the script did not run (${String(answer.code)})`)
      widths.push(Number(answer.ok.text))
    }
    // Phone, tablet, and desktop lay out at 390, 820, and 1280 CSS pixels, zoomed to fit.
    expect(widths.every((width, index) => Math.abs(width - [390, 820, 1280][index]) <= 2), `the artboards lay out at ${widths.join(", ")}`)
    await page(`const { setArtboards } = await import("/src/app/artboards.ts"); setArtboards(${JSON.stringify(tab)}, false); await frame(300); return true`)
    await settle({ [tab]: box }, ids)
    return `hidden and shown at ${boxText(box)}; artboards ${ids.map((id) => boxText(boards[id] ?? box)).join(" | ")} laid out at ${widths.join(", ")}`
  })

  await check("a preview's screenshot is the page as shown", async () => {
    const shot = await page<{ readonly width: number; readonly height: number; readonly expected: number; readonly pixel: readonly number[]; readonly code?: string }>(`
      const answer = await invoke("preview_screenshot", { tab: ${JSON.stringify(tab)}, anySite: false })
      if (!answer.ok) return { width: 0, height: 0, expected: 0, pixel: [], code: answer.code + ": " + answer.message }
      const bytes = Uint8Array.from(atob(answer.ok.dataBase64), (char) => char.charCodeAt(0))
      const bitmap = await createImageBitmap(new Blob([bytes], { type: answer.ok.mediaType }))
      const canvas = document.createElement("canvas")
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      const context = canvas.getContext("2d")
      context.drawImage(bitmap, 0, 0)
      const pixel = [...context.getImageData(Math.floor(bitmap.width / 2), Math.floor(bitmap.height * 3 / 4), 1, 1).data].slice(0, 3)
      const box = document.querySelector(".browser-frame").getBoundingClientRect()
      return { width: bitmap.width, height: bitmap.height, expected: Math.round(Math.min(box.width * devicePixelRatio, 1600)), pixel }`)
    expect(shot.code === undefined, `the screenshot failed: ${String(shot.code)}`)
    expect(Math.abs(shot.width - shot.expected) <= 2, `the picture is ${String(shot.width)} wide, not ${String(shot.expected)}`)
    const [red = 0, green = 0, blue = 0] = shot.pixel
    expect(Math.abs(red - 200) <= 24 && Math.abs(green - 30) <= 24 && Math.abs(blue - 30) <= 24, `the picture shows rgb(${shot.pixel.join(",")}), not the page's rgb(200,30,30)`)
    return `${String(shot.width)}x${String(shot.height)} JPEG, page colour rgb(${shot.pixel.join(",")})`
  })

  await check("the agent reads, clicks, and types in a preview, and runs a script only when allowed", async () => {
    const run = (script: Record<string, unknown>) => `(await invoke("preview_script", { tab: ${JSON.stringify(tab)}, script: ${JSON.stringify(script)}, anySite: false }))`
    const seen = await page<Record<string, string>>(`
      const text = (answer) => answer.ok ? answer.ok.text : "error " + answer.code + ": " + answer.message
      const snapshot = text(${run({ action: "snapshot" })})
      const ref = (snapshot.match(/(e[0-9]+) button "Go"/) || [])[1]
      const field = (snapshot.match(/(e[0-9]+) textbox "Name"/) || [])[1]
      const clicked = ref ? text(await invoke("preview_script", { tab: ${JSON.stringify(tab)}, script: { action: "click", ref }, anySite: false })) : "no ref"
      const typed = field ? text(await invoke("preview_script", { tab: ${JSON.stringify(tab)}, script: { action: "type", ref: field, text: "hello e2e" }, anySite: false })) : "no field"
      const after = text(${run({ action: "snapshot" })})
      const network = text(${run({ action: "network" })})
      const console = text(${run({ action: "console" })})
      const pickStart = text(${run({ action: "pickStart" })})
      const pickRead = text(${run({ action: "pickRead" })})
      const pickStop = text(${run({ action: "pickStop" })})
      return { snapshot, clicked, typed, after, network, console, pickStart, pickRead, pickStop }`)
    expect(/e\d+ button "Go"/.test(seen.snapshot ?? ""), `the snapshot lists no Go button: ${(seen.snapshot ?? "").slice(0, 300)}`)
    expect((seen.clicked ?? "").startsWith("Clicked") && (seen.after ?? "").includes("Title: went"), `the click did not land: ${String(seen.clicked)}`)
    expect((seen.typed ?? "").startsWith("Typed") && (seen.after ?? "").includes('value="hello e2e"'), `typing did not land: ${String(seen.typed)}`)
    const report = await page<{ ok: boolean; networkErrorCount: number }>(`return JSON.parse(${run({ action: "verifyReport" })}.ok.text)`)
    expect(!report.ok && report.networkErrorCount > 0, "verification missed the failed network request")
    expect(/GET 200 http:\/\/127\.0\.0\.1:\d+\/api\/ping/.test(seen.network ?? "") && /GET 404 http:\/\/127\.0\.0\.1:\d+\/missing/.test(seen.network ?? ""), `the network log is ${String(seen.network)}`)
    expect((seen.console ?? "").includes("e2e console line"), `the console log is ${String(seen.console)}`)
    expect(seen.pickStart === "picking" && (seen.pickRead ?? "").includes('"picking"') && seen.pickStop === "stopped", `picking an element went ${String(seen.pickStart)} / ${String(seen.pickRead)} / ${String(seen.pickStop)}`)
    expect((await client.dialog("decline")).ok && (await client.dialog("accept")).ok, "answers were not queued")
    const scripts = await page<{ readonly declined?: string; readonly ran?: string }>(`
      const declined = await invoke("preview_eval", { tab: ${JSON.stringify(tab)}, expression: "document.title", anySite: false })
      const ran = await invoke("preview_eval", { tab: ${JSON.stringify(tab)}, expression: "document.title", anySite: false })
      return { declined: declined.code, ran: ran.ok ? ran.ok.text : ran.code }`)
    expect(scripts.declined === "PREVIEW_DENIED", `a declined script gave ${String(scripts.declined)}`)
    expect(scripts.ran === "went", `an allowed script gave ${String(scripts.ran)}`)
    const asked = ((await client.dialogs()).value as readonly { readonly title: string; readonly message: string }[]).filter((entry) => entry.title === "Run the agent's script?")
    expect(asked.length >= 2 && asked.every((entry) => entry.message.includes("127.0.0.1")), "the script confirmation does not name the site")
    return "snapshot, click, type, network log (ping 200, missing 404), console, element picking; a declined script stopped, an allowed one ran"
  })

  if (x11Input) {
    await check("on X11 a click lands in the preview where it shows and in the app elsewhere, and app shortcuts work from it", async () => {
      const box = await page<Box>(`
        window.__e2eDown = 0
        window.addEventListener("mousedown", () => { window.__e2eDown += 1 }, true)
        return ${BROWSER_FRAME_BOX}`)
      const window = xdotool("search", "--onlyvisible", "--name", "^Runrail$").trim().split("\n")[0] ?? ""
      expect(window !== "", "the app's window was not found")
      const geometry = Object.fromEntries(xdotool("getwindowgeometry", "--shell", window).trim().split("\n").map((line) => line.split("=")))
      const left = Number(geometry.X)
      const top = Number(geometry.Y)
      xdotool("mousemove", "--sync", String(left + box.x + Math.round(box.width / 2)), String(top + box.y + Math.round(box.height * 0.75)), "click", "1")
      const inside = await page<{ readonly title?: string; readonly down: number }>(`
        const { usePreviews } = await import("/src/app/previews.ts")
        await until(() => usePreviews.getState()[${JSON.stringify(tab)}]?.title?.startsWith("clicked"), 8000, "the preview's click").catch(() => undefined)
        return { title: usePreviews.getState()[${JSON.stringify(tab)}]?.title, down: window.__e2eDown }`)
      expect(inside.title === "clicked 1" && inside.down === 0, `a click in the preview gave its title ${String(inside.title)} and the app ${String(inside.down)} presses`)
      xdotool("key", "ctrl+k")
      const palette = await page<boolean>(`
        const { useApp, set } = await import("/src/app/store.ts")
        const open = await until(() => useApp.getState().palette, 8000, "the palette").then(() => true, () => false)
        set({ palette: false })
        return open`)
      expect(palette, "Ctrl+K in the preview did not open the palette")
      xdotool("mousemove", "--sync", String(left + Math.max(10, box.x - 200)), String(top + box.y + Math.round(box.height / 2)), "click", "1")
      const outside = await page<{ readonly title?: string; readonly down: number }>(`
        const { usePreviews } = await import("/src/app/previews.ts")
        await until(() => window.__e2eDown > 0, 8000, "the app's click").catch(() => undefined)
        return { title: usePreviews.getState()[${JSON.stringify(tab)}]?.title, down: window.__e2eDown }`)
      expect(outside.down === 1 && outside.title === "clicked 1", `a click beside the preview gave the app ${String(outside.down)} presses and the preview the title ${String(outside.title)}`)
      return "click inside reached the preview only, Ctrl+K from the preview opened the palette, click beside it reached the app only"
    })
  } else {
    console.log(`- clicks and shortcuts through the window: skipped (${process.platform === "linux" ? "needs X11 and xdotool" : "Linux only"})`)
  }

  if (process.platform === "darwin") {
    await check("app shortcuts work from the menu while a browser preview has the keyboard, once each", async () => {
      const seenKeys = async (): Promise<string> => {
        expect((await client.dialog("accept")).ok, "an answer was not queued")
        const answer = await page<{ readonly ok?: { readonly text: string }; readonly code?: string }>(`return await invoke("preview_eval", { tab: ${JSON.stringify(tab)}, expression: "document.documentElement.dataset.keys || 'none'", anySite: false })`)
        return answer.ok?.text ?? `unreadable (${String(answer.code)})`
      }
      const press = async (keys: string): Promise<void> => {
        const answer = await client.previewKey(tab, keys)
        expect(answer.ok, answer.error ?? `${keys} was not pressed`)
        const seen = answer.value as { readonly sent: boolean; readonly active: boolean; readonly keyWindow: boolean; readonly previewFocused: boolean; readonly menus: readonly string[] }
        expect(seen.active, `${keys}: macOS kept another app in front, so the preview could not take the keyboard; rerun with nothing else in use`)
        expect(seen.sent && seen.keyWindow && seen.previewFocused, `${keys} was not pressed in the preview: ${JSON.stringify(seen)}`)
        expect(seen.menus.includes("Thread") && seen.menus.includes("Help"), `the app menu is not installed: the menus are ${seen.menus.join(", ")}`)
      }
      // Every change to the palette and the threads list, so a key that ran twice shows.
      const changes = async (count: number): Promise<readonly string[]> =>
        await page<readonly string[]>(`await until(() => window.__e2eChanges.length >= ${String(count)}, 8000, "the change").catch(() => undefined); await wait(400); return window.__e2eChanges`)
      const sidebar = await page<boolean>(`
        const { useApp } = await import("/src/app/store.ts")
        window.__e2eChanges = []
        window.__e2eUnsubscribe = useApp.subscribe((state, previous) => {
          if (state.palette !== previous.palette) window.__e2eChanges.push("palette " + String(state.palette))
          if (state.layout.sidebarOpen !== previous.layout.sidebarOpen) window.__e2eChanges.push("list " + String(state.layout.sidebarOpen))
        })
        return useApp.getState().layout.sidebarOpen`)
      try {
        // A plain key goes to the preview's page; wry hands a preview's Command keys to the app menu.
        await press("a")
        await sleep(800)
        const typed = await seenKeys()
        expect(typed === "a", `A in the preview reached its page as ${typed}`)
        await press("mod+k")
        const opened = await changes(1)
        expect(opened.length === 1 && opened[0] === "palette true", `Cmd+K in the preview gave ${JSON.stringify(opened)}`)
        // The palette covers the preview, which hides until it closes.
        await page(`const { set } = await import("/src/app/store.ts"); set({ palette: false }); await frame(300); return true`)
        await settle({ [tab]: await page<Box>(`return ${BROWSER_FRAME_BOX}`) })
        await press("mod+b")
        await changes(3)
        await press("mod+b")
        const toggled = (await changes(4)).slice(2)
        expect(toggled.length === 2 && toggled[0] === `list ${String(!sidebar)}` && toggled[1] === `list ${String(sidebar)}`, `Cmd+B twice in the preview gave ${JSON.stringify(toggled)}`)
      } finally {
        await page(`window.__e2eUnsubscribe(); return true`)
      }
      return "A reached the preview's page; from the preview Cmd+K opened the palette once, Cmd+B hid and showed the threads list"
    })
  }

  await check("closing the tab closes its preview", async () => {
    await page(`const { closePanelTab } = await import("/src/app/panels.ts"); closePanelTab(${JSON.stringify(threadId)}, ${JSON.stringify(tab)}); return true`)
    const deadline = Date.now() + 10_000
    while ((await frames())[tab] !== undefined) {
      expect(Date.now() < deadline, "the preview is still open")
      await sleep(250)
    }
    return "gone"
  })
}

/** Settings > Permissions > Computer use as the running Linux session has it. */
const computerSettingsText = `
  const { openComputerSettings } = await import("/src/ui/shell/revealSetting.ts")
  const { set } = await import("/src/app/store.ts")
  openComputerSettings()
  const text = await until(() => document.querySelector('[data-setting="computer-use"]')?.innerText, 15000, "the computer use settings")
  set({ settings: false })
  return text`

/** Computer use on Wayland: agents get only the window the person shared, and the reason when they cannot. */
async function waylandComputerChecks(page: PageRunner): Promise<void> {
  await check("on Wayland agents may use only a shared window, and are told why when there is none", async () => {
    const seen = await page<Record<string, unknown>>(`
      const act = async (action, params) => (await invoke("computer_act", { action, params })).ok ?? {}
      const access = (await invoke("computer_access", {})).ok
      const apps = await act("apps", {})
      const shot = await act("screenshot", { app: "Shared window" })
      const other = await act("screenshot", { app: "Runrail" })
      const settings = await (async () => { ${computerSettingsText} })()
      return { access, apps: apps.result?.text, shot: shot.code, said: shot.message, other: other.code, settings }`, 60_000)
    const access = seen.access as { readonly supported?: boolean; readonly session?: string; readonly portal?: string; readonly reason?: string } | undefined
    expect(access?.session === "wayland", `the session is ${JSON.stringify(seen.access)}`)
    expect(seen.other === "COMPUTER_DENIED", `Runrail itself gave ${String(seen.other)}`)
    if (access?.portal === "missing") {
      const reason = access.reason ?? ""
      expect(!access.supported && reason.includes("portal"), `no reason given: ${JSON.stringify(access)}`)
      expect(seen.shot === "COMPUTER_OFF" && seen.said === reason && seen.apps === reason, `the tools gave ${String(seen.shot)}: ${String(seen.said)}; apps: ${String(seen.apps)}`)
      expect(String(seen.settings).includes(reason), `Settings shows ${String(seen.settings)}`)
      return "no portal here: computer_access, the tools (COMPUTER_OFF), and Settings give the same reason; Runrail itself refused"
    }
    expect(access?.portal === "ready" && seen.shot === "COMPUTER_PERMISSION", `with a portal and no window shared the tools gave ${String(seen.shot)}`)
    expect(String(seen.settings).includes("Share a window"), `Settings shows ${String(seen.settings)}`)
    return "a portal and no window shared: the tools ask for one (COMPUTER_PERMISSION), Settings offers to share; Runrail itself refused"
  })
}

/** Computer use on X11: xev stands in for an allowed app and prints every event it gets. */
async function computerChecks(client: Automation, page: PageRunner): Promise<void> {
  if (process.platform === "linux" && process.env.WAYLAND_DISPLAY !== undefined) {
    await waylandComputerChecks(page)
    return
  }
  if (!x11Input || Bun.which("openbox") === null || Bun.which("xev") === null) {
    console.log(`- computer use through X11: skipped (${process.platform === "linux" ? "needs X11, openbox, and xev" : "Linux only"})`)
    return
  }
  // A window manager raises and focuses windows as a desktop does.
  const manager = spawn("openbox", [], { stdio: "ignore" })
  const xev = spawn("xev", ["-geometry", "360x240+600+300"], { stdio: ["ignore", "pipe", "ignore"] })
  let events = ""
  xev.stdout.on("data", (chunk: Buffer) => {
    events += chunk.toString("utf8")
  })
  try {
    await check("on X11 an agent sees, clicks, types, and scrolls in an allowed app, and in no other", async () => {
      expect((await client.dialog("accept")).ok, "an answer was not queued")
      const seen = await page<Record<string, unknown>>(`
        const act = async (action, params) => { const answer = await invoke("computer_act", { action, params }); return answer.ok ?? { ok: false, code: answer.code } }
        const running = await until(async () => ((await invoke("computer_running_apps", {})).ok ?? []).find((app) => app.bundleId === "xev"), 15000, "xev to open")
        const access = (await invoke("computer_access", {})).ok
        const refused = (await invoke("computer_allow", { bundleId: "xterm" })).code
        const allowed = ((await invoke("computer_allow", { bundleId: "xev" })).ok ?? []).map((app) => app.bundleId)
        const apps = await act("apps", {})
        const shot = await act("screenshot", { app: "xev" })
        let pixels = []
        if (shot.result?.image) {
          const bytes = Uint8Array.from(atob(shot.result.image.dataBase64), (char) => char.charCodeAt(0))
          const bitmap = await createImageBitmap(new Blob([bytes], { type: shot.result.image.mediaType }))
          const canvas = document.createElement("canvas")
          canvas.width = bitmap.width
          canvas.height = bitmap.height
          const context = canvas.getContext("2d")
          context.drawImage(bitmap, 0, 0)
          // xev's window is white, with a black-edged box at 10,10.
          pixels = [[5, 5], [11, 35]].map(([x, y]) => [...context.getImageData(x, y, 1, 1).data].slice(0, 3))
        }
        const click = await act("click", { app: "xev", x: 200, y: 150 })
        const typed = await act("type", { app: "xev", text: "hé" })
        const key = await act("key", { app: "xev", key: "Return", modifiers: ["control"] })
        const scrolled = await act("scroll", { app: "xev", x: 200, y: 150, direction: "down", amount: 2 })
        const outside = await act("click", { app: "xev", x: 500, y: 150 })
        const other = await act("screenshot", { app: "Runrail" })
        await invoke("computer_disallow", { bundleId: "xev" })
        const removed = await act("screenshot", { app: "xev" })
        const settings = await (async () => { ${computerSettingsText} })()
        return { running, access, refused, allowed, apps: apps.result?.text, shot: shot.result?.text ?? shot.code, pixels, click: click.result?.text ?? click.code, typed: typed.result?.text ?? typed.code, key: key.result?.text ?? key.code, scrolled: scrolled.result?.text ?? scrolled.code, outside: outside.code, other: other.code, removed: removed.code, settings }`, 120_000)
      const access = seen.access as { readonly supported?: boolean; readonly session?: string } | undefined
      expect(access?.supported === true && access.session === "x11", `computer use is off: ${JSON.stringify(seen.access)}`)
      expect((seen.running as { readonly never?: boolean } | undefined)?.never === false, "xev is not an app agents may be given")
      expect(seen.refused === "COMPUTER_APP_REFUSED", `a terminal could be allowed: ${String(seen.refused)}`)
      expect((seen.allowed as readonly string[]).includes("xev") && String(seen.apps).includes("(xev)"), `xev was not allowed: ${String(seen.apps)}`)
      expect(String(seen.shot).includes("360 by 240 pixels"), `the screenshot is ${String(seen.shot)}`)
      const [white = [], black = []] = seen.pixels as number[][]
      expect(white.every((value) => value > 220) && black.every((value) => value < 60), `the screenshot shows ${JSON.stringify(seen.pixels)}, not xev's window`)
      const asked = ((await client.dialogs()).value as readonly { readonly title: string }[]).some((entry) => entry.title === "Let agents use Xev?")
      expect(asked, "the app was allowed without the person's dialog")
      for (const done of ["click", "typed", "key", "scrolled"]) expect(String(seen[done]).includes("in Xev."), `${done} gave ${String(seen[done])}`)
      await sleep(500)
      expect(/ButtonPress event[^]*?\(200,150\)[^]*?button 1,/.test(events), "xev saw no click at 200,150")
      expect(events.includes("keysym 0x68, h") && events.includes("keysym 0xe9, eacute"), "xev did not get the typed h and é")
      expect(/state 0x4, keycode \d+ \(keysym 0xff0d, Return\)/.test(events), "xev did not get Control+Return")
      expect((events.match(/button 5,/g) ?? []).length >= 2, "xev did not get two steps of scrolling down")
      expect(seen.outside === "COMPUTER_DENIED" && seen.other === "COMPUTER_DENIED" && seen.removed === "COMPUTER_DENIED", `outside the window ${String(seen.outside)}, Runrail ${String(seen.other)}, after removal ${String(seen.removed)}`)
      const settings = String(seen.settings)
      expect(settings.includes("X11 session") && !settings.includes("System Settings"), `Settings shows ${settings}`)
      return "allowed through the dialog (a terminal refused); screenshot 360x240 shows xev; click, typing (h, é), Control+Return, and scrolling reached xev; a point outside it, Runrail, and xev once removed were refused; Settings shows the X11 session"
    })
  } finally {
    xev.kill()
    manager.kill()
  }
}

let crashed: unknown
const started = await main().catch((error: unknown) => {
  crashed = error
  return undefined
})
await sleep(2000)
await check("nothing is left running", async () => {
  const left = leftovers()
  expect(started === undefined || !groupAlive(started), "tauri dev or the app is still running")
  expect(left.length === 0, left.join(" | "))
  return "app and engines stopped"
})
const failed = results.filter((result) => !result.ok)
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} checks passed`)
for (const result of results) console.log(`${result.ok ? "ok  " : "FAIL"} ${result.name}: ${result.detail}`)
if (crashed !== undefined) console.log(`\nThe run stopped early: ${crashed instanceof Error ? crashed.message : String(crashed)}`)
if (failed.length > 0 || crashed !== undefined) {
  console.log(`\nKept for a look: ${tmp} (app log: ${log})`)
  process.exit(1)
}
rmSync(tmp, { recursive: true, force: true })

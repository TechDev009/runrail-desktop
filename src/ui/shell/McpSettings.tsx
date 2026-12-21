import { ArrowLeft, Cable, CircleAlert, CircleCheck, Download, KeyRound, MoreHorizontal, Plus, Search, Sparkles, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useShallow } from "zustand/react/shallow"
import { confirmAction, openDialog } from "../../app/actions"
import { applyMcpVariables, checkMcpServer, clearMcpApp, listMcpVariables, variableNames, HOSTED_SERVERS, joinArgs, listMcpSignIns, mcpFailureText, removeMcpServer, saveMcpServer, setMcpApp, setMcpEnabled, signInAddress, signInMcpServer, signOutMcpServer, signsIn, splitArgs, useMcpServers, type McpApp, type McpSignIn, type McpStatus } from "../../app/mcp"
import { useWords } from "../../app/platformWords"
import type { SignInRun, SignInView } from "../../app/signIn"
import { projectRpc, restartEngines } from "../../app/engines"
import { GRANT_LABELS, GRANT_ROLES, grantOf, GRANTS, mcpKey, ROLE_DEFAULTS, setGrant } from "../../app/integrations"
import type { IntegrationGrant } from "../../app/persist"
import { nifraOn, NIFRA_SETTING_HINT } from "../../app/nifra"
import { fcgOn, FCG_SETTING_HINT } from "../../app/fcg"
import { setPrefs, toast, useApp } from "../../app/store"
import { toHostError, type McpServer } from "../../host"
import { basename, plural } from "../../lib/format"
import { fuzzyScore } from "../../lib/fuzzy"
import { parseList, parseOr, PiRuntimeStatusSchema, PluginEntrySchema } from "../../protocol/schemas"
import { Button, cx, Menu, Segmented, Select, Spinner, Tabs, Toggle } from "../common"
import { signInProblem } from "../connections/text"
import { ExtensionsView } from "../views/Extensions"
import { ConnectorsSection } from "../views/Integrations"
import { McpRegistryPanel } from "../views/MarketplaceTabs"

type UnifiedTab = "connectors" | "mcp" | "plugins"
type McpSubTab = "installed" | "marketplace"

/**
 * Settings → Connectors & MCP. Built-in service connectors plus custom MCP servers.
 * The host keeps the MCP list and shows its own confirmation, with the exact command or address,
 * before it saves one; nothing typed here starts a program or sends a request by itself.
 */

const NAME = /^[a-z][a-z0-9_-]{0,31}$/
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const URL_SHAPE = /^(https:\/\/[^\s/@]+|http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?)(\/\S*)?$/

interface Draft {
  readonly name: string
  readonly transport: "program" | "address"
  readonly commandLine: string
  readonly env: string
  readonly url: string
  readonly bearerEnv: string
  /** "all", or the project folder the server is kept for. */
  readonly scope: string
}

const EMPTY: Draft = { name: "", transport: "program", commandLine: "", env: "", url: "", bearerEnv: "", scope: "all" }

/** The variable names the draft would give the server, as far as they are valid. */
function draftVariableNames(draft: Draft): readonly string[] {
  return variableNames({
    url: draft.transport === "address" ? draft.url : undefined,
    env: draft.env.split(/[\s,]+/).filter((entry) => entry.length > 0),
    ...(draft.bearerEnv.trim().length === 0 ? {} : { bearerEnv: draft.bearerEnv.trim() }),
  })
}

function draftOf(server: McpServer): Draft {
  return {
    name: server.name,
    transport: server.url === undefined ? "program" : "address",
    commandLine: server.url === undefined ? joinArgs([server.command, ...server.args]) : "",
    env: server.env.join(", "),
    url: server.url ?? "",
    bearerEnv: server.bearerEnv ?? "",
    scope: server.project ?? "all",
  }
}

/** The draft as a server, or the first thing wrong with it, worded for the form. */
export function parseDraft(draft: Draft, enabled: boolean): McpServer | string {
  const name = draft.name.trim()
  if (!NAME.test(name)) return "Name: lowercase letters, digits, - or _, starting with a letter."
  const scope = draft.scope === "all" ? {} : { project: draft.scope }
  if (draft.transport === "address") {
    const url = draft.url.trim()
    if (!URL_SHAPE.test(url)) return "Address: https, or http only for a server on this computer, with no user name or password in it."
    const bearerEnv = draft.bearerEnv.trim()
    // The entry is not echoed back: a pasted value may be the token itself.
    if (bearerEnv.length > 0 && !ENV_NAME.test(bearerEnv)) return "Token variable: a name only, such as LINEAR_API_KEY. The token stays in your shell."
    return { name, command: "", args: [], env: [], url, ...(bearerEnv.length === 0 ? {} : { bearerEnv }), ...scope, enabled }
  }
  const [command, ...args] = splitArgs(draft.commandLine.trim())
  if (command === undefined || command.length === 0) return "Enter the command that starts the server."
  if (command.startsWith("-") || /\s/.test(command)) return "The command must start with a program name or path."
  if (args.length > 32) return "At most 32 arguments."
  const env = draft.env.split(/[\s,]+/).filter((entry) => entry.length > 0)
  const bad = env.find((entry) => !ENV_NAME.test(entry))
  // The entry is not echoed back: a pasted value may be the secret itself.
  if (bad !== undefined) return "Variables: list names only, such as GITHUB_TOKEN. The values stay in your shell and are never saved here."
  if (env.length > 16) return "At most 16 variables."
  return { name, command, args, env, ...scope, enabled }
}

interface FormProject {
  readonly name: string
  readonly path: string
}

function Form({ id, initial, previous, enabled, project, onDone, onDraftChange, onSavingChange, hideActions }: { readonly id: string; readonly initial: Draft; readonly previous?: string; readonly enabled: boolean; readonly project: FormProject | undefined; readonly onDone: (servers: readonly McpServer[]) => void; readonly onDraftChange?: (draft: Draft) => void; readonly onSavingChange?: (saving: boolean) => void; readonly hideActions?: boolean }) {
  const [draft, setDraft] = useState(initial)
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const words = useWords()
  const [values, setValues] = useState<Readonly<Record<string, string>>>({})
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set())
  const [forgotten, setForgotten] = useState<ReadonlySet<string>>(new Set())
  const names = draftVariableNames(draft)
  useEffect(() => {
    if (previous === undefined) return
    let live = true
    listMcpVariables(previous, variableNames({ url: initial.transport === "address" ? initial.url : undefined, env: initial.env.split(/[\s,]+/).filter((entry) => entry.length > 0), ...(initial.bearerEnv.length === 0 ? {} : { bearerEnv: initial.bearerEnv }) }))
      .then((names) => live && setSaved(names))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [previous]) // eslint-disable-line react-hooks/exhaustive-deps -- the saved keys are read once for the server being edited
  const renamed = previous !== undefined && previous !== draft.name.trim()
  const kept = (name: string): boolean => !renamed && saved.has(name) && !forgotten.has(name)
  const submit = (): void => {
    const parsed = parseDraft(draft, enabled)
    if (typeof parsed === "string") return setError(parsed)
    const typed = Object.fromEntries(names.flatMap((name) => ((values[name] ?? "").trim().length === 0 ? [] : [[name, (values[name] ?? "").trim()] as const])))
    if (Object.values(typed).some((value) => value.length > 4_096 || /[\0-\x1f\x7f]/.test(value))) return setError("A value is too long, or has a line break. Paste the key on its own.")
    setError(undefined)
    setSaving(true)
    onSavingChange?.(true)
    saveMcpServer(parsed, previous)
      .then(async (servers) => {
        try {
          // A renamed server leaves its old keys behind; they are cleared, so re-entering is needed.
          if (renamed) await applyMcpVariables(previous, {}, [...saved])
          const stale = renamed ? [] : [...saved].filter((name) => forgotten.has(name) || !names.includes(name))
          await applyMcpVariables(parsed.name, typed, stale.filter((name) => typed[name] === undefined))
        } catch (caught) {
          toast("error", `${parsed.name} saved, but its keys were not: ${toHostError(caught).message}`)
        }
        onDone(servers)
        toast("success", `${parsed.name} saved. Threads pick it up when their agent next starts.`)
      })
      .catch((caught: unknown) => {
        const failure = toHostError(caught)
        if (failure.code !== "MCP_DECLINED") setError(failure.message)
      })
      .finally(() => {
        setSaving(false)
        onSavingChange?.(false)
      })
  }
  useEffect(() => {
    onDraftChange?.(draft)
  }, [draft, onDraftChange])
  return (
    <form
      id={id}
      className="entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <label className="entry-field">
        <span className="entry-field-label">Name</span>
        <input className="input" value={draft.name} maxLength={32} placeholder="github" spellCheck={false} autoFocus={previous === undefined} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
        <span className="entry-field-hint">Its tools show up as name.tool.</span>
      </label>
      <div className="entry-field">
        <span className="entry-field-label">Runs as</span>
        <Segmented
          label="Runs as"
          value={draft.transport}
          onChange={(transport) => setDraft({ ...draft, transport })}
          options={[
            { value: "program", label: "A program on this computer" },
            { value: "address", label: "A remote address" },
          ]}
        />
      </div>
      {draft.transport === "program" ? (
        <>
          <label className="entry-field">
            <span className="entry-field-label">Command</span>
            <input className="input mono" value={draft.commandLine} maxLength={8_192} placeholder="npx -y @modelcontextprotocol/server-github" spellCheck={false} onChange={(event) => setDraft({ ...draft, commandLine: event.target.value })} />
            <span className="entry-field-hint">A local server that speaks MCP over standard input and output. It runs in the thread's project folder.</span>
          </label>
          <label className="entry-field">
            <span className="entry-field-label">Variables from your shell</span>
            <input className="input mono" value={draft.env} maxLength={1_200} placeholder="GITHUB_PERSONAL_ACCESS_TOKEN" spellCheck={false} onChange={(event) => setDraft({ ...draft, env: event.target.value })} />
            <span className="entry-field-hint">Names only, comma separated. The server gets each value from the keys you keep below, or else from the environment Runrail starts with.</span>
          </label>
        </>
      ) : (
        <>
          <label className="entry-field">
            <span className="entry-field-label">Address</span>
            <input className="input mono" value={draft.url} maxLength={2_048} placeholder="https://mcp.linear.app/mcp" spellCheck={false} onChange={(event) => setDraft({ ...draft, url: event.target.value })} />
            <span className="entry-field-hint">A server that speaks MCP over HTTP. Plain http is allowed only for a server on this computer.</span>
          </label>
          <label className="entry-field">
            <span className="entry-field-label">Token variable (optional)</span>
            <input className="input mono" value={draft.bearerEnv} maxLength={64} placeholder="LINEAR_API_KEY" spellCheck={false} onChange={(event) => setDraft({ ...draft, bearerEnv: event.target.value })} />
            <span className="entry-field-hint">The variable that holds the server's access token, sent to this address only. Keep its value below, or set it in your shell. Leave it empty for a server you sign in to in the browser.</span>
          </label>
        </>
      )}
      {names.length > 0 && (
        <div className="entry-field" data-setting="mcp-keys">
          <span className="entry-field-label">Keys kept in your {words.keychain}</span>
          <div className="entry-secrets">
            {names.map((name) => (
              <div key={name} className="entry-secret-row">
                <code className="entry-secret-name">{name}</code>
                <input
                  className="input mono"
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={4_096}
                  aria-label={`Value for ${name}`}
                  value={values[name] ?? ""}
                  placeholder={kept(name) ? "Saved. Type to replace it." : "Paste the value (optional)"}
                  onChange={(event) => setValues({ ...values, [name]: event.target.value })}
                />
                {kept(name) && (
                  <Button size="sm" type="button" onClick={() => setForgotten(new Set([...forgotten, name]))}>
                    Forget
                  </Button>
                )}
              </div>
            ))}
          </div>
          <span className="entry-field-hint">
            {renamed && saved.size > 0 ? "Renaming this server forgets its saved keys, so enter them again. " : ""}
            Saved in the {words.keychain}, never in the server list, and handed only to this server when it starts. A value kept here wins over the same variable in your shell.
          </span>
        </div>
      )}
      {(project !== undefined || draft.scope !== "all") && (
        <label className="entry-field">
          <span className="entry-field-label">Use in</span>
          <Select value={draft.scope} onChange={(next) => setDraft({ ...draft, scope: next })} label="Use in">
            <option value="all">Every project</option>
            {project !== undefined && <option value={project.path}>{project.name} only</option>}
            {draft.scope !== "all" && draft.scope !== project?.path && <option value={draft.scope}>{basename(draft.scope)} only</option>}
          </Select>
        </label>
      )}
      {error !== undefined && (
        <p className="setting-hint is-error" role="alert">
          {error}
        </p>
      )}
      {hideActions !== true && (
        <div className="entry-form-actions">
          <span className="entry-field-hint">You confirm the exact {draft.transport === "program" ? "command" : "address"} in the next step.</span>
          <Button size="sm" variant="primary" type="submit" loading={saving}>
            {previous === undefined ? "Add server" : "Save"}
          </Button>
        </div>
      )}
    </form>
  )
}

function whereItRuns(server: McpServer): string {
  return server.url ?? joinArgs([server.command, ...server.args])
}

function StatusLine({ server, status, checking }: { readonly server: McpServer; readonly status: McpStatus | undefined; readonly checking: boolean }) {
  if (checking)
    return (
      <span className="settings-pill">
        <Spinner size={10} /> Checking…
      </span>
    )
  if (!server.enabled) return <span className="settings-pill is-off">Off</span>
  if (status === undefined) return null
  if (status.state === "ready")
    return (
      <span className="settings-pill is-ok">
        <CircleCheck size={11} /> {plural(status.tools, "tool")}
      </span>
    )
  return (
    <span className="settings-pill is-failed" title={status.code}>
      <CircleAlert size={11} /> {mcpFailureText(status.code)}
    </span>
  )
}

/** Where a server's browser sign-in stands, in the row that started it. */
function SigningIn({ view, onOpen, onCancel }: { readonly view: SignInView; readonly onOpen: () => void; readonly onCancel: () => void }) {
  return (
    <span className="entry-status" role="status">
      <Spinner size={12} /> {view.phase === "finishing" ? "Finishing the sign-in…" : view.phase === "browser" ? "Finish signing in on the page that opened in your browser." : "Starting the sign-in…"}
      {view.phase === "browser" && (
        <Button size="sm" onClick={onOpen}>
          Open the page again
        </Button>
      )}
      {view.phase !== "finishing" && (
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
      )}
    </span>
  )
}

const APP_ID = /^[\x21-\x7e]{1,512}$/

/**
 * The app a server signs in with, for an authorization server that registers none: the person
 * registers one there and names it here. Its secret goes to the keychain through the host.
 */
function AppForm({ server, app, onSaved, onCancel }: { readonly server: McpServer & { readonly url: string }; readonly app: McpApp | undefined; readonly onSaved: () => void; readonly onCancel: () => void }) {
  const words = useWords()
  const [clientId, setClientId] = useState(app?.id ?? "")
  const [secret, setSecret] = useState("")
  const [port, setPort] = useState(app?.callbackPort === undefined ? "" : String(app.callbackPort))
  const [error, setError] = useState<string | undefined>()
  const [saving, setSaving] = useState(false)
  const submit = (): void => {
    const id = clientId.trim()
    if (!APP_ID.test(id)) return setError("App ID: the ID the provider showed when you registered the app, with no spaces.")
    const callbackPort = port.trim().length === 0 ? undefined : Number(port.trim())
    if (callbackPort !== undefined && (!Number.isInteger(callbackPort) || callbackPort < 1_024 || callbackPort > 65_535)) return setError("Callback port: a number from 1024 to 65535, or empty for any port.")
    setError(undefined)
    setSaving(true)
    setMcpApp(server.url, { clientId: id, ...(callbackPort === undefined ? {} : { callbackPort }), ...(secret.trim().length === 0 ? {} : { secret: secret.trim() }) })
      .then(() => {
        setSecret("")
        onSaved()
      })
      .catch((caught: unknown) => setError(toHostError(caught).message))
      .finally(() => setSaving(false))
  }
  const callback = `http://127.0.0.1${port.trim().length === 0 ? "" : `:${port.trim()}`}/callback`
  return (
    <form
      className="entry-form"
      onSubmit={(event) => {
        event.preventDefault()
        submit()
      }}
    >
      <p className="setting-hint">
        {server.name}'s provider does not let apps register themselves, so sign-in needs an app you register there. Register an OAuth app with <code>{callback}</code> as its callback address, then enter its ID here.
      </p>
      <label className="entry-field">
        <span className="entry-field-label">App ID</span>
        <input className="input mono" value={clientId} maxLength={512} spellCheck={false} autoComplete="off" autoFocus onChange={(event) => setClientId(event.target.value)} />
      </label>
      <label className="entry-field">
        <span className="entry-field-label">App secret (if it has one)</span>
        <input className="input" type="password" value={secret} maxLength={4_096} spellCheck={false} autoComplete="off" placeholder={app?.secret === true && app.id === clientId.trim() ? "Kept. Leave empty to keep it." : ""} onChange={(event) => setSecret(event.target.value)} />
        <span className="entry-field-hint">Kept in the {words.keychain} and sent only to the provider's token address.</span>
      </label>
      <label className="entry-field">
        <span className="entry-field-label">Callback port (optional)</span>
        <input className="input mono" value={port} inputMode="numeric" maxLength={5} placeholder="Any" spellCheck={false} onChange={(event) => setPort(event.target.value)} />
        <span className="entry-field-hint">Only when the app was registered with a fixed port.</span>
      </label>
      {error !== undefined && (
        <p className="setting-hint is-error" role="alert">
          {error}
        </p>
      )}
      <div className="entry-form-actions">
        <Button size="sm" type="button" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" loading={saving}>
          Save and sign in
        </Button>
      </div>
    </form>
  )
}

function hasCustomRoleGrants(grants: ReturnType<typeof useApp.getState>["prefs"]["integrationGrants"], serverName: string): boolean {
  const key = mcpKey(serverName)
  return GRANT_ROLES.some(({ role }) => grantOf(grants, role, key) !== ROLE_DEFAULTS[role])
}

function McpRoleGrants({ serverName }: { readonly serverName: string }) {
  const grants = useApp((state) => state.prefs.integrationGrants)
  const key = mcpKey(serverName)
  return (
    <section className="settings-card" data-setting="mcp-role-grants">
      <div className="settings-card-row">
        <div className="settings-card-row-copy">
          <div className="settings-card-row-title">Permissions by role</div>
          <span className="settings-card-row-hint">
            Off hides this server, Read exposes only confirmed read-only tools, Ask waits before every call, and Write still asks before writes.
          </span>
        </div>
      </div>
      {GRANT_ROLES.map(({ role, label }) => {
        const value = grantOf(grants, role, key)
        return (
          <div key={role} className="settings-card-row">
            <span className="settings-card-row-title">{label}</span>
            <Select
              className={cx("select-sm integrations-grant", `is-${value}`)}
              label={`${serverName} for ${label}`}
              value={value}
              onChange={(next) => setGrant(role, key, next as IntegrationGrant)}
            >
              {GRANTS.map((grant) => (
                <option key={grant} value={grant}>
                  {GRANT_LABELS[grant]}
                </option>
              ))}
            </Select>
          </div>
        )
      })}
    </section>
  )
}

function ReadOnlyToolsEditor({
  server,
  projectId,
  status,
  checking,
  onCheck,
  onSaved,
}: {
  readonly server: McpServer
  readonly projectId: string | undefined
  readonly status: McpStatus | undefined
  readonly checking: boolean
  readonly onCheck: () => void
  readonly onSaved: (servers: readonly McpServer[]) => void
}) {
  const initial = server.readOnlyTools ?? []
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(initial))
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setSelected(new Set(server.readOnlyTools ?? []))
  }, [server.name, server.readOnlyTools])

  const discovered = status?.toolDetails ?? []
  const allNames = [...new Set([...discovered.map((t) => t.name), ...selected])]
  const hintMap = new Map(discovered.map((t) => [t.name, t]))
  const dirty =
    selected.size !== initial.length ||
    initial.some((name) => !selected.has(name))

  const toggle = (name: string): void => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }

  const save = (): void => {
    setSaving(true)
    const nextList = [...selected].sort()
    saveMcpServer({ ...server, readOnlyTools: nextList }, server.name)
      .then((list) => {
        onSaved(list)
        toast("success", `Updated read-only tools for ${server.name}.`)
      })
      .catch((caught: unknown) => toast("error", toHostError(caught).message))
      .finally(() => setSaving(false))
  }

  return (
    <section className="settings-card" data-setting="mcp-readonly-tools">
      <div className="settings-card-row">
        <div className="settings-card-row-copy">
          <div className="settings-card-row-title">Read-only tools</div>
          <span className="settings-card-row-hint">
            Only tools you confirm here run without asking and remain available to roles set to Read (such as Planner and Reviewer).
          </span>
        </div>
        <Button
          size="sm"
          loading={checking}
          disabled={projectId === undefined || checking}
          title={projectId === undefined ? "Open a project to check tools" : "Start once and list tools"}
          onClick={onCheck}
        >
          Check tools
        </Button>
      </div>
      {allNames.length === 0 ? (
        <div className="settings-card-row">
          <span className="settings-card-row-hint">No tools listed yet. Click Check tools to discover them.</span>
        </div>
      ) : (
        <>
          {allNames.map((name) => {
            const info = hintMap.get(name)
            const suggested = info?.readOnlyHint === true && info.destructiveHint !== true
            const destructive = info?.destructiveHint === true
            return (
              <label key={name} className="settings-card-row">
                <span className="settings-card-row-main">
                  <input
                    type="checkbox"
                    checked={selected.has(name)}
                    onChange={() => toggle(name)}
                  />
                  <code className="entry-secret-name">{name}</code>
                  {suggested && !destructive && <span className="settings-pill is-ok">Suggested read-only</span>}
                  {destructive && <span className="settings-pill is-failed">Destructive</span>}
                </span>
              </label>
            )
          })}
          {dirty && (
            <div className="settings-card-row">
              <span className="settings-card-row-hint">{plural(selected.size, "tool")} selected</span>
              <Button size="sm" variant="primary" loading={saving} onClick={save}>
                Save read-only tools
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}

export function McpSection() {
  const { servers, loading, error, set } = useMcpServers()
  const project = useApp(useShallow((state) => state.projects.find((item) => item.id === (state.layout.activeProjectId ?? state.projects[0]?.id))))
  const [editing, setEditing] = useState<string | "new" | undefined>()
  const [statuses, setStatuses] = useState<Readonly<Record<string, McpStatus>>>({})
  const [checking, setChecking] = useState<string | undefined>()
  // Undefined until the engine answers; an engine without a credential store offers no sign-in.
  const [known, setKnown] = useState<ReadonlyMap<string, McpSignIn> | undefined>()
  const [signing, setSigning] = useState<{ readonly name: string; readonly view: SignInView } | undefined>()
  const [appFor, setAppFor] = useState<string | undefined>()
  const [connecting, setConnecting] = useState<string | undefined>()
  const [seed, setSeed] = useState<Draft>(EMPTY)
  const [formSaving, setFormSaving] = useState(false)
  const [formTransport, setFormTransport] = useState<"program" | "address">("program")
  const [tab, setTab] = useState<UnifiedTab>("connectors")
  const [mcpSubTab, setMcpSubTab] = useState<McpSubTab>("installed")
  const [mcpQuery, setMcpQuery] = useState("")
  const [pluginInstallOpen, setPluginInstallOpen] = useState(false)
  const [pluginCount, setPluginCount] = useState<number | undefined>(undefined)
  const run = useRef<SignInRun | undefined>(undefined)
  const nifra = useApp((state) => nifraOn(state.prefs))
  const fcg = useApp((state) => fcgOn(state.prefs))
  const grants = useApp((state) => state.prefs.integrationGrants)
  const handleCountsChange = useCallback((counts: { readonly plugins: number | undefined; readonly packages: number | undefined }) => {
    setPluginCount((current) => (current === counts.plugins ? current : counts.plugins))
  }, [])
  const handleDraftChange = useCallback((draft: Draft) => {
    setFormTransport(draft.transport)
  }, [])
  useEffect(() => {
    const id = project?.id
    if (id === undefined) {
      setPluginCount(undefined)
      return
    }
    let live = true
    Promise.all([
      projectRpc(id, "plugin.list")
        .then((value) => parseList(PluginEntrySchema, value).length)
        .catch(() => 0),
      projectRpc(id, "plugin.pi.status")
        .then((value) => {
          const status = parseOr(PiRuntimeStatusSchema, value)
          if (status === undefined) return 0
          const activePaths = new Set(status.extensions.map((ext) => ext.path).filter((p): p is string => p !== undefined))
          const inactiveDiscovered = status.discovered.filter((p) => !activePaths.has(p))
          return status.installedPackages.length + status.extensions.length + inactiveDiscovered.length
        })
        .catch(() => 0),
    ]).then(([nativeCount, piCount]) => {
      if (live) setPluginCount(nativeCount + piCount)
    })
    return () => {
      live = false
    }
  }, [project?.id])

  const refreshSignIns = (): void => {
    listMcpSignIns()
      .then(setKnown)
      .catch(() => setKnown(undefined))
  }
  const entryOf = (server: McpServer): McpSignIn | undefined => (server.url === undefined ? undefined : known?.get(signInAddress(server.url)))
  useEffect(refreshSignIns, [])
  // Leaving the page ends a sign-in still waiting, so none keeps a callback port open behind it.
  useEffect(() => () => void run.current?.cancel(), [])

  const check = (name: string): void => {
    if (project === undefined) return
    setChecking(name)
    checkMcpServer(project.id, name)
      .then((status) => setStatuses((current) => ({ ...current, [name]: status })))
      .catch((caught: unknown) => toast("error", `Check failed: ${toHostError(caught).message}`))
      .finally(() => setChecking(undefined))
  }

  const signIn = (server: McpServer & { readonly url: string }): void => {
    void run.current?.cancel()
    run.current = signInMcpServer(server, (view) => {
      setSigning({ name: server.name, view })
      if (view.phase === "done") {
        setSigning(undefined)
        // Shown at once; the engine's own list follows.
        const address = signInAddress(server.url)
        setKnown((current) => new Map([...(current ?? []), [address, { ...(current?.get(address) ?? { url: address, updatedAt: Date.now() }), signedIn: true }]]))
        refreshSignIns()
        toast("success", `Signed in to ${server.name}. Threads use it when their agent next starts.`)
        if (project !== undefined && (server.project === undefined || server.project === project.path)) check(server.name)
      } else if (view.phase === "failed" && view.code === "AUTH_CLIENT_REQUIRED") {
        // The form says what is needed; a toast would only repeat it.
        setSigning(undefined)
        setAppFor(server.name)
      } else if (view.phase === "failed") {
        setSigning(undefined)
        const problem = signInProblem(view.code)
        toast("error", `${problem.title}. ${problem.next} (${view.code ?? "AUTH_FAILED"})`)
      } else if (view.phase === "cancelled") setSigning(undefined)
    })
  }

  /** Saves a hosted server after the host's confirmation, then starts its browser sign-in. */
  const connectHosted = (hosted: (typeof HOSTED_SERVERS)[number]): void => {
    const server: McpServer = { name: hosted.name, command: "", args: [], env: [], url: hosted.url, enabled: true }
    setConnecting(hosted.name)
    saveMcpServer(server, undefined)
      .then((list) => {
        set(list)
        signIn({ ...server, url: hosted.url })
      })
      .catch((caught: unknown) => {
        const failure = toHostError(caught)
        if (failure.code !== "MCP_DECLINED") toast("error", failure.message)
      })
      .finally(() => setConnecting(undefined))
  }

  const forgetApp = (server: McpServer & { readonly url: string }): void => {
    clearMcpApp(server.url)
      .then(() => {
        refreshSignIns()
        toast("success", `${server.name} no longer signs in with your app.`)
      })
      .catch((caught: unknown) => toast("error", toHostError(caught).message))
  }

  const signOut = (server: McpServer & { readonly url: string }): void => {
    signOutMcpServer(server.url)
      .then(() => {
        refreshSignIns()
        setStatuses(({ [server.name]: _dropped, ...rest }) => rest)
        toast("success", `Signed out of ${server.name}.`)
      })
      .catch((caught: unknown) => toast("error", toHostError(caught).message))
  }

  const availableHosted = HOSTED_SERVERS.filter((hosted) => !servers.some((server) => server.name === hosted.name || server.url === hosted.url))
  const visibleServers = useMemo(() => {
    const q = mcpQuery.trim()
    if (q.length === 0) return servers
    return servers.filter((server) => fuzzyScore(q, `${server.name} ${whereItRuns(server)}`) !== -1)
  }, [servers, mcpQuery])
  const visibleHosted = useMemo(() => {
    const q = mcpQuery.trim()
    if (q.length === 0) return availableHosted
    return availableHosted.filter((hosted) => fuzzyScore(q, `${hosted.label} ${hosted.name} ${hosted.url}`) !== -1)
  }, [availableHosted, mcpQuery])
  const editingTarget = editing === undefined || editing === "new" ? undefined : servers.find((server) => server.name === editing)
  if (tab === "mcp" && (editing === "new" || editingTarget !== undefined)) {
    const target = editing === "new" ? undefined : editingTarget
    return (
      <div className="settings-page" data-setting="mcp-servers">
        <div className="settings-head-row">
          <div className="settings-title-wrap">
            <Button
              size="sm"
              icon={<ArrowLeft size={14} />}
              onClick={() => setEditing(undefined)}
            >
              Back
            </Button>
            <h2>{target === undefined ? "Add MCP server" : `Edit ${target.name}`}</h2>
          </div>
        </div>
        <p className="settings-lead">
          {target === undefined
            ? "Add a local program or remote address that speaks Model Context Protocol."
            : "Update how Runrail connects to this server and which variables it receives."}
        </p>
        <Form
          id="mcp-server-form"
          initial={target === undefined ? seed : draftOf(target)}
          previous={target?.name}
          enabled={target?.enabled ?? true}
          project={project}
          hideActions
          onDraftChange={handleDraftChange}
          onSavingChange={setFormSaving}
          onDone={(list) => {
            set(list)
            setEditing(undefined)
            if (target !== undefined) setStatuses({})
          }}
        />
        {target !== undefined && (
          <>
            <McpRoleGrants serverName={target.name} />
            <ReadOnlyToolsEditor
              server={target}
              projectId={project?.id}
              status={statuses[target.name]}
              checking={checking === target.name}
              onCheck={() => check(target.name)}
              onSaved={(list) => {
                set(list)
                setStatuses({})
              }}
            />
          </>
        )}
        <div className="entry-form-actions">
          <span className="entry-field-hint">You confirm the exact {formTransport === "program" ? "command" : "address"} in the next step.</span>
          <Button size="sm" type="button" onClick={() => setEditing(undefined)} disabled={formSaving}>
            Cancel
          </Button>
          <Button size="sm" variant="primary" type="submit" form="mcp-server-form" loading={formSaving}>
            {target === undefined ? "Add server" : "Save"}
          </Button>
        </div>
      </div>
    )
  }
  return (
    <div className="settings-page" data-setting="mcp-servers">
      <div className="settings-head-row">
        <div className="settings-title-wrap">
          <h2>Connectors &amp; Extensions</h2>
        </div>
        {tab === "mcp" && (
          <div className="settings-head-actions">
            <Button
              size="sm"
              icon={<Download size={14} />}
              disabled={project === undefined || servers.length >= 16 || editing !== undefined}
              title={project === undefined ? "Open a project first" : "Servers set up in Claude Code, Codex, Cursor, and other tools"}
              onClick={() => project !== undefined && openDialog({ kind: "other-tools", section: "servers", projectId: project.id })}
              data-setting="mcp-import"
            >
              From other tools…
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              disabled={servers.length >= 16 || editing !== undefined}
              onClick={() => {
                setSeed(EMPTY)
                setEditing("new")
              }}
            >
              Add server
            </Button>
          </div>
        )}
        {tab === "plugins" && (
          <div className="settings-head-actions">
            <Button
              size="sm"
              variant="primary"
              icon={<Plus size={14} />}
              disabled={project === undefined}
              onClick={() => setPluginInstallOpen(true)}
            >
              Install plugin
            </Button>
          </div>
        )}
      </div>
      <p className="settings-lead">Built-in connectors, Model Context Protocol servers, and plugins for Runrail.</p>
      <Tabs
        label="Connectors and extensions"
        value={tab}
        onChange={setTab}
        options={[
          { value: "connectors", label: "Connectors" },
          { value: "mcp", label: "MCP", ...(loading ? {} : { count: servers.length }) },
          { value: "plugins", label: "Plugins", ...(pluginCount === undefined ? {} : { count: pluginCount }) },
        ]}
      />
      {tab === "connectors" && <ConnectorsSection onOpenMcp={() => setTab("mcp")} />}
      {tab === "plugins" && (
        <div data-setting="plugins-packages">
          <ExtensionsView
            embedded
            hideTabs
            hideToolbarActions
            tab="plugins"
            projectId={project?.id}
            installOpen={pluginInstallOpen}
            onInstallOpenChange={setPluginInstallOpen}
            onCountsChange={handleCountsChange}
          />
        </div>
      )}
      {tab === "mcp" && (
        <div className="integrations-extensions">
          <section className="ext-section">
            <div className="extensions-toolbar-row">
              <Tabs
                label="MCP view"
                value={mcpSubTab}
                onChange={setMcpSubTab}
                options={[
                  { value: "installed", label: "Installed", ...(loading ? {} : { count: servers.length }) },
                  { value: "marketplace", label: "Marketplace" },
                ]}
              />
            </div>
      {mcpSubTab === "marketplace" && (
        project !== undefined ? (
          <McpRegistryPanel projectId={project.id} />
        ) : (
          <div className="entry-empty">
            <Cable size={18} />
            <span>Open a project to search and install MCP servers from the registry.</span>
          </div>
        )
      )}
      {mcpSubTab === "installed" && (
      <>
      {!loading && error === undefined && (servers.length > 0 || availableHosted.length > 0) && (
        <div className="search-field">
          <Search size={14} />
          <input value={mcpQuery} placeholder="Filter MCP servers" aria-label="Filter MCP servers" onChange={(event) => setMcpQuery(event.target.value)} />
          {mcpQuery.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setMcpQuery("")}>
              <X size={12} />
            </button>
          )}
        </div>
      )}
      {(mcpQuery.trim().length === 0 || fuzzyScore(mcpQuery.trim(), "nifra mcp server") !== -1) && (
      <div className="settings-card" data-setting="nifra">
        <div className="settings-card-row">
          <div className="settings-card-row-main">
            <span className="entry-mark" aria-hidden="true">
              <Sparkles size={14} />
            </span>
            <div className="settings-card-row-copy">
              <div className="settings-card-row-title">
                <span>Nifra MCP server</span>
                <span className={cx("settings-pill", nifra ? "is-ok" : "is-off")}>{nifra ? "On" : "Off"}</span>
              </div>
              <span className="settings-card-row-hint">
                {NIFRA_SETTING_HINT}
              </span>
            </div>
          </div>
          <Toggle
            label="Nifra in Nifra projects"
            checked={nifra}
            onChange={(next) => {
              setPrefs({ nifra: next })
              restartEngines()
            }}
          />
        </div>
      </div>
      )}
      {(mcpQuery.trim().length === 0 || fuzzyScore(mcpQuery.trim(), "fast code graph fcg mcp server") !== -1) && (
      <div className="settings-card" data-setting="fcg">
        <div className="settings-card-row">
          <div className="settings-card-row-main">
            <span className="entry-mark" aria-hidden="true">
              <Sparkles size={14} />
            </span>
            <div className="settings-card-row-copy">
              <div className="settings-card-row-title">
                <span>Fast Code Graph (fcg) MCP server</span>
                <span className={cx("settings-pill", fcg ? "is-ok" : "is-off")}>{fcg ? "On" : "Off"}</span>
              </div>
              <span className="settings-card-row-hint">
                {FCG_SETTING_HINT}
              </span>
            </div>
          </div>
          <Toggle
            label="Fast Code Graph (fcg)"
            checked={fcg}
            onChange={(next) => {
              setPrefs({ fcg: next })
              restartEngines()
            }}
          />
        </div>
      </div>
      )}
      {loading ? (
        <div className="pane-loading">
          <Spinner size={12} /> Loading servers…
        </div>
      ) : error !== undefined ? (
        <p className="setting-hint is-error">{error}</p>
      ) : (
        <>
          {servers.length === 0 && editing !== "new" && mcpQuery.trim().length === 0 && (
            <div className="entry-empty">
              <Cable size={18} />
              <span>No servers yet. Add one to give the agent tools such as GitHub, a database, or your docs.</span>
            </div>
          )}
          {mcpQuery.trim().length > 0 && visibleServers.length === 0 && visibleHosted.length === 0 && fuzzyScore(mcpQuery.trim(), "nifra mcp server") === -1 && fuzzyScore(mcpQuery.trim(), "fast code graph fcg mcp server") === -1 && (
            <div className="entry-empty">
              <Search size={16} />
              <span>No MCP servers match “{mcpQuery.trim()}”.</span>
            </div>
          )}
          {visibleServers.length > 0 && (
            <ul className="entry-list">
              {visibleServers.map((server) =>
                appFor === server.name && server.url !== undefined ? (
                  <li key={server.name} className="entry-row is-editing">
                    <AppForm
                      server={{ ...server, url: server.url }}
                      app={entryOf(server)?.client}
                      onCancel={() => setAppFor(undefined)}
                      onSaved={() => {
                        setAppFor(undefined)
                        refreshSignIns()
                        signIn({ ...server, url: server.url! })
                      }}
                    />
                  </li>
                ) : (
                  <li key={server.name} className={cx("entry-row", !server.enabled && "is-off")}>
                    <span className="entry-mark" aria-hidden="true">
                      <Cable size={14} />
                    </span>
                    <span className="entry-text">
                      <span className="entry-head">
                        <span className="entry-name">{server.name}</span>
                        {signing?.name !== server.name && <StatusLine server={server} status={statuses[server.name]} checking={checking === server.name} />}
                        {server.project !== undefined && <span className="settings-pill">Only in {server.project === project?.path ? project.name : basename(server.project)}</span>}
                        {hasCustomRoleGrants(grants, server.name) && <span className="settings-pill is-accent">Custom permissions</span>}
                        {signsIn(server) && entryOf(server) !== undefined && (
                          <span className={cx("settings-pill", entryOf(server)?.signedIn === true && "is-ok")}>
                            {entryOf(server)?.signedIn === true ? (entryOf(server)?.client === undefined ? "Signed in" : "Signed in · your app") : "Your app"}
                          </span>
                        )}
                      </span>
                      <code className="entry-command" title={whereItRuns(server)}>
                        {whereItRuns(server)}
                      </code>
                      {signing?.name === server.name && (
                        <SigningIn view={signing.view} onOpen={() => void run.current?.open().catch((caught: unknown) => toast("error", `The page could not be opened. (${toHostError(caught).code})`))} onCancel={() => void run.current?.cancel()} />
                      )}
                    </span>
                    <span className="entry-actions">
                      {server.url !== undefined && signsIn(server) && known !== undefined && entryOf(server)?.signedIn !== true && signing?.name !== server.name && (
                        <Button size="sm" icon={<KeyRound size={12} />} disabled={signing !== undefined} title="Sign in to this server in your browser" onClick={() => signIn({ ...server, url: server.url! })}>
                          Sign in
                        </Button>
                      )}
                      <Button size="sm" disabled={project === undefined || checking !== undefined || (server.project !== undefined && server.project !== project.path)} title={project === undefined ? "Open a project to check a server" : server.project !== undefined && server.project !== project.path ? "Open its project to check it" : server.url === undefined ? "Start it once and list its tools" : "Connect once and list its tools"} onClick={() => check(server.name)}>
                        Check
                      </Button>
                      <Toggle
                        label={`Use ${server.name}`}
                        checked={server.enabled}
                        onChange={(enabled) => {
                          setMcpEnabled(server.name, enabled)
                            .then(set)
                            .catch((caught: unknown) => toast("error", toHostError(caught).message))
                        }}
                      />
                      <Menu
                        align="end"
                        width={180}
                        items={[
                          { id: "edit", label: "Edit", onSelect: () => setEditing(server.name) },
                          ...(server.url !== undefined && signsIn(server) && known !== undefined ? [{ id: "app", label: entryOf(server)?.client === undefined ? "Sign in with your own app…" : "Change your app…", onSelect: () => setAppFor(server.name) }] : []),
                          ...(server.url !== undefined && entryOf(server)?.client !== undefined ? [{ id: "forget-app", label: "Forget your app", onSelect: () => forgetApp({ ...server, url: server.url! }) }] : []),
                          ...(server.url !== undefined && entryOf(server)?.signedIn === true ? [{ id: "signout", label: "Sign out", onSelect: () => signOut({ ...server, url: server.url! }) }] : []),
                          {
                            id: "remove",
                            label: "Remove",
                            danger: true,
                            onSelect: () =>
                              confirmAction({
                                title: `Remove ${server.name}?`,
                                body: entryOf(server) !== undefined ? "Threads stop getting its tools when their agent next starts, and its sign-in and app are forgotten." : "Threads stop getting its tools when their agent next starts.",
                                confirm: "Remove",
                                danger: true,
                                onConfirm: () => {
                                  const kept = entryOf(server)
                                  const url = server.url
                                  removeMcpServer(server.name)
                                    .then(async (list) => {
                                      set(list)
                                      if (kept !== undefined && url !== undefined) {
                                        if (kept.signedIn) await signOutMcpServer(url)
                                        if (kept.client !== undefined) await clearMcpApp(url)
                                        refreshSignIns()
                                      }
                                    })
                                    .catch((caught: unknown) => toast("error", toHostError(caught).message))
                                },
                              }),
                          },
                        ]}
                        trigger={({ toggle, ref, open }) => (
                          <button ref={ref} type="button" className={cx("icon-btn", "icon-btn-sm", open && "is-active")} onClick={toggle} aria-haspopup="menu" aria-label={`More for ${server.name}`}>
                            <MoreHorizontal size={14} />
                          </button>
                        )}
                      />
                    </span>
                  </li>
                ),
              )}
            </ul>
          )}
          {servers.length >= 16 && <p className="setting-hint">At most 16 servers.</p>}
          {editing === undefined && servers.length < 16 && visibleHosted.length > 0 && (
            <div className="entry-hosted" data-setting="mcp-hosted">
              <div className="entry-hosted-copy">
                <span className="entry-hosted-title">Popular MCP servers</span>
                <span className="entry-hosted-hint">No key to paste. Confirm the address, then sign in on the provider's page.</span>
              </div>
              <ul className="entry-list">
                {visibleHosted.map((hosted) => (
                  <li key={hosted.name} className="entry-row">
                    <span className="entry-mark" aria-hidden="true">
                      <Cable size={14} />
                    </span>
                    <span className="entry-text">
                      <span className="entry-head">
                        <span className="entry-name">{hosted.label}</span>
                      </span>
                      <code className="entry-command" title={hosted.ownApp === true ? `${hosted.url} (needs an app you register with GitHub)` : hosted.url}>
                        {hosted.url.replace(/^https?:\/\//, "")}
                      </code>
                    </span>
                    <span className="entry-actions">
                      <Button
                        size="sm"
                        icon={<KeyRound size={12} />}
                        loading={connecting === hosted.name}
                        disabled={connecting !== undefined || signing !== undefined}
                        onClick={() => connectHosted(hosted)}
                      >
                        Connect
                      </Button>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      </>
      )}
          </section>
        </div>
      )}
    </div>
  )
}

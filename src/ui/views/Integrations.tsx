import { Blocks, Check, Info, KeyRound, Plug } from "lucide-react"
import { useEffect, useState } from "react"
import { confirmAction } from "../../app/actions"
import {
  CONNECTOR_IDS,
  CONNECTOR_INFO,
  connectConnector,
  disconnectConnector,
  GRANT_LABELS,
  GRANT_ROLES,
  grantOf,
  GRANTS,
  loadConnectors,
  mcpKey,
  setGrant,
  useConnectors,
  type ConnectorId,
  type ConnectorStatus,
} from "../../app/integrations"
import { useMcpServers } from "../../app/mcp"
import type { IntegrationGrant } from "../../app/persist"
import { useWords } from "../../app/platformWords"
import { set, toast, useApp, type View } from "../../app/store"
import { toHostError, type McpServer } from "../../host"
import { revealSetting } from "../shell/revealSetting"
import { Button, cx, Select, Spinner } from "../common"

/**
 * Built-in connectors (rendered inside Settings → Connectors & MCP)
 * and role-based tool grants (rendered inside Settings → Permissions).
 */

export type IntegrationsSection = NonNullable<Extract<View, { readonly kind: "integrations" }>["section"]>

/** Each service's mark: its initial on its own tint (no brand artwork is shipped). */
const CONNECTOR_MARKS: Readonly<Record<ConnectorId, string>> = { github: "GH", linear: "L", slack: "S", jira: "J" }

/** Legacy view route: redirects into Settings where Connectors, MCP, Plugins, and Permissions now live. */
export function IntegrationsView({ section: wanted }: { readonly section?: IntegrationsSection | undefined }) {
  useEffect(() => {
    if (wanted === "extensions") {
      set({ view: { kind: "thread" }, settings: "mcp" })
      revealSetting("plugins-packages")
      return
    }
    if (wanted === "grants") {
      set({ view: { kind: "thread" }, settings: "permissions" })
      revealSetting("integration-grants")
      return
    }
    set({ view: { kind: "thread" }, settings: "mcp" })
    if (wanted === "connectors") revealSetting("connectors")
  }, [wanted])
  return null
}

/** Built-in connectors panel, rendered inside Settings → Connectors & Extensions. */
export function ConnectorsSection({ onOpenMcp }: { readonly onOpenMcp?: () => void } = {}) {
  const words = useWords()
  const connectors = useConnectors((state) => state.connectors)
  const error = useConnectors((state) => state.error)
  useEffect(() => {
    void loadConnectors()
  }, [])
  return (
    <section className="scoped-rules" data-setting="connectors">
      <p className="setting-hint">
        Each service is reached at its own address only. A key goes to the {words.keychain} through Runrail's own path and is read only when a call is made.
      </p>
      <p className="agents-note" data-setting="connectors-signin">
        Rather sign in than paste a key? Linear and Jira also run hosted MCP servers you sign in to in the browser, and GitHub does with an app you register. Add one under{" "}
        <button
          type="button"
          className="link-button"
          onClick={() => {
            onOpenMcp?.()
            revealSetting("mcp-hosted")
          }}
        >
          MCP → Connect with a browser sign-in
        </button>
        .
      </p>
      {error !== undefined && <p className="agents-note is-error">{error}</p>}
      {connectors === undefined && error === undefined ? (
        <p className="agents-note" role="status">
          <Spinner size={12} /> Reading connectors…
        </p>
      ) : (
        <div className="integrations-grid">
          {CONNECTOR_IDS.map((id) => (
            <ConnectorCard key={id} id={id} status={connectors?.find((item) => item.id === id)} />
          ))}
        </div>
      )}
    </section>
  )
}

function ConnectorCard({ id, status }: { readonly id: ConnectorId; readonly status: ConnectorStatus | undefined }) {
  const words = useWords()
  const info = CONNECTOR_INFO[id]
  const [form, setForm] = useState(false)
  const [busy, setBusy] = useState(false)
  const on = status?.on === true
  const connected = on && status?.connected === true
  const viaGh = id === "github"

  const act = async (work: () => Promise<void>, done: string): Promise<void> => {
    setBusy(true)
    try {
      await work()
      toast("success", done)
      setForm(false)
    } catch (error) {
      toast("error", toHostError(error).message)
    } finally {
      setBusy(false)
    }
  }
  const disconnect = (): void =>
    confirmAction({
      title: `Disconnect ${info.name}?`,
      body: viaGh ? "Threads stop getting GitHub's tools. Your gh sign-in stays as it is." : `Threads stop getting its tools, and its key is removed from the ${words.keychain}.`,
      confirm: "Disconnect",
      danger: true,
      onConfirm: () => void act(() => disconnectConnector(id), `${info.name} disconnected`),
    })

  return (
    <article className={cx("integrations-card", !on && "is-off", connected && "is-connected")} aria-label={info.name}>
      <div className="integrations-card-top">
        <span className={cx("integrations-logo", `is-${id}`)} aria-hidden="true">
          {CONNECTOR_MARKS[id]}
        </span>
        <span className="integrations-card-title">
          <span className="integrations-card-heading">
            <strong>{info.name}</strong>
            {connected ? (
              <span className="integrations-state is-ok">
                <Check size={11} aria-hidden /> Connected
              </span>
            ) : on ? (
              <span className="integrations-state is-warn">{viaGh ? "Sign in with gh" : "Needs a key"}</span>
            ) : (
              <span className="integrations-state">Not connected</span>
            )}
          </span>
          <span className="integrations-does">{info.does}</span>
          <span className="integrations-line">
            <Info size={11} aria-hidden />
            <span>
              {viaGh ? (
                <>
                  Your own <code>gh</code> sign-in. No token kept by Runrail.
                </>
              ) : connected ? (
                `${info.keyLabel ?? "Key"} in the ${words.keychain}${status?.site === undefined ? "" : ` · ${status.site}`}`
              ) : (
                info.keyHelp
              )}
            </span>
          </span>
        </span>
        {!form && (
          <div className="integrations-actions">
            {!on && (
              <Button size="sm" variant="primary" disabled={busy} icon={viaGh ? <Plug size={14} /> : <KeyRound size={14} />} onClick={() => (viaGh ? void act(() => connectConnector(id, {}), "GitHub connected") : setForm(true))}>
                Connect
              </Button>
            )}
            {on && !viaGh && (
              <Button size="sm" disabled={busy} onClick={() => setForm(true)}>
                {connected ? "Replace key" : "Add key"}
              </Button>
            )}
            {on && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await loadConnectors()
                  }, `${info.name} checked`)
                }
              >
                Check
              </Button>
            )}
            {on && (
              <Button size="sm" disabled={busy} onClick={disconnect}>
                Disconnect
              </Button>
            )}
          </div>
        )}
      </div>
      {form && !viaGh && <KeyForm id={id} busy={busy} onCancel={() => setForm(false)} onSave={(input) => void act(() => connectConnector(id, input), `${info.name} connected`)} />}
    </article>
  )
}

function KeyForm({
  id,
  busy,
  onCancel,
  onSave,
}: {
  readonly id: ConnectorId
  readonly busy: boolean
  readonly onCancel: () => void
  readonly onSave: (input: { readonly key: string; readonly site?: string; readonly email?: string }) => void
}) {
  const info = CONNECTOR_INFO[id]
  const [key, setKey] = useState("")
  const [site, setSite] = useState("")
  const [email, setEmail] = useState("")
  const jira = id === "jira"
  const ready = key.trim().length > 0 && (!jira || (site.trim().length > 0 && email.trim().length > 0))
  return (
    <form
      className="integrations-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) onSave({ key: key.trim(), ...(jira ? { site: site.trim(), email: email.trim() } : {}) })
      }}
    >
      {jira && (
        <>
          <label className="field">
            <span className="field-label">Site</span>
            <input className="input" value={site} placeholder="your-team.atlassian.net" autoComplete="off" spellCheck={false} onChange={(event) => setSite(event.target.value)} />
          </label>
          <label className="field">
            <span className="field-label">Account email</span>
            <input className="input" type="email" value={email} autoComplete="off" spellCheck={false} onChange={(event) => setEmail(event.target.value)} />
          </label>
        </>
      )}
      <label className="field">
        <span className="field-label">{info.keyLabel ?? "Key"}</span>
        <input className="input" type="password" value={key} autoComplete="off" spellCheck={false} autoFocus onChange={(event) => setKey(event.target.value)} />
      </label>
      <div className="integrations-actions">
        <Button size="sm" variant="primary" type="submit" disabled={!ready || busy}>
          {busy ? "Connecting…" : "Connect"}
        </Button>
        <Button size="sm" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

/** Role-based permissions matrix for connectors and MCP servers, rendered inside Settings → Permissions. */
export function IntegrationGrantsSection() {
  const connectors = useConnectors((state) => state.connectors)
  const { servers } = useMcpServers()
  useEffect(() => {
    void loadConnectors()
  }, [])
  return <Grants connectors={connectors} servers={servers} />
}

function Grants({ connectors, servers }: { readonly connectors: readonly ConnectorStatus[] | undefined; readonly servers: readonly McpServer[] }) {
  const grants = useApp((state) => state.prefs.integrationGrants)
  const rows: readonly { readonly key: string; readonly label: string; readonly off: boolean; readonly offLabel?: string }[] = [
    ...CONNECTOR_IDS.map((id) => ({ key: id, label: CONNECTOR_INFO[id].name, off: connectors?.find((item) => item.id === id)?.on !== true, offLabel: "not connected" })),
    ...servers.map((server) => ({ key: mcpKey(server.name), label: server.name, off: !server.enabled, offLabel: "disabled" })),
  ]
  return (
    <section className="scoped-rules" data-setting="integration-grants">
      <div className="scoped-rules-head">
        <div>
          <h3>Tool permissions by role</h3>
          <p className="setting-hint">Per role, for the connectors and the MCP servers Runrail starts. Ask means each use waits for you; Write still asks before each write.</p>
        </div>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => {
            set({ settings: "mcp" })
            revealSetting("connectors")
          }}
        >
          Connectors…
        </Button>
      </div>
      <div className="integrations-table-wrap">
        <table className="integrations-table">
          <thead>
            <tr>
              <th scope="col">
                <span className="sr-only">Integration</span>
              </th>
              {GRANT_ROLES.map((role) => (
                <th key={role.role} scope="col">
                  {role.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className={cx(row.off && "is-off")}>
                <th scope="row">
                  {row.key.startsWith("mcp:") && <Blocks size={12} aria-hidden />} {row.label}
                  {row.off && <span className="muted"> · {row.offLabel ?? "off"}</span>}
                </th>
                {GRANT_ROLES.map((role) => {
                  const grant = grantOf(grants, role.role, row.key)
                  return (
                    <td key={role.role}>
                      <Select
                        className={cx("select-sm integrations-grant", `is-${grant}`)}
                        label={`${row.label} for ${role.label}`}
                        value={grant}
                        onChange={(next) => setGrant(role.role, row.key, next as IntegrationGrant)}
                      >
                        {GRANTS.map((value) => (
                          <option key={value} value={value}>
                            {GRANT_LABELS[value]}
                          </option>
                        ))}
                      </Select>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="form-hint">
        A role in a setup or a workflow step uses its column; a thread reviewing a pull request is a Reviewer. Codex gets only what runs without asking, and ACP tools and Pi get none yet. A coding tool's own tools and
        its own MCP settings are outside this.
      </p>
    </section>
  )
}

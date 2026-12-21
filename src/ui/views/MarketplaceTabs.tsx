import { BookOpen, Plug, Search, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { confirmAction } from "../../app/actions"
import { invalidateCatalog } from "../../app/catalog"
import { projectRpc } from "../../app/engines"
import { toast } from "../../app/store"
import { toHostError } from "../../host"
import {
  McpInstalledServerRecordSchema,
  McpRegistrySearchResponseSchema,
  parseList,
  parseOr,
  SkillCatalogSearchResponseSchema,
  SkillCatalogSourceSchema,
  type McpInstalledServerRecord,
  type McpRegistryServer,
  type SkillCatalogEntry,
  type SkillCatalogSource,
} from "../../protocol/schemas"
import { Button, cx, Spinner } from "../common"

function explainError(error: unknown): string {
  return toHostError(error).message
}

export function McpRegistryPanel({ projectId }: { readonly projectId: string }) {
  const [query, setQuery] = useState("")
  const [activeQuery, setActiveQuery] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [servers, setServers] = useState<readonly McpRegistryServer[]>([])
  const [total, setTotal] = useState(0)
  const [installed, setInstalled] = useState<readonly McpInstalledServerRecord[]>([])
  const [busyId, setBusyId] = useState<string | undefined>()
  const seqRef = useRef(0)

  const refreshInstalled = useCallback(async (): Promise<void> => {
    try {
      const raw = await projectRpc(projectId, "mcp.registry.installed")
      const list = typeof raw === "object" && raw !== null && "installed" in raw ? (raw as { installed?: unknown }).installed : undefined
      setInstalled(parseList(McpInstalledServerRecordSchema, list))
    } catch {
      setInstalled([])
    }
  }, [projectId])

  useEffect(() => {
    void refreshInstalled()
  }, [refreshInstalled])

  const search = useCallback(async (searchText: string): Promise<void> => {
    const trimmed = searchText.trim()
    if (trimmed.length < 2) {
      seqRef.current += 1
      setServers([])
      setTotal(0)
      setActiveQuery("")
      setError(undefined)
      setLoading(false)
      return
    }
    const seq = (seqRef.current += 1)
    setLoading(true)
    setError(undefined)
    setActiveQuery(trimmed)
    try {
      const parsed = parseOr(
        McpRegistrySearchResponseSchema,
        await projectRpc(projectId, "mcp.registry.search", { query: trimmed, size: 20 }),
      )
      if (seq !== seqRef.current) return
      if (parsed === undefined) {
        setError("MCP registry returned an unexpected response.")
        setServers([])
        setTotal(0)
        return
      }
      setServers(parsed.servers)
      setTotal(parsed.total)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(explainError(err))
      setServers([])
      setTotal(0)
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      seqRef.current += 1
      setServers([])
      setTotal(0)
      setActiveQuery("")
      setError(undefined)
      setLoading(false)
      return
    }
    const timer = window.setTimeout(() => {
      void search(trimmed)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [query, search])

  const installServer = (srv: McpRegistryServer): void => {
    const envNote = srv.envVars.length > 0 ? ` Set required variables (${srv.envVars.join(", ")}) in Integrations after installing.` : ""
    confirmAction({
      title: `Install MCP server ${srv.id}?`,
      body: `Adds ${srv.id} (${srv.transport}${srv.url ? `: ${srv.url}` : srv.command ? `: ${srv.command} ${(srv.args ?? []).join(" ")}` : ""}) to this project's .runrail/mcp.json.${envNote}`,
      confirm: "Install",
      danger: srv.transport === "stdio",
      onConfirm: () => {
        setBusyId(srv.id)
        void projectRpc(projectId, "mcp.registry.install", {
          scope: "project",
          approvalGranted: true,
          server: {
            name: srv.id,
            transport: srv.transport,
            ...(srv.url === undefined ? {} : { url: srv.url }),
            ...(srv.transport === "http" && srv.envVars[0] !== undefined ? { bearerEnv: srv.envVars[0] } : {}),
            ...(srv.command === undefined ? {} : { command: srv.command }),
            ...(srv.args === undefined ? {} : { args: srv.args }),
            ...(srv.transport === "stdio" ? { env: srv.envVars } : {}),
            enabled: true,
          },
        })
          .then(() => {
            toast("success", `Installed MCP server ${srv.id}`)
            invalidateCatalog(projectId)
            return refreshInstalled()
          })
          .catch((err: unknown) => toast("error", explainError(err)))
          .finally(() => setBusyId(undefined))
      },
    })
  }

  const uninstallServer = (name: string, scope: "project" | "user"): void => {
    confirmAction({
      title: `Uninstall MCP server ${name}?`,
      body: `Removes ${name} from ${scope === "project" ? "this project's .runrail/mcp.json" : "your user MCP config"}.`,
      confirm: "Uninstall",
      danger: true,
      onConfirm: () => {
        setBusyId(name)
        void projectRpc(projectId, "mcp.registry.uninstall", { name, scope, approvalGranted: true })
          .then(() => {
            toast("success", `Uninstalled MCP server ${name}`)
            invalidateCatalog(projectId)
            return refreshInstalled()
          })
          .catch((err: unknown) => toast("error", explainError(err)))
          .finally(() => setBusyId(undefined))
      },
    })
  }

  return (
    <div className="ext-card" role="region" aria-label="MCP server registry" style={{ flexDirection: "column", alignItems: "stretch", gap: "var(--sp-12)" }}>
      <form
        style={{ display: "flex", alignItems: "center", gap: "var(--sp-8)" }}
        onSubmit={(event) => {
          event.preventDefault()
          void search(query)
        }}
      >
        <div className="search-field" style={{ flex: 1 }}>
          <Search size={14} />
          <input
            value={query}
            placeholder="Search official MCP Registry servers (e.g. github, postgres, filesystem)…"
            aria-label="Search MCP server registry"
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear MCP search"
              onClick={() => {
                setQuery("")
                setServers([])
                setTotal(0)
                setActiveQuery("")
                setError(undefined)
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <Button size="sm" variant="primary" type="submit" loading={loading} disabled={query.trim().length < 2}>
          Search
        </Button>
      </form>
      {query.trim().length < 2 && !loading && error === undefined && (
        <p className="ext-desc" style={{ margin: 0 }}>
          Type at least 2 characters to search the official MCP Registry.
        </p>
      )}
      {loading && servers.length === 0 && (
        <div className="pane-loading">
          <Spinner size={12} /> Searching MCP Registry…
        </div>
      )}
      {error !== undefined && <p className="ext-desc" style={{ color: "var(--red)", margin: 0 }}>{error}</p>}
      {activeQuery.length >= 2 && !loading && error === undefined && servers.length === 0 && (
        <p className="ext-desc" style={{ margin: 0 }}>No MCP servers matched “{activeQuery}”.</p>
      )}
      {servers.length > 0 && (
        <>
          <p className="ext-desc" style={{ margin: 0 }}>
            Showing {servers.length} of {total.toLocaleString()} MCP servers.
          </p>
          <ul className="ext-list" style={{ margin: 0 }}>
            {servers.map((srv) => {
              const match = installed.find((item) => item.server.name === srv.id)
              const working = busyId === srv.id
              return (
                <li key={`${srv.id}-${srv.version ?? "latest"}`} className="ext-card">
                  <div className="ext-icon">
                    <Plug size={15} />
                  </div>
                  <div className="ext-main">
                    <div className="ext-title">
                      <span className="ext-name">{srv.name}</span>
                      {srv.version !== undefined && <span className="ext-version">v{srv.version}</span>}
                      <span className="pill">{srv.transport}</span>
                      {match !== undefined && <span className="pill is-ok">Installed</span>}
                    </div>
                    {srv.description !== undefined && <p className="ext-desc">{srv.description}</p>}
                    {srv.envVars.length > 0 && (
                      <div className="ext-caps" style={{ flexWrap: "wrap", marginTop: "var(--sp-4)" }}>
                        {srv.envVars.map((envName) => (
                          <span key={envName} className="chip">{envName}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="ext-actions">
                    {match !== undefined ? (
                      <Button size="sm" variant="secondary" loading={working} disabled={busyId !== undefined} onClick={() => uninstallServer(match.server.name, match.scope)}>
                        Uninstall
                      </Button>
                    ) : (
                      <Button size="sm" variant="secondary" loading={working} disabled={busyId !== undefined} onClick={() => installServer(srv)}>
                        Install
                      </Button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </>
      )}
    </div>
  )
}

export function SkillsMarketplacePanel({ projectId }: { readonly projectId: string }) {
  const [query, setQuery] = useState("")
  const [activeQuery, setActiveQuery] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [catalogs, setCatalogs] = useState<readonly SkillCatalogSource[]>([])
  const [skills, setSkills] = useState<readonly SkillCatalogEntry[]>([])
  const [total, setTotal] = useState(0)
  const [catalogUrl, setCatalogUrl] = useState("")
  const [catalogBusy, setCatalogBusy] = useState(false)
  const [busyId, setBusyId] = useState<string | undefined>()
  const seqRef = useRef(0)

  useEffect(() => {
    let live = true
    void projectRpc(projectId, "skills.catalog.list")
      .then((raw) => {
        if (!live) return
        const list = typeof raw === "object" && raw !== null && "catalogs" in raw ? (raw as { catalogs?: unknown }).catalogs : undefined
        setCatalogs(parseList(SkillCatalogSourceSchema, list))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [projectId])

  const search = useCallback(async (searchText: string): Promise<void> => {
    const trimmed = searchText.trim()
    if (trimmed.length < 2) {
      seqRef.current += 1
      setSkills([])
      setTotal(0)
      setActiveQuery("")
      setError(undefined)
      setLoading(false)
      return
    }
    const seq = (seqRef.current += 1)
    setLoading(true)
    setError(undefined)
    setActiveQuery(trimmed)
    try {
      const parsed = parseOr(
        SkillCatalogSearchResponseSchema,
        await projectRpc(projectId, "skills.catalog.search", { query: trimmed, size: 30 }),
      )
      if (seq !== seqRef.current) return
      if (parsed === undefined) {
        setError("Skill catalog search returned an unexpected response.")
        setSkills([])
        setTotal(0)
        return
      }
      setCatalogs(parsed.catalogs)
      setSkills(parsed.skills)
      setTotal(parsed.total)
    } catch (err) {
      if (seq !== seqRef.current) return
      setError(explainError(err))
      setSkills([])
      setTotal(0)
    } finally {
      if (seq === seqRef.current) setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length < 2) {
      seqRef.current += 1
      setSkills([])
      setTotal(0)
      setActiveQuery("")
      setError(undefined)
      setLoading(false)
      return
    }
    const timer = window.setTimeout(() => {
      void search(trimmed)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [query, search])

  const installSkill = (entry: SkillCatalogEntry): void => {
    const scriptNotice = entry.hasScripts ? " This skill includes bundled scripts — review them after installing." : ""
    confirmAction({
      title: `Install skill ${entry.name}?`,
      body: `Installs ${entry.id} into this project's .agents/skills/${entry.id} directory.${scriptNotice}`,
      confirm: "Install",
      danger: entry.hasScripts === true,
      onConfirm: () => {
        setBusyId(entry.id)
        void projectRpc(projectId, "skills.install", {
          id: entry.id,
          scope: "project",
          approvalGranted: true,
          source: entry.source,
        })
          .then(() => {
            toast("success", `Installed skill ${entry.name}`)
            invalidateCatalog(projectId)
          })
          .catch((err: unknown) => toast("error", explainError(err)))
          .finally(() => setBusyId(undefined))
      },
    })
  }

  return (
    <div className="ext-card" role="region" aria-label="Skills marketplace" style={{ flexDirection: "column", alignItems: "stretch", gap: "var(--sp-12)" }}>
      <form
        style={{ display: "flex", alignItems: "center", gap: "var(--sp-8)" }}
        onSubmit={(event) => {
          event.preventDefault()
          void search(query)
        }}
      >
        <div className="search-field" style={{ flex: 1 }}>
          <Search size={14} />
          <input
            value={query}
            placeholder="Search SKILL.md packs from configured Git catalogs…"
            aria-label="Search skill catalogs"
            maxLength={200}
            onChange={(event) => setQuery(event.target.value)}
          />
          {query.length > 0 && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear skill search"
              onClick={() => {
                setQuery("")
                setSkills([])
                setTotal(0)
                setActiveQuery("")
                setError(undefined)
              }}
            >
              <X size={12} />
            </button>
          )}
        </div>
        <Button size="sm" variant="primary" type="submit" loading={loading} disabled={query.trim().length < 2}>
          Search
        </Button>
      </form>
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "var(--sp-6)" }}>
        {catalogs.map((cat) => (
          <span key={cat.id} className="chip" style={{ display: "inline-flex", alignItems: "center", gap: "var(--sp-4)" }}>
            {cat.name}
            {!cat.builtIn && (
              <button
                type="button"
                aria-label={`Remove ${cat.name}`}
                style={{ background: "none", border: 0, padding: 0, cursor: "pointer", color: "inherit" }}
                onClick={() => {
                  setCatalogBusy(true)
                  void projectRpc(projectId, "skills.catalog.remove", { id: cat.id })
                    .then((raw) => {
                      const list = typeof raw === "object" && raw !== null && "catalogs" in raw ? (raw as { catalogs?: unknown }).catalogs : undefined
                      if (list !== undefined) setCatalogs(parseList(SkillCatalogSourceSchema, list))
                      if (query.trim().length >= 2) return search(query)
                    })
                    .catch((err: unknown) => toast("error", explainError(err)))
                    .finally(() => setCatalogBusy(false))
                }}
              >
                <X size={11} />
              </button>
            )}
          </span>
        ))}
        <form
          style={{ display: "inline-flex", alignItems: "center", gap: "var(--sp-6)", marginLeft: "auto" }}
          onSubmit={(event) => {
            event.preventDefault()
            const trimmed = catalogUrl.trim()
            if (trimmed.length === 0) return
            setCatalogBusy(true)
            void projectRpc(projectId, "skills.catalog.add", { url: trimmed })
              .then((raw) => {
                setCatalogUrl("")
                toast("success", "Added skill catalog")
                const list = typeof raw === "object" && raw !== null && "catalogs" in raw ? (raw as { catalogs?: unknown }).catalogs : undefined
                if (list !== undefined) setCatalogs(parseList(SkillCatalogSourceSchema, list))
                if (query.trim().length >= 2) return search(query)
              })
              .catch((err: unknown) => toast("error", explainError(err)))
              .finally(() => setCatalogBusy(false))
          }}
        >
          <input
            className="input"
            value={catalogUrl}
            placeholder="Add custom https skill catalog URL…"
            aria-label="Custom skill catalog URL"
            style={{ width: 240, height: 28 }}
            onChange={(event) => setCatalogUrl(event.target.value)}
          />
          <Button size="sm" variant="secondary" type="submit" loading={catalogBusy} disabled={catalogUrl.trim().length === 0}>
            Add catalog
          </Button>
        </form>
      </div>
      {query.trim().length < 2 && !loading && error === undefined && (
        <p className="ext-desc" style={{ margin: 0 }}>
          {catalogs.length === 0
            ? "Add an https skill catalog repo URL above, then type at least 2 characters to search."
            : "Type at least 2 characters to search configured skill catalogs."}
        </p>
      )}
      {loading && skills.length === 0 && (
        <div className="pane-loading">
          <Spinner size={12} /> Searching skill catalogs…
        </div>
      )}
      {error !== undefined && <p className="ext-desc" style={{ color: "var(--red)", margin: 0 }}>{error}</p>}
      {activeQuery.length >= 2 && !loading && error === undefined && skills.length === 0 && (
        <p className="ext-desc" style={{ margin: 0 }}>No skills matched “{activeQuery}”.</p>
      )}
      {skills.length > 0 && (
        <>
          <p className="ext-desc" style={{ margin: 0 }}>
            Showing {skills.length} of {total.toLocaleString()} skills.
          </p>
          <ul className="ext-list" style={{ margin: 0 }}>
            {skills.map((entry) => (
              <li key={`${entry.catalogId}:${entry.id}`} className="ext-card">
                <div className="ext-icon">
                  <BookOpen size={15} />
                </div>
                <div className="ext-main">
                  <div className="ext-title">
                    <span className="ext-name">{entry.name}</span>
                    {entry.version !== undefined && <span className="ext-version">v{entry.version}</span>}
                    <span className={cx("pill", entry.hasScripts ? "is-warn" : "is-ok")}>
                      {entry.hasScripts ? "Includes scripts" : "Markdown only"}
                    </span>
                  </div>
                  {entry.description !== undefined && <p className="ext-desc">{entry.description}</p>}
                  {entry.tags.length > 0 && (
                    <div className="ext-caps" style={{ flexWrap: "wrap", marginTop: "var(--sp-4)" }}>
                      {entry.tags.map((tag) => (
                        <span key={tag} className="chip">{tag}</span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="ext-actions">
                  <Button size="sm" variant="secondary" loading={busyId === entry.id} disabled={busyId !== undefined} onClick={() => installSkill(entry)}>
                    Install
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}

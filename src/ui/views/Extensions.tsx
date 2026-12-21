import { BookOpen, Box, Ellipsis, FlaskConical, FolderOpen, Play, Plus, Puzzle, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Sparkles, Square, Undo2, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react"
import { confirmAction } from "../../app/actions"
import { invalidateCatalog } from "../../app/catalog"
import { projectRpc, setSkillEnabled } from "../../app/engines"
import { toast, useApp } from "../../app/store"
import { getHost, isUnsupported, toHostError } from "../../host"
import { fuzzyScore } from "../../lib/fuzzy"
import { PackageEntrySchema, parseList, parseOr, PiMigrationResponseSchema, PiRegistryInstallResponseSchema, PiRegistrySearchResponseSchema, PiRuntimeStatusSchema, PluginEntrySchema, SkillSchema, type PackageEntry, type PiMigrationPlan, type PiRegistryPackage, type PiRuntimeStatus, type PluginEntry, type Skill } from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Menu, Select, Spinner, Tabs, Toggle } from "../common"

/**
 * Extensions: plugins and packages for a project, with install, update, rollback,
 * enable, and remove. Rendered inside Settings → Skills & Plugins alongside `ProjectSkills`.
 */

type Tab = "plugins" | "packages"

interface Listing<T> {
  readonly items: readonly T[]
  readonly loading: boolean
  readonly error?: { readonly code: string; readonly message: string }
  readonly reload: () => void
}
function useListing<T>(projectId: string | undefined, method: string, parse: (value: unknown) => T[]): Listing<T> {
  const [state, setState] = useState<{ items: readonly T[]; loading: boolean; error?: { code: string; message: string } }>({ items: [], loading: true })
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    if (projectId === undefined) return
    let live = true
    setState((current) => ({ ...current, loading: true, error: undefined }))
    projectRpc(projectId, method)
      .then((value) => live && setState({ items: parse(value), loading: false }))
      .catch((error: unknown) => {
        const failure = toHostError(error)
        if (live) setState({ items: [], loading: false, error: { code: failure.code, message: failure.message } })
      })
    return () => {
      live = false
    }
    // parse is a module-level function per call site; the method identifies the listing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, method, nonce])
  const reload = useCallback(() => setNonce((value) => value + 1), [])
  return { ...state, reload }
}

const parsePlugins = (value: unknown): PluginEntry[] => parseList(PluginEntrySchema, value)
const parsePackages = (value: unknown): PackageEntry[] => parseList(PackageEntrySchema, value)
const parseSkills = (value: unknown): Skill[] => parseList(SkillSchema, value)

const FRIENDLY: Record<string, string> = {
  PLUGIN_ROLLBACK_UNAVAILABLE: "There is no earlier verified version to roll back to.",
  PLUGIN_INTEGRITY_MISMATCH: "The package failed its integrity check and was not installed.",
  PLUGIN_DUPLICATE: "A plugin with this id is already installed. Use Update instead.",
  PLUGIN_PACKAGE_NOT_FOUND: "No plugin package was found at that location.",
  CONTROL_BUSY: "Wait for the running turn to finish, then try again.",
  CONTROL_SESSION_BUSY: "Wait for the running turn to finish, then try again.",
}

function explain(error: unknown): string {
  const failure = toHostError(error)
  return FRIENDLY[failure.code] ?? failure.message
}

/** Embedded plugins and packages list inside Connectors & Extensions. */
export function ExtensionsView({
  projectId: wantedProjectId,
  tab: controlledTab,
  hideTabs = false,
  hideToolbarActions = false,
  installOpen,
  onInstallOpenChange,
  verifySignal = 0,
  onVerifyLoadingChange,
  onCountsChange,
}: {
  readonly embedded?: boolean
  readonly projectId?: string | undefined
  readonly tab?: Tab | undefined
  readonly hideTabs?: boolean | undefined
  readonly hideToolbarActions?: boolean | undefined
  readonly installOpen?: boolean | undefined
  readonly onInstallOpenChange?: (open: boolean) => void
  readonly verifySignal?: number | undefined
  readonly onVerifyLoadingChange?: (loading: boolean) => void
  readonly onCountsChange?: (counts: { readonly plugins: number | undefined; readonly packages: number | undefined }) => void
} = {}) {
  const projects = useApp((state) => state.projects)
  const activeProjectId = useApp((state) => state.layout.activeProjectId)
  const [projectId, setProjectId] = useState(wantedProjectId ?? activeProjectId ?? projects[0]?.id)
  const [internalTab, setInternalTab] = useState<Tab>(controlledTab ?? "plugins")
  const tab = controlledTab ?? internalTab
  const setTab = setInternalTab
  const [query, setQuery] = useState("")
  const plugins = useListing(projectId, "plugin.list", parsePlugins)
  const packages = useListing(projectId, "package.list", parsePackages)

  useEffect(() => {
    onCountsChange?.({
      plugins: plugins.loading && plugins.items.length === 0 ? undefined : plugins.items.length,
      packages: packages.loading && packages.items.length === 0 ? undefined : packages.items.length,
    })
  }, [plugins.loading, plugins.items.length, packages.loading, packages.items.length, onCountsChange])

  useEffect(() => {
    if (wantedProjectId !== undefined) setProjectId(wantedProjectId)
  }, [wantedProjectId])
  useEffect(() => {
    if (projectId === undefined || !projects.some((project) => project.id === projectId)) setProjectId(activeProjectId ?? projects[0]?.id)
  }, [projects, projectId, activeProjectId])

  const projectSelect = projects.length > 1 && wantedProjectId === undefined && (
    <Select className="select-sm" value={projectId} onChange={setProjectId} label="Project">
      {projects.map((item) => (
        <option key={item.id} value={item.id}>
          {item.name}
        </option>
      ))}
    </Select>
  )

  if (projectId === undefined) {
    return (
      <EmptyState icon={<Puzzle size={20} />} title="Open a project to manage plugins and packages">
        Plugins and packages are resolved per project by its engine.
      </EmptyState>
    )
  }

  return (
    <div className="integrations-extensions">
      <div className="extensions-toolbar">
        {!hideTabs && (
          <div className="extensions-toolbar-row">
            <Tabs
              label="Extension kind"
              value={tab}
              onChange={setTab}
              options={[
                { value: "plugins", label: "Plugins", ...(plugins.loading ? {} : { count: plugins.items.length }) },
                { value: "packages", label: "Packages", ...(packages.loading ? {} : { count: packages.items.length }) },
              ]}
            />
            {projectSelect}
          </div>
        )}
        <div className="search-field">
          <Search size={14} />
          <input value={query} placeholder={`Filter ${tab}`} aria-label={`Filter ${tab}`} onChange={(event) => setQuery(event.target.value)} />
          {query.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </div>
      </div>
      <div className="view-body">
        {tab === "plugins" && (
          <Plugins
            projectId={projectId}
            listing={plugins}
            query={query}
            hideToolbarActions={hideToolbarActions}
            installOpen={installOpen}
            onInstallOpenChange={onInstallOpenChange}
          />
        )}
        {tab === "packages" && (
          <Packages
            projectId={projectId}
            listing={packages}
            query={query}
            hideToolbarActions={hideToolbarActions}
            installOpen={installOpen}
            onInstallOpenChange={onInstallOpenChange}
            verifySignal={verifySignal}
            onVerifyLoadingChange={onVerifyLoadingChange}
          />
        )}
      </div>
    </div>
  )
}

function filterBy<T>(items: readonly T[], query: string, text: (item: T) => string): readonly T[] {
  const q = query.trim()
  if (q.length === 0) return items
  return items.filter((item) => fuzzyScore(q, text(item)) !== -1)
}

function ListState<T>({ listing, kind, empty, children }: { readonly listing: Listing<T>; readonly kind: string; readonly empty: ReactNode; readonly children: ReactNode }) {
  if (listing.loading && listing.items.length === 0)
    return (
      <div className="pane-loading">
        <Spinner size={12} /> Loading {kind}…
      </div>
    )
  if (listing.error !== undefined) {
    const unsupported = isUnsupported(listing.error.code)
    return (
      <EmptyState
        title={unsupported ? `${kind[0]?.toUpperCase() ?? ""}${kind.slice(1)} are not available` : `Could not load ${kind}`}
        actions={
          unsupported ? undefined : (
            <Button size="sm" icon={<RefreshCw size={14} />} onClick={listing.reload}>
              Try again
            </Button>
          )
        }
      >
        {unsupported ? `This engine does not manage ${kind}.` : listing.error.message}
      </EmptyState>
    )
  }
  if (listing.items.length === 0) return <>{empty}</>
  return <>{children}</>
}

function InstallBar({
  label,
  onInstall,
  open: controlledOpen,
  onOpenChange,
  hideTrigger = false,
}: {
  readonly label: string
  readonly onInstall: (source: string) => Promise<void>
  readonly open?: boolean | undefined
  readonly onOpenChange?: (open: boolean) => void
  readonly hideTrigger?: boolean | undefined
}) {
  const [internalOpen, setInternalOpen] = useState(false)
  const open = controlledOpen ?? internalOpen
  const setOpen = (next: boolean): void => {
    setInternalOpen(next)
    onOpenChange?.(next)
  }
  const [source, setSource] = useState("")
  const [busy, setBusy] = useState(false)
  if (!open) {
    if (hideTrigger) return null
    return (
      <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => setOpen(true)}>
        Install {label}
      </Button>
    )
  }
  const submit = async (): Promise<void> => {
    if (source.trim().length === 0) return
    setBusy(true)
    try {
      await onInstall(source.trim())
      setSource("")
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      className="install-bar"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <input className="input grow" autoFocus value={source} placeholder="Folder or .tar/.tgz archive path" aria-label={`${label} source`} onChange={(event) => setSource(event.target.value)} />
      <Button
        size="sm"
        icon={<FolderOpen size={14} />}
        onClick={() =>
          void getHost()
            .workspacePick()
            .then((picked) => picked !== null && setSource(picked.path))
        }
      >
        Choose…
      </Button>
      <Button size="sm" variant="primary" type="submit" loading={busy} disabled={source.trim().length === 0}>
        Install
      </Button>
      <IconButton label="Cancel" size="sm" onClick={() => setOpen(false)}>
        <X size={14} />
      </IconButton>
    </form>
  )
}

function Plugins({
  projectId,
  listing,
  query,
  hideToolbarActions = false,
  installOpen,
  onInstallOpenChange,
}: {
  readonly projectId: string
  readonly listing: Listing<PluginEntry>
  readonly query: string
  readonly hideToolbarActions?: boolean
  readonly installOpen?: boolean | undefined
  readonly onInstallOpenChange?: (open: boolean) => void
}) {
  const [busy, setBusy] = useState<string | undefined>()
  const [piBusy, setPiBusy] = useState(false)
  const [piPlan, setPiPlan] = useState<PiMigrationPlan | undefined>()
  const [piStatus, setPiStatus] = useState<PiRuntimeStatus | undefined>()
  const [piStatusNonce, setPiStatusNonce] = useState(0)
  const [piActionBusy, setPiActionBusy] = useState<string | undefined>()
  const [registryOpen, setRegistryOpen] = useState(false)
  const [registryQuery, setRegistryQuery] = useState("")
  const [registryLoading, setRegistryLoading] = useState(false)
  const [registryError, setRegistryError] = useState<string | undefined>()
  const [registryTotal, setRegistryTotal] = useState(0)
  const [registryPackages, setRegistryPackages] = useState<readonly PiRegistryPackage[]>([])
  const [registryInstalling, setRegistryInstalling] = useState<string | undefined>()
  const visible = useMemo(() => filterBy(listing.items, query, (item) => `${item.manifest.id} ${item.manifest.description ?? ""}`), [listing.items, query])

  useEffect(() => {
    let live = true
    projectRpc(projectId, "plugin.pi.status")
      .then((value) => {
        if (!live) return
        setPiStatus(parseOr(PiRuntimeStatusSchema, value))
      })
      .catch(() => {
        // Status is an optional readout; older engines can lack this RPC method.
        if (live) setPiStatus(undefined)
      })
    return () => {
      live = false
    }
  }, [projectId, piStatusNonce])

  const inspectPiPackage = async (): Promise<void> => {
    setPiBusy(true)
    try {
      const picked = await getHost().workspacePick()
      if (picked === null) return
      const response = parseOr(PiMigrationResponseSchema, await projectRpc(projectId, "plugin.pi.migrate", { source: picked.path }))
      if (response === undefined) {
        toast("error", "Pi package inspection returned no migration plan.")
        return
      }
      setPiPlan(response.migration)
    } catch (error) {
      toast("error", explain(error))
    } finally {
      setPiBusy(false)
    }
  }

  const runPiAction = async (key: string, method: string, params: Record<string, unknown>, done: string): Promise<void> => {
    setPiActionBusy(key)
    try {
      await projectRpc(projectId, method, params)
      toast("success", done)
      invalidateCatalog(projectId)
      setPiStatusNonce((n) => n + 1)
    } catch (error) {
      toast("error", explain(error))
    } finally {
      setPiActionBusy(undefined)
    }
  }

  const searchRegistry = useCallback(async (searchText: string): Promise<void> => {
    setRegistryLoading(true)
    setRegistryError(undefined)
    try {
      const response = parseOr(
        PiRegistrySearchResponseSchema,
        await projectRpc(projectId, "plugin.pi.registry.search", { query: searchText.trim(), size: 20 }),
      )
      if (response === undefined) {
        setRegistryError("Registry search returned an unexpected response.")
        setRegistryPackages([])
        setRegistryTotal(0)
        return
      }
      setRegistryPackages(response.packages)
      setRegistryTotal(response.total)
    } catch (error) {
      setRegistryError(explain(error))
      setRegistryPackages([])
      setRegistryTotal(0)
    } finally {
      setRegistryLoading(false)
    }
  }, [projectId])

  const openRegistry = (): void => {
    const next = !registryOpen
    setRegistryOpen(next)
    if (next && registryPackages.length === 0 && !registryLoading) {
      void searchRegistry(registryQuery)
    }
  }

  const installRegistryPackage = (pkg: PiRegistryPackage): void => {
    const source = `npm:${pkg.name}@${pkg.version}`
    confirmAction({
      title: `Install ${pkg.name}?`,
      body: `This installs ${source} into this project's Pi settings using \`pi install -l\`. Pi packages can execute code and influence agent behavior. Install only packages you trust.`,
      confirm: "Install",
      danger: true,
      onConfirm: () => {
        setRegistryInstalling(pkg.name)
        void projectRpc(projectId, "plugin.pi.registry.install", { source, approvalGranted: true })
          .then((value) => {
            const parsed = parseOr(PiRegistryInstallResponseSchema, value)
            toast("success", parsed !== undefined ? `Installed ${parsed.source}` : `Installed ${source}`)
            invalidateCatalog(projectId)
            setPiStatusNonce((n) => n + 1)
            listing.reload()
          })
          .catch((error: unknown) => toast("error", explain(error)))
          .finally(() => setRegistryInstalling(undefined))
      },
    })
  }

  const activatePiExtension = (path: string): void => {
    confirmAction({
      title: "Activate Pi extension?",
      body: `This loads and runs ${path} inside the Runrail native engine as your user. Continue only if you trust this extension.`,
      confirm: "Activate",
      danger: true,
      onConfirm: () => void runPiAction(`activate:${path}`, "plugin.pi.activate", { path, approvalGranted: true }, `Activated ${path}`),
    })
  }

  const mutate = async (id: string, method: string, params: Record<string, unknown>, done: string): Promise<void> => {
    setBusy(id)
    try {
      await projectRpc(projectId, method, params)
      toast("success", done)
      invalidateCatalog(projectId)
      listing.reload()
    } catch (error) {
      toast("error", explain(error))
    } finally {
      setBusy(undefined)
    }
  }

  const runPlugin = (item: PluginEntry, method: "plugin.activate" | "plugin.test", action: "Activate" | "Test"): void => {
    const id = item.manifest.id
    const capabilities = item.manifest.capabilities ?? []
    const permissions = item.manifest.permissions ?? []
    const requested = [
      ...(capabilities.length === 0 ? [] : [`capabilities: ${capabilities.join(", ")}`]),
      ...(permissions.length === 0 ? [] : [`permissions: ${permissions.join(", ")}`]),
    ].join("; ")
    confirmAction({
      title: `${action} ${id}?`,
      body: `This runs plugin code as your user in this project's threads${requested.length === 0 ? "" : ` with ${requested}`}. Continue only if you trust this plugin.`,
      confirm: action,
      danger: true,
      onConfirm: () => void mutate(id, method, { id, capabilities, permissions, approvalGranted: true }, `${id} ${action === "Activate" ? "activated" : "test passed"}`),
    })
  }

  return (
    <section className="ext-section">
      <div className="ext-toolbar">
        <p className="ext-lead">Plugins add tools, commands, and hooks to the agent. Each package is integrity-checked before it loads; updates keep the previous version for rollback.</p>
        {!hideToolbarActions && (
          <Button size="sm" icon={piBusy ? <Spinner size={12} /> : <Box size={13} />} disabled={piBusy} onClick={() => void inspectPiPackage()}>
            Check Pi package…
          </Button>
        )}
        <InstallBar
          label="plugin"
          hideTrigger={hideToolbarActions}
          open={installOpen}
          onOpenChange={onInstallOpenChange}
          onInstall={async (source) => {
            try {
              await projectRpc(projectId, "plugin.install", { source })
              toast("success", "Plugin installed. Enable it to load it into new turns.")
              listing.reload()
            } catch (error) {
              toast("error", explain(error))
              throw error
            }
          }}
        />
      </div>
      {piPlan !== undefined && (
        <div className="ext-card" role="region" aria-label={`Pi package ${piPlan.packageId}`}>
          <div className="ext-icon">
            <Box size={16} />
          </div>
          <div className="ext-main">
            <div className="ext-title">
              <span className="ext-name">{piPlan.packageId}</span>
              <span className="ext-version">v{piPlan.packageVersion}</span>
              <span className="pill is-ok">{piPlan.nativeResources} native</span>
              {piPlan.callerOwnedResources > 0 && <span className="pill is-warn">{piPlan.callerOwnedResources} caller-owned</span>}
            </div>
            <p className="ext-desc">
              {piPlan.requiresManualMigration
                ? "Includes caller-owned extensions that need a Runrail plugin adapter or the Pi pass-through backend."
                : "All discovered resources can load natively in Runrail."}
            </p>
            {piPlan.steps.length > 0 && (
              <ul className="ext-list" style={{ marginTop: 8 }}>
                {piPlan.steps.map((step) => (
                  <li key={step.id} className="ext-caps">
                    <span className={cx("pill", step.activation === "native" ? "is-ok" : "is-warn")}>{step.activation}</span>
                    <span className="chip">{step.kind}</span>
                    <span className="ext-desc" style={{ margin: 0 }}>{step.path}</span>
                    <span className="chip">{step.action}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div className="ext-actions">
            <IconButton label="Dismiss Pi package report" size="sm" onClick={() => setPiPlan(undefined)}>
              <X size={14} />
            </IconButton>
          </div>
        </div>
      )}
      {piStatus !== undefined && (
        <div className="ext-card" role="region" aria-label="Pi extension host status">
          <div className="ext-icon">
            <Sparkles size={16} />
          </div>
          <div className="ext-main">
            <div className="ext-title">
              <span className="ext-name">Pi extensions</span>
              {piStatus.revision !== undefined && <span className="ext-version">{piStatus.revision}</span>}
              {piStatus.available ? (
                <span className="pill is-ok">{piStatus.extensions.length} loaded</span>
              ) : piStatus.discovered.length > 0 ? (
                <span className="pill is-ok">{piStatus.discovered.length} found</span>
              ) : null}
              {piStatus.available && piStatus.discovered.length > 0 && <span className="chip">{piStatus.discovered.length} discovered</span>}
              {piStatus.tools.length > 0 && <span className="chip">{piStatus.tools.filter((tool) => tool.active).length}/{piStatus.tools.length} tools active</span>}
              {piStatus.commands.length > 0 && <span className="chip">{piStatus.commands.length} commands</span>}
              {piStatus.shortcuts.length > 0 && <span className="chip">{piStatus.shortcuts.length} shortcuts</span>}
              {piStatus.providers.length > 0 && <span className="chip">{piStatus.providers.length} providers</span>}
              {piStatus.renderers.length > 0 && <span className="chip">{piStatus.renderers.length} renderers</span>}
              {piStatus.uiContributions > 0 && <span className="chip">{piStatus.uiContributions} UI contributions</span>}
              {piStatus.entriesCount > 0 && <span className="chip">{piStatus.entriesCount} entries</span>}
            </div>
            <p className="ext-desc">
              {piStatus.available
                ? "Runs in the Runrail native engine and Pi pass-through (not Claude Code)."
                : "Discovered from .pi/extensions and .pi/agent/extensions. Loaded automatically in Runrail (native) and Pi pass-through threads (not Claude Code)."}
            </p>
            {(piStatus.ui?.title !== undefined || piStatus.ui?.theme !== undefined || piStatus.ui?.workingMessage !== undefined || piStatus.ui?.header !== undefined) && (
              <p className="ext-desc">
                {[
                  piStatus.ui?.title !== undefined ? `Title: ${piStatus.ui.title}` : undefined,
                  piStatus.ui?.theme !== undefined ? `Theme: ${piStatus.ui.theme}` : undefined,
                  piStatus.ui?.workingMessage !== undefined ? `Status: ${piStatus.ui.workingMessage}` : undefined,
                  piStatus.ui?.header !== undefined ? `Header: ${piStatus.ui.header}` : undefined,
                ].filter((item): item is string => item !== undefined).join(" · ")}
              </p>
            )}
            {piStatus.extensions.length > 0 && (
              <ul className="ext-list" style={{ marginTop: 8 }}>
                {piStatus.extensions.map((ext) => (
                  <li key={`ext-${ext.id}`} className="ext-caps" style={{ justifyContent: "space-between", gap: 8 }}>
                    <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                      <span className={cx("pill", ext.active ? "is-ok" : "is-muted")}>{ext.active ? "active" : "inactive"}</span>
                      <span className="ext-name">{ext.id}</span>
                      {ext.path !== undefined && <span className="ext-desc" style={{ margin: 0 }}>{ext.path}</span>}
                    </span>
                    {piStatus.available && (
                      <Button
                        size="sm"
                        disabled={piActionBusy !== undefined}
                        loading={piActionBusy === `deactivate:${ext.id}`}
                        onClick={() => void runPiAction(`deactivate:${ext.id}`, "plugin.pi.deactivate", { id: ext.id }, `Deactivated ${ext.id}`)}
                      >
                        Deactivate
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {(() => {
              const activePaths = new Set(piStatus.extensions.map((ext) => ext.path).filter((p): p is string => p !== undefined))
              const inactive = piStatus.discovered.filter((p) => !activePaths.has(p))
              if (inactive.length === 0) return null
              return (
                <ul className="ext-list" style={{ marginTop: 8 }}>
                  {inactive.map((extPath) => (
                    <li key={`disc-${extPath}`} className="ext-caps" style={{ justifyContent: "space-between", gap: 8 }}>
                      <span style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                        <span className="chip">discovered</span>
                        <span className="ext-desc" style={{ margin: 0 }}>{extPath}</span>
                      </span>
                      {piStatus.available && (
                        <Button
                          size="sm"
                          disabled={piActionBusy !== undefined}
                          loading={piActionBusy === `activate:${extPath}`}
                          onClick={() => activatePiExtension(extPath)}
                        >
                          Activate
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              )
            })()}
            {(piStatus.tools.length > 0 || piStatus.commands.length > 0 || piStatus.shortcuts.length > 0 || piStatus.providers.length > 0 || piStatus.renderers.length > 0) && (
              <div className="ext-caps" style={{ flexWrap: "wrap", marginTop: 8 }}>
                {piStatus.tools.map((tool) => (
                  <span key={`tool-${tool.name}`} className={cx("chip", !tool.active && "is-disabled")}>tool: {tool.name}</span>
                ))}
                {piStatus.commands.map((cmd) => (
                  <span key={`cmd-${cmd.name}`} className="chip">/{cmd.name}</span>
                ))}
                {piStatus.shortcuts.map((sc) => (
                  <span key={`sc-${sc.key}`} className="chip">{sc.key}</span>
                ))}
                {piStatus.providers.map((provider) => (
                  <span key={`prov-${provider.name}`} className="chip">provider: {provider.name}</span>
                ))}
                {piStatus.renderers.map((renderer) => (
                  <span key={`rend-${renderer.id}`} className="chip">{renderer.kind}: {renderer.id}</span>
                ))}
              </div>
            )}
          </div>
          <div className="ext-actions">
            <Button size="sm" variant={registryOpen ? "primary" : "secondary"} icon={<Search size={13} />} onClick={openRegistry}>
              {registryOpen ? "Hide registry" : "Browse registry"}
            </Button>
            {hideToolbarActions && (
              <Button size="sm" icon={piBusy ? <Spinner size={12} /> : <Box size={13} />} disabled={piBusy} onClick={() => void inspectPiPackage()}>
                Check Pi package…
              </Button>
            )}
            {piStatus.available && piStatus.extensions.length > 0 && (
              <Button
                size="sm"
                disabled={piActionBusy !== undefined}
                loading={piActionBusy === "reload"}
          onClick={() => confirmAction({
            title: "Reload Pi extensions?",
            body: "This reruns all active Pi extension code inside the Runrail native engine as your user.",
            confirm: "Reload",
            danger: true,
            onConfirm: () => void runPiAction("reload", "plugin.pi.reload", { approvalGranted: true }, "Pi extensions reloaded"),
          })}
              >
                Reload
              </Button>
            )}
            <IconButton label="Refresh Pi extension host status" size="sm" onClick={() => setPiStatusNonce((n) => n + 1)}>
              <RefreshCw size={14} />
            </IconButton>
          </div>
        </div>
      )}
      {registryOpen && (
        <div className="ext-card" role="region" aria-label="Pi package registry" style={{ flexDirection: "column", alignItems: "stretch", gap: "var(--sp-12)" }}>
          <form
            style={{ display: "flex", alignItems: "center", gap: "var(--sp-8)" }}
            onSubmit={(event) => {
              event.preventDefault()
              void searchRegistry(registryQuery)
            }}
          >
            <div className="search-field" style={{ flex: 1 }}>
              <Search size={14} />
              <input
                value={registryQuery}
                placeholder="Search npm pi-package extensions, skills, themes…"
                aria-label="Search Pi package registry"
                maxLength={200}
                onChange={(event) => setRegistryQuery(event.target.value)}
              />
              {registryQuery.length > 0 && (
                <button type="button" className="search-clear" aria-label="Clear registry search" onClick={() => { setRegistryQuery(""); void searchRegistry("") }}>
                  <X size={12} />
                </button>
              )}
            </div>
            <Button size="sm" variant="primary" type="submit" loading={registryLoading}>
              Search
            </Button>
          </form>
          {registryLoading && registryPackages.length === 0 && (
            <div className="pane-loading">
              <Spinner size={12} /> Searching npm pi-package registry…
            </div>
          )}
          {registryError !== undefined && (
            <p className="ext-desc" style={{ color: "var(--red)", margin: 0 }}>{registryError}</p>
          )}
          {!registryLoading && registryError === undefined && registryPackages.length === 0 && (
            <p className="ext-desc" style={{ margin: 0 }}>No Pi packages matched your search.</p>
          )}
          {registryPackages.length > 0 && (
            <>
              <p className="ext-desc" style={{ margin: 0 }}>
                Showing {registryPackages.length} of {registryTotal.toLocaleString()} packages tagged <code>pi-package</code> on npm.
              </p>
              <ul className="ext-list" style={{ margin: 0 }}>
                {registryPackages.map((pkg) => {
                  const installing = registryInstalling === pkg.name
                  const tags = pkg.keywords.filter((k) => k !== "pi-package").slice(0, 4)
                  return (
                    <li key={pkg.name} className="ext-card">
                      <div className="ext-icon">
                        <Sparkles size={15} />
                      </div>
                      <div className="ext-main">
                        <div className="ext-title">
                          <span className="ext-name">{pkg.name}</span>
                          <span className="ext-version">v{pkg.version}</span>
                          {pkg.author !== undefined && <span className="ext-desc" style={{ margin: 0 }}>by {pkg.author}</span>}
                        </div>
                        {pkg.description !== undefined && <p className="ext-desc">{pkg.description}</p>}
                        {tags.length > 0 && (
                          <div className="ext-caps" style={{ flexWrap: "wrap", marginTop: "var(--sp-4)" }}>
                            {tags.map((tag) => (
                              <span key={tag} className="chip">{tag}</span>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="ext-actions">
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={installing}
                          disabled={registryInstalling !== undefined}
                          onClick={() => installRegistryPackage(pkg)}
                        >
                          Install
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
      )}
      <ListState listing={listing} kind="plugins" empty={<EmptyState icon={<Puzzle size={20} />} title="No plugins installed">Install a plugin from a local folder or archive. Runrail verifies its manifest and file digests first.</EmptyState>}>
        <ul className="ext-list">
          {visible.map((item) => {
            const id = item.manifest.id
            const working = busy === id
            return (
              <li key={id} className={cx("ext-card", item.enabled !== true && "is-disabled")}>
                <div className="ext-icon">
                  <Puzzle size={16} />
                </div>
                <div className="ext-main">
                  <div className="ext-title">
                    <span className="ext-name">{id}</span>
                    {item.manifest.version !== undefined && <span className="ext-version">v{item.manifest.version}</span>}
                    {item.manifest.mode !== undefined && (
                      <span className={cx("pill", item.manifest.mode === "isolated" ? "is-ok" : "is-warn")} title={item.manifest.mode === "isolated" ? "Runs in a separate process with only its declared capabilities" : "Runs inside the engine process with full access"}>
                        {item.manifest.mode === "isolated" ? "Isolated" : "Trusted"}
                      </span>
                    )}
                    {(item.manifest.contributes ?? []).map((kind) => (
                      <span key={kind} className="chip">
                        {kind}
                      </span>
                    ))}
                  </div>
                  {item.manifest.description !== undefined && <p className="ext-desc">{item.manifest.description}</p>}
                  {(item.manifest.capabilities?.length ?? 0) > 0 && (
                    <div className="ext-caps">
                      <ShieldCheck size={12} />
                      {item.manifest.capabilities?.map((capability) => (
                        <span key={capability} className="chip">
                          {capability}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div className="ext-actions">
                  {working && <Spinner size={12} />}
                  <Toggle label={`${item.enabled === true ? "Disable" : "Enable"} ${id}`} checked={item.enabled === true} disabled={working} onChange={(enabled) =>
                      enabled
                        ? confirmAction({
                            title: `Enable ${id}?`,
                            body: `A plugin runs its own code as your user in this project's threads${(item.manifest.capabilities?.length ?? 0) > 0 ? `, with ${item.manifest.capabilities?.join(", ") ?? ""}` : ""}. Enable only plugins you trust.`,
                            confirm: "Enable",
                            danger: true,
                            onConfirm: () => void mutate(id, "plugin.enable", { id }, `${id} enabled`),
                          })
                        : void mutate(id, "plugin.disable", { id }, `${id} disabled`)
                    }
                  />
                  <Menu
                    align="end"
                    trigger={({ toggle, ref }) => (
                      <IconButton ref={ref} label={`${id} actions`} size="sm" disabled={working} onClick={toggle}>
                        <Ellipsis size={14} />
                      </IconButton>
                    )}
                    items={[
                      {
                        id: "activate",
                        label: "Activate",
                        icon: <Play size={14} />,
                        onSelect: () => runPlugin(item, "plugin.activate", "Activate"),
                      },
                      {
                        id: "deactivate",
                        label: "Deactivate",
                        icon: <Square size={14} />,
                        onSelect: () => void mutate(id, "plugin.deactivate", { id }, `${id} deactivated`),
                      },
                      {
                        id: "test",
                        label: "Test plugin",
                        icon: <FlaskConical size={14} />,
                        onSelect: () => runPlugin(item, "plugin.test", "Test"),
                      },
                      {
                        id: "configure",
                        label: "Configure…",
                        icon: <SlidersHorizontal size={14} />,
                        onSelect: () => {
                          const raw = window.prompt(`JSON configuration for ${id}:`, "{}")
                          if (raw === null) return
                          try {
                            const config: unknown = JSON.parse(raw)
                            void mutate(id, "plugin.configure", { id, config }, `${id} configured`)
                          } catch {
                            toast("error", "Configuration must be valid JSON.")
                          }
                        },
                      },
                      { separator: true, id: "sep-manage" },
                      {
                        id: "update",
                        label: "Update from folder…",
                        icon: <RefreshCw size={14} />,
                        onSelect: () =>
                          void getHost()
                            .workspacePick()
                            .then((picked) => {
                              if (picked !== null) void mutate(id, "plugin.update", { id, source: picked.path }, `${id} updated`)
                            }),
                      },
                      {
                        id: "update-archive",
                        label: "Update from archive…",
                        icon: <RefreshCw size={14} />,
                        onSelect: () =>
                          void getHost()
                            .archivePick()
                            .then((path) => {
                              if (path !== null) void mutate(id, "plugin.update", { id, source: path }, `${id} updated`)
                            }),
                      },
                      {
                        id: "rollback",
                        label: "Roll back to previous version",
                        icon: <Undo2 size={14} />,
                        onSelect: () =>
                          confirmAction({
                            title: `Roll back ${id}?`,
                            body: "The previous verified version replaces the current one. New turns use the rolled-back version.",
                            confirm: "Roll back",
                            onConfirm: () => void mutate(id, "plugin.rollback", { id }, `${id} rolled back`),
                          }),
                      },
                      { separator: true, id: "sep" },
                      {
                        id: "remove",
                        label: "Remove",
                        icon: <X size={14} />,
                        danger: true,
                        onSelect: () =>
                          confirmAction({
                            title: `Remove ${id}?`,
                            body: "The plugin and its rollback copy are deleted from this project's plugin store.",
                            confirm: "Remove",
                            danger: true,
                            onConfirm: () => void mutate(id, "plugin.remove", { id }, `${id} removed`),
                          }),
                      },
                    ]}
                  />
                </div>
              </li>
            )
          })}
        </ul>
      </ListState>
    </section>
  )
}

function Packages({
  projectId,
  listing,
  query,
  hideToolbarActions = false,
  installOpen,
  onInstallOpenChange,
  verifySignal = 0,
  onVerifyLoadingChange,
}: {
  readonly projectId: string
  readonly listing: Listing<PackageEntry>
  readonly query: string
  readonly hideToolbarActions?: boolean
  readonly installOpen?: boolean | undefined
  readonly onInstallOpenChange?: (open: boolean) => void
  readonly verifySignal?: number
  readonly onVerifyLoadingChange?: (loading: boolean) => void
}) {
  const [busy, setBusy] = useState<string | undefined>()
  const [verify, setVerify] = useState<{ loading: boolean; results?: readonly { id: string; integrity: string; signature?: string }[] }>({ loading: false })
  const visible = useMemo(() => filterBy(listing.items, query, (item) => `${item.manifest.displayName ?? item.manifest.id} ${item.manifest.description ?? ""} ${(item.manifest.tags ?? []).join(" ")}`), [listing.items, query])
  const integrity = useMemo(() => new Map((verify.results ?? []).map((entry) => [entry.id, entry])), [verify.results])

  const mutate = async (id: string, method: string, params: Record<string, unknown>, done: string): Promise<void> => {
    setBusy(id)
    try {
      await projectRpc(projectId, method, params)
      toast("success", done)
      invalidateCatalog(projectId)
      listing.reload()
    } catch (error) {
      toast("error", explain(error))
    } finally {
      setBusy(undefined)
    }
  }

  const runVerify = useCallback(async (): Promise<void> => {
    setVerify({ loading: true })
    onVerifyLoadingChange?.(true)
    try {
      const value = await projectRpc(projectId, "package.verify")
      const list = Array.isArray(value) ? value : Array.isArray((value as { packages?: unknown }).packages) ? (value as { packages: unknown[] }).packages : []
      const results = list.flatMap((entry) => {
        if (typeof entry !== "object" || entry === null) return []
        const record = entry as { id?: unknown; integrity?: unknown; signature?: unknown }
        return typeof record.id === "string" && typeof record.integrity === "string" ? [{ id: record.id, integrity: record.integrity, ...(typeof record.signature === "string" ? { signature: record.signature } : {}) }] : []
      })
      setVerify({ loading: false, results })
      const failed = results.filter((entry) => entry.integrity !== "verified").length
      toast(failed > 0 ? "error" : "success", failed > 0 ? `${String(failed)} package${failed === 1 ? "" : "s"} failed verification` : "All packages verified")
    } catch (error) {
      setVerify({ loading: false })
      toast("error", explain(error))
    } finally {
      onVerifyLoadingChange?.(false)
    }
  }, [projectId, onVerifyLoadingChange])

  useEffect(() => {
    if (verifySignal > 0 && listing.items.length > 0) void runVerify()
  }, [verifySignal]) // eslint-disable-line react-hooks/exhaustive-deps -- run only when header Verify all button is clicked

  return (
    <section className="ext-section">
      <div className="ext-toolbar">
        <p className="ext-lead">Packages bundle skills, prompts, agents, and plugins. Activation checks the lockfile and each package's digest.</p>
        {!hideToolbarActions && (
          <Button size="sm" icon={<ShieldCheck size={14} />} loading={verify.loading} disabled={listing.items.length === 0} onClick={() => void runVerify()}>
            Verify all
          </Button>
        )}
        <InstallBar
          label="package"
          hideTrigger={hideToolbarActions}
          open={installOpen}
          onOpenChange={onInstallOpenChange}
          onInstall={async (source) => {
            try {
              await projectRpc(projectId, "package.install", { source })
              toast("success", "Package installed. Activate it to use it.")
              listing.reload()
            } catch (error) {
              toast("error", explain(error))
              throw error
            }
          }}
        />
      </div>
      <ListState listing={listing} kind="packages" empty={<EmptyState icon={<Box size={20} />} title="No packages installed">Install a package from a local folder or archive.</EmptyState>}>
        <ul className="ext-list">
          {visible.map((item) => {
            const id = item.manifest.id
            const working = busy === id
            const check = integrity.get(id)
            return (
              <li key={id} className={cx("ext-card", item.enabled !== true && "is-disabled")}>
                <div className="ext-icon">
                  <Box size={16} />
                </div>
                <div className="ext-main">
                  <div className="ext-title">
                    <span className="ext-name">{item.manifest.displayName ?? id}</span>
                    {item.manifest.version !== undefined && <span className="ext-version">v{item.manifest.version}</span>}
                    {item.manifest.packageType !== undefined && <span className="pill">{item.manifest.packageType}</span>}
                    <span className={cx("pill", item.active === true ? "is-ok" : "is-muted")}>{item.active === true ? "Active" : "Inactive"}</span>
                    {check !== undefined && <span className={cx("pill", check.integrity === "verified" ? "is-ok" : "is-error")}>{check.integrity === "verified" ? "Verified" : "Integrity failed"}</span>}
                  </div>
                  {item.manifest.description !== undefined && <p className="ext-desc">{item.manifest.description}</p>}
                  <div className="ext-meta">
                    {item.manifest.publisher !== undefined && <span>by {item.manifest.publisher}</span>}
                    {(item.manifest.tags ?? []).slice(0, 6).map((tag) => (
                      <span key={tag} className="chip">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="ext-actions">
                  {working && <Spinner size={12} />}
                  <Button size="sm" variant={item.active === true ? "secondary" : "secondary"} disabled={working || item.enabled !== true} onClick={() => void mutate(id, item.active === true ? "package.deactivate" : "package.activate", { id }, item.active === true ? `${id} deactivated` : `${id} activated`)}>
                    {item.active === true ? "Deactivate" : "Activate"}
                  </Button>
                  <Toggle label={`${item.enabled === true ? "Disable" : "Enable"} ${id}`} checked={item.enabled === true} disabled={working} onChange={(enabled) =>
                      enabled
                        ? confirmAction({
                            title: `Enable ${id}?`,
                            body: "A package runs its own code as your user once it is active. Enable only packages you trust.",
                            confirm: "Enable",
                            danger: true,
                            onConfirm: () => void mutate(id, "package.enable", { id }, `${id} enabled`),
                          })
                        : void mutate(id, "package.disable", { id }, `${id} disabled`)
                    }
                  />
                  <Menu
                    align="end"
                    trigger={({ toggle, ref }) => (
                      <IconButton ref={ref} label={`${id} actions`} size="sm" disabled={working} onClick={toggle}>
                        <Ellipsis size={14} />
                      </IconButton>
                    )}
                    items={[
                      {
                        id: "update",
                        label: "Update from source…",
                        icon: <RefreshCw size={14} />,
                        onSelect: () =>
                          void getHost()
                            .workspacePick()
                            .then((picked) => {
                              if (picked !== null) void mutate(id, "package.update", { id, source: picked.path }, `${id} updated`)
                            }),
                      },
                      {
                        id: "rollback",
                        label: "Roll back to previous version",
                        icon: <Undo2 size={14} />,
                        onSelect: () =>
                          confirmAction({
                            title: `Roll back ${item.manifest.displayName ?? id}?`,
                            body: "The previous verified version replaces the current one.",
                            confirm: "Roll back",
                            onConfirm: () => void mutate(id, "package.rollback", { id }, `${id} rolled back`),
                          }),
                      },
                      { separator: true, id: "sep" },
                      {
                        id: "remove",
                        label: "Remove",
                        icon: <X size={14} />,
                        danger: true,
                        onSelect: () =>
                          confirmAction({
                            title: `Remove ${item.manifest.displayName ?? id}?`,
                            body: "The package is deleted from this project's package store.",
                            confirm: "Remove",
                            danger: true,
                            onConfirm: () => void mutate(id, "package.remove", { id }, `${id} removed`),
                          }),
                      },
                    ]}
                  />
                </div>
              </li>
            )
          })}
        </ul>
      </ListState>
    </section>
  )
}

/** A project's skills with their switches, as Settings shows them. */
export function ProjectSkills({ projectId, reloadSignal = 0, onCountChange }: { readonly projectId: string; readonly reloadSignal?: number; readonly onCountChange?: (count: number | undefined) => void }) {
  const listing = useListing(projectId, "skills.list", parseSkills)
  const { reload } = listing
  const [query, setQuery] = useState("")
  const [busy, setBusy] = useState<string | undefined>()
  useEffect(() => {
    if (reloadSignal > 0) reload()
  }, [reloadSignal, reload])
  useEffect(() => {
    onCountChange?.(listing.loading && listing.items.length === 0 ? undefined : listing.items.length)
  }, [listing.loading, listing.items.length, onCountChange])

  const visible = useMemo(() => filterBy(listing.items, query, (item) => `${item.name ?? item.id} ${item.description ?? ""}`), [listing.items, query])

  const toggleSkill = async (skill: Skill, enabled: boolean): Promise<void> => {
    setBusy(skill.id)
    try {
      await setSkillEnabled(projectId, skill.id, enabled)
      invalidateCatalog(projectId)
      listing.reload()
    } catch (error) {
      toast("error", explain(error))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <section className="skills-settings">
      {listing.items.length > 0 && (
        <label className="skills-search">
          <Search size={14} aria-hidden="true" />
          <input value={query} placeholder="Filter skills…" aria-label="Filter skills" onChange={(event) => setQuery(event.target.value)} />
          {query.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
      )}
      <ListState
        listing={listing}
        kind="skills"
        empty={
          <div className="entry-empty">
            <Sparkles size={18} />
            <span>
              No skills found. Add a <code>SKILL.md</code> under the project's or your user skills folder and it shows up here.
            </span>
          </div>
        }
      >
        {visible.length === 0 ? (
          <div className="entry-empty">
            <Search size={16} />
            <span>No skills match “{query.trim()}”.</span>
          </div>
        ) : (
          <ul className="skills-card">
            {visible.map((skill) => (
              <li key={skill.id} className={cx("skills-row", skill.enabled === false && "is-disabled")}>
                <span className="entry-mark" aria-hidden="true">
                  <BookOpen size={14} />
                </span>
                <div className="skills-row-main">
                  <span className="skills-row-name">{skill.name ?? skill.id}</span>
                  {skill.description !== undefined && <p className="skills-row-desc">{skill.description}</p>}
                </div>
                <div className="entry-actions">
                  {busy === skill.id && <Spinner size={12} />}
                  <Toggle label={`${skill.enabled === false ? "Enable" : "Disable"} ${skill.name ?? skill.id}`} checked={skill.enabled !== false} disabled={busy === skill.id} onChange={(enabled) => void toggleSkill(skill, enabled)} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </ListState>
    </section>
  )
}

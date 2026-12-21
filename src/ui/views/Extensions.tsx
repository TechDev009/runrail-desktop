import { BookOpen, Box, Ellipsis, FlaskConical, FolderOpen, LayoutPanelLeft, Palette, Play, Plus, Puzzle, RefreshCw, Search, ShieldCheck, SlidersHorizontal, Sparkles, Square, Undo2, X } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { confirmAction } from "../../app/actions"
import { invalidateCatalog } from "../../app/catalog"
import { projectRpc, setSkillEnabled } from "../../app/engines"
import { openPluginPanel } from "../../app/panels"
import { saveThemeProfile, toast, useApp } from "../../app/store"
import { themeProfileFromOrcaTheme } from "../../app/themeProfiles"
import { getHost, isUnsupported, toHostError } from "../../host"
import { fuzzyScore } from "../../lib/fuzzy"
import {
  OrcaAssetResultSchema,
  OrcaCatalogSearchResponseSchema,
  OrcaCatalogSourceSchema,
  OrcaPluginStatusSchema,
  PackageEntrySchema,
  parseList,
  parseOr,
  PiRegistryInstallResponseSchema,
  PiRegistrySearchResponseSchema,
  PiRuntimeStatusSchema,
  PluginEntrySchema,
  SkillSchema,
  type OrcaCatalogPlugin,
  type OrcaCatalogSource,
  type OrcaInstalledPlugin,
  type OrcaPluginStatus,
  type PackageEntry,
  type PiRegistryPackage,
  type PiRuntimeStatus,
  type PluginEntry,
  type Skill,
} from "../../protocol/schemas"
import { Button, cx, EmptyState, IconButton, Menu, Select, Spinner, Tabs, Toggle } from "../common"
import { registerOrcaSyntax } from "../inspector/editor/languages"
import { McpRegistryPanel, SkillsMarketplacePanel } from "./MarketplaceTabs"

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
  const [piCount, setPiCount] = useState(0)

  useEffect(() => {
    onCountsChange?.({
      plugins: plugins.loading && plugins.items.length === 0 && piCount === 0 ? undefined : plugins.items.length + piCount,
      packages: packages.loading && packages.items.length === 0 ? undefined : packages.items.length,
    })
  }, [plugins.loading, plugins.items.length, piCount, packages.loading, packages.items.length, onCountsChange])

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
              ]}
            />
            {projectSelect}
          </div>
        )}
        {tab !== "plugins" && (
          <div className="search-field">
            <Search size={14} />
            <input value={query} placeholder={`Filter ${tab}`} aria-label={`Filter ${tab}`} onChange={(event) => setQuery(event.target.value)} />
            {query.length > 0 && (
              <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="view-body">
        {tab === "plugins" && (
          <Plugins
            projectId={projectId}
            listing={plugins}
            hideToolbarActions={hideToolbarActions}
            installOpen={installOpen}
            onInstallOpenChange={onInstallOpenChange}
            onPiCountChange={setPiCount}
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
      <div className="install-bar-head">
        <span className="install-bar-title">Install local {label}</span>
        <IconButton label="Cancel" size="sm" onClick={() => setOpen(false)}>
          <X size={14} />
        </IconButton>
      </div>
      <p className="install-bar-hint">
        Choose a folder or <code>.tar</code>/<code>.tgz</code> archive on your computer. To search and install npm Pi packages, use <strong>Marketplace</strong>.
      </p>
      <div className="install-bar-row">
        <input
          className="input"
          autoFocus
          value={source}
          placeholder={`/path/to/${label} or archive.tgz`}
          aria-label={`${label} source`}
          onChange={(event) => setSource(event.target.value)}
        />
        <Button
          size="sm"
          type="button"
          icon={<FolderOpen size={14} />}
          onClick={() =>
            void getHost()
              .workspacePick()
              .then((picked) => picked !== null && setSource(picked.path))
          }
        >
          Browse…
        </Button>
      </div>
      <div className="install-bar-actions">
        <Button size="sm" type="button" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        <Button size="sm" variant="primary" type="submit" loading={busy} disabled={source.trim().length === 0}>
          Install {label}
        </Button>
      </div>
    </form>
  )
}

function PiMark() {
  return (
    <span className="pi-mark" title="Pi plugin" aria-label="Pi plugin">
      π
    </span>
  )
}

function OrcaMark() {
  return (
    <span className="pi-mark" title="Orca plugin" aria-label="Orca plugin">
      Orca
    </span>
  )
}

function PluginIcon({ src, fallback }: { readonly src?: string | undefined; readonly fallback: ReactNode }) {
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
  }, [src])
  const safeSrc = src !== undefined && (src.startsWith("https://") || src.startsWith("data:image/")) ? src : undefined
  if (safeSrc === undefined || failed) return <>{fallback}</>
  return <img src={safeSrc} alt="" className="plugin-icon-img" onError={() => setFailed(true)} />
}

function parsePiPackageDisplay(source: string): { readonly displayName: string; readonly version: string | undefined; readonly origin: "npm" | "git" | "local" } {
  const isNpm = source.startsWith("npm:")
  const isGit = source.startsWith("git:") || source.startsWith("https://")
  const raw = isNpm ? source.slice(4) : source.startsWith("git:") ? source.slice(4) : source
  const versionMatch = isNpm
    ? raw.startsWith("@")
      ? raw.match(/^(@[^/]+\/[^@]+)(?:@(.+))?$/)
      : raw.match(/^([^@]+)(?:@(.+))?$/)
    : null
  return {
    displayName: versionMatch?.[1] ?? raw,
    version: versionMatch?.[2],
    origin: isNpm ? "npm" : isGit ? "git" : "local",
  }
}

type PluginsSubTab = "installed" | "marketplace"
type MarketplaceSource = "pi" | "orca" | "mcp" | "skills"

function Plugins({
  projectId,
  listing,
  hideToolbarActions = false,
  installOpen,
  onInstallOpenChange,
  onPiCountChange,
}: {
  readonly projectId: string
  readonly listing: Listing<PluginEntry>
  readonly hideToolbarActions?: boolean
  readonly installOpen?: boolean | undefined
  readonly onInstallOpenChange?: (open: boolean) => void
  readonly onPiCountChange?: (count: number) => void
}) {
  const activeThreadId = useApp((state) => state.layout.activeThreadId)
  const [busy, setBusy] = useState<string | undefined>()
  const [pluginsTab, setPluginsTab] = useState<PluginsSubTab>("installed")
  const [marketSource, setMarketSource] = useState<MarketplaceSource>("pi")
  const [installedQuery, setInstalledQuery] = useState("")
  const [piStatus, setPiStatus] = useState<PiRuntimeStatus | undefined>()
  const [piStatusNonce, setPiStatusNonce] = useState(0)
  const [piActionBusy, setPiActionBusy] = useState<string | undefined>()
  const [orcaStatus, setOrcaStatus] = useState<OrcaPluginStatus | undefined>()
  const [orcaActionBusy, setOrcaActionBusy] = useState<string | undefined>()
  const [orcaQuery, setOrcaQuery] = useState("")
  const [orcaActiveQuery, setOrcaActiveQuery] = useState("")
  const [orcaLoading, setOrcaLoading] = useState(false)
  const [orcaError, setOrcaError] = useState<string | undefined>()
  const [orcaCatalogs, setOrcaCatalogs] = useState<readonly OrcaCatalogSource[]>([])
  const [orcaResults, setOrcaResults] = useState<readonly OrcaCatalogPlugin[]>([])
  const [orcaTotal, setOrcaTotal] = useState(0)
  const [orcaCatalogUrl, setOrcaCatalogUrl] = useState("")
  const [orcaCatalogBusy, setOrcaCatalogBusy] = useState(false)
  const [registryQuery, setRegistryQuery] = useState("")
  const [registryActiveQuery, setRegistryActiveQuery] = useState("")
  const [registryLoading, setRegistryLoading] = useState(false)
  const [registryLoadingMore, setRegistryLoadingMore] = useState(false)
  const [registryError, setRegistryError] = useState<string | undefined>()
  const [registryTotal, setRegistryTotal] = useState(0)
  const [registryPackages, setRegistryPackages] = useState<readonly PiRegistryPackage[]>([])
  const [registryHasMore, setRegistryHasMore] = useState(false)
  const [registryInstalling, setRegistryInstalling] = useState<string | undefined>()
  const registrySentinelRef = useRef<HTMLDivElement | null>(null)
  const orcaSearchSeqRef = useRef(0)
  const registrySearchSeqRef = useRef(0)
  const visible = useMemo(() => filterBy(listing.items, installedQuery, (item) => `${item.manifest.id} ${item.manifest.description ?? ""}`), [listing.items, installedQuery])

  const packageExtensionPaths = useMemo(() => {
    const set = new Set<string>()
    for (const pkg of piStatus?.installedPackages ?? []) {
      for (const p of pkg.extensionPaths ?? []) set.add(p)
    }
    return set
  }, [piStatus?.installedPackages])

  const unownedActiveExtensions = useMemo(
    () => (piStatus?.extensions ?? []).filter((ext) => ext.path === undefined || !packageExtensionPaths.has(ext.path)),
    [piStatus?.extensions, packageExtensionPaths],
  )

  const inactiveDiscovered = useMemo(() => {
    if (piStatus === undefined) return []
    const activePaths = new Set(piStatus.extensions.map((ext) => ext.path).filter((p): p is string => p !== undefined))
    return piStatus.discovered.filter((p) => !activePaths.has(p) && !packageExtensionPaths.has(p))
  }, [piStatus, packageExtensionPaths])

  const filteredInstalledPackages = useMemo(() => {
    const list = piStatus?.installedPackages ?? []
    return filterBy(list, installedQuery, (pkg) => {
      const parsed = parsePiPackageDisplay(pkg.source)
      return `${parsed.displayName} ${pkg.version ?? parsed.version ?? ""} ${pkg.description ?? ""} ${parsed.origin} ${pkg.scope} ${pkg.source}`
    })
  }, [piStatus?.installedPackages, installedQuery])

  const filteredActiveExtensions = useMemo(
    () => filterBy(unownedActiveExtensions, installedQuery, (ext) => `${ext.id} ${ext.path ?? ""}`),
    [unownedActiveExtensions, installedQuery],
  )

  const filteredDiscovered = useMemo(
    () => filterBy(inactiveDiscovered, installedQuery, (extPath) => `${extPath.split("/").pop() ?? extPath} ${extPath}`),
    [inactiveDiscovered, installedQuery],
  )

  const filteredOrcaPlugins = useMemo(
    () =>
      filterBy(
        orcaStatus?.plugins ?? [],
        installedQuery,
        (item) => `${item.manifest.name} ${item.id} ${item.manifest.description ?? ""} ${item.manifest.execution} ${item.scope}`,
      ),
    [orcaStatus?.plugins, installedQuery],
  )

  const orcaCount = orcaStatus?.plugins.length ?? 0
  const piCount = (piStatus?.installedPackages.length ?? 0) + unownedActiveExtensions.length + inactiveDiscovered.length + orcaCount
  const installedCount = piCount + listing.items.length

  useEffect(() => {
    onPiCountChange?.(piCount)
  }, [piCount, onPiCountChange])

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
    projectRpc(projectId, "plugin.orca.status")
      .then((value) => {
        if (!live) return
        const parsed = parseOr(OrcaPluginStatusSchema, value)
        setOrcaStatus(parsed)
        if (parsed !== undefined) {
          for (const syntax of parsed.syntaxes) {
            void projectRpc(projectId, "plugin.orca.asset", { pluginId: syntax.pluginId, path: syntax.path })
              .then((assetRaw) => {
                const asset = parseOr(OrcaAssetResultSchema, assetRaw)
                if (asset === undefined) return
                try {
                  registerOrcaSyntax({
                    id: syntax.id,
                    scopeName: syntax.scopeName,
                    extensions: syntax.extensions,
                    filenames: syntax.filenames,
                    grammar: JSON.parse(asset.content) as unknown,
                  })
                } catch {
                  // Ignore malformed TextMate grammar files.
                }
              })
              .catch(() => undefined)
          }
        }
      })
      .catch(() => {
        if (live) setOrcaStatus(undefined)
      })
    return () => {
      live = false
    }
  }, [projectId, piStatusNonce])

  const searchOrcaCatalog = useCallback(async (searchText: string): Promise<void> => {
    const trimmed = searchText.trim()
    if (trimmed.length < 2) {
      orcaSearchSeqRef.current += 1
      setOrcaResults([])
      setOrcaTotal(0)
      setOrcaActiveQuery("")
      setOrcaError(undefined)
      setOrcaLoading(false)
      return
    }
    const seq = (orcaSearchSeqRef.current += 1)
    setOrcaLoading(true)
    setOrcaError(undefined)
    setOrcaActiveQuery(trimmed)
    try {
      const raw = await projectRpc(projectId, "plugin.orca.catalog.search", { query: trimmed, size: 30 })
      if (seq !== orcaSearchSeqRef.current) return
      const parsed = parseOr(OrcaCatalogSearchResponseSchema, raw)
      if (parsed === undefined) {
        setOrcaError("Orca catalog search returned an unexpected response.")
        setOrcaResults([])
        setOrcaTotal(0)
        return
      }
      setOrcaCatalogs(parsed.catalogs)
      setOrcaResults(parsed.plugins)
      setOrcaTotal(parsed.total)
    } catch (error) {
      if (seq !== orcaSearchSeqRef.current) return
      setOrcaError(explain(error))
      setOrcaResults([])
      setOrcaTotal(0)
    } finally {
      if (seq === orcaSearchSeqRef.current) setOrcaLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    if (pluginsTab !== "marketplace" || marketSource !== "orca") return
    let live = true
    void projectRpc(projectId, "plugin.orca.catalog.list")
      .then((raw) => {
        if (!live) return
        const list = typeof raw === "object" && raw !== null && "catalogs" in raw ? (raw as { catalogs?: unknown }).catalogs : undefined
        setOrcaCatalogs(parseList(OrcaCatalogSourceSchema, list))
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [pluginsTab, marketSource, projectId])

  useEffect(() => {
    if (pluginsTab !== "marketplace" || marketSource !== "orca") return
    const trimmed = orcaQuery.trim()
    if (trimmed.length < 2) {
      orcaSearchSeqRef.current += 1
      setOrcaResults([])
      setOrcaTotal(0)
      setOrcaActiveQuery("")
      setOrcaError(undefined)
      setOrcaLoading(false)
      return
    }
    const timer = window.setTimeout(() => {
      void searchOrcaCatalog(trimmed)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [pluginsTab, marketSource, orcaQuery, searchOrcaCatalog])

  const installOrcaCatalogPlugin = (plugin: OrcaCatalogPlugin): void => {
    confirmAction({
      title: `Install Orca plugin ${plugin.name}?`,
      body: `Installs ${plugin.id} v${plugin.latest.version} pinned to commit ${plugin.latest.commit.slice(0, 10)} (sha256:${plugin.latest.contentHash.slice(0, 12)}…) into this project.`,
      confirm: "Install",
      danger: true,
      onConfirm: () => {
        setOrcaActionBusy(`install:${plugin.id}`)
        void projectRpc(projectId, "plugin.orca.install", {
          source: {
            kind: "git",
            url: plugin.source.url,
            ...(plugin.source.ref === undefined ? {} : { ref: plugin.source.ref }),
            ...(plugin.source.path === undefined ? {} : { path: plugin.source.path }),
            commit: plugin.latest.commit,
            expectedContentHash: plugin.latest.contentHash,
          },
          scope: "project",
          approvalGranted: true,
        })
          .then(() => {
            toast("success", `Installed Orca plugin ${plugin.name}`)
            invalidateCatalog(projectId)
            setPiStatusNonce((n) => n + 1)
          })
          .catch((error: unknown) => toast("error", explain(error)))
          .finally(() => setOrcaActionBusy(undefined))
      },
    })
  }

  const toggleOrcaPlugin = (item: OrcaInstalledPlugin, enabled: boolean): void => {
    const run = (): void => {
      setOrcaActionBusy(`toggle:${item.id}`)
      void projectRpc(projectId, enabled ? "plugin.orca.enable" : "plugin.orca.disable", {
        id: item.id,
        scope: item.scope,
        approvalGranted: true,
      })
        .then(() => {
          toast("success", `${item.manifest.name} ${enabled ? "enabled" : "disabled"}`)
          invalidateCatalog(projectId)
          setPiStatusNonce((n) => n + 1)
        })
        .catch((error: unknown) => toast("error", explain(error)))
        .finally(() => setOrcaActionBusy(undefined))
    }
    if (enabled) {
      confirmAction({
        title: `Enable ${item.manifest.name}?`,
        body: `Enables Orca plugin ${item.id} (${item.manifest.execution})${item.manifest.capabilities.length > 0 ? ` with capabilities: ${item.manifest.capabilities.join(", ")}` : ""}.`,
        confirm: "Enable",
        danger: true,
        onConfirm: run,
      })
    } else {
      run()
    }
  }

  const uninstallOrcaPlugin = (item: OrcaInstalledPlugin): void => {
    confirmAction({
      title: `Uninstall ${item.manifest.name}?`,
      body: `Removes Orca plugin ${item.id} and its local plugin storage from this ${item.scope === "project" ? "project" : "user"} store.`,
      confirm: "Uninstall",
      danger: true,
      onConfirm: () => {
        setOrcaActionBusy(`uninstall:${item.id}`)
        void projectRpc(projectId, "plugin.orca.uninstall", {
          id: item.id,
          scope: item.scope,
          approvalGranted: true,
        })
          .then(() => {
            toast("success", `Uninstalled ${item.manifest.name}`)
            invalidateCatalog(projectId)
            setPiStatusNonce((n) => n + 1)
          })
          .catch((error: unknown) => toast("error", explain(error)))
          .finally(() => setOrcaActionBusy(undefined))
      },
    })
  }

  const applyOrcaTheme = async (pluginId: string, themeId: string, label: string, path: string): Promise<void> => {
    setOrcaActionBusy(`theme:${pluginId}:${themeId}`)
    try {
      const raw = await projectRpc(projectId, "plugin.orca.asset", { pluginId, path })
      const asset = parseOr(OrcaAssetResultSchema, raw)
      if (asset === undefined) {
        toast("error", "Theme asset could not be read.")
        return
      }
      const mapped = themeProfileFromOrcaTheme(pluginId, themeId, asset.content, label)
      if (mapped === undefined) {
        toast("error", "Orca theme JSON is not in a recognized format.")
        return
      }
      saveThemeProfile(mapped.profile, true)
      toast("success", `Applied Orca theme “${mapped.profile.name}”`)
    } catch (error) {
      toast("error", explain(error))
    } finally {
      setOrcaActionBusy(undefined)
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

  const searchRegistry = useCallback(async (searchText: string, options?: { append?: boolean; offset?: number }): Promise<void> => {
    const trimmed = searchText.trim()
    const append = options?.append === true
    if (trimmed.length < 2) {
      if (!append) {
        registrySearchSeqRef.current += 1
        setRegistryPackages([])
        setRegistryTotal(0)
        setRegistryHasMore(false)
        setRegistryActiveQuery("")
        setRegistryError(undefined)
        setRegistryLoading(false)
      }
      return
    }
    const seq = append ? registrySearchSeqRef.current : (registrySearchSeqRef.current += 1)
    if (append) {
      setRegistryLoadingMore(true)
    } else {
      setRegistryLoading(true)
      setRegistryError(undefined)
      setRegistryActiveQuery(trimmed)
    }
    const from = append ? (options?.offset ?? 0) : 0
    try {
      const response = parseOr(
        PiRegistrySearchResponseSchema,
        await projectRpc(projectId, "plugin.pi.registry.search", { query: trimmed, size: 20, from }),
      )
      if (seq !== registrySearchSeqRef.current) return
      if (response === undefined) {
        if (!append) {
          setRegistryError("Registry search returned an unexpected response.")
          setRegistryPackages([])
          setRegistryTotal(0)
          setRegistryHasMore(false)
        } else {
          setRegistryHasMore(false)
        }
        return
      }
      setRegistryTotal(response.total)
      if (append) {
        setRegistryPackages((prev) => {
          const seen = new Set(prev.map((pkg) => pkg.name))
          return [...prev, ...response.packages.filter((pkg) => !seen.has(pkg.name))]
        })
        setRegistryHasMore(response.packages.length > 0 && from + response.packages.length < response.total)
      } else {
        setRegistryPackages(response.packages)
        setRegistryHasMore(response.packages.length > 0 && response.packages.length < response.total)
      }
    } catch (error) {
      if (seq !== registrySearchSeqRef.current) return
      if (!append) {
        setRegistryError(explain(error))
        setRegistryPackages([])
        setRegistryTotal(0)
        setRegistryHasMore(false)
      } else {
        toast("error", explain(error))
        setRegistryHasMore(false)
      }
    } finally {
      if (seq === registrySearchSeqRef.current) {
        setRegistryLoading(false)
        setRegistryLoadingMore(false)
      }
    }
  }, [projectId])

  useEffect(() => {
    if (pluginsTab !== "marketplace" || marketSource !== "pi") return
    const trimmed = registryQuery.trim()
    if (trimmed.length < 2) {
      registrySearchSeqRef.current += 1
      setRegistryPackages([])
      setRegistryTotal(0)
      setRegistryHasMore(false)
      setRegistryActiveQuery("")
      setRegistryError(undefined)
      setRegistryLoading(false)
      return
    }
    const timer = window.setTimeout(() => {
      void searchRegistry(trimmed)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [pluginsTab, marketSource, registryQuery, searchRegistry])

  const loadMoreRegistry = useCallback((): void => {
    if (registryLoading || registryLoadingMore || !registryHasMore || registryActiveQuery.length < 2) return
    void searchRegistry(registryActiveQuery, { append: true, offset: registryPackages.length })
  }, [registryLoading, registryLoadingMore, registryHasMore, registryActiveQuery, registryPackages.length, searchRegistry])

  useEffect(() => {
    if (pluginsTab !== "marketplace" || !registryHasMore || registryLoading || registryLoadingMore) return
    const node = registrySentinelRef.current
    if (node === null) return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          loadMoreRegistry()
        }
      },
      { rootMargin: "120px" },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [pluginsTab, registryHasMore, registryLoading, registryLoadingMore, loadMoreRegistry])

  const installedPackageNames = useMemo(() => {
    const set = new Set<string>()
    for (const pkg of piStatus?.installedPackages ?? []) {
      const normalized = pkg.source.startsWith("npm:") ? pkg.source.slice(4) : pkg.source
      const baseName = normalized.startsWith("@")
        ? normalized.replace(/^(@[^/]+\/[^@]+)@.*$/, "$1")
        : normalized.replace(/^([^@]+)@.*$/, "$1")
      set.add(baseName)
      set.add(pkg.source)
    }
    return set
  }, [piStatus?.installedPackages])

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

  const uninstallPiPackage = (source: string, scope: "project" | "user", displayName: string): void => {
    const busyKey = `uninstall:${scope}:${source}`
    confirmAction({
      title: `Uninstall ${displayName}?`,
      body: `This removes ${source} from ${scope === "project" ? "this project's Pi settings" : "your global Pi settings"} using \`pi remove${scope === "project" ? " -l" : ""}\`.`,
      confirm: "Uninstall",
      danger: true,
      onConfirm: () => {
        setPiActionBusy(busyKey)
        void projectRpc(projectId, "plugin.pi.registry.uninstall", { source, scope, approvalGranted: true })
          .then(() => {
            toast("success", `Uninstalled ${displayName}`)
            invalidateCatalog(projectId)
            setPiStatusNonce((n) => n + 1)
            listing.reload()
          })
          .catch((error: unknown) => toast("error", explain(error)))
          .finally(() => setPiActionBusy(undefined))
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

  const activatePiPackage = (source: string, displayName: string, paths: readonly string[]): void => {
    const busyKey = `activate-pkg:${source}`
    confirmAction({
      title: `Activate ${displayName}?`,
      body: `This loads and runs ${paths.length === 1 ? paths[0]! : `${paths.length} extension entrypoints from ${displayName}`} inside the Runrail native engine as your user. Continue only if you trust this package.`,
      confirm: "Activate",
      danger: true,
      onConfirm: () => {
        setPiActionBusy(busyKey)
        void (async () => {
          try {
            for (const path of paths) {
              await projectRpc(projectId, "plugin.pi.activate", { path, approvalGranted: true })
            }
            toast("success", `Activated ${displayName}`)
            invalidateCatalog(projectId)
            setPiStatusNonce((n) => n + 1)
          } catch (error) {
            toast("error", explain(error))
          } finally {
            setPiActionBusy(undefined)
          }
        })()
      },
    })
  }

  const deactivatePiPackage = (source: string, displayName: string, activeIds: readonly string[]): void => {
    const busyKey = `deactivate-pkg:${source}`
    setPiActionBusy(busyKey)
    void (async () => {
      try {
        for (const id of activeIds) {
          await projectRpc(projectId, "plugin.pi.deactivate", { id })
        }
        toast("success", `Deactivated ${displayName}`)
        invalidateCatalog(projectId)
        setPiStatusNonce((n) => n + 1)
      } catch (error) {
        toast("error", explain(error))
      } finally {
        setPiActionBusy(undefined)
      }
    })()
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
        {!hideToolbarActions && !installOpen && (
          <Button size="sm" variant="secondary" icon={<Plus size={14} />} onClick={() => onInstallOpenChange?.(true)}>
            Install plugin
          </Button>
        )}
      </div>
      <div className="extensions-toolbar-row">
        <Tabs
          label="Plugins view"
          value={pluginsTab}
          onChange={setPluginsTab}
          options={[
            { value: "installed", label: "Installed", count: installedCount },
            { value: "marketplace", label: "Marketplace" },
          ]}
        />
      </div>
      <InstallBar
        label="plugin"
        hideTrigger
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
      {pluginsTab === "installed" && (
        <div className="ext-filter-row">
          <div className="search-field">
            <Search size={14} />
            <input
              value={installedQuery}
              placeholder="Filter installed"
              aria-label="Filter installed"
              onChange={(event) => setInstalledQuery(event.target.value)}
            />
            {installedQuery.length > 0 && (
              <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setInstalledQuery("")}>
                <X size={12} />
              </button>
            )}
          </div>
          {piStatus?.available && piStatus.extensions.length > 0 && (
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
          <IconButton
            label="Refresh installed plugins"
            size="sm"
            onClick={() => {
              setPiStatusNonce((n) => n + 1)
              listing.reload()
            }}
          >
            <RefreshCw size={14} />
          </IconButton>
        </div>
      )}
      {pluginsTab === "installed" && (filteredInstalledPackages.length > 0 || filteredActiveExtensions.length > 0 || filteredDiscovered.length > 0) && (
        <div className="integrations-grid" role="list" aria-label="Installed Pi plugins">
          {filteredInstalledPackages.map((pkg) => {
            const { displayName, version: parsedVersion, origin } = parsePiPackageDisplay(pkg.source)
            const version = pkg.version ?? parsedVersion
            const entryPaths = pkg.extensionPaths ?? []
            const activeExts = (piStatus?.extensions ?? []).filter((ext) => ext.path !== undefined && entryPaths.includes(ext.path))
            const isActive = activeExts.length > 0
            const uninstallKey = `uninstall:${pkg.scope}:${pkg.source}`
            const uninstalling = piActionBusy === uninstallKey
            const toggling = piActionBusy === `activate-pkg:${pkg.source}` || piActionBusy === `deactivate-pkg:${pkg.source}`
            return (
              <div key={`pkg-${pkg.scope}-${pkg.source}`} className="integrations-card" role="listitem">
                <div className="integrations-card-top">
                  <div className="integrations-logo">
                    <PluginIcon src={pkg.icon} fallback={<Box size={14} />} />
                  </div>
                  <div className="integrations-card-title">
                    <div className="integrations-card-heading">
                      <strong>{displayName}</strong>
                      <PiMark />
                      {version !== undefined && <span className="ext-version">v{version}</span>}
                      {isActive && <span className="integrations-state is-ok">Active</span>}
                    </div>
                    <span className="integrations-line integrations-line-clamp">
                      {pkg.description !== undefined ? `${pkg.description} · ${origin}` : origin}
                    </span>
                  </div>
                  <div className="integrations-actions">
                    <span className="integrations-state">{pkg.scope === "project" ? "Project" : "Global"}</span>
                    {piStatus?.available && entryPaths.length > 0 && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={toggling}
                        disabled={piActionBusy !== undefined}
                        onClick={() => isActive
                          ? deactivatePiPackage(pkg.source, displayName, activeExts.map((ext) => ext.id))
                          : activatePiPackage(pkg.source, displayName, entryPaths)
                        }
                      >
                        {isActive ? "Deactivate" : "Activate"}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={uninstalling}
                      disabled={piActionBusy !== undefined}
                      onClick={() => uninstallPiPackage(pkg.source, pkg.scope, displayName)}
                    >
                      Uninstall
                    </Button>
                  </div>
                </div>
              </div>
            )
          })}
          {filteredActiveExtensions.map((ext) => (
            <div key={`ext-${ext.id}`} className="integrations-card" role="listitem">
              <div className="integrations-card-top">
                <div className="integrations-logo">
                  <Puzzle size={14} />
                </div>
                <div className="integrations-card-title">
                  <div className="integrations-card-heading">
                    <strong>{ext.id}</strong>
                    <PiMark />
                    <span className={cx("integrations-state", ext.active && "is-ok")}>{ext.active ? "Active" : "Inactive"}</span>
                  </div>
                  {ext.path !== undefined && <span className="integrations-line"><code>{ext.path}</code></span>}
                </div>
                {piStatus?.available && (
                  <div className="integrations-actions">
                    <Button
                      size="sm"
                      disabled={piActionBusy !== undefined}
                      loading={piActionBusy === `deactivate:${ext.id}`}
                      onClick={() => void runPiAction(`deactivate:${ext.id}`, "plugin.pi.deactivate", { id: ext.id }, `Deactivated ${ext.id}`)}
                    >
                      Deactivate
                    </Button>
                  </div>
                )}
              </div>
            </div>
          ))}
          {filteredDiscovered.map((extPath) => (
            <div key={`disc-${extPath}`} className="integrations-card" role="listitem">
              <div className="integrations-card-top">
                <div className="integrations-logo">
                  <Puzzle size={14} />
                </div>
                <div className="integrations-card-title">
                  <div className="integrations-card-heading">
                    <strong>{extPath.split("/").pop() ?? extPath}</strong>
                    <PiMark />
                  </div>
                  <span className="integrations-line"><code>{extPath}</code></span>
                </div>
                <div className="integrations-actions">
                  {piStatus?.available ? (
                    <Button
                      size="sm"
                      disabled={piActionBusy !== undefined}
                      loading={piActionBusy === `activate:${extPath}`}
                      onClick={() => activatePiExtension(extPath)}
                    >
                      Activate
                    </Button>
                  ) : (
                    <span className="integrations-state">Local</span>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
      {pluginsTab === "installed" && filteredOrcaPlugins.length > 0 && (
        <div className="integrations-grid" role="list" aria-label="Installed Orca plugins" style={{ marginTop: "var(--sp-8)" }}>
          {filteredOrcaPlugins.map((item) => {
            const working = orcaActionBusy !== undefined && orcaActionBusy.includes(item.id)
            const htmlPanels = item.manifest.contributes.panels.filter((p) => p.ui === "html")
            return (
              <div key={`orca-${item.scope}-${item.id}`} className={cx("integrations-card", !item.enabled && "is-disabled")} role="listitem">
                <div className="integrations-card-top">
                  <div className="integrations-logo">
                    <Puzzle size={14} />
                  </div>
                  <div className="integrations-card-title">
                    <div className="integrations-card-heading">
                      <strong>{item.manifest.name}</strong>
                      <OrcaMark />
                      <span className="ext-version">v{item.manifest.version}</span>
                      <span className="pill">{item.manifest.execution}</span>
                      <span className={cx("pill", item.compatibility.level === "supported" ? "is-ok" : "is-warn")}>
                        {item.compatibility.level === "supported" ? "Supported" : "Partial"}
                      </span>
                    </div>
                    {item.manifest.description !== undefined && (
                      <span className="integrations-line integrations-line-clamp">{item.manifest.description}</span>
                    )}
                    <div className="ext-caps" style={{ flexWrap: "wrap", marginTop: "var(--sp-4)" }}>
                      {item.manifest.contributes.themes.length > 0 && <span className="chip">{item.manifest.contributes.themes.length} theme</span>}
                      {item.manifest.contributes.syntaxes.length > 0 && <span className="chip">{item.manifest.contributes.syntaxes.length} syntax</span>}
                      {item.manifest.contributes.mcpServers.length > 0 && <span className="chip">{item.manifest.contributes.mcpServers.length} MCP</span>}
                      {item.manifest.contributes.agentHarnesses.length > 0 && <span className="chip">{item.manifest.contributes.agentHarnesses.length} CLI adapter (terminal only)</span>}
                      {htmlPanels.length > 0 && <span className="chip">{htmlPanels.length} panel</span>}
                    </div>
                  </div>
                  <div className="integrations-actions">
                    {item.enabled && item.manifest.contributes.themes[0] !== undefined && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Palette size={13} />}
                        disabled={working}
                        onClick={() => {
                          const t = item.manifest.contributes.themes[0]!
                          void applyOrcaTheme(item.id, t.id, t.label, t.path)
                        }}
                      >
                        Apply theme
                      </Button>
                    )}
                    {item.enabled && htmlPanels[0] !== undefined && activeThreadId !== undefined && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<LayoutPanelLeft size={13} />}
                        disabled={working}
                        onClick={() => {
                          const p = htmlPanels[0]!
                          openPluginPanel(activeThreadId, { pluginId: item.id, panelId: p.id, title: p.title })
                        }}
                      >
                        Open panel
                      </Button>
                    )}
                    <Toggle
                      label={`${item.enabled ? "Disable" : "Enable"} ${item.manifest.name}`}
                      checked={item.enabled}
                      disabled={working}
                      onChange={(enabled) => toggleOrcaPlugin(item, enabled)}
                    />
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={working}
                      onClick={() => uninstallOrcaPlugin(item)}
                    >
                      Uninstall
                    </Button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
      {pluginsTab === "installed" && installedQuery.trim().length > 0 && filteredInstalledPackages.length === 0 && filteredActiveExtensions.length === 0 && filteredDiscovered.length === 0 && filteredOrcaPlugins.length === 0 && visible.length === 0 && (
        <div className="entry-empty">
          <Search size={16} />
          <span>No installed plugins match “{installedQuery.trim()}”.</span>
        </div>
      )}
      {pluginsTab === "marketplace" && (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--sp-10)" }}>
          <Tabs
            label="Marketplace source"
            value={marketSource}
            onChange={setMarketSource}
            options={[
              { value: "pi", label: "Pi (npm)" },
              { value: "orca", label: "Orca (Git catalogs)" },
              { value: "mcp", label: "MCP Registry" },
              { value: "skills", label: "Skills" },
            ]}
          />
          {marketSource === "mcp" && <McpRegistryPanel projectId={projectId} />}
          {marketSource === "skills" && <SkillsMarketplacePanel projectId={projectId} />}
          {marketSource === "orca" && (
            <div className="ext-card" role="region" aria-label="Orca plugin catalogs" style={{ flexDirection: "column", alignItems: "stretch", gap: "var(--sp-12)" }}>
              <form
                style={{ display: "flex", alignItems: "center", gap: "var(--sp-8)" }}
                onSubmit={(event) => {
                  event.preventDefault()
                  void searchOrcaCatalog(orcaQuery)
                }}
              >
                <div className="search-field" style={{ flex: 1 }}>
                  <Search size={14} />
                  <input
                    value={orcaQuery}
                    placeholder="Search Orca themes, syntaxes, MCP servers, sandboxed panels…"
                    aria-label="Search Orca plugin catalogs"
                    maxLength={200}
                    onChange={(event) => setOrcaQuery(event.target.value)}
                  />
                  {orcaQuery.length > 0 && (
                    <button
                      type="button"
                      className="search-clear"
                      aria-label="Clear Orca search"
                      onClick={() => {
                        setOrcaQuery("")
                        setOrcaResults([])
                        setOrcaTotal(0)
                        setOrcaActiveQuery("")
                        setOrcaError(undefined)
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
                <Button size="sm" variant="primary" type="submit" loading={orcaLoading} disabled={orcaQuery.trim().length < 2}>
                  Search
                </Button>
              </form>
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: "var(--sp-6)" }}>
                {orcaCatalogs.map((cat) => (
                  <span key={cat.id} className="chip" style={{ display: "inline-flex", alignItems: "center", gap: "var(--sp-4)" }}>
                    {cat.name}
                    {!cat.builtIn && (
                      <button
                        type="button"
                        aria-label={`Remove ${cat.name}`}
                        style={{ background: "none", border: 0, padding: 0, cursor: "pointer", color: "inherit" }}
                        onClick={() => {
                          setOrcaCatalogBusy(true)
                          void projectRpc(projectId, "plugin.orca.catalog.remove", { id: cat.id })
                            .then((raw) => {
                              const list = typeof raw === "object" && raw !== null && "catalogs" in raw ? (raw as { catalogs?: unknown }).catalogs : undefined
                              if (list !== undefined) setOrcaCatalogs(parseList(OrcaCatalogSourceSchema, list))
                              if (orcaQuery.trim().length >= 2) return searchOrcaCatalog(orcaQuery)
                            })
                            .catch((error: unknown) => toast("error", explain(error)))
                            .finally(() => setOrcaCatalogBusy(false))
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
                    const trimmed = orcaCatalogUrl.trim()
                    if (trimmed.length === 0) return
                    setOrcaCatalogBusy(true)
                    void projectRpc(projectId, "plugin.orca.catalog.add", { url: trimmed })
                      .then((raw) => {
                        setOrcaCatalogUrl("")
                        toast("success", "Added Orca catalog")
                        const list = typeof raw === "object" && raw !== null && "catalogs" in raw ? (raw as { catalogs?: unknown }).catalogs : undefined
                        if (list !== undefined) setOrcaCatalogs(parseList(OrcaCatalogSourceSchema, list))
                        if (orcaQuery.trim().length >= 2) return searchOrcaCatalog(orcaQuery)
                      })
                      .catch((error: unknown) => toast("error", explain(error)))
                      .finally(() => setOrcaCatalogBusy(false))
                  }}
                >
                  <input
                    className="input"
                    value={orcaCatalogUrl}
                    placeholder="Add custom https catalog repo URL…"
                    aria-label="Custom Orca catalog URL"
                    style={{ width: 240, height: 28 }}
                    onChange={(event) => setOrcaCatalogUrl(event.target.value)}
                  />
                  <Button size="sm" variant="secondary" type="submit" loading={orcaCatalogBusy} disabled={orcaCatalogUrl.trim().length === 0}>
                    Add catalog
                  </Button>
                </form>
              </div>
              {orcaQuery.trim().length < 2 && !orcaLoading && orcaError === undefined && (
                <p className="ext-desc" style={{ margin: 0 }}>
                  Type at least 2 characters to search Orca plugin catalogs.
                </p>
              )}
              {orcaLoading && orcaResults.length === 0 && (
                <div className="pane-loading">
                  <Spinner size={12} /> Searching Orca plugin catalogs…
                </div>
              )}
              {orcaError !== undefined && (
                <p className="ext-desc" style={{ color: "var(--red)", margin: 0 }}>{orcaError}</p>
              )}
              {orcaActiveQuery.length >= 2 && !orcaLoading && orcaError === undefined && orcaResults.length === 0 && (
                <p className="ext-desc" style={{ margin: 0 }}>No Orca plugins matched “{orcaActiveQuery}”.</p>
              )}
              {orcaResults.length > 0 && (
                <>
                  <p className="ext-desc" style={{ margin: 0 }}>
                    Showing {orcaResults.length} of {orcaTotal.toLocaleString()} Orca catalog plugins.
                  </p>
                  <ul className="ext-list" style={{ margin: 0 }}>
                    {orcaResults.map((plugin) => {
                      const installed = (orcaStatus?.plugins ?? []).some((item) => item.id === plugin.id)
                      const installing = orcaActionBusy === `install:${plugin.id}`
                      const unsupported = plugin.compatibility === "unsupported"
                      return (
                        <li key={plugin.id} className="ext-card">
                          <div className="ext-icon">
                            <Puzzle size={15} />
                          </div>
                          <div className="ext-main">
                            <div className="ext-title">
                              <span className="ext-name">{plugin.name}</span>
                              <OrcaMark />
                              <span className="ext-version">v{plugin.latest.version}</span>
                              {plugin.latest.execution !== undefined && <span className="pill">{plugin.latest.execution}</span>}
                              <span className={cx("pill", unsupported ? "is-warn" : "is-ok")}>
                                {unsupported ? "Unsupported (Tier 3)" : "Compatible"}
                              </span>
                              {installed && <span className="pill is-ok">Installed</span>}
                            </div>
                            {plugin.description !== undefined && <p className="ext-desc">{plugin.description}</p>}
                            {unsupported && plugin.compatibilityReason !== undefined && (
                              <p className="ext-desc" style={{ margin: 0 }}>{plugin.compatibilityReason}</p>
                            )}
                            {plugin.latest.contributions.length > 0 && (
                              <div className="ext-caps" style={{ flexWrap: "wrap", marginTop: "var(--sp-4)" }}>
                                {plugin.latest.contributions.map((kind) => (
                                  <span key={kind} className="chip">{kind}</span>
                                ))}
                              </div>
                            )}
                          </div>
                          <div className="ext-actions">
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={installing}
                              disabled={installed || unsupported || orcaActionBusy !== undefined}
                              onClick={() => installOrcaCatalogPlugin(plugin)}
                            >
                              {installed ? "Installed" : unsupported ? "Unsupported" : "Install"}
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
          {marketSource === "pi" && (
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
                onChange={(event) => {
                  const next = event.target.value
                  setRegistryQuery(next)
                  if (next.trim().length < 2) {
                    setRegistryPackages([])
                    setRegistryTotal(0)
                    setRegistryHasMore(false)
                    setRegistryActiveQuery("")
                    setRegistryError(undefined)
                  }
                }}
              />
              {registryQuery.length > 0 && (
                <button
                  type="button"
                  className="search-clear"
                  aria-label="Clear registry search"
                  onClick={() => {
                    setRegistryQuery("")
                    setRegistryPackages([])
                    setRegistryTotal(0)
                    setRegistryHasMore(false)
                    setRegistryActiveQuery("")
                    setRegistryError(undefined)
                  }}
                >
                  <X size={12} />
                </button>
              )}
            </div>
            <Button size="sm" variant="primary" type="submit" loading={registryLoading} disabled={registryQuery.trim().length < 2}>
              Search
            </Button>
          </form>
          {registryQuery.trim().length < 2 && !registryLoading && registryError === undefined && (
            <p className="ext-desc" style={{ margin: 0 }}>
              Type at least 2 characters to search npm packages tagged <code>pi-package</code>.
            </p>
          )}
          {registryLoading && registryPackages.length === 0 && (
            <div className="pane-loading">
              <Spinner size={12} /> Searching npm pi-package registry…
            </div>
          )}
          {registryError !== undefined && (
            <p className="ext-desc" style={{ color: "var(--red)", margin: 0 }}>{registryError}</p>
          )}
          {registryActiveQuery.length >= 2 && !registryLoading && registryError === undefined && registryPackages.length === 0 && (
            <p className="ext-desc" style={{ margin: 0 }}>No Pi packages matched “{registryActiveQuery}”.</p>
          )}
          {registryPackages.length > 0 && (
            <>
              <p className="ext-desc" style={{ margin: 0 }}>
                Showing {registryPackages.length} of {registryTotal.toLocaleString()} packages tagged <code>pi-package</code> on npm.
              </p>
              <ul className="ext-list" style={{ margin: 0 }}>
                {registryPackages.map((pkg) => {
                  const installing = registryInstalling === pkg.name
                  const installed = installedPackageNames.has(pkg.name) || installedPackageNames.has(`npm:${pkg.name}`)
                  const tags = pkg.keywords.filter((k) => k !== "pi-package").slice(0, 4)
                  return (
                    <li key={pkg.name} className="ext-card">
                      <div className="ext-icon">
                        <Sparkles size={15} />
                      </div>
                      <div className="ext-main">
                        <div className="ext-title">
                          <span className="ext-name">{pkg.name}</span>
                          <PiMark />
                          <span className="ext-version">v{pkg.version}</span>
                          {installed && <span className="pill is-ok">Installed</span>}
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
                          disabled={installed || registryInstalling !== undefined}
                          onClick={() => installRegistryPackage(pkg)}
                        >
                          {installed ? "Installed" : "Install"}
                        </Button>
                      </div>
                    </li>
                  )
                })}
              </ul>
              {registryHasMore && (
                <div ref={registrySentinelRef} style={{ display: "flex", justifyContent: "center", alignItems: "center", gap: "var(--sp-8)", paddingTop: "var(--sp-4)" }}>
                  {registryLoadingMore ? (
                    <div className="pane-loading" style={{ padding: 0 }}>
                      <Spinner size={12} /> Loading more packages…
                    </div>
                  ) : (
                    <Button size="sm" variant="secondary" onClick={loadMoreRegistry}>
                      Load more ({registryPackages.length} / {registryTotal.toLocaleString()})
                    </Button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
          )}
        </div>
      )}
      {pluginsTab === "installed" && (listing.items.length > 0 || (installedCount === 0 && installedQuery.trim().length === 0)) && (
        <ListState listing={listing} kind="plugins" empty={<EmptyState icon={<Puzzle size={20} />} title="No plugins installed">Install a plugin from a local folder or archive, or search Marketplace.</EmptyState>}>
        <ul className="ext-list">
          {visible.map((item) => {
            const id = item.manifest.id
            const working = busy === id
            return (
              <li key={id} className={cx("ext-card", item.enabled !== true && "is-disabled")}>
                <div className="ext-icon">
                  <PluginIcon src={item.manifest.icon} fallback={<Puzzle size={16} />} />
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
      )}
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

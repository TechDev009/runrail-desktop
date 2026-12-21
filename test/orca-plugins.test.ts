import { afterEach, describe, expect, test } from "bun:test"
import { canAdd, openPluginPanel, panelOf } from "../src/app/panels"
import { cleanPanel } from "../src/app/persist"
import { useApp } from "../src/app/store"
import { parseOrcaThemeJson, themeProfileFromOrcaTheme } from "../src/app/themeProfiles"
import { OrcaCatalogSearchResponseSchema, OrcaPanelLoadResultSchema, OrcaPluginStatusSchema } from "../src/protocol/schemas"
import { clearOrcaSyntaxes, languageFor, registerOrcaSyntax } from "../src/ui/inspector/editor/languages"
import { buildOrcaPanelSrcDoc } from "../src/ui/inspector/OrcaPanelPane"

afterEach(() => {
  clearOrcaSyntaxes()
})

describe("Orca desktop schemas", () => {
  test("parses OrcaPluginStatus, OrcaCatalogSearchResponse, and OrcaPanelLoadResult", () => {
    const status = OrcaPluginStatusSchema.parse({
      plugins: [
        {
          id: "acme-kit",
          scope: "project",
          enabled: true,
          contentHash: "a".repeat(64),
          installedAt: 1_700_000_000_000,
          manifest: {
            manifestVersion: 2,
            id: "acme-kit",
            name: "Acme Kit",
            version: "1.0.0",
            execution: "sandboxed-ui",
            capabilities: ["storage:own"],
            contributes: {
              panels: [{ id: "notes", title: "Notes", entry: "panels/notes.html", ui: "html" }],
            },
          },
          compatibility: { level: "supported", reasons: [] },
          settings: { compact: true },
        },
      ],
      harnesses: [
        {
          pluginId: "acme-kit",
          id: "acme-cli",
          name: "Acme CLI",
          command: "acme",
          tier: "terminal-only",
          approvals: false,
          evidence: false,
        },
      ],
      panels: [
        {
          pluginId: "acme-kit",
          id: "notes",
          title: "Notes",
          entry: "panels/notes.html",
          ui: "html",
          capabilities: ["storage:own"],
        },
      ],
    })
    expect(status.plugins.length).toBe(1)
    expect(status.harnesses[0]!.tier).toBe("terminal-only")
    expect(status.panels[0]!.id).toBe("notes")

    const catalog = OrcaCatalogSearchResponseSchema.parse({
      total: 1,
      catalogs: [{ id: "official", name: "Orca Official", url: "git-url", ref: "main", builtIn: true }],
      plugins: [
        {
          id: "tokyo",
          name: "Tokyo Night",
          catalogId: "official",
          catalogName: "Orca Official",
          source: { kind: "git", url: "git-url", ref: "main" },
          latest: { version: "1.0.0", commit: "abcdef1", contentHash: "b".repeat(64), execution: "data", contributions: ["themes"], capabilities: [] },
          compatibility: "supported",
        },
      ],
    })
    expect(catalog.plugins[0]!.id).toBe("tokyo")

    const panel = OrcaPanelLoadResultSchema.parse({
      pluginId: "acme-kit",
      panelId: "notes",
      title: "Notes",
      entry: "panels/notes.html",
      html: "<html><body>Hi</body></html>",
      capabilities: ["storage:own"],
      settings: {},
    })
    expect(panel.title).toBe("Notes")
  })
})

describe("Orca themes and syntaxes (Phase 3)", () => {
  test("maps Orca theme JSON to a Runrail ThemeProfile", () => {
    const dark = parseOrcaThemeJson({
      name: "Midnight Orca",
      type: "dark",
      colors: { background: "#0d1117", accent: "#3b82f6ff" },
    })
    expect(dark).toEqual({ name: "Midnight Orca", appearance: "dark", seedColor: "#3b82f6" })

    const light = themeProfileFromOrcaTheme(
      "acme-kit",
      "daylight",
      JSON.stringify({ name: "Daylight", colors: { "editor.background": "#ffffff", focusBorder: "#0af" } }),
      "Daylight",
      1234,
    )
    expect(light?.appearance).toBe("light")
    expect(light?.profile.id).toBe("orca-acme-kit-daylight")
    expect(light?.profile.seedColor).toBe("#00aaff")
  })

  test("registers and resolves custom Orca syntax grammars in CodeMirror languageFor", async () => {
    expect(await languageFor("rules.acme")).toEqual([])
    registerOrcaSyntax({
      id: "acme-dsl",
      scopeName: "source.acmedsl",
      extensions: [".acme"],
      filenames: ["AcmeFile"],
      grammar: { patterns: [{ name: "keyword.control", match: "\\b(rule|when|then)\\b" }] },
    })
    const byExt = await languageFor("config/rules.acme")
    const byFile = await languageFor("AcmeFile")
    expect(Array.isArray(byExt)).toBe(false)
    expect(Array.isArray(byFile)).toBe(false)
  })
})

describe("Orca Tier 2 sandboxed panels (Phase 4)", () => {
  test("cleanPanel preserves valid plugin tabs and drops malformed ones", () => {
    const cleaned = cleanPanel({
      active: "plug-1",
      tabs: [
        { id: "plug-1", kind: "plugin", pluginId: "acme-kit", panelId: "notes", title: "Acme Notes" },
        { id: "plug-bad", kind: "plugin" },
      ],
    })
    expect(cleaned?.tabs.length).toBe(1)
    expect(cleaned?.tabs[0]).toEqual({
      id: "plug-1",
      kind: "plugin",
      pluginId: "acme-kit",
      panelId: "notes",
      title: "Acme Notes",
    })
    expect(cleaned?.active).toBe("plug-1")
  })

  test("openPluginPanel deduplicates existing plugin panel tabs and respects plugin panel cap", () => {
    const threadId = "thread-orca-test"
    useApp.setState((state) => ({
      layout: { ...state.layout, panels: { ...state.layout.panels, [threadId]: { tabs: [] } } },
    }))
    const first = openPluginPanel(threadId, { pluginId: "acme-kit", panelId: "notes", title: "Notes" })
    const dup = openPluginPanel(threadId, { pluginId: "acme-kit", panelId: "notes", title: "Notes" })
    expect(first).toBeDefined()
    expect(dup).toBe(first)
    expect(panelOf(threadId).tabs.length).toBe(1)
    expect(canAdd(panelOf(threadId), "plugin")).toBe(true)
  })

  test("buildOrcaPanelSrcDoc injects window.orca shim, theme vars, and escapes closing script tags", () => {
    const doc = buildOrcaPanelSrcDoc("<!doctype html><html><head><title>Test</title></head><body>Hi</body></html>", {
      pluginId: "acme-kit",
      panelId: "notes",
      token: "tok-123",
      settings: { note: "</SCRIPT><script>alert(1)</script>" },
      themeVars: { "--orca-background": "#111111", "--orca-accent": "#3b82f6" },
    })
    expect(doc).toContain('Object.defineProperty(window,"orca"')
    expect(doc).toContain("--orca-background")
    expect(doc).not.toContain("</SCRIPT><script>alert(1)")
  })
})

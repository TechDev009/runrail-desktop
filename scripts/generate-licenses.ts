/**
 * Generates src/ui/shell/settings/openSourceLicenses.generated.json from the
 * installed npm/Bun dependencies (web & engine) and Cargo.toml crates (desktop).
 *
 * Run: bun scripts/generate-licenses.ts
 */

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

interface LicenseEntry {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly source: "web" | "desktop" | "engine"
  readonly url?: string
  readonly note?: string
}

const root = resolve(import.meta.dir, "..")
const runrailRoot = resolve(process.env.RUNRAIL_DIR ?? join(root, "..", "runrail"))
const outPath = join(root, "src", "ui", "shell", "settings", "openSourceLicenses.generated.json")

function readJson(path: string): Record<string, unknown> | undefined {
  if (!existsSync(path)) return undefined
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
  } catch {
    return undefined
  }
}

function normalizeUrl(raw: unknown): string | undefined {
  const value =
    typeof raw === "string"
      ? raw
      : raw !== null && typeof raw === "object" && typeof (raw as { url?: unknown }).url === "string"
        ? (raw as { url: string }).url
        : undefined
  if (value === undefined) return undefined
  const cleaned = value
    .trim()
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
    .replace(/\.git(?=#|$)/, "")
  if (cleaned.startsWith("https://") || cleaned.startsWith("http://")) return cleaned
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) return `https://github.com/${cleaned}`
  return undefined
}

function normalizeLicense(pkg: Record<string, unknown>): string {
  if (typeof pkg.license === "string" && pkg.license.trim().length > 0) return pkg.license.trim()
  if (Array.isArray(pkg.licenses)) {
    const parts = pkg.licenses
      .map((item) => (item !== null && typeof item === "object" && typeof (item as { type?: unknown }).type === "string" ? (item as { type: string }).type.trim() : undefined))
      .filter((item): item is string => item !== undefined && item.length > 0)
    if (parts.length > 0) return parts.join(" OR ")
  }
  return "See package"
}

function readNpmDeps(baseDir: string, source: "web" | "engine"): LicenseEntry[] {
  const manifest = readJson(join(baseDir, "package.json"))
  if (manifest === undefined) return []
  const deps = manifest.dependencies
  if (deps === null || typeof deps !== "object" || Array.isArray(deps)) return []
  const entries: LicenseEntry[] = []
  for (const [name, spec] of Object.entries(deps as Record<string, unknown>)) {
    const pkgPath = join(baseDir, "node_modules", name, "package.json")
    const pkg = readJson(pkgPath)
    const version = typeof pkg?.version === "string" ? pkg.version : typeof spec === "string" ? spec.replace(/^[\^~]/, "") : "unknown"
    const license = pkg !== undefined ? normalizeLicense(pkg) : "See package"
    const url = normalizeUrl(pkg?.homepage) ?? normalizeUrl(pkg?.repository) ?? `https://www.npmjs.com/package/${name}`
    entries.push({ name, version, license, source, url })
  }
  return entries
}

function loadCargoRegistryMeta(): Map<string, { version: string; license?: string; url?: string }> {
  const meta = new Map<string, { version: string; license?: string; url?: string }>()
  const registryRoot = join(homedir(), ".cargo", "registry", "src")
  if (!existsSync(registryRoot)) return meta
  for (const dir of readdirSync(registryRoot, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue
    const indexDir = join(registryRoot, dir.name)
    for (const crate of readdirSync(indexDir, { withFileTypes: true })) {
      if (!crate.isDirectory()) continue
      const match = /^(.+)-(\d+\.\d+\.\d+.*)$/.exec(crate.name)
      if (match === null) continue
      const name = match[1]!
      const version = match[2]!
      const cargoTomlPath = join(indexDir, crate.name, "Cargo.toml")
      if (!existsSync(cargoTomlPath)) continue
      const text = readFileSync(cargoTomlPath, "utf8")
      const license = /^license\s*=\s*"([^"]+)"/m.exec(text)?.[1]
      const repo = /^repository\s*=\s*"([^"]+)"/m.exec(text)?.[1] ?? /^homepage\s*=\s*"([^"]+)"/m.exec(text)?.[1]
      const prev = meta.get(name)
      if (prev === undefined || version > prev.version) {
        meta.set(name, {
          version,
          ...(license === undefined ? {} : { license }),
          ...(normalizeUrl(repo) === undefined ? {} : { url: normalizeUrl(repo) }),
        })
      }
    }
  }
  return meta
}

function readCargoDeps(cargoTomlPath: string): LicenseEntry[] {
  if (!existsSync(cargoTomlPath)) return []
  const text = readFileSync(cargoTomlPath, "utf8")
  const registry = loadCargoRegistryMeta()
  const seen = new Map<string, LicenseEntry>()
  let inDeps = false
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line.length === 0 || line.startsWith("#")) continue
    if (line.startsWith("[")) {
      inDeps = line === "[dependencies]" || (line.startsWith("[target.") && line.endsWith(".dependencies]"))
      continue
    }
    if (!inDeps) continue
    const eq = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(line)
    if (eq === null) continue
    const name = eq[1]!
    const rhs = eq[2]!
    if (name === "runrail-core" || rhs.includes("path =")) continue
    const declaredVersion =
      /^"([^"]+)"/.exec(rhs)?.[1] ??
      /version\s*=\s*"([^"]+)"/.exec(rhs)?.[1] ??
      "unknown"
    const cleanDeclared = declaredVersion.replace(/^[=~^]/, "")
    const cached = registry.get(name)
    const version = cached?.version ?? cleanDeclared
    const license = cached?.license ?? "See crate"
    const url = cached?.url ?? `https://crates.io/crates/${name}`
    const existing = seen.get(name)
    if (existing === undefined || (existing.license === "See crate" && license !== "See crate")) {
      seen.set(name, { name, version, license, source: "desktop", url })
    }
  }
  return [...seen.values()]
}

const web = readNpmDeps(root, "web")
const desktop = readCargoDeps(join(root, "src-tauri", "Cargo.toml"))
const engine = readNpmDeps(runrailRoot, "engine")

// Document the on-demand Claude Agent SDK referenced in NOTICE.
const desktopPkg = readJson(join(root, "package.json"))
const sdkSpec =
  desktopPkg !== undefined &&
  desktopPkg.devDependencies !== null &&
  typeof desktopPkg.devDependencies === "object" &&
  !Array.isArray(desktopPkg.devDependencies)
    ? (desktopPkg.devDependencies as Record<string, unknown>)["@anthropic-ai/claude-agent-sdk"]
    : undefined
if (typeof sdkSpec === "string") {
  engine.push({
    name: "@anthropic-ai/claude-agent-sdk",
    version: sdkSpec.replace(/^[\^~]/, ""),
    license: "Proprietary (All rights reserved)",
    source: "engine",
    url: "https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk",
    note: "Not bundled; downloaded on demand when permitted. See NOTICE.",
  })
}

const all: LicenseEntry[] = [...web, ...desktop, ...engine].sort((a, b) => a.name.localeCompare(b.name))
const payload = {
  generatedAt: new Date().toISOString().slice(0, 10),
  entries: all,
}
writeFileSync(outPath, `${JSON.stringify(payload, null, 2)}\n`, "utf8")
console.log(`wrote ${String(all.length)} libraries (${web.length} web, ${desktop.length} desktop, ${engine.length} engine) to ${outPath}`)

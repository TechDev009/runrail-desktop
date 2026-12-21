import { newId, type Palette, type ThemeProfile } from "./persist"

export interface ThemeTokens {
  readonly accent: string
  readonly accentHover: string
  readonly accentSoft: string
  readonly accentLine: string
  readonly textOnAccent: string
  readonly link: string
  readonly linkLine: string
  readonly focus: string
  readonly effortFill: string
  readonly effortStopOn: string
  readonly effortInk: string
  readonly bg: string
  readonly inset: string
  readonly surface: string
  readonly surface2: string
  readonly surface3: string
  readonly track: string
  readonly raised: string
  readonly border: string
  readonly borderStrong: string
  readonly borderSubtle: string
  readonly windowSidebarInk: string
  readonly windowMainInk: string
  readonly windowLine: string
}

export interface ThemeOrbColors {
  readonly lightHighlight: string
  readonly lightMid: string
  readonly lightEdge: string
  readonly darkHighlight: string
  readonly darkMid: string
  readonly darkEdge: string
}

export interface ThemeFile {
  readonly schemaVersion: 1
  readonly name: string
  readonly basePalette: Palette
  readonly seedColor: string
}

export const DEFAULT_THEME_SEED = "#6aa6ff"

export const CURATED_THEME_FILES: readonly ThemeFile[] = [
  { schemaVersion: 1, name: "Midnight Plum", basePalette: "fuji", seedColor: "#9d7aff" },
  { schemaVersion: 1, name: "Royal Amethyst", basePalette: "ume", seedColor: "#d977ff" },
  { schemaVersion: 1, name: "Sakura Glass", basePalette: "sakura", seedColor: "#f48fb1" },
  { schemaVersion: 1, name: "Velvet Crimson", basePalette: "tsubaki", seedColor: "#ff5c7c" },
  { schemaVersion: 1, name: "Sunset Coral", basePalette: "default", seedColor: "#ff7e5f" },
  { schemaVersion: 1, name: "Warm Amber", basePalette: "default", seedColor: "#f5a642" },
  { schemaVersion: 1, name: "Champagne Gold", basePalette: "default", seedColor: "#d8b86a" },
  { schemaVersion: 1, name: "Matcha Jade", basePalette: "matcha", seedColor: "#4fd68d" },
  { schemaVersion: 1, name: "Nordic Forest", basePalette: "matcha", seedColor: "#2ec49c" },
  { schemaVersion: 1, name: "Arctic Teal", basePalette: "default", seedColor: "#38d2d9" },
  { schemaVersion: 1, name: "Cerulean Sky", basePalette: "ajisai", seedColor: "#38b6ff" },
  { schemaVersion: 1, name: "Obsidian Blue", basePalette: "ajisai", seedColor: "#5e9bff" },
  { schemaVersion: 1, name: "Cosmic Indigo", basePalette: "fuji", seedColor: "#7b84ff" },
  { schemaVersion: 1, name: "Monochrome", basePalette: "default", seedColor: "#808080" },
  { schemaVersion: 1, name: "Mulberry Mist", basePalette: "fuji", seedColor: "#8d6fe8" },
  { schemaVersion: 1, name: "Wisteria Dusk", basePalette: "fuji", seedColor: "#a482e0" },
  { schemaVersion: 1, name: "Orchid Pulse", basePalette: "ume", seedColor: "#c86ee6" },
  { schemaVersion: 1, name: "Hibiscus Glow", basePalette: "tsubaki", seedColor: "#e85d88" },
  { schemaVersion: 1, name: "Petal Quartz", basePalette: "sakura", seedColor: "#ea8fa8" },
  { schemaVersion: 1, name: "Garnet Velvet", basePalette: "tsubaki", seedColor: "#d94c5f" },
  { schemaVersion: 1, name: "Plum Wine", basePalette: "ume", seedColor: "#9e5a8f" },
  { schemaVersion: 1, name: "Terracotta", basePalette: "default", seedColor: "#d96d4a" },
  { schemaVersion: 1, name: "Burnt Apricot", basePalette: "default", seedColor: "#e8844c" },
  { schemaVersion: 1, name: "Copper Clay", basePalette: "default", seedColor: "#c87a52" },
  { schemaVersion: 1, name: "Saffron Spark", basePalette: "default", seedColor: "#e6a235" },
  { schemaVersion: 1, name: "Honey Brass", basePalette: "default", seedColor: "#d2a648" },
  { schemaVersion: 1, name: "Raw Linen", basePalette: "default", seedColor: "#bfa882" },
  { schemaVersion: 1, name: "Sandstone", basePalette: "default", seedColor: "#b89c78" },
  { schemaVersion: 1, name: "Moss Canopy", basePalette: "matcha", seedColor: "#62b876" },
  { schemaVersion: 1, name: "Eucalyptus", basePalette: "matcha", seedColor: "#4ea88a" },
  { schemaVersion: 1, name: "Seafoam", basePalette: "matcha", seedColor: "#3fb8a6" },
  { schemaVersion: 1, name: "Lagoon Glass", basePalette: "default", seedColor: "#2eb0b8" },
  { schemaVersion: 1, name: "Petrol Teal", basePalette: "ajisai", seedColor: "#3492a3" },
  { schemaVersion: 1, name: "Olive Grove", basePalette: "matcha", seedColor: "#8ba856" },
  { schemaVersion: 1, name: "Pine Needle", basePalette: "matcha", seedColor: "#3e8f6b" },
  { schemaVersion: 1, name: "Glacier Air", basePalette: "ajisai", seedColor: "#4db2f0" },
  { schemaVersion: 1, name: "Harbor Blue", basePalette: "ajisai", seedColor: "#3e8ce0" },
  { schemaVersion: 1, name: "Cobalt Night", basePalette: "ajisai", seedColor: "#5176f0" },
  { schemaVersion: 1, name: "Periwinkle", basePalette: "fuji", seedColor: "#7c86f5" },
  { schemaVersion: 1, name: "Steel Mist", basePalette: "default", seedColor: "#6b849e" },
  { schemaVersion: 1, name: "Graphite", basePalette: "default", seedColor: "#7d8491" },
  { schemaVersion: 1, name: "Ink Mono", basePalette: "default", seedColor: "#868686" },
  { schemaVersion: 1, name: "Rosewood", basePalette: "tsubaki", seedColor: "#b85c6b" },
  { schemaVersion: 1, name: "Cinnabar", basePalette: "tsubaki", seedColor: "#e05a47" },
  { schemaVersion: 1, name: "Marigold", basePalette: "default", seedColor: "#f2b84b" },
  { schemaVersion: 1, name: "Chartreuse", basePalette: "matcha", seedColor: "#9cc94b" },
  { schemaVersion: 1, name: "Mint Frost", basePalette: "matcha", seedColor: "#66d9b8" },
  { schemaVersion: 1, name: "Cyan Electric", basePalette: "ajisai", seedColor: "#22b8e6" },
  { schemaVersion: 1, name: "Iris Twilight", basePalette: "fuji", seedColor: "#8f6bf7" },
  { schemaVersion: 1, name: "Warm Taupe", basePalette: "default", seedColor: "#9c8f84" },
]

interface Rgb {
  readonly r: number
  readonly g: number
  readonly b: number
}

interface Hsl {
  readonly h: number
  readonly s: number
  readonly l: number
}

const HEX = /^#[0-9a-fA-F]{6}$/
const MAX_FILE_BYTES = 32 * 1024
const MAX_NAME_LENGTH = 64

export function normalizeSeedColor(value: string): string | undefined {
  const trimmed = value.trim()
  return HEX.test(trimmed) ? trimmed.toLowerCase() : undefined
}

function rgbFromHex(hex: string): Rgb {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  }
}

function hexFromRgb(rgb: Rgb): string {
  const channel = (value: number): string => Math.round(Math.max(0, Math.min(255, value))).toString(16).padStart(2, "0")
  return "#" + channel(rgb.r) + channel(rgb.g) + channel(rgb.b)
}

function hslFromRgb(rgb: Rgb): Hsl {
  const r = rgb.r / 255
  const g = rgb.g / 255
  const b = rgb.b / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min
  const l = (max + min) / 2
  if (delta === 0) return { h: 0, s: 0, l }
  const s = delta / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (max === r) h = ((g - b) / delta) % 6
  else if (max === g) h = (b - r) / delta + 2
  else h = (r - g) / delta + 4
  return { h: (h * 60 + 360) % 360, s, l }
}

function rgbFromHsl(hsl: Hsl): Rgb {
  const c = (1 - Math.abs(2 * hsl.l - 1)) * hsl.s
  const x = c * (1 - Math.abs(((hsl.h / 60) % 2) - 1))
  const m = hsl.l - c / 2
  const [r, g, b] = hsl.h < 60 ? [c, x, 0] : hsl.h < 120 ? [x, c, 0] : hsl.h < 180 ? [0, c, x] : hsl.h < 240 ? [0, x, c] : hsl.h < 300 ? [x, 0, c] : [c, 0, x]
  return { r: (r + m) * 255, g: (g + m) * 255, b: (b + m) * 255 }
}

function luminance(rgb: Rgb): number {
  const channel = (value: number): number => {
    const normalized = value / 255
    return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
  }
  return channel(rgb.r) * 0.2126 + channel(rgb.g) * 0.7152 + channel(rgb.b) * 0.0722
}

function contrast(a: Rgb, b: Rgb): number {
  const light = Math.max(luminance(a), luminance(b))
  const dark = Math.min(luminance(a), luminance(b))
  return (light + 0.05) / (dark + 0.05)
}

function safeAccent(seed: Rgb, dark: boolean): Rgb {
  const hsl = hslFromRgb(seed)
  const background: Rgb = dark ? { r: 24, g: 24, b: 24 } : { r: 250, g: 250, b: 250 }
  const preferred = dark ? Math.max(hsl.l, 0.56) : Math.min(hsl.l, 0.46)
  const candidates = Array.from({ length: 41 }, (_, index) => {
    const distance = index * 0.0125
    const lightness = dark ? Math.min(0.9, preferred + distance) : Math.max(0.12, preferred - distance)
    return rgbFromHsl({ ...hsl, l: lightness })
  })
  const passing = candidates.filter((candidate) => contrast(candidate, background) >= 4.5)
  return passing[0] ?? candidates.sort((a, b) => contrast(b, background) - contrast(a, background))[0] ?? seed
}

function rgba(rgb: Rgb, alpha: number): string {
  return "rgba(" + String(Math.round(rgb.r)) + ", " + String(Math.round(rgb.g)) + ", " + String(Math.round(rgb.b)) + ", " + String(alpha) + ")"
}

function hexHsl(h: number, s: number, l: number): string {
  return hexFromRgb(rgbFromHsl({ h, s, l }))
}

export function deriveThemeTokens(seedColor: string, dark: boolean): ThemeTokens {
  const normalized = normalizeSeedColor(seedColor) ?? DEFAULT_THEME_SEED
  const seedRgb = rgbFromHex(normalized)
  const seedHsl = hslFromRgb(seedRgb)
  const accent = safeAccent(seedRgb, dark)
  const accentHsl = hslFromRgb(accent)
  const hover = rgbFromHsl({ ...accentHsl, l: dark ? Math.min(0.94, accentHsl.l + 0.06) : Math.max(0.08, accentHsl.l - 0.06) })
  const white: Rgb = { r: 255, g: 255, b: 255 }
  const black: Rgb = { r: 0, g: 0, b: 0 }
  const textOnAccent = contrast(accent, white) >= contrast(accent, black) ? "#ffffff" : "#000000"
  const accentHex = hexFromRgb(accent)
  const tinted = seedHsl.s >= 0.08
  const h = seedHsl.h

  if (dark) {
    const bgS = tinted ? Math.min(0.38, Math.max(0.22, seedHsl.s * 0.4)) : 0
    const sidebarS = tinted ? Math.min(0.52, bgS * 1.35) : 0
    const lineRgb = rgbFromHsl({ h, s: tinted ? 0.56 : 0, l: 0.84 })
    return {
      accent: accentHex,
      accentHover: hexFromRgb(hover),
      accentSoft: rgba(accent, 0.18),
      accentLine: rgba(accent, 0.5),
      textOnAccent,
      link: accentHex,
      linkLine: rgba(accent, 0.5),
      focus: rgba(accent, 0.9),
      effortFill: accentHex,
      effortStopOn: textOnAccent,
      effortInk: accentHex,
      bg: hexHsl(h, bgS, 0.075),
      inset: hexHsl(h, bgS, 0.09),
      surface: hexHsl(h, bgS * 0.92, 0.115),
      surface2: hexHsl(h, bgS * 0.95, 0.15),
      surface3: hexHsl(h, bgS, 0.195),
      track: hexHsl(h, bgS, 0.135),
      raised: hexHsl(h, bgS, 0.24),
      border: rgba(lineRgb, 0.13),
      borderStrong: rgba(lineRgb, 0.23),
      borderSubtle: rgba(lineRgb, 0.075),
      windowSidebarInk: hexHsl(h, sidebarS, 0.25),
      windowMainInk: hexHsl(h, bgS * 0.92, 0.105),
      windowLine: rgba(lineRgb, 0.28),
    }
  }

  const bgS = tinted ? Math.min(0.36, Math.max(0.18, seedHsl.s * 0.34)) : 0
  const sidebarS = tinted ? Math.min(0.42, bgS * 1.15) : 0
  const lineRgb = rgbFromHsl({ h, s: tinted ? 0.45 : 0, l: 0.22 })
  return {
    accent: accentHex,
    accentHover: hexFromRgb(hover),
    accentSoft: rgba(accent, 0.11),
    accentLine: rgba(accent, 0.4),
    textOnAccent,
    link: accentHex,
    linkLine: rgba(accent, 0.4),
    focus: rgba(accent, 0.95),
    effortFill: accentHex,
    effortStopOn: textOnAccent,
    effortInk: accentHex,
    bg: hexHsl(h, bgS, 0.925),
    inset: hexHsl(h, bgS, 0.955),
    surface: hexHsl(h, bgS * 0.85, 0.985),
    surface2: hexHsl(h, bgS * 0.9, 0.955),
    surface3: hexHsl(h, bgS, 0.92),
    track: hexHsl(h, bgS, 0.9),
    raised: "#ffffff",
    border: rgba(lineRgb, 0.12),
    borderStrong: rgba(lineRgb, 0.22),
    borderSubtle: rgba(lineRgb, 0.07),
    windowSidebarInk: hexHsl(h, sidebarS, 0.915),
    windowMainInk: hexHsl(h, bgS * 0.85, 0.985),
    windowLine: rgba(lineRgb, 0.16),
  }
}

/** Glossy dual-orb gradient stops (light orb + dark orb) for theme gallery cards. */
export function deriveOrbColors(seedColor: string): ThemeOrbColors {
  const normalized = normalizeSeedColor(seedColor) ?? DEFAULT_THEME_SEED
  const hsl = hslFromRgb(rgbFromHex(normalized))
  const tinted = hsl.s >= 0.08
  const h = hsl.h
  if (!tinted) {
    return {
      lightHighlight: "#ffffff",
      lightMid: "#e4e6ec",
      lightEdge: "#c4c9d6",
      darkHighlight: "#3c414d",
      darkMid: "#191c22",
      darkEdge: "#090a0d",
    }
  }
  const s = Math.min(0.85, Math.max(0.45, hsl.s))
  return {
    lightHighlight: hexHsl(h, Math.min(0.55, s * 0.65), 0.95),
    lightMid: hexHsl(h, Math.min(0.75, s * 0.88), 0.72),
    lightEdge: hexHsl(h, Math.min(0.85, s), 0.5),
    darkHighlight: hexHsl(h, Math.min(0.75, s * 0.85), 0.42),
    darkMid: hexHsl(h, Math.min(0.65, s * 0.72), 0.2),
    darkEdge: hexHsl(h, Math.min(0.55, s * 0.6), 0.08),
  }
}

export function themeFileFor(profile: ThemeProfile): ThemeFile {
  return { schemaVersion: 1, name: profile.name, basePalette: profile.palette, seedColor: profile.seedColor }
}

export function parseThemeFile(value: unknown): ThemeFile | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  if (keys.join(",") !== "basePalette,name,schemaVersion,seedColor") return undefined
  if (record.schemaVersion !== 1 || typeof record.name !== "string" || record.name.trim().length === 0 || record.name.length > MAX_NAME_LENGTH) return undefined
  if (typeof record.basePalette !== "string" || !["default", "sakura", "ume", "fuji", "ajisai", "tsubaki", "matcha"].includes(record.basePalette)) return undefined
  const seedColor = typeof record.seedColor === "string" ? normalizeSeedColor(record.seedColor) : undefined
  if (seedColor === undefined) return undefined
  return { schemaVersion: 1, name: record.name.trim(), basePalette: record.basePalette as Palette, seedColor }
}

export function readThemeFile(file: File): Promise<ThemeFile> {
  if (file.size > MAX_FILE_BYTES) return Promise.reject(new Error("Theme file is too large."))
  return file.text().then((text) => {
    let value: unknown
    try {
      value = JSON.parse(text)
    } catch {
      throw new Error("Theme file is not valid JSON.")
    }
    const parsed = parseThemeFile(value)
    if (parsed === undefined) throw new Error("Theme file is missing a supported name, palette, or color.")
    return parsed
  })
}

export function profileFromThemeFile(file: ThemeFile, now = Date.now()): ThemeProfile {
  return { id: newId("theme"), name: file.name.slice(0, MAX_NAME_LENGTH), palette: file.basePalette, seedColor: file.seedColor, createdAt: now, updatedAt: now }
}

export function downloadThemeFile(profile: ThemeProfile): void {
  const blob = new Blob([JSON.stringify(themeFileFor(profile), null, 2)], { type: "application/json" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = (profile.name.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 48) || "runrail-theme") + ".rrtheme"
  anchor.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 0)
}

export interface ParsedOrcaTheme {
  readonly name: string
  readonly appearance: "dark" | "light"
  readonly seedColor: string
}

const ORCA_ACCENT_KEYS = [
  "accent",
  "primary",
  "button.background",
  "focusBorder",
  "textLink.foreground",
  "activityBarBadge.background",
  "statusBar.background",
  "terminal.ansiBlue",
] as const

function extractSixHex(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toLowerCase()
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) return trimmed.slice(0, 7).toLowerCase()
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    return `#${trimmed[1]}${trimmed[1]}${trimmed[2]}${trimmed[2]}${trimmed[3]}${trimmed[3]}`.toLowerCase()
  }
  return undefined
}

/** Parse an Orca / VS Code theme JSON object into a Runrail seed color + appearance. */
export function parseOrcaThemeJson(value: unknown, fallbackName = "Orca Theme"): ParsedOrcaTheme | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const colors = typeof record.colors === "object" && record.colors !== null && !Array.isArray(record.colors)
    ? (record.colors as Record<string, unknown>)
    : {}
  const name = typeof record.name === "string" && record.name.trim().length > 0
    ? record.name.trim().slice(0, MAX_NAME_LENGTH)
    : fallbackName.slice(0, MAX_NAME_LENGTH)

  let seedColor: string | undefined
  for (const key of ORCA_ACCENT_KEYS) {
    seedColor = extractSixHex(colors[key])
    if (seedColor !== undefined) break
  }
  if (seedColor === undefined) {
    const bgHex = extractSixHex(colors.background ?? colors["editor.background"])
    seedColor = bgHex ?? DEFAULT_THEME_SEED
  }

  let appearance: "dark" | "light" = "dark"
  if (record.type === "light" || record.appearance === "light" || record.uiTheme === "vs") {
    appearance = "light"
  } else if (record.type === "dark" || record.appearance === "dark" || record.uiTheme === "vs-dark") {
    appearance = "dark"
  } else {
    const bgHex = extractSixHex(colors.background ?? colors["editor.background"])
    if (bgHex !== undefined && luminance(rgbFromHex(bgHex)) > 0.45) {
      appearance = "light"
    }
  }

  return { name, appearance, seedColor }
}

/** Convert an Orca plugin theme JSON text into a persisted Runrail `ThemeProfile`. */
export function themeProfileFromOrcaTheme(
  pluginId: string,
  themeId: string,
  jsonText: string,
  fallbackName?: string,
  now = Date.now(),
): { readonly profile: ThemeProfile; readonly appearance: "dark" | "light" } | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(jsonText) as unknown
  } catch {
    return undefined
  }
  const parsed = parseOrcaThemeJson(raw, fallbackName ?? themeId)
  if (parsed === undefined) return undefined
  const safeId = `orca-${pluginId}-${themeId}`.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 120)
  return {
    appearance: parsed.appearance,
    profile: {
      id: safeId,
      name: parsed.name,
      palette: "default",
      seedColor: parsed.seedColor,
      createdAt: now,
      updatedAt: now,
    },
  }
}

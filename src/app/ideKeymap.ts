import { create } from "zustand"
import { isMac } from "../lib/format"

export const presets = [
  { value: "runrail", label: "Runrail" },
  { value: "intellij", label: "IntelliJ" },
  { value: "vscode", label: "VS Code" },
  { value: "eclipse", label: "Eclipse" },
] as const
export type Preset = typeof presets[number]["value"]

export const bindingNames = {
  files: "Quick open file", search: "Find in project", outline: "File outline",
  definition: "Go to definition", references: "Find references", rename: "Rename symbol",
  fix: "Quick fix", format: "Format document", line: "Go to line",
  duplicate: "Duplicate line", delete: "Delete line", up: "Move line up", down: "Move line down",
  comment: "Toggle line comment", next: "Select next occurrence", save: "Save", find: "Find in editor",
}

export function bindings(preset: Preset, mac = isMac) {
  const base = {
    files: "mod+p", search: "mod+shift+f", outline: "mod+shift+o",
    definition: "f12", references: "shift+f12", rename: "f2", fix: "mod+.", format: "shift+alt+f",
    line: "ctrl+g", duplicate: "shift+alt+arrowdown", delete: "mod+shift+k",
    up: "alt+arrowup", down: "alt+arrowdown", comment: "mod+/", next: "mod+d", save: "mod+s", find: "mod+f",
  }
  switch (preset) {
    case "intellij":
      return {
        ...base, files: mac ? "mod+shift+o" : "mod+shift+n", outline: mac ? "mod+f12" : "ctrl+f12",
        definition: "mod+b", references: "alt+f7", rename: "shift+f6", fix: "alt+enter",
        format: "mod+alt+l", line: mac ? "mod+l" : "ctrl+g", duplicate: "mod+d",
        delete: mac ? "mod+backspace" : "ctrl+y", up: "shift+alt+arrowup", down: "shift+alt+arrowdown",
        next: mac ? "ctrl+g" : "alt+j",
      }
    case "eclipse":
      return {
        ...base, files: "mod+shift+r", search: "ctrl+h", outline: "mod+o",
        definition: "f3", references: "mod+shift+g", rename: "alt+shift+r", fix: "mod+1",
        format: "mod+shift+f", line: "mod+l", duplicate: "mod+alt+arrowdown", delete: "mod+d",
        next: "mod+alt+j",
      }
    case "vscode":
      return { ...base, format: mac ? "shift+alt+f" : typeof navigator !== "undefined" && /Linux/.test(navigator.platform) ? "ctrl+shift+i" : "shift+alt+f" }
    default:
      return base
  }
}

const STORAGE_KEY = "runrail.ide.keymap"
function initialPreset(): Preset {
  try {
    const saved = localStorage.getItem(STORAGE_KEY)
    return presets.find((item) => item.value === saved)?.value ?? "runrail"
  } catch {
    return "runrail"
  }
}

export const useIdeKeymap = create<{ preset: Preset }>(() => ({ preset: initialPreset() }))

export function setIdeKeymap(preset: Preset) {
  useIdeKeymap.setState({ preset })
  try {
    localStorage.setItem(STORAGE_KEY, preset)
  } catch {
    // Restricted storage still allows changing the current session.
  }
}

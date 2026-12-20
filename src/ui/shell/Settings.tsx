import { ArrowLeft, Bell, Bot, Brain, Cable, Cpu, FileText, FolderOpen, History, Keyboard, Mic, Palette, RefreshCw, Search, ShieldCheck, Smartphone, Sparkles, SquareTerminal, Wrench, X } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { confirmAction } from "../../app/actions"
import { get, set, useApp, type SettingsSection } from "../../app/store"
import { cx } from "../common"
import { MemorySettingsSection } from "../views/Memory"
import { McpSection } from "./McpSettings"
import { revealSetting } from "./revealSetting"
import { searchSettings, SECTION_LABELS, type PageSection, type SettingEntry } from "./settingsIndex"
import { AgentSection } from "./settings/AgentSettings"
import { Developer } from "./settings/DeveloperSettings"
import { BackgroundSection, General, NotificationsSection, UpdatesSection } from "./settings/GeneralSettings"
import { InstructionsSection } from "./settings/InstructionsSettings"
import { Models, Permissions } from "./settings/ModelsPermissionsSettings"
import { unsavedEditors } from "./settings/shared"
import { Shortcuts } from "./settings/ShortcutsSettings"
import { ImportSection, Projects, SkillsSection, Subagents } from "./settings/ToolsSettings"
import { VoiceSection } from "./settings/VoiceSettings"

export { listedTool } from "./settings/ModelsPermissionsSettings"

/**
 * Settings, as a page of its own (PI and Codex both do this): a rail of sections with a search box
 * and a way back, and one section at a time beside it. Search finds any row by its label.
 */

const SECTION_ICON: Readonly<Record<PageSection, ReactNode>> = {
  general: <Palette size={14} />,
  notifications: <Bell size={14} />,
  voice: <Mic size={14} />,
  shortcuts: <Keyboard size={14} />,
  models: <Cpu size={14} />,
  ai: <SquareTerminal size={14} />,
  instructions: <FileText size={14} />,
  memory: <Brain size={14} />,
  skills: <Sparkles size={14} />,
  agents: <Bot size={14} />,
  permissions: <ShieldCheck size={14} />,
  projects: <FolderOpen size={14} />,
  background: <Smartphone size={14} />,
  mcp: <Cable size={14} />,
  import: <History size={14} />,
  updates: <RefreshCw size={14} />,
  developer: <Wrench size={14} />,
}

const NAV: readonly (readonly PageSection[])[] = [
  ["general", "notifications", "voice", "shortcuts"],
  ["models", "ai", "instructions", "memory", "skills", "agents"],
  ["permissions", "projects", "background", "mcp"],
  ["import", "updates", "developer"],
]

/** "connections" is a place inside Models, not a section of its own. */
function pageOf(section: SettingsSection): PageSection {
  return section === "connections" ? "models" : section
}

export function SettingsPage() {
  const section = useApp((state) => state.settings)
  const [query, setQuery] = useState("")
  const search = useRef<HTMLInputElement | null>(null)
  const close = (): void => {
    if (unsavedEditors.size === 0) return void set({ settings: false })
    confirmAction({
      title: "Leave without saving?",
      body: "Your changes to the instructions are not saved.",
      confirm: "Discard changes",
      danger: true,
      onConfirm: () => {
        unsavedEditors.clear()
        set({ settings: false })
      },
    })
  }

  // "Connections" from the model menu or the palette lands on that part of Models.
  useEffect(() => {
    if (section === "connections") revealSetting("connections")
  }, [section])

  // Escape goes back to the app, unless a dialog or a field's own Escape handles it first.
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape" && !event.defaultPrevented && get().dialog === undefined) {
        if (document.activeElement === search.current && query.length > 0) setQuery("")
        else close()
      }
      if (event.key === "f" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [query])

  if (section === false) return null
  const page = pageOf(section)
  const results = searchSettings(query)
  const go = (entry: SettingEntry): void => {
    setQuery("")
    set({ settings: entry.section })
    revealSetting(entry.id)
  }

  return (
    <div className="settings-shell">
      <nav className="settings-rail" aria-label="Settings sections">
        <div className="settings-rail-top" data-tauri-drag-region />
        <button type="button" className="settings-back" onClick={close}>
          <ArrowLeft size={14} /> Back to app
        </button>
        <label className="settings-search">
          <Search size={14} />
          <input
            ref={search}
            type="search"
            value={query}
            maxLength={80}
            placeholder="Search settings"
            aria-label="Search settings"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              const first = results[0]
              if (event.key === "Enter" && first !== undefined) go(first)
            }}
          />
          {query.length > 0 && (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          )}
        </label>
        {NAV.map((group, index) => (
          <div key={index} className="settings-nav-group">
            {group.map((id) => (
              <button key={id} type="button" className={cx("settings-nav-item", query.length === 0 && page === id && "is-active")} aria-current={query.length === 0 && page === id ? "page" : undefined} onClick={() => {
                setQuery("")
                set({ settings: id })
              }}>
                {SECTION_ICON[id]}
                {SECTION_LABELS[id]}
              </button>
            ))}
          </div>
        ))}
      </nav>
      <main className="settings-main" aria-label="Settings">
        <div className="settings-main-top" data-tauri-drag-region />
        <div className="settings-column" key={query.length > 0 ? "search" : page}>
          {query.length > 0 ? (
            <SearchResults query={query} results={results} onPick={go} />
          ) : (
            <>
              {page === "general" && <General />}
              {page === "notifications" && <NotificationsSection />}
              {page === "background" && <BackgroundSection />}
              {page === "updates" && <UpdatesSection />}
              {page === "ai" && <AgentSection />}
              {page === "voice" && <VoiceSection />}
              {page === "instructions" && <InstructionsSection />}
              {page === "memory" && <MemorySettingsSection />}
              {page === "mcp" && <McpSection />}
              {page === "models" && <Models />}
              {page === "permissions" && <Permissions />}
              {page === "skills" && <SkillsSection />}
              {page === "agents" && <Subagents />}
              {page === "projects" && <Projects />}
              {page === "import" && <ImportSection />}
              {page === "shortcuts" && <Shortcuts />}
              {page === "developer" && <Developer />}
            </>
          )}
        </div>
      </main>
    </div>
  )
}

function SearchResults({ query, results, onPick }: { readonly query: string; readonly results: readonly SettingEntry[]; readonly onPick: (entry: SettingEntry) => void }) {
  return (
    <div className="settings-page">
      <h2>Results</h2>
      {results.length === 0 ? (
        <p className="settings-lead">No setting matches "{query.trim()}".</p>
      ) : (
        <ul className="settings-results">
          {results.map((entry) => (
            <li key={entry.id}>
              <button type="button" className="settings-result" onClick={() => onPick(entry)}>
                <span className="settings-result-icon">{SECTION_ICON[entry.section]}</span>
                <span className="settings-result-label">{entry.label}</span>
                <span className="settings-result-section">{SECTION_LABELS[entry.section]}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}


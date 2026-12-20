import { Keyboard, Search, X } from "lucide-react"
import { useState } from "react"
import { useApp } from "../../../app/store"
import { Kbd } from "../../common"
import { SHORTCUTS } from "../shortcuts"
import { Head } from "./shared"

export function Shortcuts() {
  const sendKey = useApp((state) => state.prefs.sendKey)
  const [query, setQuery] = useState("")
  const composer = [
    { id: "composer-send", keys: sendKey === "enter" ? "enter" : "mod+enter", label: "Send, or queue while the agent works" },
    { id: "composer-newline", keys: "shift+enter", label: "New line" },
    { id: "composer-steer", keys: sendKey === "enter" ? "mod+enter" : "mod+alt+enter", label: "Steer the running turn" },
    { id: "composer-stop", keys: "escape", label: "Stop the agent" },
    { id: "composer-mention", keys: "@", label: "Mention a file" },
    { id: "composer-slash", keys: "/", label: "Slash commands" },
    { id: "composer-mode", keys: "shift+tab", label: "Switch between Ask, Auto-edit, and Plan" },
  ]
  const q = query.trim().toLowerCase()
  const matches = (item: { readonly label: string; readonly keys: string }): boolean => q.length === 0 || item.label.toLowerCase().includes(q) || item.keys.toLowerCase().includes(q)
  const sections = [
    ...(["General", "Go to", "Layout", "Threads"] as const).map((group) => ({
      title: group,
      items: SHORTCUTS.filter((item) => item.group === group && matches(item)),
    })),
    { title: "Composer", items: composer.filter(matches) },
  ].filter((section) => section.items.length > 0)
  return (
    <div className="settings-page" data-setting="shortcuts">
      <Head title="Shortcuts" lead="Keyboard shortcuts across navigation, inspector panels, threads, and the composer." />
      <label className="skills-search">
        <Search size={14} aria-hidden="true" />
        <input value={query} placeholder="Filter shortcuts…" aria-label="Filter shortcuts" onChange={(event) => setQuery(event.target.value)} />
        {query.length > 0 && (
          <button type="button" className="search-clear" aria-label="Clear filter" onClick={() => setQuery("")}>
            <X size={12} />
          </button>
        )}
      </label>
      {sections.length === 0 ? (
        <div className="entry-empty">
          <Keyboard size={16} />
          <span>No shortcuts match “{query.trim()}”.</span>
        </div>
      ) : (
        sections.map((section) => (
          <section key={section.title}>
            <h3>
              <span>{section.title}</span>
              <span className="settings-pill is-count">{section.items.length}</span>
            </h3>
            <div className="settings-card">
              <dl className="shortcut-list">
                {section.items.map((item) => (
                  <div key={item.id} className="shortcut-row">
                    <dt>{item.label}</dt>
                    <dd>
                      <Kbd keys={item.keys} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          </section>
        ))
      )}
    </div>
  )
}

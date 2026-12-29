import { Keyboard, Search, X } from "lucide-react"
import { useState } from "react"
import { useApp } from "../../../app/store"
import { bindingNames, bindings, presets, setIdeKeymap, useIdeKeymap, type Preset } from "../../../app/ideKeymap"
import { Kbd, Segmented } from "../../common"
import { SHORTCUTS } from "../shortcuts"
import { Head, Row, Section } from "./shared"

export function Shortcuts() {
  const preset = useIdeKeymap((state) => state.preset)
  const editor = Object.entries(bindings(preset)).map(([id, keys]) => ({ id, keys, label: bindingNames[id as keyof typeof bindingNames] }))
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
    { title: "IDE editor", items: editor.filter(matches) },
    ...(["General", "Go to", "Layout", "Threads"] as const).map((group) => ({
      title: group,
      items: SHORTCUTS.filter((item) => item.group === group && matches(item)),
    })),
    { title: "Composer", items: composer.filter(matches) },
  ].filter((section) => section.items.length > 0)
  return (
    <div className="settings-page" data-setting="shortcuts">
      <Head title="Shortcuts" lead="Choose your IDE keymap and look up shortcuts across Runrail." />
      <Section>
        <Row label="IDE keymap" hint="Editor shortcuts take priority while editing code.">
          <Segmented<Preset> label="IDE keymap" options={presets} value={preset} onChange={setIdeKeymap} />
        </Row>
      </Section>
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
          <Section key={section.title} title={section.title} count={section.items.length}>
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
          </Section>
        ))
      )}
    </div>
  )
}

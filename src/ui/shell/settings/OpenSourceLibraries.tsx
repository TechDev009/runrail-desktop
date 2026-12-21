import { ExternalLink, Search } from "lucide-react"
import { useMemo, useState } from "react"
import { openUrl } from "../../../app/actions"
import { Button, Modal, Segmented } from "../../common"
import licenseData from "./openSourceLicenses.generated.json"
import { Row } from "./shared"

type LibrarySource = "all" | "web" | "desktop" | "engine"

interface LicenseEntry {
  readonly name: string
  readonly version: string
  readonly license: string
  readonly source: "web" | "desktop" | "engine"
  readonly url?: string
  readonly note?: string
}

const SOURCE_LABELS: Readonly<Record<LicenseEntry["source"], string>> = {
  web: "Web",
  desktop: "Desktop",
  engine: "Engine",
}

const ENTRIES = licenseData.entries as readonly LicenseEntry[]

export function OpenSourceLibrariesRow() {
  const [open, setOpen] = useState(false)
  const counts = useMemo(() => {
    let web = 0
    let desktop = 0
    let engine = 0
    for (const entry of ENTRIES) {
      if (entry.source === "web") web += 1
      else if (entry.source === "desktop") desktop += 1
      else engine += 1
    }
    return { total: ENTRIES.length, web, desktop, engine }
  }, [])

  return (
    <>
      <Row
        id="open-source-libraries"
        label="Open source libraries"
        hint={`${String(counts.total)} third-party libraries (${String(counts.web)} web, ${String(counts.desktop)} desktop, ${String(counts.engine)} engine).`}
      >
        <Button size="sm" onClick={() => setOpen(true)}>
          View libraries
        </Button>
      </Row>
      {open && <OpenSourceLibrariesModal onClose={() => setOpen(false)} />}
    </>
  )
}

function OpenSourceLibrariesModal({ onClose }: { readonly onClose: () => void }) {
  const [query, setQuery] = useState("")
  const [source, setSource] = useState<LibrarySource>("all")

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return ENTRIES.filter((entry) => {
      if (source !== "all" && entry.source !== source) return false
      if (q.length === 0) return true
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.license.toLowerCase().includes(q) ||
        entry.version.toLowerCase().includes(q) ||
        SOURCE_LABELS[entry.source].toLowerCase().includes(q) ||
        (entry.note?.toLowerCase().includes(q) ?? false)
      )
    })
  }, [query, source])

  return (
    <Modal
      title="Open source libraries"
      onClose={onClose}
      width={680}
      footer={
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", width: "100%", gap: 12 }}>
          <span className="setting-hint">
            Showing {String(filtered.length)} of {String(ENTRIES.length)} libraries · Runrail is licensed under AGPL-3.0-only (see LICENSE &amp; NOTICE).
          </span>
          <Button size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      }
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div style={{ position: "relative", flex: 1, minWidth: 200 }}>
            <Search
              size={14}
              aria-hidden
              style={{
                position: "absolute",
                left: 10,
                top: "50%",
                transform: "translateY(-50%)",
                opacity: 0.6,
                pointerEvents: "none",
              }}
            />
            <input
              type="search"
              className="input"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter by name or license…"
              aria-label="Filter open source libraries"
              style={{ width: "100%", paddingLeft: 30 }}
            />
          </div>
          <Segmented
            label="Library source"
            value={source}
            onChange={(next) => setSource(next as LibrarySource)}
            options={[
              { value: "all", label: "All" },
              { value: "web", label: "Web" },
              { value: "desktop", label: "Desktop" },
              { value: "engine", label: "Engine" },
            ]}
          />
        </div>
        <div
          style={{
            maxHeight: 420,
            overflowY: "auto",
            border: "1px solid var(--border, rgba(255,255,255,0.08))",
            borderRadius: 8,
          }}
        >
          {filtered.length === 0 ? (
            <p className="setting-hint" style={{ padding: 16, margin: 0 }}>
              No libraries match &ldquo;{query.trim()}&rdquo;.
            </p>
          ) : (
            <ul className="settings-list" style={{ margin: 0 }} aria-label="Third-party libraries">
              {filtered.map((entry) => (
                <li
                  key={`${entry.source}:${entry.name}`}
                  className="settings-list-row"
                  style={{ padding: "8px 12px", gap: 10, alignItems: "flex-start" }}
                >
                  <span className="settings-list-text" style={{ flex: 1, minWidth: 0 }}>
                    <span className="settings-list-title" style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                      <span className="mono">{entry.name}</span>
                      <span className="setting-hint mono">v{entry.version}</span>
                      <span className="setting-hint">{SOURCE_LABELS[entry.source]}</span>
                    </span>
                    <span className="settings-list-hint">
                      {entry.license}
                      {entry.note === undefined ? "" : ` · ${entry.note}`}
                    </span>
                  </span>
                  {entry.url !== undefined && (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<ExternalLink size={13} aria-hidden />}
                      aria-label={`Open ${entry.name}`}
                      onClick={() => void openUrl(entry.url!)}
                    >
                      Source
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Modal>
  )
}

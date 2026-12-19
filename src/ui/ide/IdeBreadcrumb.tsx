import { ChevronDown, ChevronRight, Copy, FileText, Folder } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"
import { loadFiles } from "../../app/catalog"
import { openIdeFile } from "../../app/ide"
import { toast } from "../../app/store"
import type { FcgLspSymbol } from "../../host/types"
import { basename } from "../../lib/format"
import type { WorkspaceEntry } from "../../protocol/schemas"
import { cx, Spinner } from "../common"
import { sanitizeLspText } from "../inspector/codeEditor"

interface IdeBreadcrumbProps {
  readonly threadId: string
  readonly projectId?: string
  readonly path: string
  readonly workspaceRoot?: string
  readonly symbols: readonly FcgLspSymbol[]
  readonly symbolsLoading: boolean
  readonly activeSymbol?: FcgLspSymbol
  readonly outlineOpenNonce?: number
  readonly onJumpSymbol: (sym: FcgLspSymbol) => void
  readonly onFocusEditor: () => void
}

interface SiblingItem {
  readonly name: string
  readonly path: string
  readonly type: "file" | "directory"
}

function directChildren(entries: readonly WorkspaceEntry[], dir: string): readonly SiblingItem[] {
  const prefix = dir.length === 0 ? "" : `${dir}/`
  const seen = new Map<string, SiblingItem>()
  for (const entry of entries) {
    if (prefix.length > 0 && !entry.path.startsWith(prefix)) continue
    const rest = entry.path.slice(prefix.length)
    if (rest.length === 0) continue
    const slash = rest.indexOf("/")
    if (slash < 0) {
      seen.set(rest, { name: rest, path: entry.path, type: entry.type })
    } else {
      const folderName = rest.slice(0, slash)
      const folderPath = `${prefix}${folderName}`
      if (!seen.has(folderName)) {
        seen.set(folderName, { name: folderName, path: folderPath, type: "directory" })
      }
    }
  }
  return [...seen.values()].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "directory" ? -1 : 1))
}

export function IdeBreadcrumb({
  threadId,
  projectId,
  path,
  workspaceRoot,
  symbols,
  symbolsLoading,
  activeSymbol,
  outlineOpenNonce = 0,
  onJumpSymbol,
  onFocusEditor,
}: IdeBreadcrumbProps) {
  const segments = useMemo(() => path.split("/").filter((s) => s.length > 0), [path])
  // Index of the open segment popover, or "outline" for the trailing symbol segment.
  const [openKey, setOpenKey] = useState<number | "outline" | null>(null)
  const [browseDir, setBrowseDir] = useState<string>("")
  const [entries, setEntries] = useState<readonly WorkspaceEntry[]>([])
  const [entriesLoading, setEntriesLoading] = useState(false)
  const [outlineQuery, setOutlineQuery] = useState("")
  const [outlineIndex, setOutlineIndex] = useState(0)
  const rootRef = useRef<HTMLDivElement>(null)
  const outlineInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    setOpenKey(null)
  }, [path])

  useEffect(() => {
    if (outlineOpenNonce <= 0) return
    setOpenKey("outline")
    setOutlineQuery("")
    setOutlineIndex(0)
  }, [outlineOpenNonce])

  useEffect(() => {
    if (openKey === null) return
    const onDown = (event: MouseEvent): void => {
      if (rootRef.current !== null && !rootRef.current.contains(event.target as Node)) {
        setOpenKey(null)
      }
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault()
        setOpenKey(null)
        onFocusEditor()
      }
    }
    document.addEventListener("mousedown", onDown)
    window.addEventListener("keydown", onKey)
    return () => {
      document.removeEventListener("mousedown", onDown)
      window.removeEventListener("keydown", onKey)
    }
  }, [openKey, onFocusEditor])

  useEffect(() => {
    if (openKey !== "outline") return
    const raf = window.requestAnimationFrame(() => outlineInputRef.current?.focus())
    return () => window.cancelAnimationFrame(raf)
  }, [openKey])

  const openSegmentMenu = (idx: number): void => {
    if (openKey === idx) {
      setOpenKey(null)
      return
    }
    const isFile = idx === segments.length - 1
    // Clicking a folder shows its children; clicking the file shows siblings in its parent folder.
    const targetDir = isFile ? segments.slice(0, -1).join("/") : segments.slice(0, idx + 1).join("/")
    setBrowseDir(targetDir)
    setOpenKey(idx)
    if (projectId === undefined) return
    setEntriesLoading(true)
    void loadFiles(threadId, projectId, false)
      .then((index) => setEntries(index.entries))
      .catch(() => setEntries([]))
      .finally(() => setEntriesLoading(false))
  }

  const children = useMemo(() => directChildren(entries, browseDir), [entries, browseDir])

  const filteredSymbols = useMemo(() => {
    const q = outlineQuery.trim().toLowerCase()
    if (q.length === 0) return symbols
    return symbols.filter((sym) => sym.name.toLowerCase().includes(q) || sym.kind.toLowerCase().includes(q))
  }, [symbols, outlineQuery])

  const copyPath = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(path)
      toast("info", `Copied ${path}`)
    } catch {
      toast("error", "Could not copy path.")
    }
    setOpenKey(null)
  }

  const parentDir = browseDir.includes("/") ? browseDir.slice(0, browseDir.lastIndexOf("/")) : ""

  return (
    <nav ref={rootRef} className="ide-bc" aria-label="File breadcrumb">
      {segments.map((seg, idx) => {
        const isFile = idx === segments.length - 1
        const isOpen = openKey === idx
        return (
          <span key={`${seg}:${String(idx)}`} className="ide-bc-node">
            {idx > 0 && <ChevronRight size={12} className="ide-bc-sep" aria-hidden />}
            <button
              type="button"
              className={cx("ide-bc-seg", isFile && "is-file", isOpen && "is-open")}
              title={isFile ? `${path} — click for siblings & actions` : `Browse ${segments.slice(0, idx + 1).join("/")}`}
              onClick={() => openSegmentMenu(idx)}
            >
              {isFile ? <FileText size={12} className="ide-bc-icon" aria-hidden /> : <Folder size={12} className="ide-bc-icon" aria-hidden />}
              <span className="ide-bc-label">{seg}</span>
            </button>
            {isOpen && (
              <div className="ide-bc-popover" role="menu" aria-label={isFile ? "Sibling files" : `Contents of ${browseDir}`}>
                <div className="ide-bc-pop-head">
                  <span className="ide-bc-pop-path">{browseDir.length === 0 ? "/" : browseDir}</span>
                  {browseDir.length > 0 && (
                    <button type="button" className="ide-bc-up" onClick={() => setBrowseDir(parentDir)} title="Parent folder">
                      ..
                    </button>
                  )}
                </div>
                <div className="ide-bc-pop-list">
                  {entriesLoading && children.length === 0 ? (
                    <div className="ide-bc-empty">
                      <Spinner size={11} /> Loading…
                    </div>
                  ) : children.length === 0 ? (
                    <div className="ide-bc-empty">Empty folder</div>
                  ) : (
                    children.map((item) => {
                      const active = item.type === "file" && item.path === path
                      return (
                        <button
                          key={item.path}
                          type="button"
                          role="menuitem"
                          className={cx("ide-bc-item", active && "is-active")}
                          onClick={() => {
                            if (item.type === "directory") {
                              setBrowseDir(item.path)
                            } else {
                              setOpenKey(null)
                              openIdeFile(threadId, item.path)
                            }
                          }}
                        >
                          {item.type === "directory" ? (
                            <Folder size={12} className="ide-bc-item-icon is-dir" aria-hidden />
                          ) : (
                            <FileText size={12} className="ide-bc-item-icon" aria-hidden />
                          )}
                          <span className="ide-bc-item-name">{item.name}</span>
                          {item.type === "directory" && <ChevronRight size={11} className="ide-bc-item-arrow" aria-hidden />}
                        </button>
                      )
                    })
                  )}
                </div>
                {isFile && (
                  <div className="ide-bc-pop-foot">
                    <button type="button" className="ide-bc-item" onClick={() => void copyPath()}>
                      <Copy size={12} className="ide-bc-item-icon" aria-hidden />
                      <span className="ide-bc-item-name">Copy path ({basename(path)})</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </span>
        )
      })}

      {workspaceRoot !== undefined && (
        <span className="ide-bc-node">
          <ChevronRight size={12} className="ide-bc-sep" aria-hidden />
          <button
            type="button"
            className={cx("ide-bc-seg", "is-symbol", openKey === "outline" && "is-open")}
            title="Jump to symbol in file (⌘⇧O)"
            onClick={() => {
              if (openKey === "outline") {
                setOpenKey(null)
              } else {
                setOpenKey("outline")
                setOutlineQuery("")
                setOutlineIndex(0)
              }
            }}
          >
            <span className="ide-bc-label">{activeSymbol ? sanitizeLspText(activeSymbol.name, 64) : "Outline"}</span>
            <ChevronDown size={11} className="ide-bc-caret" aria-hidden />
          </button>
          {openKey === "outline" && (
            <div className="ide-bc-popover is-outline" role="dialog" aria-label="In-file symbol outline">
              <div className="ide-bc-search">
                <input
                  ref={outlineInputRef}
                  type="text"
                  value={outlineQuery}
                  onChange={(e) => {
                    setOutlineQuery(e.target.value)
                    setOutlineIndex(0)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault()
                      setOutlineIndex((i) => Math.min(i + 1, Math.max(0, filteredSymbols.length - 1)))
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault()
                      setOutlineIndex((i) => Math.max(0, i - 1))
                    } else if (e.key === "Enter") {
                      e.preventDefault()
                      const target = filteredSymbols[outlineIndex]
                      if (target !== undefined) {
                        setOpenKey(null)
                        onJumpSymbol(target)
                      }
                    }
                  }}
                  placeholder="Filter symbols…"
                  aria-label="Filter symbols in file"
                />
                {symbolsLoading && <Spinner size={11} />}
              </div>
              <div className="ide-bc-pop-list">
                {filteredSymbols.length === 0 ? (
                  <div className="ide-bc-empty">{symbolsLoading ? "Loading symbols…" : "No symbols found."}</div>
                ) : (
                  filteredSymbols.map((sym, idx) => (
                    <button
                      key={`${sym.name}:${String(sym.line)}:${String(idx)}`}
                      type="button"
                      className={cx("ide-bc-item", idx === outlineIndex && "is-active")}
                      onMouseEnter={() => setOutlineIndex(idx)}
                      onClick={() => {
                        setOpenKey(null)
                        onJumpSymbol(sym)
                      }}
                    >
                      <span className="ide-sym-kind">{sanitizeLspText(sym.kind, 16)}</span>
                      <span className="ide-bc-item-name is-mono">{sanitizeLspText(sym.name, 100)}</span>
                      <span className="ide-bc-line">:{sym.line}</span>
                    </button>
                  ))
                )}
              </div>
            </div>
          )}
        </span>
      )}
    </nav>
  )
}

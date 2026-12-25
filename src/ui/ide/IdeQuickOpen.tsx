import { Code2, FileText, Search } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { useFiles } from "../../app/catalog"
import { sanitizeFcgQuery } from "../../app/fcg"
import { openIdeFile, setIdeQuickOpen } from "../../app/ide"
import { getHost } from "../../host"
import type { FcgFindHit } from "../../host/types"
import { basename } from "../../lib/format"
import { rank } from "../../lib/fuzzy"
import { cx, Spinner } from "../common"
import { useDebounced } from "../hooks"
import { sanitizeLspText } from "../inspector/codeEditor"

interface QuickItem {
  readonly id: string
  readonly kind: "file" | "symbol"
  readonly label: string
  readonly detail: string
  readonly path: string
  readonly line?: number
}

/**
 * IDE Quick Open (`⌘P` in IDE mode).
 * Automatically searches workspace files AND FCG symbols together (no `@` prefix required).
 * Leading `@` still works if you want to filter strictly to FCG symbols.
 */
export function IdeQuickOpen({
  threadId,
  projectId,
  workspaceRoot,
}: {
  readonly threadId: string | undefined
  readonly projectId: string
  readonly workspaceRoot?: string
}) {
  const files = useFiles(threadId, projectId, true)
  const [query, setQuery] = useState("")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [symbolHits, setSymbolHits] = useState<readonly FcgFindHit[]>([])
  const [loadingSymbols, setLoadingSymbols] = useState(false)
  const seqRef = useRef(0)

  const trimmedStart = query.trimStart()
  const symbolOnly = trimmedStart.startsWith("@")
  const rawSearchText = (symbolOnly ? trimmedStart.slice(1) : trimmedStart).trim()
  const debouncedSearch = useDebounced(rawSearchText, 140)

  useEffect(() => {
    if (workspaceRoot === undefined || (!symbolOnly && debouncedSearch.length < 2)) {
      setSymbolHits([])
      setLoadingSymbols(false)
      return
    }
    const clean = sanitizeFcgQuery(debouncedSearch)
    if (clean === null) {
      setSymbolHits([])
      setLoadingSymbols(false)
      return
    }
    const host = getHost()
    if (host.fcgFind === undefined) return
    const seq = ++seqRef.current
    setLoadingSymbols(true)
    void host
      .fcgFind({ root: workspaceRoot, query: clean, kind: "symbol", maxTokens: 800 })
      .then((res) => {
        if (seqRef.current === seq) setSymbolHits(Array.isArray(res.hits) ? res.hits : [])
      })
      .catch(() => {
        if (seqRef.current === seq) setSymbolHits([])
      })
      .finally(() => {
        if (seqRef.current === seq) setLoadingSymbols(false)
      })
    return () => {
      seqRef.current += 1
    }
  }, [symbolOnly, workspaceRoot, debouncedSearch])

  const items = useMemo<readonly QuickItem[]>(() => {
    const symbols: QuickItem[] = []
    for (let i = 0; i < symbolHits.length && symbols.length < (symbolOnly ? 40 : 20); i++) {
      const hit = symbolHits[i]
      const path = hit?.path ?? hit?.file_path
      if (hit === undefined || path === undefined) continue
      const line = hit.line_start ?? hit.line
      symbols.push({
        id: `sym:${path}:${String(line ?? i)}:${i}`,
        kind: "symbol",
        label: sanitizeLspText(hit.symbol ?? basename(path), 140),
        detail: `${sanitizeLspText(path, 240)}${line !== undefined ? `:${String(line)}` : ""}`,
        path,
        ...(line === undefined ? {} : { line }),
      })
    }
    if (symbolOnly) return symbols

    const fileEntries = files.entries.filter((entry) => entry.type === "file")
    const matched =
      rawSearchText.length === 0
        ? fileEntries.slice(0, 40)
        : rank(rawSearchText, fileEntries, (entry) => entry.path, 20)
    const fileItems: QuickItem[] = matched.map((entry) => ({
      id: `file:${entry.path}`,
      kind: "file",
      label: sanitizeLspText(basename(entry.path), 140),
      detail: sanitizeLspText(entry.path, 240),
      path: entry.path,
    }))
    return [...fileItems, ...symbols]
  }, [symbolOnly, symbolHits, files.entries, rawSearchText])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query])

  const activeIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1)

  const pick = (item: QuickItem | undefined): void => {
    if (item === undefined) return
    openIdeFile({ threadId, projectId }, item.path, item.line)
    setIdeQuickOpen(false)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Escape") {
      event.preventDefault()
      setIdeQuickOpen(false)
    } else if (event.key === "ArrowDown") {
      event.preventDefault()
      setSelectedIndex((i) => (items.length === 0 ? 0 : (i + 1) % items.length))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setSelectedIndex((i) => (items.length === 0 ? 0 : (i - 1 + items.length) % items.length))
    } else if (event.key === "Enter") {
      event.preventDefault()
      pick(items[activeIndex])
    }
  }

  return (
    <div
      className="overlay"
      role="dialog"
      aria-modal="true"
      aria-label="Quick open file or symbol"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) setIdeQuickOpen(false)
      }}
    >
      <div className="palette">
        <div className="palette-input">
          <Search size={16} aria-hidden />
          <input
            type="text"
            value={query}
            maxLength={200}
            autoFocus
            spellCheck={false}
            placeholder="Search files & symbols via FCG…"
            aria-label="Search files and FCG symbols"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {loadingSymbols && <Spinner size={13} />}
        </div>
        <div className="palette-list" role="listbox">
          {items.length === 0 ? (
            <div className="popup-empty">
              {loadingSymbols
                ? "Searching FCG…"
                : files.loading
                  ? "Indexing workspace files…"
                  : "No matching files or symbols."}
            </div>
          ) : (
            items.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === activeIndex}
                className={cx("palette-item", index === activeIndex && "is-active")}
                onMouseEnter={() => setSelectedIndex(index)}
                onClick={() => pick(item)}
              >
                <span className="palette-icon">
                  {item.kind === "symbol" ? <Code2 size={14} /> : <FileText size={14} />}
                </span>
                <span className="palette-label">{item.label}</span>
                <span className="palette-detail">{item.detail}</span>
              </button>
            ))
          )}
        </div>
        <div className="palette-foot">
          <span>↑↓ Navigate</span>
          <span>↵ Open</span>
          <span>Files & FCG Symbols</span>
          <span className="muted">Esc Close</span>
        </div>
      </div>
    </div>
  )
}

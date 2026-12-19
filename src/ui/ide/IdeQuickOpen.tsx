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
 * - Plain text: fuzzy-ranked workspace files.
 * - Leading `@`: live FCG symbol search across the codebase.
 */
export function IdeQuickOpen({
  threadId,
  projectId,
  workspaceRoot,
}: {
  readonly threadId: string
  readonly projectId?: string
  readonly workspaceRoot?: string
}) {
  const files = useFiles(threadId, projectId, true)
  const [query, setQuery] = useState("")
  const [selectedIndex, setSelectedIndex] = useState(0)
  const [symbolHits, setSymbolHits] = useState<readonly FcgFindHit[]>([])
  const [loadingSymbols, setLoadingSymbols] = useState(false)
  const seqRef = useRef(0)

  const symbolMode = query.trimStart().startsWith("@")
  const rawSymbolQuery = symbolMode ? query.trimStart().slice(1) : ""
  const debouncedSymbol = useDebounced(rawSymbolQuery, 140)

  useEffect(() => {
    if (!symbolMode || workspaceRoot === undefined) {
      setSymbolHits([])
      setLoadingSymbols(false)
      return
    }
    const clean = sanitizeFcgQuery(debouncedSymbol)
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
  }, [symbolMode, workspaceRoot, debouncedSymbol])

  const items = useMemo<readonly QuickItem[]>(() => {
    if (symbolMode) {
      const out: QuickItem[] = []
      for (let i = 0; i < symbolHits.length && out.length < 40; i++) {
        const hit = symbolHits[i]
        const path = hit?.path ?? hit?.file_path
        if (hit === undefined || path === undefined) continue
        const line = hit.line_start ?? hit.line
        out.push({
          id: `sym:${path}:${String(line ?? i)}:${i}`,
          kind: "symbol",
          label: sanitizeLspText(hit.symbol ?? basename(path), 140),
          detail: `${sanitizeLspText(path, 240)}${line !== undefined ? `:${String(line)}` : ""}`,
          path,
          ...(line === undefined ? {} : { line }),
        })
      }
      return out
    }
    const fileEntries = files.entries.filter((entry) => entry.type === "file")
    const trimmed = query.trim()
    const matched = trimmed.length === 0 ? fileEntries.slice(0, 40) : rank(trimmed, fileEntries, (entry) => entry.path, 40)
    return matched.map((entry) => ({
      id: `file:${entry.path}`,
      kind: "file",
      label: sanitizeLspText(basename(entry.path), 140),
      detail: sanitizeLspText(entry.path, 240),
      path: entry.path,
    }))
  }, [symbolMode, symbolHits, files.entries, query])

  useEffect(() => {
    setSelectedIndex(0)
  }, [query, symbolMode])

  const activeIndex = items.length === 0 ? 0 : Math.min(selectedIndex, items.length - 1)

  const pick = (item: QuickItem | undefined): void => {
    if (item === undefined) return
    openIdeFile(threadId, item.path, item.line)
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
            placeholder="Open file by name, or type @symbol to search FCG…"
            aria-label="Quick open file or FCG symbol"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {loadingSymbols && <Spinner size={13} />}
        </div>
        <div className="palette-list" role="listbox">
          {items.length === 0 ? (
            <div className="popup-empty">
              {symbolMode
                ? rawSymbolQuery.trim().length === 0
                  ? "Type a symbol name after @ to search with FCG."
                  : loadingSymbols
                    ? "Searching FCG…"
                    : "No matching symbols."
                : files.loading
                  ? "Indexing workspace files…"
                  : "No matching files."}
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
          <span>@ Symbols (FCG)</span>
          <span className="muted">Esc Close</span>
        </div>
      </div>
    </div>
  )
}

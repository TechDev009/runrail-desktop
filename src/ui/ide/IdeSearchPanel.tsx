import { CaseSensitive, ChevronDown, RefreshCw, Replace, Search } from "lucide-react"
import { useEffect, useRef, useState, type ReactNode } from "react"
import { confirmAction } from "../../app/actions"
import { openIdeFile } from "../../app/ide"
import { applyReplacements, searchSchema, type LocalCheckout, type MatchGroup, type SearchResults } from "../../app/ideFiles"
import { toast } from "../../app/store"
import { getHost, toHostError } from "../../host"
import { Button, IconButton, Spinner } from "../common"

export function IdeSearchPanel({ target, children }: { target: LocalCheckout | undefined; children: ReactNode }) {
  const [graph, setGraph] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState("")
  const [replacement, setReplacement] = useState("")
  const [matchCase, setMatchCase] = useState(false)
  const [version, setVersion] = useState(0)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState<SearchResults>()
  const root = target?.root
  const search = getHost().ideSearch
  const refresh = () => {
    setResults(undefined)
    setError("")
    setVersion((prev) => prev + 1)
  }

  useEffect(() => {
    const focus = () => {
      setGraph(false)
      requestAnimationFrame(() => input.current?.select())
    }
    window.addEventListener("ide-find", focus)
    return () => window.removeEventListener("ide-find", focus)
  }, [])

  useEffect(() => {
    if (!search || !root || !query || graph) return
    let live = true
    const timer = window.setTimeout(() => {
      void search({ root, query, matchCase }).then((raw) => {
        if (live) setResults(searchSchema.parse(raw))
      }).catch((err) => {
        if (live) setError(toHostError(err).message)
      })
    }, 220)
    return () => { live = false; clearTimeout(timer) }
  }, [root, query, matchCase, graph, search, version])

  if (!target || !search) return children

  function replace(files: MatchGroup[], count: number) {
    if (!target || busy) return
    const checkout = target
    const action = count === 1 ? "Replace" : "Replace all"
    confirmAction({
      title: `Replace ${count} ${count === 1 ? "match" : "matches"} in ${files.length} ${files.length === 1 ? "file" : "files"}?`,
      body: `${replacement ? `Replace “${query}” with “${replacement}”` : `Remove “${query}”`} on disk. Unsaved or changed files will be skipped.`,
      confirm: action,
      onConfirm: () => {
        setBusy(true)
        void applyReplacements(checkout, files, replacement).then(({ applied, failures }) => {
          const status = `Replaced ${applied} ${applied === 1 ? "match" : "matches"}.`
          if (failures.length) toast("error", `${status} Skipped ${failures.length}. ${failures[0]}`)
          else toast("info", status)
        }).finally(() => { setBusy(false); refresh() })
      },
    })
  }

  const count = results?.files.reduce((sum, file) => sum + file.hits.length, 0) ?? 0
  return (
    <div className="ide-tab-panel">
      <div className="ide-find-modes">
        <button type="button" aria-pressed={!graph} onClick={() => setGraph(false)}>Find &amp; replace</button>
        <button type="button" aria-pressed={graph} onClick={() => setGraph(true)}>FCG Search</button>
      </div>
      {graph ? children : <>
        <div className="sidebar-section-head">
          <label className="sidebar-search">
            <Search size={13} />
            <input autoFocus ref={input} value={query} maxLength={256} placeholder="Find in files" aria-label="Find in files" spellCheck={false}
              onChange={(event) => { setQuery(event.target.value); refresh() }}
              onKeyDown={(event) => { if (event.key === "Enter") refresh() }} />
          </label>
          <IconButton size="sm" label="Match case" aria-pressed={matchCase} active={matchCase} onClick={() => { setMatchCase(!matchCase); refresh() }}>
            <CaseSensitive size={16} />
          </IconButton>
          <IconButton size="sm" label="Refresh results" onClick={refresh}><RefreshCw size={13} /></IconButton>
        </div>
        <div className="sidebar-section-head">
          <label className="sidebar-search">
            <Replace size={13} />
            <input value={replacement} maxLength={2048} placeholder="Replace with" aria-label="Replace with" spellCheck={false}
              onChange={(event) => setReplacement(event.target.value)} />
          </label>
          <Button size="sm" disabled={busy || !count || results?.truncated} onClick={() => results && replace(results.files, count)}>Replace all</Button>
        </div>
        <div className="sidebar-scroll">
          {busy ? <div className="pane-loading"><Spinner size={12} /> Replacing…</div>
            : !query ? <div className="sidebar-note">Find literal text in saved project files. Leave the replacement blank to remove matches.</div>
            : error ? <div className="sidebar-note">{error}</div>
            : !results ? <div className="pane-loading"><Spinner size={12} /> Searching…</div>
            : <>
              <div className="sidebar-note" role="status">
                {count} {count === 1 ? "match" : "matches"} in {results.files.length} {results.files.length === 1 ? "file" : "files"}
                {results.skipped > 0 && ` · ${results.skipped} large, binary or unreadable skipped`}
                {results.truncated && <div>Search limit reached. Narrow your search before replacing all.</div>}
              </div>
              {results.files.map((file) => (
                <details key={file.path} open className="ide-find-group">
                  <summary title={file.path}><ChevronDown size={12} /><span>{file.path}</span>{file.hits.length}</summary>
                  {file.hits.map((hit) => (
                    <div key={hit.start} className="ide-find-hit">
                      <button type="button" onClick={() => openIdeFile(target, file.path, hit.line)} title={`${file.path}:${hit.line}\n${hit.before}${hit.matched}${hit.after}${replacement ? `\n→ ${hit.before}${replacement}${hit.after}` : ""}`}>
                        <small>{hit.line}</small>
                        <span>{hit.before.trimStart().slice(-10)}<mark>{hit.matched}</mark>{replacement && <ins>{replacement}</ins>}{hit.after}</span>
                      </button>
                      <IconButton size="sm" label={`Replace match in ${file.path} on line ${hit.line}`} onClick={() => replace([{ ...file, hits: [hit] }], 1)}>
                        <Replace size={13} />
                      </IconButton>
                    </div>
                  ))}
                </details>
              ))}
            </>}
        </div>
      </>}
    </div>
  )
}

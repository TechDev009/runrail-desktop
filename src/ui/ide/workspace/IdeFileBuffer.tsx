import { ChevronFirst, ChevronLast, ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react"
import { useEffect, useRef, useState, type ComponentProps } from "react"
import { z } from "zod"
import { create } from "zustand"
import { confirmAction } from "../../../app/actions"
import { editorPosition, rememberPosition } from "../../../app/ideSessions"
import { setIdeTabDirty } from "../../../app/ide"
import { toast } from "../../../app/store"
import { getHost, toHostError } from "../../../host"
import { basename, shortcut } from "../../../lib/format"
import { Button, IconButton, Spinner } from "../../common"
import type { CodeEditor } from "../../inspector/codeEditor"
import { IdeCodeBuffer } from "./IdeCodeBuffer"
import { isIdeImagePath, unsavedIdeDrafts } from "./shared"

const integer = z.number().int().nonnegative()
const filePage = z.object({
  index: integer, count: integer.positive(), start: integer, end: integer, bytes: integer,
  revision: z.string().max(1024), text: z.string().max(256 * 1024),
})
const foundPage = z.object({ page: filePage, offset: integer, next: integer })
type Page = z.infer<typeof filePage>
type Props = ComponentProps<typeof IdeCodeBuffer>
type Session = { root: string; page: Page; draft?: string; busy?: boolean; error?: string; hit?: { query: string; offset: number; next: number } }
const usePages = create<ReadonlyMap<string, Session>>(() => new Map())

function update(key: string, session: Session) {
  usePages.setState((pages) => new Map(pages).set(key, session), true)
  setIdeTabDirty(key, session.draft !== undefined)
}

export function pruneFilePages(keys: ReadonlySet<string>) {
  const pages = usePages.getState()
  if ([...pages.keys()].some((key) => !keys.has(key))) {
    usePages.setState(new Map([...pages].filter(([key]) => keys.has(key))), true)
  }
}

export function IdeFileBuffer(props: Props) {
  const { tab, workspaceRoot: root } = props
  const read = getHost().ideFilePage
  const session = usePages((pages) => pages.get(tab.key))
  const normal = !read || !root || isIdeImagePath(tab.path) || unsavedIdeDrafts.has(tab.key)
  const [small, setSmall] = useState(false)
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    if (!read || !root || normal) return
    const cached = usePages.getState().get(tab.key)
    if (cached && (cached.draft !== undefined || cached.busy)) return
    let live = true
    void read(root, tab.path, cached?.page.index ?? editorPosition(tab)?.page).then((raw) => {
      if (!live || usePages.getState().get(tab.key) !== cached) return
      if (raw === null) setSmall(true)
      else update(tab.key, { root, page: filePage.parse(raw) })
    }).catch((err) => {
      if (live) setError(toHostError(err).message)
    })
    return () => { live = false }
  }, [tab.key, tab.path, root, read, normal, retry])

  if (session && session.root !== root) return <div className="sidebar-note">This checkout is no longer open.</div>
  if (normal || small) return <IdeCodeBuffer {...props} />
  if (error && !session) return (
    <div className="pane-loading">
      {error}
      <Button size="sm" onClick={() => { setError(""); setRetry((n) => n + 1) }}>Retry</Button>
    </div>
  )
  if (!session) return <div className="pane-loading"><Spinner size={14} /> Opening {basename(tab.path)}…</div>
  return <PagedEditor {...props} session={session} />
}

function size(bytes: number) {
  const unit = bytes >= 2 ** 30 ? 3 : bytes >= 2 ** 20 ? 2 : 1
  return `${(bytes / 1024 ** unit).toFixed(2)} ${["B", "KiB", "MiB", "GiB"][unit]}`
}

function PagedEditor({ tab, session, onCloseSplit, onBufferChange, onCursorChange }: Props & { session: Session }) {
  const { page, draft, busy, root } = session
  const { key, path } = tab
  const dirty = draft !== undefined
  const locked = dirty || busy
  const [query, setQuery] = useState(session.hit?.query ?? "")
  const [jump, setJump] = useState<string>()
  const node = useRef<HTMLDivElement>(null)
  const callbacks = useRef({ onCursorChange, onBufferChange })
  callbacks.current = { onCursorChange, onBufferChange }

  async function request(index: number, save = false, find?: string) {
    const current = usePages.getState().get(key)
    if (!current || current.busy || current.root !== root) return
    const pending = { ...current, busy: true, error: undefined }
    update(key, pending)
    try {
      const host = getHost()
      if (find !== undefined) {
        const from = current.hit?.query === find ? current.hit.next : 0
        const result = await host.ideFindPage?.(root, path, find, from)
        if (usePages.getState().get(key) !== pending) return
        if (result === null) {
          update(key, { ...current, hit: undefined, error: from ? "End of file. Find again to start at the beginning." : "No matches in this file." })
        } else {
          const { page: found, offset, next } = foundPage.parse(result)
          update(key, { root, page: found, hit: { query: find, offset, next } })
        }
        return
      }
      const raw = save && current.draft !== undefined
        ? await host.ideSavePage?.(root, path, index, current.page.revision, current.draft)
        : await host.ideFilePage?.(root, path, index)
      if (usePages.getState().get(key) !== pending) return
      update(key, { root, page: filePage.parse(raw) })
      setJump(undefined)
    } catch (err) {
      const message = toHostError(err).message
      if (usePages.getState().get(key) === pending) update(key, { ...current, error: message })
      else if (save) toast("error", message)
    }
  }

  useEffect(() => {
    let editor: CodeEditor | undefined
    let live = true
    void import("../../inspector/codeEditor").then(({ createCodeEditor }) => {
      if (!live || !node.current) return
      const currentPage = usePages.getState().get(key)
      editor = createCodeEditor({
        parent: node.current, text: currentPage?.draft ?? page.text, path,
        ide: true, page: true,
        onPosition: (position) => rememberPosition(tab, { ...position, page: page.index }),
        onChange(text) {
          const current = usePages.getState().get(key)
          if (current?.page !== page || current.busy) return
          update(key, { ...current, draft: text === page.text ? undefined : text })
          callbacks.current.onBufferChange?.(text)
        },
        onCursorChange: (line, col) => callbacks.current.onCursorChange(line, col),
        onSave: () => {
          if (usePages.getState().get(key)?.draft !== undefined) void request(page.index, true)
        },
      })
      const position = editorPosition(tab)
      if (position?.page === page.index) editor.restorePosition(position)
      else rememberPosition(tab, { line: 1, col: 1, page: page.index })
      const hit = currentPage?.hit
      if (hit && currentPage.draft === undefined) {
        const bytes = new TextEncoder().encode(page.text)
        const prefix = new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes.subarray(0, hit.offset - page.start))
        editor.selectText(prefix.length, Math.min(page.text.length, prefix.length + hit.query.length))
      }
    })
    return () => { live = false; editor?.destroy() }
  }, [key, path, page])

  function reload() {
    if (!dirty) return void request(page.index)
    confirmAction({
      title: "Discard page edits?", body: "Reloading this page will discard the unsaved changes.",
      danger: true, confirm: "Discard and reload", onConfirm: () => void request(page.index),
    })
  }

  return <div className="ide-buffer ide-paged">
    <div className="ide-buffer-bar">
      <span className="ide-page-title" title={path}>{basename(path)}</span>
      <span>{size(page.bytes)}</span>
      <div className="pane-toolbar-spacer" />
      {busy && <Spinner size={12} />}
      <IconButton label="Reload page" size="sm" disabled={busy} onClick={reload}><RefreshCw size={13} /></IconButton>
      <Button size="sm" variant="primary" disabled={!dirty || busy} title={shortcut("mod+s")} onClick={() => void request(page.index, true)}>Save page</Button>
      {onCloseSplit && <Button size="sm" onClick={onCloseSplit}>Close split</Button>}
    </div>
    <form className="ide-page-nav" onSubmit={(event) => {
      event.preventDefault()
      if (!locked && jump && Number.isInteger(Number(jump))) void request(Math.max(0, Math.min(page.count - 1, Number(jump) - 1)))
    }}>
      <IconButton label="First page" size="sm" disabled={locked || !page.index} onClick={() => void request(0)}><ChevronFirst size={14} /></IconButton>
      <IconButton label="Previous page" size="sm" disabled={locked || !page.index} onClick={() => void request(page.index - 1)}><ChevronLeft size={14} /></IconButton>
      <input type="number" aria-label="Go to page" min={1} max={page.count} disabled={locked} value={jump ?? page.index + 1}
        onChange={(event) => setJump(event.target.value)} onBlur={() => setJump(undefined)} onFocus={(e) => e.target.select()} />
      <span>of {page.count.toLocaleString()}</span>
      <IconButton label="Next page" size="sm" disabled={locked || page.index + 1 === page.count} onClick={() => void request(page.index + 1)}><ChevronRight size={14} /></IconButton>
      <IconButton label="Last page" size="sm" disabled={locked || page.index + 1 === page.count} onClick={() => void request(page.count - 1)}><ChevronLast size={14} /></IconButton>
      <span>Bytes {page.start.toLocaleString()} - {page.end.toLocaleString()}</span>
    </form>
    <form className="ide-page-find" onSubmit={(event) => {
      event.preventDefault()
      if (!locked && query) void request(page.index, false, query)
    }}>
      <label className="sidebar-search">
        <Search size={13} />
        <input aria-label="Find in entire file" placeholder="Find in entire file (match case)" value={query} maxLength={256}
          disabled={locked} onChange={(event) => setQuery(event.target.value)} spellCheck={false} />
      </label>
      <button className="ide-find-next" type="submit" disabled={locked || !query}>Find next</button>
    </form>
    <div className="ide-page-note" role="status">{session.error ?? (busy ? (dirty ? "Saving file…" : "Loading page…") : dirty
      ? "Save or reload this page before navigating. Saving needs space for a temporary copy."
      : session.hit ? `Match at byte ${session.hit.offset.toLocaleString()}.${session.hit.next > page.end ? " Continues on the next page." : ""}`
        : `Paged text · Line numbers and ${shortcut("mod+f")} are local to this page.`)}</div>
    <div className="ide-cm-host" inert={busy === true} ref={node} />
  </div>
}

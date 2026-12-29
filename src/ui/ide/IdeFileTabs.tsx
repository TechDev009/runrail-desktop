import { Columns2, Rows2, ArrowLeftRight, Atom, BookOpen, Braces, ChevronLeft, ChevronRight, CodeXml, Ellipsis, FileCode2, FileText, Image, Palette, Pin, SquareX, X, CopyX } from "lucide-react"
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { reorderIdeTab, splitIdeTab, closeIdeTab, isSensitiveIdePath, setActiveIdeTab, setIdeFollowAgent, toggleIdePinnedContext, useIde } from "../../app/ide"
import { toast } from "../../app/store"
import { nativeItems, openContextMenu } from "../../lib/contextMenu"
import { basename, shortcut } from "../../lib/format"
import type { GitEntry } from "../../protocol/schemas"
import { cx, IconButton, Menu, type MenuEntry } from "../common"
import { IdeNavigation } from "./IdeNavigation"
import { useTabDrag } from "./IdeSplit"
import { usePresence } from "./usePresence"
import { fileExtension, isIdeHtmlPath, isIdeImagePath, isIdeMarkdownPath } from "./workspace/shared"

function FileMark({ path }: { readonly path: string }) {
  const ext = fileExtension(path)
  if (ext === "tsx" || ext === "jsx") return <Atom size={15} color="var(--blue)" />
  if (["ts", "mts", "cts", "js", "mjs", "cjs"].includes(ext)) {
    const ts = ext.endsWith("ts")
    return <span className="ide-tab-lang" style={{ color: ts ? "var(--blue)" : "var(--amber)" }}>{ts ? "TS" : "JS"}</span>
  }
  if (isIdeHtmlPath(path)) return <CodeXml size={15} color="var(--amber)" />
  if (isIdeMarkdownPath(path)) return <BookOpen size={14} color="var(--blue)" />
  if (isIdeImagePath(path)) return <Image size={14} color="var(--green)" />
  if (["css", "scss", "less"].includes(ext)) return <Palette size={14} color="var(--purple)" />
  if (["json", "jsonc", "toml", "yaml", "yml"].includes(ext)) return <Braces size={14} color="var(--amber)" />
  if (["rs", "go", "py", "java", "kt", "swift", "c", "cpp"].includes(ext)) return <FileCode2 size={14} />
  return <FileText size={14} />
}

function gitClass(entry: GitEntry | undefined): string | undefined {
  if (!entry) return
  if (entry.conflicted || entry.untracked) return "change-U"
  const code = entry.index !== "." && entry.index !== " " ? entry.index : entry.worktree
  return code === "A" || code === "D" || code === "R" ? `change-${code}` : "change-M"
}

function tabActions(key: string, count: number): MenuEntry[] {
  const split = useIde.getState().splitTabKey
  return [
    { id: "right", label: "Split Right", icon: <Columns2 size={14} />, disabled: count < 2, onSelect: () => splitIdeTab(key, "right") },
    { id: "below", label: "Split Below", icon: <Rows2 size={14} />, disabled: count < 2, onSelect: () => splitIdeTab(key, "bottom") },
    { id: "swap", label: "Swap Panes", icon: <ArrowLeftRight size={14} />, disabled: !split, onSelect: () => {
      const { activeTabKey, splitTabKey } = useIde.getState()
      if (splitTabKey) useIde.setState({ activeTabKey: splitTabKey, splitTabKey: activeTabKey })
    } },
    { id: "layout", separator: true },
    { id: "close", label: "Close Tab", hint: shortcut("mod+w"), icon: <X size={14} />, onSelect: () => closeIdeTab(key) },
    { id: "others", label: "Close Other Tabs", icon: <SquareX size={14} />, disabled: count < 2, onSelect: () => closeIdeTab(key, "others") },
    { id: "all", label: "Close All Tabs", icon: <CopyX size={14} />, onSelect: () => closeIdeTab(key, "all") },
  ]
}

interface FileTabsProps {
  readonly projectId?: string
  readonly workspaceRoot?: string
  readonly entries?: readonly GitEntry[]
  readonly children: ReactNode
}

export function IdeFileTabs({ projectId, workspaceRoot, entries, children }: FileTabsProps) {
  const tabs = useIde((state) => state.openTabs)
  const active = useIde((state) => state.activeTabKey)
  const split = useIde((state) => state.splitTabKey)
  const dragging = useTabDrag((state) => state.key)
  const [target, setTarget] = useState<{ key: string; after: boolean }>()
  useEffect(() => () => { useTabDrag.setState({ key: undefined }) }, [])
  const pins = useIde((state) => state.pinnedContextByThread)
  const agents = usePresence(projectId, undefined, workspaceRoot)
  const changes = useMemo(() => new Map(entries?.map((entry) => [entry.path, entry])), [entries])
  const strip = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)

  useEffect(() => {
    const el = strip.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      setOverflow(el.scrollWidth > el.clientWidth + 1)
      el.querySelector(".ide-tab.is-active")?.scrollIntoView({ inline: "nearest", block: "nearest" })
    })
    observer.observe(el)
    for (const tab of el.children) observer.observe(tab)
    return () => observer.disconnect()
  }, [active, tabs])

  function activate(key: string) {
    if (key !== active && useIde.getState().followAgent) {
      setIdeFollowAgent(false)
      toast("info", "Paused Follow-the-Agent.")
    }
    setActiveIdeTab(key)
  }

  return (
    <div className="ide-topbar" data-tauri-drag-region>
      <IdeNavigation />
      <div
        ref={strip}
        className="ide-tabs"
        role="tablist"
        aria-label="Open files"
        data-tauri-drag-region
        onWheel={(event) => {
          if (overflow && Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
            event.currentTarget.scrollLeft += event.deltaY
          }
        }}
      >
        {tabs.map(({ key, path, threadId, dirty }, index) => {
          const name = basename(path)
          const pinned = threadId && pins[threadId]?.some((p) => p.kind === "file" && p.path === path)
          return (
            <div
              key={key}
              className={cx("ide-tab", key === active && "is-active", key === split && "is-secondary", dragging === key && "is-dragging")}
              draggable={tabs.length > 1}
              data-insert={dragging && target?.key === key ? target.after ? "after" : "before" : undefined}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move"
                event.dataTransfer.setData("application/x-runrail-tab", key)
                useTabDrag.setState({ key })
              }}
              onDragEnd={() => { setTarget(undefined); useTabDrag.setState({ key: undefined }) }}
              onDragOver={(event) => {
                if (!dragging || dragging === key) return
                event.preventDefault()
                const rect = event.currentTarget.getBoundingClientRect()
                const after = event.clientX >= rect.left + rect.width / 2
                if (target?.key !== key || target.after !== after) setTarget({ key, after })
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setTarget(undefined)
              }}
              onDrop={(event) => {
                if (!dragging) return
                event.preventDefault()
                const rect = event.currentTarget.getBoundingClientRect()
                reorderIdeTab(dragging, key, event.clientX >= rect.left + rect.width / 2)
                setTarget(undefined)
                useTabDrag.setState({ key: undefined })
              }}
              title={path}
              onContextMenu={(event) => openContextMenu(event, nativeItems(tabActions(key, tabs.length)))}
            >
              <button
                type="button"
                role="tab"
                aria-selected={key === active}
                tabIndex={key === active ? 0 : -1}
                className="ide-tab-btn"
                onClick={() => activate(key)}
                onKeyDown={(event) => {
                  const next = event.key === "ArrowRight" ? index + 1 : event.key === "ArrowLeft" ? index - 1
                    : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : undefined
                  if (next === undefined) return
                  event.preventDefault()
                  const target = (next + tabs.length) % tabs.length
                  activate(tabs[target]!.key)
                  strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[target]?.focus()
                }}
              >
                <span className="ide-tab-icon" aria-hidden="true"><FileMark path={path} /></span>
                <span className={cx("ide-tab-label", gitClass(changes.get(path)))}>{name}</span>
                {agents.get(path)?.map((agent) => (
                  <span key={agent.key} role="img" aria-label={`${agent.title} is in this file`} title={`${agent.title} (${agent.toolName})`} className={cx("ide-presence-dot", `is-c${agent.colorIndex}`)} />
                ))}
                {dirty && <span className="ide-tab-dirty" aria-label="Unsaved changes" />}
              </button>
              {threadId !== undefined && !isSensitiveIdePath(path) && (
                <button
                  type="button"
                  className={cx("ide-tab-pin", pinned && "is-pinned")}
                  title={pinned ? `Unpin ${name} from Agent context` : `Pin ${name} to Agent context`}
                  aria-label={pinned ? `Unpin ${name}` : `Pin ${name}`}
                  onClick={() => {
                    const result = toggleIdePinnedContext(threadId, { kind: "file", label: name, path })
                    if (result === "limit") toast("info", "Pinned context limit reached (12 items).")
                  }}
                >
                  <Pin size={12} />
                </button>
              )}
              <button type="button" className="ide-tab-close" title={`Close ${name}`} aria-label={`Close ${name}`} onClick={() => closeIdeTab(key)}>
                <X size={13} />
              </button>
            </div>
          )
        })}
      </div>
      <div className="ide-topbar-actions">
        {overflow && <>
          <IconButton label="Scroll tabs left" size="sm" onClick={() => strip.current?.scrollBy({ left: -220 })}><ChevronLeft size={14} /></IconButton>
          <IconButton label="Scroll tabs right" size="sm" onClick={() => strip.current?.scrollBy({ left: 220 })}><ChevronRight size={14} /></IconButton>
        </>}
        {children}
        <Menu
          align="end"
          width={215}
          items={active ? tabActions(active, tabs.length) : []}
          trigger={({ ref, open, toggle }) => (
            <IconButton ref={ref} label="Tab actions" size="sm" aria-haspopup="menu" aria-expanded={open} active={open} disabled={!active} onClick={toggle}>
              <Ellipsis size={16} />
            </IconButton>
          )}
        />
      </div>
    </div>
  )
}

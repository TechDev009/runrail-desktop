import { Check, Ellipsis, FilePlus2, FolderInput, FolderPlus, Pencil, Trash2, X } from "lucide-react"
import { useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from "react"
import { confirmAction } from "../../app/actions"
import { openIdeFile } from "../../app/ide"
import { changeFile, type FileChange, type LocalCheckout } from "../../app/ideFiles"
import { toast } from "../../app/store"
import { getHost, toHostError } from "../../host"
import { nativeItems, openContextMenu } from "../../lib/contextMenu"
import { basename } from "../../lib/format"
import { IconButton, Menu, type MenuEntry } from "../common"

const titles = { file: "New file", folder: "New folder", rename: "Rename", move: "Move to" }
type Edit = { kind: keyof typeof titles; path: string; value: string }
const parent = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")))
const join = (dir: string, name: string) => dir ? `${dir}/${name}` : name

export function useTreeActions(target: LocalCheckout | undefined, refresh: (path?: string) => void) {
  const [edit, setEdit] = useState<Edit>()
  const [busy, setBusy] = useState(false)
  const [drop, setDrop] = useState<string>()
  const [drag, setDrag] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const enabled = target && getHost().ideChange !== undefined

  async function apply(change: FileChange) {
    if (!target || busy) return
    setBusy(true)
    try {
      await changeFile(target, change)
      setEdit(undefined)
      refresh(change.kind === "move" ? change.to : change.kind === "delete" ? undefined : change.path)
      if (change.kind === "file") openIdeFile(target, change.path)
    } catch (error) {
      toast("error", toHostError(error).message)
    } finally {
      setBusy(false)
    }
  }

  function remove(path: string, folder: boolean) {
    confirmAction({
      title: `Move ${basename(path)} to Trash?`,
      body: folder ? `This moves the folder “${path}” and all its contents to Trash.` : `This moves “${path}” to Trash.`,
      confirm: "Move to Trash", danger: true,
      onConfirm: () => void apply({ kind: "delete", path }),
    })
  }

  const begin = (kind: Edit["kind"], path = "") => {
    setEdit({ kind, path, value: kind === "rename" ? basename(path) : kind === "move" ? parent(path) : "" })
    requestAnimationFrame(() => input.current?.select())
  }

  function entries(path: string, folder: boolean): MenuEntry[] {
    const items: MenuEntry[] = []
    if (folder) {
      items.push(
        { id: "file", label: "New File", icon: <FilePlus2 size={14} />, onSelect: () => begin("file", path) },
        { id: "folder", label: "New Folder", icon: <FolderPlus size={14} />, onSelect: () => begin("folder", path) },
        { id: "sep", separator: true },
      )
    }
    items.push(
      { id: "rename", label: "Rename", hint: "F2", icon: <Pencil size={14} />, onSelect: () => begin("rename", path) },
      { id: "move", label: "Move to…", icon: <FolderInput size={14} />, onSelect: () => begin("move", path) },
      { id: "delete", label: "Move to Trash", icon: <Trash2 size={14} />, onSelect: () => remove(path, folder) },
    )
    return items
  }

  function destination(dir: string) {
    if (!drag || dir === drag || dir.startsWith(`${drag}/`) || dir === parent(drag)) return {}
    const path = drag
    return {
      "data-drop": drop === dir || undefined,
      onDragOver(event: DragEvent) {
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = "move"
        setDrop(dir)
      },
      onDragLeave() { setDrop(undefined) },
      onDrop(event: DragEvent) {
        event.preventDefault()
        event.stopPropagation()
        setDrop(undefined)
        setDrag(undefined)
        void apply({ kind: "move", path, to: join(dir, basename(path)) })
      },
    }
  }

  function row(path: string, folder: boolean) {
    if (!enabled || busy) return {}
    return {
      draggable: true,
      onDragStart(event: DragEvent) {
        event.dataTransfer.effectAllowed = "move"
        event.dataTransfer.setData("application/x-runrail-path", path)
        setDrag(path)
      },
      onDragEnd() { setDrag(undefined); setDrop(undefined) },
      onContextMenu(event: MouseEvent) { openContextMenu(event, nativeItems(entries(path, folder))) },
      onKeyDown(event: KeyboardEvent) {
        if (event.key === "F2") begin("rename", path)
        else if (event.key === "Delete") remove(path, folder)
        else return
        event.preventDefault()
      },
      ...(folder ? destination(path) : {}),
    }
  }

  function actions(path: string, folder: boolean) {
    return enabled && <Menu align="end" width={185} items={entries(path, folder)} trigger={({ ref, open, toggle }) => (
      <IconButton ref={ref} label={`Actions for ${path}`} size="sm" active={open} disabled={busy} onClick={toggle} aria-expanded={open}>
        <Ellipsis size={14} />
      </IconButton>
    )} />
  }

  const toolbar = enabled && <>
    <IconButton label="New file" size="sm" onClick={() => begin("file")} disabled={busy}><FilePlus2 size={14} /></IconButton>
    <IconButton label="New folder" size="sm" onClick={() => begin("folder")} disabled={busy}><FolderPlus size={14} /></IconButton>
  </>
  const form = edit && (
    <form className="ide-file-form" onSubmit={(event) => {
      event.preventDefault()
      const { path, kind } = edit
      const value = edit.value.trim()
      if (kind === "move") void apply({ kind, path, to: join(value, basename(path)) })
      else if (kind === "rename") void apply({ kind: "move", path, to: join(parent(path), value) })
      else void apply({ kind, path: join(path, value) })
    }}>
      <label htmlFor="ide-filename">{titles[edit.kind]} {edit.path && <span title={edit.path}>{edit.path}</span>}</label>
      <div>
        <input id="ide-filename" ref={input} autoFocus value={edit.value} spellCheck={false} disabled={busy}
          placeholder={edit.kind === "move" ? "Folder path (blank for root)" : "Name"}
          onChange={(event) => setEdit({ ...edit, value: event.target.value })}
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); setEdit(undefined) } }} />
        <IconButton label="Apply" onClick={() => input.current?.form?.requestSubmit()} size="sm" disabled={busy || (edit.kind !== "move" && !edit.value.trim())}><Check size={14} /></IconButton>
        <IconButton label="Cancel" size="sm" disabled={busy} onClick={() => setEdit(undefined)}><X size={14} /></IconButton>
      </div>
    </form>
  )
  const rootDrop = drag && parent(drag) && <div className="ide-root-drop" {...destination("")}>Move to project root</div>
  return { row, actions, toolbar, form, rootDrop }
}

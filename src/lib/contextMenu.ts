import type { MouseEvent } from "react"

/**
 * A right-click menu drawn by the system, as native Mac apps have, built from the same entries as
 * a row's "…" menu. In a plain browser preview the browser's own menu shows instead.
 */

export interface ContextEntry {
  readonly id: string
  readonly label: string
  readonly checked?: boolean
  readonly danger?: boolean
  readonly disabled?: boolean
  readonly onSelect: () => void
}

export type ContextItem = ContextEntry | { readonly separator: true; readonly id: string }

export function inTauri(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window
}

/** Only entries with a plain-text label can be drawn by the system; a separator never leads or trails. */
export function nativeItems(entries: readonly { readonly id: string; readonly label?: unknown; readonly separator?: true; readonly checked?: boolean; readonly danger?: boolean; readonly disabled?: boolean; readonly onSelect?: () => void }[]): ContextItem[] {
  const items: ContextItem[] = []
  for (const entry of entries) {
    if (entry.separator === true) {
      if (items.length > 0 && !("separator" in items[items.length - 1]!)) items.push({ separator: true, id: entry.id })
      continue
    }
    if (typeof entry.label !== "string" || entry.onSelect === undefined) continue
    items.push({
      id: entry.id,
      label: entry.label,
      onSelect: entry.onSelect,
      ...(entry.checked !== undefined ? { checked: entry.checked } : {}),
      ...(entry.danger === true ? { danger: true } : {}),
      ...(entry.disabled === true ? { disabled: true } : {}),
    })
  }
  while (items.length > 0 && "separator" in items[items.length - 1]!) items.pop()
  return items
}

export function openNativeMenu(items: readonly ContextItem[], at?: { readonly x: number; readonly y: number }): boolean {
  if (!inTauri() || items.length === 0) return false
  void (async () => {
    const [{ CheckMenuItem, Menu, MenuItem, PredefinedMenuItem }, { LogicalPosition }] = await Promise.all([
      import("@tauri-apps/api/menu"),
      import("@tauri-apps/api/dpi"),
    ])
    const built = await Promise.all(
      items.map((item) => {
        if ("separator" in item) return PredefinedMenuItem.new({ item: "Separator" })
        if (item.checked !== undefined) {
          return CheckMenuItem.new({ id: item.id, text: item.label, checked: item.checked, enabled: item.disabled !== true, action: () => item.onSelect() })
        }
        return MenuItem.new({ id: item.id, text: item.label, enabled: item.disabled !== true, action: () => item.onSelect() })
      }),
    )
    const menu = await Menu.new({ items: built })
    await menu.popup(at === undefined ? undefined : new LogicalPosition(at.x, at.y))
  })().catch(() => undefined)
  return true
}

export function openContextMenu(event: MouseEvent, items: readonly ContextItem[]): void {
  if (!openNativeMenu(items)) return
  event.preventDefault()
}

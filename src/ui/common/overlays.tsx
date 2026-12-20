import { Check, X } from "lucide-react"
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from "react"
import { createPortal } from "react-dom"
import { create } from "zustand"
import { inTauri, nativeItems, openNativeMenu } from "../../lib/contextMenu"
import { cx, IconButton } from "./primitives"

export function useOutside(ref: RefObject<HTMLElement | null>, onOutside: () => void, active: boolean): void {
  useEffect(() => {
    if (!active) return
    const handle = (event: MouseEvent): void => {
      if (ref.current !== null && !ref.current.contains(event.target as Node)) onOutside()
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation()
        onOutside()
      }
    }
    document.addEventListener("mousedown", handle)
    document.addEventListener("keydown", key, true)
    return () => {
      document.removeEventListener("mousedown", handle)
      document.removeEventListener("keydown", key, true)
    }
  }, [ref, onOutside, active])
}

/**
 * Menus, popovers, and dialogs on screen. A browser preview is a native view drawn above the page,
 * so it hides while one of these overlaps it.
 */
export const useOverlays = create<readonly HTMLElement[]>()(() => [])

/** A ref for an overlay's element that also lists it in `useOverlays` while it is mounted. */
export function useOverlayRef(ref: RefObject<HTMLDivElement | null>): (node: HTMLDivElement | null) => void {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (element === null) return
    useOverlays.setState((list) => [...list, element], true)
    return () => useOverlays.setState((list) => list.filter((item) => item !== element), true)
  }, [element])
  return useCallback(
    (node: HTMLDivElement | null) => {
      ref.current = node
      setElement(node)
    },
    [ref],
  )
}

export interface MenuItem {
  readonly id: string
  readonly label: ReactNode
  readonly icon?: ReactNode
  readonly hint?: ReactNode
  readonly checked?: boolean
  readonly danger?: boolean
  readonly disabled?: boolean
  readonly description?: ReactNode
  readonly onSelect: () => void
}

export type MenuEntry = MenuItem | { readonly separator: true; readonly id: string } | { readonly heading: string; readonly id: string }

type Side = "bottom" | "top"
export interface Placement {
  readonly top: number
  readonly left: number
  readonly maxHeight: number
  readonly side: Side
}
/** Below this much room a panel opens on the other side of its anchor, if that side has more. */
const CRAMPED = 240

export function place(rect: { readonly top: number; readonly bottom: number }, side: Side, room = CRAMPED): Omit<Placement, "left"> {
  const above = rect.top - 16
  const below = window.innerHeight - rect.bottom - 16
  const [preferred, other] = side === "top" ? [above, below] : [below, above]
  const actual: Side = preferred < room && other > preferred ? (side === "top" ? "bottom" : "top") : side
  return actual === "top" ? { top: rect.top - 6, maxHeight: above, side: actual } : { top: rect.bottom + 6, maxHeight: below, side: actual }
}

function canUseNativeMenu(items: readonly MenuEntry[]): boolean {
  if (!inTauri() || items.length === 0) return false
  let actionable = 0
  for (const item of items) {
    if ("separator" in item) continue
    if ("heading" in item) return false
    if (typeof item.label !== "string" || item.description !== undefined || item.hint !== undefined) return false
    actionable += 1
  }
  return actionable > 0
}

/** A popover menu anchored to a trigger; in Tauri plain-text menus open a native system menu. */
export function Menu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  width,
  className,
}: {
  readonly trigger: (props: { readonly open: boolean; readonly toggle: () => void; readonly ref: RefObject<HTMLButtonElement | null> }) => ReactNode
  readonly items: readonly MenuEntry[]
  readonly align?: "start" | "end"
  readonly side?: "bottom" | "top"
  readonly width?: number
  readonly className?: string
}) {
  const [open, setOpen] = useState(false)
  const [focus, setFocus] = useState(0)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  const attach = useOverlayRef(panel)
  const [position, setPosition] = useState<Placement | undefined>()
  const selectable = items.filter((item): item is MenuItem => "onSelect" in item && item.disabled !== true)

  // Focus goes back to the trigger before the item runs, so whatever the item opens can hand it back there.
  const select = (item: MenuItem): void => {
    setOpen(false)
    anchor.current?.focus()
    item.onSelect()
  }

  useLayoutEffect(() => {
    if (!open || anchor.current === null) return
    const rect = anchor.current.getBoundingClientRect()
    const menuWidth = width ?? 240
    const left = align === "end" ? Math.max(8, rect.right - menuWidth) : Math.min(rect.left, window.innerWidth - menuWidth - 8)
    setPosition({ left, ...place(rect, side) })
    const checked = selectable.findIndex((item) => item.checked === true)
    setFocus(checked < 0 ? 0 : checked)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  useEffect(() => {
    if (!open) return
    const handle = (event: MouseEvent): void => {
      const target = event.target as Node
      if (panel.current?.contains(target) === true || anchor.current?.contains(target) === true) return
      setOpen(false)
    }
    document.addEventListener("mousedown", handle)
    return () => document.removeEventListener("mousedown", handle)
  }, [open])

  useEffect(() => {
    if (open) panel.current?.focus()
  }, [open, position])

  const onKey = (event: ReactKeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      anchor.current?.focus()
    } else if (event.key === "ArrowDown") {
      event.preventDefault()
      setFocus((value) => (value + 1) % Math.max(1, selectable.length))
    } else if (event.key === "ArrowUp") {
      event.preventDefault()
      setFocus((value) => (value - 1 + selectable.length) % Math.max(1, selectable.length))
    } else if (event.key === "Enter") {
      event.preventDefault()
      const item = selectable[focus]
      if (item !== undefined) select(item)
    }
  }

  const toggle = (): void => {
    if (canUseNativeMenu(items)) {
      const rect = anchor.current?.getBoundingClientRect()
      const at = rect === undefined ? undefined : { x: rect.left, y: side === "top" ? rect.top - 4 : rect.bottom + 4 }
      openNativeMenu(nativeItems(items), at)
      return
    }
    setOpen((value) => !value)
  }

  return (
    <>
      {trigger({ open, toggle, ref: anchor })}
      {open &&
        position !== undefined &&
        createPortal(
          <div
            ref={attach}
            className={cx("menu", position.side === "top" && "menu-top", className)}
            role="menu"
            tabIndex={-1}
            onKeyDown={onKey}
            style={{ top: position.top, left: position.left, width: width ?? 240, maxHeight: Math.max(160, position.maxHeight) }}
          >
            {items.map((item) => {
              if ("separator" in item) return <div key={item.id} className="menu-sep" role="separator" />
              if ("heading" in item)
                return (
                  <div key={item.id} className="menu-heading">
                    {item.heading}
                  </div>
                )
              const index = selectable.indexOf(item)
              return (
                <button
                  key={item.id}
                  type="button"
                  role="menuitem"
                  className={cx("menu-item", index === focus && "is-focus", item.danger === true && "is-danger")}
                  disabled={item.disabled}
                  onMouseEnter={() => index >= 0 && setFocus(index)}
                  onClick={() => select(item)}
                >
                  <span className="menu-icon">{item.icon ?? (item.checked === true ? <Check size={14} /> : undefined)}</span>
                  <span className="menu-text">
                    <span className="menu-label">{item.label}</span>
                    {item.description !== undefined && <span className="menu-desc">{item.description}</span>}
                  </span>
                  {item.hint !== undefined && <span className="menu-hint">{item.hint}</span>}
                  {item.icon !== undefined && item.checked === true && <Check size={14} className="menu-check" />}
                </button>
              )
            })}
          </div>,
          document.body,
        )}
    </>
  )
}

/** An anchored panel with arbitrary content (pickers, forms). Closes on outside click or Escape. */
export function Popover({
  trigger,
  children,
  align = "start",
  side = "bottom",
  width = 280,
  room,
  className,
  takeFocus = true,
}: {
  readonly trigger: (props: { readonly open: boolean; readonly toggle: () => void; readonly close: () => void; readonly ref: RefObject<HTMLButtonElement | null> }) => ReactNode
  readonly children: (close: () => void) => ReactNode
  /** `center` sits the panel over the middle of its trigger. */
  readonly align?: "start" | "end" | "center"
  readonly side?: "bottom" | "top"
  readonly width?: number
  /** The height the content wants. With less than this on its side, the panel opens on the side with more. */
  readonly room?: number
  readonly className?: string
  /** Off for a panel opened by hovering, which must not move the keyboard out of where it is. */
  readonly takeFocus?: boolean
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLButtonElement | null>(null)
  const panel = useRef<HTMLDivElement | null>(null)
  const attach = useOverlayRef(panel)
  const [position, setPosition] = useState<Placement | undefined>()
  const close = useCallback(() => {
    // A choice made from the keyboard hands focus back to the button that opened the panel.
    if (panel.current?.contains(document.activeElement) === true) anchor.current?.focus()
    setOpen(false)
  }, [])
  useLayoutEffect(() => {
    if (!open || anchor.current === null) return
    const rect = anchor.current.getBoundingClientRect()
    const start = align === "end" ? rect.right - width : align === "center" ? (rect.left + rect.right - width) / 2 : rect.left
    const left = Math.max(8, Math.min(start, window.innerWidth - width - 8))
    setPosition({ left, ...place(rect, side, room) })
  }, [open, align, side, width, room])
  useEffect(() => {
    if (!open) return
    const handle = (event: MouseEvent): void => {
      const target = event.target as Node
      if (panel.current?.contains(target) === true || anchor.current?.contains(target) === true) return
      if ((target as Element).closest?.(".menu") !== null && (target as Element).closest?.(".menu") !== undefined) return
      setOpen(false)
    }
    const key = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.stopPropagation()
        setOpen(false)
        anchor.current?.focus()
      }
    }
    document.addEventListener("mousedown", handle)
    document.addEventListener("keydown", key, true)
    return () => {
      document.removeEventListener("mousedown", handle)
      document.removeEventListener("keydown", key, true)
    }
  }, [open])
  const placed = position !== undefined
  // Focus moves into the panel once it is on screen, so it can be used without a pointer.
  useEffect(() => {
    if (!open || !placed || !takeFocus) return
    const node = panel.current
    ;(node?.querySelector<HTMLElement>("[data-autofocus]") ?? node)?.focus()
  }, [open, placed, takeFocus])
  return (
    <>
      {trigger({ open, toggle: () => setOpen((value) => !value), close, ref: anchor })}
      {open &&
        position !== undefined &&
        createPortal(
          <div
            ref={attach}
            tabIndex={-1}
            className={cx("popover", position.side === "top" && "menu-top", className)}
            style={{ top: position.top, left: position.left, width, maxHeight: Math.max(180, position.maxHeight) }}
          >
            {children(close)}
          </div>,
          document.body,
        )}
    </>
  )
}

const openModals: symbol[] = []
const modalPanels = new Map<symbol, HTMLElement>()

const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex='-1'])"

/**
 * Keeps Tab inside the dialog. Focus that fell out of it (the focused control was removed by a step
 * change) comes back to the first control of the body; a menu the dialog opened keeps its own keys.
 */
function trapTab(event: KeyboardEvent, panel: HTMLElement): void {
  const active = document.activeElement
  if (active instanceof Element && active.closest(".menu, .popover") !== null) return
  const all = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((node) => node.getClientRects().length > 0)
  const first = all[0]
  const last = all[all.length - 1]
  if (first === undefined || last === undefined) return
  let target: HTMLElement | undefined
  if (active === null || !panel.contains(active)) target = all.find((node) => !node.classList.contains("modal-close")) ?? first
  else if (event.shiftKey && active === first) target = last
  else if (!event.shiftKey && active === last) target = first
  if (target === undefined) return
  event.preventDefault()
  target.focus()
}

export function Modal({
  title,
  onClose,
  children,
  footer,
  width = 560,
  className,
  dismissible = true,
}: {
  readonly title: ReactNode
  readonly onClose: () => void
  readonly children: ReactNode
  readonly footer?: ReactNode
  readonly width?: number
  readonly className?: string
  readonly dismissible?: boolean
}) {
  const panel = useRef<HTMLDivElement | null>(null)
  const backdrop = useRef<HTMLDivElement | null>(null)
  const attach = useOverlayRef(backdrop)
  // Callers pass a fresh function each render; reading it through a ref keeps focus where the person put it.
  const close = useRef(onClose)
  const canDismiss = useRef(dismissible)
  useEffect(() => {
    close.current = onClose
    canDismiss.current = dismissible
  })
  useEffect(() => {
    const id = Symbol("modal")
    openModals.push(id)
    if (panel.current !== null) modalPanels.set(id, panel.current)
    const previous = document.activeElement as HTMLElement | null
    // React never renders an `autofocus` attribute, so a dialog marks its preferred control itself.
    const first = panel.current?.querySelector<HTMLElement>("[data-autofocus]") ?? panel.current?.querySelector<HTMLElement>("input, textarea, select, button:not(.modal-close)")
    first?.focus()
    const key = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || openModals[openModals.length - 1] !== id) return
      if (event.key === "Tab" && panel.current !== null) return trapTab(event, panel.current)
      if (event.key !== "Escape") return
      event.preventDefault()
      event.stopPropagation()
      if (canDismiss.current) close.current()
    }
    document.addEventListener("keydown", key)
    return () => {
      document.removeEventListener("keydown", key)
      const index = openModals.indexOf(id)
      if (index >= 0) openModals.splice(index, 1)
      modalPanels.delete(id)
      if (previous !== null && previous !== document.body && previous.isConnected) return previous.focus()
      // The control that opened this dialog is gone (its list changed): the dialog underneath takes focus back.
      const under = openModals[openModals.length - 1]
      const beneath = under === undefined ? undefined : modalPanels.get(under)
      Array.from(beneath?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])
        .find((node) => !node.classList.contains("modal-close") && node.getClientRects().length > 0)
        ?.focus()
    }
  }, [])
  return createPortal(
    <div ref={attach} className="modal-backdrop" onMouseDown={(event) => event.target === event.currentTarget && canDismiss.current && close.current()}>
      <div ref={panel} className={cx("modal", className)} role="dialog" aria-modal aria-label={typeof title === "string" ? title : undefined} style={{ width }}>
        <div className="modal-head">
          <div className="modal-title">{title}</div>
          {dismissible && (
            <IconButton label="Close" size="sm" className="modal-close" onClick={onClose}>
              <X size={16} />
            </IconButton>
          )}
        </div>
        <div className="modal-body">{children}</div>
        {footer !== undefined && <div className="modal-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}


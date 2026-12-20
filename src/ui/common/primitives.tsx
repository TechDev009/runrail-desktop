import { Check, CircleAlert, CircleCheck, CircleX, Pause } from "lucide-react"
import { useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react"
import type { ThreadStatus } from "../../app/persist"
import { shortcut } from "../../lib/format"

export function cx(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ")
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly ref?: Ref<HTMLButtonElement>
  readonly variant?: "primary" | "secondary" | "danger"
  readonly size?: "sm" | "md"
  readonly loading?: boolean
  readonly icon?: ReactNode
  readonly kbd?: string
}

export function Button({ variant = "secondary", size = "md", loading, icon, kbd, children, className, disabled, ...rest }: ButtonProps) {
  return (
    <button {...rest} type={rest.type ?? "button"} className={cx("btn", `btn-${variant}`, `btn-${size}`, className)} disabled={disabled === true || loading === true} aria-busy={loading === true}>
      {loading === true ? <Spinner size={14} /> : icon}
      {children !== undefined && <span className="btn-label">{children}</span>}
      {kbd !== undefined && <Kbd keys={kbd} />}
    </button>
  )
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly ref?: Ref<HTMLButtonElement>
  readonly label: string
  readonly active?: boolean
  readonly size?: "sm" | "md"
  readonly kbd?: string
}

export function IconButton({ label, active, size = "md", kbd, className, children, ...rest }: IconButtonProps) {
  return (
    <button
      {...rest}
      type="button"
      className={cx("icon-btn", `icon-btn-${size}`, active === true && "is-active", className)}
      aria-label={label}
      aria-pressed={active}
      title={kbd === undefined ? label : `${label}  ${shortcut(kbd)}`}
    >
      {children}
    </button>
  )
}

export function Kbd({ keys, className }: { readonly keys: string; readonly className?: string }) {
  return <kbd className={cx("kbd", className)}>{shortcut(keys)}</kbd>
}

/** Calm Micro-Rail Glide loader: a bounded horizontal track with a soft accent pulse, sized to align with Lucide icons. */
export function Spinner({ size = 14, className, label }: { readonly size?: number; readonly className?: string; readonly label?: string }) {
  return (
    <span
      className={cx("rail-loader", className)}
      style={{ width: size, height: size }}
      role={label === undefined ? undefined : "img"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    >
      <span className="rail-loader-track">
        <span className="rail-loader-pulse" />
      </span>
    </span>
  )
}

const STATUS_LABEL: Record<ThreadStatus, string> = {
  idle: "Idle",
  running: "Working",
  waiting: "Needs approval",
  completed: "Done",
  failed: "Failed",
  stopped: "Stopped",
}

export function statusLabel(status: ThreadStatus): string {
  return STATUS_LABEL[status]
}

/** Status as icon + color + accessible text; color is never the only signal. */
export function StatusIcon({ status, size = 14 }: { readonly status: ThreadStatus; readonly size?: number }) {
  const label = STATUS_LABEL[status]
  switch (status) {
    case "running":
      return <Spinner size={size} className="status-running" label={label} />
    case "waiting":
      return <CircleAlert size={size} className="status-waiting" aria-label={label} />
    case "completed":
      return <CircleCheck size={size} className="status-completed" aria-label={label} />
    case "failed":
      return <CircleX size={size} className="status-failed" aria-label={label} />
    case "stopped":
      return <Pause size={size} className="status-stopped" aria-label={label} />
    default:
      return null
  }
}

const PROJECT_TONES = 5

/** Deterministic 0–4 palette tone for a project id so badges match across views. */
export function projectTone(id: string): number {
  let sum = 0
  for (const char of id) sum = (sum * 31 + char.charCodeAt(0)) % 997
  return sum % PROJECT_TONES
}

/** Tinted monogram tile identifying a project across the sidebar, palette, settings, and Today view. */
export function ProjectBadge({
  id,
  name,
  size = "sm",
  className,
}: {
  readonly id: string
  readonly name: string
  readonly size?: "sm" | "md" | "lg"
  readonly className?: string
}) {
  const initial = name.trim().slice(0, 1).toUpperCase() || "?"
  return (
    <span className={cx("project-badge", `is-${size}`, `tone-${String(projectTone(id))}`, className)} aria-hidden="true">
      {initial}
    </span>
  )
}

/** `art` is drawn in place of the icon, without its box. */
export function EmptyState({ icon, art, title, children, actions }: { readonly icon?: ReactNode; readonly art?: ReactNode; readonly title: string; readonly children?: ReactNode; readonly actions?: ReactNode }) {
  return (
    <div className="empty">
      {art ?? (icon !== undefined && <div className="empty-icon">{icon}</div>)}
      <div className="empty-title">{title}</div>
      {children !== undefined && <div className="empty-body">{children}</div>}
      {actions !== undefined && <div className="empty-actions">{actions}</div>}
    </div>
  )
}

export function Toggle({ checked, onChange, label, disabled }: { readonly checked: boolean; readonly onChange: (value: boolean) => void; readonly label: string; readonly disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={cx("toggle", checked && "is-on")} disabled={disabled} onClick={() => onChange(!checked)}>
      <span className="toggle-knob" />
    </button>
  )
}

export function CopyButton({ text, label = "Copy" }: { readonly text: string; readonly label?: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <IconButton
      label={copied ? "Copied" : label}
      size="sm"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true)
          setTimeout(() => setCopied(false), 1_400)
        })
      }}
    >
      {copied ? <Check size={14} /> : <CopyIcon />}
    </IconButton>
  )
}

function CopyIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  )
}

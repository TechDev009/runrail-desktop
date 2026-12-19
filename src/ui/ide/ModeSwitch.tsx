import { Code2, MessageSquare } from "lucide-react"
import { enterIdeMode, exitIdeMode } from "../../app/ide"
import { useApp } from "../../app/store"
import { shortcut } from "../../lib/format"
import { cx } from "../common"

/**
 * Compact [Harness | IDE] titlebar switcher.
 *
 * Lives in `.sidebar-top` (between the macOS traffic lights and the collapse button) so switching
 * costs zero vertical height, and also in `.sidebar-reveal` when the sidebar is collapsed.
 * Collapses to icon-only when `compact` is true (e.g. sidebar dragged near its 200px minimum).
 */
export function ModeSwitch({ compact = false }: { readonly compact?: boolean }) {
  const mode = useApp((state) => state.layout.workspaceMode ?? "harness")
  const hint = shortcut("mod+e")

  return (
    <div
      className={cx("segmented", "segmented-sm", "mode-switch", compact && "is-icons")}
      role="tablist"
      aria-label="Workspace mode"
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === "harness"}
        className={cx("segment", mode === "harness" && "is-active")}
        title={`Harness (${hint})`}
        onClick={exitIdeMode}
      >
        <MessageSquare size={13} aria-hidden />
        {!compact && <span>Harness</span>}
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === "ide"}
        className={cx("segment", mode === "ide" && "is-active")}
        title={`IDE (${hint})`}
        onClick={() => enterIdeMode()}
      >
        <Code2 size={13} aria-hidden />
        {!compact && <span>IDE</span>}
      </button>
    </div>
  )
}

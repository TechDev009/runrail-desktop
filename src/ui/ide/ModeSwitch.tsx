import { Code2, MessageSquare } from "lucide-react"
import { enterIdeMode, exitIdeMode } from "../../app/ide"
import { useApp } from "../../app/store"
import { shortcut } from "../../lib/format"
import { cx } from "../common"

/**
 * Icon-only [Agent | IDE] titlebar switcher.
 *
 * Lives in `.sidebar-top` (between the macOS traffic lights and the collapse button) so switching
 * costs zero vertical height, and also in `.sidebar-reveal` when the sidebar is collapsed.
 * Looks identical in both modes, with labels shown on hover.
 */
export function ModeSwitch() {
  const mode = useApp((state) => state.layout.workspaceMode ?? "harness")
  const hint = shortcut("mod+e")

  return (
    <div
      className={cx("segmented", "segmented-sm", "mode-switch", "is-icons")}
      role="tablist"
      aria-label="Workspace mode"
    >
      <button
        type="button"
        role="tab"
        aria-selected={mode === "harness"}
        aria-label={`Agent (${hint})`}
        className={cx("segment", mode === "harness" && "is-active")}
        title={`Agent (${hint})`}
        onClick={exitIdeMode}
      >
        <MessageSquare size={13} aria-hidden />
      </button>
      <button
        type="button"
        role="tab"
        aria-selected={mode === "ide"}
        aria-label={`IDE (${hint})`}
        className={cx("segment", mode === "ide" && "is-active")}
        title={`IDE (${hint})`}
        onClick={() => enterIdeMode()}
      >
        <Code2 size={13} aria-hidden />
      </button>
    </div>
  )
}

import { ArrowLeft, ArrowRight, Clock3, FileText } from "lucide-react"
import { useEffect } from "react"
import { openIdeFile, setIdeFollowAgent, useIde } from "../../app/ide"
import { openRecent, useSession, visitHistory } from "../../app/ideSessions"
import { get } from "../../app/store"
import { basename, isMac } from "../../lib/format"
import { IconButton, Menu } from "../common"

function navigate(direction: "back" | "forward") {
  setIdeFollowAgent(false)
  visitHistory(direction, openIdeFile)
}

export function IdeNavigation() {
  const { canBack, canForward, recent } = useSession()
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.defaultPrevented || !event.altKey || event.metaKey !== isMac || event.ctrlKey || event.shiftKey) return
      const direction = event.key === "ArrowLeft" ? "back" : event.key === "ArrowRight" ? "forward" : undefined
      if (!direction || get().dialog || get().settings || get().palette || useIde.getState().quickOpen) return
      if (event.target instanceof Element && !event.target.closest(".ide-editor-column, .ide-topbar") && event.target !== document.body) return
      event.preventDefault()
      navigate(direction)
    }
    window.addEventListener("keydown", key, true)
    return () => window.removeEventListener("keydown", key, true)
  }, [])
  return <div className="ide-history">
    <IconButton label="Go back" size="sm" kbd={isMac ? "mod+alt+←" : "alt+←"} disabled={!canBack} onClick={() => navigate("back")}><ArrowLeft size={15} /></IconButton>
    <IconButton label="Go forward" size="sm" kbd={isMac ? "mod+alt+→" : "alt+→"} disabled={!canForward} onClick={() => navigate("forward")}><ArrowRight size={15} /></IconButton>
    <Menu align="start" width={330} items={recent.map((path) => ({
      id: path, label: basename(path), description: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "Project root", icon: <FileText size={14} />,
      onSelect: () => { setIdeFollowAgent(false); openRecent(path, openIdeFile) },
    }))} trigger={({ ref, open, toggle }) => (
      <IconButton ref={ref} size="sm" label="Recent files" aria-haspopup="menu" aria-expanded={open} active={open} disabled={!recent.length} onClick={toggle}>
        <Clock3 size={14} />
      </IconButton>
    )} />
  </div>
}

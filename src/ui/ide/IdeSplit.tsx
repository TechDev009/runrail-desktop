import { useState, type DragEvent, type ReactNode } from "react"
import { create } from "zustand"
import { splitIdeTab } from "../../app/ide"
import { configureSplit, useSession } from "../../app/ideSessions"

type Edge = Parameters<typeof splitIdeTab>[1]
export const useTabDrag = create<{ key?: string }>(() => ({}))

export function TabDropSurface() {
  const key = useTabDrag((state) => state.key)
  const [edge, setEdge] = useState<Edge>()
  if (!key) return null

  function nearest(event: DragEvent): Edge {
    const rect = event.currentTarget.getBoundingClientRect()
    const x = (event.clientX - rect.left) / rect.width
    const y = (event.clientY - rect.top) / rect.height
    if (Math.abs(x - .5) > Math.abs(y - .5)) return x < .5 ? "left" : "right"
    return y < .5 ? "top" : "bottom"
  }

  return <div className="ide-drop-surface" aria-hidden onDragOver={(event) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    setEdge(nearest(event))
  }} onDragLeave={() => setEdge(undefined)} onDrop={(event) => {
    event.preventDefault()
    splitIdeTab(key, nearest(event))
    useTabDrag.setState({ key: undefined })
    setEdge(undefined)
  }}>
    {edge && <div data-edge={edge}><span>Split {edge}</span></div>}
  </div>
}

export function IdeSplit({ children }: { children: [ReactNode, ReactNode] }) {
  const { axis, ratio } = useSession()
  const stacked = axis === "rows"
  return <div className="ide-editor-split" data-axis={axis}>
    <div className="ide-editor-pane" style={{ flex: ratio }}>{children[0]}</div>
    <div className="ide-split-divider" role="separator" aria-label="Resize editors" tabIndex={0}
      aria-orientation={stacked ? "horizontal" : "vertical"} aria-valuenow={Math.round(ratio)} aria-valuemin={20} aria-valuemax={80}
      onDoubleClick={() => configureSplit({ ratio: 50 })}
      onKeyDown={(event) => {
        const less = event.key === (stacked ? "ArrowUp" : "ArrowLeft")
        const more = event.key === (stacked ? "ArrowDown" : "ArrowRight")
        if (less || more) {
          event.preventDefault()
          configureSplit({ ratio: ratio + (less ? -5 : 5) })
        }
      }}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
        const rect = event.currentTarget.parentElement?.getBoundingClientRect()
        if (!rect || !rect.height || !rect.width) return
        const fraction = stacked ? (event.clientY - rect.top) / rect.height : (event.clientX - rect.left) / rect.width
        configureSplit({ ratio: fraction * 100 })
      }} />
    <div className="ide-editor-pane" style={{ flex: 100 - ratio }}>{children[1]}</div>
  </div>
}

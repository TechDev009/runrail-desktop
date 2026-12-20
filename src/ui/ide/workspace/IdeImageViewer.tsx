import { Code2, Image as ImageIcon, Maximize2, Minus, Plus, X } from "lucide-react"
import { useEffect, useState } from "react"
import { getHost, toHostError } from "../../../host"
import { basename } from "../../../lib/format"
import { Button, cx, IconButton, Spinner } from "../../common"
import { IdeUnopenable } from "./IdeUnopenable"

interface LoadedImage {
  readonly dataUrl?: string
  readonly mime?: string
  readonly bytes?: number
  readonly error?: string
  readonly loading: boolean
}

function formatImageSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4] as const

export function IdeImageViewer({
  path,
  workspaceRoot,
  onViewSource,
  onCloseSplit,
}: {
  readonly path: string
  readonly workspaceRoot?: string
  readonly onViewSource?: () => void
  readonly onCloseSplit?: () => void
}) {
  const [state, setState] = useState<LoadedImage>({ loading: true })
  const [dimensions, setDimensions] = useState<{ readonly w: number; readonly h: number } | null>(null)
  const [zoom, setZoom] = useState<number | "fit">("fit")

  useEffect(() => {
    setDimensions(null)
    setZoom("fit")
    if (workspaceRoot === undefined) {
      setState({ loading: false, error: "Image preview requires a local workspace folder." })
      return
    }
    const readImage = getHost().workspaceReadImage
    if (readImage === undefined) {
      setState({ loading: false, error: "Image preview is unavailable in this host." })
      return
    }
    let live = true
    setState({ loading: true })
    void readImage(workspaceRoot, path)
      .then((res) => {
        if (!live) return
        setState({ loading: false, dataUrl: res.dataUrl, mime: res.mime, bytes: res.bytes })
      })
      .catch((error) => {
        if (!live) return
        setState({ loading: false, error: toHostError(error).message })
      })
    return () => {
      live = false
    }
  }, [workspaceRoot, path])

  const stepZoom = (dir: -1 | 1): void => {
    const current = zoom === "fit" ? 1 : zoom
    if (dir === 1) {
      const next = ZOOM_STEPS.find((s) => s > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
      setZoom(next)
    } else {
      const prev = [...ZOOM_STEPS].reverse().find((s) => s < current - 0.001) ?? ZOOM_STEPS[0]
      setZoom(prev)
    }
  }

  return (
    <div className="ide-buffer">
      <div className="ide-buffer-bar">
        <div className="ide-image-meta">
          <ImageIcon size={13} className="ide-bc-icon" />
          <span className="ide-image-name" title={path}>{basename(path)}</span>
          {dimensions !== null && (
            <span className="ide-image-chip">
              {dimensions.w} × {dimensions.h}
            </span>
          )}
          {state.bytes !== undefined && (
            <span className="ide-image-chip">{formatImageSize(state.bytes)}</span>
          )}
          {state.mime !== undefined && (
            <span className="ide-image-chip">{state.mime.replace("image/", "").toUpperCase()}</span>
          )}
        </div>
        <div className="pane-toolbar-spacer" />
        <div className="ide-image-controls">
          <IconButton label="Zoom out" size="sm" disabled={state.dataUrl === undefined} onClick={() => stepZoom(-1)}>
            <Minus size={13} />
          </IconButton>
          <button
            type="button"
            className={cx("ide-sb-btn", "ide-image-zoom-btn", zoom === "fit" && "is-active")}
            title={zoom === "fit" ? "Showing fit-to-pane (click for 100%)" : "Reset to fit-to-pane"}
            disabled={state.dataUrl === undefined}
            onClick={() => setZoom((z) => (z === "fit" ? 1 : "fit"))}
          >
            {zoom === "fit" ? "Fit" : `${Math.round(zoom * 100)}%`}
          </button>
          <IconButton label="Zoom in" size="sm" disabled={state.dataUrl === undefined} onClick={() => stepZoom(1)}>
            <Plus size={13} />
          </IconButton>
          <IconButton label="Actual size (100%)" size="sm" active={zoom === 1} disabled={state.dataUrl === undefined} onClick={() => setZoom(1)}>
            <Maximize2 size={12} />
          </IconButton>
          {onViewSource !== undefined && (
            <Button size="sm" onClick={onViewSource}>
              <Code2 size={12} /> Source
            </Button>
          )}
        </div>
        {onCloseSplit !== undefined && (
          <IconButton label="Close split pane" size="sm" onClick={onCloseSplit}>
            <X size={13} />
          </IconButton>
        )}
      </div>

      {state.loading ? (
        <div className="pane-loading">
          <Spinner size={14} /> Opening {basename(path)}…
        </div>
      ) : state.error !== undefined || state.dataUrl === undefined ? (
        <IdeUnopenable
          path={path}
          {...(workspaceRoot === undefined ? {} : { workspaceRoot })}
          icon={<ImageIcon size={20} />}
          {...(onViewSource === undefined ? {} : { onViewSource })}
        />
      ) : (
        <div className={cx("ide-image-stage", zoom === "fit" && "is-fit")}>
          <img
            className="ide-image-preview"
            src={state.dataUrl}
            alt={basename(path)}
            draggable={false}
            style={
              zoom === "fit" || dimensions === null
                ? undefined
                : { width: Math.round(dimensions.w * zoom), height: Math.round(dimensions.h * zoom) }
            }
            onLoad={(event) => {
              const img = event.currentTarget
              if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                setDimensions({ w: img.naturalWidth, h: img.naturalHeight })
              }
            }}
            onError={() => {
              setState({ loading: false, error: `Could not render ${basename(path)}. This format may not be supported by the system webview.` })
            }}
          />
        </div>
      )}
    </div>
  )
}

import { PencilLine, X } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { openIdeFile, sanitizeRenameIdentifier } from "../../app/ide"
import { getHost, toHostError } from "../../host"
import type { FcgLspRenamePreview } from "../../host/types"
import { Button, IconButton, Spinner } from "../common"
import { sanitizeLspText } from "../inspector/codeEditor"

export interface RenameTarget {
  readonly path: string
  readonly line: number
  readonly col: number
  readonly symbol: string
}

/**
 * Safe FCG LSP Rename Preview bar (triggered via F2 or toolbar).
 * Previews exact cross-file diffs as sanitized plain text without mutating files silently.
 */
export function IdeRenameBar({
  threadId,
  workspaceRoot,
  target,
  onClose,
}: {
  readonly threadId: string
  readonly workspaceRoot: string
  readonly target: RenameTarget
  readonly onClose: () => void
}) {
  const [newName, setNewName] = useState(target.symbol)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [preview, setPreview] = useState<FcgLspRenamePreview | null>(null)
  const seqRef = useRef(0)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
    }
  }, [])

  const runPreview = async (): Promise<void> => {
    const clean = sanitizeRenameIdentifier(newName)
    if (clean === null) {
      setError("Enter a valid identifier (letters, digits, _, $).")
      return
    }
    if (clean === target.symbol) {
      setError("New name matches the current symbol.")
      return
    }
    const host = getHost()
    if (host.fcgLspRenamePreview === undefined) {
      setError("FCG LSP rename preview is unavailable in this host.")
      return
    }
    const seq = ++seqRef.current
    setLoading(true)
    setError(undefined)
    try {
      const result = await host.fcgLspRenamePreview({
        root: workspaceRoot,
        path: target.path,
        line: target.line,
        col: target.col,
        newName: clean,
      })
      if (mountedRef.current && seqRef.current === seq) setPreview(result)
    } catch (err) {
      if (mountedRef.current && seqRef.current === seq) {
        setError(toHostError(err).message)
        setPreview(null)
      }
    } finally {
      if (mountedRef.current && seqRef.current === seq) setLoading(false)
    }
  }

  return (
    <div className="ide-rename-bar" role="region" aria-label={`Rename ${target.symbol}`}>
      <div className="ide-rename-head">
        <PencilLine size={13} className="ide-tree-icon" />
        <span className="ide-rename-label">
          Rename <code>{target.symbol}</code>
        </span>
        <input
          type="text"
          className="input ide-rename-input"
          value={newName}
          maxLength={128}
          autoFocus
          spellCheck={false}
          aria-label="New symbol name"
          onChange={(event) => setNewName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void runPreview()
            else if (event.key === "Escape") onClose()
          }}
        />
        <Button size="sm" variant="primary" disabled={loading} onClick={() => void runPreview()}>
          {loading ? <Spinner size={12} /> : "Preview edits"}
        </Button>
        <IconButton label="Close rename preview" size="sm" onClick={onClose}>
          <X size={13} />
        </IconButton>
      </div>

      {error !== undefined && <div className="ide-rename-error">{error}</div>}

      {preview !== null && (
        <div className="ide-rename-preview">
          <div className="ide-rename-summary">
            {preview.total_edits} edits across {preview.total_files} {preview.total_files === 1 ? "file" : "files"} (preview only)
          </div>
          <div className="ide-rename-files">
            {preview.files.slice(0, 20).map((file) => (
              <div key={file.path} className="ide-rename-file">
                <button type="button" className="ide-rename-file-head" onClick={() => openIdeFile(threadId, file.path)}>
                  <span>{sanitizeLspText(file.path, 512)}</span>
                  <span className="muted">{file.edit_count} edits</span>
                </button>
                <pre className="ide-rename-diff">{sanitizeLspText(file.diff, 2400)}</pre>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

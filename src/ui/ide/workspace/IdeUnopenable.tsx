import { Code2, ExternalLink, FileText, FolderOpen } from "lucide-react"
import type { ReactNode } from "react"
import { EDITOR_LABELS, openInEditor, reveal, useEditors } from "../../../app/actions"
import { useWords } from "../../../app/platformWords"
import { basename } from "../../../lib/format"
import { Button, EmptyState } from "../../common"

export function IdeUnopenable({
  path,
  workspaceRoot,
  icon = <FileText size={20} />,
  onViewSource,
}: {
  readonly path: string
  readonly workspaceRoot?: string
  readonly icon?: ReactNode
  readonly onViewSource?: () => void
}) {
  const { editor } = useEditors()
  const platform = useWords()
  const canOpenExternally = workspaceRoot !== undefined
  const showEditorButton = canOpenExternally && editor !== "finder" && editor !== "files"

  return (
    <EmptyState icon={icon} title={`Can’t open ${basename(path)} here`}>
      This file can’t be displayed in the IDE editor.
      {(onViewSource !== undefined || canOpenExternally) && (
        <div className="empty-actions">
          {onViewSource !== undefined && (
            <Button size="sm" variant="primary" onClick={onViewSource}>
              <Code2 size={13} /> View source
            </Button>
          )}
          {showEditorButton && (
            <Button size="sm" variant={onViewSource === undefined ? "primary" : "secondary"} onClick={() => void openInEditor(workspaceRoot, path)}>
              <ExternalLink size={13} /> Open in {EDITOR_LABELS[editor]}
            </Button>
          )}
          {canOpenExternally && (
            <Button size="sm" variant="secondary" onClick={() => void reveal(workspaceRoot, path)}>
              <FolderOpen size={13} /> {platform.reveal}
            </Button>
          )}
        </div>
      )}
    </EmptyState>
  )
}

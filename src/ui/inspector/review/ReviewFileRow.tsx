import { Check, ChevronDown, ChevronRight, FileText, Lock, MessageSquare, Minus, Pin, Undo2 } from "lucide-react"
import { pinWorkspaceBuffer } from "../../../app/contextBuffers"
import { openFileMenu } from "../../../app/fileMenu"
import { previewWorkspaceFile } from "../../../app/filePreview"
import type { LineComment } from "../../../app/reviewMemory"
import { toast } from "../../../app/store"
import { basename, dirname, plural } from "../../../lib/format"
import type { GitDiffFile, GitEntry } from "../../../protocol/schemas"
import { cx, IconButton, Spinner } from "../../common"
import { layoutFor, PatchView } from "../../diff/DiffView"
import { ReviewImpactBadge } from "../FcgWidgets"
import { changeOf } from "./shared"

export interface ReviewFileRowProps {
  readonly file: GitDiffFile
  readonly threadId: string
  readonly folder: string | undefined
  readonly workspace: string | undefined
  readonly entry: GitEntry | undefined
  readonly open: boolean
  readonly busy: boolean
  readonly seen: boolean
  readonly pinned: string | undefined
  readonly fileComments: readonly LineComment[]
  readonly scope: "head" | "unstaged" | "staged" | "turn"
  readonly diffView: "unified" | "split"
  readonly showLarge: boolean
  readonly onFocus: () => void
  readonly onToggle: () => void
  readonly onDiscard: () => void
  readonly onToggleViewed: () => void
  readonly onToggleStage: (fullyStaged: boolean) => void
  readonly onComment: (comment: Omit<LineComment, "id">) => void
  readonly onRemoveComment: (id: string) => void
  readonly onShowLarge: () => void
}

export function ReviewFileRow({ file, threadId, folder, workspace, entry, open, busy, seen, pinned, fileComments, scope, diffView, showLarge, onFocus, onToggle, onDiscard, onToggleViewed, onToggleStage, onComment, onRemoveComment, onShowLarge }: ReviewFileRowProps) {
  const change = changeOf(file)
  const fullyStaged = entry !== undefined && entry.staged && !entry.unstaged && !entry.untracked
  const partial = entry !== undefined && entry.staged && (entry.unstaged || entry.untracked)
  const at = { threadId, ...(folder === undefined ? {} : { folder }) }
    return (
      <section className={cx("review-file", seen && "is-viewed")} aria-label={file.path} onFocus={() => pinned !== file.path && onFocus()}>
        <div className="review-file-head" onContextMenu={(event) => workspace !== undefined && openFileMenu(event, workspace, file.path, at)}>
          <button type="button" className="review-file-toggle" aria-expanded={open} onClick={() => onToggle()}>
            {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            <span className={cx("change-badge", `change-${change.letter}`)} title={change.label}>
              {change.letter}
            </span>
            <span className="review-file-path" title={file.originalPath === undefined ? file.path : `${file.originalPath} → ${file.path}`}>
              {dirname(file.path).length > 0 && <span className="muted">{dirname(file.path)}/</span>}
              {basename(file.path)}
            </span>
            {fileComments.length > 0 && (
              <span className="review-file-comments" title={plural(fileComments.length, "comment")}>
                <MessageSquare size={12} /> {fileComments.length}
              </span>
            )}
            <span className="review-file-counts">
              {file.additions > 0 && <span className="add">+{file.additions}</span>}
              {file.deletions > 0 && <span className="del">-{file.deletions}</span>}
            </span>
          </button>
          <div className="review-file-actions">
            {workspace !== undefined && (
              <ReviewImpactBadge
                root={workspace}
                path={file.path}
                sensitive={file.sensitive}
                deleted={change.letter === "D"}
                onJump={(targetPath, targetLine) => previewWorkspaceFile(workspace, targetPath, { ...at, line: targetLine })}
              />
            )}
            {workspace !== undefined && file.sensitive !== true && file.patch !== undefined && file.patch.length > 0 && (
              <IconButton
                label="Pin diff to context group"
                size="sm"
                onClick={async () => {
                  const res = await pinWorkspaceBuffer(threadId, workspace, { kind: "git_diff", label: `diff:${basename(file.path)}`, sourcePath: file.path, content: file.patch ?? "" })
                  if (!res.ok) toast("error", res.message)
                  else toast("info", `Pinned ${res.buffer.label} (~${String(res.buffer.tokens)} tok).`)
                }}
              >
                <Pin size={12} />
              </IconButton>
            )}
            {workspace !== undefined && change.letter !== "D" && (
              <IconButton label="Open file" size="sm" onClick={() => previewWorkspaceFile(workspace, file.path, at)}>
                <FileText size={12} />
              </IconButton>
            )}
            {scope !== "turn" && (
              <IconButton label="Discard changes" size="sm" disabled={busy} onClick={() => onDiscard()}>
                <Undo2 size={12} />
              </IconButton>
            )}
            <label className="viewed-toggle" title="Mark as viewed">
              <input type="checkbox" checked={seen} onChange={() => onToggleViewed()} />
              Viewed
            </label>
            {scope !== "turn" && (
              <button
                type="button"
                className={cx("stage-box", fullyStaged && "is-checked", partial && "is-partial")}
                role="checkbox"
                aria-checked={partial ? "mixed" : fullyStaged}
                aria-label={fullyStaged ? "Unstage file" : "Stage file"}
                title={fullyStaged ? "Staged. Click to unstage." : partial ? "Partly staged. Click to stage all." : "Click to stage"}
                disabled={busy}
                onClick={() => onToggleStage(fullyStaged)}
              >
                {busy ? <Spinner size={10} /> : fullyStaged ? <Check size={12} /> : partial ? <Minus size={12} /> : null}
              </button>
            )}
          </div>
        </div>
        {open && (
          <div className="review-file-body">
            {file.sensitive === true ? (
              <div className="diff-note">
                <Lock size={12} /> Content hidden: this file may contain secrets.
              </div>
            ) : file.binary === true ? (
              <div className="diff-note">Binary file</div>
            ) : file.patch === undefined || file.patch.length === 0 ? (
              <div className="diff-note">{file.truncated === true ? "Diff too large to show here." : "No textual changes"}</div>
            ) : (
              <PatchView
                patch={file.patch}
                path={file.path}
                mode={layoutFor(file.change, diffView)}
                comments={fileComments}
                onComment={onComment}
                onRemoveComment={onRemoveComment}
                showLarge={showLarge}
                onShowLarge={() => onShowLarge()}
              />
            )}
            {file.truncated === true && file.patch !== undefined && (
              <div className="diff-note">
                Diff truncated.{" "}
                <button type="button" className="link" onClick={() => workspace !== undefined && previewWorkspaceFile(workspace, file.path, at)}>
                  Open the file
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    )
}

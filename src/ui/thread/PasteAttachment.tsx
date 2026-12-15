import { FileText, X } from "lucide-react"
import { useMemo, useState } from "react"
import { pasteName, type PastedBlock } from "../../app/paste"
import { bytes, plural } from "../../lib/format"
import { CopyButton, Modal } from "../common"

export function PasteAttachment({ block, onRemove }: { readonly block: PastedBlock; readonly onRemove?: () => void }) {
  const [open, setOpen] = useState(false)
  const name = pasteName(block)
  const details = useMemo(() => `${plural(block.text.split("\n").length, "line")} · ${bytes(new Blob([block.text]).size)}`, [block.text])
  return (
    <div className="attachment">
      <button type="button" className="paste-file" aria-label={`Preview ${name}, ${details}`} onClick={() => setOpen(true)}>
        <FileText size={20} aria-hidden="true" />
        <span className="attachment-name">{name}<small>{block.clipped ? "Partial preview" : details}</small></span>
      </button>
      {onRemove !== undefined && (
        <button type="button" className="attachment-remove" aria-label={`Remove ${name}`} onClick={onRemove}>
          <X size={11} />
        </button>
      )}
      {open && (
        <Modal title={name} width={720} onClose={() => setOpen(false)} footer={<CopyButton text={block.text} label="Copy file contents" />}>
          {block.clipped && <p>Only part of this file is available in thread history.</p>}
          <pre className="paste-preview">{block.text}</pre>
        </Modal>
      )}
    </div>
  )
}

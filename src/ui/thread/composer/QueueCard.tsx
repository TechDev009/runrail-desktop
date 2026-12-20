import { Clock, Play, Trash, TriangleAlert } from "lucide-react"
import { editQueued, removeQueued, resumeQueue, steer } from "../../../app/engines"
import { promptLabel } from "../../../app/paste"
import type { QueuedPrompt } from "../../../app/store"
import { firstLine } from "../../../lib/format"
import { Button, IconButton, Kbd } from "../../common"

export function QueueCard({ threadId, queue, paused, attaching = false, canSteer, steerKey, onEdit }: { readonly threadId: string; readonly queue: readonly QueuedPrompt[]; readonly paused: boolean; readonly attaching?: boolean; readonly canSteer: boolean; readonly steerKey: string; readonly onEdit: (item: QueuedPrompt) => void }) {
  if (queue.length === 0) return null
  return (
    <div className="queue-card" role="group" aria-label="Queued messages">
      {paused ? (
        <div className="queue-head is-paused">
          <TriangleAlert size={12} />
          <span className="queue-head-text">Queue paused. The last turn stopped or failed.</span>
          <Button size="sm" icon={<Play size={12} />} onClick={() => resumeQueue(threadId)}>
            Resume
          </Button>
        </div>
      ) : (
        <div className="queue-head">
          <span className="queue-head-text">{queue.length === 1 ? "1 queued" : `${String(queue.length)} queued`}, {attaching ? "sent when the agent is ready" : "sent when this turn ends"}</span>
          <span className="queue-keys">
            {canSteer && (
              <>
                <Kbd keys={steerKey} /> steer ·{" "}
              </>
            )}
            <Kbd keys="escape" /> stop
          </span>
        </div>
      )}
      {queue.map((item) => (
        <div key={item.id} className="queue-item">
          <Clock size={12} className="queue-icon" aria-hidden="true" />
          <button
            type="button"
            className="queue-text"
            title={`${promptLabel(item.text).slice(0, 500)}\n\nClick to edit`}
            onClick={() => {
              const taken = editQueued(threadId, item.id)
              if (taken !== undefined) onEdit(taken)
            }}
          >
            {firstLine(promptLabel(item.text), 200) || `${String(item.attachments.length)} attachment(s)`}
          </button>
          {item.attachments.length > 0 && <span className="queue-attach">+{item.attachments.length}</span>}
          {canSteer && (
            <Button
              size="sm"
              title="Send now and redirect the current turn"
              onClick={() => {
                removeQueued(threadId, item.id)
                void steer(threadId, { text: item.text, attachments: item.attachments })
              }}
            >
              Steer
            </Button>
          )}
          <IconButton size="sm" label="Delete queued message" onClick={() => removeQueued(threadId, item.id)}>
            <Trash size={12} />
          </IconButton>
        </div>
      ))}
    </div>
  )
}


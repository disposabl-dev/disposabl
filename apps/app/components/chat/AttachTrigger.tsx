import { pickPendingAttachments, type PendingAttachment } from '../../lib/attachments'
import { hapticSelection } from '../../lib/native'
import { Glyph } from '../design/Icons'

export function AttachTrigger({
  count,
  max = 5,
  disabled,
  onAdd,
  onError,
}: {
  count: number
  max?: number
  disabled?: boolean
  onAdd: (items: PendingAttachment[]) => void
  onError: (msg: string) => void
}) {
  const handlePick = async () => {
    hapticSelection()
    try {
      const next = await pickPendingAttachments(count, max)
      if (next.length) onAdd(next)
    } catch {
      onError('File picker unavailable')
    }
  }

  return (
    <button
      type="button"
      className="ds-btn ds-chat-attach-btn ds-cc-attach"
      aria-label="Attach files"
      disabled={disabled || count >= max}
      onClick={() => void handlePick()}
    >
      <span className="ds-badge-host">
        <Glyph name="plus" size={17} />
        {count > 0 ? (
          <span
            className="ds-super-badge"
            style={{
              backgroundColor: 'var(--ds-inverse)',
              color: 'var(--ds-inverse-ink)',
            }}
          >
            {count}
          </span>
        ) : null}
      </span>
    </button>
  )
}

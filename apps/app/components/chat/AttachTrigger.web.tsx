import { inferAttachmentKind, type PendingAttachment } from '../../lib/attachments'
import { Glyph } from '../design/Icons'

/**
 * Mobile-safe Web file trigger: overlays a transparent `<input type="file" multiple>`
 * directly over the visual button inside a relative container so mobile Safari anchors
 * the Photo Library / Files sheet right at the button instead of `(0, 0)`.
 */
export function AttachTrigger({
  count,
  max = 5,
  disabled,
  onAdd,
}: {
  count: number
  max?: number
  disabled?: boolean
  onAdd: (items: PendingAttachment[]) => void
  onError: (msg: string) => void
}) {
  const isDisabled = Boolean(disabled || count >= max)

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || !fileList.length) return
    const next: PendingAttachment[] = []
    for (const file of Array.from(fileList)) {
      if (count + next.length >= max) break
      const mediaType = file.type || 'application/octet-stream'
      next.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        filename: file.name || 'Attachment',
        mediaType,
        uri: URL.createObjectURL(file),
        kind: inferAttachmentKind(mediaType, file.name),
      })
    }
    if (next.length) onAdd(next)
  }

  return (
    <span
      className="ds-cc-attach"
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        opacity: isDisabled ? 0.45 : 1,
      }}
    >
      <span className="ds-btn ds-chat-attach-btn" aria-hidden="true">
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
      </span>
      <input
        type="file"
        role="button"
        multiple
        disabled={isDisabled}
        accept="image/*,application/pdf,text/*,audio/*"
        aria-label="Attach files"
        onChange={(e) => {
          handleFiles(e.currentTarget.files)
          e.currentTarget.value = ''
        }}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          opacity: 0,
          cursor: isDisabled ? 'default' : 'pointer',
        }}
      />
    </span>
  )
}

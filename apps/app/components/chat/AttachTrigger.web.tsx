import { useRef } from 'react'
import { inferAttachmentKind, type PendingAttachment } from '../../lib/attachments'
import { cn } from '@disposabl/kit/client/ui/utils'
import { Glyph } from '../design/Icons'

/**
 * Mobile-safe Web file trigger: pairs a real accessible `<button>` (keyboard focus ring,
 * valid ARIA, `one test` role="button") with an overlaid transparent `<input type="file">`
 * so mobile Safari anchors the Photo Library / Files sheet right at the button instead of `(0, 0)`.
 */
export function AttachTrigger({
  count,
  max = 5,
  disabled,
  className,
  onAdd,
}: {
  count: number
  max?: number
  disabled?: boolean
  className?: string
  onAdd: (items: PendingAttachment[]) => void
  onError: (msg: string) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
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
      className={cn('group relative inline-flex shrink-0 items-center justify-center', className)}
    >
      <button
        type="button"
        className="inline-flex h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[light-dark(rgba(16,26,50,0.07),rgba(248,245,239,0.1))] p-0 text-ds-ink-secondary select-none transition-colors duration-[140ms] ease-ds group-hover:enabled:bg-[light-dark(rgba(16,26,50,0.11),rgba(248,245,239,0.16))] group-hover:enabled:text-ds-ink active:opacity-80 disabled:cursor-default disabled:opacity-40 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus"
        aria-label="Attach files"
        disabled={isDisabled}
        onClick={() => inputRef.current?.click()}
      >
        <span className="relative inline-flex shrink-0 items-center justify-center">
          <Glyph name="plus" size={17} />
          {count > 0 ? (
            <span className="pointer-events-none absolute -top-[7px] -end-3 inline-flex min-h-3.5 min-w-3.5 items-center justify-center rounded-full bg-ds-inverse px-1 text-[9px] leading-[1.1] font-bold text-ds-inverse-ink tabular-nums shadow-[0_0_0_1.5px_var(--ds-bg)]">
              {count}
            </span>
          ) : null}
        </span>
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        disabled={isDisabled}
        tabIndex={-1}
        aria-hidden="true"
        accept="image/*,application/pdf,text/*,audio/*"
        onChange={(e) => {
          handleFiles(e.currentTarget.files)
          e.currentTarget.value = ''
        }}
        className={cn(
          'absolute inset-0 h-full w-full rounded-full text-[0px] opacity-0',
          isDisabled ? 'cursor-default' : 'cursor-pointer',
        )}
      />
    </span>
  )
}

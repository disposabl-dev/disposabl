import { pickPendingAttachments, type PendingAttachment } from '../../lib/attachments'
import { hapticSelection } from '../../lib/native'
import { cn } from '@disposabl/kit/client/ui/utils'
import { Glyph } from '../design/Icons'

export function AttachTrigger({
  count,
  max = 5,
  disabled,
  className,
  onAdd,
  onError,
}: {
  count: number
  max?: number
  disabled?: boolean
  className?: string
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
      className={cn(
        'inline-flex h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px] shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-[light-dark(rgba(16,26,50,0.07),rgba(248,245,239,0.1))] p-0 text-ds-ink-secondary select-none transition-colors duration-[140ms] ease-ds hover:bg-[light-dark(rgba(16,26,50,0.11),rgba(248,245,239,0.16))] hover:text-ds-ink active:opacity-80 disabled:cursor-default disabled:opacity-40 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
        className,
      )}
      aria-label="Attach files"
      disabled={disabled || count >= max}
      onClick={() => void handlePick()}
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
  )
}

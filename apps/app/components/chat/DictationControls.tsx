import type { DictationPhase } from '../../lib/useDictation'
import { cn } from '@disposabl/kit/client/ui/utils'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'

export function DictationButton({
  phase,
  disabled = false,
  quietActive = false,
  size = 38,
  onPress,
}: {
  phase: DictationPhase
  disabled?: boolean
  quietActive?: boolean
  size?: number
  onPress: () => void
}) {
  const active = phase !== 'idle'
  const busy = phase === 'requesting' || phase === 'finishing'

  return (
    <button
      type="button"
      className={cn(
        'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border-0 p-0 select-none transition-colors duration-[140ms] ease-ds active:opacity-80 disabled:cursor-default disabled:opacity-40 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus',
        size === 38 &&
          'h-11 w-11 min-h-11 min-w-11 sm:h-[38px] sm:w-[38px] sm:min-h-[38px] sm:min-w-[38px]',
        active
          ? quietActive
            ? 'bg-ds-surface-2 text-ds-ink'
            : 'bg-ds-coral-soft text-ds-coral'
          : 'bg-transparent text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink',
        phase === 'listening' && 'animate-dictation-breath',
      )}
      aria-label={active ? 'Stop dictation' : 'Dictate message'}
      aria-pressed={active}
      disabled={disabled || busy}
      onClick={onPress}
      style={size !== 38 ? { width: size, height: size } : undefined}
    >
      {phase === 'requesting' ? (
        <DisposablInlineLoader />
      ) : active ? (
        <span aria-hidden="true" className="inline-flex h-3.5 items-center gap-[2.5px]">
          <span className="h-2 w-[2.5px] rounded-[2px] bg-current" />
          <span className="h-3.5 w-[2.5px] rounded-[2px] bg-current" />
          <span className="h-2.5 w-[2.5px] rounded-[2px] bg-current" />
        </span>
      ) : (
        <Glyph name="mic" size={17} />
      )}
    </button>
  )
}

import type { DictationPhase } from '../../lib/useDictation'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'

export function DictationButton({
  phase,
  disabled = false,
  size = 34,
  onPress,
}: {
  phase: DictationPhase
  disabled?: boolean
  size?: number
  onPress: () => void
}) {
  const active = phase !== 'idle'
  const busy = phase === 'requesting' || phase === 'finishing'

  return (
    <button
      type="button"
      className={phase === 'listening' ? 'ds-btn ds-dictation-active' : 'ds-btn'}
      aria-label={active ? 'Stop dictation' : 'Dictate message'}
      aria-pressed={active}
      disabled={disabled || busy}
      onClick={onPress}
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        backgroundColor: active ? 'var(--ds-inverse)' : 'transparent',
        color: active ? 'var(--ds-inverse-ink)' : 'var(--ds-ink-secondary)',
        flexShrink: 0,
      }}
    >
      {phase === 'requesting' ? (
        <DisposablInlineLoader />
      ) : (
        <Glyph name={active ? 'stop' : 'mic'} size={active ? 12 : 17} />
      )}
    </button>
  )
}

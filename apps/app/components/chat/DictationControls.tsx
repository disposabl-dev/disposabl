import type { DictationPhase } from '../../lib/useDictation'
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
      className={phase === 'listening' ? 'ds-btn ds-dictation-active' : 'ds-btn'}
      aria-label={active ? 'Stop dictation' : 'Dictate message'}
      aria-pressed={active}
      disabled={disabled || busy}
      onClick={onPress}
      style={{
        width: size,
        height: size,
        borderRadius: 999,
        backgroundColor: active
          ? quietActive
            ? 'var(--ds-surface-2)'
            : 'var(--ds-coral-soft)'
          : 'transparent',
        color: active
          ? quietActive
            ? 'var(--ds-ink)'
            : 'var(--ds-coral)'
          : 'var(--ds-ink-secondary)',
        flexShrink: 0,
      }}
    >
      {phase === 'requesting' ? (
        <DisposablInlineLoader />
      ) : active ? (
        <span
          aria-hidden="true"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 2.5,
            height: 14,
          }}
        >
          <span
            style={{ width: 2.5, height: 8, borderRadius: 2, backgroundColor: 'currentColor' }}
          />
          <span
            style={{ width: 2.5, height: 14, borderRadius: 2, backgroundColor: 'currentColor' }}
          />
          <span
            style={{ width: 2.5, height: 10, borderRadius: 2, backgroundColor: 'currentColor' }}
          />
        </span>
      ) : (
        <Glyph name="mic" size={17} />
      )}
    </button>
  )
}

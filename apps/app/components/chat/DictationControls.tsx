import type { DictationPhase } from '../../lib/useDictation'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'

export function DictationStatusBar({
  phase,
  transcript,
  error,
  onCancel,
  onDismiss,
}: {
  phase: DictationPhase
  transcript: string
  error: string
  onCancel: () => void
  onDismiss: () => void
}) {
  if (phase !== 'idle') {
    const label =
      phase === 'requesting'
        ? 'Requesting microphone…'
        : phase === 'finishing'
          ? 'Finishing…'
          : 'Listening…'

    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 10px',
          borderRadius: 12,
          backgroundColor: 'var(--ds-coral-soft)',
          border: '1px solid light-dark(rgba(190, 46, 33, 0.2), rgba(255, 107, 87, 0.28))',
          color: 'var(--ds-ink)',
          fontSize: 13,
          lineHeight: 1.35,
        }}
      >
        <span
          className="ds-dictation-dot"
          aria-hidden="true"
          style={{
            width: 8,
            height: 8,
            borderRadius: 999,
            backgroundColor: 'var(--ds-coral)',
            flexShrink: 0,
          }}
        />
        <span
          style={{
            flex: 1,
            minWidth: 0,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            color: transcript ? 'var(--ds-ink)' : 'var(--ds-coral)',
            fontWeight: transcript ? 500 : 600,
          }}
        >
          {transcript || label}
        </span>
        <button
          type="button"
          className="ds-btn"
          aria-label="Cancel dictation"
          onClick={onCancel}
          style={{
            minHeight: 36,
            padding: '0 12px',
            borderRadius: 999,
            fontSize: 12.5,
            fontWeight: 600,
            color: 'var(--ds-ink-secondary)',
            flexShrink: 0,
          }}
        >
          Cancel
        </button>
      </div>
    )
  }

  if (!error) return null

  return (
    <div
      role="alert"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px',
        borderRadius: 12,
        backgroundColor: 'var(--ds-error-soft)',
        border: '1px solid light-dark(rgba(185, 28, 46, 0.18), rgba(255, 107, 122, 0.24))',
        color: 'var(--ds-error)',
        fontSize: 12.5,
        lineHeight: 1.35,
      }}
    >
      <Glyph name="alert" size={14} color="var(--ds-error)" />
      <span style={{ flex: 1, minWidth: 0 }}>{error}</span>
      <button
        type="button"
        className="ds-btn"
        aria-label="Dismiss dictation error"
        onClick={onDismiss}
        style={{
          minWidth: 36,
          minHeight: 36,
          borderRadius: 999,
          color: 'var(--ds-error)',
          flexShrink: 0,
        }}
      >
        <Glyph name="close" size={14} />
      </button>
    </div>
  )
}

export function DictationButton({
  phase,
  disabled = false,
  size = 36,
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
        backgroundColor: active ? 'var(--ds-coral-soft)' : 'transparent',
        color: active ? 'var(--ds-coral)' : 'var(--ds-ink-secondary)',
        border: active
          ? '1px solid light-dark(rgba(190, 46, 33, 0.28), rgba(255, 107, 87, 0.36))'
          : '1px solid transparent',
        flexShrink: 0,
      }}
    >
      {phase === 'requesting' ? (
        <DisposablInlineLoader />
      ) : (
        <Glyph name={active ? 'stop' : 'mic'} size={active ? 13 : 18} />
      )}
    </button>
  )
}

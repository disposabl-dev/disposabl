import { Android } from 'one/android'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { MaterialSurface } from '../design/MaterialSurface'

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  return (
    <MaterialSurface
      level="low"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        borderRadius: 20,
        overflow: 'hidden',
        border: '1px solid var(--ds-border)',
      }}
    >
      <Android.VideoPlayer
        url={url}
        contentFit="contain"
        style={{ width: '100%', height: 210, backgroundColor: '#000000' }}
      />
      <div className="ds-row-between" style={{ padding: '0 12px 10px' }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ds-ink-secondary)' }}>
          {label ?? 'Verification video'}
        </span>
        <button
          type="button"
          className="ds-btn ds-ghost-icon"
          aria-label="Open full video"
          onClick={() => {
            hapticSelection()
            void openExternalUrl(url)
          }}
          style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
        >
          <Glyph name="external" size={14} />
        </button>
      </div>
    </MaterialSurface>
  )
}

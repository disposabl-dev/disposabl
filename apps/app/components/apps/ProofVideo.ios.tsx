import { iOS } from 'one/ios'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        borderRadius: 16,
        overflow: 'hidden',
        border: '1px solid var(--ds-border)',
        backgroundColor: 'var(--ds-surface)',
      }}
    >
      <iOS.VideoPlayer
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
          <Glyph name="external" size={13.5} />
        </button>
      </div>
    </div>
  )
}

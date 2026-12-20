import { Android } from 'one/android'
import { useEffect, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { Glyph } from '../design/Icons'
import { MaterialSurface } from '../design/MaterialSurface'

function isHttpUrl(value?: string): value is string {
  return Boolean(value && /^https?:\/\//i.test(value.trim()))
}

export function ProofVideo({ url, label }: { url: string; label?: string }) {
  const safeUrl = isHttpUrl(url) ? url.trim() : null
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    setFailed(false)
  }, [safeUrl])

  if (!safeUrl) return null

  return (
    <MaterialSurface
      level="low"
      style={{
        display: 'flex',
        flexDirection: 'column',
        borderRadius: 20,
        overflow: 'hidden',
        border: '1px solid var(--ds-border)',
      }}
    >
      {failed ? (
        <div
          style={{
            width: '100%',
            height: 180,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            backgroundColor: 'var(--ds-surface-2)',
            padding: 16,
            boxSizing: 'border-box',
          }}
        >
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={() => {
              hapticSelection()
              void openExternalUrl(safeUrl)
            }}
          >
            <Glyph name="play" size={14} />
            <span>Open video externally</span>
          </button>
        </div>
      ) : (
        <Android.VideoPlayer
          url={safeUrl}
          contentFit="contain"
          onVideoError={() => setFailed(true)}
          style={{ width: '100%', height: 210, backgroundColor: '#000000' }}
        />
      )}
      <div className="ds-row-between" style={{ padding: '6px 8px 6px 12px', gap: 8 }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--ds-ink-secondary)' }}>
          {label ?? 'Verification video'}
        </span>
        <button
          type="button"
          className="ds-btn ds-ghost-icon"
          aria-label="Open full video"
          onClick={() => {
            hapticSelection()
            void openExternalUrl(safeUrl)
          }}
          style={{ width: 44, height: 44, minWidth: 44, minHeight: 44 }}
        >
          <Glyph name="external" size={14.5} />
        </button>
      </div>
    </MaterialSurface>
  )
}

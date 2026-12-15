import { One } from 'one'
import type { AppItem } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { artworkForSlug } from '../design/showcaseAssets'

export function LivePreview({
  app,
  url,
  building,
  compact = false,
}: {
  app: AppItem
  url?: string
  building?: boolean
  mobileFrame?: boolean
  reloadKey?: number
  isDemo?: boolean
  compact?: boolean
}) {
  const cover = artworkForSlug(app.slug)

  return (
    <div
      style={{
        position: 'relative',
        width: '100%',
        height: compact ? 184 : 240,
        borderRadius: 20,
        overflow: 'hidden',
        border: '1px solid var(--ds-border)',
        backgroundColor: 'var(--ds-surface-2)',
      }}
    >
      <img
        src={cover}
        alt=""
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
        }}
      />
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background: 'linear-gradient(180deg, rgba(0,0,0,0.14) 0%, rgba(0,0,0,0.72) 100%)',
          padding: 14,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
          {url ? (
            <button
              type="button"
              className="ds-btn"
              aria-label={`Open ${app.name} in browser`}
              onClick={() => void One.Linking.open(url)}
              style={{
                minHeight: 34,
                padding: '0 12px',
                borderRadius: 999,
                backgroundColor: 'rgba(14, 16, 20, 0.72)',
                border: '1px solid rgba(255,255,255,0.18)',
                color: '#ffffff',
                fontSize: 12,
                fontWeight: 600,
                gap: 6,
              }}
            >
              <span>{app.slug}.disposabl.dev</span>
              <Glyph name="external" size={13} />
            </button>
          ) : null}
        </div>

        {building && !url ? (
          <div style={{ alignSelf: 'center' }}>
            <DisposablLoader label="Building preview" />
          </div>
        ) : (
          <div style={{ color: '#ffffff', fontSize: 13, fontWeight: 550, opacity: 0.9 }}>
            {app.name} · Live stage
          </div>
        )}
      </div>
    </div>
  )
}

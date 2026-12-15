import { One } from 'one'
import type { AppItem } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { artworkForSlug } from '../design/showcaseAssets'

export function LivePreview({
  app,
  url,
  building,
  mobileFrame = false,
  reloadKey = 0,
  isDemo = false,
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
  const canRenderIframe = Boolean(url && !isDemo)

  return (
    <div
      style={{
        width: '100%',
        height: compact ? 260 : 320,
        borderRadius: 20,
        border: '1px solid var(--ds-border)',
        backgroundColor: 'var(--ds-surface-2)',
        overflow: 'hidden',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        position: 'relative',
      }}
    >
      {canRenderIframe && url ? (
        <div
          style={{
            width: mobileFrame ? 390 : '100%',
            maxWidth: '100%',
            height: '100%',
            borderRadius: mobileFrame ? 24 : 0,
            overflow: 'hidden',
            border: mobileFrame ? '1px solid var(--ds-border-strong)' : 0,
            backgroundColor: '#ffffff',
            boxShadow: mobileFrame
              ? '0 14px 36px light-dark(rgba(16,26,50,0.14), rgba(0,0,0,0.65))'
              : 'none',
          }}
        >
          <iframe
            key={`${url}-${reloadKey}`}
            src={url}
            aria-label={`${app.name} live preview`}
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
            style={{
              width: '100%',
              height: '100%',
              border: 0,
              display: 'block',
              backgroundColor: '#ffffff',
            }}
          />
        </div>
      ) : building && !url ? (
        <DisposablLoader label="Building live preview" />
      ) : (
        <div
          style={{
            position: 'relative',
            width: mobileFrame ? 240 : '100%',
            maxWidth: '100%',
            height: mobileFrame ? '92%' : '100%',
            borderRadius: mobileFrame ? 28 : 0,
            overflow: 'hidden',
            border: mobileFrame ? '1px solid var(--ds-border-strong)' : 0,
            boxShadow: mobileFrame
              ? '0 16px 40px light-dark(rgba(16,26,50,0.18), rgba(0,0,0,0.72))'
              : 'none',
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
              background: 'linear-gradient(180deg, rgba(0,0,0,0.14) 0%, rgba(0,0,0,0.74) 100%)',
              padding: 14,
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '4px 10px',
                  borderRadius: 999,
                  backgroundColor: 'rgba(12, 14, 18, 0.72)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  color: '#ffffff',
                  fontSize: 11.5,
                  fontWeight: 600,
                }}
              >
                <span
                  style={{
                    width: 6,
                    height: 6,
                    borderRadius: 999,
                    backgroundColor: '#34d399',
                  }}
                />
                <span>{mobileFrame ? '390px Mobile' : 'Live Stage'}</span>
              </span>

              {url ? (
                <button
                  type="button"
                  className="ds-btn"
                  aria-label={`Open ${app.name} live URL`}
                  onClick={() => void One.Linking.open(url)}
                  style={{
                    minHeight: 32,
                    padding: '0 11px',
                    borderRadius: 999,
                    backgroundColor: 'rgba(12, 14, 18, 0.72)',
                    border: '1px solid rgba(255,255,255,0.16)',
                    color: '#ffffff',
                    fontSize: 11.5,
                    fontWeight: 600,
                    gap: 5,
                  }}
                >
                  <span>{app.slug}.disposabl.dev</span>
                  <Glyph name="external" size={12} />
                </button>
              ) : null}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'flex-end',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div>
                <div
                  style={{
                    color: '#ffffff',
                    fontSize: 18,
                    fontWeight: 700,
                    letterSpacing: '-0.02em',
                  }}
                >
                  {app.name}
                </div>
                <div style={{ color: 'rgba(255,255,255,0.74)', fontSize: 12, marginTop: 2 }}>
                  {isDemo
                    ? 'Interactive sample preview · Sign in for live cloud iframe'
                    : 'Live deployment'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

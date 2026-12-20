import { Android } from 'one/android'
import { useEffect, useRef, useState, type ComponentRef } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablInlineLoader, DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { MaterialSurface } from '../design/MaterialSurface'
import { DemoAppCanvas } from './DemoAppCanvas'
import type { LivePreviewProps } from './LivePreview'

function isHttpUrl(value?: string): value is string {
  return Boolean(value && /^https?:\/\//i.test(value.trim()))
}

export function LivePreview({
  app,
  url,
  building,
  reloadKey = 0,
  isDemo = false,
  compact = false,
  flush = false,
}: LivePreviewProps) {
  const safeUrl = isHttpUrl(url) ? url.trim() : undefined
  const canRenderLive = Boolean(safeUrl && !isDemo)
  const cleanHost = safeUrl ? safeUrl.replace(/^https?:\/\//i, '') : `${app.slug}.disposabl.dev`
  const webViewRef = useRef<ComponentRef<typeof Android.WebView>>(null)
  const prevReloadKeyRef = useRef(reloadKey)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    setLoading(false)
    prevReloadKeyRef.current = reloadKey
  }, [safeUrl, canRenderLive])

  useEffect(() => {
    if (reloadKey !== prevReloadKeyRef.current) {
      prevReloadKeyRef.current = reloadKey
      webViewRef.current?.reload()
    }
  }, [reloadKey])

  return (
    <MaterialSurface
      level="low"
      style={{
        width: '100%',
        minHeight: compact ? 300 : flush ? 380 : 360,
        borderRadius: flush ? 0 : 20,
        border: flush ? 'none' : '1px solid var(--ds-border)',
        borderBottom: '1px solid var(--ds-border)',
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
      }}
    >
      <div
        className="ds-row-between"
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: flush ? '7px 14px' : '6px 8px 6px 12px',
          borderBottom: '1px solid var(--ds-border)',
          gap: 8,
        }}
      >
        <div className="ds-row" style={{ gap: 7, minWidth: 0, flex: 1 }}>
          <PlatformIcon platform="web" size={13} />
          <span
            className="ds-truncate"
            style={{ fontSize: 12.5, fontWeight: 560, color: 'var(--ds-ink-secondary)' }}
          >
            {cleanHost}
          </span>
          {loading ? <DisposablInlineLoader /> : null}
        </div>
        {!flush && canRenderLive && safeUrl ? (
          <div className="ds-row" style={{ gap: 2, flexShrink: 0 }}>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Reload live preview"
              onClick={() => {
                hapticSelection()
                webViewRef.current?.reload()
              }}
              style={{ width: 44, height: 44, minWidth: 44, minHeight: 44 }}
            >
              <Glyph name="refresh" size={15} />
            </button>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label={`Open ${app.name} in browser`}
              onClick={() => {
                hapticSelection()
                void openExternalUrl(safeUrl)
              }}
              style={{ width: 44, height: 44, minWidth: 44, minHeight: 44 }}
            >
              <Glyph name="external" size={15} />
            </button>
          </div>
        ) : null}
      </div>

      {building && !safeUrl ? (
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 260,
          }}
        >
          <DisposablLoader label="Building live preview" />
        </div>
      ) : canRenderLive && safeUrl ? (
        <Android.WebView
          key={safeUrl}
          ref={webViewRef}
          source={{ uri: safeUrl }}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onError={() => setLoading(false)}
          onProcessTerminate={() => setLoading(false)}
          style={{
            width: '100%',
            height: compact ? 260 : flush ? 360 : 340,
          }}
        />
      ) : (
        <div
          style={{
            flex: 1,
            width: '100%',
            minHeight: compact ? 240 : 280,
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--ds-screen)',
            overflow: 'hidden',
          }}
        >
          <DemoAppCanvas app={app} url={safeUrl} compact />
        </div>
      )}
    </MaterialSurface>
  )
}

import { iOS } from 'one/ios'
import { useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import type { AppItem } from '../../lib/types'
import { DisposablInlineLoader, DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { DemoAppCanvas } from './DemoAppCanvas'

export function LivePreview({
  app,
  url,
  building,
  reloadKey = 0,
  onReload,
  isDemo = false,
  compact = false,
  flush = false,
}: {
  app: AppItem
  url?: string
  building?: boolean
  mobileFrame?: boolean
  canvasMode?: boolean
  chatActive?: boolean
  reloadKey?: number
  onReload?: () => void
  onExitCanvas?: () => void
  isDemo?: boolean
  compact?: boolean
  flush?: boolean
}) {
  const canRenderLive = Boolean(url && !isDemo)
  const cleanHost = url ? url.replace(/^https?:\/\//, '') : `${app.slug}.disposabl.dev`
  const [loading, setLoading] = useState(false)
  const [localReload, setLocalReload] = useState(0)
  const effectiveRevision = reloadKey + localReload

  return (
    <div
      className="ds-workbench-stage"
      style={{
        width: '100%',
        minHeight: compact ? 300 : flush ? 380 : 360,
        borderRadius: flush ? 0 : 18,
        border: flush ? 'none' : '1px solid var(--ds-border)',
        borderBottom: '1px solid var(--ds-border)',
        padding: 0,
        overflow: 'hidden',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      <div
        className="ds-row-between"
        style={{
          padding: '8px 12px',
          borderBottom: '1px solid var(--ds-border)',
          backgroundColor: 'var(--ds-surface)',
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
        {canRenderLive && url ? (
          <div className="ds-row" style={{ gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label="Reload live preview"
              onClick={() => {
                hapticSelection()
                setLocalReload((r) => r + 1)
                onReload?.()
              }}
              style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
            >
              <Glyph name="refresh" size={14} />
            </button>
            <button
              type="button"
              className="ds-btn ds-ghost-icon"
              aria-label={`Open ${app.name} in Safari`}
              onClick={() => {
                hapticSelection()
                void openExternalUrl(url)
              }}
              style={{ width: 36, height: 36, minWidth: 36, minHeight: 36 }}
            >
              <Glyph name="external" size={14} />
            </button>
          </div>
        ) : null}
      </div>

      {building && !url ? (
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
      ) : canRenderLive && url ? (
        <iOS.WebView
          key={url}
          url={url}
          command={effectiveRevision > 0 ? 'reload' : ''}
          commandRevision={effectiveRevision}
          inlineMedia
          bounces
          onLoadStart={() => setLoading(true)}
          onLoadEnd={() => setLoading(false)}
          onError={() => setLoading(false)}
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
          <DemoAppCanvas app={app} url={url} compact />
        </div>
      )}
    </div>
  )
}

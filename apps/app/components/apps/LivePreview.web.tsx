import type { AppItem } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { PlatformIcon } from '../design/Icons'
import { DemoAppCanvas } from './DemoAppCanvas'

/**
 * Disposabl Live Preview Stage (Web & macOS):
 * - Defaults to the live deployed Web app viewport (clean full-width web canvas,
 *   or optional 390px responsive mobile-web width).
 * - Never fakes a standalone iOS simulator when the Boat sandbox is off;
 *   live 10-device Peach Canvas is only surfaced when an active chat/sandbox is running.
 */
export function LivePreview({
  app,
  url,
  building,
  mobileFrame = false,
  canvasMode = false,
  chatActive = false,
  reloadKey = 0,
  onReload,
  onExitCanvas,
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
  const canRenderIframe = Boolean(url && !isDemo)
  const cleanHost = url ? url.replace(/^https?:\/\//, '') : `${app.slug}.disposabl.dev`

  if (canvasMode) {
    return (
      <div
        className="ds-workbench-stage"
        style={{
          width: '100%',
          minHeight: compact ? 300 : flush ? 420 : 320,
          borderRadius: flush ? 0 : 16,
          border: flush ? 'none' : '1px solid var(--ds-border)',
          borderBottom: '1px solid var(--ds-border)',
          padding: 24,
          flexDirection: 'column',
          gap: 14,
          textAlign: 'center',
        }}
      >
        <div
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 11px',
            borderRadius: 999,
            backgroundColor: 'var(--ds-surface)',
            border: '1px solid var(--ds-border-strong)',
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--ds-ink)',
          }}
        >
          <PlatformIcon platform="ios" size={13} />
          <PlatformIcon platform="android" size={13} />
          <span>10-Device Peach Canvas</span>
        </div>
        <div
          style={{
            fontSize: 13.5,
            lineHeight: 1.5,
            color: 'var(--ds-ink-secondary)',
            maxWidth: 360,
          }}
        >
          {chatActive
            ? 'Live sandbox active — streaming 4 iOS, 4 Android, and 2 iPhone Duo devices.'
            : 'Device canvas wakes automatically while a build runs in Chat.'}
        </div>
        {onExitCanvas ? (
          <button
            type="button"
            className="ds-btn ds-secondary-pill"
            onClick={onExitCanvas}
            style={{ minHeight: 32, padding: '0 12px', fontSize: 12.5, gap: 6 }}
          >
            <PlatformIcon platform="web" size={13.5} />
            <span>Back to Web Preview</span>
          </button>
        ) : null}
      </div>
    )
  }

  const edgeToEdge = flush && !mobileFrame

  return (
    <div
      className="ds-workbench-stage"
      style={{
        width: '100%',
        minHeight: compact ? 300 : flush ? 440 : 330,
        borderRadius: flush ? 0 : 16,
        border: flush ? 'none' : '1px solid var(--ds-border)',
        borderBottom: '1px solid var(--ds-border)',
        padding: edgeToEdge ? 0 : flush ? '12px 16px 16px' : '12px 14px 14px',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          width: mobileFrame ? 390 : '100%',
          maxWidth: '100%',
          height: compact ? 276 : flush ? 440 : 304,
          display: 'flex',
          flexDirection: 'column',
          gap: edgeToEdge ? 0 : 7,
          marginInline: 'auto',
          transition: 'width 180ms ease',
        }}
      >
        {/* Minimal Web URL Strip (edge-to-edge hairline when flush) */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 7,
            padding: edgeToEdge ? '8px 14px' : '0 2px',
            borderBottom: edgeToEdge ? '1px solid var(--ds-border)' : 'none',
            fontSize: 11,
            fontFamily: 'var(--app-font-mono)',
            color: 'var(--ds-ink-muted)',
            backgroundColor: 'var(--ds-bg)',
          }}
        >
          <PlatformIcon platform="web" size={12.5} />
          <span
            style={{
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {cleanHost}
          </span>
        </div>

        <div
          className={edgeToEdge ? undefined : 'ds-web-frame'}
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            backgroundColor: 'var(--ds-screen)',
            overflow: 'hidden',
          }}
        >
          {canRenderIframe && url ? (
            <iframe
              key={`web-${url}-${reloadKey}`}
              src={url}
              aria-label={`${app.name} web live preview`}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              style={{
                flex: 1,
                width: '100%',
                border: 0,
                display: 'block',
                backgroundColor: '#ffffff',
              }}
            />
          ) : building && !url ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 20,
              }}
            >
              <DisposablLoader label="Building live preview" />
            </div>
          ) : (
            <DemoAppCanvas app={app} url={url} compact={compact || mobileFrame} />
          )}
        </div>
      </div>
    </div>
  )
}

import { platform } from 'one'
import { WebView, type WebViewHandle } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablInlineLoader, DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { MaterialSurface } from '../design/MaterialSurface'
import { DemoAppCanvas } from './DemoAppCanvas'
import type { LivePreviewProps } from './LivePreview'
import type { PreviewViewportPreset } from './previewAnnotation'

function normalizePreviewUrl(raw?: string): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!/^https?:\/\//i.test(trimmed)) return undefined
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString()
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * Unified native Live Preview Stage for iOS, Android, and macOS powered by `WebView` from `one/ui`.
 * Preserves reload, macOS viewport framing & light/dark colorScheme evaluation, load/error
 * callbacks, Android Material 3 tonal surface framing, and clean HTTP/HTTPS URL safety.
 */
export function LivePreview({
  app,
  url,
  building,
  mobileFrame = false,
  viewportPreset,
  appearance = 'system',
  reloadKey = 0,
  isDemo = false,
  compact = false,
  flush = false,
}: LivePreviewProps) {
  const isMacos = platform === 'macos'
  const isAndroid = platform === 'android'
  const isIos = platform === 'ios'

  const safeUrl = !isDemo ? normalizePreviewUrl(url) : undefined
  const canRenderLive = Boolean(safeUrl)
  const cleanHost = safeUrl ? safeUrl.replace(/^https?:\/\//i, '') : `${app.slug}.disposabl.dev`

  const webViewRef = useRef<WebViewHandle>(null)
  const prevReloadKeyRef = useRef(reloadKey)
  const [loading, setLoading] = useState(false)

  const schemeVal = appearance === 'system' ? 'light dark' : appearance
  const colorSchemeScript = `try { document.documentElement.style.colorScheme = ${JSON.stringify(schemeVal)}; } catch (e) {}`

  const applyMacosAppearance = useCallback(() => {
    if (!isMacos || !safeUrl) return
    webViewRef.current?.evaluate(colorSchemeScript)
  }, [colorSchemeScript, isMacos, safeUrl])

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

  useEffect(() => {
    if (!isMacos || !safeUrl) return
    const timer = setTimeout(() => {
      webViewRef.current?.evaluate(colorSchemeScript)
    }, 180)
    return () => clearTimeout(timer)
  }, [colorSchemeScript, isMacos, safeUrl, reloadKey])

  const handleLoadEnd = useCallback(() => {
    setLoading(false)
    applyMacosAppearance()
  }, [applyMacosAppearance])

  if (isMacos) {
    const effectivePreset: PreviewViewportPreset =
      viewportPreset ?? (mobileFrame ? 'mobile' : 'desktop')
    const isMobilePreset = effectivePreset === 'mobile'
    const isTabletPreset = effectivePreset === 'tablet'
    const edgeToEdge = flush && !isMobilePreset && !isTabletPreset
    const stageHeight = compact ? 320 : isMobilePreset ? 640 : flush ? 520 : 420
    const frameWidth = isMobilePreset ? 390 : isTabletPreset ? 768 : '100%'
    const appearanceScheme = appearance === 'system' ? undefined : appearance

    return (
      <div
        className="ds-workbench-stage"
        data-scheme={appearanceScheme}
        style={{
          width: '100%',
          minHeight: compact ? 260 : flush ? 460 : 320,
          borderRadius: flush ? 0 : 16,
          border: flush ? 'none' : '1px solid var(--ds-border)',
          borderBottom: '1px solid var(--ds-border)',
          padding: edgeToEdge ? 0 : isMobilePreset ? '20px 16px' : '12px',
          boxSizing: 'border-box',
        }}
      >
        {building && !safeUrl ? (
          <DisposablLoader label="Building preview" />
        ) : safeUrl ? (
          <div
            className={edgeToEdge ? undefined : 'ds-web-frame'}
            style={{
              width: frameWidth,
              maxWidth: '100%',
              height: stageHeight,
              display: 'flex',
              flexDirection: 'column',
              backgroundColor: 'var(--ds-screen)',
              overflow: 'hidden',
              borderRadius: edgeToEdge ? 0 : isMobilePreset ? 20 : 12,
              border: edgeToEdge ? 'none' : '1px solid var(--ds-border-strong)',
            }}
          >
            <WebView
              key={safeUrl}
              ref={webViewRef}
              source={safeUrl}
              script={colorSchemeScript}
              onLoadStart={() => setLoading(true)}
              onLoadEnd={handleLoadEnd}
              onError={() => setLoading(false)}
              onProcessTerminate={() => setLoading(false)}
              style={{ flex: 1, width: '100%', height: stageHeight }}
            />
          </div>
        ) : (
          <div
            className={edgeToEdge ? undefined : 'ds-web-frame'}
            style={{
              width: frameWidth,
              maxWidth: '100%',
              minHeight: compact ? 220 : isMobilePreset ? 520 : 320,
              display: 'flex',
              flexDirection: 'column',
              backgroundColor: 'var(--ds-screen)',
              overflow: 'hidden',
              borderRadius: edgeToEdge ? 0 : isMobilePreset ? 20 : 12,
              border: edgeToEdge ? 'none' : '1px solid var(--ds-border-strong)',
            }}
          >
            <DemoAppCanvas app={app} url={safeUrl} compact={compact || isMobilePreset} />
          </div>
        )}
      </div>
    )
  }

  const stageBody = (
    <>
      <div
        className="ds-row-between"
        style={{
          width: '100%',
          boxSizing: 'border-box',
          padding: flush ? '7px 14px' : '6px 8px 6px 12px',
          borderBottom: '1px solid var(--ds-border)',
          ...(isAndroid ? null : { backgroundColor: 'var(--ds-surface)' }),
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
              aria-label={isIos ? `Open ${app.name} in Safari` : `Open ${app.name} in browser`}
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
        <WebView
          key={safeUrl}
          ref={webViewRef}
          source={safeUrl}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={handleLoadEnd}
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
    </>
  )

  if (isAndroid) {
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
        {stageBody}
      </MaterialSurface>
    )
  }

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
        alignItems: 'stretch',
        justifyContent: 'flex-start',
      }}
    >
      {stageBody}
    </div>
  )
}

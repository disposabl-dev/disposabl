import { macOS } from 'one/macos'
import { URLRequest } from 'one/macos/Foundation'
import { WKWebView, WKWebViewConfiguration } from 'one/macos/WebKit'
import { useEffect, useRef, useState } from 'react'
import { DisposablLoader } from '../design/Brand'
import { DemoAppCanvas } from './DemoAppCanvas'
import type { LivePreviewProps } from './LivePreview'
import type { PreviewViewportPreset } from './previewAnnotation'

function normalizePreviewUrl(raw?: string): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString()
    }
    return null
  } catch {
    return null
  }
}

/**
 * Native macOS Live Preview Stage backed by AppKit's WKWebView via macOS.AppKitView.
 * Supports desktop full-bleed and 390px phone viewport presets, reload, and
 * light/dark appearance sync without falling back to a static placeholder.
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
  const effectivePreset: PreviewViewportPreset =
    viewportPreset ?? (mobileFrame ? 'mobile' : 'desktop')
  const safeUrl = !isDemo ? normalizePreviewUrl(url) : null

  const [webView, setWebView] = useState<WKWebView | null>(null)
  const [webViewError, setWebViewError] = useState(false)
  const lastReloadRef = useRef(reloadKey)

  useEffect(() => {
    if (!safeUrl || webView || webViewError) return
    let cancelled = false
    void (async () => {
      try {
        const config = await WKWebViewConfiguration.init()
        const view = await WKWebView.initFrameConfiguration(
          { x: 0, y: 0, width: 640, height: 480 },
          config,
        )
        if (!cancelled) setWebView(view)
      } catch {
        if (!cancelled) setWebViewError(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [safeUrl, webView, webViewError])

  useEffect(() => {
    if (!webView || !safeUrl) return
    void webView.load(URLRequest.init(safeUrl)).catch(() => {})
  }, [webView, safeUrl])

  useEffect(() => {
    if (reloadKey === lastReloadRef.current) return
    lastReloadRef.current = reloadKey
    if (!webView || !safeUrl) return
    void webView.reload().catch(() => {})
  }, [webView, safeUrl, reloadKey])

  useEffect(() => {
    if (!webView || !safeUrl) return
    const schemeVal = appearance === 'system' ? 'light dark' : appearance
    const script = `try { document.documentElement.style.colorScheme = ${JSON.stringify(schemeVal)}; } catch (e) {}`
    const timer = setTimeout(() => {
      void webView.evaluateJavaScript(script).catch(() => {})
    }, 180)
    return () => clearTimeout(timer)
  }, [webView, safeUrl, appearance, reloadKey])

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
      ) : safeUrl && !webViewError ? (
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
          {webView ? (
            <macOS.AppKitView
              view={webView}
              style={{ flex: 1, width: '100%', height: stageHeight }}
            />
          ) : (
            <div
              style={{
                flex: 1,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <DisposablLoader label="Loading preview" />
            </div>
          )}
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
          <DemoAppCanvas app={app} url={url} compact={compact || isMobilePreset} />
        </div>
      )}
    </div>
  )
}

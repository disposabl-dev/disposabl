import { platform } from 'one'
import { WebView, type WebViewHandle } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { cn } from '@disposabl/kit/client/ui/utils'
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
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
      ? parsed.toString()
      : undefined
  } catch {
    return undefined
  }
}

const ACTION_ICON_CLASS =
  'inline-flex h-11 w-11 min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent text-ds-ink-secondary select-none transition-colors duration-[140ms] ease-ds hover:bg-ds-hover hover:text-ds-ink active:opacity-80 motion-reduce:transition-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

/**
 * Unified native Live Preview Stage for iOS, Android, and macOS powered by `WebView` from `one/ui`.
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
  const cleanHost = safeUrl ? safeUrl.replace(/^https?:\/\//i, '') : `${app.slug}.disposabl.dev`
  const webViewRef = useRef<WebViewHandle>(null)
  const prevReloadKeyRef = useRef(reloadKey)
  const [loading, setLoading] = useState(false)

  const schemeVal = appearance === 'system' ? 'light dark' : appearance
  const colorSchemeScript = `try { document.documentElement.style.colorScheme = ${JSON.stringify(schemeVal)}; } catch (e) {}`

  const applyMacosAppearance = useCallback(() => {
    if (isMacos && safeUrl) webViewRef.current?.evaluate(colorSchemeScript)
  }, [colorSchemeScript, isMacos, safeUrl])

  useEffect(() => {
    setLoading(false)
    prevReloadKeyRef.current = reloadKey
  }, [safeUrl])

  useEffect(() => {
    if (reloadKey !== prevReloadKeyRef.current) {
      prevReloadKeyRef.current = reloadKey
      webViewRef.current?.reload()
    }
  }, [reloadKey])

  useEffect(() => {
    if (!isMacos || !safeUrl) return
    const timer = setTimeout(() => webViewRef.current?.evaluate(colorSchemeScript), 180)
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
        data-scheme={appearanceScheme}
        className={cn(
          'relative flex w-full items-center justify-center overflow-hidden bg-ds-canvas box-border',
          compact ? 'min-h-[260px]' : flush ? 'min-h-[460px]' : 'min-h-[320px]',
          flush ? 'border-b border-ds-border' : 'rounded-2xl border border-ds-border',
          edgeToEdge ? 'p-0' : isMobilePreset ? 'px-4 py-5' : 'p-3',
        )}
      >
        {building && !safeUrl ? (
          <DisposablLoader label="Building preview" />
        ) : (
          <div
            className={cn(
              'flex max-w-full flex-col overflow-hidden bg-ds-screen',
              !edgeToEdge && 'border border-ds-border-strong shadow-ds-md',
              !edgeToEdge && (isMobilePreset ? 'rounded-[20px]' : 'rounded-xl'),
              !safeUrl &&
                (compact ? 'min-h-[220px]' : isMobilePreset ? 'min-h-[520px]' : 'min-h-[320px]'),
            )}
            style={{ width: frameWidth, ...(safeUrl ? { height: stageHeight } : undefined) }}
          >
            {safeUrl ? (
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
            ) : (
              <DemoAppCanvas app={app} url={safeUrl} compact={compact || isMobilePreset} />
            )}
          </div>
        )}
      </div>
    )
  }

  const mobileWebViewHeight = compact ? 260 : flush ? 360 : 340
  const stageBody = (
    <>
      <div
        className={cn(
          'flex w-full items-center justify-between gap-2 border-b border-ds-border box-border',
          flush ? 'px-3.5 py-[7px]' : 'py-1.5 pe-2 ps-3',
          !isAndroid && 'bg-ds-surface',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-[7px]">
          <PlatformIcon platform="web" size={13} />
          <span className="min-w-0 truncate text-[12.5px] font-medium text-ds-ink-secondary">
            {cleanHost}
          </span>
          {loading ? <DisposablInlineLoader /> : null}
        </div>
        {!flush && safeUrl ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              className={ACTION_ICON_CLASS}
              aria-label="Reload live preview"
              onClick={() => {
                hapticSelection()
                webViewRef.current?.reload()
              }}
            >
              <Glyph name="refresh" size={15} />
            </button>
            <button
              type="button"
              className={ACTION_ICON_CLASS}
              aria-label={isIos ? `Open ${app.name} in Safari` : `Open ${app.name} in browser`}
              onClick={() => {
                hapticSelection()
                void openExternalUrl(safeUrl)
              }}
            >
              <Glyph name="external" size={15} />
            </button>
          </div>
        ) : null}
      </div>

      {building && !safeUrl ? (
        <div className="flex min-h-[260px] flex-1 items-center justify-center">
          <DisposablLoader label="Building live preview" />
        </div>
      ) : safeUrl ? (
        <WebView
          key={safeUrl}
          ref={webViewRef}
          source={safeUrl}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={handleLoadEnd}
          onError={() => setLoading(false)}
          onProcessTerminate={() => setLoading(false)}
          style={{ width: '100%', height: mobileWebViewHeight }}
        />
      ) : (
        <div
          className={cn(
            'flex w-full flex-1 flex-col overflow-hidden bg-ds-screen',
            compact ? 'min-h-[240px]' : 'min-h-[280px]',
          )}
        >
          <DemoAppCanvas app={app} url={safeUrl} compact />
        </div>
      )}
    </>
  )

  const shellClass = cn(
    'flex w-full flex-col items-stretch overflow-hidden box-border',
    compact ? 'min-h-[300px]' : flush ? 'min-h-[380px]' : 'min-h-[360px]',
    flush
      ? 'border-b border-ds-border'
      : isAndroid
        ? 'rounded-[20px] border border-ds-border'
        : 'rounded-[18px] border border-ds-border',
  )

  return isAndroid ? (
    <MaterialSurface level="low" className={shellClass}>
      {stageBody}
    </MaterialSurface>
  ) : (
    <div className={cn('relative justify-start bg-ds-canvas p-0', shellClass)}>{stageBody}</div>
  )
}

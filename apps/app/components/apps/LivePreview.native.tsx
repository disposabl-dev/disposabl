import { platform } from 'one'
import { WebView, type WebViewHandle } from 'one/ui'
import { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablInlineLoader, DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { MaterialSurface } from '../design/MaterialSurface'
import { ActionBtn, IconBtn } from '../shared/SettingRow'
import { DemoAppCanvas } from './DemoAppCanvas'
import { isPeachHostedRuntime, NativeWebViewBoundary } from './NativeWebViewBoundary'
import { normalizePreviewUrl, previewFrameWidth, type LivePreviewProps } from './previewAnnotation'

export function LivePreview(p: LivePreviewProps) {
  const isMac = platform === 'macos'
  const isAndroid = platform === 'android'
  const appearance = p.appearance ?? 'system'
  const reloadKey = p.reloadKey ?? 0
  const compact = p.compact ?? false
  const flush = p.flush ?? false
  const safeUrl = !p.isDemo ? normalizePreviewUrl(p.url) : undefined
  const host = safeUrl ? safeUrl.replace(/^https?:\/\//i, '') : `${p.app.slug}.disposabl.dev`
  const ref = useRef<WebViewHandle>(null)
  const prevReload = useRef(reloadKey)
  const [loading, setLoading] = useState(false)
  const script = `try { document.documentElement.style.colorScheme = ${JSON.stringify(appearance === 'system' ? 'light dark' : appearance)}; } catch (e) {}`

  const onLoadEnd = useCallback(() => {
    setLoading(false)
    if (isMac && safeUrl) ref.current?.evaluate(script)
  }, [isMac, safeUrl, script])

  useEffect(() => {
    setLoading(false)
    prevReload.current = reloadKey
  }, [safeUrl])
  useEffect(() => {
    if (reloadKey === prevReload.current) return
    prevReload.current = reloadKey
    ref.current?.reload()
  }, [reloadKey])
  useEffect(() => {
    if (!isMac || !safeUrl) return
    const t = setTimeout(() => ref.current?.evaluate(script), 180)
    return () => clearTimeout(t)
  }, [isMac, reloadKey, safeUrl, script])

  const preset = p.viewportPreset ?? (p.mobileFrame ? 'mobile' : 'desktop')
  const mob = preset === 'mobile'
  const edge = flush && preset === 'desktop'
  const wvH = isMac
    ? compact
      ? 320
      : mob
        ? 640
        : flush
          ? 520
          : 420
    : compact
      ? 260
      : flush
        ? 360
        : 340
  const demoFallback = (
    <DemoAppCanvas app={p.app} url={safeUrl} compact={!isMac || compact || mob} />
  )
  const actionHeightCls = isAndroid
    ? 'min-h-12 sm:min-h-12'
    : platform === 'ios'
      ? 'min-h-11 sm:min-h-11'
      : 'min-h-11 sm:min-h-9'
  const browserLabel = platform === 'ios' ? 'Safari' : 'browser'
  const renderUnavailable = (reset?: () => void) => (
    <div
      role="status"
      className={cn(
        'flex w-full flex-1 flex-col items-center justify-center gap-3 bg-ds-canvas p-6 text-center',
        !isMac && (compact ? 'min-h-[240px]' : 'min-h-[280px]'),
      )}
    >
      <Glyph name="globe" size={24} color="var(--ds-ink-muted)" />
      <div className="flex flex-col items-center gap-1">
        <p className="m-0 text-sm font-semibold text-ds-ink">Embedded preview unavailable</p>
        <p className="m-0 max-w-[300px] text-[13px] leading-relaxed text-ds-ink-muted">
          Inline web previews aren’t supported in this runtime. Open {p.app.name} in {browserLabel}{' '}
          to inspect the live deployment.
        </p>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <ActionBtn
          variant="default"
          icon="external"
          className={cn('px-4', actionHeightCls)}
          onClick={() => {
            hapticSelection()
            void openExternalUrl(safeUrl!)
          }}
        >
          Open in {browserLabel}
        </ActionBtn>
        <ActionBtn
          variant="outline"
          icon="refresh"
          className={cn('border-ds-border-strong px-4', actionHeightCls)}
          onClick={() => {
            hapticSelection()
            reset?.()
            p.onReload?.()
          }}
        >
          Retry
        </ActionBtn>
      </div>
    </div>
  )
  const webViewUnsupported = isPeachHostedRuntime()
  const stage = safeUrl ? (
    webViewUnsupported ? (
      renderUnavailable()
    ) : (
      <NativeWebViewBoundary
        resetKey={`${safeUrl}-${reloadKey}`}
        onError={() => setLoading(false)}
        fallback={(_error, reset) => renderUnavailable(reset)}
      >
        <WebView
          key={safeUrl}
          ref={ref}
          source={safeUrl}
          script={isMac ? script : undefined}
          onLoadStart={() => setLoading(true)}
          onLoadEnd={onLoadEnd}
          onError={() => setLoading(false)}
          onProcessTerminate={() => setLoading(false)}
          style={isMac ? { flex: 1, width: '100%', height: wvH } : { width: '100%', height: wvH }}
        />
      </NativeWebViewBoundary>
    )
  ) : (
    demoFallback
  )

  if (isMac)
    return (
      <div
        data-scheme={appearance === 'system' ? undefined : appearance}
        className={cn(
          'relative box-border flex w-full items-center justify-center overflow-hidden bg-ds-canvas',
          compact ? 'min-h-[260px]' : flush ? 'min-h-[460px]' : 'min-h-[320px]',
          flush ? 'border-b border-ds-border' : 'rounded-2xl border border-ds-border',
          edge ? 'p-0' : mob ? 'px-4 py-5' : 'p-3',
        )}
      >
        {p.building && !safeUrl ? (
          <DisposablLoader label="Building preview" />
        ) : (
          <div
            className={cn(
              'flex max-w-full flex-col overflow-hidden bg-ds-screen',
              !edge && 'border border-ds-border-strong shadow-ds-md',
              !edge && (mob ? 'rounded-[20px]' : 'rounded-xl'),
              !safeUrl && (compact ? 'min-h-[220px]' : mob ? 'min-h-[520px]' : 'min-h-[320px]'),
            )}
            style={{ width: previewFrameWidth(preset), ...(safeUrl ? { height: wvH } : undefined) }}
          >
            {stage}
          </div>
        )}
      </div>
    )

  const body = (
    <>
      <div
        className={cn(
          'box-border flex w-full items-center justify-between gap-2 border-b border-ds-border',
          flush ? 'px-3.5 py-[7px]' : 'py-1.5 ps-3 pe-2',
          !isAndroid && 'bg-ds-surface',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-[7px]">
          <PlatformIcon platform="web" size={13} />
          <span className="min-w-0 truncate text-[12.5px] font-medium text-ds-ink-secondary">
            {host}
          </span>
          {loading ? <DisposablInlineLoader /> : null}
        </div>
        {!flush && safeUrl ? (
          <div className="flex shrink-0 items-center gap-0.5">
            <IconBtn
              icon="refresh"
              size={15}
              label="Reload live preview"
              className="sm:h-11 sm:w-11"
              onClick={() => {
                hapticSelection()
                ref.current?.reload()
              }}
            />
            <IconBtn
              icon="external"
              size={15}
              label={`Open ${p.app.name} in ${platform === 'ios' ? 'Safari' : 'browser'}`}
              className="sm:h-11 sm:w-11"
              onClick={() => {
                hapticSelection()
                void openExternalUrl(safeUrl)
              }}
            />
          </div>
        ) : null}
      </div>
      {p.building && !safeUrl ? (
        <div className="flex min-h-[260px] flex-1 items-center justify-center">
          <DisposablLoader label="Building live preview" />
        </div>
      ) : safeUrl ? (
        stage
      ) : (
        <div
          className={cn(
            'flex w-full flex-1 flex-col overflow-hidden bg-ds-screen',
            compact ? 'min-h-[240px]' : 'min-h-[280px]',
          )}
        >
          {stage}
        </div>
      )}
    </>
  )
  const shell = cn(
    'box-border flex w-full flex-col items-stretch overflow-hidden',
    compact ? 'min-h-[300px]' : flush ? 'min-h-[380px]' : 'min-h-[360px]',
    flush
      ? 'border-b border-ds-border'
      : isAndroid
        ? 'rounded-[20px] border border-ds-border'
        : 'rounded-[18px] border border-ds-border',
  )
  return isAndroid ? (
    <MaterialSurface level="low" className={shell}>
      {body}
    </MaterialSurface>
  ) : (
    <div className={cn('relative justify-start bg-ds-canvas p-0', shell)}>{body}</div>
  )
}

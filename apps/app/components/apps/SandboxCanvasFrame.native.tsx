import { cn } from '@disposabl/kit/client/ui/utils'
import { platform } from 'one'
import { WebView, type WebViewHandle } from 'one/ui'
import { useEffect, useRef, useState } from 'react'
import { hapticSelection, openExternalUrl } from '../../lib/native'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { ActionBtn } from '../shared/SettingRow'
import { isPeachHostedRuntime, NativeWebViewBoundary } from './NativeWebViewBoundary'
import { normalizePreviewUrl } from './previewAnnotation'
import { SandboxCanvasStandby, type SandboxCanvasFrameProps } from './SandboxCanvasStandby'

export type { SandboxCanvasFrameProps } from './SandboxCanvasStandby'

export function SandboxCanvasFrame({
  url,
  appId,
  boardReady,
  boardStarting,
  reloadKey,
  onRetry,
}: SandboxCanvasFrameProps) {
  const safeUrl = normalizePreviewUrl(url ?? undefined)
  const frameKey = `${safeUrl ?? ''}\0${appId ?? ''}`
  const ref = useRef<WebViewHandle>(null)
  const prevFrameKey = useRef(frameKey)
  const prevReload = useRef(reloadKey)
  const prevBoardReady = useRef(boardReady)
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [unavailableKey, setUnavailableKey] = useState<string | null>(null)
  const unavailableKeyRef = useRef<string | null>(null)
  const hasLoadedRef = useRef(false)
  const erroredInEventRef = useRef(false)
  const [attempt, setAttempt] = useState(0)
  const boundaryKey = `${safeUrl ?? ''}-${appId ?? ''}-${attempt}`
  const peachHosted = isPeachHostedRuntime()
  const webViewUnavailable = peachHosted || unavailableKey === boundaryKey

  useEffect(() => {
    const keyChanged = frameKey !== prevFrameKey.current
    const reloadChanged = reloadKey !== prevReload.current
    const readyChanged = boardReady !== prevBoardReady.current
    prevFrameKey.current = frameKey
    prevReload.current = reloadKey
    prevBoardReady.current = boardReady
    setFailed(false)
    if (keyChanged || reloadChanged || readyChanged || !boardReady) {
      hasLoadedRef.current = false
      erroredInEventRef.current = false
    }
    if (!peachHosted && !hasLoadedRef.current && unavailableKeyRef.current !== boundaryKey) {
      setLoading(Boolean(safeUrl && boardReady))
    } else if (peachHosted || !boardReady) {
      setLoading(false)
    }
    if (reloadChanged && !keyChanged && boardReady && !peachHosted) {
      if (ref.current) ref.current.reload()
      else {
        unavailableKeyRef.current = null
        setUnavailableKey(null)
        setAttempt((n) => n + 1)
      }
    }
  }, [safeUrl, appId, boardReady, reloadKey, frameKey, boundaryKey, peachHosted])

  if (!safeUrl || !boardReady) {
    return <SandboxCanvasStandby boardStarting={boardStarting} onRetry={onRetry} />
  }

  const handleRetry = () => {
    setFailed(false)
    hasLoadedRef.current = false
    erroredInEventRef.current = false
    unavailableKeyRef.current = null
    setUnavailableKey(null)
    setLoading(!peachHosted)
    setAttempt((n) => n + 1)
    if (!peachHosted) ref.current?.reload()
    onRetry?.()
  }

  const actionHeightCls =
    platform === 'android'
      ? 'min-h-12 sm:min-h-12'
      : platform === 'ios'
        ? 'min-h-11 sm:min-h-11'
        : 'min-h-11 sm:min-h-9'

  const renderUnavailable = (reset?: () => void) => (
    <div
      role="status"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-ds-canvas p-6 text-center"
    >
      <Glyph name="globe" size={24} color="var(--ds-ink-muted)" />
      <div className="flex flex-col items-center gap-1">
        <p className="m-0 text-sm font-semibold text-ds-ink">Embedded Canvas unavailable</p>
        <p className="m-0 max-w-[320px] text-[13px] leading-relaxed text-ds-ink-muted">
          Inline web previews aren’t supported in this runtime. Open Disposabl Canvas in your
          browser to inspect live screens.
        </p>
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
        <ActionBtn
          variant="default"
          icon="external"
          className={cn('px-4', actionHeightCls)}
          onClick={() => {
            hapticSelection()
            void openExternalUrl(safeUrl)
          }}
        >
          Open Canvas in browser
        </ActionBtn>
        <ActionBtn
          variant="outline"
          icon="refresh"
          className={cn('border-ds-border-strong px-4', actionHeightCls)}
          onClick={() => {
            reset?.()
            handleRetry()
          }}
        >
          Retry
        </ActionBtn>
      </div>
    </div>
  )

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-canvas">
      {loading && !failed && !webViewUnavailable ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-3 end-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-ds-border-strong bg-ds-surface px-2.5 py-1 text-[11px] font-medium text-ds-ink-secondary shadow-ds-sm"
        >
          <DisposablInlineLoader />
          <span>Loading Canvas</span>
        </div>
      ) : null}
      {peachHosted ? (
        renderUnavailable()
      ) : failed ? (
        <div
          role="alert"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 bg-ds-canvas p-6 text-center"
        >
          <Glyph name="alert" size={24} color="var(--ds-error)" />
          <div className="flex flex-col items-center gap-1">
            <p className="m-0 text-sm font-semibold text-ds-ink">Could not load Disposabl Canvas</p>
            <p className="m-0 max-w-[300px] text-[13px] leading-relaxed text-ds-ink-muted">
              The preview connection was interrupted. Retry to reconnect to your running sandbox.
            </p>
          </div>
          <ActionBtn
            variant="outline"
            icon="refresh"
            className={cn('mt-1 border-ds-border-strong px-4', actionHeightCls)}
            onClick={handleRetry}
          >
            Retry
          </ActionBtn>
        </div>
      ) : (
        <NativeWebViewBoundary
          resetKey={boundaryKey}
          onError={() => {
            unavailableKeyRef.current = boundaryKey
            setUnavailableKey(boundaryKey)
            setLoading(false)
          }}
          fallback={(_error, reset) => renderUnavailable(reset)}
        >
          <WebView
            key={boundaryKey}
            ref={ref}
            source={safeUrl}
            onLoadStart={() => {
              erroredInEventRef.current = false
              setFailed(false)
              unavailableKeyRef.current = null
              setUnavailableKey(null)
              // WKWebView fires onLoadStart on same-document SPA history.replaceState updates
              // without a matching onLoadEnd; only show the pill before initial load finishes.
              if (!hasLoadedRef.current) setLoading(true)
            }}
            onLoadEnd={() => {
              if (erroredInEventRef.current) {
                // One's dispatchWebViewEvent calls onError then onLoadEnd synchronously on
                // onLoadingError; do not treat an error/cancel completion as a finished load.
                erroredInEventRef.current = false
                setLoading(false)
                return
              }
              hasLoadedRef.current = true
              setLoading(false)
            }}
            onError={(description) => {
              erroredInEventRef.current = true
              setLoading(false)
              const cancelled =
                typeof description === 'string' &&
                /(?:cancel(?:led|ed)|NSURLErrorDomain[^)]*-999\b|\berror\s+-999\b)/i.test(
                  description,
                )
              if (cancelled) return
              hasLoadedRef.current = false
              setFailed(true)
            }}
            onProcessTerminate={() => {
              hasLoadedRef.current = false
              erroredInEventRef.current = false
              setLoading(false)
              setFailed(true)
            }}
            style={{ flex: 1, width: '100%', height: '100%' }}
          />
        </NativeWebViewBoundary>
      )}
    </div>
  )
}

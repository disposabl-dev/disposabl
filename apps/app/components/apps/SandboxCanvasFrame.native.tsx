import { cn } from '@disposabl/kit/client/ui/utils'
import { platform } from 'one'
import { WebView, type WebViewHandle } from 'one/ui'
import { useEffect, useRef, useState } from 'react'
import { DisposablInlineLoader } from '../design/Brand'
import { Glyph } from '../design/Icons'
import { ActionBtn } from '../shared/SettingRow'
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
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const keyChanged = frameKey !== prevFrameKey.current
    const reloadChanged = reloadKey !== prevReload.current
    prevFrameKey.current = frameKey
    prevReload.current = reloadKey
    setFailed(false)
    setLoading(Boolean(safeUrl))
    if (reloadChanged && !keyChanged) {
      if (ref.current) ref.current.reload()
      else setAttempt((n) => n + 1)
    }
  }, [safeUrl, appId, reloadKey, frameKey])

  if (!safeUrl || !boardReady) {
    return <SandboxCanvasStandby boardStarting={boardStarting} onRetry={onRetry} />
  }

  const handleRetry = () => {
    setFailed(false)
    setLoading(true)
    setAttempt((n) => n + 1)
    ref.current?.reload()
    onRetry?.()
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-canvas">
      {loading && !failed ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-3 end-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-ds-border-strong bg-ds-surface px-2.5 py-1 text-[11px] font-medium text-ds-ink-secondary shadow-ds-sm"
        >
          <DisposablInlineLoader />
          <span>Loading Canvas</span>
        </div>
      ) : null}
      {failed ? (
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
            className={cn(
              'mt-1 border-ds-border-strong px-4',
              platform === 'android'
                ? 'min-h-12 sm:min-h-12'
                : platform === 'ios'
                  ? 'min-h-11 sm:min-h-11'
                  : 'min-h-11 sm:min-h-9',
            )}
            onClick={handleRetry}
          >
            Retry
          </ActionBtn>
        </div>
      ) : (
        <WebView
          key={`${safeUrl}-${appId ?? ''}-${attempt}`}
          ref={ref}
          source={safeUrl}
          onLoadStart={() => {
            setFailed(false)
            setLoading(true)
          }}
          onLoadEnd={() => setLoading(false)}
          onError={() => {
            setLoading(false)
            setFailed(true)
          }}
          onProcessTerminate={() => {
            setLoading(false)
            setFailed(true)
          }}
          style={{ flex: 1, width: '100%', height: '100%' }}
        />
      )}
    </div>
  )
}

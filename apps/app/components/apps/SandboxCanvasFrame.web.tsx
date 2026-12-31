import { useEffect, useState } from 'react'
import { DisposablInlineLoader } from '../design/Brand'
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
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    setLoading(true)
  }, [safeUrl, appId, reloadKey, boardReady])

  if (!safeUrl || !boardReady) {
    return <SandboxCanvasStandby boardStarting={boardStarting} onRetry={onRetry} />
  }
  return (
    <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-canvas">
      {loading ? (
        <div
          role="status"
          aria-live="polite"
          className="pointer-events-none absolute top-3 end-3 z-10 inline-flex items-center gap-1.5 rounded-full border border-ds-border-strong bg-ds-surface px-2.5 py-1 text-[11px] font-medium text-ds-ink-secondary shadow-ds-sm"
        >
          <DisposablInlineLoader />
          <span>Loading Canvas</span>
        </div>
      ) : null}
      <iframe
        key={`studio-canvas-${safeUrl}-${appId ?? ''}-${reloadKey}`}
        src={safeUrl}
        aria-label="Disposabl Canvas"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals"
        allow="clipboard-read; clipboard-write"
        onLoad={() => setLoading(false)}
        onError={() => setLoading(false)}
        className="block h-full min-h-0 w-full flex-1 border-0 bg-ds-canvas"
      />
    </div>
  )
}

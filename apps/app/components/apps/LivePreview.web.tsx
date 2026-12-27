import { useEffect, useRef, useState } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import { DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { DemoAppCanvas } from './DemoAppCanvas'
import type { LivePreviewProps } from './LivePreview'
import {
  buildSmoothStrokePath,
  computeStrokeBounds,
  formatAnnotationPrompt,
  type AnnotationPoint,
  type PickedPreviewElement,
  type PreviewAnnotationDraft,
  type PreviewViewportPreset,
} from './previewAnnotation'

function inspectDomElementAt(
  doc: Document | null | undefined,
  x: number,
  y: number,
  offsetX = 0,
  offsetY = 0,
): PickedPreviewElement | null {
  if (!doc) return null
  try {
    const el = doc.elementFromPoint(x, y)
    if (!el || !(el instanceof HTMLElement || el instanceof SVGElement)) return null
    const r = el.getBoundingClientRect()
    const tagName = el.tagName.toLowerCase()
    const aria = el.getAttribute('aria-label')
    const cls =
      typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : ''
    const selector = el.id
      ? `${tagName}#${el.id}`
      : aria
        ? `${tagName}[aria-label="${aria.slice(0, 32)}"]`
        : `${tagName}${cls}`
    let componentName: string | null = null
    const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))
    if (fiberKey) {
      let cur = (el as unknown as Record<string, unknown>)[fiberKey] as
        { type?: unknown; return?: unknown } | undefined
      for (let i = 0; i < 8 && cur; i++) {
        const t = cur.type as
          (((...args: unknown[]) => unknown) & { displayName?: string; name?: string }) | undefined
        if (typeof t === 'function' && (t.displayName || t.name)) {
          componentName = t.displayName || t.name || null
          break
        }
        cur = cur.return as { type?: unknown; return?: unknown } | undefined
      }
    }
    const textRaw = (aria || el.textContent || '').trim().replace(/\s+/g, ' ')
    const cs = doc.defaultView?.getComputedStyle(el)
    return {
      tagName,
      selector,
      componentName,
      textPreview: textRaw ? textRaw.slice(0, 48) : null,
      styles: cs
        ? `font=${cs.fontSize}/${cs.fontWeight}, color=${cs.color}, bg=${cs.backgroundColor}, pad=${cs.padding}, radius=${cs.borderRadius}`
        : null,
      rect: {
        x: Math.round(r.left - offsetX),
        y: Math.round(r.top - offsetY),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
    }
  } catch {
    return null
  }
}

const BTN_BASE =
  'inline-flex shrink-0 cursor-pointer items-center justify-center font-sans select-none transition-colors duration-[140ms] ease-ds motion-reduce:transition-none active:opacity-80 disabled:cursor-default disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-focus'

/**
 * Disposabl Live Preview Stage (Web & macOS):
 * Live deployed Web app viewport (Desktop, Tablet 768px, or Mobile 390px) with optional
 * Light/Dark appearance preview and interactive Annotate / Element Pick mode.
 */
export function LivePreview({
  app,
  url,
  building,
  mobileFrame = false,
  viewportPreset,
  appearance = 'system',
  annotateMode = false,
  onSendAnnotation,
  onDraftAnnotation,
  onExitAnnotate,
  canvasMode = false,
  chatActive = false,
  reloadKey = 0,
  onExitCanvas,
  isDemo = false,
  compact = false,
  flush = false,
}: LivePreviewProps) {
  const effectivePreset: PreviewViewportPreset =
    viewportPreset ?? (mobileFrame ? 'mobile' : 'desktop')
  const canRenderIframe = Boolean(url && !isDemo)
  const cleanHost = url ? url.replace(/^https?:\/\//, '') : `${app.slug}.disposabl.dev`
  const stageRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)

  const [drawingPoints, setDrawingPoints] = useState<AnnotationPoint[]>([])
  const [isDrawing, setIsDrawing] = useState(false)
  const [draft, setDraft] = useState<PreviewAnnotationDraft | null>(null)
  const [note, setNote] = useState('')

  useEffect(() => {
    if (!annotateMode) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      if (draft) {
        setDraft(null)
        setNote('')
      } else {
        onExitAnnotate?.()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [annotateMode, draft, onExitAnnotate])

  useEffect(() => {
    if (!annotateMode) {
      setDrawingPoints([])
      setIsDrawing(false)
      setDraft(null)
      setNote('')
    }
  }, [annotateMode, url, effectivePreset])

  useEffect(() => {
    const frame = iframeRef.current
    if (!frame) return
    try {
      const doc = frame.contentDocument
      if (doc?.documentElement) {
        doc.documentElement.style.colorScheme = appearance === 'system' ? 'light dark' : appearance
      }
    } catch {
      /* cross-origin iframe */
    }
    try {
      frame.contentWindow?.postMessage({ type: 'disposabl:appearance', value: appearance }, '*')
    } catch {
      /* ignore */
    }
  }, [appearance, url, reloadKey])

  if (canvasMode) {
    return (
      <div
        className={cn(
          'relative flex w-full flex-col items-center justify-center gap-3.5 overflow-hidden bg-ds-canvas p-6 text-center box-border',
          compact ? 'min-h-[300px]' : flush ? 'min-h-[420px]' : 'min-h-[320px]',
          flush ? 'border-b border-ds-border' : 'rounded-2xl border border-ds-border',
        )}
      >
        <div className="inline-flex items-center gap-2 rounded-full border border-ds-border-strong bg-ds-surface px-[11px] py-[5px] text-xs font-semibold text-ds-ink">
          <PlatformIcon platform="ios" size={13} />
          <PlatformIcon platform="android" size={13} />
          <span>Devices</span>
        </div>
        <div className="max-w-[360px] text-[13.5px] leading-normal text-ds-ink-secondary">
          {chatActive
            ? 'Live device previews are running across iPhone, Android, and iPad.'
            : 'Device previews wake automatically while a build runs in Chat.'}
        </div>
        {onExitCanvas ? (
          <button
            type="button"
            className={cn(
              BTN_BASE,
              'min-h-11 sm:min-h-8 gap-1.5 rounded-lg border border-ds-border bg-ds-surface-2 px-3 text-[12.5px] font-medium text-ds-ink hover:bg-ds-surface-3',
            )}
            onClick={onExitCanvas}
          >
            <PlatformIcon platform="web" size={13.5} />
            <span>Back to Web Preview</span>
          </button>
        ) : null}
      </div>
    )
  }

  const frameWidth =
    effectivePreset === 'mobile' ? 390 : effectivePreset === 'tablet' ? 768 : '100%'
  const edgeToEdge = flush && effectivePreset === 'desktop'
  const appearanceScheme = appearance === 'system' ? undefined : appearance

  const getLocalPoint = (clientX: number, clientY: number): AnnotationPoint => {
    const rect = stageRef.current?.getBoundingClientRect()
    if (!rect) return { x: 0, y: 0 }
    return {
      x: Math.max(0, Math.min(rect.width, clientX - rect.left)),
      y: Math.max(0, Math.min(rect.height, clientY - rect.top)),
    }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!annotateMode || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setDraft(null)
    setDrawingPoints([getLocalPoint(e.clientX, e.clientY)])
    setIsDrawing(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing) return
    const pt = getLocalPoint(e.clientX, e.clientY)
    setDrawingPoints((prev) => {
      const last = prev[prev.length - 1]
      return last && Math.hypot(pt.x - last.x, pt.y - last.y) < 3 ? prev : [...prev, pt]
    })
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing) return
    setIsDrawing(false)
    const rect = stageRef.current?.getBoundingClientRect()
    const endPt = getLocalPoint(e.clientX, e.clientY)
    const pts = drawingPoints.length ? [...drawingPoints, endPt] : [endPt]
    let element: PickedPreviewElement | null = null

    if (canRenderIframe && iframeRef.current) {
      try {
        element = inspectDomElementAt(iframeRef.current.contentDocument, endPt.x, endPt.y)
      } catch {
        element = null
      }
    } else if (stageRef.current && rect) {
      const overlayEl = e.currentTarget
      const prevEvents = overlayEl.style.pointerEvents
      overlayEl.style.pointerEvents = 'none'
      element = inspectDomElementAt(document, e.clientX, e.clientY, rect.left, rect.top)
      overlayEl.style.pointerEvents = prevEvents
    }

    const bounds =
      pts.length <= 2 && element && element.rect.width > 8 && element.rect.height > 8
        ? element.rect
        : computeStrokeBounds(pts, 10)

    setDraft({
      points: pts,
      bounds,
      viewportWidth: rect?.width ?? 390,
      viewportHeight: rect?.height ?? 440,
      element,
    })
  }

  const submitAnnotation = (mode: 'send' | 'draft') => {
    if (!draft || !note.trim()) return
    const prompt = formatAnnotationPrompt({
      appName: app.name,
      url: url ?? `https://${cleanHost}`,
      viewportPreset: effectivePreset,
      appearance,
      note,
      draft,
    })
    if (mode === 'send') onSendAnnotation?.(prompt)
    else onDraftAnnotation?.(prompt)
    setDraft(null)
    setDrawingPoints([])
    setNote('')
    onExitAnnotate?.()
  }

  const activePoints = draft ? draft.points : drawingPoints
  const strokeD = buildSmoothStrokePath(activePoints)

  return (
    <div
      className={cn(
        'relative flex w-full flex-col items-center justify-center overflow-hidden bg-ds-canvas box-border',
        compact ? 'min-h-[320px]' : flush ? 'min-h-[520px]' : 'min-h-[340px]',
        flush ? 'border-b border-ds-border' : 'rounded-2xl border border-ds-border',
        edgeToEdge ? 'p-0' : flush ? 'px-[18px] pb-[18px] pt-3.5' : 'px-3.5 pb-3.5 pt-3',
      )}
    >
      <div
        className={cn(
          'mx-auto flex max-w-full flex-col transition-[width] duration-[180ms] ease-ds motion-reduce:transition-none',
          compact ? 'h-[300px]' : flush ? 'h-[520px]' : 'h-[320px]',
          edgeToEdge ? 'gap-0' : 'gap-[7px]',
        )}
        style={{ width: frameWidth }}
      >
        <div
          className={cn(
            'flex items-center justify-between gap-2 bg-ds-bg font-mono text-[11px] text-ds-ink-muted',
            edgeToEdge ? 'border-b border-ds-border px-3.5 py-2' : 'px-0.5',
          )}
        >
          <div className="flex min-w-0 items-center gap-[7px]">
            <PlatformIcon platform="web" size={12.5} />
            <span className="truncate">{cleanHost}</span>
          </div>
          {annotateMode || appearance !== 'system' || effectivePreset !== 'desktop' ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {effectivePreset !== 'desktop' ? (
                <span>{effectivePreset === 'mobile' ? '390px' : '768px'}</span>
              ) : null}
              {appearance !== 'system' ? <span>{appearance}</span> : null}
              {annotateMode ? (
                <button
                  type="button"
                  className={cn(
                    BTN_BASE,
                    'min-h-6 gap-1 rounded-full border-0 bg-ds-coral-soft px-2 text-[11.5px] font-semibold text-ds-coral',
                  )}
                  aria-label="Exit annotate mode"
                  onClick={() => onExitAnnotate?.()}
                >
                  <span>Annotate</span>
                  <Glyph name="close" size={10} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div
          ref={stageRef}
          className={cn(
            'relative flex min-h-0 flex-1 flex-col overflow-hidden',
            !edgeToEdge && 'rounded-[14px] border border-ds-border-strong shadow-ds-md',
            appearance === 'dark'
              ? 'bg-black'
              : appearance === 'light'
                ? 'bg-white'
                : 'bg-ds-screen',
          )}
          style={appearanceScheme ? { colorScheme: appearanceScheme } : undefined}
        >
          {canRenderIframe && url ? (
            <iframe
              ref={iframeRef}
              key={`web-${url}-${reloadKey}`}
              src={url}
              aria-label={`${app.name} web live preview`}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              className={cn(
                'block w-full flex-1 border-0',
                appearance === 'dark' ? 'bg-black' : 'bg-white',
              )}
              style={appearanceScheme ? { colorScheme: appearanceScheme } : undefined}
            />
          ) : building && !url ? (
            <div className="flex flex-1 items-center justify-center p-5">
              <DisposablLoader label="Building live preview" />
            </div>
          ) : (
            <DemoAppCanvas app={app} url={url} compact={compact || effectivePreset === 'mobile'} />
          )}

          {annotateMode ? (
            <div
              role="region"
              aria-label="Design annotation canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              className="absolute inset-0 z-20 cursor-crosshair touch-none bg-[rgba(16,26,50,0.04)]"
            >
              <svg width="100%" height="100%" className="pointer-events-none absolute inset-0">
                {draft ? (
                  <rect
                    x={draft.bounds.x}
                    y={draft.bounds.y}
                    width={draft.bounds.width}
                    height={draft.bounds.height}
                    rx={6}
                    fill="rgba(255, 107, 87, 0.12)"
                    stroke="#ff6b57"
                    strokeWidth={2}
                    strokeDasharray="5 3"
                  />
                ) : null}
                {strokeD && activePoints.length > 2 ? (
                  <path
                    d={strokeD}
                    fill="none"
                    stroke="#ff6b57"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                ) : null}
              </svg>

              {!draft && !isDrawing ? (
                <div className="pointer-events-none absolute bottom-3 start-3 rounded-full border border-ds-border-strong bg-ds-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink">
                  Click an element or drag to circle a region
                </div>
              ) : null}

              {draft ? (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  className="absolute inset-x-2.5 bottom-2.5 z-[25] flex flex-col gap-2 rounded-xl border border-ds-border-strong bg-ds-surface p-2.5 shadow-[0_10px_28px_rgba(0,0,0,0.28)]"
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-ds-ink-secondary">
                    <span className="truncate">
                      {draft.element
                        ? `${draft.element.componentName ? `<${draft.element.componentName}> ` : ''}${draft.element.selector}`
                        : `Region ${draft.bounds.width}×${draft.bounds.height}px @ (${draft.bounds.x}, ${draft.bounds.y})`}
                    </span>
                    <button
                      type="button"
                      className={cn(
                        BTN_BASE,
                        'h-[22px] w-[22px] rounded-md border-0 bg-transparent text-ds-ink-secondary hover:bg-ds-hover hover:text-ds-ink',
                      )}
                      aria-label="Clear annotation"
                      onClick={() => {
                        setDraft(null)
                        setDrawingPoints([])
                        setNote('')
                      }}
                    >
                      <Glyph name="close" size={11} />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={note}
                      autoFocus
                      aria-label="Design fix note"
                      placeholder="Describe the design fix for the agent..."
                      onChange={(e) => setNote(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && note.trim()) {
                          e.preventDefault()
                          submitAnnotation('send')
                        } else if (e.key === 'Escape') {
                          setDraft(null)
                          setDrawingPoints([])
                        }
                      }}
                      className="h-8 min-w-0 flex-1 rounded-lg border border-ds-border-strong bg-ds-bg px-2.5 text-[12.5px] text-ds-ink caret-ds-ink focus:outline-none"
                    />
                    <button
                      type="button"
                      className={cn(
                        BTN_BASE,
                        'h-8 rounded-lg border border-ds-border bg-ds-surface-2 px-2.5 text-xs font-medium text-ds-ink hover:bg-ds-surface-3',
                      )}
                      aria-label="Add annotation to chat draft"
                      disabled={!note.trim()}
                      onClick={() => submitAnnotation('draft')}
                    >
                      Draft
                    </button>
                    <button
                      type="button"
                      className={cn(
                        BTN_BASE,
                        'h-8 gap-[5px] rounded-lg border-0 bg-ds-inverse px-[11px] text-xs font-medium text-ds-inverse-ink hover:opacity-90',
                      )}
                      aria-label="Send annotation to chat agent"
                      disabled={!note.trim()}
                      onClick={() => submitAnnotation('send')}
                    >
                      <Glyph name="send" size={11.5} />
                      <span>Send</span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  )
}

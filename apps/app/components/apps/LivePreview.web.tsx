import { useEffect, useRef, useState } from 'react'
import type { AppItem } from '../../lib/types'
import { DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { DemoAppCanvas } from './DemoAppCanvas'
import {
  buildSmoothStrokePath,
  computeStrokeBounds,
  formatAnnotationPrompt,
  type AnnotationPoint,
  type PickedPreviewElement,
  type PreviewAnnotationDraft,
  type PreviewAppearance,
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
    const id = el.id ? `#${el.id}` : ''
    const cls =
      typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : ''
    const selector = id
      ? `${tagName}${id}`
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
    const styles = cs
      ? `font=${cs.fontSize}/${cs.fontWeight}, color=${cs.color}, bg=${cs.backgroundColor}, pad=${cs.padding}, radius=${cs.borderRadius}`
      : null
    return {
      tagName,
      selector,
      componentName,
      textPreview: textRaw ? textRaw.slice(0, 48) : null,
      styles,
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

/**
 * Disposabl Live Preview Stage (Web & macOS):
 * - Defaults to the live deployed Web app viewport (Desktop, Tablet 768px, or Mobile 390px)
 *   with optional Light/Dark appearance preview and interactive Annotate / Element Pick mode
 *   that sends structured design feedback directly to Chat for agent hill-climbing.
 * - Live 10-device Disposabl Canvas is only surfaced when an active chat/sandbox is running.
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
}: {
  app: AppItem
  url?: string
  building?: boolean
  mobileFrame?: boolean
  viewportPreset?: PreviewViewportPreset
  appearance?: PreviewAppearance
  annotateMode?: boolean
  onSendAnnotation?: (prompt: string) => void
  onDraftAnnotation?: (prompt: string) => void
  onExitAnnotate?: () => void
  canvasMode?: boolean
  chatActive?: boolean
  reloadKey?: number
  onReload?: () => void
  onExitCanvas?: () => void
  isDemo?: boolean
  compact?: boolean
  flush?: boolean
}) {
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

  // Sync light/dark override into same-origin iframes and broadcast via postMessage for cross-origin apps.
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
          <span>Devices</span>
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
            ? 'Live device previews are running across iPhone, Android, and iPad.'
            : 'Device previews wake automatically while a build runs in Chat.'}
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
    const pt = getLocalPoint(e.clientX, e.clientY)
    setDraft(null)
    setDrawingPoints([pt])
    setIsDrawing(true)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDrawing) return
    const pt = getLocalPoint(e.clientX, e.clientY)
    setDrawingPoints((prev) => {
      const last = prev[prev.length - 1]
      if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 3) return prev
      return [...prev, pt]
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
      // Demo canvas lives in the same DOM; temporarily hide overlay to pick the element underneath.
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
      className="ds-workbench-stage"
      style={{
        width: '100%',
        minHeight: compact ? 320 : flush ? 520 : 340,
        borderRadius: flush ? 0 : 16,
        border: flush ? 'none' : '1px solid var(--ds-border)',
        borderBottom: '1px solid var(--ds-border)',
        padding: edgeToEdge ? 0 : flush ? '14px 18px 18px' : '12px 14px 14px',
        flexDirection: 'column',
      }}
    >
      <div
        style={{
          width: frameWidth,
          maxWidth: '100%',
          height: compact ? 300 : flush ? 520 : 320,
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
            justifyContent: 'space-between',
            gap: 8,
            padding: edgeToEdge ? '8px 14px' : '0 2px',
            borderBottom: edgeToEdge ? '1px solid var(--ds-border)' : 'none',
            fontSize: 11,
            fontFamily: 'var(--app-font-mono)',
            color: 'var(--ds-ink-muted)',
            backgroundColor: 'var(--ds-bg)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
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
          {annotateMode || appearance !== 'system' || effectivePreset !== 'desktop' ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
              {effectivePreset !== 'desktop' ? (
                <span>{effectivePreset === 'mobile' ? '390px' : '768px'}</span>
              ) : null}
              {appearance !== 'system' ? <span>{appearance}</span> : null}
              {annotateMode ? (
                <button
                  type="button"
                  className="ds-btn"
                  aria-label="Exit annotate mode"
                  onClick={() => onExitAnnotate?.()}
                  style={{
                    minHeight: 24,
                    padding: '0 8px',
                    borderRadius: 999,
                    backgroundColor: 'var(--ds-coral-soft)',
                    color: 'var(--ds-coral)',
                    fontSize: 11.5,
                    fontWeight: 650,
                    gap: 4,
                  }}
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
          className={edgeToEdge ? undefined : 'ds-web-frame'}
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            backgroundColor:
              appearance === 'dark'
                ? '#000000'
                : appearance === 'light'
                  ? '#ffffff'
                  : 'var(--ds-screen)',
            colorScheme: appearanceScheme,
            overflow: 'hidden',
          }}
        >
          {canRenderIframe && url ? (
            <iframe
              ref={iframeRef}
              key={`web-${url}-${reloadKey}`}
              src={url}
              aria-label={`${app.name} web live preview`}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              style={{
                flex: 1,
                width: '100%',
                border: 0,
                display: 'block',
                colorScheme: appearanceScheme,
                backgroundColor: appearance === 'dark' ? '#000000' : '#ffffff',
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
            <DemoAppCanvas app={app} url={url} compact={compact || effectivePreset === 'mobile'} />
          )}

          {annotateMode ? (
            <div
              role="region"
              aria-label="Design annotation canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              style={{
                position: 'absolute',
                inset: 0,
                cursor: 'crosshair',
                zIndex: 20,
                touchAction: 'none',
                backgroundColor: 'rgba(16, 26, 50, 0.04)',
              }}
            >
              <svg
                width="100%"
                height="100%"
                style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
              >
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
                <div
                  style={{
                    position: 'absolute',
                    left: 12,
                    bottom: 12,
                    padding: '6px 10px',
                    borderRadius: 999,
                    backgroundColor: 'var(--ds-surface)',
                    border: '1px solid var(--ds-border-strong)',
                    color: 'var(--ds-ink)',
                    fontSize: 11.5,
                    fontWeight: 550,
                    pointerEvents: 'none',
                  }}
                >
                  Click an element or drag to circle a region
                </div>
              ) : null}

              {draft ? (
                <div
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    left: 10,
                    right: 10,
                    bottom: 10,
                    padding: 10,
                    borderRadius: 12,
                    backgroundColor: 'var(--ds-surface)',
                    border: '1px solid var(--ds-border-strong)',
                    boxShadow: '0 10px 28px rgba(0,0,0,0.28)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    zIndex: 25,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      fontSize: 11,
                      fontFamily: 'var(--app-font-mono)',
                      color: 'var(--ds-ink-secondary)',
                    }}
                  >
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {draft.element
                        ? `${draft.element.componentName ? `<${draft.element.componentName}> ` : ''}${draft.element.selector}`
                        : `Region ${draft.bounds.width}×${draft.bounds.height}px @ (${draft.bounds.x}, ${draft.bounds.y})`}
                    </span>
                    <button
                      type="button"
                      className="ds-btn ds-ghost-icon"
                      aria-label="Clear annotation"
                      onClick={() => {
                        setDraft(null)
                        setDrawingPoints([])
                        setNote('')
                      }}
                      style={{ width: 22, height: 22, minWidth: 22, minHeight: 22 }}
                    >
                      <Glyph name="close" size={11} />
                    </button>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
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
                      style={{
                        flex: 1,
                        minWidth: 0,
                        height: 32,
                        padding: '0 10px',
                        borderRadius: 8,
                        border: '1px solid var(--ds-border-strong)',
                        backgroundColor: 'var(--ds-bg)',
                        color: 'var(--ds-ink)',
                        fontSize: 12.5,
                      }}
                    />
                    <button
                      type="button"
                      className="ds-btn ds-secondary-pill"
                      aria-label="Add annotation to chat draft"
                      disabled={!note.trim()}
                      onClick={() => submitAnnotation('draft')}
                      style={{ height: 32, padding: '0 10px', fontSize: 12 }}
                    >
                      Draft
                    </button>
                    <button
                      type="button"
                      className="ds-btn ds-primary-pill"
                      aria-label="Send annotation to chat agent"
                      disabled={!note.trim()}
                      onClick={() => submitAnnotation('send')}
                      style={{ height: 32, padding: '0 11px', fontSize: 12, gap: 5 }}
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

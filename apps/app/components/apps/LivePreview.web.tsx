import { useEffect, useRef, useState } from 'react'
import { cn } from '@disposabl/kit/client/ui/utils'
import { DisposablLoader } from '../design/Brand'
import { Glyph, PlatformIcon } from '../design/Icons'
import { ActionBtn, IconBtn } from '../shared/SettingRow'
import { DemoAppCanvas } from './DemoAppCanvas'
import {
  buildSmoothStrokePath,
  computeStrokeBounds,
  formatAnnotationPrompt,
  previewFrameWidth,
  type AnnotationPoint,
  type LivePreviewProps,
  type PickedPreviewElement,
  type PreviewAnnotationDraft,
  type PreviewViewportPreset,
} from './previewAnnotation'

const CANVAS =
  'relative box-border flex w-full flex-col items-center justify-center overflow-hidden bg-ds-canvas'
const FRAME =
  'mx-auto flex max-w-full flex-col transition-[width] duration-[180ms] ease-ds motion-reduce:transition-none'
const BADGE_PILL =
  'inline-flex items-center gap-2 rounded-full border border-ds-border-strong bg-ds-surface px-[11px] py-[5px] text-xs font-semibold text-ds-ink'
const EXIT_PILL =
  'inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-full border-0 bg-ds-coral-soft px-2 text-[11.5px] font-semibold text-ds-coral'
const HINT_PILL =
  'pointer-events-none absolute bottom-3 start-3 rounded-full border border-ds-border-strong bg-ds-surface px-2.5 py-1.5 text-[11.5px] font-medium text-ds-ink'
const DRAFT_POP =
  'absolute inset-x-2.5 bottom-2.5 z-[25] flex flex-col gap-2 rounded-xl border border-ds-border-strong bg-ds-surface p-2.5 shadow-[0_10px_28px_rgba(0,0,0,0.28)]'
const DRAFT_INP =
  'h-8 min-w-0 flex-1 rounded-lg border border-ds-border-strong bg-ds-bg px-2.5 text-[12.5px] text-ds-ink caret-ds-ink focus:outline-none'

function inspectEl(
  doc: Document | null | undefined,
  x: number,
  y: number,
  ox = 0,
  oy = 0,
): PickedPreviewElement | null {
  try {
    const el = doc?.elementFromPoint(x, y)
    if (!el || !(el instanceof HTMLElement || el instanceof SVGElement)) return null
    const r = el.getBoundingClientRect()
    const tag = el.tagName.toLowerCase()
    const aria = el.getAttribute('aria-label')
    const cls =
      typeof el.className === 'string' && el.className.trim()
        ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}`
        : ''
    let componentName: string | null = null
    const fk = Object.keys(el).find((k) => k.startsWith('__reactFiber$'))
    for (
      let i = 0,
        cur = fk
          ? ((el as unknown as Record<string, unknown>)[fk] as
              { type?: unknown; return?: unknown } | undefined)
          : undefined;
      i < 8 && cur;
      i++, cur = cur.return as typeof cur
    ) {
      const t = cur.type as
        (((...a: unknown[]) => unknown) & { displayName?: string; name?: string }) | undefined
      if (typeof t === 'function' && (t.displayName || t.name)) {
        componentName = t.displayName || t.name || null
        break
      }
    }
    const text = (aria || el.textContent || '').trim().replace(/\s+/g, ' ')
    const cs = doc!.defaultView?.getComputedStyle(el)
    return {
      tagName: tag,
      selector: el.id
        ? `${tag}#${el.id}`
        : aria
          ? `${tag}[aria-label="${aria.slice(0, 32)}"]`
          : `${tag}${cls}`,
      componentName,
      textPreview: text ? text.slice(0, 48) : null,
      styles: cs
        ? `font=${cs.fontSize}/${cs.fontWeight}, color=${cs.color}, bg=${cs.backgroundColor}, pad=${cs.padding}, radius=${cs.borderRadius}`
        : null,
      rect: {
        x: Math.round(r.left - ox),
        y: Math.round(r.top - oy),
        width: Math.round(r.width),
        height: Math.round(r.height),
      },
    }
  } catch {
    return null
  }
}

export function LivePreview(p: LivePreviewProps) {
  const appearance = p.appearance ?? 'system'
  const annotate = p.annotateMode ?? false
  const reloadKey = p.reloadKey ?? 0
  const compact = p.compact ?? false
  const flush = p.flush ?? false
  const preset: PreviewViewportPreset = p.viewportPreset ?? (p.mobileFrame ? 'mobile' : 'desktop')
  const canIframe = Boolean(p.url && !p.isDemo)
  const host = p.url ? p.url.replace(/^https?:\/\//, '') : `${p.app.slug}.disposabl.dev`
  const stageRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const [pts, setPts] = useState<AnnotationPoint[]>([])
  const [drawing, setDrawing] = useState(false)
  const [draft, setDraft] = useState<PreviewAnnotationDraft | null>(null)
  const [note, setNote] = useState('')
  const clearDraft = () => {
    setDraft(null)
    setPts([])
    setNote('')
  }

  useEffect(() => {
    if (!annotate) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) draft ? clearDraft() : p.onExitAnnotate?.()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [annotate, draft, p.onExitAnnotate])
  useEffect(() => {
    if (!annotate) {
      setDrawing(false)
      clearDraft()
    }
  }, [annotate, p.url, preset])
  useEffect(() => {
    const f = iframeRef.current
    if (!f) return
    try {
      if (f.contentDocument?.documentElement)
        f.contentDocument.documentElement.style.colorScheme =
          appearance === 'system' ? 'light dark' : appearance
    } catch {
      /* cross-origin */
    }
    try {
      f.contentWindow?.postMessage({ type: 'disposabl:appearance', value: appearance }, '*')
    } catch {
      /* ignore */
    }
  }, [appearance, p.url, reloadKey])

  if (p.canvasMode)
    return (
      <div
        className={cn(
          CANVAS,
          'gap-3.5 p-6 text-center',
          compact ? 'min-h-[300px]' : flush ? 'min-h-[420px]' : 'min-h-[320px]',
          flush ? 'border-b border-ds-border' : 'rounded-2xl border border-ds-border',
        )}
      >
        <div className={BADGE_PILL}>
          <PlatformIcon platform="ios" size={13} />
          <PlatformIcon platform="android" size={13} />
          <span>Devices</span>
        </div>
        <div className="max-w-[360px] text-[13.5px] leading-normal text-ds-ink-secondary">
          {p.chatActive
            ? 'Live device previews are running across iPhone, Android, and iPad.'
            : 'Device previews wake automatically while a build runs in Chat.'}
        </div>
        {p.onExitCanvas ? (
          <ActionBtn variant="secondary" onClick={p.onExitCanvas}>
            <PlatformIcon platform="web" size={13.5} />
            Back to Web Preview
          </ActionBtn>
        ) : null}
      </div>
    )

  const edge = flush && preset === 'desktop'
  const scheme = appearance === 'system' ? undefined : appearance
  const localPt = (cx: number, cy: number): AnnotationPoint => {
    const r = stageRef.current?.getBoundingClientRect()
    return r
      ? {
          x: Math.max(0, Math.min(r.width, cx - r.left)),
          y: Math.max(0, Math.min(r.height, cy - r.top)),
        }
      : { x: 0, y: 0 }
  }
  const onUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drawing) return
    setDrawing(false)
    const r = stageRef.current?.getBoundingClientRect()
    const end = localPt(e.clientX, e.clientY)
    const all = pts.length ? [...pts, end] : [end]
    let element: PickedPreviewElement | null = null
    if (canIframe && iframeRef.current)
      element = inspectEl(iframeRef.current.contentDocument, end.x, end.y)
    else if (stageRef.current && r) {
      const ov = e.currentTarget
      const prev = ov.style.pointerEvents
      ov.style.pointerEvents = 'none'
      element = inspectEl(document, e.clientX, e.clientY, r.left, r.top)
      ov.style.pointerEvents = prev
    }
    const bounds =
      all.length <= 2 && element && element.rect.width > 8 && element.rect.height > 8
        ? element.rect
        : computeStrokeBounds(all, 10)
    setDraft({
      points: all,
      bounds,
      viewportWidth: r?.width ?? 390,
      viewportHeight: r?.height ?? 440,
      element,
    })
  }
  const submit = (mode: 'send' | 'draft') => {
    if (!draft || !note.trim()) return
    const prompt = formatAnnotationPrompt({
      appName: p.app.name,
      url: p.url ?? `https://${host}`,
      viewportPreset: preset,
      appearance,
      note,
      draft,
    })
    ;(mode === 'send' ? p.onSendAnnotation : p.onDraftAnnotation)?.(prompt)
    clearDraft()
    p.onExitAnnotate?.()
  }
  const activePts = draft ? draft.points : pts
  const strokeD = buildSmoothStrokePath(activePts)

  return (
    <div
      className={cn(
        CANVAS,
        compact ? 'min-h-[320px]' : flush ? 'min-h-[520px]' : 'min-h-[340px]',
        flush ? 'border-b border-ds-border' : 'rounded-2xl border border-ds-border',
        edge ? 'p-0' : flush ? 'px-[18px] pt-3.5 pb-[18px]' : 'px-3.5 pt-3 pb-3.5',
      )}
    >
      <div
        className={cn(
          FRAME,
          compact ? 'h-[300px]' : flush ? 'h-[520px]' : 'h-[320px]',
          edge ? 'gap-0' : 'gap-[7px]',
        )}
        style={{ width: previewFrameWidth(preset) }}
      >
        <div
          className={cn(
            'flex items-center justify-between gap-2 bg-ds-bg font-mono text-[11px] text-ds-ink-muted',
            edge ? 'border-b border-ds-border px-3.5 py-2' : 'px-0.5',
          )}
        >
          <div className="flex min-w-0 items-center gap-[7px]">
            <PlatformIcon platform="web" size={12.5} />
            <span className="truncate">{host}</span>
          </div>
          {annotate || appearance !== 'system' || preset !== 'desktop' ? (
            <div className="flex shrink-0 items-center gap-1.5">
              {preset !== 'desktop' ? <span>{preset === 'mobile' ? '390px' : '768px'}</span> : null}
              {appearance !== 'system' ? <span>{appearance}</span> : null}
              {annotate ? (
                <button
                  type="button"
                  aria-label="Exit annotate mode"
                  onClick={() => p.onExitAnnotate?.()}
                  className={EXIT_PILL}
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
            !edge && 'rounded-[14px] border border-ds-border-strong shadow-ds-md',
            appearance === 'dark'
              ? 'bg-black'
              : appearance === 'light'
                ? 'bg-white'
                : 'bg-ds-screen',
          )}
          style={scheme ? { colorScheme: scheme } : undefined}
        >
          {canIframe && p.url ? (
            <iframe
              ref={iframeRef}
              key={`web-${p.url}-${reloadKey}`}
              src={p.url}
              aria-label={`${p.app.name} web live preview`}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              className={cn(
                'block w-full flex-1 border-0',
                appearance === 'dark' ? 'bg-black' : 'bg-white',
              )}
              style={scheme ? { colorScheme: scheme } : undefined}
            />
          ) : p.building && !p.url ? (
            <div className="flex flex-1 items-center justify-center p-5">
              <DisposablLoader label="Building live preview" />
            </div>
          ) : (
            <DemoAppCanvas app={p.app} url={p.url} compact={compact || preset === 'mobile'} />
          )}
          {annotate ? (
            <div
              role="region"
              aria-label="Design annotation canvas"
              onPointerDown={(e) => {
                if (e.button !== 0) return
                e.currentTarget.setPointerCapture(e.pointerId)
                setDraft(null)
                setPts([localPt(e.clientX, e.clientY)])
                setDrawing(true)
              }}
              onPointerMove={(e) => {
                if (!drawing) return
                const pt = localPt(e.clientX, e.clientY)
                setPts((prev) => {
                  const last = prev[prev.length - 1]
                  return last && Math.hypot(pt.x - last.x, pt.y - last.y) < 3 ? prev : [...prev, pt]
                })
              }}
              onPointerUp={onUp}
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
                {strokeD && activePts.length > 2 ? (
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
              {!draft && !drawing ? (
                <div className={HINT_PILL}>Click an element or drag to circle a region</div>
              ) : null}
              {draft ? (
                <div onPointerDown={(e) => e.stopPropagation()} className={DRAFT_POP}>
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-ds-ink-secondary">
                    <span className="truncate">
                      {draft.element
                        ? `${draft.element.componentName ? `<${draft.element.componentName}> ` : ''}${draft.element.selector}`
                        : `Region ${draft.bounds.width}×${draft.bounds.height}px @ (${draft.bounds.x}, ${draft.bounds.y})`}
                    </span>
                    <IconBtn
                      icon="close"
                      size={11}
                      label="Clear annotation"
                      className="h-[22px] w-[22px] sm:h-[22px] sm:w-[22px]"
                      onClick={clearDraft}
                    />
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
                          submit('send')
                        } else if (e.key === 'Escape') clearDraft()
                      }}
                      className={DRAFT_INP}
                    />
                    <ActionBtn
                      variant="secondary"
                      className="h-8 min-h-8 sm:min-h-8"
                      aria-label="Add annotation to chat draft"
                      disabled={!note.trim()}
                      onClick={() => submit('draft')}
                    >
                      Draft
                    </ActionBtn>
                    <ActionBtn
                      variant="default"
                      icon="send"
                      iconSize={11.5}
                      className="h-8 min-h-8 gap-1 sm:min-h-8"
                      aria-label="Send annotation to chat agent"
                      disabled={!note.trim()}
                      onClick={() => submit('send')}
                    >
                      Send
                    </ActionBtn>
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

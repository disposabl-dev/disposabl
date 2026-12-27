import type { AppItem } from '../../lib/types'

export type PreviewViewportPreset = 'desktop' | 'tablet' | 'mobile'
export type PreviewAppearance = 'system' | 'dark' | 'light'
export type AnnotationPoint = { x: number; y: number }
export type AnnotationRect = { x: number; y: number; width: number; height: number }
export type PickedPreviewElement = {
  tagName: string
  selector: string
  componentName: string | null
  textPreview: string | null
  styles: string | null
  rect: AnnotationRect
}
export type PreviewAnnotationDraft = {
  points: AnnotationPoint[]
  bounds: AnnotationRect
  viewportWidth: number
  viewportHeight: number
  element: PickedPreviewElement | null
}
export type LivePreviewProps = {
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
}

export function normalizePreviewUrl(raw?: string): string | undefined {
  const s = raw?.trim()
  if (!s || !/^https?:\/\//i.test(s)) return undefined
  try {
    const u = new URL(s)
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : undefined
  } catch {
    return undefined
  }
}

export const previewFrameWidth = (p: PreviewViewportPreset) =>
  p === 'mobile' ? 390 : p === 'tablet' ? 768 : '100%'

export function buildSmoothStrokePath(pts: readonly AnnotationPoint[]): string {
  if (!pts.length) return ''
  const [p0] = pts
  const f = (n: number) => n.toFixed(1)
  if (pts.length === 1) return `M ${f(p0!.x)} ${f(p0!.y)} L ${f(p0!.x + 0.5)} ${f(p0!.y + 0.5)}`
  let d = `M ${f(p0!.x)} ${f(p0!.y)}`
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!
    const b = pts[i]!
    d += ` Q ${f(a.x)} ${f(a.y)} ${f((a.x + b.x) / 2)} ${f((a.y + b.y) / 2)}`
  }
  const last = pts[pts.length - 1]!
  return `${d} L ${f(last.x)} ${f(last.y)}`
}

export function computeStrokeBounds(pts: readonly AnnotationPoint[], pad = 8): AnnotationRect {
  if (!pts.length) return { x: 0, y: 0, width: 0, height: 0 }
  const xs = pts.map((p) => p.x)
  const ys = pts.map((p) => p.y)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  return {
    x: Math.max(0, Math.round(minX - pad)),
    y: Math.max(0, Math.round(minY - pad)),
    width: Math.round(Math.max(16, Math.max(...xs) - minX) + pad * 2),
    height: Math.round(Math.max(16, Math.max(...ys) - minY) + pad * 2),
  }
}

export function formatAnnotationPrompt(i: {
  appName: string
  url: string
  viewportPreset: PreviewViewportPreset
  appearance: PreviewAppearance
  note: string
  draft: PreviewAnnotationDraft
}): string {
  const { bounds: b, viewportWidth: vw, viewportHeight: vh, element: el } = i.draft
  const pct = (v: number, total: number) => (total > 0 ? Math.round((v / total) * 100) : 0)
  return [
    `[Design Annotation · ${i.appName}]`,
    `Preview: ${i.url} (${i.viewportPreset} ${Math.round(vw)}×${Math.round(vh)}, theme: ${i.appearance})`,
    `Target region: x=${b.x}px (${pct(b.x, vw)}%), y=${b.y}px (${pct(b.y, vh)}%), size=${b.width}×${b.height}px (${pct(b.width, vw)}%×${pct(b.height, vh)}%)`,
    ...(el
      ? [
          `Picked element: ${[el.componentName && `<${el.componentName}>`, `\`${el.selector}\``, el.textPreview && `"${el.textPreview}"`].filter(Boolean).join(' · ')}`,
          ...(el.styles ? [`Computed styles: ${el.styles}`] : []),
        ]
      : []),
    `Requested change: ${i.note.trim()}`,
    'After editing, run `bun scripts/verify-proof.ts --sheet` to visually verify the fix across light/dark and viewports before finalizing.',
  ].join('\n')
}

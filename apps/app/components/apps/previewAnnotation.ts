export type PreviewViewportPreset = 'desktop' | 'tablet' | 'mobile'
export type PreviewAppearance = 'system' | 'dark' | 'light'

export interface AnnotationPoint {
  x: number
  y: number
}

export interface AnnotationRect {
  x: number
  y: number
  width: number
  height: number
}

export interface PickedPreviewElement {
  tagName: string
  selector: string
  componentName: string | null
  textPreview: string | null
  styles: string | null
  rect: AnnotationRect
}

export interface PreviewAnnotationDraft {
  points: AnnotationPoint[]
  bounds: AnnotationRect
  viewportWidth: number
  viewportHeight: number
  element: PickedPreviewElement | null
}

/** Build a smooth quadratic Bezier SVG path from pointer samples (adapted from T3 Code's AnnotationStroke). */
export function buildSmoothStrokePath(points: readonly AnnotationPoint[]): string {
  if (!points.length) return ''
  if (points.length === 1) {
    const p = points[0]!
    return `M ${p.x.toFixed(1)} ${p.y.toFixed(1)} L ${(p.x + 0.5).toFixed(1)} ${(p.y + 0.5).toFixed(1)}`
  }
  let d = `M ${points[0]!.x.toFixed(1)} ${points[0]!.y.toFixed(1)}`
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1]!
    const cur = points[i]!
    const midX = (prev.x + cur.x) / 2
    const midY = (prev.y + cur.y) / 2
    d += ` Q ${prev.x.toFixed(1)} ${prev.y.toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`
  }
  const last = points[points.length - 1]!
  return `${d} L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`
}

export function computeStrokeBounds(
  points: readonly AnnotationPoint[],
  padding = 8,
): AnnotationRect {
  if (!points.length) return { x: 0, y: 0, width: 0, height: 0 }
  let minX = points[0]!.x
  let minY = points[0]!.y
  let maxX = points[0]!.x
  let maxY = points[0]!.y
  for (const p of points) {
    if (p.x < minX) minX = p.x
    if (p.y < minY) minY = p.y
    if (p.x > maxX) maxX = p.x
    if (p.y > maxY) maxY = p.y
  }
  const w = Math.max(16, maxX - minX)
  const h = Math.max(16, maxY - minY)
  return {
    x: Math.max(0, Math.round(minX - padding)),
    y: Math.max(0, Math.round(minY - padding)),
    width: Math.round(w + padding * 2),
    height: Math.round(h + padding * 2),
  }
}

export function formatAnnotationPrompt(input: {
  appName: string
  url: string
  viewportPreset: PreviewViewportPreset
  appearance: PreviewAppearance
  note: string
  draft: PreviewAnnotationDraft
}): string {
  const { appName, url, viewportPreset, appearance, note, draft } = input
  const pctX =
    draft.viewportWidth > 0 ? Math.round((draft.bounds.x / draft.viewportWidth) * 100) : 0
  const pctY =
    draft.viewportHeight > 0 ? Math.round((draft.bounds.y / draft.viewportHeight) * 100) : 0
  const pctW =
    draft.viewportWidth > 0 ? Math.round((draft.bounds.width / draft.viewportWidth) * 100) : 0
  const pctH =
    draft.viewportHeight > 0 ? Math.round((draft.bounds.height / draft.viewportHeight) * 100) : 0

  const lines = [
    `[Design Annotation · ${appName}]`,
    `Preview: ${url} (${viewportPreset} ${Math.round(draft.viewportWidth)}×${Math.round(draft.viewportHeight)}, theme: ${appearance})`,
    `Target region: x=${draft.bounds.x}px (${pctX}%), y=${draft.bounds.y}px (${pctY}%), size=${draft.bounds.width}×${draft.bounds.height}px (${pctW}%×${pctH}%)`,
  ]
  if (draft.element) {
    const el = draft.element
    const identity = [
      el.componentName ? `<${el.componentName}>` : null,
      `\`${el.selector}\``,
      el.textPreview ? `"${el.textPreview}"` : null,
    ]
      .filter(Boolean)
      .join(' · ')
    lines.push(`Picked element: ${identity}`)
    if (el.styles) lines.push(`Computed styles: ${el.styles}`)
  }
  lines.push(
    `Requested change: ${note.trim()}`,
    `After editing, run \`bun scripts/verify-proof.ts --sheet\` to visually verify the fix across light/dark and viewports before finalizing.`,
  )
  return lines.join('\n')
}

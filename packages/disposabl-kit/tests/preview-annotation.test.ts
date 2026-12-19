import { describe, expect, test } from 'bun:test'
import {
  buildSmoothStrokePath,
  computeStrokeBounds,
  formatAnnotationPrompt,
} from '../../../apps/app/components/apps/previewAnnotation'

describe('previewAnnotation helpers', () => {
  test('buildSmoothStrokePath creates valid SVG Bezier paths', () => {
    expect(buildSmoothStrokePath([])).toBe('')
    expect(buildSmoothStrokePath([{ x: 10, y: 20 }])).toBe('M 10.0 20.0 L 10.5 20.5')
    const path = buildSmoothStrokePath([
      { x: 0, y: 0 },
      { x: 10, y: 10 },
      { x: 20, y: 0 },
    ])
    expect(path.startsWith('M 0.0 0.0 Q')).toBe(true)
    expect(path.endsWith('L 20.0 0.0')).toBe(true)
  })

  test('computeStrokeBounds pads and enforces minimum highlight size', () => {
    const b = computeStrokeBounds(
      [
        { x: 50, y: 60 },
        { x: 52, y: 61 },
      ],
      8,
    )
    expect(b).toEqual({ x: 42, y: 52, width: 32, height: 32 })
  })

  test('formatAnnotationPrompt builds structured agent hill-climb instructions', () => {
    const prompt = formatAnnotationPrompt({
      appName: 'Habit Pulse',
      url: 'https://habit-pulse.disposabl.dev',
      viewportPreset: 'mobile',
      appearance: 'dark',
      note: 'Increase card padding to 16px and fix text clipping',
      draft: {
        points: [{ x: 100, y: 200 }],
        bounds: { x: 80, y: 180, width: 200, height: 60 },
        viewportWidth: 390,
        viewportHeight: 844,
        element: {
          tagName: 'button',
          selector: 'button.cta-primary',
          componentName: 'HeroCard',
          textPreview: 'Start Session',
          styles: 'font=14px/600, pad=8px',
          rect: { x: 80, y: 180, width: 200, height: 60 },
        },
      },
    })

    expect(prompt).toContain('[Design Annotation · Habit Pulse]')
    expect(prompt).toContain('mobile 390×844, theme: dark')
    expect(prompt).toContain('<HeroCard> · `button.cta-primary` · "Start Session"')
    expect(prompt).toContain('Increase card padding to 16px')
    expect(prompt).toContain('verify-proof.ts --sheet')
  })
})

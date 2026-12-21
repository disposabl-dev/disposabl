import { describe, expect, test } from 'bun:test'
import {
  inferMimeType,
  keptDeadAirSegments,
  parseSceneScores,
  parseStepsInput,
  parseViewport,
  shouldIgnoreConsoleError,
  summarizeDesignAudit,
  type TileAudit,
} from '../../../scripts/verify-proof'

describe('verify-proof v2 helpers', () => {
  test('parseViewport handles presets and custom WxH bounds', () => {
    expect(parseViewport('mobile')).toEqual({
      label: 'mobile',
      width: 390,
      height: 844,
      scale: 2,
      mobile: true,
    })
    expect(parseViewport('tablet')).toEqual({
      label: 'tablet',
      width: 768,
      height: 1024,
      scale: 2,
      mobile: true,
    })
    expect(parseViewport('desktop')).toEqual({
      label: 'desktop',
      width: 1280,
      height: 800,
      scale: 1,
      mobile: false,
    })
    expect(parseViewport('412x915')).toEqual({
      label: '412x915',
      width: 412,
      height: 915,
      scale: 2,
      mobile: true,
    })
  })

  test('parseSceneScores and keptDeadAirSegments cut static dead air and merge bursts', () => {
    const log = [
      'frame:0 pts:0 pts_time:0.000',
      'lavfi.scene_score=0.000000',
      'frame:30 pts:30 pts_time:1.000',
      'lavfi.scene_score=0.002400',
      'frame:45 pts:45 pts_time:1.500',
      'lavfi.scene_score=0.001200',
      'frame:180 pts:180 pts_time:6.000',
      'lavfi.scene_score=0.000050',
      'frame:210 pts:210 pts_time:7.000',
      'lavfi.scene_score=0.004100',
    ].join('\n')

    const scores = parseSceneScores(log)
    expect(scores.length).toBe(5)
    const segments = keptDeadAirSegments(scores, { threshold: 0.0003, leadSec: 0.35, holdSec: 0.45 })
    expect(segments).toEqual([
      [0.65, 1.95],
      [6.65, 7.45],
    ])
  })

  test('summarizeDesignAudit ranks P0/P1 penalties accurately', () => {
    const cleanTile: TileAudit = {
      tile: 'mobile-home-dark',
      route: '/',
      viewport: 'mobile',
      theme: 'dark',
      file: '/tmp/a.png',
      horizontalOverflowPx: 0,
      clippedCount: 0,
      smallTouchCount: 0,
      brokenImages: 0,
      blankScreen: false,
      consoleErrors: [],
      issues: [],
    }
    const issueTile: TileAudit = {
      ...cleanTile,
      tile: 'mobile-home-light',
      theme: 'light',
      horizontalOverflowPx: 14,
      clippedCount: 1,
      issues: [
        {
          severity: 'P0',
          kind: 'horizontal-overflow',
          tile: 'mobile-home-light',
          route: '/',
          viewport: 'mobile',
          theme: 'light',
          detail: 'Overflow 14px',
        },
        {
          severity: 'P1',
          kind: 'clipped-text',
          tile: 'mobile-home-light',
          route: '/',
          viewport: 'mobile',
          theme: 'light',
          selector: 'button.cta',
          detail: 'Clipped text',
        },
      ],
    }

    const ok = summarizeDesignAudit([cleanTile])
    expect(ok.score).toBe(100)
    expect(ok.pass).toBe(true)

    const bad = summarizeDesignAudit([cleanTile, issueTile])
    expect(bad.pass).toBe(false)
    expect(bad.p0Count).toBe(1)
    expect(bad.p1Count).toBe(1)
    expect(bad.score).toBe(72)
  })

  test('parseStepsInput parses interaction & assertion steps safely', () => {
    const parsed = parseStepsInput(
      '[{"action":"click","text":"Apps"},{"action":"assertVisible","text":"Saved"},{"action":"assertUrl","includes":"/apps"},{"action":"reload"}]',
      process.cwd(),
    )
    expect(parsed).toEqual([
      { action: 'click', text: 'Apps' },
      { action: 'assertVisible', text: 'Saved' },
      { action: 'assertUrl', includes: '/apps' },
      { action: 'reload' },
    ])
    expect(parseStepsInput('not-valid-json', process.cwd())).toBeNull()
  })

  test('ignores only favicon.ico 404 noise and preserves real 404/API errors', () => {
    expect(shouldIgnoreConsoleError('Failed to load resource: /favicon.ico 404 (Not Found)')).toBe(true)
    expect(shouldIgnoreConsoleError('Failed to load resource: /api/apps 404 (Not Found)')).toBe(false)
    expect(shouldIgnoreConsoleError('Uncaught TypeError: boom')).toBe(false)
  })

  test('infers real MIME types for screenshots and proof videos', () => {
    expect(inferMimeType('/tmp/shot.png')).toBe('image/png')
    expect(inferMimeType('/tmp/shot.jpg')).toBe('image/jpeg')
    expect(inferMimeType('/tmp/shot.webp')).toBe('image/webp')
    expect(inferMimeType('/tmp/proof.mp4')).toBe('video/mp4')
  })
})

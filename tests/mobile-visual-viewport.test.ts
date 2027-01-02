import { describe, expect, test } from 'bun:test'
import { parseChatGate } from '../apps/app/lib/chatGate'
import {
  computeMobileVisualViewport,
  INACTIVE_MOBILE_VIEWPORT,
} from '../apps/app/lib/mobileVisualViewportMath'

describe('computeMobileVisualViewport', () => {
  test('stays inactive when no soft keyboard is open or only Safari URL bar changes', () => {
    expect(
      computeMobileVisualViewport({
        innerHeight: 844,
        viewportHeight: 844,
        offsetTop: 0,
        scale: 1,
      }),
    ).toEqual(INACTIVE_MOBILE_VIEWPORT)

    expect(
      computeMobileVisualViewport({
        innerHeight: 844,
        viewportHeight: 760,
        offsetTop: 0,
        scale: 1,
      }),
    ).toEqual(INACTIVE_MOBILE_VIEWPORT)
  })

  test('ignores pinch-zoom and non-positive viewport heights', () => {
    expect(
      computeMobileVisualViewport({
        innerHeight: 844,
        viewportHeight: 420,
        offsetTop: 60,
        scale: 2,
      }),
    ).toEqual(INACTIVE_MOBILE_VIEWPORT)

    expect(
      computeMobileVisualViewport({
        innerHeight: 844,
        viewportHeight: 0,
        offsetTop: 0,
        scale: 1,
      }),
    ).toEqual(INACTIVE_MOBILE_VIEWPORT)
  })

  test('tracks active virtual keyboard height and offsetTop cleanly without inflating short landscape heights', () => {
    expect(
      computeMobileVisualViewport({
        innerHeight: 844,
        viewportHeight: 508.4,
        offsetTop: 12.6,
        scale: 1,
      }),
    ).toEqual({
      keyboardOpen: true,
      viewportStyle: {
        top: 13,
        height: 508,
        bottom: 'auto',
      },
    })

    // Clamps negative bounce offsetTop to 0 and preserves actual short landscape visible height.
    expect(
      computeMobileVisualViewport({
        innerHeight: 390,
        viewportHeight: 180,
        offsetTop: -12,
        scale: 1,
      }),
    ).toEqual({
      keyboardOpen: true,
      viewportStyle: {
        top: 0,
        height: 180,
        bottom: 'auto',
      },
    })
  })
})

describe('parseChatGate', () => {
  test('distinguishes initial connect gates from expired reconnect gates by provider', () => {
    for (const text of [
      '[[disposabl:connections]]',
      'Connect GitHub to continue.',
      'Connect Convex to continue.',
    ]) {
      expect(parseChatGate(text)).toEqual({ kind: 'connections', checkoutUrls: {} })
    }

    expect(parseChatGate('Reconnect GitHub to continue.')).toEqual({
      kind: 'connections',
      checkoutUrls: {},
      reconnectProvider: 'github',
    })
    expect(parseChatGate('Reconnect Convex to continue.')).toEqual({
      kind: 'connections',
      checkoutUrls: {},
      reconnectProvider: 'convex',
    })
  })

  test('detects billing gate and ignores ordinary assistant messages', () => {
    expect(parseChatGate('You are out of credits.').kind).toBe('billing')
    expect(parseChatGate('Built your app and pushed to GitHub.').kind).toBeNull()
  })
})

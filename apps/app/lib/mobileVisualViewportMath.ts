export type MobileVisualViewportState = {
  keyboardOpen: boolean
  viewportStyle?: { top: number; height: number; bottom: 'auto' }
}

export const INACTIVE_MOBILE_VIEWPORT: MobileVisualViewportState = { keyboardOpen: false }
export const MOBILE_KEYBOARD_THRESHOLD_PX = 120

export function computeMobileVisualViewport(metrics: {
  innerHeight: number
  viewportHeight: number
  offsetTop: number
  scale: number
}): MobileVisualViewportState {
  if (
    !Number.isFinite(metrics.innerHeight) ||
    !Number.isFinite(metrics.viewportHeight) ||
    metrics.viewportHeight <= 0
  ) {
    return INACTIVE_MOBILE_VIEWPORT
  }
  if (metrics.scale > 1.05) return INACTIVE_MOBILE_VIEWPORT
  const keyboardDelta = metrics.innerHeight - metrics.viewportHeight
  if (keyboardDelta <= MOBILE_KEYBOARD_THRESHOLD_PX) return INACTIVE_MOBILE_VIEWPORT
  return {
    keyboardOpen: true,
    viewportStyle: {
      top: Number.isFinite(metrics.offsetTop) ? Math.max(0, Math.round(metrics.offsetTop)) : 0,
      height: Math.round(metrics.viewportHeight),
      bottom: 'auto',
    },
  }
}

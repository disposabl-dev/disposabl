import { useEffect, useState } from 'react'
import {
  computeMobileVisualViewport,
  INACTIVE_MOBILE_VIEWPORT,
  type MobileVisualViewportState,
} from './mobileVisualViewportMath'

export {
  computeMobileVisualViewport,
  INACTIVE_MOBILE_VIEWPORT,
  MOBILE_KEYBOARD_THRESHOLD_PX,
  type MobileVisualViewportState,
} from './mobileVisualViewportMath'

function readViewportState(): MobileVisualViewportState {
  if (typeof window === 'undefined' || !window.visualViewport) return INACTIVE_MOBILE_VIEWPORT
  const vv = window.visualViewport
  return computeMobileVisualViewport({
    innerHeight: window.innerHeight,
    viewportHeight: vv.height,
    offsetTop: vv.offsetTop,
    scale: vv.scale,
  })
}

export function useMobileVisualViewport(enabled: boolean): MobileVisualViewportState {
  const [state, setState] = useState<MobileVisualViewportState>(INACTIVE_MOBILE_VIEWPORT)

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || !window.visualViewport) {
      setState(INACTIVE_MOBILE_VIEWPORT)
      return
    }
    const vv = window.visualViewport
    const sync = () => {
      const next = readViewportState()
      setState((prev) => {
        if (
          prev.keyboardOpen === next.keyboardOpen &&
          prev.viewportStyle?.top === next.viewportStyle?.top &&
          prev.viewportStyle?.height === next.viewportStyle?.height
        ) {
          return prev
        }
        return next
      })
    }
    sync()
    vv.addEventListener('resize', sync)
    vv.addEventListener('scroll', sync)
    window.addEventListener('resize', sync)
    window.addEventListener('orientationchange', sync)
    return () => {
      vv.removeEventListener('resize', sync)
      vv.removeEventListener('scroll', sync)
      window.removeEventListener('resize', sync)
      window.removeEventListener('orientationchange', sync)
    }
  }, [enabled])

  return enabled ? state : INACTIVE_MOBILE_VIEWPORT
}

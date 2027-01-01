import {
  INACTIVE_MOBILE_VIEWPORT,
  type MobileVisualViewportState,
} from './mobileVisualViewportMath'

export {
  computeMobileVisualViewport,
  INACTIVE_MOBILE_VIEWPORT,
  MOBILE_KEYBOARD_THRESHOLD_PX,
  type MobileVisualViewportState,
} from './mobileVisualViewportMath'

export function useMobileVisualViewport(_enabled: boolean): MobileVisualViewportState {
  return INACTIVE_MOBILE_VIEWPORT
}

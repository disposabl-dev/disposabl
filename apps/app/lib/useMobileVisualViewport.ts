import {
  INACTIVE_MOBILE_VIEWPORT,
  type MobileVisualViewportState,
} from './mobileVisualViewportMath'

export function useMobileVisualViewport(_enabled: boolean): MobileVisualViewportState {
  return INACTIVE_MOBILE_VIEWPORT
}

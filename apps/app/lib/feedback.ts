import { One } from 'one'

const key = 'preferences.haptics'
export const supportsHaptics =
  One.platform === 'ios' || One.platform === 'android' || One.platform === 'macos'

let preference: boolean | undefined

export function hapticsEnabled() {
  if (preference !== undefined) return preference
  try {
    preference = One.Storage.getItem(key) !== 'off'
    return preference
  } catch {
    return true
  }
}

export function setHaptics(enabled: boolean) {
  preference = enabled
  try {
    One.Storage.setItem(key, enabled ? 'on' : 'off')
  } catch {
    // Keep the session preference when persistent storage is unavailable.
  }
  if (enabled) feedback('selection')
}

// Automatic transitions are silent. Only explicit gestures and outcomes use feedback.
export function feedback(kind: 'selection' | 'impact' | 'success' | 'error') {
  if (!supportsHaptics || !hapticsEnabled()) return
  if (kind === 'selection') One.Haptics.selection()
  else if (kind === 'impact') One.Haptics.impact('light')
  else One.Haptics.notification(kind)
}

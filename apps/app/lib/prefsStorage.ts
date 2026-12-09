// One.Storage-backed prefs load/save + haptics pulse.
//
// Kept separate from lib/prefs.ts (pure) because the pure-test bundler
// cannot resolve the bare 'one' runtime — tests import lib/prefs.ts only,
// never this module. Every One.* access is guarded: a missing/unavailable
// namespace throws, and haptics/storage must never break the UI
// (web haptics are a built-in no-op in One itself).

import { One } from 'one'
import { DEFAULT_PREFS, PREFS_KEY, parsePrefs, serializePrefs, type Prefs } from './prefs'

/** Load prefs from One.Storage. Any storage failure returns defaults. */
export function loadPrefs(): Prefs {
  try {
    return parsePrefs(One.Storage.getItem(PREFS_KEY))
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

/** Persist prefs to One.Storage (best-effort). Returns the normalized prefs. */
export function savePrefs(prefs: Prefs): Prefs {
  const next = parsePrefs(serializePrefs(prefs))
  try {
    One.Storage.setItem(PREFS_KEY, serializePrefs(next))
  } catch {
    // Storage unavailable (e.g. missing namespace) — prefs just don't persist.
  }
  return next
}

export type HapticKind =
  | 'selection'
  | 'impact-light'
  | 'impact-medium'
  | 'impact-heavy'
  | 'success'
  | 'warning'
  | 'error'

/**
 * Fire a haptic for an Exact-style kind ('selection', 'impact-light',
 * 'success', ...). No-op when haptics are disabled in `prefs` (or in stored
 * prefs when `prefs` is omitted). All One.Haptics calls are wrapped so a
 * missing native namespace never throws.
 */
export function pulse(kind: HapticKind, prefs?: Prefs): void {
  try {
    const enabled = prefs ? prefs.haptics : loadPrefs().haptics
    if (!enabled) return
    switch (kind) {
      case 'selection':
        One.Haptics.selection()
        break
      case 'impact-light':
        One.Haptics.impact('light')
        break
      case 'impact-medium':
        One.Haptics.impact('medium')
        break
      case 'impact-heavy':
        One.Haptics.impact('heavy')
        break
      case 'success':
        One.Haptics.notification('success')
        break
      case 'warning':
        One.Haptics.notification('warning')
        break
      case 'error':
        One.Haptics.notification('error')
        break
    }
  } catch {
    // Haptics are never the only signal — ignore all failures.
  }
}

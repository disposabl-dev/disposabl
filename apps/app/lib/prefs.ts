// User preferences: appearance, accent, haptics — pure helpers only.
//
// Ported from Exact readPrefs (apps/apps/app.ts: readPrefs, prefsKey
// 'disposabl.settings.prefs.v1'): defaults system/cobalt/true, invalid
// fields fall back field-wise.
//
// This module must stay free of `one` runtime imports: the pure-test
// bundler cannot resolve bare 'one' (same family as the one/ui quirk in
// docs/chat-frontend.md), so One.Storage-backed load/save and haptics live
// in lib/prefsStorage.ts, which tests never import.

export type Appearance = 'system' | 'light' | 'dark'

export interface Prefs {
  appearance: Appearance
  /** Accent id (see ACCENTS in lib/tokens.ts); unknown ids fall back at use site. */
  accent: string
  haptics: boolean
}

export const DEFAULT_PREFS: Prefs = {
  appearance: 'system',
  accent: 'cobalt',
  haptics: true,
}

export const PREFS_KEY = 'disposabl.settings.prefs.v1'

function normalizePrefs(value: unknown): Prefs {
  const p =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {}
  return {
    appearance: p.appearance === 'light' || p.appearance === 'dark' ? p.appearance : 'system',
    accent: typeof p.accent === 'string' && p.accent !== '' ? p.accent : 'cobalt',
    haptics: typeof p.haptics === 'boolean' ? p.haptics : true,
  }
}

/** Parse stored prefs JSON. Null/undefined/empty/invalid JSON -> defaults. */
export function parsePrefs(json: string | null | undefined): Prefs {
  if (!json) return { ...DEFAULT_PREFS }
  try {
    return normalizePrefs(JSON.parse(json))
  } catch {
    return { ...DEFAULT_PREFS }
  }
}

/** Serialize prefs to the stored JSON form (normalized, round-trips via parsePrefs). */
export function serializePrefs(prefs: Prefs): string {
  return JSON.stringify(normalizePrefs(prefs))
}

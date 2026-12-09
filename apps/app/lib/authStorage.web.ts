import type { TokenStorage } from './auth'

// Web token storage for ConvexAuthProvider: the browser's localStorage.
// Access is guarded because this module also loads during static rendering,
// where window does not exist, and because storage can throw (private mode,
// full quota) — a failed read must mean "signed out", not a crashed app.
function localStorageOrNull(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

export const tokenStorage: TokenStorage = {
  getItem: (key) => localStorageOrNull()?.getItem(key) ?? null,
  setItem: (key, value) => {
    try {
      localStorageOrNull()?.setItem(key, value)
    } catch {
      // Session just won't persist across reloads.
    }
  },
  removeItem: (key) => {
    try {
      localStorageOrNull()?.removeItem(key)
    } catch {
      // Nothing to clean up.
    }
  },
}

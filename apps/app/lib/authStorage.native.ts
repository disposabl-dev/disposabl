import { One } from 'one'
import type { TokenStorage } from './auth'

// Native token storage for ConvexAuthProvider: refresh/access tokens live in
// One.SecureStore (Keychain on iOS/macOS, encrypted storage on Android) so
// sessions survive relaunch without sitting in a plaintext file. Platforms
// without a secure store (Linux) reject every call; failures degrade to an
// in-memory session that lasts until the app closes rather than an error.
export const tokenStorage: TokenStorage = {
  getItem: async (key) => {
    try {
      return await One.SecureStore.getItem(key)
    } catch {
      return null
    }
  },
  setItem: async (key, value) => {
    try {
      await One.SecureStore.setItem(key, value)
    } catch {
      // Session just won't persist across relaunch.
    }
  },
  removeItem: async (key) => {
    try {
      await One.SecureStore.deleteItem(key)
    } catch {
      // Nothing to clean up.
    }
  },
}

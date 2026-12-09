import type { TokenStorage } from './auth'

// Shared fallback so TypeScript can resolve `tokenStorage` in
// platform-agnostic code. Every bundle instead picks the platform variant
// beside this file (authStorage.web.ts for web, authStorage.native.ts for
// iOS/Android/macOS/Linux), which is the One convention for platform files.
export const tokenStorage: TokenStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
}

type BrowserWindow = {
  top?: unknown
  self?: unknown
  localStorage?: { getItem?: (key: string) => string | null }
}

function getBrowserWindow(): BrowserWindow | null {
  if (typeof window === 'undefined') return null
  return window as unknown as BrowserWindow
}

function isEmbeddedWindow(win: BrowserWindow): boolean {
  try {
    return win.top !== undefined && win.self !== undefined && win.top !== win.self
  } catch {
    return true
  }
}

export function hasStoredConvexSession(
  convexUrl: string | undefined = process.env.VITE_CONVEX_URL,
): boolean {
  const win = getBrowserWindow()
  if (!win || isEmbeddedWindow(win)) {
    return false
  }
  const suffix = convexUrl?.trim().replace(/[^a-zA-Z0-9]/g, '')
  if (!suffix) return false
  try {
    const storage = win.localStorage
    if (typeof storage?.getItem !== 'function') return false
    return Boolean(
      storage.getItem(`__convexAuthJWT_${suffix}`) ||
      storage.getItem(`__convexAuthRefreshToken_${suffix}`),
    )
  } catch {
    return false
  }
}

export const isSyntheticCanvasAccount = (label?: string | null): boolean =>
  typeof label === 'string' && /@canvas\.disposabl\.local$/i.test(label.trim())

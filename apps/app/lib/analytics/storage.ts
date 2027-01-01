import { One } from 'one'

export const ANALYTICS_OPT_OUT_KEY = 'disposabl.analytics.opt_out'
export const ANALYTICS_LAST_CRASH_KEY = 'disposabl.analytics.last_crash_context'

export type KeyValueStorage = {
  getItem: (key: string) => string | null
  setItem: (key: string, value: string) => void
  removeItem: (key: string) => void
}

const memoryStore = new Map<string, string>()
/**
 * Tracks keys whose most recent write/remove failed against persistent storage (e.g. quota full
 * or private browsing read-only storage). `null` represents a remembered deletion.
 */
const failedWriteOverrides = new Map<string, string | null>()
const optOutListeners = new Set<() => void>()

function getOneStorage(): KeyValueStorage | null {
  try {
    const s = (One as unknown as { Storage?: KeyValueStorage })?.Storage
    if (
      s &&
      typeof s.getItem === 'function' &&
      typeof s.setItem === 'function' &&
      typeof s.removeItem === 'function'
    ) {
      return s
    }
  } catch {
    /* ignore */
  }
  return null
}

function getWebStorage(): KeyValueStorage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage ?? null
  } catch {
    return null
  }
}

export function createSafeStorage(): KeyValueStorage {
  return {
    getItem(key: string) {
      if (failedWriteOverrides.has(key)) {
        return failedWriteOverrides.get(key) ?? null
      }
      const store = getOneStorage() ?? getWebStorage()
      if (store) {
        try {
          return store.getItem(key)
        } catch {
          /* fall through to memory */
        }
      }
      return memoryStore.get(key) ?? null
    },
    setItem(key: string, value: string) {
      memoryStore.set(key, value)
      const store = getOneStorage() ?? getWebStorage()
      if (store) {
        try {
          store.setItem(key, value)
          failedWriteOverrides.delete(key)
          return
        } catch {
          failedWriteOverrides.set(key, value)
          return
        }
      }
      failedWriteOverrides.delete(key)
    },
    removeItem(key: string) {
      memoryStore.delete(key)
      const store = getOneStorage() ?? getWebStorage()
      if (store) {
        try {
          store.removeItem(key)
          failedWriteOverrides.delete(key)
          return
        } catch {
          failedWriteOverrides.set(key, null)
          return
        }
      }
      failedWriteOverrides.delete(key)
    },
  }
}

const defaultStorage = createSafeStorage()

export function readAnalyticsOptOut(storage: KeyValueStorage = defaultStorage): boolean {
  const raw = storage.getItem(ANALYTICS_OPT_OUT_KEY)
  return raw === '1' || raw === 'true'
}

export function writeAnalyticsOptOut(
  optedOut: boolean,
  storage: KeyValueStorage = defaultStorage,
): void {
  if (optedOut) storage.setItem(ANALYTICS_OPT_OUT_KEY, '1')
  else storage.removeItem(ANALYTICS_OPT_OUT_KEY)
  for (const listener of optOutListeners) {
    try {
      listener()
    } catch {
      /* ignore subscriber errors */
    }
  }
}

export function subscribeAnalyticsOptOut(listener: () => void): () => void {
  optOutListeners.add(listener)
  return () => {
    optOutListeners.delete(listener)
  }
}

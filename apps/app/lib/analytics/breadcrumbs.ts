import { redactAnalyticsSecrets } from './privacy'
import { ANALYTICS_LAST_CRASH_KEY, createSafeStorage, type KeyValueStorage } from './storage'
import type { AnalyticsBreadcrumb } from './types'

const MAX_BREADCRUMBS = 30
const MAX_MESSAGE_LEN = 240
const MAX_DATA_KEYS = 8

const buffer: AnalyticsBreadcrumb[] = []

function sanitizeData(
  data?: Record<string, unknown>,
): Record<string, string | number | boolean> | undefined {
  if (!data) return undefined
  const out: Record<string, string | number | boolean> = {}
  let count = 0
  for (const [k, v] of Object.entries(data)) {
    if (count >= MAX_DATA_KEYS) break
    if (typeof v === 'string') {
      out[k] = redactAnalyticsSecrets(v).slice(0, MAX_MESSAGE_LEN)
      count++
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v
      count++
    } else if (typeof v === 'boolean') {
      out[k] = v
      count++
    }
  }
  return count > 0 ? out : undefined
}

export function addBreadcrumb(
  category: AnalyticsBreadcrumb['category'],
  message: string,
  data?: Record<string, unknown>,
): void {
  const cleanMessage = redactAnalyticsSecrets(String(message ?? '').trim()).slice(
    0,
    MAX_MESSAGE_LEN,
  )
  if (!cleanMessage) return
  const sanitized = sanitizeData(data)
  buffer.push({
    timestamp: Date.now(),
    category,
    message: cleanMessage,
    ...(sanitized ? { data: sanitized } : {}),
  })
  if (buffer.length > MAX_BREADCRUMBS) {
    buffer.splice(0, buffer.length - MAX_BREADCRUMBS)
  }
}

export function getBreadcrumbs(): AnalyticsBreadcrumb[] {
  return buffer.slice()
}

export function clearBreadcrumbs(): void {
  buffer.length = 0
}

export type CrashSessionMarker = {
  timestamp: number
  route?: string
  appVersion?: string
  platform?: string
  errorName?: string
  errorMessage?: string
  breadcrumbs?: AnalyticsBreadcrumb[]
}

const defaultStorage = createSafeStorage()

export function persistCrashMarker(
  marker: CrashSessionMarker,
  storage: KeyValueStorage = defaultStorage,
): void {
  try {
    storage.setItem(ANALYTICS_LAST_CRASH_KEY, JSON.stringify(marker))
  } catch {
    /* ignore storage quota failures */
  }
}

export function consumeCrashMarker(
  storage: KeyValueStorage = defaultStorage,
): CrashSessionMarker | null {
  try {
    const raw = storage.getItem(ANALYTICS_LAST_CRASH_KEY)
    if (!raw) return null
    storage.removeItem(ANALYTICS_LAST_CRASH_KEY)
    const parsed = JSON.parse(raw) as CrashSessionMarker
    if (parsed && typeof parsed === 'object' && typeof parsed.timestamp === 'number') {
      return parsed
    }
  } catch {
    /* ignore malformed marker */
  }
  return null
}

import type { FunctionReference } from 'convex/server'

export type FeatureFlagValue = boolean | string

export type FeatureFlagResult = {
  key: string
  enabled: boolean
  variant?: string
  payload?: unknown
}

export type AnalyticsPublicConfig = {
  enabled: boolean
  projectToken: string | null
  host: string
}

export type AnalyticsConfigQuery = FunctionReference<
  'query',
  'public',
  Record<string, never>,
  AnalyticsPublicConfig
>

export type AnalyticsSeverity = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal'

export type AnalyticsLogAttributes = Record<string, string | number | boolean | null | undefined>
export type AnalyticsMetricAttributes = Record<string, string | number | boolean>

export type AnalyticsLogger = {
  emit: (level: AnalyticsSeverity, message: string, attributes?: AnalyticsLogAttributes) => void
  trace: (message: string, attributes?: AnalyticsLogAttributes) => void
  debug: (message: string, attributes?: AnalyticsLogAttributes) => void
  info: (message: string, attributes?: AnalyticsLogAttributes) => void
  warn: (message: string, attributes?: AnalyticsLogAttributes) => void
  error: (message: string, attributes?: AnalyticsLogAttributes) => void
  fatal: (message: string, attributes?: AnalyticsLogAttributes) => void
}

export type AnalyticsMetrics = {
  count: (name: string, value?: number, attributes?: AnalyticsMetricAttributes) => void
  gauge: (name: string, value: number, attributes?: AnalyticsMetricAttributes) => void
  histogram: (
    name: string,
    value: number,
    options?: { unit?: string; attributes?: AnalyticsMetricAttributes },
  ) => void
}

export type AnalyticsSpanHandle = {
  end: () => void
  setAttribute: (key: string, value: string | number | boolean) => void
  recordException: (error: unknown) => void
}

export type AnalyticsTraces = {
  startSpan: (name: string, attributes?: AnalyticsMetricAttributes) => AnalyticsSpanHandle
  withSpan: <T>(name: string, fn: () => T, attributes?: AnalyticsMetricAttributes) => T
}

export type AnalyticsBreadcrumb = {
  timestamp: number
  category: 'navigation' | 'console' | 'lifecycle' | 'ui' | 'error'
  message: string
  data?: Record<string, string | number | boolean>
}

export type AnalyticsAdapterOptions = {
  projectToken: string
  host: string
  appName: string
  appVersion?: string
  environment?: string
  optedOut: boolean
  /** Settled initial identity (`null` = explicitly signed out, string = signed-in user id, `undefined` = unmanaged). */
  initialDistinctId?: string | null
  /** Optional traits applied alongside `initialDistinctId` before boot/crash events fire. */
  initialUserProperties?: Record<string, unknown>
  tracingHosts?: readonly string[]
  enableSessionReplay?: boolean
  enableConsoleLogs?: boolean
  excludePaths?: readonly string[]
}

export type AnalyticsClient = {
  readonly enabled: boolean
  readonly optedOut: boolean
  capture: (event: string, properties?: Record<string, unknown>) => void
  screen: (name: string, properties?: Record<string, unknown>) => void
  identify: (distinctId: string, properties?: Record<string, unknown>) => void
  reset: () => void
  resetIfIdentified: () => void
  group: (type: string, key: string, properties?: Record<string, unknown>) => void
  captureException: (error: unknown, properties?: Record<string, unknown>) => void
  addBreadcrumb: (
    category: AnalyticsBreadcrumb['category'],
    message: string,
    data?: Record<string, unknown>,
  ) => void
  getFeatureFlag: (key: string) => FeatureFlagValue | undefined
  isFeatureEnabled: (key: string) => boolean | undefined
  getFeatureFlagPayload: (key: string) => unknown
  getFeatureFlagResult: (key: string) => FeatureFlagResult | undefined
  getAllFeatureFlags: () => Record<string, FeatureFlagValue>
  reloadFeatureFlags: () => Promise<void>
  getSessionId: () => string | undefined
  getDistinctId: () => string | undefined
  optOut: () => void
  optIn: () => void
  flush: () => Promise<void>
  readonly logger: AnalyticsLogger
  readonly metrics: AnalyticsMetrics
  readonly traces: AnalyticsTraces
  subscribeFlags: (listener: () => void) => () => void
  destroy: () => void
}

export const DEFAULT_POSTHOG_HOST = 'https://us.i.posthog.com'

export function normalizePostHogHost(raw: string | null | undefined): string {
  const trimmed = typeof raw === 'string' ? raw.trim().replace(/\/+$/, '') : ''
  if (!trimmed) return DEFAULT_POSTHOG_HOST
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return DEFAULT_POSTHOG_HOST
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return DEFAULT_POSTHOG_HOST
  }
}

export function derivePostHogUiHost(ingestHost: string): string {
  const normalized = normalizePostHogHost(ingestHost)
  if (normalized.includes('eu.i.posthog.com') || normalized.includes('eu.posthog.com')) {
    return 'https://eu.posthog.com'
  }
  if (normalized.includes('us.i.posthog.com') || normalized.includes('us.posthog.com')) {
    return 'https://us.posthog.com'
  }
  return normalized
}

const noopSpan: AnalyticsSpanHandle = {
  end: () => {},
  setAttribute: () => {},
  recordException: () => {},
}

export const noopLogger: AnalyticsLogger = {
  emit: () => {},
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
}

export const noopMetrics: AnalyticsMetrics = {
  count: () => {},
  gauge: () => {},
  histogram: () => {},
}

export const noopTraces: AnalyticsTraces = {
  startSpan: () => noopSpan,
  withSpan: (_name, fn) => fn(),
}

export function createNoopAnalyticsClient(optedOut = false): AnalyticsClient {
  let isOptedOut = optedOut
  return {
    enabled: false,
    get optedOut() {
      return isOptedOut
    },
    capture: () => {},
    screen: () => {},
    identify: () => {},
    reset: () => {},
    resetIfIdentified: () => {},
    group: () => {},
    captureException: () => {},
    addBreadcrumb: () => {},
    getFeatureFlag: () => undefined,
    isFeatureEnabled: () => undefined,
    getFeatureFlagPayload: () => undefined,
    getFeatureFlagResult: () => undefined,
    getAllFeatureFlags: () => ({}),
    reloadFeatureFlags: async () => {},
    getSessionId: () => undefined,
    getDistinctId: () => undefined,
    optOut: () => {
      isOptedOut = true
    },
    optIn: () => {
      isOptedOut = false
    },
    flush: async () => {},
    logger: noopLogger,
    metrics: noopMetrics,
    traces: noopTraces,
    subscribeFlags: () => () => {},
    destroy: () => {},
  }
}

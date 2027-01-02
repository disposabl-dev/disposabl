import { useConvexAuth, useMutation, useQuery } from 'convex/react'
import { One, usePathname } from 'one'
import {
  Component,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactNode,
} from 'react'
import { useConvexAvailable } from '@disposabl/kit/client/auth'
import { Button, Switch } from '@disposabl/kit/client/ui'
import { createAnalyticsAdapter } from './adapter'
import {
  addBreadcrumb,
  clearBreadcrumbs,
  consumeCrashMarker,
  getBreadcrumbs,
  persistCrashMarker,
} from './breadcrumbs'
import { isSensitiveAnalyticsPath, redactAnalyticsSecrets, sanitizeAnalyticsUrl } from './privacy'
import { readAnalyticsOptOut, subscribeAnalyticsOptOut, writeAnalyticsOptOut } from './storage'
import {
  createNoopAnalyticsClient,
  DEFAULT_POSTHOG_HOST,
  normalizePostHogHost,
  type AnalyticsClient,
  type AnalyticsConfigQuery,
  type AnalyticsPublicConfig,
  type FeatureFlagResult,
  type FeatureFlagValue,
} from './types'

export * from './types'
export {
  ANALYTICS_LAST_CRASH_KEY,
  ANALYTICS_OPT_OUT_KEY,
  readAnalyticsOptOut,
  subscribeAnalyticsOptOut,
  writeAnalyticsOptOut,
} from './storage'
export { addBreadcrumb, clearBreadcrumbs, consumeCrashMarker, getBreadcrumbs } from './breadcrumbs'
export {
  isSensitiveAnalyticsPath,
  redactAnalyticsSecrets,
  sanitizeAnalyticsUrl,
  SENSITIVE_ANALYTICS_PATHS,
  SENSITIVE_URL_QUERY_KEYS,
} from './privacy'

type AnalyticsContextValue = {
  client: AnalyticsClient
  enabled: boolean
  optedOut: boolean
  setOptedOut: (optedOut: boolean) => void
}

const defaultNoop = createNoopAnalyticsClient(false)

const AnalyticsContext = createContext<AnalyticsContextValue>({
  client: defaultNoop,
  enabled: false,
  optedOut: false,
  setOptedOut: (optedOut) => writeAnalyticsOptOut(optedOut),
})

function isAnalyticsSuppressed(): boolean {
  if (process.env.ONE_PUBLIC_POSTHOG_DISABLED === '1') return true
  if (process.env.ONE_PUBLIC_DISPOSABL_CANVAS_DEV === '1') return true
  if (process.env.ONE_PLATFORM === 'web' && typeof window !== 'undefined') {
    try {
      const win = window as unknown as {
        location?: { hash?: string }
        top?: unknown
        self?: unknown
      }
      const hash = win.location?.hash || ''
      if (/(?:^|[#&])__canvas_live(?:=|&|$)/.test(hash)) return true
      if (process.env.NODE_ENV === 'development' && win.top !== win.self) return true
    } catch {
      /* ignore cross-origin frame checks */
    }
  }
  return false
}

function readBuildTimeConfig(): AnalyticsPublicConfig {
  const token = (process.env.ONE_PUBLIC_POSTHOG_KEY ?? '').trim() || null
  const host = normalizePostHogHost(process.env.ONE_PUBLIC_POSTHOG_HOST)
  return {
    enabled: Boolean(token),
    projectToken: token,
    host,
  }
}

function extractConvexTracingHosts(): string[] {
  const hosts: string[] = []
  const raw = process.env.VITE_CONVEX_URL
  if (raw) {
    try {
      hosts.push(new URL(raw).host)
    } catch {
      /* ignore */
    }
  }
  return hosts
}

function ConvexAnalyticsConfigSync({
  configQuery,
  onConfig,
}: {
  configQuery: AnalyticsConfigQuery
  onConfig: (config: AnalyticsPublicConfig | undefined) => void
}) {
  const remote = useQuery(configQuery, {})
  useEffect(() => {
    onConfig(remote)
  }, [remote, onConfig])
  return null
}

function ConvexAnalyticsIdentitySync({
  client,
  optedOut,
  accountQuery,
  onAuthSettled,
}: {
  client: AnalyticsClient
  optedOut: boolean
  accountQuery?: Parameters<typeof useQuery>[0]
  onAuthSettled: (settled: boolean) => void
}) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const account = useQuery(
    (accountQuery ?? (null as never)) as never,
    accountQuery && isAuthenticated ? ({} as never) : 'skip',
  ) as
    | {
        userId?: string
        id?: string
        _id?: string
        email?: string | null
        username?: string | null
        label?: string
      }
    | null
    | undefined
  const lastIdentifiedRef = useRef<{ client: AnalyticsClient; id: string } | null>(null)

  useEffect(() => {
    if (isLoading || (isAuthenticated && account === undefined)) {
      onAuthSettled(false)
      return
    }
    if (!client.enabled) {
      onAuthSettled(true)
      return
    }
    if (!isAuthenticated) {
      if (lastIdentifiedRef.current?.client === client) {
        lastIdentifiedRef.current = null
        client.reset()
      } else {
        lastIdentifiedRef.current = null
        client.resetIfIdentified()
      }
      onAuthSettled(true)
      return
    }
    if (optedOut || client.optedOut) {
      onAuthSettled(true)
      return
    }
    const id = account?.userId || account?.id || account?._id
    if (
      id &&
      (lastIdentifiedRef.current?.client !== client || lastIdentifiedRef.current.id !== id)
    ) {
      lastIdentifiedRef.current = { client, id }
      client.identify(id, {
        ...(account?.email ? { email: account.email } : {}),
        ...(account?.username ? { username: account.username } : {}),
        ...(account?.label ? { name: account.label } : {}),
      })
    }
    onAuthSettled(true)
  }, [client, optedOut, isAuthenticated, isLoading, account, onAuthSettled])

  return null
}

function AnalyticsConsentSync({
  client,
  optedOut,
}: {
  client: AnalyticsClient
  optedOut: boolean
}) {
  useEffect(() => {
    if (!client.enabled) return
    if (optedOut && !client.optedOut) {
      consumeCrashMarker()
      clearBreadcrumbs()
      client.optOut()
    } else if (!optedOut && client.optedOut) {
      client.optIn()
    }
  }, [client, optedOut])
  return null
}

function ConvexAnalyticsPreferenceSync({
  optedOut,
  preferenceQuery,
  setPreferenceMutation,
  onResolved,
}: {
  optedOut: boolean
  preferenceQuery: Parameters<typeof useQuery>[0]
  setPreferenceMutation: Parameters<typeof useMutation>[0]
  onResolved: (resolved: boolean) => void
}) {
  const { isAuthenticated, isLoading } = useConvexAuth()
  const remotePref = useQuery(
    preferenceQuery as never,
    isAuthenticated ? ({} as never) : 'skip',
  ) as { optedOut: boolean | null } | null | undefined
  const persistPref = useMutation(setPreferenceMutation) as unknown as (args: {
    optedOut: boolean
  }) => Promise<unknown>
  const mountedRef = useRef(true)
  const initializedRef = useRef(false)
  const prevLocalRef = useRef<boolean | null>(null)
  const prevRemoteRef = useRef<boolean | null | undefined>(undefined)
  const inFlightCountRef = useRef(0)
  const desiredPersistRef = useRef<boolean | null>(null)
  const persistSeqRef = useRef(0)
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryAttemptRef = useRef(0)
  const retryPendingRef = useRef(false)
  const [retryTick, setRetryTick] = useState(0)

  const clearRetryTimer = useCallback(() => {
    if (retryTimerRef.current !== null) {
      clearTimeout(retryTimerRef.current)
      retryTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      persistSeqRef.current += 1
      clearRetryTimer()
    }
  }, [clearRetryTimer])

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return
    const handleOnline = () => {
      if (desiredPersistRef.current !== null) {
        clearRetryTimer()
        retryAttemptRef.current = 0
        retryPendingRef.current = true
        setRetryTick((n) => n + 1)
      }
    }
    window.addEventListener('online', handleOnline)
    return () => window.removeEventListener('online', handleOnline)
  }, [clearRetryTimer])

  const sendPersist = useCallback(
    (next: boolean) => {
      clearRetryTimer()
      retryPendingRef.current = false
      desiredPersistRef.current = next
      const seq = ++persistSeqRef.current
      inFlightCountRef.current += 1
      let request: Promise<unknown>
      try {
        request = Promise.resolve(persistPref({ optedOut: next }))
      } catch (err) {
        request = Promise.reject(err)
      }
      void request
        .then(() => {
          if (persistSeqRef.current === seq) {
            desiredPersistRef.current = null
            retryAttemptRef.current = 0
            retryPendingRef.current = false
          }
        })
        .catch(() => {
          if (!mountedRef.current || persistSeqRef.current !== seq) return
          if (retryAttemptRef.current >= 5) return
          const delayMs = Math.min(16_000, 1_000 * 2 ** retryAttemptRef.current)
          retryAttemptRef.current += 1
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null
            if (
              mountedRef.current &&
              persistSeqRef.current === seq &&
              desiredPersistRef.current !== null
            ) {
              retryPendingRef.current = true
              setRetryTick((n) => n + 1)
            }
          }, delayMs)
        })
        .finally(() => {
          inFlightCountRef.current = Math.max(0, inFlightCountRef.current - 1)
          if (
            mountedRef.current &&
            inFlightCountRef.current === 0 &&
            desiredPersistRef.current !== null &&
            retryPendingRef.current
          ) {
            setRetryTick((n) => n + 1)
          }
        })
    },
    [persistPref, clearRetryTimer],
  )

  useEffect(() => {
    if (isLoading) {
      clearRetryTimer()
      if (desiredPersistRef.current !== null) {
        retryAttemptRef.current = 0
        retryPendingRef.current = true
      }
      onResolved(false)
      return
    }
    if (!isAuthenticated) {
      clearRetryTimer()
      persistSeqRef.current += 1
      initializedRef.current = false
      prevLocalRef.current = null
      prevRemoteRef.current = undefined
      inFlightCountRef.current = 0
      desiredPersistRef.current = null
      retryAttemptRef.current = 0
      retryPendingRef.current = false
      onResolved(true)
      return
    }
    if (remotePref === undefined || remotePref === null) {
      clearRetryTimer()
      if (desiredPersistRef.current !== null) {
        retryAttemptRef.current = 0
        retryPendingRef.current = true
      }
      onResolved(false)
      return
    }

    const remote = remotePref.optedOut
    if (!initializedRef.current) {
      initializedRef.current = true
      prevRemoteRef.current = remote
      if (remote === true && !optedOut) {
        prevLocalRef.current = true
        writeAnalyticsOptOut(true)
        onResolved(true)
        return
      }
      prevLocalRef.current = optedOut
      if (optedOut && remote !== true) {
        // Local opt-out always wins over a missing or previously opted-in account preference.
        retryAttemptRef.current = 0
        sendPersist(true)
      }
      onResolved(true)
      return
    }

    const localChanged = prevLocalRef.current !== optedOut
    const remoteChanged = prevRemoteRef.current !== remote
    if (localChanged) {
      prevLocalRef.current = optedOut
      prevRemoteRef.current = remote
      retryAttemptRef.current = 0
      // Always persist every local toggle so rapid true -> false -> true transitions never drop
      // the latest choice while an earlier mutation's query echo is still in flight.
      sendPersist(optedOut)
      onResolved(true)
      return
    }
    if (desiredPersistRef.current !== null) {
      prevRemoteRef.current = remote
      if (remote === desiredPersistRef.current && inFlightCountRef.current === 0) {
        clearRetryTimer()
        desiredPersistRef.current = null
        retryAttemptRef.current = 0
        retryPendingRef.current = false
      } else if (retryPendingRef.current && inFlightCountRef.current === 0) {
        retryPendingRef.current = false
        sendPersist(desiredPersistRef.current)
      }
      onResolved(true)
      return
    }
    if (remoteChanged) {
      prevRemoteRef.current = remote
      if (inFlightCountRef.current === 0 && typeof remote === 'boolean' && remote !== optedOut) {
        prevLocalRef.current = remote
        writeAnalyticsOptOut(remote)
      }
    }
    onResolved(true)
  }, [
    isAuthenticated,
    isLoading,
    optedOut,
    remotePref,
    retryTick,
    sendPersist,
    clearRetryTimer,
    onResolved,
  ])

  return null
}

function ExplicitAnalyticsIdentitySync({
  client,
  optedOut,
  distinctId,
  userProperties,
}: {
  client: AnalyticsClient
  optedOut: boolean
  distinctId?: string | null
  userProperties?: Record<string, unknown>
}) {
  const prevExplicitRef = useRef<{ client: AnalyticsClient; id: string } | null>(null)
  useEffect(() => {
    if (!client.enabled || distinctId === undefined) return
    if (!distinctId) {
      if (prevExplicitRef.current?.client === client) {
        prevExplicitRef.current = null
        client.reset()
      } else {
        prevExplicitRef.current = null
        client.resetIfIdentified()
      }
      return
    }
    if (optedOut || client.optedOut) return
    if (prevExplicitRef.current?.client !== client || prevExplicitRef.current.id !== distinctId) {
      prevExplicitRef.current = { client, id: distinctId }
      client.identify(distinctId, userProperties)
    }
  }, [client, optedOut, distinctId, userProperties])
  return null
}

function AnalyticsRouteTracker({
  client,
  optedOut,
  excludePaths,
}: {
  client: AnalyticsClient
  optedOut: boolean
  excludePaths?: readonly string[]
}) {
  const pathname = usePathname()
  const prevRef = useRef<{ client: AnalyticsClient; path: string } | null>(null)

  useEffect(() => {
    const cleanPath = pathname || '/'
    if (isSensitiveAnalyticsPath(cleanPath, excludePaths)) return
    if (prevRef.current?.client === client && prevRef.current.path === cleanPath) return
    if (optedOut || client.optedOut) return
    prevRef.current = { client, path: cleanPath }
    client.addBreadcrumb('navigation', `Route -> ${cleanPath}`)
    client.screen(cleanPath)
  }, [client, optedOut, pathname, excludePaths])

  return null
}

export type AnalyticsProviderProps = {
  /** Convex `api.analytics.config` query for dynamic runtime enablement (including post-launch apps). */
  configQuery?: AnalyticsConfigQuery
  /** Optional Convex `api.auth.account` query for automatic user identification when authenticated. */
  accountQuery?: Parameters<typeof useQuery>[0]
  /** Optional Convex query returning the signed-in user's account-level analytics opt-out preference. */
  preferenceQuery?: Parameters<typeof useQuery>[0]
  /** Optional Convex mutation persisting the signed-in user's account-level analytics opt-out preference. */
  setPreferenceMutation?: Parameters<typeof useMutation>[0]
  /** Explicit distinctId override (useful when auth comes from a custom source). */
  distinctId?: string | null
  /** Optional user traits sent alongside `distinctId`. */
  userProperties?: Record<string, unknown>
  /** App name used for OTLP service.name and event context. */
  appName?: string
  /** App version used for OTLP service.version and crash reports. */
  appVersion?: string
  /** Static project token override (falls back to Convex query then `ONE_PUBLIC_POSTHOG_KEY`). */
  projectToken?: string | null
  /** Static PostHog ingest host override (falls back to Convex query then `ONE_PUBLIC_POSTHOG_HOST`). */
  host?: string | null
  /** Explicitly disable analytics (e.g. during tests or Canvas previews). */
  disabled?: boolean
  /** Enable web session replay when analytics is active (default true). */
  enableSessionReplay?: boolean
  /** Enable console log capture when analytics is active (default true). */
  enableConsoleLogs?: boolean
  /** Additional route prefixes where analytics & session replay must stay suppressed. */
  excludePaths?: readonly string[]
  /** Wrap children automatically in `<AnalyticsErrorBoundary>` (default true). */
  errorBoundary?: boolean
  children: ReactNode
}

const subscribeHydration = () => () => {}
function useIsClient(): boolean {
  return useSyncExternalStore(
    subscribeHydration,
    () => true,
    () => false,
  )
}

export function AnalyticsProvider({
  configQuery,
  accountQuery,
  preferenceQuery,
  setPreferenceMutation,
  distinctId,
  userProperties,
  appName = 'Disposabl App',
  appVersion,
  projectToken: explicitToken,
  host: explicitHost,
  disabled = false,
  enableSessionReplay = true,
  enableConsoleLogs = true,
  excludePaths,
  errorBoundary = true,
  children,
}: AnalyticsProviderProps) {
  const isClient = useIsClient()
  const pathname = usePathname()
  const convexAvailable = useConvexAvailable()
  const [remoteConfig, setRemoteConfig] = useState<AnalyticsPublicConfig | undefined>(undefined)
  const needsAccountConsent = Boolean(convexAvailable && preferenceQuery && setPreferenceMutation)
  const [accountConsentResolved, setAccountConsentResolved] = useState(false)
  const needsAuthSettlement = Boolean(convexAvailable && accountQuery && distinctId === undefined)
  const [authSettled, setAuthSettled] = useState(!needsAuthSettlement)
  const optedOut = useSyncExternalStore(
    subscribeAnalyticsOptOut,
    () => (isClient ? readAnalyticsOptOut() : false),
    () => false,
  )
  const excludePathsKey = excludePaths?.join('\0') ?? ''
  const stableExcludePaths = useMemo<readonly string[] | undefined>(
    () => (excludePathsKey ? excludePathsKey.split('\0') : undefined),
    [excludePathsKey],
  )
  const browserPathname =
    isClient && typeof window !== 'undefined'
      ? (window as unknown as { location?: { pathname?: string } }).location?.pathname
      : undefined
  const onSensitiveRoute =
    isSensitiveAnalyticsPath(pathname, stableExcludePaths) ||
    isSensitiveAnalyticsPath(browserPathname, stableExcludePaths)
  // Hold capture & identification opted-out until signed-in account consent loads so a user who
  // opted out on another device never has replay/events/identity emitted during boot.
  const effectiveOptedOut = optedOut || (needsAccountConsent && !accountConsentResolved)
  const effectiveOptedOutRef = useRef(effectiveOptedOut)
  effectiveOptedOutRef.current = effectiveOptedOut

  const buildConfig = useMemo(() => readBuildTimeConfig(), [])

  // Remote Convex config is authoritative once loaded (so disabling analytics on a live app turns it off
  // immediately even if a build-time token was baked in, and enabling on a live app turns it on immediately).
  const resolved = useMemo<AnalyticsPublicConfig>(() => {
    if (disabled || isAnalyticsSuppressed()) {
      return { enabled: false, projectToken: null, host: DEFAULT_POSTHOG_HOST }
    }
    if (explicitToken !== undefined) {
      const clean = explicitToken?.trim() || null
      return {
        enabled: Boolean(clean),
        projectToken: clean,
        host: normalizePostHogHost(explicitHost ?? buildConfig.host),
      }
    }
    if (convexAvailable && configQuery) {
      if (remoteConfig === undefined) {
        return { enabled: false, projectToken: null, host: DEFAULT_POSTHOG_HOST }
      }
      const clean =
        remoteConfig.enabled && remoteConfig.projectToken?.trim()
          ? remoteConfig.projectToken.trim()
          : null
      return {
        enabled: Boolean(clean),
        projectToken: clean,
        host: normalizePostHogHost(remoteConfig.host),
      }
    }
    return buildConfig
  }, [
    disabled,
    explicitToken,
    explicitHost,
    convexAvailable,
    configQuery,
    remoteConfig,
    buildConfig,
  ])

  const [client, setClient] = useState<AnalyticsClient>(() => defaultNoop)

  useEffect(() => {
    if (!isClient || !resolved.enabled || !resolved.projectToken || onSensitiveRoute) {
      setClient(defaultNoop)
      return
    }
    const adapter = createAnalyticsAdapter({
      projectToken: resolved.projectToken,
      host: resolved.host,
      appName,
      appVersion,
      optedOut: effectiveOptedOutRef.current,
      tracingHosts: extractConvexTracingHosts(),
      enableSessionReplay,
      enableConsoleLogs,
      excludePaths: stableExcludePaths,
    })
    setClient(adapter)
    return () => {
      adapter.destroy()
    }
  }, [
    isClient,
    resolved.enabled,
    resolved.projectToken,
    resolved.host,
    appName,
    appVersion,
    enableSessionReplay,
    enableConsoleLogs,
    onSensitiveRoute,
    stableExcludePaths,
  ])

  const setOptedOut = useCallback(
    (next: boolean) => {
      writeAnalyticsOptOut(next)
      if (next) {
        consumeCrashMarker()
        clearBreadcrumbs()
      }
      if (client.enabled) {
        if (next) client.optOut()
        else if (!needsAccountConsent || accountConsentResolved) client.optIn()
      }
    },
    [client, needsAccountConsent, accountConsentResolved],
  )

  const ctxValue = useMemo<AnalyticsContextValue>(
    () => ({
      client,
      enabled: resolved.enabled,
      optedOut,
      setOptedOut,
    }),
    [client, resolved.enabled, optedOut, setOptedOut],
  )

  const content = errorBoundary ? (
    <AnalyticsErrorBoundary appVersion={appVersion} excludePaths={stableExcludePaths}>
      {children}
    </AnalyticsErrorBoundary>
  ) : (
    children
  )

  return (
    <AnalyticsContext.Provider value={ctxValue}>
      <AnalyticsConsentSync client={client} optedOut={effectiveOptedOut} />
      {convexAvailable && configQuery && (
        <ConvexAnalyticsConfigSync configQuery={configQuery} onConfig={setRemoteConfig} />
      )}
      {needsAccountConsent && preferenceQuery && setPreferenceMutation && (
        <ConvexAnalyticsPreferenceSync
          optedOut={optedOut}
          preferenceQuery={preferenceQuery}
          setPreferenceMutation={setPreferenceMutation}
          onResolved={setAccountConsentResolved}
        />
      )}
      {convexAvailable && accountQuery && distinctId === undefined && (
        <ConvexAnalyticsIdentitySync
          client={client}
          optedOut={effectiveOptedOut}
          accountQuery={accountQuery}
          onAuthSettled={setAuthSettled}
        />
      )}
      <ExplicitAnalyticsIdentitySync
        client={client}
        optedOut={effectiveOptedOut}
        distinctId={distinctId}
        userProperties={userProperties}
      />
      {isClient && client.enabled && !onSensitiveRoute && (!needsAuthSettlement || authSettled) && (
        <AnalyticsRouteTracker
          client={client}
          optedOut={effectiveOptedOut}
          excludePaths={stableExcludePaths}
        />
      )}
      {content}
    </AnalyticsContext.Provider>
  )
}

export function useAnalytics(): AnalyticsClient {
  return useContext(AnalyticsContext).client
}

export function useAnalyticsOptOut(): {
  enabled: boolean
  optedOut: boolean
  setOptedOut: (optedOut: boolean) => void
  toggle: () => void
} {
  const { enabled, optedOut, setOptedOut } = useContext(AnalyticsContext)
  const toggle = useCallback(() => setOptedOut(!optedOut), [optedOut, setOptedOut])
  return { enabled, optedOut, setOptedOut, toggle }
}

function useFlagSubscription(): AnalyticsClient {
  const { client } = useContext(AnalyticsContext)
  const [, setVersion] = useState(0)
  useEffect(() => {
    if (!client.enabled) return
    return client.subscribeFlags(() => setVersion((v) => v + 1))
  }, [client])
  return client
}

export function useFeatureFlag(key: string): FeatureFlagValue | undefined {
  const isClient = useIsClient()
  const client = useFlagSubscription()
  if (!isClient || !client.enabled) return undefined
  return client.getFeatureFlag(key)
}

export function useFeatureFlagEnabled(key: string): boolean | undefined {
  const isClient = useIsClient()
  const client = useFlagSubscription()
  if (!isClient || !client.enabled) return undefined
  return client.isFeatureEnabled(key)
}

export function useFeatureFlagPayload(key: string): unknown {
  const isClient = useIsClient()
  const client = useFlagSubscription()
  if (!isClient || !client.enabled) return undefined
  return client.getFeatureFlagPayload(key)
}

export function useFeatureFlagResult(key: string): FeatureFlagResult | undefined {
  const isClient = useIsClient()
  const client = useFlagSubscription()
  if (!isClient || !client.enabled) return undefined
  return client.getFeatureFlagResult(key)
}

export function useAllFeatureFlags(): Record<string, FeatureFlagValue> {
  const isClient = useIsClient()
  const client = useFlagSubscription()
  if (!isClient || !client.enabled) return {}
  return client.getAllFeatureFlags()
}

export type AnalyticsErrorBoundaryProps = {
  children: ReactNode
  appVersion?: string
  excludePaths?: readonly string[]
  fallback?: (props: { error: Error; reset: () => void }) => ReactNode
}

type ErrorBoundaryState = { error: Error | null }

class AnalyticsErrorBoundaryInner extends Component<
  AnalyticsErrorBoundaryProps & { client: AnalyticsClient },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    const { client, appVersion, excludePaths } = this.props
    if (!client.enabled || client.optedOut) return
    const rawRoute =
      process.env.ONE_PLATFORM === 'web' && typeof window !== 'undefined'
        ? (window as unknown as { location?: { pathname?: string } }).location?.pathname
        : undefined
    if (isSensitiveAnalyticsPath(rawRoute, excludePaths)) return
    const route = sanitizeAnalyticsUrl(rawRoute, excludePaths)
    const safeMessage = redactAnalyticsSecrets(error.message)
    addBreadcrumb('error', `React ErrorBoundary: ${safeMessage}`)
    const platform = (One as unknown as { platform?: string })?.platform ?? 'web'
    persistCrashMarker({
      timestamp: Date.now(),
      route,
      appVersion,
      platform,
      errorName: error.name,
      errorMessage: safeMessage.slice(0, 500),
      breadcrumbs: getBreadcrumbs(),
    })
    client.captureException(error, {
      $exception_handled: false,
      $exception_mechanism: 'react_error_boundary',
      component_stack: info.componentStack ?? undefined,
      route,
    })
    void client.flush()
  }

  private reset = () => {
    this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (error) {
      if (this.props.fallback) {
        return this.props.fallback({ error, reset: this.reset })
      }
      return (
        <div
          role="alert"
          className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-background p-6 text-center text-foreground"
        >
          <h2 className="m-0 text-lg font-semibold">Something went wrong</h2>
          <p className="m-0 max-w-sm text-sm text-muted-foreground">
            An unexpected error occurred. You can try reloading this view.
          </p>
          <Button variant="default" onClick={this.reset}>
            Try again
          </Button>
        </div>
      )
    }
    return this.props.children
  }
}

export function AnalyticsErrorBoundary(props: AnalyticsErrorBoundaryProps) {
  const client = useAnalytics()
  return <AnalyticsErrorBoundaryInner {...props} client={client} />
}

export function AnalyticsPrivacyRow({
  label = 'Usage analytics & crash reports',
  subtitle = 'Help improve the app with anonymous usage data, session diagnostics, and crash reports.',
  className,
}: {
  label?: string
  subtitle?: string
  className?: string
}) {
  const { enabled, optedOut, setOptedOut } = useAnalyticsOptOut()
  if (!enabled) return null
  const capturing = !optedOut
  return (
    <div
      className={
        className ??
        'flex min-h-12 w-full min-w-0 items-center justify-between gap-3 px-4 py-3 text-left'
      }
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{label}</span>
        <span className="text-xs leading-snug break-words text-muted-foreground">{subtitle}</span>
      </div>
      <Switch
        aria-label={label}
        checked={capturing}
        onCheckedChange={(checked) => {
          try {
            One.Haptics?.selection?.()
          } catch {
            /* ignore */
          }
          setOptedOut(!checked)
        }}
      />
    </div>
  )
}

export function AnalyticsPrivacyCard({
  label,
  subtitle,
  className,
}: {
  label?: string
  subtitle?: string
  className?: string
}) {
  const { enabled } = useAnalyticsOptOut()
  if (!enabled) return null
  return (
    <div className={className ?? 'rounded-xl border border-border bg-card'}>
      <AnalyticsPrivacyRow label={label} subtitle={subtitle} />
    </div>
  )
}

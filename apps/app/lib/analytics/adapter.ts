import {
  ErrorTracking,
  PostHogCore,
  PostHogLogs,
  PostHogMetrics,
  PostHogTraces,
  resolveMetricsConfig,
  resolveTracesConfig,
  SyncSpanContextManager,
  type Logger as CoreInternalLogger,
  type PostHogFetchOptions,
  type PostHogFetchResponse,
  type PostHogPersistedProperty,
  type Properties,
  type ResolvedPostHogLogsConfig,
  type Span,
} from '@posthog/core'
import { One } from 'one'
import {
  addBreadcrumb as recordBreadcrumb,
  consumeCrashMarker,
  getBreadcrumbs,
  persistCrashMarker,
} from './breadcrumbs'
import {
  isSensitiveAnalyticsPath,
  redactAnalyticsSecrets,
  sanitizeAnalyticsUrl,
  sanitizeAnalyticsValue,
} from './privacy'
import { createSafeStorage, type KeyValueStorage } from './storage'
import {
  createNoopAnalyticsClient,
  normalizePostHogHost,
  type AnalyticsAdapterOptions,
  type AnalyticsBreadcrumb,
  type AnalyticsClient,
  type AnalyticsLogAttributes,
  type AnalyticsLogger,
  type AnalyticsMetricAttributes,
  type AnalyticsMetrics,
  type AnalyticsSeverity,
  type AnalyticsSpanHandle,
  type AnalyticsTraces,
  type FeatureFlagResult,
  type FeatureFlagValue,
} from './types'

const LIBRARY_ID = 'disposabl-one'
const LIBRARY_VERSION = '1.0.0'
const PERSIST_PREFIX = 'disposabl.posthog.'
// Track process-lifetime Application Opened emission per app config so transient sensitive-route
// suppression (e.g. / -> /login -> /) does not emit duplicate cold-start Application Opened events.
const openedAppKeys = new Set<string>()

function toFlagValue(value: unknown): FeatureFlagValue | undefined {
  return typeof value === 'boolean' || typeof value === 'string' ? value : undefined
}

function readOneContext(appName: string, appVersion?: string): Record<string, unknown> {
  const props: Record<string, unknown> = {
    app_name: appName,
    $app_name: appName,
    platform: (One as unknown as { platform?: string })?.platform ?? 'native',
  }
  if (appVersion) {
    props.app_version = appVersion
    props.$app_version = appVersion
  }
  try {
    const info = (One as unknown as { AppInfo?: Record<string, unknown> })?.AppInfo
    if (info) {
      if (typeof info.version === 'string' && info.version) {
        props.$app_version = info.version
        props.app_version = info.version
      }
      if (typeof info.build === 'string' && info.build) props.$app_build = info.build
      const appId =
        typeof info.applicationId === 'string' && info.applicationId
          ? info.applicationId
          : typeof info.bundleId === 'string' && info.bundleId
            ? info.bundleId
            : null
      if (appId) props.$app_namespace = appId
      if (typeof info.name === 'string' && info.name) props.$app_name = info.name
    }
  } catch {
    /* ignore */
  }
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions()
    if (resolved.locale) props.$locale = resolved.locale
    if (resolved.timeZone) props.$timezone = resolved.timeZone
  } catch {
    /* ignore */
  }
  return props
}

function createErrorBuilder(): ErrorTracking.ErrorPropertiesBuilder {
  return new ErrorTracking.ErrorPropertiesBuilder(
    [
      new ErrorTracking.ErrorEventCoercer(),
      new ErrorTracking.PromiseRejectionEventCoercer(),
      new ErrorTracking.DOMExceptionCoercer(),
      new ErrorTracking.ErrorCoercer(),
      new ErrorTracking.ObjectCoercer(),
      new ErrorTracking.StringCoercer(),
      new ErrorTracking.PrimitiveCoercer(),
    ],
    ErrorTracking.createDefaultStackParser(),
  )
}

class OnePostHogClient extends PostHogCore {
  private readonly storage: KeyValueStorage
  private readonly baseProps: Record<string, unknown>
  private readonly isOptedOutFn: () => boolean
  private readonly errorBuilder: ErrorTracking.ErrorPropertiesBuilder

  constructor(
    projectToken: string,
    host: string,
    optedOut: boolean,
    storage: KeyValueStorage,
    baseProps: Record<string, unknown>,
    isOptedOutFn: () => boolean,
  ) {
    super(projectToken, {
      host,
      defaultOptIn: !optedOut,
      flushAt: 15,
      flushInterval: 10_000,
      sendFeatureFlagEvent: true,
    })
    this.storage = storage
    this.baseProps = baseProps
    this.isOptedOutFn = isOptedOutFn
    this.errorBuilder = createErrorBuilder()
  }

  async fetch(url: string, options: PostHogFetchOptions): Promise<PostHogFetchResponse> {
    if (
      this.isOptedOutFn() &&
      /\/(?:batch|capture|i\/v1\/(?:logs|metrics|traces))\/?(?:\?|$)/i.test(url)
    ) {
      return {
        status: 204,
        text: async () => '',
        json: async () => ({}),
        headers: { get: () => null },
      }
    }
    const res = await fetch(url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      signal: options.signal,
    })
    return {
      status: res.status,
      text: () => res.text(),
      json: () => res.json(),
      headers: res.headers,
    }
  }

  getLibraryId(): string {
    return LIBRARY_ID
  }

  getLibraryVersion(): string {
    return LIBRARY_VERSION
  }

  getCustomUserAgent(): string {
    return `${LIBRARY_ID}/${LIBRARY_VERSION}`
  }

  getPersistedProperty<T>(key: PostHogPersistedProperty): T | undefined {
    const raw = this.storage.getItem(`${PERSIST_PREFIX}${String(key)}`)
    if (raw === null) return undefined
    try {
      return JSON.parse(raw) as T
    } catch {
      return undefined
    }
  }

  setPersistedProperty<T>(key: PostHogPersistedProperty, value: T | null): void {
    const fullKey = `${PERSIST_PREFIX}${String(key)}`
    if (value === null || value === undefined) {
      this.storage.removeItem(fullKey)
      return
    }
    try {
      this.storage.setItem(fullKey, JSON.stringify(value))
    } catch {
      /* ignore storage errors */
    }
  }

  override getCommonEventProperties(): Properties {
    return {
      ...super.getCommonEventProperties(),
      ...this.baseProps,
    } as Properties
  }

  captureStructuredException(error: unknown, additionalProperties?: Record<string, unknown>): void {
    try {
      const errProps = this.errorBuilder.buildFromUnknown(error, {
        mechanism: { handled: true, type: 'generic' },
      })
      const sanitizedErrProps = sanitizeAnalyticsValue(errProps) as Record<string, unknown>
      const sanitizedExtra = additionalProperties
        ? (sanitizeAnalyticsValue(additionalProperties) as Record<string, unknown>)
        : undefined
      this.capture('$exception', {
        ...sanitizedErrProps,
        ...sanitizedExtra,
      } as Properties)
    } catch {
      const message = redactAnalyticsSecrets(error instanceof Error ? error.message : String(error))
      const name = error instanceof Error ? error.name : 'Error'
      this.capture('$exception', {
        $exception_message: message,
        $exception_type: name,
        ...(error instanceof Error && error.stack
          ? { $exception_stack_trace_raw: redactAnalyticsSecrets(error.stack) }
          : {}),
        ...(additionalProperties
          ? (sanitizeAnalyticsValue(additionalProperties) as Record<string, unknown>)
          : {}),
      } as Properties)
    }
  }
}

function createSilentCoreLogger(): CoreInternalLogger {
  const logger: CoreInternalLogger = {
    critical: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    createLogger: () => logger,
  }
  return logger
}

export function createAnalyticsAdapter(options: AnalyticsAdapterOptions): AnalyticsClient {
  const token = options.projectToken.trim()
  if (!token) {
    return createNoopAnalyticsClient(options.optedOut)
  }

  const host = normalizePostHogHost(options.host)
  const storage = createSafeStorage()
  const baseProps = readOneContext(options.appName, options.appVersion)
  const environment = options.environment || process.env.NODE_ENV || 'production'
  const excludePaths = options.excludePaths
  let isOptedOut = options.optedOut
  let destroyed = false
  let currentScreen: string | undefined
  let currentAppState: 'foreground' | 'background' = 'foreground'
  const client = new OnePostHogClient(
    token,
    host,
    options.optedOut,
    storage,
    baseProps,
    () => isOptedOut,
  )
  const flagListeners = new Set<() => void>()
  const notifyFlags = () => {
    for (const listener of flagListeners) {
      try {
        listener()
      } catch {
        /* ignore */
      }
    }
  }

  const initialId =
    typeof options.initialDistinctId === 'string'
      ? options.initialDistinctId.trim() || null
      : options.initialDistinctId
  const safePropsKey = (props?: Record<string, unknown>): string => {
    if (!props) return ''
    try {
      return JSON.stringify(props)
    } catch {
      return Object.keys(props).sort().join(',')
    }
  }
  let lastIdentified: { id: string; propsKey: string } | null = null

  // Reconcile settled auth identity BEFORE optIn/boot events so a signed-out relaunch or
  // account switch never attributes Application Opened, $app_crash_recovery, or /flags to a prior user.
  if (initialId === null) {
    const currentId = client.getDistinctId()
    const anonId = client.getAnonymousId()
    if (currentId && anonId && currentId !== anonId) {
      client.reset()
    }
  } else if (typeof initialId === 'string') {
    const currentId = client.getDistinctId()
    const anonId = client.getAnonymousId()
    if (currentId && anonId && currentId !== anonId && currentId !== initialId) {
      client.reset()
    }
  }

  if (options.optedOut) {
    void client.optOut()
  } else {
    void client.optIn()
    if (typeof initialId === 'string') {
      lastIdentified = { id: initialId, propsKey: safePropsKey(options.initialUserProperties) }
      client.identify(initialId, options.initialUserProperties as Properties | undefined)
    }
  }

  const unsubCoreFlags = client.on('featureflags', () => {
    if (!destroyed) notifyFlags()
  })

  // Wire official @posthog/core beta Logs, Metrics, and Traces directly onto `PostHogCore`
  // (which structurally implements LogsHost, MetricsHost, and TracesHost with built-in OTLP transport & retry).
  const coreLogger = createSilentCoreLogger()
  const platformAttrs: Record<string, string> = {
    'disposabl.platform': String(baseProps.platform ?? 'native'),
    ...(typeof baseProps.$os === 'string' ? { 'os.name': baseProps.$os } : {}),
    ...(typeof baseProps.$os_version === 'string' ? { 'os.version': baseProps.$os_version } : {}),
  }

  const logsConfig: ResolvedPostHogLogsConfig = {
    serviceName: options.appName,
    environment,
    ...(options.appVersion ? { serviceVersion: options.appVersion } : {}),
    resourceAttributes: platformAttrs,
    maxBufferSize: 50,
    maxQueueSize: 200,
    flushIntervalMs: 10_000,
    maxBatchRecordsPerPost: 50,
    maxLogsPerInterval: 500,
    rateCapWindowMs: 60_000,
    backgroundFlushBudgetMs: 3_000,
    terminationFlushBudgetMs: 1_000,
    beforeSend: [
      (record) => {
        if (destroyed || isOptedOut) return null
        return {
          ...record,
          body: typeof record.body === 'string' ? redactAnalyticsSecrets(record.body) : record.body,
          ...(record.attributes
            ? {
                attributes: sanitizeAnalyticsValue(
                  record.attributes,
                  excludePaths,
                ) as typeof record.attributes,
              }
            : {}),
        }
      },
    ],
  }

  const logsEngine = new PostHogLogs(
    client,
    logsConfig,
    coreLogger,
    () => ({
      distinctId: client.getDistinctId(),
      sessionId: client.getSessionId(),
      ...(currentScreen ? { screenName: currentScreen } : {}),
      appState: currentAppState,
    }),
    (fn) => fn(),
    undefined,
    LIBRARY_ID,
    () => isOptedOut,
  )

  const metricsConfig = resolveMetricsConfig({
    serviceName: options.appName,
    environment,
    ...(options.appVersion ? { serviceVersion: options.appVersion } : {}),
    resourceAttributes: platformAttrs,
  })
  const metricsEngine = new PostHogMetrics(client, metricsConfig, coreLogger)

  const tracesConfig = resolveTracesConfig(
    {
      serviceName: options.appName,
      environment,
      ...(options.appVersion ? { serviceVersion: options.appVersion } : {}),
      beforeSpanSend: [
        (span) => {
          if (destroyed || isOptedOut) return null
          return {
            ...span,
            name: typeof span.name === 'string' ? redactAnalyticsSecrets(span.name) : span.name,
            ...(span.status
              ? {
                  status: {
                    ...span.status,
                    ...(typeof span.status.message === 'string'
                      ? { message: redactAnalyticsSecrets(span.status.message) }
                      : {}),
                  },
                }
              : {}),
            attributes: span.attributes
              ? (sanitizeAnalyticsValue(span.attributes, excludePaths) as typeof span.attributes)
              : span.attributes,
            events: Array.isArray(span.events)
              ? span.events.map((ev) => ({
                  ...ev,
                  name: typeof ev.name === 'string' ? redactAnalyticsSecrets(ev.name) : ev.name,
                  ...(ev.attributes
                    ? {
                        attributes: sanitizeAnalyticsValue(
                          ev.attributes,
                          excludePaths,
                        ) as typeof ev.attributes,
                      }
                    : {}),
                }))
              : span.events,
          }
        },
      ],
    },
    platformAttrs,
    coreLogger,
  )
  const tracesEngine = new PostHogTraces(
    client,
    tracesConfig,
    coreLogger,
    () => ({
      distinctId: client.getDistinctId(),
      sessionId: client.getSessionId(),
      ...(currentScreen ? { screenName: currentScreen } : {}),
      appState: currentAppState,
    }),
    new SyncSpanContextManager(),
  )

  const emitLog = (
    level: AnalyticsSeverity,
    message: string,
    attributes?: AnalyticsLogAttributes,
  ) => {
    if (destroyed || isOptedOut) return
    try {
      logsEngine.captureLog({
        body: message,
        level,
        ...(attributes ? { attributes } : {}),
      })
    } catch {
      /* ignore */
    }
  }

  const logger: AnalyticsLogger = {
    emit: emitLog,
    trace: (m, a) => emitLog('trace', m, a),
    debug: (m, a) => emitLog('debug', m, a),
    info: (m, a) => emitLog('info', m, a),
    warn: (m, a) => emitLog('warn', m, a),
    error: (m, a) => emitLog('error', m, a),
    fatal: (m, a) => emitLog('fatal', m, a),
  }

  const metrics: AnalyticsMetrics = {
    count(name, value = 1, attributes) {
      if (destroyed || isOptedOut) return
      try {
        metricsEngine.count(name, value, attributes ? { attributes } : undefined)
      } catch {
        /* ignore */
      }
    },
    gauge(name, value, attributes) {
      if (destroyed || isOptedOut) return
      try {
        metricsEngine.gauge(name, value, attributes ? { attributes } : undefined)
      } catch {
        /* ignore */
      }
    },
    histogram(name, value, opts) {
      if (destroyed || isOptedOut) return
      try {
        metricsEngine.histogram(name, value, opts)
      } catch {
        /* ignore */
      }
    },
  }

  const wrapSpan = (span: Span): AnalyticsSpanHandle => ({
    end: () => {
      try {
        span.end()
      } catch {
        /* ignore */
      }
    },
    setAttribute: (k, v) => {
      try {
        span.setAttribute(k, v)
      } catch {
        /* ignore */
      }
    },
    recordException: (error) => {
      try {
        span.recordException(error)
      } catch {
        /* ignore */
      }
    },
  })

  const traces: AnalyticsTraces = {
    startSpan(name, attributes) {
      if (destroyed || isOptedOut) {
        return { end: () => {}, setAttribute: () => {}, recordException: () => {} }
      }
      return wrapSpan(tracesEngine.startSpan(name, attributes ? { attributes } : undefined))
    },
    withSpan(name, fn, attributes) {
      if (destroyed || isOptedOut) return fn()
      return tracesEngine.withSpan(name, attributes ? { attributes } : {}, () => fn())
    },
  }

  const captureException = (error: unknown, properties?: Record<string, unknown>) => {
    if (destroyed || isOptedOut) return
    const breadcrumbs = getBreadcrumbs()
    const errorObj = error instanceof Error ? error : null
    // Only persist a next-launch crash recovery marker for fatal/unhandled paths.
    if (properties?.$exception_handled === false) {
      persistCrashMarker({
        timestamp: Date.now(),
        route: sanitizeAnalyticsUrl(currentScreen, excludePaths),
        appVersion: options.appVersion,
        platform: String(baseProps.platform ?? 'native'),
        errorName: errorObj?.name ?? 'Error',
        errorMessage: redactAnalyticsSecrets(errorObj?.message ?? String(error)).slice(0, 500),
        breadcrumbs,
      })
    }
    client.captureStructuredException(error, {
      ...(breadcrumbs.length ? { $breadcrumbs: breadcrumbs } : {}),
      ...(currentScreen ? { route: sanitizeAnalyticsUrl(currentScreen, excludePaths) } : {}),
      ...properties,
    })
  }

  const flushAll = async () => {
    if (destroyed || isOptedOut) return
    await Promise.allSettled([
      client.flush(),
      logsEngine.flush(),
      metricsEngine.flush(),
      tracesEngine.flush(),
    ])
  }

  const openKey = `${token}|${host}|${options.appName}`
  let bootEventsEmitted = false
  const emitBootEvents = () => {
    if (bootEventsEmitted || destroyed || isOptedOut) return
    bootEventsEmitted = true
    const priorCrash = consumeCrashMarker()
    if (priorCrash) {
      client.capture('$app_crash_recovery', {
        crash_timestamp: priorCrash.timestamp,
        crash_route: priorCrash.route,
        crash_app_version: priorCrash.appVersion,
        crash_platform: priorCrash.platform,
        crash_error_name: priorCrash.errorName,
        crash_error_message: priorCrash.errorMessage,
        crash_breadcrumbs: priorCrash.breadcrumbs,
      } as Properties)
    }
    if (!openedAppKeys.has(openKey)) {
      openedAppKeys.add(openKey)
      client.capture('Application Opened')
    }
    void client.reloadFeatureFlagsAsync().catch(() => {})
  }

  let teardownAdapter: (() => void) | undefined

  // Hydrate async native device metadata (systemName, systemVersion, model, interfaceIdiom)
  // via One.Device.getInfo() before emitting Application Opened so boot & subsequent events carry it.
  const deviceApi = (
    One as unknown as {
      Device?: {
        getInfo?: () => Promise<{
          model?: string
          systemName?: string
          systemVersion?: string
          interfaceIdiom?: string
          isSimulator?: boolean
        }>
      }
    }
  )?.Device
  if (typeof deviceApi?.getInfo === 'function') {
    let bootEmitted = false
    const finishBoot = () => {
      if (bootEmitted) return
      bootEmitted = true
      emitBootEvents()
    }
    const bootTimer = setTimeout(finishBoot, 150)
    ;(bootTimer as unknown as { unref?: () => void })?.unref?.()
    void deviceApi
      .getInfo()
      .then((dev) => {
        if (!dev || destroyed) return
        if (typeof dev.systemName === 'string' && dev.systemName) {
          baseProps.$os = dev.systemName
          platformAttrs['os.name'] = dev.systemName
          if (tracesConfig.resourceAttributes) {
            tracesConfig.resourceAttributes['os.name'] = dev.systemName
          }
        }
        if (typeof dev.systemVersion === 'string' && dev.systemVersion) {
          baseProps.$os_version = dev.systemVersion
          platformAttrs['os.version'] = dev.systemVersion
          if (tracesConfig.resourceAttributes) {
            tracesConfig.resourceAttributes['os.version'] = dev.systemVersion
          }
        }
        if (typeof dev.model === 'string' && dev.model) {
          baseProps.$device_name = dev.model
        }
        if (typeof dev.interfaceIdiom === 'string' && dev.interfaceIdiom) {
          baseProps.$device_type = dev.interfaceIdiom
        }
        if (typeof dev.isSimulator === 'boolean') {
          baseProps.$is_simulator = dev.isSimulator
          if (dev.isSimulator) {
            isOptedOut = true
            void client.optOut()
            teardownAdapter?.()
            return
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(bootTimer)
        finishBoot()
      })
  } else {
    emitBootEvents()
  }

  // Subscribe to native global uncaught error and unhandled promise rejection events (forwarded by One on iOS/Android/macOS).
  const onGlobalError = (event: unknown) => {
    if (destroyed || isOptedOut) return
    const errEvent = event as {
      error?: unknown
      message?: string
      filename?: string
      lineno?: number
      colno?: number
    }
    const err = errEvent?.error ?? new Error(errEvent?.message || 'Uncaught runtime error')
    recordBreadcrumb('error', err instanceof Error ? err.message : String(err))
    captureException(err, {
      $exception_handled: false,
      ...(errEvent?.filename ? { $exception_filename: errEvent.filename } : {}),
      ...(typeof errEvent?.lineno === 'number' ? { $exception_lineno: errEvent.lineno } : {}),
      ...(typeof errEvent?.colno === 'number' ? { $exception_colno: errEvent.colno } : {}),
    })
    void flushAll()
  }

  const onUnhandledRejection = (event: unknown) => {
    if (destroyed || isOptedOut) return
    const rejEvent = event as { reason?: unknown }
    const reason = rejEvent?.reason ?? new Error('Unhandled promise rejection')
    recordBreadcrumb('error', reason instanceof Error ? reason.message : String(reason))
    captureException(reason, {
      $exception_handled: false,
      $exception_mechanism: 'onunhandledrejection',
    })
    void flushAll()
  }

  let attachedGlobalListeners = false
  if (typeof globalThis.addEventListener === 'function') {
    try {
      globalThis.addEventListener('error', onGlobalError as EventListener)
      globalThis.addEventListener('unhandledrejection', onUnhandledRejection as EventListener)
      attachedGlobalListeners = true
    } catch {
      /* ignore in environments without EventTarget support */
    }
  }

  // Mirror console.warn / console.error into breadcrumbs + PostHog Logs without recursion.
  let restoreConsole: (() => void) | undefined
  if (options.enableConsoleLogs !== false && typeof console !== 'undefined') {
    const origWarn = console.warn
    const origError = console.error
    let inHook = false
    const wrap =
      (level: 'warn' | 'error', orig: (...args: unknown[]) => void) =>
      (...args: unknown[]) => {
        orig.apply(console, args)
        if (inHook || destroyed || isOptedOut) return
        inHook = true
        try {
          const raw = args
            .map((a) =>
              typeof a === 'string'
                ? a
                : a instanceof Error
                  ? `${a.name}: ${a.message}`
                  : String(a),
            )
            .join(' ')
          // Redact sensitive values BEFORE truncating so secrets cannot be partially preserved.
          const text = redactAnalyticsSecrets(raw).slice(0, 500)
          if (text) {
            recordBreadcrumb('console', text, { level })
            emitLog(level, text, { source: 'console' })
          }
        } catch {
          /* never break console */
        } finally {
          inHook = false
        }
      }
    console.warn = wrap('warn', origWarn)
    console.error = wrap('error', origError)
    restoreConsole = () => {
      console.warn = origWarn
      console.error = origError
    }
  }

  // Subscribe to native AppState lifecycle for foreground flag refresh & background flush.
  let unsubAppState: (() => void) | undefined
  try {
    if (typeof One.AppState?.subscribe === 'function') {
      unsubAppState = One.AppState.subscribe((state) => {
        if (destroyed) return
        currentAppState = state === 'background' ? 'background' : 'foreground'
        if (isOptedOut) return
        recordBreadcrumb('lifecycle', `AppState -> ${state}`)
        if (state === 'active') {
          client.capture('Application Became Active')
          void client.reloadFeatureFlagsAsync().catch(() => {})
        } else if (state === 'background') {
          client.capture('Application Backgrounded')
          void flushAll()
        }
      })
    }
  } catch {
    /* ignore */
  }

  const destroy = () => {
    if (destroyed) return
    destroyed = true
    unsubCoreFlags?.()
    unsubAppState?.()
    restoreConsole?.()
    if (attachedGlobalListeners && typeof globalThis.removeEventListener === 'function') {
      try {
        globalThis.removeEventListener('error', onGlobalError as EventListener)
        globalThis.removeEventListener('unhandledrejection', onUnhandledRejection as EventListener)
      } catch {
        /* ignore */
      }
    }
    flagListeners.clear()
    if (isOptedOut) {
      logsEngine.clearQueue()
      metricsEngine.reset()
      tracesEngine.reset()
      return
    }
    void Promise.allSettled([
      logsEngine.flush(),
      metricsEngine.flush(),
      tracesEngine.flush(),
      client.shutdown(1000),
    ])
  }
  teardownAdapter = destroy

  return {
    get enabled() {
      return !destroyed
    },
    get optedOut() {
      return isOptedOut
    },
    capture(event, properties) {
      if (destroyed || isOptedOut) return
      client.capture(event, properties as Properties)
    },
    screen(name, properties) {
      if (isSensitiveAnalyticsPath(name, excludePaths)) {
        currentScreen = undefined
        return
      }
      currentScreen = name
      if (destroyed || isOptedOut) return
      client.capture('$screen', { $screen_name: name, ...properties } as Properties)
    },
    identify(distinctId, properties) {
      if (destroyed || isOptedOut || !distinctId.trim()) return
      const cleanId = distinctId.trim()
      const propsKey = safePropsKey(properties)
      const currentId = client.getDistinctId()
      const anonId = client.getAnonymousId()
      if (
        lastIdentified &&
        lastIdentified.id === cleanId &&
        lastIdentified.propsKey === propsKey &&
        currentId === cleanId
      ) {
        return
      }
      if (currentId && anonId && currentId !== anonId && currentId !== cleanId) {
        client.reset()
        logsEngine.reset()
        if (isOptedOut) void client.optOut()
        else void client.optIn()
      }
      lastIdentified = { id: cleanId, propsKey }
      client.identify(cleanId, properties as Properties)
    },
    reset() {
      if (destroyed) return
      lastIdentified = null
      client.reset()
      logsEngine.reset()
      if (isOptedOut) void client.optOut()
      else void client.optIn()
    },
    resetIfIdentified() {
      if (destroyed) return
      const currentId = client.getDistinctId()
      const anonId = client.getAnonymousId()
      if (!currentId || !anonId || currentId === anonId) return
      lastIdentified = null
      client.reset()
      logsEngine.reset()
      if (isOptedOut) void client.optOut()
      else void client.optIn()
    },
    group(type, key, properties) {
      if (destroyed || isOptedOut) return
      client.group(type, key, properties as Properties)
    },
    captureException,
    addBreadcrumb(
      category: AnalyticsBreadcrumb['category'],
      message: string,
      data?: Record<string, unknown>,
    ) {
      if (destroyed || isOptedOut) return
      recordBreadcrumb(category, message, data)
    },
    getFeatureFlag(key) {
      if (destroyed) return undefined
      return toFlagValue(client.getFeatureFlag(key))
    },
    isFeatureEnabled(key) {
      if (destroyed) return undefined
      return client.isFeatureEnabled(key)
    },
    getFeatureFlagPayload(key) {
      if (destroyed) return undefined
      return client.getFeatureFlagPayload(key)
    },
    getFeatureFlagResult(key): FeatureFlagResult | undefined {
      if (destroyed) return undefined
      const res = client.getFeatureFlagResult(key)
      if (!res) return undefined
      return {
        key: res.key,
        enabled: res.enabled,
        ...(typeof res.variant === 'string' ? { variant: res.variant } : {}),
        ...(res.payload !== undefined ? { payload: res.payload } : {}),
      }
    },
    getAllFeatureFlags() {
      if (destroyed) return {}
      const out: Record<string, FeatureFlagValue> = {}
      const flags = client.getFeatureFlags()
      if (flags) {
        for (const [k, v] of Object.entries(flags)) {
          const val = toFlagValue(v)
          if (val !== undefined) out[k] = val
        }
      }
      return out
    },
    async reloadFeatureFlags() {
      if (destroyed) return
      await client.reloadFeatureFlagsAsync()
      notifyFlags()
    },
    getSessionId() {
      if (destroyed) return undefined
      return client.getSessionId() || undefined
    },
    getDistinctId() {
      if (destroyed) return undefined
      return client.getDistinctId() || undefined
    },
    optOut() {
      isOptedOut = true
      if (!destroyed) {
        void client.optOut()
        logsEngine.clearQueue()
        metricsEngine.reset()
        tracesEngine.reset()
        consumeCrashMarker()
      }
    },
    optIn() {
      isOptedOut = false
      if (!destroyed) {
        void client.optIn()
        if (!bootEventsEmitted) emitBootEvents()
        else void client.reloadFeatureFlagsAsync().catch(() => {})
      }
    },
    flush: flushAll,
    logger,
    metrics,
    traces,
    subscribeFlags(listener) {
      flagListeners.add(listener)
      return () => {
        flagListeners.delete(listener)
      }
    },
    destroy,
  }
}

import posthog, { type PostHog } from 'posthog-js'
import {
  addBreadcrumb as recordBreadcrumb,
  consumeCrashMarker,
  getBreadcrumbs,
} from './breadcrumbs'
import {
  isSensitiveAnalyticsPath,
  redactAnalyticsSecrets,
  sanitizeAnalyticsUrl,
  sanitizeAnalyticsValue,
  sanitizePostHogEvent,
  SENSITIVE_URL_QUERY_KEYS,
} from './privacy'
import {
  createNoopAnalyticsClient,
  derivePostHogUiHost,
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

let nextInstanceSeq = 0

function toFlagValue(value: unknown): FeatureFlagValue | undefined {
  return typeof value === 'boolean' || typeof value === 'string' ? value : undefined
}

export function createAnalyticsAdapter(options: AnalyticsAdapterOptions): AnalyticsClient {
  if (typeof window === 'undefined' || !options.projectToken.trim()) {
    return createNoopAnalyticsClient(options.optedOut)
  }

  const host = normalizePostHogHost(options.host)
  const uiHost = derivePostHogUiHost(host)
  const enableReplay = options.enableSessionReplay !== false
  const enableConsole = options.enableConsoleLogs !== false
  const environment = options.environment || process.env.NODE_ENV || 'production'
  const excludePaths = options.excludePaths
  let isOptedOut = options.optedOut
  let destroyed = false
  let crashRecoveryChecked = false
  const currentBrowserPathname = () =>
    typeof window !== 'undefined' ? window.location?.pathname : undefined
  const isOnSensitivePath = () => isSensitiveAnalyticsPath(currentBrowserPathname(), excludePaths)
  const seedSanitizedInitialPersonInfo = (
    ph: Pick<PostHog, 'get_property' | 'register' | 'register_once'>,
  ) => {
    const rawRef = typeof document !== 'undefined' ? document.referrer : ''
    const safeReferrer = rawRef
      ? (sanitizeAnalyticsUrl(rawRef, excludePaths) ?? '$direct')
      : '$direct'
    const safeUrl =
      typeof window !== 'undefined' && window.location?.href
        ? sanitizeAnalyticsUrl(window.location.href, excludePaths)
        : undefined
    try {
      const existing = ph.get_property?.('$initial_person_info') as
        { r?: string; u?: string } | string | undefined
      if (!existing || existing === 'None' || typeof existing !== 'object') {
        ph.register_once({
          $initial_person_info: {
            r: safeReferrer,
            ...(safeUrl ? { u: safeUrl } : {}),
          },
        })
      } else {
        const nextR = existing.r
          ? (sanitizeAnalyticsUrl(existing.r, excludePaths) ?? '$direct')
          : '$direct'
        const nextU = existing.u ? sanitizeAnalyticsUrl(existing.u, excludePaths) : undefined
        if (nextR !== existing.r || nextU !== existing.u) {
          ph.register({
            $initial_person_info: {
              r: nextR,
              ...(nextU ? { u: nextU } : {}),
            },
          })
        }
      }
    } catch {
      /* ignore */
    }
  }
  const emitPriorCrashIfAny = (ph: Pick<PostHog, 'capture'>) => {
    if (crashRecoveryChecked || destroyed || isOptedOut || isOnSensitivePath()) return
    crashRecoveryChecked = true
    const priorCrash = consumeCrashMarker()
    if (priorCrash) {
      ph.capture('$app_crash_recovery', {
        crash_timestamp: priorCrash.timestamp,
        crash_route: sanitizeAnalyticsUrl(priorCrash.route, excludePaths),
        crash_app_version: priorCrash.appVersion,
        crash_platform: priorCrash.platform,
        crash_error_name: priorCrash.errorName,
        crash_error_message: priorCrash.errorMessage
          ? redactAnalyticsSecrets(priorCrash.errorMessage)
          : undefined,
        crash_breadcrumbs: priorCrash.breadcrumbs,
      })
    }
  }
  const flagListeners = new Set<() => void>()
  const notifyFlags = () => {
    for (const listener of flagListeners) {
      try {
        listener()
      } catch {
        /* ignore subscriber errors */
      }
    }
  }

  const stopPostHogInstance = (
    ph: Pick<PostHog, 'stopSessionRecording' | 'stopExceptionAutocapture' | 'set_config'>,
  ) => {
    try {
      ph.stopSessionRecording()
    } catch {
      /* ignore */
    }
    try {
      ph.stopExceptionAutocapture()
    } catch {
      /* ignore */
    }
    try {
      // Stop autocapture, SPA pageviews, exceptions, replay, and drop any residual events in memory
      // without calling opt_out_capturing() (which would permanently persist opt-out in localStorage).
      ph.set_config({
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        enable_heatmaps: false,
        capture_exceptions: false,
        capture_performance: false,
        capture_webmcp: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_product_tours: true,
        __add_tracing_headers: [],
        before_send: () => null,
      })
    } catch {
      /* ignore */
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

  const registerSuperProperties = (ph: PostHog) => {
    ph.register({
      app_name: options.appName,
      platform: 'web',
      ...(options.appVersion ? { app_version: options.appVersion } : {}),
    })
  }

  const isInstanceIdentified = (ph: PostHog): boolean => {
    try {
      const userState = ph.get_property?.('$user_state')
      if (userState === 'identified') return true
      if (userState === 'anonymous') return false
      const distinctId = ph.get_distinct_id?.()
      const deviceId = ph.get_property?.('$device_id')
      return (
        typeof distinctId === 'string' &&
        typeof deviceId === 'string' &&
        Boolean(distinctId) &&
        Boolean(deviceId) &&
        distinctId !== deviceId
      )
    } catch {
      return false
    }
  }

  const instanceName = `disposabl_${++nextInstanceSeq}`
  const instance = posthog.init(
    options.projectToken.trim(),
    {
      api_host: host,
      ui_host: uiHost,
      defaults: 'latest',
      person_profiles: 'always',
      get_current_url: (url) => sanitizeAnalyticsUrl(url, excludePaths) ?? url,
      disable_capture_url_hashes: true,
      mask_personal_data_properties: true,
      custom_personal_data_properties: [...SENSITIVE_URL_QUERY_KEYS],
      before_send: (event) => {
        if (destroyed || isOptedOut) return null
        return sanitizePostHogEvent(event, currentBrowserPathname(), excludePaths)
      },
      autocapture: {
        css_selector_ignorelist: [
          '.ph-no-autocapture',
          '[data-ph-no-autocapture]',
          '.ph-no-capture',
          '[data-ph-mask]',
          '[data-ph-block]',
        ],
      },
      rageclick: {
        css_selector_ignorelist: [
          '.ph-no-rageclick',
          '.ph-no-capture',
          '[data-ph-mask]',
          '[data-ph-block]',
        ],
      },
      // Emit $pageview from AnalyticsRouteTracker so posthog-js never globally monkey-patches
      // window.history.pushState (which breaks remounts under React StrictMode and config swaps).
      capture_pageview: false,
      capture_pageleave: true,
      capture_performance: { web_vitals: true, network_timing: true },
      capture_heatmaps: true,
      enable_heatmaps: true,
      capture_dead_clicks: {
        css_selector_ignorelist: [
          '.ph-no-deadclick',
          '.ph-no-capture',
          '[data-ph-mask]',
          '[data-ph-block]',
        ],
      },
      capture_webmcp: true,
      disable_session_recording: !enableReplay || isOnSensitivePath(),
      // Console logs are captured through `logs.captureConsoleLogs` with `logs.beforeSend` secret
      // redaction; keep rrweb's unredacted replay console plugin disabled.
      enable_recording_console_log: false,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: '[data-ph-mask]',
        blockSelector:
          '[data-ph-block], input[type="file"], img[data-ph-mask], video[data-ph-mask], canvas[data-ph-mask], [data-ph-mask] img, [data-ph-mask] video, [data-ph-mask] canvas',
        maskCapturedNetworkRequestFn: (req) => {
          if (destroyed || isOptedOut || isOnSensitivePath()) return null
          return {
            ...req,
            name: sanitizeAnalyticsUrl(req.name, excludePaths) ?? req.name,
          }
        },
        maskAttributeFn: (name, value, element) => {
          if (!value || !element || typeof element.closest !== 'function') return value
          if (!element.closest('[data-ph-mask], [data-ph-block]')) return value
          const lower = name.toLowerCase()
          if (
            lower === 'aria-label' ||
            lower === 'aria-description' ||
            lower === 'aria-valuetext' ||
            lower === 'title' ||
            lower === 'alt' ||
            lower === 'href' ||
            lower === 'src' ||
            lower === 'srcset' ||
            lower === 'placeholder' ||
            lower === 'rr_src' ||
            lower === 'rr_dataurl'
          ) {
            return '*'.repeat(value.length)
          }
          return value
        },
        recordCrossOriginIframes: false,
      },
      disable_surveys: false,
      disable_product_tours: false,
      capture_exceptions: {
        capture_unhandled_errors: true,
        capture_unhandled_rejections: true,
        capture_console_errors: true,
      },
      logs: {
        captureConsoleLogs: enableConsole,
        serviceName: options.appName,
        environment,
        beforeSend: (record) => {
          if (destroyed || isOptedOut || isOnSensitivePath()) return null
          const scrubbedBody =
            typeof record.body === 'string' ? redactAnalyticsSecrets(record.body) : record.body
          const scrubbedAttrs = record.attributes
            ? (sanitizeAnalyticsValue(record.attributes, excludePaths) as typeof record.attributes)
            : undefined
          const safeUrl =
            typeof window !== 'undefined'
              ? sanitizeAnalyticsUrl(window.location?.href, excludePaths)
              : undefined
          return {
            ...record,
            body: scrubbedBody,
            attributes: {
              ...(scrubbedAttrs ?? {}),
              ...(safeUrl ? { 'url.full': safeUrl } : {}),
            },
          }
        },
        ...(options.appVersion ? { serviceVersion: options.appVersion } : {}),
      },
      metrics: {
        serviceName: options.appName,
        environment,
        ...(options.appVersion ? { serviceVersion: options.appVersion } : {}),
      },
      // Start opted out until loaded() reconciles settled identity, sanitized $initial_person_info,
      // and super properties so no pre-reconciliation /flags, replay, or crash events leak to a prior user.
      opt_out_capturing_by_default: true,
      ...(options.tracingHosts?.length ? { __add_tracing_headers: [...options.tracingHosts] } : {}),
      loaded: (ph) => {
        const posthogInst = ph as unknown as PostHog
        if (destroyed) {
          stopPostHogInstance(posthogInst)
          return
        }
        // Reconcile settled auth identity BEFORE seeding/opting in so signed-out relaunches or
        // account switches never attribute /flags, $app_crash_recovery, or replay to a prior user.
        try {
          if (initialId === null) {
            if (isInstanceIdentified(posthogInst)) {
              posthogInst.reset()
            }
          } else if (typeof initialId === 'string') {
            if (
              isInstanceIdentified(posthogInst) &&
              posthogInst.get_distinct_id?.() !== initialId
            ) {
              posthogInst.reset()
            }
          }
        } catch {
          /* ignore */
        }
        // Seed sanitized $initial_person_info BEFORE capture/flags so raw document.referrer
        // (e.g. from /device?request=...&code=...) never leaks in POST /flags/?v=4 person_properties.
        seedSanitizedInitialPersonInfo(posthogInst)
        // Register common super properties FIRST so initial pageview and all subsequent events carry them.
        registerSuperProperties(posthogInst)
        // Reconcile posthog-js's internal persisted opt-in/out state with our single source of truth.
        try {
          if (isOptedOut) {
            posthogInst.opt_out_capturing()
            posthogInst.stopSessionRecording()
          } else {
            posthogInst.opt_in_capturing({ captureEventName: null })
            if (typeof initialId === 'string') {
              lastIdentified = {
                id: initialId,
                propsKey: safePropsKey(options.initialUserProperties),
              }
              posthogInst.identify(initialId, options.initialUserProperties)
            }
            if (enableReplay && !isOnSensitivePath()) posthogInst.startSessionRecording()
            else posthogInst.stopSessionRecording()
          }
        } catch {
          /* ignore */
        }
        if (!isOptedOut) {
          emitPriorCrashIfAny(posthogInst)
        }
        notifyFlags()
      },
    },
    instanceName,
  ) as PostHog | undefined

  if (!instance) {
    return createNoopAnalyticsClient(options.optedOut)
  }

  const unsubFlags = instance.onFeatureFlags(() => {
    if (!destroyed) notifyFlags()
  })

  const emitLog = (
    level: AnalyticsSeverity,
    message: string,
    attributes?: AnalyticsLogAttributes,
  ) => {
    if (destroyed || isOptedOut || isOnSensitivePath()) return
    try {
      instance.captureLog({
        body: redactAnalyticsSecrets(message),
        level,
        ...(attributes
          ? {
              attributes: sanitizeAnalyticsValue(
                attributes,
                excludePaths,
              ) as AnalyticsLogAttributes,
            }
          : {}),
      })
    } catch {
      /* ignore log capture errors */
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
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      try {
        instance.metrics?.count(name, value, attributes ? { attributes } : undefined)
      } catch {
        /* ignore metrics errors */
      }
    },
    gauge(name, value, attributes) {
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      try {
        instance.metrics?.gauge(name, value, attributes ? { attributes } : undefined)
      } catch {
        /* ignore metrics errors */
      }
    },
    histogram(name, value, opts) {
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      try {
        instance.metrics?.histogram(name, value, opts)
      } catch {
        /* ignore metrics errors */
      }
    },
  }

  const startSpan = (name: string, attributes?: AnalyticsMetricAttributes): AnalyticsSpanHandle => {
    const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const attrs: Record<string, string | number | boolean> = { ...(attributes ?? {}) }
    let ended = false
    let spanError: unknown
    return {
      setAttribute(key, value) {
        if (!ended) attrs[key] = value
      },
      recordException(error) {
        spanError = error
      },
      end() {
        if (ended) return
        ended = true
        if (destroyed || isOptedOut || isOnSensitivePath()) return
        const durationMs = Math.max(
          0,
          (typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt,
        )
        metrics.histogram(`span.${name}.duration_ms`, durationMs, {
          unit: 'ms',
          attributes: attrs,
        })
        emitLog(spanError ? 'error' : 'debug', `span:${name}`, {
          ...attrs,
          duration_ms: Math.round(durationMs * 100) / 100,
          ...(spanError
            ? { error: spanError instanceof Error ? spanError.message : String(spanError) }
            : {}),
        })
      },
    }
  }

  const traces: AnalyticsTraces = {
    startSpan,
    withSpan(name, fn, attributes) {
      const span = startSpan(name, attributes)
      try {
        const result = fn()
        if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
          return Promise.resolve(result).then(
            (val) => {
              span.end()
              return val
            },
            (err) => {
              span.recordException(err)
              span.end()
              throw err
            },
          ) as ReturnType<typeof fn>
        }
        span.end()
        return result
      } catch (err) {
        span.recordException(err)
        span.end()
        throw err
      }
    },
  }

  const applyConsent = (optedOut: boolean) => {
    isOptedOut = optedOut
    if (destroyed) return
    if (optedOut) {
      try {
        instance.stopSessionRecording()
      } catch {
        /* ignore */
      }
      instance.opt_out_capturing()
    } else {
      instance.opt_in_capturing({ captureEventName: null })
      emitPriorCrashIfAny(instance)
      if (enableReplay && !isOnSensitivePath()) {
        try {
          instance.startSessionRecording()
        } catch {
          /* ignore */
        }
      }
    }
  }

  const resetInstanceCleanly = () => {
    lastIdentified = null
    // PostHog reset clears persistence and reverts consent to `opt_out_capturing_by_default`,
    // so always re-seed sanitized referrer, re-register super properties, and re-apply consent.
    instance.reset()
    seedSanitizedInitialPersonInfo(instance)
    registerSuperProperties(instance)
    applyConsent(isOptedOut)
  }

  return {
    enabled: true,
    get optedOut() {
      return isOptedOut
    },
    capture(event, properties) {
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      instance.capture(event, properties)
    },
    screen(name, properties) {
      if (
        destroyed ||
        isOptedOut ||
        isOnSensitivePath() ||
        isSensitiveAnalyticsPath(name, excludePaths)
      ) {
        return
      }
      const currentUrl =
        typeof window !== 'undefined' && window.location?.href
          ? sanitizeAnalyticsUrl(window.location.href, excludePaths)
          : undefined
      instance.capture('$pageview', {
        ...(currentUrl ? { $current_url: currentUrl } : {}),
        $screen_name: name,
        ...properties,
      })
    },
    identify(distinctId, properties) {
      if (destroyed || isOptedOut || !distinctId.trim()) return
      const cleanId = distinctId.trim()
      const propsKey = safePropsKey(properties)
      try {
        const currentId = instance.get_distinct_id?.()
        if (
          lastIdentified &&
          lastIdentified.id === cleanId &&
          lastIdentified.propsKey === propsKey &&
          currentId === cleanId
        ) {
          return
        }
        if (
          isInstanceIdentified(instance) &&
          typeof currentId === 'string' &&
          currentId &&
          currentId !== cleanId
        ) {
          resetInstanceCleanly()
        }
      } catch {
        /* ignore */
      }
      lastIdentified = { id: cleanId, propsKey }
      instance.identify(cleanId, properties)
    },
    reset() {
      if (destroyed) return
      resetInstanceCleanly()
    },
    resetIfIdentified() {
      if (destroyed) return
      if (!isInstanceIdentified(instance)) return
      resetInstanceCleanly()
    },
    group(type, key, properties) {
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      instance.group(type, key, properties)
    },
    captureException(error, properties) {
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      const breadcrumbs = getBreadcrumbs()
      instance.captureException(error, {
        ...(breadcrumbs.length ? { $breadcrumbs: breadcrumbs } : {}),
        app_name: options.appName,
        platform: 'web',
        ...(options.appVersion ? { app_version: options.appVersion } : {}),
        ...properties,
      })
    },
    addBreadcrumb(
      category: AnalyticsBreadcrumb['category'],
      message: string,
      data?: Record<string, unknown>,
    ) {
      if (destroyed || isOptedOut || isOnSensitivePath()) return
      const redactedMessage = redactAnalyticsSecrets(message)
      const redactedData = data
        ? (sanitizeAnalyticsValue(data, excludePaths) as Record<string, unknown>)
        : undefined
      recordBreadcrumb(category, redactedMessage, redactedData)
      try {
        instance.addExceptionStep(`[${category}] ${redactedMessage}`, redactedData)
      } catch {
        /* ignore */
      }
    },
    getFeatureFlag(key) {
      if (destroyed) return undefined
      return toFlagValue(instance.getFeatureFlag(key))
    },
    isFeatureEnabled(key) {
      if (destroyed) return undefined
      return instance.isFeatureEnabled(key)
    },
    getFeatureFlagPayload(key) {
      if (destroyed) return undefined
      return instance.getFeatureFlagPayload(key)
    },
    getFeatureFlagResult(key): FeatureFlagResult | undefined {
      if (destroyed) return undefined
      const res = instance.getFeatureFlagResult(key)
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
      const flags = instance.featureFlags?.getFlagVariants?.()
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
      await new Promise<void>((resolve) => {
        let settled = false
        let armed = false
        let unsub: (() => void) | undefined
        let timer: ReturnType<typeof setTimeout> | undefined
        const finish = () => {
          if (settled) return
          settled = true
          if (timer !== undefined) clearTimeout(timer)
          unsub?.()
          resolve()
        }
        timer = setTimeout(finish, 4000)
        unsub = instance.onFeatureFlags(() => {
          if (armed) finish()
        })
        armed = true
        instance.reloadFeatureFlags()
      })
      notifyFlags()
    },
    getSessionId() {
      if (destroyed) return undefined
      try {
        return instance.get_session_id() || undefined
      } catch {
        return undefined
      }
    },
    getDistinctId() {
      if (destroyed) return undefined
      try {
        return instance.get_distinct_id() || undefined
      } catch {
        return undefined
      }
    },
    optOut() {
      applyConsent(true)
    },
    optIn() {
      applyConsent(false)
    },
    async flush() {
      if (destroyed) return
      try {
        await instance.metrics?.flush?.()
      } catch {
        /* ignore */
      }
    },
    logger,
    metrics,
    traces,
    subscribeFlags(listener) {
      flagListeners.add(listener)
      return () => {
        flagListeners.delete(listener)
      }
    },
    destroy() {
      if (destroyed) return
      destroyed = true
      unsubFlags?.()
      flagListeners.clear()
      stopPostHogInstance(instance)
    },
  }
}

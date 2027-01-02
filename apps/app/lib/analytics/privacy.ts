import type { CaptureResult } from 'posthog-js'

/**
 * Routes that handle authentication, device/MCP approval codes, email verification tokens,
 * or OAuth callbacks. PostHog analytics, session replay, autocapture, and console log capture
 * are dynamically suppressed on these paths.
 */
export const SENSITIVE_ANALYTICS_PATHS = [
  '/device',
  '/connect',
  '/login',
  '/sign-in',
  '/signin',
  '/sign-up',
  '/signup',
  '/get-started',
  '/validate-email',
  '/reset-password',
  '/confirm-email-change',
  '/auth',
  '/oauth',
  '/callback',
  '/sso',
  '/magic-link',
] as const

/**
 * Query parameter names that may carry approval codes, OAuth tokens, redirect targets with
 * embedded credentials, or personal identifiers. Passed to `posthog-js`
 * `custom_personal_data_properties` and scrubbed by `sanitizeAnalyticsUrl`.
 */
export const SENSITIVE_URL_QUERY_KEYS = [
  'code',
  'state',
  'request',
  'token',
  'redirectTo',
  'redirect_to',
  'returnTo',
  'return_to',
  'next',
  'continue',
  'callback',
  'callbackUrl',
  'callback_url',
  'access_token',
  'refresh_token',
  'id_token',
  'auth',
  'authorization',
  'key',
  'api_key',
  'apikey',
  'secret',
  'client_secret',
  'password',
  'passwd',
  'pwd',
  'session',
  'session_id',
  'sig',
  'signature',
  'nonce',
  'verifier',
  'code_verifier',
  'code_challenge',
  'challenge',
  'email',
  'otp',
  'pin',
  'magic_link',
  'ticket',
  'jwt',
  'bearer',
] as const

const SENSITIVE_QUERY_KEY_SET = new Set(SENSITIVE_URL_QUERY_KEYS.map((k) => k.toLowerCase()))
const SENSITIVE_QUERY_KEY_RE =
  /(?:^|[_-])(?:token|secret|password|passwd|pwd|auth|authorization|oauth|code|key|apikey|session|sig|signature|nonce|verifier|credential|cookie|ticket|jwt|otp|redirect|return|callback|request|email)(?:$|[_-])|(?:Token|Secret|Password|Passwd|Auth|Code|Key|Session|Sig|Signature|Nonce|Verifier|Credential|Cookie|Ticket|Jwt|Otp|Redirect|Return|Callback|Request|Email|Url|Uri)$/
const SENSITIVE_VALUE_RE =
  /(?:\bBearer\s+[A-Za-z0-9._~+/=-]{8,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b|\b(?:phx|phs|sk|gh[pousr]|dsp|dsk)_[A-Za-z0-9_-]{10,}\b|[?&](?:code|token|request|state|secret|key|password)=)/i

const URL_PROPERTY_KEYS = new Set([
  '$current_url',
  '$referrer',
  '$initial_current_url',
  '$initial_referrer',
  '$session_entry_url',
  '$session_entry_referrer',
  '$prev_pageview_pathname',
  '$pathname',
  'url',
  'url.full',
  'href',
  'attr__href',
  'route',
  'redirect_url',
  'referrer',
])

function normalizePathname(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '/'
  let path = raw.trim()
  if (!path) return '/'
  if (/^https?:\/\//i.test(path)) {
    try {
      path = new URL(path).pathname
    } catch {
      /* treat as raw path */
    }
  }
  const withoutQueryOrHash = path.split(/[?#]/, 1)[0] ?? '/'
  const cleaned = withoutQueryOrHash
    .replace(/\.html$/i, '')
    .replace(/\/+$/, '')
    .toLowerCase()
  if (!cleaned) return '/'
  return cleaned.startsWith('/') ? cleaned : `/${cleaned}`
}

export function isSensitiveAnalyticsPath(
  pathname?: string | null,
  extraPaths?: readonly string[],
): boolean {
  if (!pathname) return false
  const normalized = normalizePathname(pathname)
  const candidates = extraPaths?.length
    ? [...SENSITIVE_ANALYTICS_PATHS, ...extraPaths]
    : SENSITIVE_ANALYTICS_PATHS
  for (const rawBase of candidates) {
    const base = normalizePathname(rawBase)
    if (base === '/') continue
    if (normalized === base || normalized.startsWith(`${base}/`)) {
      return true
    }
  }
  return false
}

/**
 * Redact secrets, tokens, credential query parameters, private keys, and local home paths
 * from free-form text. Always invoke BEFORE slicing/truncating strings so tail secrets or
 * half-truncated tokens cannot slip through.
 */
export function redactAnalyticsSecrets(text: string): string {
  if (!text) return ''
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      '[redacted]',
    )
    .replace(/(https?:\/\/)([^/\s:@"'`]+:[^/\s@"'`]+)@/gi, '$1[redacted]@')
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (match) =>
      match.toLowerCase().startsWith('basic') ? 'Basic [redacted]' : 'Bearer [redacted]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, '[redacted]')
    .replace(
      /\b(?:phx_[A-Za-z0-9_-]{12,}|phs_[A-Za-z0-9_-]{12,}|mcp_(?:sk|at|rt|ac)_[A-Za-z0-9_-]{12,}|am_sk_(?:test|live)_[A-Za-z0-9_-]+|sk_(?:test|live)_[A-Za-z0-9_-]+|whsec_[A-Za-z0-9_-]{12,}|dsp_(?:(?:publish|feedback|api)_)?[A-Za-z0-9_-]{12,}|dsk_(?:(?:live|test)_)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|(?:prod|preview|dev):[a-z0-9:_-]+\|[A-Za-z0-9+/=_-]{16,})\b/g,
      '[redacted]',
    )
    .replace(
      /([?&](?:token|access_token|refresh_token|id_token|key|api_key|apikey|secret|client_secret|password|passwd|pwd|code|state|request|session|session_id|sig|signature|redirectTo|redirect_to|returnTo|return_to|callback|callbackUrl|callback_url|auth|authorization|nonce|verifier|code_verifier|otp|pin|ticket|jwt)=)[^&#\s"'`]+/gi,
      '$1[redacted]',
    )
    .replace(
      /(\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?)(?!Bearer \[redacted\]|Basic \[redacted\]|\[redacted\])([^\s,"'&;}\]]+)/gi,
      '$1[redacted]',
    )
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, '/[redacted]')
}

/**
 * Strip URL credentials, fragments, and sensitive query parameters (and all query parameters on
 * sensitive auth routes) while preserving benign navigation parameters such as `tab` or `utm_*`.
 */
export function sanitizeAnalyticsUrl(
  raw?: string | null,
  extraPaths?: readonly string[],
): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed === '$direct') return '$direct'
  const isRelative = !/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
  try {
    const parsed = new URL(trimmed, 'https://invalid.disposabl.local')
    parsed.username = ''
    parsed.password = ''
    parsed.hash = ''
    if (isSensitiveAnalyticsPath(parsed.pathname, extraPaths)) {
      parsed.search = ''
    } else if (parsed.search) {
      for (const [key, val] of [...parsed.searchParams.entries()]) {
        const lower = key.toLowerCase()
        let decodedVal = val
        try {
          decodedVal = decodeURIComponent(val)
        } catch {
          /* keep raw value */
        }
        if (
          SENSITIVE_QUERY_KEY_SET.has(lower) ||
          SENSITIVE_QUERY_KEY_RE.test(key) ||
          SENSITIVE_QUERY_KEY_RE.test(lower) ||
          SENSITIVE_VALUE_RE.test(val) ||
          SENSITIVE_VALUE_RE.test(decodedVal)
        ) {
          parsed.searchParams.delete(key)
        }
      }
    }
    if (isRelative) {
      return `${parsed.pathname}${parsed.search}`
    }
    return parsed.toString()
  } catch {
    const noHash = trimmed.split('#', 1)[0] ?? trimmed
    return redactAnalyticsSecrets(noHash)
  }
}

export function sanitizeAnalyticsValue(
  value: unknown,
  extraPaths?: readonly string[],
  depth = 0,
): unknown {
  if (depth > 8) return value
  if (typeof value === 'string') {
    return /^https?:\/\//i.test(value)
      ? (sanitizeAnalyticsUrl(value, extraPaths) ?? redactAnalyticsSecrets(value))
      : redactAnalyticsSecrets(value)
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeAnalyticsValue(item, extraPaths, depth + 1))
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'string' && URL_PROPERTY_KEYS.has(k)) {
        out[k] = sanitizeAnalyticsUrl(v, extraPaths) ?? redactAnalyticsSecrets(v)
      } else {
        out[k] = sanitizeAnalyticsValue(v, extraPaths, depth + 1)
      }
    }
    return out
  }
  return value
}

function sanitizeRecordProperties(
  props: Record<string, unknown> | undefined,
  extraPaths?: readonly string[],
): Record<string, unknown> | undefined {
  if (!props || typeof props !== 'object') return props
  const next: Record<string, unknown> = { ...props }
  for (const [k, v] of Object.entries(next)) {
    if (typeof v === 'string') {
      if (URL_PROPERTY_KEYS.has(k)) {
        next[k] = sanitizeAnalyticsUrl(v, extraPaths) ?? redactAnalyticsSecrets(v)
      } else if (
        k === '$el_text' ||
        k === '$exception_message' ||
        k === '$exception_stack_trace_raw' ||
        k === 'crash_error_message' ||
        k === 'crash_route'
      ) {
        next[k] =
          k === 'crash_route'
            ? (sanitizeAnalyticsUrl(v, extraPaths) ?? redactAnalyticsSecrets(v))
            : redactAnalyticsSecrets(v)
      }
    } else if (k === '$elements' && Array.isArray(v)) {
      next[k] = v.map((el) => {
        if (!el || typeof el !== 'object') return el
        const copy: Record<string, unknown> = { ...(el as Record<string, unknown>) }
        for (const [ek, ev] of Object.entries(copy)) {
          if (typeof ev !== 'string') continue
          if (ek === 'href' || ek === 'attr__href' || ek === 'attr__src') {
            copy[ek] = sanitizeAnalyticsUrl(ev, extraPaths) ?? redactAnalyticsSecrets(ev)
          } else if (ek === 'text' || ek === '$el_text' || ek.startsWith('attr__')) {
            copy[ek] = redactAnalyticsSecrets(ev)
          }
        }
        return copy
      })
    } else if (
      (k === '$exception_list' || k === '$breadcrumbs' || k === 'crash_breadcrumbs') &&
      Array.isArray(v)
    ) {
      next[k] = sanitizeAnalyticsValue(v, extraPaths, 1)
    } else if ((k === '$set' || k === '$set_once') && v && typeof v === 'object') {
      next[k] = sanitizeRecordProperties(v as Record<string, unknown>, extraPaths)
    }
  }
  return next
}

/**
 * PostHog `before_send` sanitizer: drops all events emitted while on a sensitive auth/consent
 * route and scrubs credential-bearing URLs and secrets from remaining event properties.
 */
export function sanitizePostHogEvent(
  event: CaptureResult,
  currentBrowserPathname?: string,
  extraPaths?: readonly string[],
): CaptureResult | null {
  if (!event) return null
  if (isSensitiveAnalyticsPath(currentBrowserPathname, extraPaths)) {
    return null
  }
  const props = event.properties as Record<string, unknown> | undefined
  const eventPathname = typeof props?.$pathname === 'string' ? props.$pathname : undefined
  const eventCurrentUrl = typeof props?.$current_url === 'string' ? props.$current_url : undefined
  const eventScreenName = typeof props?.$screen_name === 'string' ? props.$screen_name : undefined
  if (
    isSensitiveAnalyticsPath(eventPathname, extraPaths) ||
    isSensitiveAnalyticsPath(eventCurrentUrl, extraPaths) ||
    isSensitiveAnalyticsPath(eventScreenName, extraPaths)
  ) {
    return null
  }
  return {
    ...event,
    properties: (sanitizeRecordProperties(props, extraPaths) ??
      event.properties) as CaptureResult['properties'],
    ...(event.$set
      ? {
          $set: sanitizeRecordProperties(
            event.$set as Record<string, unknown>,
            extraPaths,
          ) as CaptureResult['$set'],
        }
      : {}),
    ...(event.$set_once
      ? {
          $set_once: sanitizeRecordProperties(
            event.$set_once as Record<string, unknown>,
            extraPaths,
          ) as CaptureResult['$set_once'],
        }
      : {}),
  }
}

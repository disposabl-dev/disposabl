import {
  ErrorTracking,
  PostHogCore,
  PostHogLogs,
  PostHogMetrics,
  PostHogTraces,
  resolveMetricsConfig,
  resolveTracesConfig,
  SyncSpanContextManager,
} from "@posthog/core";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_HOST = "https://us.i.posthog.com";
const REMOTE_CONFIG_TTL_MS = 15 * 60_000;
const REMOTE_CONFIG_TIMEOUT_MS = 1_500;
const DEFAULT_DEPLOYMENT_KEY = "__default__";
const RESET_KEEP_KEYS = new Set(["queue", "ai_queue", "ai_capture_queue", "logs_queue"]);

export function redactCliSecrets(text) {
  if (typeof text !== "string" || !text) return "";
  return text
    .replace(
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
      "[redacted]",
    )
    .replace(/(https?:\/\/)([^/\s:@"'`]+:[^/\s@"'`]+)@/gi, "$1[redacted]@")
    .replace(/\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, (match) =>
      match.toLowerCase().startsWith("basic") ? "Basic [redacted]" : "Bearer [redacted]",
    )
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(
      /\b(?:phx_[A-Za-z0-9_-]{12,}|phs_[A-Za-z0-9_-]{12,}|mcp_(?:sk|at|rt|ac)_[A-Za-z0-9_-]{12,}|am_sk_(?:test|live)_[A-Za-z0-9_-]+|sk_(?:test|live)_[A-Za-z0-9_-]+|whsec_[A-Za-z0-9_-]{12,}|dsp_(?:(?:publish|feedback|api)_)?[A-Za-z0-9_-]{12,}|dsk_(?:(?:live|test)_)?[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|(?:prod|preview|dev):[a-z0-9:_-]+\|[A-Za-z0-9+/=_-]{16,})\b/g,
      "[redacted]",
    )
    .replace(
      /([?&](?:token|access_token|refresh_token|id_token|key|api_key|apikey|secret|client_secret|password|passwd|pwd|code|state|request|session|session_id|sig|signature|redirectTo|redirect_to|returnTo|return_to|callback|callbackUrl|callback_url|auth|authorization|nonce|verifier|code_verifier|otp|pin|ticket|jwt)=)[^&#\s"'`]+/gi,
      "$1[redacted]",
    )
    .replace(
      /(\b(?:password|passwd|secret|token|api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|authorization|cookie|set-cookie)["']?\s*[:=]\s*["']?)(?!Bearer \[redacted\]|Basic \[redacted\]|\[redacted\])([^\s,"'&;}\]]+)/gi,
      "$1[redacted]",
    )
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[redacted-email]")
    .replace(/\/(?:Users|home)\/[^/\s"'`]+/g, "/[redacted]");
}

function sanitizeCliValue(value, depth = 0) {
  if (depth > 8) return value;
  if (typeof value === "string") return redactCliSecrets(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeCliValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeCliValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function isIdentifiedSdkState(sdkState) {
  if (!sdkState || typeof sdkState !== "object") return false;
  if (sdkState.person_mode === "identified") return true;
  const distinctId = typeof sdkState.distinct_id === "string" ? sdkState.distinct_id : "";
  const anonId = typeof sdkState.anonymous_id === "string" ? sdkState.anonymous_id : "";
  return Boolean(distinctId && distinctId !== anonId);
}

function scrubIdentifiedSdkState(sdkState) {
  const kept = {};
  if (sdkState && typeof sdkState === "object") {
    for (const [k, v] of Object.entries(sdkState)) {
      if (RESET_KEEP_KEYS.has(k)) kept[k] = v;
    }
  }
  return kept;
}

const SILENT_INTERNAL_LOGGER = {
  critical: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  createLogger() {
    return SILENT_INTERNAL_LOGGER;
  },
};

function isTruthyFlag(value) {
  const s = String(value ?? "").trim().toLowerCase();
  return s === "1" || s === "true" || s === "yes";
}

function isHttpsOrigin(raw) {
  try {
    return new URL(raw).protocol === "https:";
  } catch {
    return false;
  }
}

function isAllowedPreferenceOrigin(raw) {
  try {
    const u = new URL(raw);
    if (u.protocol === "https:") return true;
    return (
      u.protocol === "http:" &&
      (u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

function envPrefixFor(bin = "disposabl") {
  return String(bin || "disposabl")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

function accountPrefKeyFor(userId, apiKey) {
  if (typeof userId === "string" && userId.trim()) return `user:${userId.trim()}`;
  if (typeof apiKey === "string" && apiKey.trim()) {
    return `key:${createHash("sha256").update(apiKey.trim()).digest("hex").slice(0, 16)}`;
  }
  return null;
}

function unrefDelay(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

function deploymentKeyFor(cloudOrigin) {
  const clean = String(cloudOrigin ?? "").trim().replace(/\/+$/, "");
  return clean || DEFAULT_DEPLOYMENT_KEY;
}

export function getCliAnalyticsStatePath(scheme = "disposabl", env = process.env) {
  const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
  const safe = String(scheme || "disposabl").replace(/[^a-z0-9._-]/gi, "-");
  return join(base, safe, "analytics.json");
}

function readStateFile(path) {
  try {
    if (!existsSync(path)) return {};
    const parsed = JSON.parse(readFileSync(path, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeStateFile(path, state) {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  } catch {
    /* ignore unwritable config directories */
  }
}

function getDeploymentBucket(state, depKey) {
  const deployments =
    state.deployments && typeof state.deployments === "object" ? state.deployments : {};
  const bucket = deployments[depKey];
  return bucket && typeof bucket === "object" ? bucket : {};
}

function mergeDeploymentBucket(statePath, depKey, updater) {
  // Always re-read latest state from disk before writing so concurrent or user
  // `telemetry off` mutations are never clobbered by background refreshes.
  const latest = readStateFile(statePath);
  if (!latest.deployments || typeof latest.deployments !== "object") {
    latest.deployments = {};
  }
  const current = getDeploymentBucket(latest, depKey);
  const next = updater({ ...current }, latest);
  if (next === null) return latest;
  latest.deployments[depKey] = next;
  writeStateFile(statePath, latest);
  return latest;
}

function isLoopbackUrl(raw) {
  const trimmed = String(raw ?? "").trim();
  if (!trimmed) return false;
  try {
    const host = new URL(trimmed).hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
    return (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host === "::1" ||
      host === "0.0.0.0" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local")
    );
  } catch {
    return false;
  }
}

function isNonProductionCliEnv(env = process.env, { origin, cloudOrigin, host } = {}) {
  if (isTruthyFlag(env.POSTHOG_DISABLED)) return true;
  if (String(env.NODE_ENV ?? "").trim().toLowerCase() === "development") return true;
  const disposablEnv = String(env.DISPOSABL_ENV ?? "").trim().toLowerCase();
  if (disposablEnv && disposablEnv !== "production") return true;
  if (String(env.CONVEX_PREVIEW_NAME ?? "").trim()) return true;
  const targetIsLoopback = isLoopbackUrl(origin) || isLoopbackUrl(cloudOrigin);
  if (targetIsLoopback && !isLoopbackUrl(host)) return true;
  return false;
}

export function isCliTelemetryOptedOut(
  env = process.env,
  configState = null,
  scheme = "disposabl",
  context = {},
) {
  if (isTruthyFlag(env.DO_NOT_TRACK)) return true;
  if (isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED)) return true;
  if (isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED)) return true;
  if (isNonProductionCliEnv(env, context)) return true;
  const state =
    configState ?? (scheme ? readStateFile(getCliAnalyticsStatePath(scheme, env)) : null);
  if (state && state.telemetryDisabled === true) return true;
  return false;
}

export function setCliTelemetryOptOut(scheme, disabled, env = process.env) {
  const statePath = getCliAnalyticsStatePath(scheme, env);
  const state = readStateFile(statePath);
  state.telemetryDisabled = Boolean(disabled);
  writeStateFile(statePath, state);
  return { statePath, telemetryDisabled: state.telemetryDisabled };
}

export function getCliTelemetryStatus({
  scheme = "disposabl",
  bin = "disposabl",
  projectToken,
  host,
  origin,
  cloudOrigin,
  userId,
  apiKey,
  accountPrefVerificationFailed = false,
  env = process.env,
} = {}) {
  const resolvedScheme = scheme || bin || "disposabl";
  const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
  const state = readStateFile(statePath);

  const depKey = deploymentKeyFor(cloudOrigin);
  const bucket = getDeploymentBucket(state, depKey);
  const savedCreds =
    userId !== undefined || apiKey !== undefined
      ? { userId: userId ?? null, apiKey: apiKey ?? null }
      : readSavedCliCredentials(origin, resolvedScheme, env, bin);
  const prefKey = accountPrefKeyFor(savedCreds.userId, savedCreds.apiKey);
  const accountOptOut = Boolean(
    prefKey && bucket.accountPreferences?.[prefKey]?.optedOut === true,
  );
  const unverifiedAccountOptOut = Boolean(accountPrefVerificationFailed && !accountOptOut);
  const cached =
    bucket.remoteConfig && typeof bucket.remoteConfig === "object"
      ? bucket.remoteConfig
      : !cloudOrigin && state.deployments && typeof state.deployments === "object"
        ? Object.values(state.deployments).find(
            (b) =>
              b && typeof b === "object" && b.remoteConfig?.enabled && b.remoteConfig?.projectToken,
          )?.remoteConfig ?? null
        : null;

  const configuredToken = (
    projectToken ??
    env.POSTHOG_PROJECT_TOKEN ??
    env.ONE_PUBLIC_POSTHOG_KEY ??
    (cached?.enabled && typeof cached.projectToken === "string" ? cached.projectToken : "")
  ).trim();
  const resolvedHost =
    (
      host ??
      env.POSTHOG_HOST ??
      env.ONE_PUBLIC_POSTHOG_HOST ??
      (typeof cached?.host === "string" ? cached.host : "") ??
      DEFAULT_HOST
    )
      .trim()
      .replace(/\/+$/, "") || DEFAULT_HOST;
  const envOptOut =
    isTruthyFlag(env.DO_NOT_TRACK) ||
    isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED) ||
    isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED) ||
    isNonProductionCliEnv(env, { origin, cloudOrigin, host: resolvedHost });
  const fileOptOut = state.telemetryDisabled === true;
  const optedOut = envOptOut || fileOptOut || accountOptOut || unverifiedAccountOptOut;
  return {
    enabled: Boolean(configuredToken) && !optedOut,
    optedOut,
    optedOutBy: envOptOut
      ? "environment"
      : fileOptOut
        ? "config"
        : accountOptOut
          ? "account"
          : unverifiedAccountOptOut
            ? "account_unverified"
            : null,
    configured: Boolean(configuredToken),
    host: configuredToken ? resolvedHost : null,
    statePath,
  };
}

export function readSavedCliCredentials(
  origin,
  scheme = "disposabl",
  env = process.env,
  bin = "disposabl",
) {
  const envApiKey = String(
    env[`${envPrefixFor(bin)}_API_KEY`] || env.DISPOSABL_API_KEY || "",
  ).trim();
  if (envApiKey) {
    return {
      userId: null,
      accessToken: null,
      apiKey: envApiKey,
      hasAccountAuth: true,
    };
  }
  if (!origin) {
    return { userId: null, accessToken: null, apiKey: null, hasAccountAuth: false };
  }
  try {
    const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
    const safe = String(scheme || "disposabl").replace(/[^a-z0-9._-]/gi, "-");
    const sessionPath = join(base, safe, `session-${Buffer.from(origin).toString("hex")}.json`);
    if (!existsSync(sessionPath)) {
      return { userId: null, accessToken: null, apiKey: null, hasAccountAuth: false };
    }
    const parsed = JSON.parse(readFileSync(sessionPath, "utf8"));
    const userId =
      typeof parsed?.userId === "string" && parsed.userId.trim() ? parsed.userId.trim() : null;
    const accessToken =
      typeof parsed?.accessToken === "string" && parsed.accessToken.trim()
        ? parsed.accessToken.trim()
        : null;
    const apiKey =
      typeof parsed?.apiKey === "string" && parsed.apiKey.trim() ? parsed.apiKey.trim() : null;
    return {
      userId,
      accessToken,
      apiKey,
      hasAccountAuth: Boolean(userId || accessToken || apiKey),
    };
  } catch {
    return { userId: null, accessToken: null, apiKey: null, hasAccountAuth: false };
  }
}

export function readSavedSessionUserId(origin, scheme = "disposabl", env = process.env) {
  return readSavedCliCredentials(origin, scheme, env).userId;
}

export async function fetchAccountAnalyticsPreference({
  origin,
  cloudOrigin,
  apiKey,
  accessToken,
  fetchImpl = fetch,
  signal,
} = {}) {
  const combine = () => {
    const timeoutSignal = AbortSignal.timeout(REMOTE_CONFIG_TIMEOUT_MS);
    return signal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([signal, timeoutSignal])
      : signal ?? timeoutSignal;
  };

  const cleanOrigin = String(origin ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (cleanOrigin && apiKey && isAllowedPreferenceOrigin(cleanOrigin)) {
    try {
      const res = await fetchImpl(`${cleanOrigin}/api/analytics/preference`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "X-Disposabl-Telemetry": "off",
          Accept: "application/json",
        },
        signal: combine(),
      });
      if (res.ok) {
        const json = await res.json();
        const val = json?.data ?? json;
        if (val && typeof val === "object" && "optedOut" in val) {
          const resolvedUserId =
            typeof val.userId === "string" && val.userId.trim() ? val.userId.trim() : null;
          return {
            optedOut: typeof val.optedOut === "boolean" ? val.optedOut : null,
            ...(resolvedUserId ? { userId: resolvedUserId } : {}),
          };
        }
      }
    } catch {
      /* fall through to Convex query fallback */
    }
  }

  const cleanCloud = String(cloudOrigin ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (cleanCloud && accessToken && isAllowedPreferenceOrigin(cleanCloud)) {
    try {
      const res = await fetchImpl(`${cleanCloud}/api/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ path: "analytics/index:preference", args: {} }),
        signal: combine(),
      });
      if (res.ok) {
        const json = await res.json();
        const val = json?.status === "success" ? json.value : json;
        if (val && typeof val === "object" && "optedOut" in val) {
          return { optedOut: typeof val.optedOut === "boolean" ? val.optedOut : null };
        }
      }
    } catch {
      /* return null -> fail closed for authenticated accounts */
    }
  }

  return null;
}

export async function fetchRemoteAnalyticsConfig(cloudOrigin, fetchImpl = fetch, signal) {
  const clean = String(cloudOrigin ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!clean) return null;
  try {
    const timeoutSignal = AbortSignal.timeout(REMOTE_CONFIG_TIMEOUT_MS);
    const combinedSignal =
      signal && typeof AbortSignal.any === "function"
        ? AbortSignal.any([signal, timeoutSignal])
        : signal ?? timeoutSignal;
    const res = await fetchImpl(`${clean}/api/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "analytics/index:config", args: {} }),
      signal: combinedSignal,
    });
    if (!res.ok) return null;
    const json = await res.json();
    const val = json?.status === "success" ? json.value : json;
    if (!val || typeof val !== "object") return null;
    const enabled =
      Boolean(val.enabled) &&
      typeof val.projectToken === "string" &&
      val.projectToken.trim().length > 0;
    return {
      enabled,
      projectToken: enabled ? val.projectToken.trim() : null,
      host:
        typeof val.host === "string" && val.host.trim()
          ? val.host.trim().replace(/\/+$/, "")
          : DEFAULT_HOST,
      fetchedAt: Date.now(),
    };
  } catch {
    return null;
  }
}

class DisposablCliPostHog extends PostHogCore {
  constructor(projectToken, host, statePath, depKey, initialSdkState, meta, isOptedOutFn) {
    super(projectToken, {
      host,
      flushAt: 10,
      flushInterval: 10_000,
      fetchRetryCount: 0,
      requestTimeout: 1_500,
      sendFeatureFlagEvent: true,
    });
    // Suppress PostHogCore internal console/stderr warnings (e.g. shutdown drain timeout) on CLI exit.
    this._logger = SILENT_INTERNAL_LOGGER;
    this._statePath = statePath;
    this._depKey = depKey;
    this._sdkState = { ...(initialSdkState || {}) };
    this._meta = meta;
    this._isOptedOutFn = isOptedOutFn;
    this._detached = false;
    this._inflightControllers = new Set();
    this._errorBuilder = new ErrorTracking.ErrorPropertiesBuilder(
      [
        new ErrorTracking.ErrorCoercer(),
        new ErrorTracking.ObjectCoercer(),
        new ErrorTracking.StringCoercer(),
        new ErrorTracking.PrimitiveCoercer(),
      ],
      ErrorTracking.createDefaultStackParser(),
    );

    const serviceName = `${meta.bin || "disposabl"}-cli`;
    const serviceVersion = meta.version || "0.0.0";
    const resourceAttributes = {
      "service.name": serviceName,
      "service.version": serviceVersion,
      "os.type": platform(),
      "host.arch": arch(),
      "process.runtime.name": "node",
      "process.runtime.version": process.version,
    };

    const logsConfig = {
      serviceName,
      environment: meta.isCi ? "ci" : "production",
      serviceVersion,
      resourceAttributes,
      maxBufferSize: 50,
      maxQueueSize: 100,
      flushIntervalMs: 5_000,
      maxBatchRecordsPerPost: 50,
      maxLogsPerInterval: 500,
      rateCapWindowMs: 60_000,
      backgroundFlushBudgetMs: 1_000,
      terminationFlushBudgetMs: 800,
      beforeSend: [
        (record) => {
          if (this._detached || this._isOptedOutFn()) return null;
          return {
            ...record,
            body: typeof record.body === "string" ? redactCliSecrets(record.body) : record.body,
            ...(record.attributes ? { attributes: sanitizeCliValue(record.attributes) } : {}),
          };
        },
      ],
    };
    this._logs = new PostHogLogs(
      this,
      logsConfig,
      SILENT_INTERNAL_LOGGER,
      () => ({ distinctId: this.getDistinctId(), sessionId: undefined }),
      (fn) => fn(),
      undefined,
      "disposabl-cli",
      () => this._detached || this._isOptedOutFn(),
    );

    this._metrics = new PostHogMetrics(
      this,
      resolveMetricsConfig({ serviceName, serviceVersion, resourceAttributes }),
      SILENT_INTERNAL_LOGGER,
    );

    this._traces = new PostHogTraces(
      this,
      resolveTracesConfig(
        {
          serviceName,
          serviceVersion,
          beforeSpanSend: [
            (span) => {
              if (this._detached || this._isOptedOutFn()) return null;
              return {
                ...span,
                name: typeof span.name === "string" ? redactCliSecrets(span.name) : span.name,
                ...(span.status
                  ? {
                      status: {
                        ...span.status,
                        ...(typeof span.status.message === "string"
                          ? { message: redactCliSecrets(span.status.message) }
                          : {}),
                      },
                    }
                  : {}),
                attributes: span.attributes ? sanitizeCliValue(span.attributes) : span.attributes,
                events: Array.isArray(span.events)
                  ? span.events.map((ev) => ({
                      ...ev,
                      name: typeof ev.name === "string" ? redactCliSecrets(ev.name) : ev.name,
                      ...(ev.attributes ? { attributes: sanitizeCliValue(ev.attributes) } : {}),
                    }))
                  : span.events,
              };
            },
          ],
        },
        resourceAttributes,
        SILENT_INTERNAL_LOGGER,
      ),
      SILENT_INTERNAL_LOGGER,
      () => ({ distinctId: this.getDistinctId(), sessionId: undefined }),
      new SyncSpanContextManager(),
    );
  }

  async fetch(url, options) {
    if (this._detached || this._isOptedOutFn()) {
      return {
        status: 204,
        text: async () => "",
        json: async () => ({}),
        headers: { get: () => null },
      };
    }
    const ctrl = new AbortController();
    this._inflightControllers.add(ctrl);
    const timeoutSignal = AbortSignal.timeout(1_500);
    const signals = [ctrl.signal, timeoutSignal];
    if (options.signal) signals.push(options.signal);
    const combinedSignal =
      typeof AbortSignal.any === "function" ? AbortSignal.any(signals) : ctrl.signal;
    const isIngest = /\/(?:batch|capture|i\/v1\/(?:logs|metrics|traces))\/?(?:\?|$)/i.test(url);
    try {
      const res = await fetch(url, {
        method: options.method,
        headers: options.headers,
        body: options.body,
        signal: combinedSignal,
      });
      if (!res.ok && isIngest) {
        // Best-effort CLI telemetry must never pollute stderr via PostHogCore's logFlushError().
        return {
          status: 204,
          text: async () => "",
          json: async () => ({}),
          headers: res.headers,
        };
      }
      return {
        status: res.status,
        text: () => res.text(),
        json: () => res.json(),
        headers: res.headers,
      };
    } catch (err) {
      // Only synthesize a silent 204 for ingest routes or intentional shutdown/detach aborts.
      // Non-ingest routes (like /flags) re-throw so @posthog/core preserves cached flag_details.
      if (isIngest || this._detached || ctrl.signal.aborted) {
        return {
          status: 204,
          text: async () => "",
          json: async () => ({}),
          headers: { get: () => null },
        };
      }
      throw err;
    } finally {
      this._inflightControllers.delete(ctrl);
    }
  }

  getLibraryId() {
    return "disposabl-cli";
  }

  getLibraryVersion() {
    return this._meta.version || "0.0.0";
  }

  getCustomUserAgent() {
    return `${this._meta.bin || "disposabl"}-cli/${this._meta.version || "0.0.0"}`;
  }

  getPersistedProperty(key) {
    return this._sdkState[String(key)];
  }

  setPersistedProperty(key, value) {
    if (this._detached) return;
    if (value === null || value === undefined) delete this._sdkState[String(key)];
    else this._sdkState[String(key)] = value;
    mergeDeploymentBucket(this._statePath, this._depKey, (bucket) => ({
      ...bucket,
      sdkState: { ...this._sdkState },
    }));
  }

  resetIfIdentified() {
    if (this._detached || !isIdentifiedSdkState(this._sdkState)) return false;
    this.reset();
    return true;
  }

  identifyUser(distinctId, properties) {
    if (this._detached || !distinctId) return;
    if (isIdentifiedSdkState(this._sdkState) && this._sdkState.distinct_id !== distinctId) {
      // Reset before switching accounts so the previous user's distinct_id is never persisted
      // as anonymous_id / $anon_distinct_id and aliased onto the new account.
      this.reset();
    }
    this.identify(distinctId, properties);
  }

  abortInflight() {
    for (const ctrl of this._inflightControllers) {
      try {
        ctrl.abort();
      } catch {}
    }
    this._inflightControllers.clear();
    try {
      this.clearFlushTimer?.();
      this.cancelOtlpSends?.();
    } catch {}
  }

  detach() {
    if (this._detached) return;
    this._detached = true;
    try {
      this._logs?.clearQueue?.();
      this._logs?.reset?.();
    } catch {}
    try {
      this._metrics?.reset?.();
    } catch {}
    try {
      this._traces?.reset?.();
    } catch {}
    this.abortInflight();
  }

  getCommonEventProperties() {
    return {
      ...super.getCommonEventProperties(),
      platform: "cli",
      cli_bin: this._meta.bin,
      cli_version: this._meta.version,
      os_platform: platform(),
      os_arch: arch(),
      os_release: release(),
      node_version: process.version,
      is_ci: Boolean(this._meta.isCi),
      is_tty: Boolean(process.stdout?.isTTY),
    };
  }

  captureCliException(err, extra = {}) {
    const safeExtra = sanitizeCliValue(extra);
    try {
      const built = this._errorBuilder.buildFromUnknown(err, {
        mechanism: { handled: false, type: "cli" },
      });
      this.capture("$exception", { ...sanitizeCliValue(built), ...safeExtra });
    } catch {
      this.capture("$exception", {
        $exception_type: err instanceof Error ? err.name : "Error",
        $exception_message: redactCliSecrets(err instanceof Error ? err.message : String(err)),
        ...(err instanceof Error && err.stack
          ? { $exception_stack_trace_raw: redactCliSecrets(err.stack) }
          : {}),
        ...safeExtra,
      });
    }
  }

  log(level, message, attributes) {
    try {
      this._logs?.captureLog({
        body: redactCliSecrets(typeof message === "string" ? message : String(message ?? "")),
        level,
        ...(attributes ? { attributes: sanitizeCliValue(attributes) } : {}),
      });
    } catch {}
  }

  count(name, value = 1, attributes) {
    try {
      this._metrics?.count(name, value, attributes ? { attributes } : undefined);
    } catch {}
  }

  histogram(name, value, attributes) {
    try {
      this._metrics?.histogram(name, value, attributes ? { attributes } : undefined);
    } catch {}
  }

  startSpan(name, options) {
    try {
      return this._traces?.startSpan(name, options) ?? null;
    } catch {
      return null;
    }
  }

  async flushAll(timeoutMs = 800) {
    if (this._detached || this._isOptedOutFn()) {
      this.detach();
      return;
    }
    try {
      await Promise.race([
        Promise.allSettled([
          this._logs?.flush?.(),
          this._metrics?.flush?.(),
          this._traces?.flush?.(),
          this.shutdown(timeoutMs),
        ]),
        unrefDelay(timeoutMs),
      ]);
    } finally {
      // Abort any still-pending sockets and clear timers immediately so CLI exit never hangs.
      this.detach();
    }
  }
}

export function createCliTelemetry({
  scheme = "disposabl",
  bin = "disposabl",
  version = "0.0.0",
  projectToken,
  host,
  origin,
  cloudOrigin,
  userId = null,
  apiKey = null,
  accessToken = null,
  skipRemoteDiscovery = false,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const resolvedScheme = scheme || bin || "disposabl";
  const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
  const depKey = deploymentKeyFor(cloudOrigin);
  const state = readStateFile(statePath);

  const explicitToken = (
    projectToken ??
    env.POSTHOG_PROJECT_TOKEN ??
    env.ONE_PUBLIC_POSTHOG_KEY ??
    ""
  ).trim();
  const explicitHost = (host ?? env.POSTHOG_HOST ?? env.ONE_PUBLIC_POSTHOG_HOST ?? "").trim();

  const depBucket = getDeploymentBucket(state, depKey);
  const cached =
    depBucket.remoteConfig && typeof depBucket.remoteConfig === "object"
      ? depBucket.remoteConfig
      : null;
  const cachedToken =
    !explicitToken && cached?.enabled && typeof cached.projectToken === "string"
      ? cached.projectToken.trim()
      : "";
  const cachedHost =
    !explicitHost && typeof cached?.host === "string" ? cached.host.trim() : "";

  const initialToken = explicitToken || cachedToken;
  const initialHost =
    (explicitHost || cachedHost || DEFAULT_HOST).replace(/\/+$/, "") || DEFAULT_HOST;

  let currentOrigin = origin || null;
  let activeToken = null;
  let activeHost = null;
  const getEnvContext = (hostOverride = null, originOverride = currentOrigin) => ({
    origin: originOverride,
    cloudOrigin,
    host: hostOverride || activeHost || initialHost,
  });
  const optedOut = isCliTelemetryOptedOut(
    env,
    state,
    "disposabl",
    getEnvContext(initialHost, currentOrigin),
  );

  let currentUserId = userId || null;
  let currentApiKey = apiKey || null;
  let currentAccessToken = accessToken || null;
  let currentPrefKey = accountPrefKeyFor(currentUserId, currentApiKey);
  let hasAccountAuth = Boolean(currentUserId || currentApiKey || currentAccessToken);
  let accountOptedOut = Boolean(
    currentPrefKey && depBucket.accountPreferences?.[currentPrefKey]?.optedOut === true,
  );
  // Hold emission/identification until the signed-in user's account-level `analyticsOptOut`
  // preference is verified, failing closed if it cannot be confirmed.
  let accountPrefResolved = !hasAccountAuth || skipRemoteDiscovery;
  let accountPrefSeq = 0;

  const isCurrentlyOptedOut = () =>
    optedOut ||
    accountOptedOut ||
    !accountPrefResolved ||
    isCliTelemetryOptedOut(env, readStateFile(statePath), "disposabl", getEnvContext());

  activeToken = !optedOut && initialToken ? initialToken : null;
  activeHost = !optedOut && initialToken ? initialHost : null;
  let closed = false;
  let shutdownPromise = null;
  let discoveryController = null;
  let lastIdentify = null;
  const pendingOps = [];
  let remoteRefreshPromise = null;
  let accountPrefPromise = null;

  let client =
    !optedOut && !accountOptedOut && accountPrefResolved && initialToken
      ? new DisposablCliPostHog(
          initialToken,
          initialHost,
          statePath,
          depKey,
          depBucket.sdkState,
          {
            bin,
            version,
            isCi: isTruthyFlag(env.CI),
          },
          isCurrentlyOptedOut,
        )
      : null;

  const dropPendingAndDetach = () => {
    client?.detach();
    client = null;
    lastIdentify = null;
    pendingOps.length = 0;
  };

  const scrubStoredIdentityIfAnonymous = () => {
    const latest = readStateFile(statePath);
    if (isCliTelemetryOptedOut(env, latest, "disposabl", getEnvContext())) {
      return getDeploymentBucket(latest, depKey).sdkState;
    }
    const bucket = getDeploymentBucket(latest, depKey);
    if (!lastIdentify && isIdentifiedSdkState(bucket.sdkState)) {
      const updated = mergeDeploymentBucket(statePath, depKey, (curr) =>
        isIdentifiedSdkState(curr.sdkState)
          ? { ...curr, sdkState: scrubIdentifiedSdkState(curr.sdkState) }
          : curr,
      );
      return getDeploymentBucket(updated, depKey).sdkState;
    }
    return bucket.sdkState;
  };

  const activateClientIfReady = () => {
    if (
      closed ||
      optedOut ||
      accountOptedOut ||
      !accountPrefResolved ||
      !activeToken ||
      isCliTelemetryOptedOut(env, readStateFile(statePath), "disposabl", getEnvContext())
    ) {
      return;
    }
    if (!client) {
      // Never inherit a previously signed-in user's sdkState when activating without a verified userId
      // (e.g. switching to another account via DISPOSABL_API_KEY).
      const initialSdkState = scrubStoredIdentityIfAnonymous();
      client = new DisposablCliPostHog(
        activeToken,
        activeHost || DEFAULT_HOST,
        statePath,
        depKey,
        initialSdkState,
        {
          bin,
          version,
          isCi: isTruthyFlag(env.CI),
        },
        isCurrentlyOptedOut,
      );
    }
    if (lastIdentify) {
      try {
        client.identifyUser(lastIdentify.distinctId, lastIdentify.properties);
      } catch {}
    } else {
      try {
        client.resetIfIdentified();
      } catch {}
    }
    for (const op of pendingOps.splice(0, pendingOps.length)) {
      try {
        op(client);
      } catch {}
    }
  };

  const startAccountPrefCheck = (creds) => {
    const seq = ++accountPrefSeq;
    const prefKey = accountPrefKeyFor(creds.userId, creds.apiKey);
    accountPrefResolved = false;
    accountOptedOut = false;
    if (!creds.apiKey && !creds.accessToken) {
      accountOptedOut = true;
      accountPrefResolved = true;
      dropPendingAndDetach();
      return;
    }
    if (!discoveryController) discoveryController = new AbortController();
    accountPrefPromise = fetchAccountAnalyticsPreference({
      origin: creds.origin,
      cloudOrigin,
      apiKey: creds.apiKey,
      accessToken: creds.accessToken,
      fetchImpl,
      signal: discoveryController.signal,
    })
      .then((pref) => {
        if (closed || seq !== accountPrefSeq) return;
        if (!pref) {
          accountOptedOut = true;
          accountPrefResolved = true;
          dropPendingAndDetach();
          return;
        }
        if (prefKey) {
          mergeDeploymentBucket(statePath, depKey, (bucket) => ({
            ...bucket,
            accountPreferences: {
              ...(bucket.accountPreferences && typeof bucket.accountPreferences === "object"
                ? bucket.accountPreferences
                : {}),
              [prefKey]: { optedOut: pref.optedOut, fetchedAt: Date.now() },
            },
          }));
        }
        accountPrefResolved = true;
        if (pref.optedOut === true) {
          accountOptedOut = true;
          dropPendingAndDetach();
          return;
        }
        accountOptedOut = false;
        if (!lastIdentify && pref.userId) {
          lastIdentify = { distinctId: pref.userId, properties: undefined };
        }
        activateClientIfReady();
      })
      .catch(() => {
        if (closed || seq !== accountPrefSeq) return;
        accountOptedOut = true;
        accountPrefResolved = true;
        dropPendingAndDetach();
      })
      .finally(() => {
        if (seq === accountPrefSeq) accountPrefPromise = null;
      });
  };

  if (hasAccountAuth && !skipRemoteDiscovery && !optedOut) {
    startAccountPrefCheck({
      origin: currentOrigin,
      userId: currentUserId,
      apiKey: currentApiKey,
      accessToken: currentAccessToken,
    });
  }

  const shouldRefreshRemote =
    !optedOut &&
    !skipRemoteDiscovery &&
    !explicitToken &&
    Boolean(cloudOrigin) &&
    isHttpsOrigin(cloudOrigin) &&
    (!cached ||
      typeof cached.fetchedAt !== "number" ||
      Date.now() - cached.fetchedAt > REMOTE_CONFIG_TTL_MS);

  if (shouldRefreshRemote) {
    if (!discoveryController) discoveryController = new AbortController();
    remoteRefreshPromise = fetchRemoteAnalyticsConfig(
      cloudOrigin,
      fetchImpl,
      discoveryController.signal,
    )
      .then((remote) => {
        if (closed || !remote) return;
        const latest = mergeDeploymentBucket(statePath, depKey, (bucket) => ({
          ...bucket,
          remoteConfig: remote,
        }));
        if (
          closed ||
          isCliTelemetryOptedOut(env, latest, "disposabl", getEnvContext(remote.host)) ||
          !remote.enabled ||
          !remote.projectToken
        ) {
          activeToken = null;
          activeHost = null;
          dropPendingAndDetach();
          return;
        }
        const configChanged =
          activeToken !== remote.projectToken || activeHost !== remote.host;
        activeToken = remote.projectToken;
        activeHost = remote.host;
        if (!accountPrefResolved || accountOptedOut) {
          return;
        }
        if (!client || configChanged) {
          const previousClient = client;
          const freshBucket = getDeploymentBucket(latest, depKey);
          client = new DisposablCliPostHog(
            remote.projectToken,
            remote.host,
            statePath,
            depKey,
            freshBucket.sdkState,
            {
              bin,
              version,
              isCi: isTruthyFlag(env.CI),
            },
            isCurrentlyOptedOut,
          );
          // Detach the replaced client locally without calling optOut() so we never persist
          // opted_out: true into the shared deployment sdkState bucket on disk.
          previousClient?.detach();
          activateClientIfReady();
        }
      })
      .catch(() => {})
      .finally(() => {
        remoteRefreshPromise = null;
      });
  }

  const runOrQueue = (fn) => {
    if (optedOut || accountOptedOut || closed) return;
    if (client && accountPrefResolved) {
      try {
        fn(client);
      } catch {}
      return;
    }
    if ((remoteRefreshPromise || accountPrefPromise) && pendingOps.length < 32) {
      pendingOps.push(fn);
    }
  };

  return {
    get enabled() {
      return (
        !optedOut &&
        !accountOptedOut &&
        (Boolean(client) || Boolean(remoteRefreshPromise) || Boolean(accountPrefPromise))
      );
    },
    get configured() {
      return !optedOut && !accountOptedOut && Boolean(client);
    },
    get optedOut() {
      return optedOut || accountOptedOut;
    },
    capture: (event, properties) => runOrQueue((c) => c.capture(event, properties)),
    captureException: (err, properties) =>
      runOrQueue((c) => {
        c.captureCliException(err, properties);
        c.log("error", redactCliSecrets(err instanceof Error ? err.message : String(err)), {
          cli_command: String(properties?.cli_command ?? "unknown"),
        });
      }),
    identify: (distinctId, properties) => {
      if (!distinctId || optedOut || accountOptedOut || closed) return;
      const token = { distinctId, properties };
      lastIdentify = token;
      runOrQueue((c) => {
        if (lastIdentify === token) c.identifyUser(distinctId, properties);
      });
    },
    syncAccount: (nextCreds = {}) => {
      if (optedOut || closed) return;
      const nextOrigin = nextCreds.origin ?? currentOrigin;
      if (
        isCliTelemetryOptedOut(
          env,
          readStateFile(statePath),
          "disposabl",
          getEnvContext(null, nextOrigin),
        )
      ) {
        currentOrigin = nextOrigin;
        dropPendingAndDetach();
        return;
      }
      const nextUserId = nextCreds.userId ?? null;
      const nextApiKey = nextCreds.apiKey ?? null;
      const nextAccessToken = nextCreds.accessToken ?? null;
      const nextHasAuth = Boolean(nextUserId || nextApiKey || nextAccessToken);
      const nextPrefKey = accountPrefKeyFor(nextUserId, nextApiKey);
      if (!nextHasAuth) {
        currentOrigin = nextOrigin;
        currentUserId = null;
        currentApiKey = null;
        currentAccessToken = null;
        currentPrefKey = null;
        hasAccountAuth = false;
        accountOptedOut = false;
        accountPrefResolved = true;
        accountPrefSeq += 1;
        accountPrefPromise = null;
        lastIdentify = null;
        if (client) {
          try {
            client.resetIfIdentified();
          } catch {}
        } else {
          const latest = readStateFile(statePath);
          if (!isCliTelemetryOptedOut(env, latest, "disposabl", getEnvContext(null, nextOrigin))) {
            const bucket = getDeploymentBucket(latest, depKey);
            if (isIdentifiedSdkState(bucket.sdkState)) {
              mergeDeploymentBucket(statePath, depKey, (curr) =>
                isIdentifiedSdkState(curr.sdkState)
                  ? { ...curr, sdkState: scrubIdentifiedSdkState(curr.sdkState) }
                  : curr,
              );
            }
          }
        }
        return;
      }
      if (nextPrefKey === currentPrefKey && hasAccountAuth) {
        if (nextUserId && !accountOptedOut) {
          const token = { distinctId: nextUserId, properties: undefined };
          lastIdentify = token;
          runOrQueue((c) => {
            if (lastIdentify === token) c.identifyUser(nextUserId);
          });
        } else if (!nextUserId) {
          // No verified session userId (e.g. DISPOSABL_API_KEY): ensure no stale user identity leaks.
          if (!lastIdentify) {
            if (client) {
              try {
                client.resetIfIdentified();
              } catch {}
            } else {
              scrubStoredIdentityIfAnonymous();
            }
          }
        }
        return;
      }
      // Account changed during the command (e.g. `disposabl login`): pause emission and verify
      // the new account's `analyticsOptOut` preference before identifying or flushing.
      client?.detach();
      client = null;
      currentOrigin = nextOrigin;
      currentUserId = nextUserId;
      currentApiKey = nextApiKey;
      currentAccessToken = nextAccessToken;
      currentPrefKey = nextPrefKey;
      hasAccountAuth = true;
      lastIdentify = nextUserId ? { distinctId: nextUserId, properties: undefined } : null;
      if (!skipRemoteDiscovery) {
        startAccountPrefCheck({
          origin: currentOrigin,
          userId: currentUserId,
          apiKey: currentApiKey,
          accessToken: currentAccessToken,
        });
      }
    },
    resetIdentity: () => {
      lastIdentify = null;
      if (optedOut || closed) return;
      if (client) {
        try {
          client.resetIfIdentified();
        } catch {}
        return;
      }
      const latest = readStateFile(statePath);
      if (isCliTelemetryOptedOut(env, latest, "disposabl", getEnvContext())) return;
      const bucket = getDeploymentBucket(latest, depKey);
      if (isIdentifiedSdkState(bucket.sdkState)) {
        mergeDeploymentBucket(statePath, depKey, (curr) =>
          isIdentifiedSdkState(curr.sdkState)
            ? { ...curr, sdkState: scrubIdentifiedSdkState(curr.sdkState) }
            : curr,
        );
      }
    },
    log: (level, message, attributes) => runOrQueue((c) => c.log(level, message, attributes)),
    count: (name, value = 1, attributes) => runOrQueue((c) => c.count(name, value, attributes)),
    histogram: (name, value, attributes) =>
      runOrQueue((c) => c.histogram(name, value, attributes)),
    startSpan: (name, options) => {
      if (optedOut || accountOptedOut || closed) return null;
      if (client && accountPrefResolved) return client.startSpan(name, options);
      if (!remoteRefreshPromise && !accountPrefPromise) return null;
      const spanStarted = Date.now();
      let spanErr = null;
      return {
        recordException(err) {
          spanErr = err;
        },
        end() {
          const durationMs = Math.max(0, Date.now() - spanStarted);
          runOrQueue((c) => {
            c.histogram(`span.${name}.duration_ms`, durationMs, options?.attributes);
            if (spanErr) {
              c.log("error", spanErr instanceof Error ? spanErr.message : String(spanErr), {
                span: name,
              });
            }
          });
        },
      };
    },
    shutdown(timeoutMs = 800) {
      if (optedOut) return Promise.resolve();
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        const deadline = Date.now() + timeoutMs;
        const pendingDiscovery = [remoteRefreshPromise, accountPrefPromise].filter(Boolean);
        if (pendingDiscovery.length) {
          const remainingBudget = deadline - Date.now();
          const discoveryWait =
            client && accountPrefResolved
              ? Math.max(50, Math.min(200, remainingBudget))
              : Math.max(50, remainingBudget - 250);
          await Promise.race([Promise.allSettled(pendingDiscovery), unrefDelay(discoveryWait)]);
        }
        closed = true;
        discoveryController?.abort();
        pendingOps.length = 0;
        if (!client || accountOptedOut || !accountPrefResolved || isCurrentlyOptedOut()) {
          client?.detach();
          client = null;
          return;
        }
        const remaining = Math.max(50, deadline - Date.now());
        try {
          await client.flushAll(remaining);
        } catch {}
      })();
      return shutdownPromise;
    },
  };
}

export async function runTelemetryCommand({
  bin = "disposabl",
  scheme = "disposabl",
  tail = [],
  showHelp = false,
  output = (v) => console.log(JSON.stringify(v, null, 2)),
  env = process.env,
  projectToken,
  host,
  origin,
  cloudOrigin,
  fetchImpl = fetch,
}) {
  if (showHelp) {
    return console.log(
      [
        `Usage: ${bin} telemetry [status|on|off]`,
        "",
        "Manage anonymous CLI usage analytics and crash reports.",
        "You can also disable telemetry anytime via DO_NOT_TRACK=1 or DISPOSABL_TELEMETRY_DISABLED=1.",
        "",
        "Subcommands:",
        "  status                 Show current CLI telemetry status (default)",
        "  on                     Enable anonymous CLI analytics and crash reports",
        "  off                    Disable anonymous CLI analytics and crash reports",
      ].join("\n"),
    );
  }
  const args = tail.filter((arg) => arg !== "--json");
  const sub = args[0] ?? "status";
  if (args.length > 1) throw new Error(`Unexpected argument "${args[1]}".`);
  const resolvedScheme = scheme || bin || "disposabl";
  if (sub === "status") {
    const initialStatus = getCliTelemetryStatus({
      scheme: resolvedScheme,
      bin,
      projectToken,
      host,
      origin,
      cloudOrigin,
      env,
    });
    if (initialStatus.optedOutBy === "environment") {
      return output(initialStatus);
    }
    const creds = readSavedCliCredentials(origin, resolvedScheme, env, bin);
    let accountPrefVerificationFailed = false;
    if (creds.hasAccountAuth) {
      if (creds.apiKey || creds.accessToken) {
        const pref = await fetchAccountAnalyticsPreference({
          origin,
          cloudOrigin,
          apiKey: creds.apiKey,
          accessToken: creds.accessToken,
          fetchImpl,
        });
        const prefKey = accountPrefKeyFor(creds.userId, creds.apiKey);
        if (pref) {
          if (prefKey) {
            const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
            const depKey = deploymentKeyFor(cloudOrigin);
            mergeDeploymentBucket(statePath, depKey, (bucket) => ({
              ...bucket,
              accountPreferences: {
                ...(bucket.accountPreferences && typeof bucket.accountPreferences === "object"
                  ? bucket.accountPreferences
                  : {}),
                [prefKey]: { optedOut: pref.optedOut, fetchedAt: Date.now() },
              },
            }));
          }
        } else {
          accountPrefVerificationFailed = true;
        }
      } else {
        accountPrefVerificationFailed = true;
      }
    }
    return output(
      getCliTelemetryStatus({
        scheme: resolvedScheme,
        bin,
        projectToken,
        host,
        origin,
        cloudOrigin,
        accountPrefVerificationFailed,
        env,
      }),
    );
  }
  if (sub === "off" || sub === "disable") {
    setCliTelemetryOptOut(resolvedScheme, true, env);
    return output(
      getCliTelemetryStatus({
        scheme: resolvedScheme,
        bin,
        projectToken,
        host,
        origin,
        cloudOrigin,
        env,
      }),
    );
  }
  if (sub === "on" || sub === "enable") {
    setCliTelemetryOptOut(resolvedScheme, false, env);
    return output(
      getCliTelemetryStatus({
        scheme: resolvedScheme,
        bin,
        projectToken,
        host,
        origin,
        cloudOrigin,
        env,
      }),
    );
  }
  throw new Error(`Unknown telemetry subcommand "${sub}". Choose status, on or off.`);
}

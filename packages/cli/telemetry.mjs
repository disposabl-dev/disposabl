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
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, homedir, platform, release } from "node:os";
import { dirname, join } from "node:path";

const DEFAULT_HOST = "https://us.i.posthog.com";
const REMOTE_CONFIG_TTL_MS = 15 * 60_000;
const REMOTE_CONFIG_TIMEOUT_MS = 1_500;
const DEFAULT_DEPLOYMENT_KEY = "__default__";
const RESET_KEEP_KEYS = new Set(["queue", "ai_queue", "ai_capture_queue", "logs_queue"]);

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

export function isCliTelemetryOptedOut(env = process.env, configState = null, scheme = "disposabl") {
  if (isTruthyFlag(env.DO_NOT_TRACK)) return true;
  if (isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED)) return true;
  if (isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED)) return true;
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
  cloudOrigin,
  env = process.env,
} = {}) {
  const resolvedScheme = scheme || bin || "disposabl";
  const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
  const state = readStateFile(statePath);
  const envOptOut =
    isTruthyFlag(env.DO_NOT_TRACK) ||
    isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED) ||
    isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED);
  const fileOptOut = state.telemetryDisabled === true;
  const optedOut = envOptOut || fileOptOut;

  const depKey = deploymentKeyFor(cloudOrigin);
  const bucket = getDeploymentBucket(state, depKey);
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
  return {
    enabled: Boolean(configuredToken) && !optedOut,
    optedOut,
    optedOutBy: envOptOut ? "environment" : fileOptOut ? "config" : null,
    configured: Boolean(configuredToken),
    host: configuredToken ? resolvedHost : null,
    statePath,
  };
}

export function readSavedSessionUserId(origin, scheme = "disposabl", env = process.env) {
  if (!origin) return null;
  try {
    const base = env.XDG_CONFIG_HOME?.trim() || join(homedir(), ".config");
    const safe = String(scheme || "disposabl").replace(/[^a-z0-9._-]/gi, "-");
    const sessionPath = join(base, safe, `session-${Buffer.from(origin).toString("hex")}.json`);
    if (!existsSync(sessionPath)) return null;
    const parsed = JSON.parse(readFileSync(sessionPath, "utf8"));
    return typeof parsed?.userId === "string" && parsed.userId.trim() ? parsed.userId.trim() : null;
  } catch {
    return null;
  }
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
      beforeSend: [],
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
      resolveTracesConfig({ serviceName, serviceVersion }, resourceAttributes, SILENT_INTERNAL_LOGGER),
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
    try {
      const built = this._errorBuilder.buildFromUnknown(err, {
        mechanism: { handled: false, type: "cli" },
      });
      this.capture("$exception", { ...built, ...extra });
    } catch {
      this.capture("$exception", {
        $exception_type: err instanceof Error ? err.name : "Error",
        $exception_message: err instanceof Error ? err.message : String(err),
        ...(err instanceof Error && err.stack ? { $exception_stack_trace_raw: err.stack } : {}),
        ...extra,
      });
    }
  }

  log(level, message, attributes) {
    try {
      this._logs?.captureLog({
        body: message,
        level,
        ...(attributes ? { attributes } : {}),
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
  cloudOrigin,
  skipRemoteDiscovery = false,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const resolvedScheme = scheme || bin || "disposabl";
  const statePath = getCliAnalyticsStatePath(resolvedScheme, env);
  const depKey = deploymentKeyFor(cloudOrigin);
  const state = readStateFile(statePath);
  const optedOut = isCliTelemetryOptedOut(env, state);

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

  const isCurrentlyOptedOut = () =>
    optedOut || isCliTelemetryOptedOut(env, readStateFile(statePath));

  let activeToken = !optedOut && initialToken ? initialToken : null;
  let activeHost = !optedOut && initialToken ? initialHost : null;
  let closed = false;
  let shutdownPromise = null;
  let discoveryController = null;
  let lastIdentify = null;

  let client =
    !optedOut && initialToken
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

  const pendingOps = [];
  let remoteRefreshPromise = null;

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
    discoveryController = new AbortController();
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
          isCliTelemetryOptedOut(env, latest) ||
          !remote.enabled ||
          !remote.projectToken
        ) {
          client?.detach();
          client = null;
          activeToken = null;
          activeHost = null;
          pendingOps.length = 0;
          return;
        }
        const configChanged =
          !client || activeToken !== remote.projectToken || activeHost !== remote.host;
        if (configChanged) {
          const previousClient = client;
          const freshBucket = getDeploymentBucket(latest, depKey);
          activeToken = remote.projectToken;
          activeHost = remote.host;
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
          if (lastIdentify) {
            try {
              client.identifyUser(lastIdentify.distinctId, lastIdentify.properties);
            } catch {}
          }
          for (const op of pendingOps.splice(0, pendingOps.length)) {
            try {
              op(client);
            } catch {}
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        remoteRefreshPromise = null;
      });
  }

  const runOrQueue = (fn) => {
    if (optedOut || closed) return;
    if (client) {
      try {
        fn(client);
      } catch {}
      return;
    }
    if (remoteRefreshPromise && pendingOps.length < 32) pendingOps.push(fn);
  };

  return {
    get enabled() {
      return !optedOut && (Boolean(client) || Boolean(remoteRefreshPromise));
    },
    get configured() {
      return !optedOut && Boolean(client);
    },
    optedOut,
    capture: (event, properties) => runOrQueue((c) => c.capture(event, properties)),
    captureException: (err, properties) =>
      runOrQueue((c) => {
        c.captureCliException(err, properties);
        c.log("error", err instanceof Error ? err.message : String(err), {
          cli_command: String(properties?.cli_command ?? "unknown"),
        });
      }),
    identify: (distinctId, properties) => {
      if (!distinctId) return;
      const token = { distinctId, properties };
      lastIdentify = token;
      runOrQueue((c) => {
        if (lastIdentify === token) c.identifyUser(distinctId, properties);
      });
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
      if (isCliTelemetryOptedOut(env, latest)) return;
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
    startSpan: (name, options) => (!optedOut && client ? client.startSpan(name, options) : null),
    shutdown(timeoutMs = 800) {
      if (optedOut) return Promise.resolve();
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        const deadline = Date.now() + timeoutMs;
        if (remoteRefreshPromise) {
          const remainingBudget = deadline - Date.now();
          const discoveryWait = client
            ? Math.max(50, Math.min(200, remainingBudget))
            : Math.max(50, remainingBudget - 250);
          await Promise.race([remoteRefreshPromise, unrefDelay(discoveryWait)]);
        }
        closed = true;
        discoveryController?.abort();
        pendingOps.length = 0;
        if (!client) return;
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
  cloudOrigin,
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
    return output(
      getCliTelemetryStatus({ scheme: resolvedScheme, bin, projectToken, host, cloudOrigin, env }),
    );
  }
  if (sub === "off" || sub === "disable") {
    setCliTelemetryOptOut(resolvedScheme, true, env);
    return output(
      getCliTelemetryStatus({ scheme: resolvedScheme, bin, projectToken, host, cloudOrigin, env }),
    );
  }
  if (sub === "on" || sub === "enable") {
    setCliTelemetryOptOut(resolvedScheme, false, env);
    return output(
      getCliTelemetryStatus({ scheme: resolvedScheme, bin, projectToken, host, cloudOrigin, env }),
    );
  }
  throw new Error(`Unknown telemetry subcommand "${sub}". Choose status, on or off.`);
}

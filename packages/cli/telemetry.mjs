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
  env = process.env,
} = {}) {
  const statePath = getCliAnalyticsStatePath(scheme, env);
  const state = readStateFile(statePath);
  const envOptOut =
    isTruthyFlag(env.DO_NOT_TRACK) ||
    isTruthyFlag(env.DISPOSABL_TELEMETRY_DISABLED) ||
    isTruthyFlag(env.ONE_PUBLIC_POSTHOG_DISABLED);
  const fileOptOut = state.telemetryDisabled === true;
  const optedOut = envOptOut || fileOptOut;
  const cached =
    state.remoteConfig && typeof state.remoteConfig === "object" ? state.remoteConfig : null;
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

export async function fetchRemoteAnalyticsConfig(cloudOrigin, fetchImpl = fetch) {
  const clean = String(cloudOrigin ?? "")
    .trim()
    .replace(/\/+$/, "");
  if (!clean) return null;
  try {
    const res = await fetchImpl(`${clean}/api/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "analytics/index:config", args: {} }),
      signal: AbortSignal.timeout(REMOTE_CONFIG_TIMEOUT_MS),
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
  constructor(projectToken, host, statePath, state, meta) {
    super(projectToken, {
      host,
      flushAt: 10,
      flushInterval: 10_000,
      sendFeatureFlagEvent: true,
    });
    this._statePath = statePath;
    this._state = state;
    this._meta = meta;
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

    const logQueue = [];
    this._logs = new PostHogLogs(
      this,
      {
        enabled: true,
        serviceName,
        serviceVersion,
        resourceAttributes,
        flushAt: 10,
        flushIntervalMs: 5_000,
        maxBatchSize: 50,
        maxQueueSize: 100,
        maxRetries: 1,
        minSeverity: "info",
        captureConsole: false,
        captureUnhandledErrors: false,
        dropOnRateLimit: true,
      },
      SILENT_INTERNAL_LOGGER,
      {
        enqueue: (record) => logQueue.push(record),
        dequeue: (count) => logQueue.splice(0, count),
        peek: (count) => logQueue.slice(0, count),
        get size() {
          return logQueue.length;
        },
        clear: () => {
          logQueue.length = 0;
        },
      },
      () => ({ distinctId: this.getDistinctId(), sessionId: undefined }),
    );

    this._metrics = new PostHogMetrics(
      this,
      resolveMetricsConfig({ enabled: true, serviceName, serviceVersion, resourceAttributes }),
      SILENT_INTERNAL_LOGGER,
      () => ({ distinctId: this.getDistinctId(), sessionId: undefined }),
    );

    this._traces = new PostHogTraces(
      this,
      resolveTracesConfig(
        { enabled: true, serviceName, serviceVersion, resourceAttributes },
        undefined,
        SILENT_INTERNAL_LOGGER,
      ),
      SILENT_INTERNAL_LOGGER,
      () => ({ distinctId: this.getDistinctId(), sessionId: undefined }),
      new SyncSpanContextManager(),
    );
  }

  async fetch(url, options) {
    const res = await fetch(url, {
      method: options.method,
      headers: options.headers,
      body: options.body,
      signal: options.signal ?? AbortSignal.timeout(4_000),
    });
    return {
      status: res.status,
      text: () => res.text(),
      json: () => res.json(),
      headers: res.headers,
    };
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
    return this._state[String(key)];
  }

  setPersistedProperty(key, value) {
    if (value === null || value === undefined) delete this._state[String(key)];
    else this._state[String(key)] = value;
    writeStateFile(this._statePath, this._state);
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
      this._logs?.emit(level, message, attributes);
    } catch {}
  }

  count(name, value = 1, attributes) {
    try {
      this._metrics?.count(name, value, attributes);
    } catch {}
  }

  histogram(name, value, attributes) {
    try {
      this._metrics?.histogram(name, value, attributes);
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
    await Promise.race([
      Promise.allSettled([
        this._logs?.flush?.(),
        this._metrics?.flush?.(),
        this._traces?.flush?.(),
        this.shutdown(timeoutMs),
      ]),
      unrefDelay(timeoutMs),
    ]);
  }
}

export function createCliTelemetry({
  scheme = "disposabl",
  bin = "disposabl",
  version = "0.0.0",
  projectToken,
  host,
  cloudOrigin,
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const statePath = getCliAnalyticsStatePath(scheme, env);
  const state = readStateFile(statePath);
  const optedOut = isCliTelemetryOptedOut(env, state);

  const explicitToken = (
    projectToken ??
    env.POSTHOG_PROJECT_TOKEN ??
    env.ONE_PUBLIC_POSTHOG_KEY ??
    ""
  ).trim();
  const explicitHost = (host ?? env.POSTHOG_HOST ?? env.ONE_PUBLIC_POSTHOG_HOST ?? "").trim();

  const cached =
    state.remoteConfig && typeof state.remoteConfig === "object" ? state.remoteConfig : null;
  const cachedToken =
    !explicitToken && cached?.enabled && typeof cached.projectToken === "string"
      ? cached.projectToken.trim()
      : "";
  const cachedHost =
    !explicitHost && typeof cached?.host === "string" ? cached.host.trim() : "";

  const initialToken = explicitToken || cachedToken;
  const initialHost =
    (explicitHost || cachedHost || DEFAULT_HOST).replace(/\/+$/, "") || DEFAULT_HOST;

  let client =
    !optedOut && initialToken
      ? new DisposablCliPostHog(initialToken, initialHost, statePath, state, {
          bin,
          version,
          isCi: isTruthyFlag(env.CI),
        })
      : null;

  const pendingOps = [];
  let remoteRefreshPromise = null;

  const shouldRefreshRemote =
    !optedOut &&
    !explicitToken &&
    Boolean(cloudOrigin) &&
    isHttpsOrigin(cloudOrigin) &&
    (!cached ||
      typeof cached.fetchedAt !== "number" ||
      Date.now() - cached.fetchedAt > REMOTE_CONFIG_TTL_MS);

  if (shouldRefreshRemote) {
    remoteRefreshPromise = fetchRemoteAnalyticsConfig(cloudOrigin, fetchImpl)
      .then((remote) => {
        if (!remote) return;
        state.remoteConfig = remote;
        writeStateFile(statePath, state);
        if (!remote.enabled || !remote.projectToken) {
          client = null;
          pendingOps.length = 0;
          return;
        }
        if (!client) {
          client = new DisposablCliPostHog(remote.projectToken, remote.host, statePath, state, {
            bin,
            version,
            isCi: isTruthyFlag(env.CI),
          });
          for (const op of pendingOps.splice(0, pendingOps.length)) {
            try {
              op(client);
            } catch {}
          }
        }
      })
      .catch(() => {});
  }

  const runOrQueue = (fn) => {
    if (optedOut) return;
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
      if (distinctId) runOrQueue((c) => c.identify(distinctId, properties));
    },
    log: (level, message, attributes) => runOrQueue((c) => c.log(level, message, attributes)),
    count: (name, value = 1, attributes) => runOrQueue((c) => c.count(name, value, attributes)),
    histogram: (name, value, attributes) =>
      runOrQueue((c) => c.histogram(name, value, attributes)),
    startSpan: (name, options) => (!optedOut && client ? client.startSpan(name, options) : null),
    async shutdown(timeoutMs = 800) {
      if (optedOut) return;
      const deadline = Date.now() + timeoutMs;
      if (remoteRefreshPromise) {
        const remaining = Math.max(50, Math.min(250, deadline - Date.now()));
        await Promise.race([remoteRefreshPromise, unrefDelay(remaining)]);
      }
      if (!client) return;
      const remaining = Math.max(50, deadline - Date.now());
      try {
        await client.flushAll(remaining);
      } catch {}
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
  const sub = tail[0] ?? "status";
  if (tail.length > 1) throw new Error(`Unexpected argument "${tail[1]}".`);
  if (sub === "status") return output(getCliTelemetryStatus({ scheme, bin, env }));
  if (sub === "off" || sub === "disable") {
    setCliTelemetryOptOut(scheme, true, env);
    return output(getCliTelemetryStatus({ scheme, bin, env }));
  }
  if (sub === "on" || sub === "enable") {
    setCliTelemetryOptOut(scheme, false, env);
    return output(getCliTelemetryStatus({ scheme, bin, env }));
  }
  throw new Error(`Unknown telemetry subcommand "${sub}". Choose status, on or off.`);
}

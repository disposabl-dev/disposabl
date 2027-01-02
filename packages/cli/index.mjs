#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILTIN_COMMANDS,
  extractGlobalFlags,
  loadManifest,
  maybeSelfUpdate,
  resolveCloudOrigin,
  resolveOrigin,
  runCli,
} from "@disposabl/kit/cli";
import { runAnalyticsCommand } from "./analytics.mjs";
import { runAuthSetupCommand } from "./auth-setup.mjs";
import { runCanvasCommand } from "./canvas.mjs";
import { runNotificationsCommand } from "./notifications.mjs";
import { runPublishCommand } from "./publish.mjs";
import {
  createCliTelemetry,
  readSavedCliCredentials,
  runTelemetryCommand,
} from "./telemetry.mjs";

const entryPath = fileURLToPath(import.meta.url);
const selfDir = dirname(entryPath);
const pkgDir = existsSync(join(selfDir, "package.json")) ? selfDir : resolve(selfDir, "..");
const argv = process.argv.slice(2);
const isBgUpdate =
  argv[0] === "--__disposabl-bg-update" && process.env.DISPOSABL_BG_UPDATE === "1";

function tryResolveCliOrigins(flagOrigin, manifest, pkg) {
  try {
    const origin = resolveOrigin({ flagOrigin, manifest, pkg, pkgDir, env: process.env });
    const cloudOrigin = resolveCloudOrigin({
      origin,
      manifest,
      pkg,
      pkgDir,
      env: process.env,
    });
    return { origin, cloudOrigin };
  } catch {
    const cloudOrigin =
      manifest.defaultCloudOrigin ||
      (typeof pkg?.disposabl?.cloudOrigin === "string" ? pkg.disposabl.cloudOrigin : undefined);
    return { origin: undefined, cloudOrigin };
  }
}

const BUILTIN_SUBCOMMANDS = {
  login: new Set(["status"]),
  keys: new Set(["create", "list", "revoke"]),
  telemetry: new Set(["status", "on", "off", "enable", "disable"]),
};

const toKebab = (s) =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase();

function customCommandSubcommands(cmd) {
  if (!cmd || typeof cmd !== "object") return null;
  if (typeof cmd.usage === "string") {
    const match = cmd.usage.match(/\[([a-z][a-z0-9-]*(?:\|[a-z][a-z0-9-]*)+)\]/);
    if (match) return new Set(match[1].split("|"));
  }
  return null;
}

function resolveCliCommandName(flags, manifest, customCommands) {
  if (flags?.version) return "version";
  if (flags?.help || !Array.isArray(flags?.rest) || !flags.rest.length) return "help";
  const [first, second] = flags.rest;
  if (typeof first !== "string" || !first || first.startsWith("-")) return "unknown";
  if (customCommands && Object.prototype.hasOwnProperty.call(customCommands, first)) {
    const subs = customCommandSubcommands(customCommands[first]);
    if (typeof second === "string" && !second.startsWith("-") && subs?.has(second)) {
      return `${first} ${second}`;
    }
    return first;
  }
  if (BUILTIN_COMMANDS.has(first)) {
    const subs = BUILTIN_SUBCOMMANDS[first];
    if (typeof second === "string" && !second.startsWith("-") && subs?.has(second)) {
      return `${first} ${second}`;
    }
    return first;
  }
  const root = { children: new Map(), aliases: new Map() };
  for (const op of Array.isArray(manifest?.operations) ? manifest.operations : []) {
    if (op.platforms?.api === false) continue;
    let node = root;
    const raw = op.path.split("/");
    const segs = op.command || raw.map(toKebab);
    const aliases = op.aliases || raw.map((s, i) => (s === segs[i] ? "" : s));
    for (let i = 0; i < segs.length; i++) {
      if (!node.children.has(segs[i])) {
        node.children.set(segs[i], { children: new Map(), aliases: new Map() });
      }
      if (aliases[i] && aliases[i] !== segs[i]) node.aliases.set(aliases[i], segs[i]);
      node = node.children.get(segs[i]);
    }
  }
  let node = root;
  const matched = [];
  for (const token of flags.rest) {
    if (typeof token !== "string" || !token || token.startsWith("-")) break;
    const key = node.children.has(token) ? token : node.aliases.get(token);
    if (!key) break;
    matched.push(key);
    node = node.children.get(key);
  }
  return matched.length ? matched.join(" ") : "unknown";
}

let telemetry = null;
let commandName = "unknown";
let attachedCrashListeners = false;
let resolvedOrigin = undefined;
let resolvedScheme = "disposabl";
let resolvedBin = "disposabl";
let skipDiscoveryFlag = true;
const startedAt = Date.now();
const syncPostCommandIdentity = () => {
  if (skipDiscoveryFlag || !telemetry) return;
  const postCreds = readSavedCliCredentials(
    resolvedOrigin,
    resolvedScheme,
    process.env,
    resolvedBin,
  );
  telemetry.syncAccount({ origin: resolvedOrigin, ...postCreds });
};
// Use uncaughtExceptionMonitor so Node's default crash logging and non-zero exit stay intact.
const onUncaught = (err) => {
  telemetry?.captureException(err, { cli_command: commandName, mechanism: "uncaughtException" });
};
const onUnhandled = (reason) => {
  telemetry?.captureException(reason, { cli_command: commandName, mechanism: "unhandledRejection" });
  console.error(reason instanceof Error ? reason.stack || reason.message : String(reason));
  process.exitCode = 1;
  void (telemetry?.shutdown(300) ?? Promise.resolve()).finally(() => process.exit(1));
};
let span = null;

try {
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  if (isBgUpdate) {
    let bin = "disposabl";
    try {
      bin = loadManifest(pkgDir).bin || bin;
    } catch {
      /* ignore transient manifest read failures during global in-place updates */
    }
    const update = await maybeSelfUpdate({
      pkg,
      pkgDir,
      entryPath,
      bin,
      argv,
      flags: {},
      cacheOnly: false,
    });
    process.exit(update.updated ? (update.exitCode ?? 0) : 0);
  }
  const manifest = loadManifest(pkgDir);
  let parsedFlags = null;
  try {
    parsedFlags = extractGlobalFlags(argv);
  } catch {
    /* flag errors are reported by extractGlobalFlags below */
  }
  const { origin, cloudOrigin } = tryResolveCliOrigins(parsedFlags?.origin, manifest, pkg);
  resolvedOrigin = origin;
  resolvedScheme = manifest.scheme || manifest.bin;
  resolvedBin = manifest.bin || "disposabl";
  const skipDiscovery = Boolean(
    parsedFlags &&
      (parsedFlags.version ||
        parsedFlags.help ||
        !parsedFlags.rest.length ||
        parsedFlags.rest[0] === "help" ||
        parsedFlags.rest[0] === "telemetry"),
  );
  skipDiscoveryFlag = skipDiscovery;
  const savedCreds = readSavedCliCredentials(origin, resolvedScheme, process.env, resolvedBin);
  telemetry = createCliTelemetry({
    scheme: manifest.scheme,
    bin: manifest.bin,
    version: pkg.version,
    origin,
    cloudOrigin,
    userId: savedCreds.userId,
    apiKey: savedCreds.apiKey,
    accessToken: savedCreds.accessToken,
    skipRemoteDiscovery: skipDiscovery,
    env: process.env,
  });
  if (!skipDiscovery) {
    if (savedCreds.userId && telemetry.enabled) {
      telemetry.identify(savedCreds.userId);
    } else if (!savedCreds.userId) {
      // Scrub any prior session user's persisted identity when running signed out or via API key
      // so a different account's DISPOSABL_API_KEY can never inherit an earlier user's distinct_id.
      telemetry.resetIdentity();
    }
  }
  attachedCrashListeners = !skipDiscovery && telemetry.enabled;
  if (attachedCrashListeners) {
    process.on("uncaughtExceptionMonitor", onUncaught);
    process.on("unhandledRejection", onUnhandled);
  }

  const cliCommands = {
    analytics: {
      usage: "analytics [status|enable|disable|sync|projects|connect-posthog]",
      summary: "Connect PostHog OAuth, enable/disable app analytics, and sync Convex streams",
      run: runAnalyticsCommand,
    },
    auth: {
      usage: "auth [cmd]",
      summary: "Configure account-level & per-app Sign in with Apple / Google",
      run: runAuthSetupCommand,
    },
    canvas: {
      usage: "canvas [open|sync|view|interact|comments|start|status|heartbeat|stop|url]",
      summary: "Open local Disposabl Canvas studio or manage your cloud mobile sandbox",
      run: ({ bin, tail, showHelp, callApi }) =>
        runCanvasCommand({
          bin,
          tail,
          showHelp,
          callCanvasApi: (path, args, timeoutMs = 180_000) =>
            callApi(path, "POST", args, timeoutMs),
        }),
    },
    notifications: {
      usage: "notifications [cmd]",
      summary: "Check status, connect providers, and enable app push notifications",
      run: runNotificationsCommand,
    },
    publish: {
      usage:
        "publish [setup|status|preview|connect|sync|stage|upload-media|dry-run|submit|discard|action|comment|check]",
      summary:
        "Set up, stage, preview, dry-run, submit, and monitor App Store & Google Play releases",
      run: runPublishCommand,
    },
    telemetry: {
      usage: "telemetry [status|on|off]",
      summary: "Manage anonymous CLI analytics and crash reporting",
      run: ({ bin, tail, showHelp, output }) =>
        runTelemetryCommand({
          bin,
          scheme: manifest.scheme || bin,
          tail,
          showHelp,
          output,
          origin,
          cloudOrigin,
          env: process.env,
        }),
    },
  };
  const flags = extractGlobalFlags(argv);
  commandName = resolveCliCommandName(flags, manifest, cliCommands);
  const shouldTrackCommand =
    !skipDiscovery &&
    telemetry.enabled &&
    commandName !== "help" &&
    commandName !== "version" &&
    flags.rest[0] !== "help" &&
    flags.rest[0] !== "telemetry";
  if (shouldTrackCommand) {
    span = telemetry.startSpan(`cli:${commandName}`, {
      attributes: { "cli.command": commandName, "cli.bin": manifest.bin },
    });
  }

  if (flags.rest[0] !== "update") {
    const update = await maybeSelfUpdate({
      pkg,
      pkgDir,
      entryPath,
      bin: manifest.bin,
      argv,
      flags,
      cacheOnly: Boolean(flags.version || flags.help || flags.rest[0] === "help"),
    });
    if (update.updated) process.exit(update.exitCode ?? 0);
  }
  await runCli({
    manifest,
    pkg,
    pkgDir,
    entryPath,
    argv,
    passwordAuth: "email",
    commands: cliCommands,
  });
  syncPostCommandIdentity();
  if (shouldTrackCommand) {
    const durationMs = Date.now() - startedAt;
    const exitCode = typeof process.exitCode === "number" ? process.exitCode : 0;
    telemetry.capture(exitCode === 0 ? "cli_command_succeeded" : "cli_command_failed", {
      cli_command: commandName,
      cli_exit_code: exitCode,
      duration_ms: durationMs,
    });
    telemetry.count("cli.command.count", 1, {
      command: commandName,
      status: exitCode === 0 ? "ok" : "error",
    });
    telemetry.histogram("cli.command.duration_ms", durationMs, { command: commandName });
  }
  span?.end();
} catch (err) {
  if (isBgUpdate) process.exit(0);
  const durationMs = Date.now() - startedAt;
  syncPostCommandIdentity();
  if (!skipDiscoveryFlag && telemetry?.enabled) {
    telemetry.capture("cli_command_failed", {
      cli_command: commandName,
      cli_exit_code: 1,
      duration_ms: durationMs,
    });
    telemetry.captureException(err, { cli_command: commandName, duration_ms: durationMs });
    telemetry.count("cli.command.count", 1, { command: commandName, status: "exception" });
  }
  span?.recordException?.(err);
  span?.end();
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
} finally {
  if (attachedCrashListeners) {
    process.off("uncaughtExceptionMonitor", onUncaught);
    process.off("unhandledRejection", onUnhandled);
  }
  if (!skipDiscoveryFlag && telemetry?.enabled) {
    await telemetry.shutdown(telemetry.configured ? 800 : 1_200);
  }
}

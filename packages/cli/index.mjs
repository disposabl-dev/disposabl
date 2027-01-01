#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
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
  readSavedSessionUserId,
  runTelemetryCommand,
} from "./telemetry.mjs";

const entryPath = fileURLToPath(import.meta.url);
const selfDir = dirname(entryPath);
const pkgDir = existsSync(join(selfDir, "package.json")) ? selfDir : resolve(selfDir, "..");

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

let telemetry = null;
let commandName = "help";
const startedAt = Date.now();
const onUncaught = (err) => {
  telemetry?.captureException(err, { cli_command: commandName, mechanism: "uncaughtException" });
};
const onUnhandled = (reason) => {
  telemetry?.captureException(reason, { cli_command: commandName, mechanism: "unhandledRejection" });
};
let span = null;

try {
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const manifest = loadManifest(pkgDir);
  const argv = process.argv.slice(2);
  let flagOrigin;
  try {
    flagOrigin = extractGlobalFlags(argv).origin;
  } catch {
    /* flag errors are reported by extractGlobalFlags below */
  }
  const { origin, cloudOrigin } = tryResolveCliOrigins(flagOrigin, manifest, pkg);
  telemetry = createCliTelemetry({
    scheme: manifest.scheme,
    bin: manifest.bin,
    version: pkg.version,
    cloudOrigin,
    env: process.env,
  });
  const savedUserId = readSavedSessionUserId(origin, manifest.scheme || manifest.bin, process.env);
  if (savedUserId && telemetry.enabled) {
    telemetry.identify(savedUserId);
  }
  if (telemetry.enabled) {
    process.on("uncaughtException", onUncaught);
    process.on("unhandledRejection", onUnhandled);
  }

  const flags = extractGlobalFlags(argv);
  commandName = flags.version
    ? "version"
    : flags.help || !flags.rest.length
      ? "help"
      : flags.rest.slice(0, 2).join(" ");
  const shouldTrackCommand =
    telemetry.enabled &&
    commandName !== "help" &&
    commandName !== "version" &&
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
    commands: {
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
            env: process.env,
          }),
      },
    },
  });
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
  const durationMs = Date.now() - startedAt;
  if (telemetry?.enabled) {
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
  if (telemetry?.enabled) {
    process.off("uncaughtException", onUncaught);
    process.off("unhandledRejection", onUnhandled);
    await telemetry.shutdown(800);
  }
}

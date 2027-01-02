#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractGlobalFlags, loadManifest, maybeSelfUpdate, runCli } from "@disposabl/kit/cli";
import { runAuthSetupCommand } from "./auth-setup.mjs";
import { runCanvasCommand } from "./canvas.mjs";
import { runNotificationsCommand } from "./notifications.mjs";
import { runPublishCommand } from "./publish.mjs";

const entryPath = fileURLToPath(import.meta.url);
const selfDir = dirname(entryPath);
const pkgDir = existsSync(join(selfDir, "package.json")) ? selfDir : resolve(selfDir, "..");
const argv = process.argv.slice(2);
const isBgUpdate =
  argv[0] === "--__disposabl-bg-update" && process.env.DISPOSABL_BG_UPDATE === "1";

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
  const flags = extractGlobalFlags(argv);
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
        usage: "publish [setup|status|preview|connect|sync|stage|upload-media|dry-run|submit|discard|action|comment|check]",
        summary: "Set up, stage, preview, dry-run, submit, and monitor App Store & Google Play releases",
        run: runPublishCommand,
      },
    },
  });
} catch (err) {
  if (isBgUpdate) process.exit(0);
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}

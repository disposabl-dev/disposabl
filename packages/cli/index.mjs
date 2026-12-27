#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { extractGlobalFlags, loadManifest, maybeSelfUpdate, runCli } from "@disposabl/kit/cli";
import { runAuthSetupCommand } from "./auth-setup.mjs";
import { runCanvasCommand } from "./canvas.mjs";
import { runNotificationsCommand } from "./notifications.mjs";

const entryPath = fileURLToPath(import.meta.url);
const selfDir = dirname(entryPath);
const pkgDir = existsSync(join(selfDir, "package.json")) ? selfDir : resolve(selfDir, "..");

const cliOptions = {
  passwordAuth: "email",
  commands: {
    auth: {
      usage: "auth [cmd]",
      summary: "Configure account-level & per-app Sign in with Apple / Google",
      run: ({ bin, tail, showHelp, callApi, output }) =>
        runAuthSetupCommand({ bin, tail, showHelp, callApi, output }),
    },
    canvas: {
      usage: "canvas [cmd]",
      summary: "Manage Disposabl's 10-device cloud Canvas and drive simulators",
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
      run: ({ bin, tail, showHelp, callApi, output }) =>
        runNotificationsCommand({ bin, tail, showHelp, callApi, output }),
    },
  },
};

try {
  const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
  const manifest = loadManifest(pkgDir);
  const argv = process.argv.slice(2);
  const flags = extractGlobalFlags(argv);
  if (!flags.version && !flags.help && flags.rest[0] !== "update" && flags.rest[0] !== "help") {
    const update = await maybeSelfUpdate({ pkg, pkgDir, entryPath, bin: manifest.bin, argv, flags });
    if (update.updated) process.exit(update.exitCode ?? 0);
  }
  await runCli({ manifest, pkg, pkgDir, entryPath, argv, ...cliOptions });
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}

#!/usr/bin/env node
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runCliMain } from "@disposabl/kit/cli";
import { runAuthSetupCommand } from "./auth-setup.mjs";
import { runCanvasCommand } from "./canvas.mjs";
import { runNotificationsCommand } from "./notifications.mjs";

const entryPath = fileURLToPath(import.meta.url);
const selfDir = dirname(entryPath);
const pkgDir = existsSync(join(selfDir, "package.json")) ? selfDir : resolve(selfDir, "..");

await runCliMain(join(pkgDir, "index.mjs"), {
  entryPath,
  passwordAuth: "email",
  commands: {
    auth: { usage: "auth [cmd]", summary: "Configure account-level & per-app Sign in with Apple / Google", run: runAuthSetupCommand },
    canvas: {
      usage: "canvas [cmd]",
      summary: "Manage Disposabl's 10-device cloud Canvas and drive simulators",
      run: ({ bin, tail, showHelp, callApi }) =>
        runCanvasCommand({ bin, tail, showHelp, callCanvasApi: (path, args, timeoutMs = 180_000) => callApi(path, "POST", args, timeoutMs) }),
    },
    notifications: { usage: "notifications [cmd]", summary: "Check status, connect providers, and enable app push notifications", run: runNotificationsCommand },
  },
});

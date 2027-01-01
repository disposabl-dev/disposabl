import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { openHttpUrl } from "@disposabl/kit/cli";

const CLOUD_START_FLAGS = new Set(["--open", "--json", "--ttl"]);
const LOCAL_SUBCOMMANDS = new Set(["open", "sync", "view", "interact", "comments"]);
const LOCAL_ONLY_FLAGS = new Set([
  "--app",
  "--dev-port",
  "--dev-url",
  "--fresh",
  "--rebuild",
  "--auto-mobile",
  "--connect",
  "--no-open",
  "--detach",
  "-d",
]);
const LOCAL_VALUE_FLAGS = new Set([
  "--app",
  "--dev-port",
  "--dev-url",
  "--port",
  "--route",
  "--body",
  "--selector",
  "--label",
  "--source",
  "--source-file",
  "--author",
  "--note",
  "--target",
  "--theme",
  "--orientation",
  "--session",
  "--steps",
  "--tool",
  "--state",
  "--x",
  "--y",
]);
const CANVAS_START_TIMEOUT_MS = 240_000;

const normalizeLocalArgs = (args) => {
  const out = [];
  for (const a of args) {
    const eq = a.indexOf("=");
    if (eq > 0 && LOCAL_VALUE_FLAGS.has(a.slice(0, eq))) {
      out.push(a.slice(0, eq), a.slice(eq + 1));
    } else {
      out.push(a);
    }
  }
  return out;
};

const CANVAS_HELP = (bin) => `Disposabl Canvas — local multi-platform studio & cloud mobile sandbox

Local board (inside any Disposabl app repo):
  ${bin} canvas [open] [--app <id>] [--dev-port <p>] [--port <p>] [--auto-mobile] [--no-open] [--detach]
                                                          Launch local Canvas board (add --detach/-d to return immediately)
  ${bin} canvas status --local [--app <id>] [--json]      Inspect local board, screens, frame paths, and open comments
  ${bin} canvas sync [--route <r>] [--target <t>] [--theme <m>] [--fresh] [--rebuild] [--connect] [--json]
                                                          Capture/refresh affected screens headlessly or via running board
  ${bin} canvas view [--route <r>] [--target <t>] [--theme <m>] [--live|--no-live] [--json]
                                                          Control the running Canvas board view in real time
  ${bin} canvas interact [--route <r>] [--target <t>] [--steps '<json>'] [--connect] [--json]
                                                          Drive & test a screen (clicks, fills, assertions, errors, screenshot)
  ${bin} canvas comments [add|edit|resolve|reopen|delete] Read, prompt, or manage Canvas comments
  ${bin} canvas stop --local [--app <id>] [--json]        Stop the local Canvas board for this worktree

Cloud mobile simulator sandbox:
  ${bin} canvas start [--ttl <sec>] [--open] [--json]     Start or resume your cloud mobile sandbox
  ${bin} canvas status [--json]                           Check sandbox & Canvas status (never boots)
  ${bin} canvas heartbeat [--ttl <sec>] [--json]          Extend active idle TTL
  ${bin} canvas stop [--port <port>] [--force] [--json]   Disconnect one tunnel or stop cloud sandbox
  ${bin} canvas url [--open]                              Print or open the live cloud Canvas URL

For direct local macOS simulator control from a \`disposabl-dev/disposabl\` checkout with the Canvas runtime installed, run \`nohup bun scripts/disposabl-canvas.ts serve --no-open </dev/null >/tmp/disposabl-canvas.log 2>&1 &\`.`;

export function findLocalKitCanvasEntry(cwd = process.cwd()) {
  let dir = resolve(cwd);
  while (true) {
    for (const candidate of [
      join(dir, "packages", "disposabl-kit", "canvas", "index.mjs"),
      join(dir, "node_modules", "@disposabl", "kit", "canvas", "index.mjs"),
    ]) {
      if (existsSync(candidate)) {
        try {
          return realpathSync(candidate);
        } catch {
          return candidate;
        }
      }
    }
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function localKitSupportsDetach(entry) {
  try {
    return readFileSync(entry, "utf8").includes("--detach");
  } catch {
    return true;
  }
}

function spawnLocalKitCanvas(entry, args, cwd) {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd,
      stdio: "inherit",
    });
    let sigtermSent = false;
    let sigintFallback = null;
    const sendSigtermOnce = () => {
      if (sigtermSent) return;
      sigtermSent = true;
      try {
        child.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    };
    // On terminal Ctrl+C / process-group SIGINT the child already receives SIGINT
    // directly; re-forwarding SIGINT would hit after its once("SIGINT") handler and
    // kill it before board.close() stops any detached `one dev` server.
    const onSigint = () => {
      if (!sigintFallback) {
        sigintFallback = setTimeout(sendSigtermOnce, 4000);
        sigintFallback.unref?.();
      }
    };
    const onSigterm = () => sendSigtermOnce();
    process.on("SIGINT", onSigint);
    process.on("SIGTERM", onSigterm);
    const cleanup = () => {
      if (sigintFallback) {
        clearTimeout(sigintFallback);
        sigintFallback = null;
      }
      process.off("SIGINT", onSigint);
      process.off("SIGTERM", onSigterm);
    };
    child.once("error", (err) => {
      cleanup();
      rejectPromise(err);
    });
    child.once("exit", (code, signal) => {
      cleanup();
      resolvePromise(signal ? 1 : (code ?? 0));
    });
  });
}

const parseFlag = (args, name, emptyWhenBare = false) => {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) {
      const n = args[i + 1];
      return n === undefined || n.startsWith("--") ? (emptyWhenBare ? "" : undefined) : n;
    }
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
};

const parsePortArg = (raw) => {
  if (raw === "" || !/^\d+$/.test(String(raw))) {
    throw new Error(`Invalid port "${raw}".`);
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid port "${raw}".`);
  }
  return port;
};

const parseTtlArg = (raw) => {
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!raw || !Number.isFinite(n) || n <= 0) {
    throw new Error(`Invalid --ttl value "${raw}".`);
  }
  return n;
};

const openInBrowser = (rawUrl) => {
  openHttpUrl(rawUrl);
};

const flagName = (arg) => {
  const eq = arg.indexOf("=");
  return eq >= 0 ? arg.slice(0, eq) : arg;
};

export const resolveCanvasSubcommand = (tail, { hasLocalKit = false } = {}) => {
  const first = tail[0];
  if (!first) return { sub: hasLocalKit ? "open" : "start", args: [] };
  if (LOCAL_SUBCOMMANDS.has(first)) return { sub: first, args: tail.slice(1) };
  if ((first === "stop" || first === "status") && tail.slice(1).includes("--local")) {
    return {
      sub: first === "stop" ? "local-stop" : "local-status",
      args: tail.slice(1).filter((a) => a !== "--local"),
    };
  }
  if (LOCAL_ONLY_FLAGS.has(flagName(first)) || (hasLocalKit && flagName(first) === "--port")) {
    return { sub: "open", args: tail };
  }
  if (CLOUD_START_FLAGS.has(first) || first.startsWith("--ttl=")) {
    return { sub: "start", args: tail };
  }
  return { sub: first, args: tail.slice(1) };
};

const assertNoExtraArgs = (bin, sub, args, valueFlags = [], boolFlags = []) => {
  const valSet = new Set(valueFlags);
  const boolSet = new Set(boolFlags);
  const seenVals = new Set();
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const eq = a.indexOf("=");
    const key = eq >= 0 ? a.slice(0, eq) : a;
    if (valSet.has(key)) {
      if (seenVals.has(key)) {
        throw new Error(`Duplicate option "${key}" for \`${bin} canvas ${sub}\`.`);
      }
      seenVals.add(key);
      if (eq < 0 && args[i + 1] !== undefined && !args[i + 1].startsWith("--")) i++;
      continue;
    }
    if (boolSet.has(a)) continue;
    throw new Error(
      `Unsupported argument "${a}" for \`${bin} canvas ${sub}\`. Run \`${bin} canvas --help\` for supported commands.`,
    );
  }
};

export async function runCanvasCommand({
  bin,
  tail,
  showHelp,
  callCanvasApi,
  cwd = process.cwd(),
  findLocalEntry = findLocalKitCanvasEntry,
  runLocalCanvas = spawnLocalKitCanvas,
}) {
  if (showHelp || tail[0] === "help" || tail[0] === "-h" || tail[0] === "--help") {
    return console.log(CANVAS_HELP(bin));
  }
  const asJson = tail.includes("--json");
  try {
    const localEntry = findLocalEntry(cwd);
    const { sub, args } = resolveCanvasSubcommand(tail, { hasLocalKit: Boolean(localEntry) });

    if (LOCAL_SUBCOMMANDS.has(sub) || sub === "local-stop" || sub === "local-status") {
      if (sub === "local-stop") {
        assertNoExtraArgs(bin, "stop --local", args, ["--app"], ["--json"]);
      } else if (sub === "local-status") {
        assertNoExtraArgs(bin, "status --local", args, ["--app"], ["--json"]);
      }
      if (!localEntry) {
        throw new Error(
          `Local Disposabl Canvas requires \`@disposabl/kit\` in this repository. Run inside a Disposabl app checkout after \`bun install\`, or run \`${bin} canvas start\` to manage the cloud mobile sandbox.`,
        );
      }
      const mappedSub =
        sub === "local-stop" ? "stop" : sub === "local-status" ? "status" : sub;
      const forwardArgs = [mappedSub, ...normalizeLocalArgs(args)];
      if (
        mappedSub === "open" &&
        (forwardArgs.includes("--detach") || forwardArgs.includes("-d")) &&
        !localKitSupportsDetach(localEntry)
      ) {
        throw new Error(
          `Installed \`@disposabl/kit\` in this repository does not support \`--detach\` yet. Upgrade \`@disposabl/kit\` or launch detached with \`nohup ${bin} canvas open --no-open </dev/null >/tmp/canvas.log 2>&1 &\`.`,
        );
      }
      const exitCode = await runLocalCanvas(localEntry, forwardArgs, cwd);
      if (exitCode !== 0) process.exitCode = exitCode;
      return;
    }

    if (sub === "start" || sub === "url") {
      assertNoExtraArgs(bin, sub, args, ["--ttl"], ["--open", "--json"]);
      const ttlSeconds = parseTtlArg(parseFlag(args, "--ttl", true));
      const session = await callCanvasApi(
        "canvas/start",
        ttlSeconds !== undefined ? { ttlSeconds } : {},
        CANVAS_START_TIMEOUT_MS,
      );
      const openUrl = session.browserUrl || session.canvasUrl;
      if (args.includes("--open") && openUrl) openInBrowser(openUrl);
      return console.log(
        asJson
          ? JSON.stringify(session, null, 2)
          : sub === "url"
            ? openUrl
            : `Disposabl Canvas ready (${session.provider} · ${session.sandboxId})\n  URL: ${openUrl}`,
      );
    }

    if (sub === "status") {
      assertNoExtraArgs(bin, sub, args, [], ["--json"]);
      const st = await callCanvasApi("canvas/status", {}, 30_000);
      if (asJson) return console.log(JSON.stringify(st, null, 2));
      console.log(
        `Disposabl Canvas (${st.provider}${st.sandboxId ? ` · ${st.sandboxId}` : ""}) — ${st.state}\n  Canvas: ${st.canvasReady ? "ready" : "not running"} · Agent: ${st.activeAgent ? "active" : "idle"} · Tunnels: ${st.tunnels.length ? st.tunnels.join(", ") : "none"}`,
      );
      for (const it of st.slots || []) {
        console.log(
          `  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel ?? "Blank Home").padEnd(16)}${it.posture ? ` [${it.posture}]` : ""}`,
        );
      }
      return;
    }

    if (sub === "heartbeat") {
      assertNoExtraArgs(bin, sub, args, ["--ttl"], ["--json"]);
      const ttlSeconds = parseTtlArg(parseFlag(args, "--ttl", true));
      const res = await callCanvasApi(
        "canvas/heartbeat",
        ttlSeconds !== undefined ? { ttlSeconds } : {},
        30_000,
      );
      if (!res.ok) process.exitCode = 1;
      if (asJson) return console.log(JSON.stringify(res, null, 2));
      if (!res.ok) return console.error("No running Canvas sandbox to extend.");
      return console.log(`Disposabl Canvas TTL extended (${res.ttlSeconds}s).`);
    }

    if (sub === "stop") {
      assertNoExtraArgs(bin, sub, args, ["--port"], ["--force", "--keep-slots", "--json"]);
      const portFlag = parseFlag(args, "--port", true);
      const payload =
        portFlag !== undefined
          ? { port: parsePortArg(portFlag), keepSlots: args.includes("--keep-slots") }
          : { force: args.includes("--force") };
      const res = await callCanvasApi("canvas/stop", payload, 60_000);
      if (!res.ok) process.exitCode = 1;
      if (asJson) return console.log(JSON.stringify(res, null, 2));
      if (!res.ok) return console.error(res.reason || "Failed to stop Disposabl Canvas.");
      if (portFlag !== undefined) {
        return console.log(
          res.reason === "already_stopped" || res.reason === "not_running"
            ? `Sandbox is already stopped (no active tunnel on :${payload.port}).`
            : res.disconnected
              ? `Disconnected tunnel on :${payload.port}.`
              : `No active tunnel on :${payload.port}.`,
        );
      }
      return console.log(
        res.stopped
          ? "Disposabl Canvas sandbox stopped (compute billing paused)."
          : "Disposabl Canvas sandbox was already stopped.",
      );
    }

    throw new Error(
      `Unsupported \`${bin} canvas\` subcommand or option "${tail[0]}". Legacy CLI simulator/tunnel commands were removed; use \`${bin} canvas [open|status --local|sync|view|interact|comments|stop --local]\` for the local board, \`${bin} canvas start|status|heartbeat|stop\` for the cloud sandbox, or run \`nohup bun scripts/disposabl-canvas.ts serve --no-open </dev/null >/tmp/disposabl-canvas.log 2>&1 &\` from a \`disposabl-dev/disposabl\` checkout with the Canvas runtime installed on macOS.`,
    );
  } catch (err) {
    if (asJson) {
      process.exitCode = 1;
      console.log(
        JSON.stringify({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return;
    }
    throw err;
  }
}

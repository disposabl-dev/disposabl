import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const HOP_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
  "content-encoding",
  "accept-encoding",
]);

function sessionFilePath() {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "disposabl", "devices-session.json");
}

function readSavedSession(apiOrigin) {
  const file = sessionFilePath();
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.apiOrigin !== apiOrigin || !parsed?.hostOrigin || !parsed?.cookie) return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSavedSession(session) {
  const file = sessionFilePath();
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(session, null, 2) + "\n", { mode: 0o600 });
}

function clearSavedSession() {
  const file = sessionFilePath();
  try {
    rmSync(file, { force: true });
  } catch {
    // ignore
  }
}

function openBrowserUrl(url) {
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.unref();
  } catch {
    // ignore if headless
  }
}

async function isLocalPortListening(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1200) });
    return res.status < 500;
  } catch {
    return false;
  }
}

async function exchangeBoatCookie(canvasUrl) {
  const u = new URL(canvasUrl);
  const res = await fetch(canvasUrl, {
    method: "GET",
    redirect: "manual",
    signal: AbortSignal.timeout(15_000),
  });
  const setCookies =
    typeof res.headers.getSetCookie === "function"
      ? res.headers.getSetCookie()
      : res.headers.get("set-cookie")
        ? [res.headers.get("set-cookie")]
        : [];
  const authCookie = setCookies
    .map((c) => c.split(";")[0].trim())
    .find((pair) => pair.startsWith("_port_auth="));
  if (!authCookie) {
    throw new Error(`Could not authenticate with Boat Canvas URL (HTTP ${res.status}).`);
  }
  return {
    hostOrigin: u.origin,
    query: u.search,
    cookie: authCookie,
  };
}

async function startBackendSession(callDevicesApi, apiOrigin, ttlSeconds) {
  const args = ttlSeconds ? { ttlSeconds } : {};
  const data = await callDevicesApi("devices/start", args, 180_000);
  const auth = await exchangeBoatCookie(data.canvasUrl);
  const session = {
    apiOrigin,
    sandboxId: data.sandboxId,
    snapshot: data.snapshot,
    canvasUrl: data.canvasUrl,
    hostOrigin: auth.hostOrigin,
    query: auth.query,
    cookie: auth.cookie,
    updatedAt: Date.now(),
  };
  writeSavedSession(session);
  return session;
}

async function ensureCanvasSession(callDevicesApi, apiOrigin, forceRefresh = false, ttlSeconds) {
  if (!forceRefresh) {
    const saved = readSavedSession(apiOrigin);
    if (saved) return saved;
  }
  return startBackendSession(callDevicesApi, apiOrigin, ttlSeconds);
}

async function canvasRequest(callDevicesApi, apiOrigin, pathname, init = {}) {
  let session = await ensureCanvasSession(callDevicesApi, apiOrigin, false);
  const doFetch = async (sess) => {
    const res = await fetch(`${sess.hostOrigin}${pathname}`, {
      ...init,
      redirect: "manual",
      headers: {
        Cookie: sess.cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(120_000),
    });
    return res;
  };

  let res;
  try {
    res = await doFetch(session);
    if (res.status === 302 || res.status === 401 || res.status === 403 || res.status >= 502) {
      session = await ensureCanvasSession(callDevicesApi, apiOrigin, true);
      res = await doFetch(session);
    }
  } catch {
    session = await ensureCanvasSession(callDevicesApi, apiOrigin, true);
    res = await doFetch(session);
  }

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body?.error || `Canvas request ${pathname} failed (HTTP ${res.status}).`);
  }
  return { session, body };
}

function getFlag(args, name) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
}

function connectReverseTunnel({ session, localPort, remotePort, onStatus }) {
  let closedByUser = false;
  let activeWs = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let attempt = 0;

  let resolveFirstReady;
  let rejectFirstReady;
  let firstReadySettled = false;
  const ready = new Promise((res, rej) => {
    resolveFirstReady = res;
    rejectFirstReady = rej;
  });

  const buildWsUrl = (sess) => {
    const wsOrigin = sess.hostOrigin.replace(/^http/, "ws");
    const extra = sess.query ? `&${sess.query.replace(/^\?/, "")}` : "";
    return `${wsOrigin}/tunnel?port=${remotePort}${extra}`;
  };

  const openSocket = (sess) => {
    if (closedByUser) return;
    const ws = new WebSocket(buildWsUrl(sess));
    activeWs = ws;

    ws.addEventListener("open", () => {
      attempt = 0;
      clearInterval(pingTimer);
      pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: "ping" }));
        }
      }, 25_000);
    });

    ws.addEventListener("message", async (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.type === "ready") {
        if (!firstReadySettled) {
          firstReadySettled = true;
          resolveFirstReady(msg.port);
        }
        onStatus?.(`Tunnel live: localhost:${localPort} -> Boat :${msg.port}`);
        return;
      }
      if (msg.type === "error") {
        const err = new Error(msg.message || "Tunnel error");
        if (!firstReadySettled) {
          firstReadySettled = true;
          rejectFirstReady(err);
        } else {
          onStatus?.(`Tunnel error: ${err.message}`);
        }
        return;
      }
      if (msg.type === "req" && typeof msg.id === "string") {
        try {
          const reqHeaders = {};
          for (const [k, v] of Object.entries(msg.headers || {})) {
            if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === "string") reqHeaders[k] = v;
          }
          const bodyBuf = msg.bodyBase64 ? Buffer.from(msg.bodyBase64, "base64") : undefined;
          const localRes = await fetch(`http://127.0.0.1:${localPort}${msg.path}`, {
            method: msg.method || "GET",
            headers: reqHeaders,
            body: bodyBuf && msg.method !== "GET" && msg.method !== "HEAD" ? bodyBuf : undefined,
            redirect: "manual",
            signal: AbortSignal.timeout(35_000),
          });
          const resHeaders = {};
          localRes.headers.forEach((v, k) => {
            if (!HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v;
          });
          const resBuf = Buffer.from(await localRes.arrayBuffer());
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "res",
                id: msg.id,
                status: localRes.status,
                headers: resHeaders,
                bodyBase64: resBuf.toString("base64"),
              }),
            );
          }
        } catch (err) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(
              JSON.stringify({
                type: "res",
                id: msg.id,
                status: 502,
                headers: { "content-type": "text/plain; charset=utf-8" },
                bodyBase64: Buffer.from(
                  `Local dev server on http://127.0.0.1:${localPort} unreachable: ${err instanceof Error ? err.message : String(err)}`,
                  "utf8",
                ).toString("base64"),
              }),
            );
          }
        }
      }
    });

    ws.addEventListener("close", () => {
      clearInterval(pingTimer);
      if (closedByUser) return;
      if (!firstReadySettled) {
        firstReadySettled = true;
        rejectFirstReady(new Error("Reverse tunnel closed before becoming ready."));
        return;
      }
      const delay = Math.min(5000, 1000 * 2 ** Math.min(attempt++, 3));
      onStatus?.(`Tunnel disconnected — reconnecting in ${Math.round(delay / 1000)}s...`);
      reconnectTimer = setTimeout(() => openSocket(sess), delay);
    });

    ws.addEventListener("error", () => {
      // close handler handles retry/rejection
    });
  };

  openSocket(session);

  return {
    ready,
    close() {
      closedByUser = true;
      clearInterval(pingTimer);
      clearTimeout(reconnectTimer);
      try {
        activeWs?.close();
      } catch {
        // ignore
      }
    },
  };
}

export function formatDevicesHelp(bin) {
  return [
    `Usage: ${bin} devices [command] [options]`,
    "",
    "Connect your local app & coding agents to Disposabl's 10-device Peach Canvas in Boat",
    "(4 iOS + 4 Android + 2 foldable iPhone Duos — no Xcode, Android Studio, or Peach install needed).",
    "",
    "Commands:",
    `  ${bin} devices [start] [--port 3100] [--app-name <name>] [--slots all|...] [--no-open] [--no-tunnel]`,
    "      Start/resume your 10-device Boat Canvas, tunnel your local One dev server, and open the Canvas.",
    `  ${bin} devices status [--json]`,
    "      Show all 10 devices (iOS, Android, foldable Duos), loaded apps, and active tunnels.",
    `  ${bin} devices load <port|url> [--slots all|ios|android|duo|id1,id2] [--app-name <name>]`,
    "      Load a tunneled local port or URL onto all 10 devices or a subset.",
    `  ${bin} devices clear [--slots all|ios|android|duo|id1,id2]`,
    "      Reset simulators back to blank OS Home Screens.",
    `  ${bin} devices capture [--dir /tmp/disposabl-shots] [--slots ...] [--fresh]`,
    "      Capture screenshots from Boat and download all PNGs to your local disk.",
    `  ${bin} devices describe <slotId>`,
    "      Print the live UI accessibility tree for a device (auto-wakes standby slots).",
    `  ${bin} devices do <slotId> <tap|tap-text|swipe|type|key> [args...]`,
    "      Drive live touch/text/key interactions on a Boat simulator.",
    `  ${bin} devices posture <slotId> <closed|book|open|laptop|tent>`,
    "      Fold or unfold an iPhone Duo simulator live.",
    `  ${bin} devices errors [--slots ...]`,
    "      Read captured runtime/console errors across all 10 devices.",
    `  ${bin} devices url [--open]`,
    "      Print (or open in browser) your private 10-device Canvas URL.",
    `  ${bin} devices stop`,
    "      Stop and snapshot your Boat sandbox to pause compute billing.",
    "",
    "Slot IDs:",
    "  iOS:     ios-17-pro, ios-16, ios-se, ios-ipad-11",
    "  Android: and-pixel-10, and-pixel-8-3btn, and-s24, and-s24-ultra",
    "  Duo:     ios-duo-closed, ios-duo-book",
  ].join("\n");
}

export async function runDevicesCommand({ bin, tail, showHelp, apiOrigin, callDevicesApi }) {
  if (showHelp) {
    console.log(formatDevicesHelp(bin));
    return;
  }

  const sub = !tail.length || tail[0].startsWith("-") ? "start" : tail[0];
  const rest = sub === "start" && tail[0] !== "start" ? tail : tail.slice(1);

  if (sub === "start") {
    const portArg = getFlag(rest, "--port");
    const remotePortArg = getFlag(rest, "--remote-port");
    const appName = getFlag(rest, "--app-name");
    const slots = getFlag(rest, "--slots") || "all";
    const ttlArg = getFlag(rest, "--ttl");
    const ttlSeconds = ttlArg ? Number(ttlArg) : undefined;
    const noOpen = rest.includes("--no-open");
    const noTunnel = rest.includes("--no-tunnel");

    console.error("Starting 10-device Boat Peach Canvas (4 iOS + 4 Android + 2 Foldable Duos)...");
    const session = await startBackendSession(callDevicesApi, apiOrigin, ttlSeconds);

    let localPort = portArg ? Number(portArg) : undefined;
    if (!noTunnel && !localPort && (await isLocalPortListening(3100))) {
      localPort = 3100;
    }
    const remotePort = remotePortArg ? Number(remotePortArg) : localPort;

    if (!noOpen) openBrowserUrl(session.canvasUrl);

    if (noTunnel || !localPort) {
      console.log(`Canvas URL: ${session.canvasUrl}`);
      console.log(`Sandbox:    ${session.sandboxId} (${session.snapshot})`);
      console.log("");
      console.log("No local dev server detected on :3100 — simulators are ready on blank Home Screens.");
      console.log(`Start your local app (\`one dev --port 3100\`), then run \`${bin} devices --port 3100\` to tunnel it live.`);
      return;
    }

    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) {
      throw new Error(`Invalid --port "${portArg}".`);
    }
    if (!Number.isInteger(remotePort) || remotePort < 3000 || remotePort > 9999) {
      throw new Error(`Invalid --remote-port "${remotePort}". Choose 3000-9999.`);
    }

    const tunnel = connectReverseTunnel({
      session,
      localPort,
      remotePort,
      onStatus: (line) => console.error(`[devices] ${line}`),
    });

    await Promise.race([
      tunnel.ready,
      new Promise((_, rej) => setTimeout(() => rej(new Error("Timed out waiting for reverse tunnel.")), 20_000)),
    ]);

    const localUp = await isLocalPortListening(localPort);
    if (localUp) {
      console.error(`[devices] Loading local :${localPort} onto Boat simulators (${slots})...`);
      await canvasRequest(callDevicesApi, apiOrigin, "/api/load", {
        method: "POST",
        body: JSON.stringify({ target: String(remotePort), slots, appName }),
      });
    } else {
      console.error(`[devices] Waiting for local dev server on http://127.0.0.1:${localPort} — run \`${bin} devices load ${remotePort}\` once it is up.`);
    }

    console.log("");
    console.log(`Disposabl 10-Device Canvas is live!`);
    console.log(`  Canvas UI:  ${session.canvasUrl}`);
    console.log(`  Tunnel:     http://127.0.0.1:${localPort}  -->  Boat :${remotePort}`);
    console.log(`  Sandbox:    ${session.sandboxId} (${session.snapshot})`);
    console.log("");
    console.log("Local agent verification commands (run in another terminal):");
    console.log(`  ${bin} devices status`);
    console.log(`  ${bin} devices errors`);
    console.log(`  ${bin} devices capture --dir /tmp/disposabl-shots`);
    console.log(`  ${bin} devices describe ios-17-pro`);
    console.log(`  ${bin} devices do ios-17-pro tap-text "Start"`);
    console.log(`  ${bin} devices posture ios-duo-closed open`);
    console.log("");
    console.log("Press Ctrl+C to disconnect the tunnel (sandbox auto-sleeps when idle).");

    const hbTimer = setInterval(() => {
      void callDevicesApi("devices/heartbeat", ttlSeconds ? { ttlSeconds } : {}, 30_000).catch(() => {});
    }, 300_000);

    await new Promise((resolveDone) => {
      const cleanup = () => {
        clearInterval(hbTimer);
        tunnel.close();
        resolveDone();
      };
      process.once("SIGINT", cleanup);
      process.once("SIGTERM", cleanup);
    });
    return;
  }

  if (sub === "url") {
    const session = await ensureCanvasSession(callDevicesApi, apiOrigin, false);
    if (rest.includes("--open")) openBrowserUrl(session.canvasUrl);
    console.log(session.canvasUrl);
    return;
  }

  if (sub === "stop") {
    const result = await callDevicesApi("devices/stop", {}, 60_000);
    clearSavedSession();
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  if (sub === "status") {
    const { session, body } = await canvasRequest(callDevicesApi, apiOrigin, "/health");
    if (rest.includes("--json")) {
      console.log(JSON.stringify({ ...body, canvasUrl: session.canvasUrl, sandboxId: session.sandboxId }, null, 2));
      return;
    }
    const tunnelsStr = Array.isArray(body.tunnels) && body.tunnels.length ? ` · tunnels: ${body.tunnels.join(",")}` : "";
    console.log(`Disposabl Boat Canvas (${session.sandboxId}${tunnelsStr})`);
    console.log(`  URL: ${session.canvasUrl}`);
    for (const it of body.items || []) {
      const app = it.appLabel || "Blank Home";
      const pos = it.posture ? ` [${it.posture}]` : "";
      console.log(`  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${app.padEnd(16)} ${it.simId || "-"}${pos}`);
    }
    return;
  }

  if (sub === "load") {
    const target = rest[0];
    if (!target || target.startsWith("--")) {
      throw new Error(`Usage: ${bin} devices load <port|url> [--slots all|ios|android|duo|id1,id2] [--app-name <name>]`);
    }
    const slots = getFlag(rest.slice(1), "--slots") || "all";
    const appName = getFlag(rest.slice(1), "--app-name");
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/load", {
      method: "POST",
      body: JSON.stringify({ target, slots, appName }),
    });
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  if (sub === "clear") {
    const slots = getFlag(rest, "--slots") || "all";
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/clear", {
      method: "POST",
      body: JSON.stringify({ slots }),
    });
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  if (sub === "posture") {
    const [slotId, posture] = rest;
    if (!slotId || !posture) {
      throw new Error(`Usage: ${bin} devices posture <slotId> <closed|book|open|laptop|tent>`);
    }
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/posture", {
      method: "POST",
      body: JSON.stringify({ id: slotId, posture }),
    });
    console.log(JSON.stringify(body, null, 2));
    return;
  }

  if (sub === "describe") {
    const slotId = rest[0];
    if (!slotId) throw new Error(`Usage: ${bin} devices describe <slotId>`);
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, `/api/describe?id=${encodeURIComponent(slotId)}`);
    console.log(body.output || "");
    return;
  }

  if (sub === "do") {
    const [slotId, ...actionArgs] = rest;
    if (!slotId || actionArgs.length === 0) {
      throw new Error(`Usage: ${bin} devices do <slotId> <tap|tap-text|swipe|type|key> [args...]`);
    }
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/do", {
      method: "POST",
      body: JSON.stringify({ id: slotId, args: actionArgs }),
    });
    if (body.output?.trim()) console.log(body.output.trim());
    return;
  }

  if (sub === "errors") {
    const slots = getFlag(rest, "--slots") || "all";
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, `/api/errors?slots=${encodeURIComponent(slots)}`);
    for (const r of body.results || []) {
      console.log(`=== ${r.id} ===\n${(r.errors || "").trim()}`);
    }
    return;
  }

  if (sub === "capture") {
    const outDir = resolve(getFlag(rest, "--dir") || "/tmp/disposabl-shots");
    const slots = getFlag(rest, "--slots") || "all";
    const fresh = rest.includes("--fresh");
    mkdirSync(outDir, { recursive: true });
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/capture", {
      method: "POST",
      body: JSON.stringify({ slots, fresh, includeData: true }),
    });
    for (const f of body.files || []) {
      if (!f.dataBase64) continue;
      const localPath = join(outDir, `${f.id}.png`);
      const bytes = Buffer.from(f.dataBase64, "base64");
      writeFileSync(localPath, bytes);
      console.log(`${f.id}\t${localPath}\t(${Math.round(bytes.byteLength / 1024)} KB)`);
    }
    return;
  }

  throw new Error(`Unknown devices subcommand "${sub}". Run \`${bin} devices --help\`.`);
}

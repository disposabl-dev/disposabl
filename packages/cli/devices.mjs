import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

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

function tunnelsFilePath() {
  const base = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, "disposabl", "devices-tunnels.json");
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function writeJsonAtomic(file, data) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

function readAllTrackedTunnels() {
  const file = tunnelsFilePath();
  if (!existsSync(file)) return [];
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const alive = parsed.filter(
      (entry) =>
        entry &&
        typeof entry === "object" &&
        Number.isInteger(entry.pid) &&
        Number.isInteger(entry.remotePort) &&
        isPidAlive(entry.pid),
    );
    if (alive.length !== parsed.length) {
      try {
        writeJsonAtomic(file, alive);
      } catch {
        // ignore prune write errors
      }
    }
    return alive;
  } catch {
    return [];
  }
}

function readTrackedTunnels(apiOrigin) {
  const all = readAllTrackedTunnels();
  return apiOrigin ? all.filter((entry) => entry.apiOrigin === apiOrigin) : all;
}

function registerTrackedTunnel(entry) {
  const file = tunnelsFilePath();
  const next = readAllTrackedTunnels().filter((item) => item.pid !== entry.pid);
  next.push(entry);
  try {
    writeJsonAtomic(file, next);
  } catch {
    // ignore registry write failures
  }
}

function unregisterTrackedTunnel(pid) {
  const file = tunnelsFilePath();
  if (!existsSync(file)) return;
  const all = readAllTrackedTunnels();
  const next = all.filter((item) => item.pid !== pid);
  if (next.length === all.length) return;
  try {
    writeJsonAtomic(file, next);
  } catch {
    // ignore registry write failures
  }
}

function signalLocalTunnel(entry) {
  if (!entry || !isPidAlive(entry.pid)) return false;
  try {
    process.kill(entry.pid, "SIGTERM");
    return true;
  } catch {
    return false;
  }
}

function canonicalPath(p) {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

function cwdMatchesTunnel(entryCwd, currentCwd) {
  if (!entryCwd || !currentCwd) return false;
  const a = canonicalPath(entryCwd);
  const b = canonicalPath(currentCwd);
  return a === b || b.startsWith(a + sep) || a.startsWith(b + sep);
}

function matchesTargetPort(target, port) {
  if (!target) return false;
  if (String(target) === String(port)) return true;
  try {
    const u = new URL(String(target));
    return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && Number(u.port) === port;
  } catch {
    return false;
  }
}

async function savedCanvasFetch(session, pathname, init = {}, timeoutMs = 15_000) {
  if (!session?.hostOrigin || !session?.cookie) return null;
  try {
    const res = await fetch(`${session.hostOrigin}${pathname}`, {
      ...init,
      redirect: "manual",
      headers: {
        Cookie: session.cookie,
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers || {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) return null;
    return await res.json().catch(() => null);
  } catch {
    return null;
  }
}

async function waitForTunnelDisconnected(session, port, timeoutMs = 3000) {
  if (!session) return null;
  const deadline = Date.now() + timeoutMs;
  let lastTunnels = null;
  while (Date.now() < deadline) {
    const health = await savedCanvasFetch(session, "/health", {}, 4000);
    if (!health || !Array.isArray(health.tunnels)) return lastTunnels;
    lastTunnels = health.tunnels.filter((p) => Number.isInteger(p));
    if (!lastTunnels.includes(port)) return lastTunnels;
    await new Promise((r) => setTimeout(r, 150));
  }
  return lastTunnels;
}

async function disconnectTunnelPort({ session, apiOrigin, port, clearSlots, healthBody }) {
  const tracked = readTrackedTunnels(apiOrigin);
  const localMatches = tracked.filter((t) => t.remotePort === port || t.localPort === port);
  const remotePort = localMatches[0]?.remotePort ?? port;

  let remoteStopped = false;
  let clearedSlots = [];
  let remainingTunnels = null;

  if (session) {
    const res = await savedCanvasFetch(
      session,
      "/api/tunnel/stop",
      {
        method: "POST",
        body: JSON.stringify({ port: remotePort, clearSlots }),
      },
      30_000,
    );
    if (res?.ok === true) {
      remoteStopped = Boolean(res.disconnected);
      if (Array.isArray(res.clearedSlots)) clearedSlots = res.clearedSlots;
      if (Array.isArray(res.tunnels)) remainingTunnels = res.tunnels.filter((p) => Number.isInteger(p));
    }
  }

  let signaledLocal = false;
  for (const entry of localMatches) {
    if (signalLocalTunnel(entry)) signaledLocal = true;
    unregisterTrackedTunnel(entry.pid);
  }

  if (session && (signaledLocal || remoteStopped)) {
    const observed = await waitForTunnelDisconnected(session, remotePort, 3000);
    if (observed) remainingTunnels = observed;
  }

  // Fallback slot clear for older Boat Canvas snapshots without /api/tunnel/stop
  if (session && clearSlots && clearedSlots.length === 0 && (signaledLocal || remoteStopped)) {
    const latestHealth = healthBody || (await savedCanvasFetch(session, "/health", {}, 5000));
    const slotIds = (latestHealth?.items || [])
      .filter((it) => matchesTargetPort(it.appTarget, remotePort))
      .map((it) => it.id);
    if (slotIds.length > 0) {
      const clearRes = await savedCanvasFetch(
        session,
        "/api/clear",
        {
          method: "POST",
          body: JSON.stringify({ slots: slotIds }),
        },
        30_000,
      );
      if (clearRes?.ok) clearedSlots = slotIds;
    }
  }

  const localRemaining = readTrackedTunnels(apiOrigin).map((t) => t.remotePort);
  const mergedRemaining = [...new Set([...(remainingTunnels ?? []), ...localRemaining])].filter((p) => p !== remotePort);

  return {
    port: remotePort,
    disconnected: remoteStopped || signaledLocal,
    clearedSlots,
    remainingTunnels: mergedRemaining,
  };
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

function connectReverseTunnel({ session, localPort, remotePort, onStatus, onStopped }) {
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
      if (msg.type === "stopped") {
        closedByUser = true;
        clearInterval(pingTimer);
        clearTimeout(reconnectTimer);
        onStatus?.(msg.reason || `Tunnel for port ${remotePort} stopped.`);
        try {
          ws.close(1000, "stopped");
        } catch {
          // ignore
        }
        onStopped?.(msg.reason);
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
    `  ${bin} devices stop [--port <port>] [--keep-slots] [--force]`,
    "      Disconnect this app's tunnel (or --port) without affecting other apps; stops & snapshots the Boat sandbox only when no other tunnels or cloud agents are active (pass --force to stop the sandbox for all apps).",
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

    let cleanupStarted = false;
    let resolveTunnelDone = null;
    const tunnelDone = new Promise((resolveDone) => {
      resolveTunnelDone = resolveDone;
    });
    let hbTimer = null;
    let tunnel = null;
    const cleanup = () => {
      if (cleanupStarted) return;
      cleanupStarted = true;
      if (hbTimer) clearInterval(hbTimer);
      tunnel?.close();
      unregisterTrackedTunnel(process.pid);
      resolveTunnelDone?.();
    };

    tunnel = connectReverseTunnel({
      session,
      localPort,
      remotePort,
      onStatus: (line) => console.error(`[devices] ${line}`),
      onStopped: () => cleanup(),
    });

    await Promise.race([
      tunnel.ready,
      new Promise((_, rej) => setTimeout(() => rej(new Error("Timed out waiting for reverse tunnel.")), 20_000)),
    ]);

    registerTrackedTunnel({
      pid: process.pid,
      apiOrigin,
      localPort,
      remotePort,
      cwd: process.cwd(),
      appName: appName || null,
      slots,
      startedAt: Date.now(),
    });
    process.once("exit", () => unregisterTrackedTunnel(process.pid));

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
    console.log(`Press Ctrl+C or run \`${bin} devices stop --port ${remotePort}\` to disconnect only this app's tunnel.`);

    hbTimer = setInterval(() => {
      void callDevicesApi("devices/heartbeat", ttlSeconds ? { ttlSeconds } : {}, 30_000).catch(() => {});
    }, 300_000);

    process.once("SIGINT", cleanup);
    process.once("SIGTERM", cleanup);
    await tunnelDone;
    return;
  }

  if (sub === "url") {
    const session = await ensureCanvasSession(callDevicesApi, apiOrigin, false);
    if (rest.includes("--open")) openBrowserUrl(session.canvasUrl);
    console.log(session.canvasUrl);
    return;
  }

  if (sub === "stop") {
    const force = rest.includes("--force") || rest.includes("--all") || rest.includes("-f");
    const keepSlots = rest.includes("--keep-slots");
    const portFlag = getFlag(rest, "--port");
    const positionalPort = !portFlag && rest[0] && /^\d+$/.test(rest[0]) ? rest[0] : undefined;
    const rawPort = portFlag ?? positionalPort;

    if (rawPort && force) {
      throw new Error(`Cannot combine --port with --force. Use \`${bin} devices stop --port ${rawPort}\` to disconnect one app, or \`${bin} devices stop --force\` to stop the shared Boat sandbox.`);
    }

    const session = readSavedSession(apiOrigin);

    if (rawPort) {
      const port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid port "${rawPort}".`);
      }
      const healthBody = session ? await savedCanvasFetch(session, "/health", {}, 5000) : null;
      const out = await disconnectTunnelPort({
        session,
        apiOrigin,
        port,
        clearSlots: !keepSlots,
        healthBody,
      });
      console.log(
        JSON.stringify(
          {
            ok: true,
            stoppedSandbox: false,
            ...out,
          },
          null,
          2,
        ),
      );
      if (out.remainingTunnels.length > 0) {
        console.error(
          `[devices] Kept shared Boat sandbox running for active tunnel(s): ${out.remainingTunnels.join(", ")}.`,
        );
      } else if (out.disconnected) {
        console.error(
          `[devices] Disconnected tunnel :${out.port}. Run \`${bin} devices stop\` to snapshot and pause the Boat sandbox.`,
        );
      } else {
        console.error(`[devices] No active tunnel found on port ${out.port}.`);
      }
      return;
    }

    if (force) {
      for (const entry of readTrackedTunnels(apiOrigin)) {
        signalLocalTunnel(entry);
        unregisterTrackedTunnel(entry.pid);
      }
      const result = await callDevicesApi("devices/stop", { force: true }, 60_000);
      clearSavedSession();
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    const healthBody = session ? await savedCanvasFetch(session, "/health", {}, 5000) : null;
    const remoteTunnels = Array.isArray(healthBody?.tunnels)
      ? healthBody.tunnels.filter((p) => Number.isInteger(p))
      : [];
    const tracked = readTrackedTunnels(apiOrigin);
    const activePorts = [...new Set([...remoteTunnels, ...tracked.map((t) => t.remotePort)])];

    if (activePorts.length > 0) {
      const cwd = process.cwd();
      const matchingLocal = tracked.filter(
        (t) => cwdMatchesTunnel(t.cwd, cwd) && activePorts.includes(t.remotePort),
      );

      if (matchingLocal.length === 1) {
        const mine = matchingLocal[0];
        const out = await disconnectTunnelPort({
          session,
          apiOrigin,
          port: mine.remotePort,
          clearSlots: !keepSlots,
          healthBody,
        });

        if (out.remainingTunnels.length > 0) {
          console.log(
            JSON.stringify(
              {
                ok: true,
                stopped: false,
                stoppedSandbox: false,
                keptSandboxRunning: true,
                ...out,
              },
              null,
              2,
            ),
          );
          console.error(
            `[devices] Disconnected only this app's tunnel (:${out.port}). Kept shared Boat sandbox running because other tunnel(s) are still active: ${out.remainingTunnels.join(", ")}.`,
          );
          return;
        }

        const result = await callDevicesApi("devices/stop", {}, 60_000);
        if (result?.ok === false) {
          console.log(JSON.stringify({ ...result, disconnectedPort: out.port, clearedSlots: out.clearedSlots }, null, 2));
          throw new Error(
            result.reason ||
              `Disconnected tunnel :${out.port}, but kept shared Boat sandbox running because another workload is still active.`,
          );
        }
        clearSavedSession();
        console.log(JSON.stringify({ ...result, disconnectedPort: out.port, clearedSlots: out.clearedSlots }, null, 2));
        return;
      }

      const details = activePorts
        .map((p) => {
          const entry = tracked.find((t) => t.remotePort === p);
          return entry ? `${p} (${entry.appName || entry.cwd})` : String(p);
        })
        .join(", ");
      throw new Error(
        `Refusing to stop shared Boat sandbox while active tunnel(s) are connected: ${details}.\n` +
          `Disconnect one app with \`${bin} devices stop --port <port>\`, or pass \`--force\` to stop the Boat sandbox for all apps.`,
      );
    }

    const result = await callDevicesApi("devices/stop", {}, 60_000);
    if (result?.ok === false) {
      console.log(JSON.stringify(result, null, 2));
      throw new Error(result.reason || "Refusing to stop shared Boat sandbox while another session is active.");
    }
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

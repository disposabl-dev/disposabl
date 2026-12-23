import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

const HOP_HEADERS = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "te", "trailers",
  "transfer-encoding", "upgrade", "content-length", "content-encoding", "accept-encoding",
]);
const cfgFile = (name) => join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "disposabl", name);
const sessionFilePath = () => cfgFile("devices-session.json");
const tunnelsFilePath = () => cfgFile("devices-tunnels.json");

export function providerDisplayName(provider) {
  return provider === "cubicle" ? "Cubicle" : "Boat";
}

export function buildPreviewHeaders(session, extra = {}) {
  const headers = { ...extra };
  if (session?.authMode === "cubicle_token" && session?.previewToken) {
    headers["X-Cubicle-Preview-Token"] = session.previewToken;
  } else if (session?.cookie) {
    headers.Cookie = session.cookie;
  }
  return headers;
}

export function buildTunnelWsTarget(session, remotePort) {
  if (session?.authMode === "cubicle_token" && session?.previewToken) {
    return {
      url: `${session.hostOrigin.replace(/^http/, "ws")}/tunnel?port=${remotePort}`,
      options: { headers: { "X-Cubicle-Preview-Token": session.previewToken } },
    };
  }
  return {
    url: `${session.hostOrigin.replace(/^http/, "ws")}/tunnel?port=${remotePort}${session.query ? `&${session.query.replace(/^\?/, "")}` : ""}`,
    options: undefined,
  };
}

export function pickCanvasOpenUrl(session) {
  return session?.browserUrl || session?.canvasUrl;
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (err) { return err?.code === "EPERM"; }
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
    const alive = parsed.filter((e) => e && typeof e === "object" && Number.isInteger(e.pid) && Number.isInteger(e.remotePort) && isPidAlive(e.pid));
    if (alive.length !== parsed.length) try { writeJsonAtomic(file, alive); } catch { /* ignore */ }
    return alive;
  } catch { return []; }
}
const readTrackedTunnels = (apiOrigin) => { const all = readAllTrackedTunnels(); return apiOrigin ? all.filter((e) => e.apiOrigin === apiOrigin) : all; };
function updateTrackedTunnels(fn) {
  const file = tunnelsFilePath(), all = readAllTrackedTunnels(), next = fn(all);
  if (next) try { writeJsonAtomic(file, next); } catch { /* ignore */ }
}
const registerTrackedTunnel = (entry) => updateTrackedTunnels((all) => [...all.filter((i) => i.pid !== entry.pid), entry]);
const unregisterTrackedTunnel = (pid) => existsSync(tunnelsFilePath()) && updateTrackedTunnels((all) => { const n = all.filter((i) => i.pid !== pid); return n.length !== all.length ? n : null; });
function signalLocalTunnel(entry) {
  if (!entry || !isPidAlive(entry.pid)) return false;
  try { process.kill(entry.pid, "SIGTERM"); return true; } catch { return false; }
}
const canonicalPath = (p) => { try { return realpathSync(p); } catch { return resolve(p); } };
function cwdMatchesTunnel(entryCwd, currentCwd) {
  if (!entryCwd || !currentCwd) return false;
  const a = canonicalPath(entryCwd), b = canonicalPath(currentCwd);
  return a === b || b.startsWith(a + sep) || a.startsWith(b + sep);
}
function matchesTargetPort(target, port) {
  if (!target) return false;
  if (String(target) === String(port)) return true;
  try { const u = new URL(String(target)); return (u.hostname === "127.0.0.1" || u.hostname === "localhost") && Number(u.port) === port; } catch { return false; }
}

async function savedCanvasFetch(session, pathname, init = {}, timeoutMs = 15_000) {
  const hasAuth = Boolean(session?.hostOrigin && (session.cookie || session.previewToken));
  if (!hasAuth) return null;
  try {
    const res = await fetch(`${session.hostOrigin}${pathname}`, {
      ...init, redirect: "manual",
      headers: buildPreviewHeaders(session, { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok || !(res.headers.get("content-type") || "").includes("application/json")) return null;
    return await res.json().catch(() => null);
  } catch { return null; }
}

async function waitForTunnelDisconnected(session, port, timeoutMs = 3000) {
  if (!session) return null;
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const h = await savedCanvasFetch(session, "/health", {}, 4000);
    if (!Array.isArray(h?.tunnels)) return last;
    last = h.tunnels.filter((p) => Number.isInteger(p));
    if (!last.includes(port)) return last;
    await new Promise((r) => setTimeout(r, 150));
  }
  return last;
}

async function disconnectTunnelPort({ session, apiOrigin, port, clearSlots, healthBody }) {
  const localMatches = readTrackedTunnels(apiOrigin).filter((t) => t.remotePort === port || t.localPort === port);
  const remotePort = localMatches[0]?.remotePort ?? port;
  let remoteStopped = false, clearedSlots = [], remainingTunnels = null;

  if (session) {
    const res = await savedCanvasFetch(session, "/api/tunnel/stop", { method: "POST", body: JSON.stringify({ port: remotePort, clearSlots }) }, 30_000);
    if (res?.ok === true) {
      remoteStopped = Boolean(res.disconnected);
      if (Array.isArray(res.clearedSlots)) clearedSlots = res.clearedSlots;
      if (Array.isArray(res.tunnels)) remainingTunnels = res.tunnels.filter((p) => Number.isInteger(p));
    }
  }
  let signaledLocal = false;
  for (const entry of localMatches) { if (signalLocalTunnel(entry)) signaledLocal = true; unregisterTrackedTunnel(entry.pid); }
  if (session && (signaledLocal || remoteStopped)) {
    const observed = await waitForTunnelDisconnected(session, remotePort, 3000);
    if (observed) remainingTunnels = observed;
  }
  if (session && clearSlots && !clearedSlots.length && (signaledLocal || remoteStopped)) {
    const latest = healthBody || (await savedCanvasFetch(session, "/health", {}, 5000));
    const slotIds = (latest?.items || []).filter((it) => matchesTargetPort(it.appTarget, remotePort)).map((it) => it.id);
    if (slotIds.length && (await savedCanvasFetch(session, "/api/clear", { method: "POST", body: JSON.stringify({ slots: slotIds }) }, 30_000))?.ok) {
      clearedSlots = slotIds;
    }
  }
  const merged = [...new Set([...(remainingTunnels ?? []), ...readTrackedTunnels(apiOrigin).map((t) => t.remotePort)])].filter((p) => p !== remotePort);
  return { port: remotePort, disconnected: remoteStopped || signaledLocal, clearedSlots, remainingTunnels: merged };
}

function readSavedSession(apiOrigin) {
  const file = sessionFilePath();
  if (!existsSync(file)) return null;
  try {
    const p = JSON.parse(readFileSync(file, "utf8"));
    const hasAuth = p?.cookie || p?.previewToken;
    return p?.apiOrigin === apiOrigin && p.hostOrigin && hasAuth ? p : null;
  } catch { return null; }
}
const writeSavedSession = (s) => { mkdirSync(dirname(sessionFilePath()), { recursive: true, mode: 0o700 }); writeFileSync(sessionFilePath(), JSON.stringify(s, null, 2) + "\n", { mode: 0o600 }); };
const clearSavedSession = () => { try { rmSync(sessionFilePath(), { force: true }); } catch { /* ignore */ } };

function openBrowserUrl(url) {
  const [cmd, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
  try { spawn(cmd, args, { stdio: "ignore", detached: true }).unref(); } catch { /* headless */ }
}
async function isLocalPortListening(port) {
  try { return (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1200) })).status < 500; } catch { return false; }
}

async function exchangeBoatCookie(canvasUrl) {
  const u = new URL(canvasUrl);
  const res = await fetch(canvasUrl, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);
  const cookie = cookies.map((c) => c.split(";")[0].trim()).find((p) => p.startsWith("_port_auth="));
  if (!cookie) throw new Error(`Could not authenticate with Boat Canvas URL (HTTP ${res.status}).`);
  return { hostOrigin: u.origin, query: u.search, cookie };
}

async function startBackendSession(callDevicesApi, apiOrigin, ttlSeconds) {
  const data = await callDevicesApi("devices/start", ttlSeconds ? { ttlSeconds } : {}, 180_000);
  const provider = data.provider === "cubicle" ? "cubicle" : "boat";
  const authMode = data.authMode === "cubicle_token" || (data.previewToken && !data.cookie) ? "cubicle_token" : "boat_cookie";
  let session;
  if (authMode === "cubicle_token") {
    const u = new URL(data.canvasUrl);
    if (!data.previewToken) throw new Error("Cubicle Canvas preview token is missing from devices/start response.");
    session = {
      apiOrigin,
      provider,
      authMode,
      sandboxId: data.sandboxId,
      snapshot: data.snapshot,
      canvasUrl: data.canvasUrl,
      browserUrl: data.browserUrl || data.canvasUrl,
      hostOrigin: u.origin,
      previewToken: data.previewToken,
      updatedAt: Date.now(),
    };
  } else {
    session = {
      apiOrigin,
      provider,
      authMode,
      sandboxId: data.sandboxId,
      snapshot: data.snapshot,
      canvasUrl: data.canvasUrl,
      browserUrl: data.canvasUrl,
      ...(await exchangeBoatCookie(data.canvasUrl)),
      updatedAt: Date.now(),
    };
  }
  writeSavedSession(session);
  return session;
}
const ensureCanvasSession = async (callDevicesApi, apiOrigin, forceRefresh = false, ttlSeconds) =>
  (!forceRefresh && readSavedSession(apiOrigin)) || startBackendSession(callDevicesApi, apiOrigin, ttlSeconds);

async function canvasRequest(callDevicesApi, apiOrigin, pathname, init = {}) {
  let session = await ensureCanvasSession(callDevicesApi, apiOrigin, false);
  const doFetch = (sess) => fetch(`${sess.hostOrigin}${pathname}`, {
    ...init, redirect: "manual",
    headers: buildPreviewHeaders(sess, { ...(init.body ? { "Content-Type": "application/json" } : {}), ...(init.headers || {}) }),
    signal: AbortSignal.timeout(120_000),
  });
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
  if (!res.ok) throw new Error(body?.error || `Canvas request ${pathname} failed (HTTP ${res.status}).`);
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
  const label = providerDisplayName(session?.provider);
  let closedByUser = false, activeWs = null, pingTimer = null, reconnectTimer = null, attempt = 0, firstReadySettled = false;
  let resolveFirstReady, rejectFirstReady;
  const ready = new Promise((res, rej) => { resolveFirstReady = res; rejectFirstReady = rej; });

  const openSocket = (sess) => {
    if (closedByUser) return;
    const wsTarget = buildTunnelWsTarget(sess, remotePort);
    const ws = wsTarget.options ? new WebSocket(wsTarget.url, wsTarget.options) : new WebSocket(wsTarget.url);
    activeWs = ws;
    ws.addEventListener("open", () => {
      attempt = 0;
      clearInterval(pingTimer);
      pingTimer = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" })); }, 25_000);
    });
    ws.addEventListener("message", async (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.type === "ready") {
        if (!firstReadySettled) { firstReadySettled = true; resolveFirstReady(msg.port); }
        return onStatus?.(`Tunnel live: localhost:${localPort} -> ${label} :${msg.port}`);
      }
      if (msg.type === "stopped") {
        closedByUser = true; clearInterval(pingTimer); clearTimeout(reconnectTimer);
        onStatus?.(msg.reason || `Tunnel for port ${remotePort} stopped.`);
        try { ws.close(1000, "stopped"); } catch { /* ignore */ }
        return onStopped?.(msg.reason);
      }
      if (msg.type === "error") {
        const err = new Error(msg.message || "Tunnel error");
        if (!firstReadySettled) { firstReadySettled = true; rejectFirstReady(err); }
        else onStatus?.(`Tunnel error: ${err.message}`);
        return;
      }
      if (msg.type === "req" && typeof msg.id === "string") {
        try {
          const headers = {};
          for (const [k, v] of Object.entries(msg.headers || {})) if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === "string") headers[k] = v;
          const bodyBuf = msg.bodyBase64 ? Buffer.from(msg.bodyBase64, "base64") : undefined;
          const localRes = await fetch(`http://127.0.0.1:${localPort}${msg.path}`, {
            method: msg.method || "GET", headers,
            body: bodyBuf && msg.method !== "GET" && msg.method !== "HEAD" ? bodyBuf : undefined,
            redirect: "manual", signal: AbortSignal.timeout(35_000),
          });
          const resHeaders = {};
          localRes.headers.forEach((v, k) => { if (!HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v; });
          const resBuf = Buffer.from(await localRes.arrayBuffer());
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "res", id: msg.id, status: localRes.status, headers: resHeaders, bodyBase64: resBuf.toString("base64") }));
        } catch (err) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "res", id: msg.id, status: 502, headers: { "content-type": "text/plain; charset=utf-8" }, bodyBase64: Buffer.from(`Local dev server on http://127.0.0.1:${localPort} unreachable: ${err instanceof Error ? err.message : String(err)}`, "utf8").toString("base64") }));
          }
        }
      }
    });
    ws.addEventListener("close", () => {
      clearInterval(pingTimer);
      if (closedByUser) return;
      if (!firstReadySettled) { firstReadySettled = true; return rejectFirstReady(new Error("Reverse tunnel closed before becoming ready.")); }
      const delay = Math.min(5000, 1000 * 2 ** Math.min(attempt++, 3));
      onStatus?.(`Tunnel disconnected — reconnecting in ${Math.round(delay / 1000)}s...`);
      reconnectTimer = setTimeout(() => openSocket(sess), delay);
    });
    ws.addEventListener("error", () => {});
  };
  openSocket(session);
  return {
    ready,
    close() { closedByUser = true; clearInterval(pingTimer); clearTimeout(reconnectTimer); try { activeWs?.close(); } catch { /* ignore */ } },
  };
}

export function formatDevicesHelp(bin) {
  return [
    `Usage: ${bin} devices [command] [options]`, "",
    "Connect your local app & coding agents to Disposabl's 10-device cloud Peach Canvas",
    "(4 iOS + 4 Android + 2 foldable iPhone Duos — no Xcode, Android Studio, or Peach install needed).", "",
    "Commands:",
    `  ${bin} devices [start] [--port 3100] [--app-name <name>] [--slots all|...] [--no-open] [--no-tunnel]`,
    "      Start/resume your 10-device cloud Canvas, tunnel your local One dev server, and open the Canvas.",
    `  ${bin} devices status [--json]                     Show all 10 devices, loaded apps, and active tunnels.`,
    `  ${bin} devices load <port|url> [--slots ...] [--app-name <name>]`,
    `  ${bin} devices clear [--slots ...]                 Reset simulators back to blank OS Home Screens.`,
    `  ${bin} devices capture [--dir /tmp/disposabl-shots] [--slots ...] [--fresh]`,
    `  ${bin} devices describe <slotId>                   Print the live UI accessibility tree for a device.`,
    `  ${bin} devices do <slotId> <tap|tap-text|swipe|type|key> [args...]`,
    `  ${bin} devices posture <slotId> <closed|book|open|laptop|tent>`,
    `  ${bin} devices errors [--slots ...]                Read captured runtime/console errors.`,
    `  ${bin} devices url [--open]                        Print (or open) your private Canvas URL.`,
    `  ${bin} devices stop [--port <port>] [--keep-slots] [--force]`, "",
    "Slot IDs:",
    "  iOS:     ios-17-pro, ios-16, ios-se, ios-ipad-11",
    "  Android: and-pixel-10, and-pixel-8-3btn, and-s24, and-s24-ultra",
    "  Duo:     ios-duo-closed, ios-duo-book",
  ].join("\n");
}

export async function runDevicesCommand({ bin, tail, showHelp, apiOrigin, callDevicesApi }) {
  if (showHelp) return console.log(formatDevicesHelp(bin));
  const sub = !tail.length || tail[0].startsWith("-") ? "start" : tail[0];
  const rest = sub === "start" && tail[0] !== "start" ? tail : tail.slice(1);
  const printJson = (v) => console.log(JSON.stringify(v, null, 2));

  if (sub === "start") {
    const portArg = getFlag(rest, "--port"), remotePortArg = getFlag(rest, "--remote-port"), appName = getFlag(rest, "--app-name");
    const slots = getFlag(rest, "--slots") || "all", ttlArg = getFlag(rest, "--ttl"), ttlSeconds = ttlArg ? Number(ttlArg) : undefined;
    const noOpen = rest.includes("--no-open"), noTunnel = rest.includes("--no-tunnel");

    console.error("Starting 10-device cloud Peach Canvas (4 iOS + 4 Android + 2 Foldable Duos)...");
    const session = await startBackendSession(callDevicesApi, apiOrigin, ttlSeconds);
    const label = providerDisplayName(session.provider);
    const openUrl = pickCanvasOpenUrl(session);
    let localPort = portArg ? Number(portArg) : undefined;
    if (!noTunnel && !localPort && (await isLocalPortListening(3100))) localPort = 3100;
    const remotePort = remotePortArg ? Number(remotePortArg) : localPort;
    if (!noOpen) openBrowserUrl(openUrl);

    if (noTunnel || !localPort) {
      return console.log(`Canvas URL: ${openUrl}\nProvider:   ${label}\nSandbox:    ${session.sandboxId} (${session.snapshot})\n\nNo local dev server detected on :3100 — simulators are ready on blank Home Screens.\nStart your local app (\`one dev --port 3100\`), then run \`${bin} devices --port 3100\` to tunnel it live.`);
    }
    if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) throw new Error(`Invalid --port "${portArg}".`);
    if (!Number.isInteger(remotePort) || remotePort < 3000 || remotePort > 9999) throw new Error(`Invalid --remote-port "${remotePort}". Choose 3000-9999.`);

    let cleanupStarted = false, resolveDone, hbTimer = null, tunnel = null;
    const tunnelDone = new Promise((r) => { resolveDone = r; });
    const cleanup = () => {
      if (cleanupStarted) return;
      cleanupStarted = true;
      if (hbTimer) clearInterval(hbTimer);
      tunnel?.close();
      unregisterTrackedTunnel(process.pid);
      resolveDone?.();
    };
    tunnel = connectReverseTunnel({ session, localPort, remotePort, onStatus: (l) => console.error(`[devices] ${l}`), onStopped: cleanup });
    await Promise.race([tunnel.ready, new Promise((_, rej) => setTimeout(() => rej(new Error("Timed out waiting for reverse tunnel.")), 20_000))]);
    registerTrackedTunnel({ pid: process.pid, apiOrigin, localPort, remotePort, cwd: process.cwd(), appName: appName || null, slots, startedAt: Date.now() });
    process.once("exit", () => unregisterTrackedTunnel(process.pid));

    if (await isLocalPortListening(localPort)) {
      console.error(`[devices] Loading local :${localPort} onto ${label} simulators (${slots})...`);
      await canvasRequest(callDevicesApi, apiOrigin, "/api/load", { method: "POST", body: JSON.stringify({ target: String(remotePort), slots, appName }) });
    } else {
      console.error(`[devices] Waiting for local dev server on http://127.0.0.1:${localPort} — run \`${bin} devices load ${remotePort}\` once it is up.`);
    }

    console.log(`\nDisposabl 10-Device Canvas is live!\n  Canvas UI:  ${openUrl}\n  Tunnel:     http://127.0.0.1:${localPort}  -->  ${label} :${remotePort}\n  Provider:   ${label}\n  Sandbox:    ${session.sandboxId} (${session.snapshot})\n\nLocal agent verification commands (run in another terminal):\n  ${bin} devices status\n  ${bin} devices errors\n  ${bin} devices capture --dir /tmp/disposabl-shots\n  ${bin} devices describe ios-17-pro\n  ${bin} devices do ios-17-pro tap-text "Start"\n  ${bin} devices posture ios-duo-closed open\n\nPress Ctrl+C or run \`${bin} devices stop --port ${remotePort}\` to disconnect only this app's tunnel.`);
    hbTimer = setInterval(() => { void callDevicesApi("devices/heartbeat", ttlSeconds ? { ttlSeconds } : {}, 30_000).catch(() => {}); }, 300_000);
    process.once("SIGINT", cleanup); process.once("SIGTERM", cleanup);
    return await tunnelDone;
  }

  if (sub === "url") {
    const session = await ensureCanvasSession(callDevicesApi, apiOrigin, false);
    const openUrl = pickCanvasOpenUrl(session);
    if (rest.includes("--open")) openBrowserUrl(openUrl);
    return console.log(openUrl);
  }

  if (sub === "stop") {
    const force = rest.includes("--force") || rest.includes("--all") || rest.includes("-f"), keepSlots = rest.includes("--keep-slots");
    const rawPort = getFlag(rest, "--port") ?? (rest[0] && /^\d+$/.test(rest[0]) ? rest[0] : undefined);
    if (rawPort && force) throw new Error(`Cannot combine --port with --force. Use \`${bin} devices stop --port ${rawPort}\` or \`${bin} devices stop --force\`.`);
    const session = readSavedSession(apiOrigin);
    const label = providerDisplayName(session?.provider);

    if (rawPort) {
      const port = Number(rawPort);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port "${rawPort}".`);
      const healthBody = session ? await savedCanvasFetch(session, "/health", {}, 5000) : null;
      const out = await disconnectTunnelPort({ session, apiOrigin, port, clearSlots: !keepSlots, healthBody });
      printJson({ ok: true, stoppedSandbox: false, ...out });
      console.error(out.remainingTunnels.length ? `[devices] Kept shared ${label} sandbox running for active tunnel(s): ${out.remainingTunnels.join(", ")}.` : out.disconnected ? `[devices] Disconnected tunnel :${out.port}. Run \`${bin} devices stop\` to pause the ${label} sandbox.` : `[devices] No active tunnel found on port ${out.port}.`);
      return;
    }
    if (force) {
      for (const e of readTrackedTunnels(apiOrigin)) { signalLocalTunnel(e); unregisterTrackedTunnel(e.pid); }
      const result = await callDevicesApi("devices/stop", { force: true }, 60_000);
      clearSavedSession();
      return printJson(result);
    }

    const healthBody = session ? await savedCanvasFetch(session, "/health", {}, 5000) : null;
    const tracked = readTrackedTunnels(apiOrigin);
    const activePorts = [...new Set([...(Array.isArray(healthBody?.tunnels) ? healthBody.tunnels.filter((p) => Number.isInteger(p)) : []), ...tracked.map((t) => t.remotePort)])];
    if (activePorts.length) {
      const matching = tracked.filter((t) => cwdMatchesTunnel(t.cwd, process.cwd()) && activePorts.includes(t.remotePort));
      if (matching.length === 1) {
        const out = await disconnectTunnelPort({ session, apiOrigin, port: matching[0].remotePort, clearSlots: !keepSlots, healthBody });
        if (out.remainingTunnels.length) {
          printJson({ ok: true, stopped: false, stoppedSandbox: false, keptSandboxRunning: true, ...out });
          return console.error(`[devices] Disconnected only this app's tunnel (:${out.port}). Kept shared ${label} sandbox running because other tunnel(s) are still active: ${out.remainingTunnels.join(", ")}.`);
        }
        const result = await callDevicesApi("devices/stop", {}, 60_000);
        if (result?.ok === false) { printJson({ ...result, disconnectedPort: out.port, clearedSlots: out.clearedSlots }); throw new Error(result.reason || `Disconnected tunnel :${out.port}, but kept shared ${label} sandbox running.`); }
        clearSavedSession();
        return printJson({ ...result, disconnectedPort: out.port, clearedSlots: out.clearedSlots });
      }
      const details = activePorts.map((p) => { const e = tracked.find((t) => t.remotePort === p); return e ? `${p} (${e.appName || e.cwd})` : String(p); }).join(", ");
      throw new Error(`Refusing to stop shared ${label} sandbox while active tunnel(s) are connected: ${details}.\nDisconnect one app with \`${bin} devices stop --port <port>\`, or pass \`--force\` to stop the ${label} sandbox for all apps.`);
    }
    const result = await callDevicesApi("devices/stop", {}, 60_000);
    if (result?.ok === false) { printJson(result); throw new Error(result.reason || `Refusing to stop shared ${label} sandbox while another session is active.`); }
    clearSavedSession();
    return printJson(result);
  }

  if (sub === "status") {
    const { session, body } = await canvasRequest(callDevicesApi, apiOrigin, "/health");
    const label = providerDisplayName(session.provider);
    if (rest.includes("--json")) return printJson({ ...body, canvasUrl: pickCanvasOpenUrl(session), sandboxId: session.sandboxId, provider: session.provider || "boat" });
    console.log(`Disposabl ${label} Canvas (${session.sandboxId}${body.tunnels?.length ? ` · tunnels: ${body.tunnels.join(",")}` : ""})\n  URL: ${pickCanvasOpenUrl(session)}`);
    for (const it of body.items || []) console.log(`  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel || "Blank Home").padEnd(16)} ${it.simId || "-"}${it.posture ? ` [${it.posture}]` : ""}`);
    return;
  }
  if (sub === "load") {
    const target = rest[0];
    if (!target || target.startsWith("--")) throw new Error(`Usage: ${bin} devices load <port|url> [--slots all|ios|android|duo|id1,id2] [--app-name <name>]`);
    return printJson((await canvasRequest(callDevicesApi, apiOrigin, "/api/load", { method: "POST", body: JSON.stringify({ target, slots: getFlag(rest.slice(1), "--slots") || "all", appName: getFlag(rest.slice(1), "--app-name") }) })).body);
  }
  if (sub === "clear") return printJson((await canvasRequest(callDevicesApi, apiOrigin, "/api/clear", { method: "POST", body: JSON.stringify({ slots: getFlag(rest, "--slots") || "all" }) })).body);
  if (sub === "posture") {
    const [id, posture] = rest;
    if (!id || !posture) throw new Error(`Usage: ${bin} devices posture <slotId> <closed|book|open|laptop|tent>`);
    return printJson((await canvasRequest(callDevicesApi, apiOrigin, "/api/posture", { method: "POST", body: JSON.stringify({ id, posture }) })).body);
  }
  if (sub === "describe") {
    if (!rest[0]) throw new Error(`Usage: ${bin} devices describe <slotId>`);
    return console.log((await canvasRequest(callDevicesApi, apiOrigin, `/api/describe?id=${encodeURIComponent(rest[0])}`)).body.output || "");
  }
  if (sub === "do") {
    const [id, ...args] = rest;
    if (!id || !args.length) throw new Error(`Usage: ${bin} devices do <slotId> <tap|tap-text|swipe|type|key> [args...]`);
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/do", { method: "POST", body: JSON.stringify({ id, args }) });
    if (body.output?.trim()) console.log(body.output.trim());
    return;
  }
  if (sub === "errors") {
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, `/api/errors?slots=${encodeURIComponent(getFlag(rest, "--slots") || "all")}`);
    for (const r of body.results || []) console.log(`=== ${r.id} ===\n${(r.errors || "").trim()}`);
    return;
  }
  if (sub === "capture") {
    const outDir = resolve(getFlag(rest, "--dir") || "/tmp/disposabl-shots");
    mkdirSync(outDir, { recursive: true });
    const { body } = await canvasRequest(callDevicesApi, apiOrigin, "/api/capture", { method: "POST", body: JSON.stringify({ slots: getFlag(rest, "--slots") || "all", fresh: rest.includes("--fresh"), includeData: true }) });
    for (const f of body.files || []) {
      if (!f.dataBase64) continue;
      const localPath = join(outDir, `${f.id}.png`), bytes = Buffer.from(f.dataBase64, "base64");
      writeFileSync(localPath, bytes);
      console.log(`${f.id}\t${localPath}\t(${Math.round(bytes.byteLength / 1024)} KB)`);
    }
    return;
  }
  throw new Error(`Unknown devices subcommand "${sub}". Run \`${bin} devices --help\`.`);
}

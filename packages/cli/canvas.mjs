import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const DEFAULT_PORTS = [3100, 3000, 8081, 5173];
const START_FLAGS = new Set(["--open", "--json", "--ttl"]);
const HOP_HEADERS = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailers", "transfer-encoding", "upgrade", "content-length", "content-encoding", "accept-encoding",
]);
export const SLOT_IDS = new Set([
  "ios-17-pro", "ios-16", "ios-se", "ios-ipad-11",
  "and-pixel-10", "and-pixel-8-3btn", "and-s24", "and-s24-ultra",
  "ios-duo-closed", "ios-duo-book",
]);

const CANVAS_HELP = (bin) => [
  "Disposabl Canvas — 10-device cloud simulator canvas (4 iOS + 4 Android + 2 Foldable Duos)",
  "",
  "Lifecycle:",
  `  ${bin} canvas [start] [--ttl <sec>] [--open] [--json]       Start or resume your sandbox Canvas`,
  `  ${bin} canvas status [--json]                               Check sandbox & Canvas status (never boots)`,
  `  ${bin} canvas stop [--port <port>] [--force] [--json]       Disconnect one tunnel or stop sandbox`,
  `  ${bin} canvas url [--open]                                  Print or open the live Canvas URL`,
  "",
  "Apps & media:",
  `  ${bin} canvas load [port|url] [--slots ...] [--app-name ..] Tunnel local dev server & load across slots`,
  `  ${bin} canvas clear [--slots all|ios|android|duo|id1,id2]   Reset slots to blank OS Home Screen`,
  `  ${bin} canvas capture [--dir <path>] [--slots ...] [--fresh] Save PNG screenshots locally`,
  `  ${bin} canvas record [slot] [--output <file>] [--duration 5] Record MP4 video locally`,
  "",
  "Simulator passthrough (1:1 to simulator CLI):",
  `  ${bin} canvas [slot] <cmd> [args...]                        Run any simulator verb (default: ios-17-pro)`,
  `  ${bin} canvas --slots <sel> <cmd> [args...]                 Run a simulator verb across multiple slots`,
  "",
  "Examples:",
  `  ${bin} canvas load 3100 --app-name "MyApp"`,
  `  ${bin} canvas describe`,
  `  ${bin} canvas and-pixel-10 do tap-text "Continue"`,
  `  ${bin} canvas ios-duo-closed device posture open`,
  `  ${bin} canvas --slots all get errors 5`,
  `  ${bin} canvas settings --theme dark`,
].join("\n");

const parseFlag = (args, name) => {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
  return undefined;
};

const parsePortArg = (raw) => {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port "${raw}".`);
  return port;
};

export function parseSimPassthroughArgs(tokens) {
  let id;
  let slots;
  const args = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!args.length && t === "--slot" && tokens[i + 1]) { id = tokens[++i]; continue; }
    if (!args.length && t.startsWith("--slot=")) { id = t.slice(7); continue; }
    if (!args.length && t === "--slots" && tokens[i + 1]) { slots = tokens[++i]; continue; }
    if (!args.length && t.startsWith("--slots=")) { slots = t.slice(8); continue; }
    if (!args.length && !id && !slots && SLOT_IDS.has(t)) { id = t; continue; }
    args.push(t);
  }
  return slots ? { slots, args } : { id: id || "ios-17-pro", args };
}

function openInBrowser(url) {
  const [cmd, args] = process.platform === "darwin" ? ["open", [url]]
    : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  try { spawn(cmd, args, { stdio: "ignore", detached: true }).unref(); } catch {}
}

async function detectLocalPort() {
  for (const port of DEFAULT_PORTS) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) });
      if (res.status < 500) return port;
    } catch {}
  }
  return null;
}

export function buildPreviewHeaders(session) {
  if (session.authMode === "cubicle_token") return { "X-Cubicle-Preview-Token": session.previewToken };
  return session.cookie ? { Cookie: session.cookie } : {};
}

export function resolveCanvasSubcommand(tail) {
  const first = tail[0];
  if (!first || START_FLAGS.has(first) || first.startsWith("--ttl=")) {
    return { sub: "start", args: tail };
  }
  return { sub: first, args: tail.slice(1) };
}

export function buildTunnelWsTarget(session, port, tunnelId) {
  const wsBase = session.hostOrigin.replace(/^http/, "ws");
  const idParam = tunnelId ? `&id=${encodeURIComponent(tunnelId)}` : "";
  if (session.authMode === "cubicle_token") {
    return {
      url: `${wsBase}/tunnel?port=${port}${idParam}`,
      options: { headers: { "X-Cubicle-Preview-Token": session.previewToken } },
    };
  }
  const extra = session.query ? `&${session.query.replace(/^\?/, "")}` : "";
  return { url: `${wsBase}/tunnel?port=${port}${idParam}${extra}`, options: undefined };
}

export function pickCanvasOpenUrl(session) {
  return session.browserUrl || session.canvasUrl;
}

async function resolveCanvasSession(callCanvasApi, ttlSeconds) {
  const res = await callCanvasApi("v2/canvas/start", ttlSeconds ? { ttlSeconds } : {}, 240_000);
  const parsed = new URL(res.canvasUrl);
  const base = { ...res, hostOrigin: parsed.origin, query: parsed.search };
  if (res.authMode === "cubicle_token") return base;
  const authRes = await fetch(res.canvasUrl, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  const setCookies = typeof authRes.headers.getSetCookie === "function"
    ? authRes.headers.getSetCookie()
    : [authRes.headers.get("set-cookie")].filter(Boolean);
  const cookie = setCookies.map((c) => c.split(";")[0]).filter(Boolean).join("; ");
  return { ...base, cookie };
}

async function canvasFetch(session, pathname, body, timeoutMs = 120_000) {
  const url = `${session.hostOrigin}${pathname}${session.authMode === "boat_cookie" ? session.query : ""}`;
  const headers = {
    ...buildPreviewHeaders(session),
    ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
  };
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Canvas API ${pathname} failed (${res.status})`);
  return json;
}

async function connectReverseTunnel(session, localPort, sandboxPort) {
  const WebSocketCtor = globalThis.WebSocket;
  if (!WebSocketCtor) throw new Error("Node 22+ WebSocket support is required for reverse tunneling.");
  const tunnelId = randomUUID();
  const target = buildTunnelWsTarget(session, sandboxPort, tunnelId);
  let closed = false, ws = null, pingTimer = null, remoteStopReason = null;

  const openOnce = () => new Promise((resolveReady, rejectReady) => {
    let settled = false;
    ws = target.options ? new WebSocketCtor(target.url, target.options) : new WebSocketCtor(target.url);
    const fail = (err) => { if (!settled) { settled = true; rejectReady(err); } };
    ws.addEventListener("error", () => fail(new Error("WebSocket tunnel connection failed")));
    ws.addEventListener("close", (ev) => {
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      if (!settled) { fail(new Error(`Tunnel closed before ready (${ev.code})`)); return; }
      if (!closed && !remoteStopReason) {
        console.error(`[canvas] tunnel disconnected (${ev.code}); reconnecting...`);
        setTimeout(() => { if (!closed && !remoteStopReason) openOnce().catch((e) => console.error(`[canvas] reconnect failed: ${e.message}`)); }, 1500);
      }
    });
    ws.addEventListener("message", async (ev) => {
      let msg;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.type === "ready") {
        if (!settled) { settled = true; resolveReady(); }
        pingTimer = setInterval(() => { if (ws?.readyState === 1) ws.send(JSON.stringify({ type: "ping" })); }, 20_000);
        return;
      }
      if (msg.type === "stopped") {
        remoteStopReason = msg.reason || `Tunnel for port ${sandboxPort} stopped.`;
        console.error(`[canvas] ${remoteStopReason}`);
        process.kill(process.pid, "SIGTERM");
        return;
      }
      if (msg.type === "error") { fail(new Error(msg.message || "Tunnel error")); return; }
      if (msg.type !== "req" || typeof msg.id !== "string") return;
      try {
        const headers = new Headers();
        for (const [k, v] of Object.entries(msg.headers || {})) {
          if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === "string") headers.set(k, v);
        }
        const body = msg.bodyBase64 ? Buffer.from(msg.bodyBase64, "base64") : undefined;
        const localRes = await fetch(`http://127.0.0.1:${localPort}${msg.path}`, {
          method: msg.method || "GET", headers, body, redirect: "manual", signal: AbortSignal.timeout(40_000),
        });
        const resHeaders = {};
        localRes.headers.forEach((v, k) => { if (!HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v; });
        const buf = Buffer.from(await localRes.arrayBuffer());
        ws.send(JSON.stringify({ type: "res", id: msg.id, status: localRes.status, headers: resHeaders, bodyBase64: buf.toString("base64") }));
      } catch (err) {
        ws.send(JSON.stringify({
          type: "res", id: msg.id, status: 502, headers: { "content-type": "text/plain" },
          bodyBase64: Buffer.from(`Local dev server http://127.0.0.1:${localPort} unreachable: ${err.message}`).toString("base64"),
        }));
      }
    });
  });

  await openOnce();
  return {
    tunnelId,
    wasStoppedRemotely: () => Boolean(remoteStopReason),
    close() {
      closed = true;
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      try { ws?.close(); } catch {}
    },
  };
}

export async function runCanvasCommand({ bin, tail, showHelp, callCanvasApi }) {
  if (showHelp || tail[0] === "help" || tail[0] === "-h" || tail[0] === "--help") {
    return console.log(CANVAS_HELP(bin));
  }

  const { sub, args } = resolveCanvasSubcommand(tail);
  const ttlRaw = parseFlag(args, "--ttl");
  const ttlSeconds = ttlRaw ? Number(ttlRaw) : undefined;
  const asJson = args.includes("--json");

  if (sub === "start" || sub === "url") {
    const session = await resolveCanvasSession(callCanvasApi, ttlSeconds);
    const openUrl = pickCanvasOpenUrl(session);
    if (args.includes("--open")) openInBrowser(openUrl);
    if (asJson) return console.log(JSON.stringify(session, null, 2));
    if (sub === "url") return console.log(openUrl);
    console.log(`Disposabl Canvas ready (${session.provider} · ${session.sandboxId})`);
    console.log(`  URL: ${openUrl}`);
    return;
  }

  if (sub === "status") {
    const status = await callCanvasApi("v2/canvas/status", {}, 30_000);
    if (asJson) return console.log(JSON.stringify(status, null, 2));
    console.log(`Disposabl Canvas (${status.provider}${status.sandboxId ? ` · ${status.sandboxId}` : ""}) — ${status.state}`);
    console.log(`  Canvas: ${status.canvasReady ? "ready" : "not running"} · Agent: ${status.activeAgent ? "active" : "idle"} · Tunnels: ${status.tunnels.length ? status.tunnels.join(", ") : "none"}`);
    for (const it of status.slots || []) {
      console.log(`  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel ?? "Blank Home").padEnd(16)}${it.posture ? ` [${it.posture}]` : ""}`);
    }
    return;
  }

  if (sub === "stop") {
    const portFlag = parseFlag(args, "--port");
    if (portFlag) {
      const port = parsePortArg(portFlag);
      const res = await callCanvasApi("v2/canvas/stop", { port, keepSlots: args.includes("--keep-slots") }, 60_000);
      if (!res.ok) process.exitCode = 1;
      if (asJson) return console.log(JSON.stringify(res, null, 2));
      if (!res.ok) return console.error(res.reason || `Failed to disconnect tunnel on :${port}.`);
      if (res.reason === "already_stopped" || res.reason === "not_running") {
        console.log(`Sandbox is already stopped (no active tunnel on :${port}).`);
      } else {
        console.log(res.disconnected ? `Disconnected tunnel on :${port}.` : `No active tunnel on :${port}.`);
      }
      return;
    }
    const res = await callCanvasApi("v2/canvas/stop", { force: args.includes("--force") }, 60_000);
    if (!res.ok) process.exitCode = 1;
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    if (!res.ok) return console.error(res.reason || "Refused to stop sandbox.");
    console.log(res.stopped ? "Disposabl Canvas sandbox stopped (compute billing paused)." : "Disposabl Canvas sandbox was already stopped.");
    return;
  }

  if (sub === "load") {
    const firstArg = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
    const isUrl = Boolean(firstArg && /^https?:\/\//i.test(firstArg));
    const localPort = isUrl ? null : (firstArg ? parsePortArg(firstArg) : await detectLocalPort());
    if (!isUrl && !localPort) {
      throw new Error(`No local dev server found on ports ${DEFAULT_PORTS.join(", ")}. Pass a port or URL, e.g. \`${bin} canvas load 3100\`.`);
    }
    const slots = parseFlag(args, "--slots") || "all";
    const appName = parseFlag(args, "--app-name");
    const session = await resolveCanvasSession(callCanvasApi, ttlSeconds);
    const openUrl = pickCanvasOpenUrl(session);

    if (isUrl) {
      const res = await canvasFetch(session, "/api/load", { target: firstArg, slots, ...(appName ? { appName } : {}) }, 180_000);
      if (!args.includes("--no-open")) openInBrowser(openUrl);
      console.log(JSON.stringify({ canvasUrl: openUrl, ...res }, null, 2));
      return;
    }

    const sandboxPort = localPort >= 3000 && localPort <= 9999 && localPort !== 7670 && localPort !== 7668 ? localPort : 3100;
    const tunnel = await connectReverseTunnel(session, localPort, sandboxPort);
    const hb = setInterval(() => { callCanvasApi("v2/canvas/heartbeat", ttlSeconds ? { ttlSeconds } : {}, 30_000).catch(() => {}); }, 5 * 60_000);
    let cleanedUp = false;
    const cleanup = async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      clearInterval(hb);
      if (!tunnel.wasStoppedRemotely()) {
        await canvasFetch(session, "/api/tunnel/stop", { port: sandboxPort, tunnelId: tunnel.tunnelId, clearSlots: true }, 10_000).catch(() => {});
      }
      tunnel.close();
    };
    process.on("SIGINT", () => { cleanup().finally(() => process.exit(0)); });
    process.on("SIGTERM", () => { cleanup().finally(() => process.exit(0)); });

    console.error(`[canvas] tunnel http://127.0.0.1:${localPort} → sandbox :${sandboxPort}`);
    console.error(`[canvas] loading ${slots} on ${openUrl}`);
    await canvasFetch(session, "/api/load", { target: String(sandboxPort), slots, ...(appName ? { appName } : {}) }, 180_000);
    if (!args.includes("--no-open")) openInBrowser(openUrl);
    console.log(`Disposabl Canvas live: ${openUrl}`);
    console.log(`Streaming http://127.0.0.1:${localPort} — press Ctrl+C to disconnect.`);
    await new Promise(() => {});
  }

  const session = await resolveCanvasSession(callCanvasApi, ttlSeconds);

  if (sub === "clear") {
    const res = await canvasFetch(session, "/api/clear", { slots: parseFlag(args, "--slots") || "all" }, 120_000);
    return console.log(JSON.stringify(res, null, 2));
  }

  if (sub === "capture") {
    const outDir = resolve(parseFlag(args, "--dir") || "./disposabl-canvas-shots");
    mkdirSync(outDir, { recursive: true });
    const res = await canvasFetch(session, "/api/capture", {
      slots: parseFlag(args, "--slots") || "all",
      fresh: args.includes("--fresh"),
      includeData: true,
    }, 180_000);
    for (const f of res.files || []) {
      const dest = join(outDir, `${f.id}.png`);
      if (f.dataBase64) writeFileSync(dest, Buffer.from(f.dataBase64, "base64"));
      console.log(`${f.id}\t${dest}\t(${Math.round((f.bytes || 0) / 1024)} KB)`);
    }
    return;
  }

  if (sub === "record") {
    const id = args[0] && !args[0].startsWith("--") ? args[0] : "ios-17-pro";
    const output = resolve(parseFlag(args, "--output") || "./disposabl-canvas.mp4");
    const duration = Math.max(2, Math.min(30, Number(parseFlag(args, "--duration") ?? 5) || 5));
    const res = await canvasFetch(session, "/api/record", { id, duration, includeData: true }, (duration + 40) * 1000);
    mkdirSync(dirname(output), { recursive: true });
    if (res.dataBase64) writeFileSync(output, Buffer.from(res.dataBase64, "base64"));
    console.log(`${res.id}\t${output}\t(${Math.round((res.bytes || 0) / 1024)} KB)`);
    return;
  }

  // 1:1 passthrough to simulator CLI via POST /api/sim
  const parsed = parseSimPassthroughArgs(tail);
  if (!parsed.args.length) return console.log(CANVAS_HELP(bin));
  const res = await canvasFetch(session, "/api/sim", parsed, 120_000);
  if (res.results?.length === 1) {
    const out = (res.results[0].output || "").trim();
    if (out) console.log(out);
  } else {
    for (const r of res.results || []) console.log(`=== ${r.id} ===\n${(r.output || "").trim() || "(no output)"}`);
  }
  if (!res.ok) process.exitCode = 1;
}

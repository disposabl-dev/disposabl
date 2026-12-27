import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const DEFAULT_PORTS = [3100, 3000, 8081, 5173];
const START_FLAGS = new Set(["--open", "--json", "--ttl"]);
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
export const SLOT_IDS = new Set([
  "ios-17-pro",
  "ios-16",
  "ios-se",
  "ios-ipad-11",
  "and-pixel-10",
  "and-pixel-8-3btn",
  "and-s24",
  "and-s24-ultra",
  "ios-duo-closed",
  "ios-duo-book",
]);
const SLOT_GROUPS = new Set(["all", "ios", "android", "duo"]);

const CANVAS_HELP = (
  bin,
) => `Disposabl Canvas — 10-device cloud simulator canvas (4 iOS + 4 Android + 2 Foldable Duos)

Usage:
  ${bin} canvas [start] [--ttl <sec>] [--open] [--json]       Start or resume your sandbox Canvas
  ${bin} canvas status [--json]                               Check sandbox & Canvas status (never boots)
  ${bin} canvas stop [--port <port>] [--force] [--json]       Disconnect one tunnel or stop sandbox
  ${bin} canvas url [--open]                                  Print or open the live Canvas URL
  ${bin} canvas load [port|url] [--slots ...] [--app-name ..] Tunnel local dev server & load across slots
  ${bin} canvas clear [--slots all|ios|android|duo|id1,id2]   Reset slots to blank OS Home Screen
  ${bin} canvas capture [--dir <path>] [--slots ...] [--fresh] Save PNG screenshots locally
  ${bin} canvas record [slot] [--output <file>] [--duration 5] Record MP4 video locally
  ${bin} canvas [slot] <cmd> [args...]                        1:1 simulator passthrough (default: ios-17-pro)
  ${bin} canvas --slots <sel> <cmd> [args...]                 Run simulator command across multiple slots`;

const parseFlag = (args, name, emptyWhenBare = false) => {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === name) {
      const n = args[i + 1];
      return n === undefined || n.startsWith("--") ? (emptyWhenBare ? "" : undefined) : n;
    }
    if (args[i].startsWith(`${name}=`)) return args[i].slice(name.length + 1);
  }
};
const parsePortArg = (raw) => {
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(`Invalid port "${raw}".`);
  return port;
};

export function validateSlotSelector(sel) {
  if (sel == null) return "all";
  const tokens = String(sel)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (!tokens.some((tok) => SLOT_GROUPS.has(tok) || SLOT_IDS.has(tok)))
    throw new Error(
      `Invalid --slots selector "${sel}". Use all, ios, android, duo, or comma-separated slot IDs (${[...SLOT_IDS].join(", ")}).`,
    );
  return tokens.join(",");
}

export const resolveCanvasSubcommand = (tail) =>
  !tail[0] || START_FLAGS.has(tail[0]) || tail[0].startsWith("--ttl=")
    ? { sub: "start", args: tail }
    : { sub: tail[0], args: tail.slice(1) };

export function parseSimPassthroughArgs(tokens) {
  let id;
  let slots;
  const args = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!args.length) {
      if (t === "--slot" && tokens[i + 1]) {
        id = tokens[++i];
        continue;
      }
      if (t.startsWith("--slot=")) {
        id = t.slice(7);
        continue;
      }
      if (t === "--slots") {
        const next = tokens[i + 1];
        slots = next === undefined || next.startsWith("--") ? "" : tokens[++i];
        continue;
      }
      if (t.startsWith("--slots=")) {
        slots = t.slice(8);
        continue;
      }
      if (!id && !slots && SLOT_IDS.has(t)) {
        id = t;
        continue;
      }
    }
    args.push(t);
  }
  return slots !== undefined ? { slots, args } : { id: id || "ios-17-pro", args };
}

const openInBrowser = (url) => {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).unref();
  } catch {}
};

async function detectLocalPort() {
  for (const port of DEFAULT_PORTS) {
    try {
      if (
        (await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(800) })).status <
        500
      )
        return port;
    } catch {}
  }
  return null;
}

export const buildPreviewHeaders = (s) =>
  s.authMode === "cubicle_token"
    ? { "X-Cubicle-Preview-Token": s.previewToken }
    : s.cookie
      ? { Cookie: s.cookie }
      : {};

export function buildTunnelWsTarget(session, port, tunnelId) {
  const wsBase = session.hostOrigin.replace(/^http/, "ws");
  const idParam = tunnelId ? `&id=${encodeURIComponent(tunnelId)}` : "";
  if (session.authMode === "cubicle_token")
    return {
      url: `${wsBase}/tunnel?port=${port}${idParam}`,
      options: { headers: { "X-Cubicle-Preview-Token": session.previewToken } },
    };
  return {
    url: `${wsBase}/tunnel?port=${port}${idParam}${session.query ? `&${session.query.replace(/^\?/, "")}` : ""}`,
    options: undefined,
  };
}

export const pickCanvasOpenUrl = (s) => s.browserUrl || s.canvasUrl;

async function resolveCanvasSession(callCanvasApi, ttlSeconds) {
  const res = await callCanvasApi("canvas/start", ttlSeconds ? { ttlSeconds } : {}, 240_000);
  const parsed = new URL(res.canvasUrl);
  const base = { ...res, hostOrigin: parsed.origin, query: parsed.search };
  if (res.authMode === "cubicle_token") return base;
  const authRes = await fetch(res.canvasUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(20_000),
  });
  const raw =
    typeof authRes.headers.getSetCookie === "function"
      ? authRes.headers.getSetCookie()
      : [authRes.headers.get("set-cookie")].filter(Boolean);
  return {
    ...base,
    cookie: raw
      .map((c) => c.split(";")[0])
      .filter(Boolean)
      .join("; "),
  };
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
  if (!WebSocketCtor)
    throw new Error("Node 22+ WebSocket support is required for reverse tunneling.");
  const tunnelId = randomUUID();
  const target = buildTunnelWsTarget(session, sandboxPort, tunnelId);
  let closed = false;
  let ws = null;
  let pingTimer = null;
  let reconnectTimer = null;
  let remoteStopReason = null;

  const openOnce = () =>
    new Promise((resolveReady, rejectReady) => {
      let settled = false;
      const sock = target.options
        ? new WebSocketCtor(target.url, target.options)
        : new WebSocketCtor(target.url);
      ws = sock;
      const safeSend = (payload) => {
        if (sock.readyState === 1)
          try {
            sock.send(JSON.stringify(payload));
          } catch {}
      };
      const fail = (err) => {
        if (!settled) {
          settled = true;
          rejectReady(err);
        }
      };
      sock.addEventListener("error", () => fail(new Error("WebSocket tunnel connection failed")));
      sock.addEventListener("close", (ev) => {
        if (ws === sock && pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!settled) return fail(new Error(`Tunnel closed before ready (${ev.code})`));
        if (!closed && !remoteStopReason) {
          console.error(`[canvas] tunnel disconnected (${ev.code}); reconnecting...`);
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            if (!closed && !remoteStopReason)
              openOnce().catch((e) => console.error(`[canvas] reconnect failed: ${e.message}`));
          }, 1500);
        }
      });
      sock.addEventListener("message", async (ev) => {
        let msg;
        try {
          msg = JSON.parse(String(ev.data));
        } catch {
          return;
        }
        if (msg.type === "ready") {
          if (!settled) {
            settled = true;
            resolveReady();
          }
          if (pingTimer) clearInterval(pingTimer);
          pingTimer = setInterval(() => safeSend({ type: "ping" }), 20_000);
        } else if (msg.type === "stopped") {
          remoteStopReason = msg.reason || `Tunnel for port ${sandboxPort} stopped.`;
          console.error(`[canvas] ${remoteStopReason}`);
          process.kill(process.pid, "SIGTERM");
        } else if (msg.type === "error") fail(new Error(msg.message || "Tunnel error"));
        else if (msg.type === "req" && typeof msg.id === "string") {
          try {
            const headers = new Headers();
            for (const [k, v] of Object.entries(msg.headers || {}))
              if (!HOP_HEADERS.has(k.toLowerCase()) && typeof v === "string") headers.set(k, v);
            const localRes = await fetch(`http://127.0.0.1:${localPort}${msg.path}`, {
              method: msg.method || "GET",
              headers,
              body: msg.bodyBase64 ? Buffer.from(msg.bodyBase64, "base64") : undefined,
              redirect: "manual",
              signal: AbortSignal.timeout(40_000),
            });
            const resHeaders = {};
            localRes.headers.forEach((v, k) => {
              if (!HOP_HEADERS.has(k.toLowerCase())) resHeaders[k] = v;
            });
            safeSend({
              type: "res",
              id: msg.id,
              status: localRes.status,
              headers: resHeaders,
              bodyBase64: Buffer.from(await localRes.arrayBuffer()).toString("base64"),
            });
          } catch (err) {
            safeSend({
              type: "res",
              id: msg.id,
              status: 502,
              headers: { "content-type": "text/plain" },
              bodyBase64: Buffer.from(
                `Local http://127.0.0.1:${localPort} unreachable: ${err.message}`,
              ).toString("base64"),
            });
          }
        }
      });
    });

  await openOnce();
  return {
    tunnelId,
    wasStoppedRemotely: () => Boolean(remoteStopReason),
    close() {
      closed = true;
      if (pingTimer) {
        clearInterval(pingTimer);
        pingTimer = null;
      }
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      try {
        ws?.close();
      } catch {}
    },
  };
}

export async function runCanvasCommand({ bin, tail, showHelp, callCanvasApi }) {
  if (showHelp || tail[0] === "help" || tail[0] === "-h" || tail[0] === "--help")
    return console.log(CANVAS_HELP(bin));
  const { sub, args } = resolveCanvasSubcommand(tail);
  const ttlRaw = parseFlag(args, "--ttl");
  const ttlSeconds = ttlRaw ? Number(ttlRaw) : undefined;
  const asJson = args.includes("--json");

  if (sub === "start" || sub === "url") {
    const session = await resolveCanvasSession(callCanvasApi, ttlSeconds);
    const openUrl = pickCanvasOpenUrl(session);
    if (args.includes("--open")) openInBrowser(openUrl);
    return console.log(
      asJson
        ? JSON.stringify(session, null, 2)
        : sub === "url"
          ? openUrl
          : `Disposabl Canvas ready (${session.provider} · ${session.sandboxId})\n  URL: ${openUrl}`,
    );
  }
  if (sub === "status") {
    const st = await callCanvasApi("canvas/status", {}, 30_000);
    if (asJson) return console.log(JSON.stringify(st, null, 2));
    console.log(
      `Disposabl Canvas (${st.provider}${st.sandboxId ? ` · ${st.sandboxId}` : ""}) — ${st.state}\n  Canvas: ${st.canvasReady ? "ready" : "not running"} · Agent: ${st.activeAgent ? "active" : "idle"} · Tunnels: ${st.tunnels.length ? st.tunnels.join(", ") : "none"}`,
    );
    for (const it of st.slots || [])
      console.log(
        `  ${it.id.padEnd(18)} ${it.status.padEnd(8)} ${(it.appLabel ?? "Blank Home").padEnd(16)}${it.posture ? ` [${it.posture}]` : ""}`,
      );
    return;
  }
  if (sub === "stop") {
    const portFlag = parseFlag(args, "--port");
    const payload = portFlag
      ? { port: parsePortArg(portFlag), keepSlots: args.includes("--keep-slots") }
      : { force: args.includes("--force") };
    const res = await callCanvasApi("canvas/stop", payload, 60_000);
    if (!res.ok) process.exitCode = 1;
    if (asJson) return console.log(JSON.stringify(res, null, 2));
    if (!res.ok) return console.error(res.reason || "Failed to stop Disposabl Canvas.");
    if (portFlag)
      return console.log(
        res.reason === "already_stopped" || res.reason === "not_running"
          ? `Sandbox is already stopped (no active tunnel on :${payload.port}).`
          : res.disconnected
            ? `Disconnected tunnel on :${payload.port}.`
            : `No active tunnel on :${payload.port}.`,
      );
    return console.log(
      res.stopped
        ? "Disposabl Canvas sandbox stopped (compute billing paused)."
        : "Disposabl Canvas sandbox was already stopped.",
    );
  }

  const isKnownSessionSub =
    sub === "load" || sub === "clear" || sub === "capture" || sub === "record";
  const validatedSlots =
    sub === "load" || sub === "clear" || sub === "capture"
      ? validateSlotSelector(parseFlag(args, "--slots", true))
      : undefined;
  const parsedSim = !isKnownSessionSub ? parseSimPassthroughArgs(tail) : undefined;
  if (parsedSim) {
    if (parsedSim.slots !== undefined) parsedSim.slots = validateSlotSelector(parsedSim.slots);
    if (!parsedSim.args.length) return console.log(CANVAS_HELP(bin));
  }

  const session = await resolveCanvasSession(callCanvasApi, ttlSeconds);
  if (sub === "load") {
    const firstArg = args[0] && !args[0].startsWith("--") ? args[0] : undefined;
    const isUrl = Boolean(firstArg && /^https?:\/\//i.test(firstArg));
    const localPort = isUrl ? null : firstArg ? parsePortArg(firstArg) : await detectLocalPort();
    if (!isUrl && !localPort)
      throw new Error(
        `No local dev server found on ports ${DEFAULT_PORTS.join(", ")}. Pass a port or URL, e.g. \`${bin} canvas load 3100\`.`,
      );
    const appName = parseFlag(args, "--app-name");
    const openUrl = pickCanvasOpenUrl(session);
    if (isUrl) {
      const res = await canvasFetch(
        session,
        "/api/load",
        { target: firstArg, slots: validatedSlots, ...(appName ? { appName } : {}) },
        180_000,
      );
      if (!args.includes("--no-open")) openInBrowser(openUrl);
      return console.log(JSON.stringify({ canvasUrl: openUrl, ...res }, null, 2));
    }
    const sandboxPort =
      localPort >= 3000 && localPort <= 9999 && localPort !== 7670 && localPort !== 7668
        ? localPort
        : 3100;
    const tunnel = await connectReverseTunnel(session, localPort, sandboxPort);
    const hb = setInterval(() => {
      callCanvasApi("canvas/heartbeat", ttlSeconds ? { ttlSeconds } : {}, 30_000).catch(() => {});
    }, 5 * 60_000);
    let cleanupPromise = null;
    const cleanup = () =>
      (cleanupPromise ??= (async () => {
        clearInterval(hb);
        const stoppedRemotely = tunnel.wasStoppedRemotely();
        tunnel.close();
        if (!stoppedRemotely) {
          await canvasFetch(
            session,
            "/api/tunnel/stop",
            { port: sandboxPort, tunnelId: tunnel.tunnelId, clearSlots: true },
            10_000,
          ).catch(() => {});
          await callCanvasApi("canvas/stop", {}, 15_000).catch(() => {});
        }
      })());
    for (const sig of ["SIGINT", "SIGTERM"])
      process.on(sig, () => {
        cleanup().finally(() => process.exit(0));
      });
    console.error(`[canvas] tunnel http://127.0.0.1:${localPort} → sandbox :${sandboxPort}`);
    try {
      await canvasFetch(
        session,
        "/api/load",
        { target: String(sandboxPort), slots: validatedSlots, ...(appName ? { appName } : {}) },
        180_000,
      );
    } catch (err) {
      await cleanup();
      throw err;
    }
    if (!args.includes("--no-open")) openInBrowser(openUrl);
    console.log(
      `Disposabl Canvas live: ${openUrl}\nStreaming http://127.0.0.1:${localPort} — press Ctrl+C to disconnect.`,
    );
    return new Promise(() => {});
  }
  if (sub === "clear")
    return console.log(
      JSON.stringify(
        await canvasFetch(session, "/api/clear", { slots: validatedSlots }, 120_000),
        null,
        2,
      ),
    );
  if (sub === "capture") {
    const outDir = resolve(parseFlag(args, "--dir") || "./disposabl-canvas-shots");
    const res = await canvasFetch(
      session,
      "/api/capture",
      { slots: validatedSlots, fresh: args.includes("--fresh"), includeData: true },
      180_000,
    );
    mkdirSync(outDir, { recursive: true });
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
    const res = await canvasFetch(
      session,
      "/api/record",
      { id, duration, includeData: true },
      (duration + 40) * 1000,
    );
    mkdirSync(dirname(output), { recursive: true });
    if (res.dataBase64) writeFileSync(output, Buffer.from(res.dataBase64, "base64"));
    return console.log(`${res.id}\t${output}\t(${Math.round((res.bytes || 0) / 1024)} KB)`);
  }

  const res = await canvasFetch(session, "/api/sim", parsedSim, 120_000);
  if (res.results?.length === 1) {
    const out = (res.results[0].output || "").trim();
    if (out) console.log(out);
  } else
    for (const r of res.results || [])
      console.log(`=== ${r.id} ===\n${(r.output || "").trim() || "(no output)"}`);
  if (!res.ok) process.exitCode = 1;
}

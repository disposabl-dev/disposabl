import { encodeUtf8Base64 } from "../lib/core";

export const CANVAS_STUDIO_PROXY_PORT = 7672;
export const CANVAS_STUDIO_PROXY_VERSION = "v5";
export const CANVAS_STUDIO_PROXY_MARKER = `# disposabl-canvas-studio-proxy ${CANVAS_STUDIO_PROXY_VERSION}`;
export const CANVAS_STUDIO_PROXY_PATH = "/tmp/disposabl-canvas-studio-proxy.mjs";
export const CANVAS_STUDIO_PROXY_PID_FILE = "/tmp/disposabl-canvas-studio-proxy.pid";
export const CANVAS_STUDIO_PREVIEW_CACHE_FILE = "/dev/shm/.disposabl-canvas-studio-preview.json";
export const CANVAS_STUDIO_FRAME_ANCESTORS =
  "'self' https://disposabl.dev https://www.disposabl.dev https://*.disposabl.dev https://*.convex.site http://localhost:* http://127.0.0.1:*";

const quoteShell = (val: string) => `'${val.replace(/'/g, "'\\''")}'`;

/**
 * Self-contained reverse proxy (port 7672) that exposes the active
 * `@disposabl/kit` infinite Canvas board inside a running sandbox for embedding
 * in disposabl.dev (Web iframe + native iOS/Android/macOS WebView).
 *
 * Security invariants:
 * - Boat uses loopback. Cubicle routes authenticated requests to the guest interface.
 * - Only the assigned private preview host may reach the Cubicle listener remotely.
 * - Injects the local board's `X-Canvas-Token` + loopback `Host`/`Cookie` only on upstream loopback calls.
 * - Replaces `X-Frame-Options: DENY` with a strict `Content-Security-Policy: frame-ancestors ...` allowlist.
 * - Proxies `/__dev__/<port>` ONLY to the exact `devPort` currently owned by the active Canvas board.
 */
export const CANVAS_STUDIO_PROXY_SCRIPT = `#!/usr/bin/env node
// ${CANVAS_STUDIO_PROXY_MARKER}
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import { basename, join, resolve } from "node:path";

const PORT = Number(process.env.CANVAS_STUDIO_PROXY_PORT || ${CANVAS_STUDIO_PROXY_PORT});
const PID_FILE = process.env.CANVAS_STUDIO_PROXY_PID_FILE || ${JSON.stringify(CANVAS_STUDIO_PROXY_PID_FILE)};
const VERSION = ${JSON.stringify(CANVAS_STUDIO_PROXY_VERSION)};
const FRAME_ANCESTORS = ${JSON.stringify(CANVAS_STUDIO_FRAME_ANCESTORS)};
const HOME = os.homedir();
const CUBICLE_HOST = process.env.CANVAS_STUDIO_CUBICLE_HOST || "";
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".bun",
  ".cache",
  ".peach",
  ".npm",
  ".local",
  ".config",
  ".one",
  "dist",
  "build",
]);
const RESERVED_PORTS = new Set([7668, 7670, PORT]);
const HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

let preferred = { appSlug: null, repoName: null };
let activeBoardPort = null;
let allowedDevPort = null;
const BOARD_CACHE_TTL_MS = 3000;
let cachedBoard = null;
let cachedBoardAt = 0;
const startingWorkspaces = new Map();

function invalidateBoardCache() {
  cachedBoard = null;
  cachedBoardAt = 0;
}

function hasPreferred() {
  return Boolean(norm(preferred.appSlug) || norm(preferred.repoName));
}

const norm = (s) =>
  String(s || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function walkInstances(root, depth = 0, out = []) {
  if (depth > 5 || !existsSync(root)) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  const canvasDir = join(root, ".disposabl", "canvas");
  if (existsSync(canvasDir)) {
    try {
      for (const appEnt of readdirSync(canvasDir, { withFileTypes: true })) {
        if (!appEnt.isDirectory()) continue;
        const instPath = join(canvasDir, appEnt.name, "instance.json");
        if (!existsSync(instPath)) continue;
        try {
          const st = statSync(instPath);
          const raw = JSON.parse(readFileSync(instPath, "utf8"));
          const port = Number(raw?.port);
          const pid = Number(raw?.pid);
          const authToken = typeof raw?.authToken === "string" ? raw.authToken : "";
          if (
            Number.isInteger(port) &&
            port >= 8300 &&
            port <= 9399 &&
            authToken &&
            isPidAlive(pid)
          ) {
            out.push({
              appId: typeof raw.appId === "string" ? raw.appId : appEnt.name,
              port,
              pid,
              authToken,
              devPort: Number.isInteger(Number(raw.devPort)) ? Number(raw.devPort) : null,
              workspaceDir: root,
              mtimeMs: st.mtimeMs,
            });
          }
        } catch {
          /* ignore unreadable instance */
        }
      }
    } catch {
      /* ignore */
    }
  }
  if (depth >= 4) return out;
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith(".") || SKIP_DIRS.has(ent.name)) continue;
    walkInstances(join(root, ent.name), depth + 1, out);
  }
  return out;
}

function walkWorkspaces(root, depth = 0, out = []) {
  if (depth > 3 || !existsSync(root)) return out;
  const kitEntry =
    [
      join(root, "node_modules", "@disposabl", "kit", "canvas", "index.mjs"),
      join(root, "packages", "disposabl-kit", "canvas", "index.mjs"),
    ].find((p) => existsSync(p)) || null;
  if (kitEntry) {
    let cfgSlug = "";
    let cfgName = "";
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(root).mtimeMs;
    } catch {}
    for (const cfgPath of [join(root, "disposabl.json"), join(root, "apps", "app", "disposabl.json")]) {
      if (!existsSync(cfgPath)) continue;
      try {
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        cfgSlug = String(cfg?.slug || cfg?.appId || "");
        cfgName = String(cfg?.name || "");
        mtimeMs = Math.max(mtimeMs, statSync(cfgPath).mtimeMs);
        break;
      } catch {}
    }
    out.push({
      dir: root,
      kitEntry,
      slug: cfgSlug,
      name: cfgName,
      folder: basename(root),
      mtimeMs,
    });
    return out;
  }
  if (depth >= 3) return out;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith(".") || SKIP_DIRS.has(ent.name)) continue;
    walkWorkspaces(join(root, ent.name), depth + 1, out);
  }
  return out;
}

function scoreMatch(candidateKeys, pref) {
  const wanted = [norm(pref.appSlug), norm(pref.repoName)].filter(Boolean);
  if (!wanted.length) return 0;
  const keys = candidateKeys.map(norm).filter(Boolean);
  for (const w of wanted) {
    if (keys.includes(w)) return 2;
  }
  for (const w of wanted) {
    if (keys.some((k) => k.includes(w) || w.includes(k))) return 1;
  }
  return 0;
}

async function probeBoardHealth(port) {
  try {
    const res = await fetch(\`http://127.0.0.1:\${port}/api/health\`, {
      signal: AbortSignal.timeout(1200),
    });
    if (!res.ok) return false;
    const data = await res.json().catch(() => null);
    return data?.ok === true;
  } catch {
    return false;
  }
}

async function findActiveBoard({ bypassCache = false } = {}) {
  if (!bypassCache && cachedBoard && Date.now() - cachedBoardAt < BOARD_CACHE_TTL_MS) {
    return cachedBoard;
  }
  const searchRoots = [join(HOME, "workspace"), HOME];
  const seen = new Set();
  const candidates = [];
  for (const root of searchRoots) {
    for (const inst of walkInstances(root)) {
      const k = \`\${inst.port}:\${inst.appId}\`;
      if (seen.has(k)) continue;
      seen.add(k);
      candidates.push(inst);
    }
  }
  candidates.sort((a, b) => {
    const sa = scoreMatch([a.appId, basename(a.workspaceDir)], preferred);
    const sb = scoreMatch([b.appId, basename(b.workspaceDir)], preferred);
    if (sb !== sa) return sb - sa;
    return b.mtimeMs - a.mtimeMs;
  });
  for (const c of candidates) {
    if (await probeBoardHealth(c.port)) {
      if (activeBoardPort !== c.port) {
        activeBoardPort = c.port;
        allowedDevPort = c.devPort && !RESERVED_PORTS.has(c.devPort) ? c.devPort : null;
      } else if (c.devPort && !RESERVED_PORTS.has(c.devPort)) {
        allowedDevPort = c.devPort;
      }
      cachedBoard = c;
      cachedBoardAt = Date.now();
      return c;
    }
  }
  invalidateBoardCache();
  return null;
}

function findBestWorkspace() {
  const searchRoots = [join(HOME, "workspace"), HOME];
  const seen = new Set();
  const list = [];
  for (const root of searchRoots) {
    for (const w of walkWorkspaces(root)) {
      const abs = resolve(w.dir);
      if (seen.has(abs)) continue;
      seen.add(abs);
      list.push(w);
    }
  }
  list.sort((a, b) => {
    const sa = scoreMatch([a.slug, a.name, a.folder], preferred);
    const sb = scoreMatch([b.slug, b.name, b.folder], preferred);
    if (sb !== sa) return sb - sa;
    return b.mtimeMs - a.mtimeMs;
  });
  return list[0] || null;
}

function isAnyStarting() {
  const now = Date.now();
  for (const [k, ts] of startingWorkspaces) {
    if (now - ts > 45_000) startingWorkspaces.delete(k);
  }
  return startingWorkspaces.size > 0;
}

function maybeStartBoard(ws) {
  if (!ws) return false;
  const now = Date.now();
  const prev = startingWorkspaces.get(ws.dir);
  if (prev && now - prev < 45_000) return true;
  startingWorkspaces.set(ws.dir, now);
  let logFd = null;
  try {
    logFd = openSync("/tmp/disposabl-canvas-studio.log", "a");
    const child = spawn(process.execPath, [ws.kitEntry, "open", "--no-open"], {
      cwd: ws.dir,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: { ...process.env, BROWSER: "none" },
    });
    child.on("error", () => {
      startingWorkspaces.delete(ws.dir);
    });
    child.unref();
    return true;
  } catch {
    startingWorkspaces.delete(ws.dir);
    return false;
  } finally {
    if (logFd !== null) {
      try {
        closeSync(logFd);
      } catch {}
    }
  }
}

function extractLoopbackPort(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  try {
    const u = new URL(rawUrl);
    if (u.hostname !== "127.0.0.1" && u.hostname !== "localhost") return null;
    const p = Number(u.port);
    if (!Number.isInteger(p) || p < 3000 || p > 9999 || RESERVED_PORTS.has(p)) return null;
    return p;
  } catch {
    return null;
  }
}

function rewriteLoopbackUrl(rawUrl) {
  const port = extractLoopbackPort(rawUrl);
  if (!port) return rawUrl;
  allowedDevPort = port;
  const u = new URL(rawUrl);
  return \`/__dev__/\${port}\${u.pathname === "/" ? "" : u.pathname}\${u.search}\${u.hash}\`;
}

function rewriteLiveTarget(json) {
  if (!json || typeof json !== "object") return json;
  const devUrl = rewriteLoopbackUrl(json.devUrl);
  // Browser-local Peach URLs resolve on the viewer's machine. Use the kit's
  // remote controls and /api/interact in the guest instead.
  if (json.liveKind === "peach") {
    return { ...json, devUrl, liveKind: "remote-sandbox", liveUrl: null, interactive: false };
  }
  return { ...json, devUrl, liveUrl: rewriteLoopbackUrl(json.liveUrl) };
}

function readBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolveBody, rejectBody) => {
    const chunks = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.byteLength;
      if (total > maxBytes) {
        req.destroy();
        rejectBody(new Error("Body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolveBody(Buffer.concat(chunks)));
    req.on("error", rejectBody);
  });
}

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": \`frame-ancestors \${FRAME_ANCESTORS}\`,
  });
  res.end(body);
}

const STANDBY_HTML = \`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>Disposabl Canvas</title>
<style>
  :root { color-scheme: light dark; --bg: light-dark(#f8f7f5, #0b0c0e); --fg: light-dark(#101a32, #f8f5ef); --muted: light-dark(#55606e, #8f96a4); --ring: light-dark(rgba(16,26,50,.12), rgba(248,245,239,.14)); --accent: light-dark(#be2e21, #ff6b57); }
  * { box-sizing: border-box; }
  html, body { margin: 0; width: 100%; height: 100%; background: var(--bg); color: var(--fg); font-family: -apple-system, BlinkMacSystemFont, "Inter", system-ui, sans-serif; display: flex; align-items: center; justify-content: center; }
  .box { display: flex; flex-direction: column; align-items: center; gap: 12px; padding: 24px; text-align: center; max-width: 320px; }
  .spin { width: 22px; height: 22px; border-radius: 999px; border: 2px solid var(--ring); border-top-color: var(--accent); animation: r .8s linear infinite; }
  .title { font-size: 14px; font-weight: 600; }
  .sub { font-size: 12.5px; line-height: 1.5; color: var(--muted); }
  @keyframes r { to { transform: rotate(360deg); } }
</style>
</head>
<body>
  <div class="box">
    <div class="spin"></div>
    <div class="title" id="t">Starting Disposabl Canvas</div>
    <div class="sub" id="s">Connecting to your sandbox workspace…</div>
  </div>
  <script>
    const poll = async () => {
      try {
        const r = await fetch("/__proxy_health", { cache: "no-store" });
        const d = await r.json();
        if (d && d.boardReady) { location.reload(); return; }
        if (d && !d.workspaceFound) {
          document.getElementById("t").textContent = "Sandbox ready";
          document.getElementById("s").textContent = "Canvas will appear automatically once your app workspace is created.";
        }
      } catch {}
      setTimeout(poll, 2000);
    };
    setTimeout(poll, 1500);
  </script>
</body>
</html>\`;

function proxyToUpstream(req, res, { port, pathAndQuery, extraHeaders = {}, transformJson }) {
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    const lk = k.toLowerCase();
    if (HOP_HEADERS.has(lk) || lk === "host" || lk === "accept-encoding" || lk === "origin" || lk === "sec-fetch-site") continue;
    if (lk === "cookie" || lk === "authorization" || lk === "x-cubicle-preview-token") continue;
    if (v !== undefined) headers[k] = v;
  }
  headers.host = \`127.0.0.1:\${port}\`;
  if (req.headers.origin) headers.origin = \`http://127.0.0.1:\${port}\`;
  headers["sec-fetch-site"] = "same-origin";
  Object.assign(headers, extraHeaders);

  const reqPath = pathAndQuery.split("?")[0];
  const isStream = reqPath === "/api/events" || reqPath === "/api/live/stream";

  const upReq = http.request(
    {
      hostname: "127.0.0.1",
      port,
      method: req.method,
      path: pathAndQuery,
      headers,
      timeout: isStream ? 0 : /^\\/api\\/(sync|interact)\\b/.test(pathAndQuery) ? 180_000 : 30_000,
    },
    (upRes) => {
      if ((upRes.statusCode || 200) === 502) invalidateBoardCache();
      const outHeaders = {};
      for (const [k, v] of Object.entries(upRes.headers)) {
        const lk = k.toLowerCase();
        if (
          HOP_HEADERS.has(lk) ||
          lk === "x-frame-options" ||
          lk === "cross-origin-opener-policy" ||
          lk === "cross-origin-embedder-policy" ||
          lk === "cross-origin-resource-policy" ||
          lk === "set-cookie" ||
          lk === "content-security-policy" ||
          lk === "content-length"
        ) {
          continue;
        }
        if (v !== undefined) outHeaders[k] = v;
      }
      outHeaders["Content-Security-Policy"] = \`frame-ancestors \${FRAME_ANCESTORS}\`;
      outHeaders["X-Content-Type-Options"] = "nosniff";
      outHeaders["Referrer-Policy"] = "same-origin";
      if (isStream) {
        outHeaders["X-Accel-Buffering"] = "no";
      }

      if (transformJson && String(upRes.headers["content-type"] || "").includes("application/json")) {
        const chunks = [];
        upRes.on("data", (c) => chunks.push(c));
        upRes.on("end", () => {
          let buf = Buffer.concat(chunks);
          try {
            const parsed = JSON.parse(buf.toString("utf8"));
            const updated = transformJson(parsed);
            buf = Buffer.from(JSON.stringify(updated), "utf8");
          } catch {
            /* preserve original body */
          }
          outHeaders["Content-Length"] = String(buf.byteLength);
          res.writeHead(upRes.statusCode || 200, outHeaders);
          res.end(buf);
        });
        return;
      }
      res.writeHead(upRes.statusCode || 200, outHeaders);
      if (isStream && typeof res.flushHeaders === "function") res.flushHeaders();
      upRes.pipe(res);
    },
  );
  if (isStream) {
    upReq.setTimeout(0);
    res.on("close", () => {
      if (!res.writableEnded) upReq.destroy();
    });
  } else {
    upReq.on("timeout", () => upReq.destroy(new Error("Upstream timed out")));
  }
  upReq.on("error", () => {
    invalidateBoardCache();
    if (!res.headersSent) sendJson(res, 502, { error: "Canvas upstream unavailable" });
  });
  req.pipe(upReq);
}

async function resolveActiveBoardOrStart({ autoStart = false } = {}) {
  const board = await findActiveBoard();
  const ws = findBestWorkspace();
  if (board) {
    const boardScore = scoreMatch([board.appId, basename(board.workspaceDir)], preferred);
    const wsScore = ws ? scoreMatch([ws.slug, ws.name, ws.folder], preferred) : 0;
    if (hasPreferred() && ws && wsScore > boardScore) {
      activeBoardPort = null;
      allowedDevPort = null;
      invalidateBoardCache();
      const boardStarting = maybeStartBoard(ws);
      return { board: null, ws, boardStarting: Boolean(boardStarting) };
    }
    return { board, ws, boardStarting: false };
  }
  let boardStarting = isAnyStarting();
  if (autoStart && ws) boardStarting = maybeStartBoard(ws);
  return { board: null, ws, boardStarting };
}

async function getStatusPayload({ autoStart = false } = {}) {
  const { board, ws, boardStarting } = await resolveActiveBoardOrStart({ autoStart });
  if (board) {
    return {
      ok: true,
      version: VERSION,
      cubicleHost: CUBICLE_HOST,
      pid: process.pid,
      boardReady: true,
      boardStarting: false,
      appId: board.appId,
      port: board.port,
      devPort: allowedDevPort,
      workspaceFound: true,
    };
  }
  return {
    ok: true,
    version: VERSION,
    cubicleHost: CUBICLE_HOST,
    pid: process.pid,
    boardReady: false,
    boardStarting,
    appId: null,
    port: null,
    devPort: allowedDevPort,
    workspaceFound: Boolean(ws),
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const p = url.pathname;
    const local = req.socket.remoteAddress === "127.0.0.1";
    if (!local && (
      !CUBICLE_HOST || req.headers.host !== CUBICLE_HOST ||
      req.headers["x-forwarded-proto"] !== "https" || p === "/__proxy_select" ||
      (req.method !== "GET" && req.headers.origin && req.headers.origin !== "https://" + CUBICLE_HOST)
    )) {
      return sendJson(res, 403, { error: "Invalid Canvas preview request" });
    }
    if (p === "/__proxy_health" && req.method === "GET") {
      return sendJson(res, 200, await getStatusPayload({ autoStart: false }));
    }
    if (p === "/__proxy_select" && req.method === "POST") {
      const raw = await readBody(req).catch(() => Buffer.alloc(0));
      let body = {};
      try {
        body = raw.length ? JSON.parse(raw.toString("utf8")) : {};
      } catch {}
      if (typeof body.appSlug === "string") preferred.appSlug = body.appSlug.trim() || null;
      if (typeof body.repoName === "string") preferred.repoName = body.repoName.trim() || null;
      invalidateBoardCache();
      return sendJson(res, 200, await getStatusPayload({ autoStart: body.autoStart !== false }));
    }

    const devMatch = /^\\/__dev__\\/(\\d+)(\\/.*)?$/.exec(p);
    if (devMatch) {
      if (!allowedDevPort) await resolveActiveBoardOrStart({ autoStart: false });
      const devPort = Number(devMatch[1]);
      if (!allowedDevPort || devPort !== allowedDevPort || RESERVED_PORTS.has(devPort)) {
        return sendJson(res, 403, { error: "Dev server port not active" });
      }
      const rest = (devMatch[2] || "/") + url.search;
      return proxyToUpstream(req, res, { port: devPort, pathAndQuery: rest });
    }

    // The @disposabl/kit Canvas board serves only GET / and /api/*, so any other
    // root-relative asset path (JS/CSS/fonts/chunks/Vite modules) belongs to the
    // active dev server without depending on a Referer header.
    if (p !== "/" && !p.startsWith("/api/") && !p.startsWith("/__proxy")) {
      if (!allowedDevPort) await resolveActiveBoardOrStart({ autoStart: false });
      if (allowedDevPort) {
        return proxyToUpstream(req, res, {
          port: allowedDevPort,
          pathAndQuery: p + url.search,
        });
      }
    }

    const { board } = await resolveActiveBoardOrStart({ autoStart: true });
    if (!board) {
      if (req.method === "GET" && p === "/") {
        const body = Buffer.from(STANDBY_HTML, "utf8");
        res.writeHead(200, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": body.byteLength,
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
          "Referrer-Policy": "same-origin",
          "Content-Security-Policy": \`frame-ancestors \${FRAME_ANCESTORS}\`,
        });
        return res.end(body);
      }
      return sendJson(res, 503, { error: "Canvas board is starting" });
    }

    return proxyToUpstream(req, res, {
      port: board.port,
      pathAndQuery: p + url.search,
      extraHeaders: {
        "x-canvas-token": board.authToken,
        cookie: \`canvas_token_\${board.port}=\${board.authToken}\`,
      },
      transformJson:
        p === "/api/dev-server/ensure"
          ? rewriteLiveTarget
          : p === "/api/state"
            ? (json) => {
                const dp = extractLoopbackPort(json?.devUrl);
                if (dp) {
                  allowedDevPort = dp;
                  return { ...json, devUrl: rewriteLoopbackUrl(json.devUrl) };
                }
                return json;
              }
            : undefined,
    });
  } catch {
    if (!res.headersSent) sendJson(res, 500, { error: "Canvas proxy error" });
  }
});

server.listen(PORT, CUBICLE_HOST ? "0.0.0.0" : "127.0.0.1", () => {
  try {
    writeFileSync(PID_FILE, String(process.pid), "utf8");
  } catch {}
});
`;

export function buildEnsureStudioProxyCommand(opts?: {
  appSlug?: string;
  repoName?: string;
  cubicleHost?: string;
}): string {
  const b64 = encodeUtf8Base64(CANVAS_STUDIO_PROXY_SCRIPT);
  const selectPayload = JSON.stringify({
    ...(opts?.appSlug ? { appSlug: opts.appSlug } : {}),
    ...(opts?.repoName ? { repoName: opts.repoName } : {}),
    autoStart: true,
  });
  return [
    "set -euo pipefail",
    `PROXY_PATH=${quoteShell(CANVAS_STUDIO_PROXY_PATH)}`,
    `PID_FILE=${quoteShell(CANVAS_STUDIO_PROXY_PID_FILE)}`,
    `PORT=${CANVAS_STUDIO_PROXY_PORT}`,
    `VER=${quoteShell(CANVAS_STUDIO_PROXY_VERSION)}`,
    `export CANVAS_STUDIO_CUBICLE_HOST=${quoteShell(opts?.cubicleHost ?? "")}`,
    `health() { curl -sf --max-time 2 "http://127.0.0.1:$PORT/__proxy_health" 2>/dev/null || true; }`,
    `current_proxy() { printf '%s' "$H" | grep -Fq "\\"version\\":\\"$VER\\"" && printf '%s' "$H" | grep -Fq "\\"cubicleHost\\":\\"$CANVAS_STUDIO_CUBICLE_HOST\\""; }`,
    `stop_old_proxy() {`,
    `  local pid="$1"`,
    `  [ -n "$pid" ] || return 0`,
    `  case "$pid" in (*[!0-9]*) return 0 ;; esac`,
    `  [ "$pid" != "$$" ] || return 0`,
    `  local cmd=""`,
    `  if [ -r "/proc/$pid/cmdline" ]; then cmd="$(tr '\\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"; else cmd="$(ps -p "$pid" -o args= 2>/dev/null || true)"; fi`,
    `  case "$cmd" in (*disposabl-canvas-studio-proxy.mjs*)`,
    `    kill "$pid" 2>/dev/null || true`,
    `    for _ in $(seq 1 15); do kill -0 "$pid" 2>/dev/null || break; sleep 0.1; done`,
    `    if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi`,
    `    ;;`,
    `  esac`,
    `}`,
    `H="$(health)"`,
    `if ! current_proxy; then`,
    `  exec 9>/tmp/disposabl-canvas-studio-proxy.lock`,
    `  if command -v flock >/dev/null 2>&1; then flock -w 10 9 || true; fi`,
    `  H="$(health)"`,
    `  if ! current_proxy; then`,
    `    FILE_PID=""`,
    `    if [ -r "$PID_FILE" ]; then FILE_PID="$(tr -dc '0-9' < "$PID_FILE" 2>/dev/null || true)"; fi`,
    `    HEALTH_PID="$(printf '%s' "$H" | sed -n 's/.*"pid":\\([0-9][0-9]*\\).*/\\1/p')"`,
    `    stop_old_proxy "$FILE_PID"`,
    `    if [ -n "$HEALTH_PID" ] && [ "$HEALTH_PID" != "$FILE_PID" ]; then stop_old_proxy "$HEALTH_PID"; fi`,
    `    printf '%s' ${quoteShell(b64)} | base64 -d > "$PROXY_PATH.tmp"`,
    `    chmod 0755 "$PROXY_PATH.tmp" && mv -f "$PROXY_PATH.tmp" "$PROXY_PATH"`,
    `    BIN="$(command -v node || command -v bun)"`,
    `    nohup "$BIN" "$PROXY_PATH" >/tmp/disposabl-canvas-studio-proxy.log 2>&1 </dev/null 9>&- &`,
    `    printf '%s' "$!" > "$PID_FILE"`,
    `    for _ in $(seq 1 20); do H="$(health)"; printf '%s' "$H" | grep -Fq '"ok":true' && break; sleep 0.2; done`,
    `  fi`,
    `fi`,
    `H="$(health)" && current_proxy || exit 1`,
    `curl -sf --max-time 8 -X POST "http://127.0.0.1:$PORT/__proxy_select" -H 'Content-Type: application/json' -d ${quoteShell(selectPayload)}`,
  ].join("\n");
}

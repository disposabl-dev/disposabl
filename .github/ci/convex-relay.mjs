import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const audience = "https://www.disposabl.dev/github/convex";
const config = await Bun.file(`${process.env.GITHUB_WORKSPACE}/disposabl.json`).json();
if (config.serviceOrigin !== "https://www.disposabl.dev") throw new Error("Expected the Disposabl deployment service.");
const endpoint = config.serviceOrigin + "/github/convex";
const cachePath = join(process.env.RUNNER_TEMP || "/tmp", "convex-relay-session.json");
const cloudPattern = /^https:\/\/[a-z0-9-]+\.convex\.cloud$/;

const [command, method, name, ...extra] = process.argv.slice(2);
const isOrigins = command === "origins";
const isEnv = command === "env" && ["get", "set"].includes(method) && Boolean(name) && !extra.length;
const isRun = command === "run" && Boolean(method);
if (!isOrigins && !isEnv && !isRun) {
  throw new Error("Expected origins, env, or a command to run with the Convex relay.");
}

function isValidSession(data) {
  return Boolean(
    data &&
    typeof data === "object" &&
    typeof data.session === "string" &&
    data.session.length > 0 &&
    typeof data.cloud === "string" &&
    cloudPattern.test(data.cloud) &&
    typeof data.site === "string" &&
    data.site === data.cloud.replace(/\.cloud$/, ".site") &&
    typeof data.expiresAt === "number" &&
    Number.isFinite(data.expiresAt),
  );
}

function readCachedSession() {
  try {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8"));
    if (isValidSession(parsed) && parsed.expiresAt > Date.now() + 60_000) {
      return {
        session: parsed.session,
        cloud: parsed.cloud,
        site: parsed.site,
        expiresAt: parsed.expiresAt,
      };
    }
  } catch {}
  return null;
}

function writeCachedSession(data) {
  const dir = dirname(cachePath);
  const tmpPath = join(dir, `.convex-relay-session.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(data), { mode: 0o600 });
    chmodSync(tmpPath, 0o600);
    renameSync(tmpPath, cachePath);
  } catch {
    try { unlinkSync(tmpPath); } catch {}
  }
}

function clearCachedSession() {
  try { unlinkSync(cachePath); } catch {}
}

async function authorize() {
  const authUrl = new URL(process.env.ACTIONS_ID_TOKEN_REQUEST_URL);
  authUrl.searchParams.set("audience", audience);
  const oidc = await fetch(authUrl, {
    headers: { Authorization: "Bearer " + process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN },
    redirect: "error", signal: AbortSignal.timeout(15000),
  });
  if (!oidc.ok) throw new Error(`GitHub deployment identity failed (HTTP ${oidc.status}).`);
  const { value: identity } = await oidc.json();
  const authorized = await fetch(endpoint, {
    method: "POST", headers: { Authorization: "Bearer " + identity },
    redirect: "error", signal: AbortSignal.timeout(30000),
  });
  if (!authorized.ok) throw new Error(`Disposabl deployment authorization failed (HTTP ${authorized.status}).`);
  const raw = await authorized.json();
  const { session, cloud, site } = raw;
  if (typeof session !== "string" || !session || !cloudPattern.test(cloud) ||
    site !== cloud.replace(/\.cloud$/, ".site")) throw new Error("Invalid Disposabl deployment targets.");
  const expiresAt = typeof raw.expiresAt === "number" && Number.isFinite(raw.expiresAt)
    ? raw.expiresAt
    : Date.now() + 10 * 60_000;
  const auth = { session, cloud, site, expiresAt };
  if (auth.expiresAt > Date.now() + 60_000) writeCachedSession(auth);
  return auth;
}

let auth = readCachedSession() ?? await authorize();
let refreshing = null;

async function refreshAuth(failedSession) {
  if (auth.session !== failedSession) return;
  if (!refreshing) {
    refreshing = (async () => {
      clearCachedSession();
      auth = await authorize();
    })().finally(() => { refreshing = null; });
  }
  await refreshing;
}

const relay = (operation, body, compressed = false) => fetch(endpoint, {
  method: "POST", redirect: "error", signal: AbortSignal.timeout(120000),
  headers: {
    Authorization: "Bearer " + auth.session, "X-Disposabl-Operation": operation,
    ...(compressed ? { "X-Disposabl-Encoding": "br" } : {}),
  },
  body,
});

if (isOrigins) {
  console.log(auth.cloud);
  console.log(auth.site);
} else if (isEnv) {
  const value = method === "set" ? (await Bun.stdin.text()).trimEnd() : undefined;
  const payload = JSON.stringify({ name, value });
  const usedSession = auth.session;
  let response = await relay("env", payload);
  if (response.status === 401) {
    await refreshAuth(usedSession);
    response = await relay("env", payload);
  }
  if (!response.ok) throw new Error(`Convex environment ${method} failed (HTTP ${response.status}).`);
  if (method === "get") console.log((await response.json()).value);
} else if (isRun) {
  const localKey = "disposabl_ci_" + randomBytes(32).toString("hex");
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 120,
    maxRequestBodySize: 4_000_000,
    async fetch(request) {
      const url = new URL(request.url);
      if (request.method !== "POST" || request.headers.get("Authorization") !== "Convex " + localKey || url.search) {
        return new Response(null, { status: 403 });
      }
      const rawBody = await request.arrayBuffer();
      const compressed = request.headers.get("Content-Encoding") === "br";
      const usedSession = auth.session;
      let response = await relay(url.pathname, rawBody, compressed);
      if (response.status === 401) {
        await refreshAuth(usedSession);
        response = await relay(url.pathname, rawBody, compressed);
      }
      const body = await response.text();
      return new Response(body || null, {
        status: response.status, headers: { "Content-Type": "application/json" },
      });
    },
  });
  try {
    const child = Bun.spawn(process.argv.slice(3), {
      stdin: "inherit", stdout: "inherit", stderr: "inherit",
      env: {
        ...process.env, CONVEX_SELF_HOSTED_URL: server.url.origin, CONVEX_SELF_HOSTED_ADMIN_KEY: localKey,
        CONVEX_RELAY_CLOUD: auth.cloud, CONVEX_RELAY_SITE: auth.site,
      },
    });
    process.exitCode = await child.exited;
  } finally {
    await server.stop();
  }
}

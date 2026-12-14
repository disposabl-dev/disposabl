import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const RSA_PARAMS = { name: "RSA-OAEP", hash: "SHA-256" };
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export function envPrefix(bin) {
  return String(bin || "disposabl")
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

export function isWorkspaceCheckout(pkgDir) {
  return existsSync(join(pkgDir, "../../disposabl.json"));
}

export function normalizeOrigin(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error("Expected an HTTPS origin or loopback HTTP URL, optionally ending in /api.");
  }
  const local = LOCAL_HOSTS.has(url.hostname);
  if (
    (url.protocol !== "https:" && !(local && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/(api\/?)?$/.test(url.pathname)
  ) {
    throw new Error("Expected an HTTPS origin or loopback HTTP URL, optionally ending in /api.");
  }
  return url.origin;
}

export function cloudToSiteOrigin(rawUrl) {
  const url = new URL(rawUrl);
  if (url.hostname.endsWith(".convex.cloud")) {
    url.hostname = url.hostname.replace(/\.cloud$/, ".site");
  } else if (LOCAL_HOSTS.has(url.hostname) && url.port === "3210") {
    url.port = "3211";
  }
  return normalizeOrigin(url.origin);
}

export function siteToCloudOrigin(origin, cloudOrigin) {
  const url = new URL(origin);
  if (url.hostname.endsWith(".convex.site")) {
    url.hostname = url.hostname.replace(/\.site$/, ".cloud");
    return url.origin;
  }
  if (LOCAL_HOSTS.has(url.hostname)) {
    if (url.port === "3211") url.port = "3210";
    return url.origin;
  }
  if (cloudOrigin) return normalizeOrigin(cloudOrigin);
  throw new Error("Use an API key for custom domains.");
}

export function resolveCloudOrigin({ origin, manifest, pkg, pkgDir, env = process.env }) {
  const prefix = envPrefix(manifest.bin);
  const direct = env[`${prefix}_CLOUD_ORIGIN`] || env.DISPOSABL_CLOUD_ORIGIN;
  if (direct) return normalizeOrigin(direct);

  const url = new URL(origin);
  if (url.hostname.endsWith(".convex.site") || LOCAL_HOSTS.has(url.hostname)) {
    return siteToCloudOrigin(origin);
  }

  const configuredOrigin = pkg.disposabl?.origin || manifest.defaultOrigin;
  const configuredCloud = pkg.disposabl?.cloudOrigin || manifest.defaultCloudOrigin;
  if (configuredOrigin && configuredCloud && normalizeOrigin(configuredOrigin) === origin) {
    return normalizeOrigin(configuredCloud);
  }

  if (isWorkspaceCheckout(pkgDir)) {
    const workspaceRoot = join(pkgDir, "../..");
    const rootEnv = readEnvFile(join(workspaceRoot, ".env.local"));
    const backendEnv = readEnvFile(join(workspaceRoot, "packages/backend/.env.local"));
    const cloudCandidate =
      env.VITE_CONVEX_URL ||
      env.CONVEX_URL ||
      rootEnv.VITE_CONVEX_URL ||
      rootEnv.CONVEX_URL ||
      backendEnv.CONVEX_URL;
    if (cloudCandidate) return normalizeOrigin(cloudCandidate);
  }

  return undefined;
}

function readEnvFile(file) {
  if (!existsSync(file)) return {};
  const entries = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    entries[key] = value;
  }
  return entries;
}

export function resolveOrigin({ flagOrigin, manifest, pkg, pkgDir, env = process.env }) {
  const prefix = envPrefix(manifest.bin);
  const direct =
    flagOrigin || env[`${prefix}_API_ORIGIN`] || env.DISPOSABL_API_ORIGIN;
  if (direct) return normalizeOrigin(direct);

  if (isWorkspaceCheckout(pkgDir)) {
    const workspaceRoot = join(pkgDir, "../..");
    const rootEnv = readEnvFile(join(workspaceRoot, ".env.local"));
    const backendEnv = readEnvFile(join(workspaceRoot, "packages/backend/.env.local"));
    const siteCandidate = env.CONVEX_SITE_URL || rootEnv.CONVEX_SITE_URL || backendEnv.CONVEX_SITE_URL;
    if (siteCandidate) return normalizeOrigin(siteCandidate);
    const cloudCandidate =
      env.VITE_CONVEX_URL ||
      env.CONVEX_URL ||
      rootEnv.VITE_CONVEX_URL ||
      rootEnv.CONVEX_URL ||
      backendEnv.CONVEX_URL;
    if (cloudCandidate) return cloudToSiteOrigin(cloudCandidate);
  }

  const configured = pkg.disposabl?.origin || manifest.defaultOrigin;
  if (configured) return normalizeOrigin(configured);

  throw new Error(
    `Missing API origin. Pass --origin <url>, set ${prefix}_API_ORIGIN, or configure Convex in .env.local.`,
  );
}

export function envApiKey(bin, env = process.env) {
  const prefix = envPrefix(bin);
  return env[`${prefix}_API_KEY`] || env.DISPOSABL_API_KEY || "";
}

function configDir(scheme, env = process.env) {
  const base = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(base, scheme || "disposabl");
}

function sessionFile(origin, scheme, env = process.env) {
  return join(configDir(scheme, env), `session-${Buffer.from(origin).toString("hex")}.json`);
}

function saveSession(origin, data, scheme, env = process.env) {
  const dir = configDir(scheme, env);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = sessionFile(origin, scheme, env);
  const tmp = `${target}.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(data), { mode: 0o600, flag: "wx" });
  renameSync(tmp, target);
}

export function loadSession(origin, { scheme, bin = "disposabl", env = process.env }) {
  try {
    return JSON.parse(readFileSync(sessionFile(origin, scheme, env), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error(`Not signed in. Run \`${bin} login\`.`);
  }
}

export async function convexRpc(origin, type, path, args, accessToken, cloudOriginOverride) {
  const cloudOrigin = siteToCloudOrigin(origin, cloudOriginOverride);
  const url = new URL(`/api/${type}`, cloudOrigin);
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(accessToken && { Authorization: `Bearer ${accessToken}` }),
    },
    body: JSON.stringify({ path, format: "convex_encoded_json", args: [args] }),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== "success") {
    const detail =
      typeof result?.errorMessage === "string" && result.errorMessage.trim()
        ? result.errorMessage.trim()
        : `HTTP ${response.status}`;
    throw new Error(`Request to ${path} failed (${detail}).`);
  }
  return result.value;
}

async function readHiddenPassword(promptLabel) {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, "");
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stderr = process.stderr;
    let value = "";
    stderr.write(`${promptLabel}: `);
    const wasRaw = Boolean(stdin.isRaw);
    if (typeof stdin.setRawMode === "function") stdin.setRawMode(true);
    stdin.resume();

    function cleanup() {
      stdin.removeListener("data", onData);
      if (typeof stdin.setRawMode === "function") stdin.setRawMode(wasRaw);
      stdin.pause();
    }

    function onData(chunk) {
      const str = chunk.toString("utf8");
      for (const ch of str) {
        if (ch === "\u0003") {
          cleanup();
          stderr.write("\n");
          reject(new Error("Login cancelled."));
          return;
        }
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stderr.write("\n");
          resolve(value);
          return;
        }
        if (ch === "\u007f" || ch === "\b") {
          value = value.slice(0, -1);
          continue;
        }
        value += ch;
      }
    }

    stdin.on("data", onData);
  });
}

function openUrlInBrowser(url) {
  try {
    const command =
      process.platform === "darwin"
        ? ["open", url]
        : process.platform === "win32"
          ? ["cmd", "/c", "start", "", url]
          : ["xdg-open", url];
    const child = spawn(command[0], command.slice(1), {
      stdio: "ignore",
      detached: true,
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    // URL is already printed to stderr for manual opening.
  }
}

function decodeConvexBytes(value) {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  if (value && typeof value === "object" && typeof value.$bytes === "string") {
    return Buffer.from(value.$bytes, "base64");
  }
  throw new Error("Unexpected binary payload from server.");
}

async function mintCliKey(origin, accessToken, bin, cloudOrigin) {
  const host = hostname().slice(0, 40) || "local";
  const created = await convexRpc(
    origin,
    "action",
    "platformKeys:createApiKey",
    { name: `${bin} CLI (${host})` },
    accessToken,
    cloudOrigin,
  );
  return { keyId: created.id, apiKey: created.apiKey };
}

export async function loginPassword(
  origin,
  username,
  { scheme, bin = "disposabl", name = "Disposabl", env = process.env, cloudOrigin },
) {
  const password = await readHiddenPassword(`${name} password`);
  if (!password) throw new Error("Enter a password or supply it on stdin.");
  const result = await convexRpc(
    origin,
    "mutation",
    "auth:signInWithUsernamePassword",
    {
      username,
      password,
    },
    undefined,
    cloudOrigin,
  );
  if (result.status !== "complete") {
    throw new Error(`Login failed (${result.userError?.error || "invalid credentials"}).`);
  }
  const tokens = result.tokens;
  const key = await mintCliKey(origin, tokens.accessToken, bin, cloudOrigin);
  saveSession(origin, { ...tokens, ...key }, scheme, env);
  return { origin, userId: tokens.userId };
}

export async function loginBrowser(
  origin,
  { scheme, bin = "disposabl", openBrowser = true, pollIntervalMs = 1500, env = process.env, cloudOrigin },
) {
  const { publicKey, privateKey } = await globalThis.crypto.subtle.generateKey(
    { ...RSA_PARAMS, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ["encrypt", "decrypt"],
  );
  const spki = await globalThis.crypto.subtle.exportKey("spki", publicKey);
  const device = await convexRpc(
    origin,
    "mutation",
    "auth:startDesktop",
    {
      publicKey: { $bytes: Buffer.from(spki).toString("base64") },
    },
    undefined,
    cloudOrigin,
  );

  const url = new URL("/device", origin);
  url.searchParams.set("request", device.id);
  url.searchParams.set("client", "cli");
  const formattedCode = `${device.code.slice(0, 4)}-${device.code.slice(4)}`;
  process.stderr.write(`Open this URL to sign in:\n  ${url.href}\nCode: ${formattedCode}\n`);
  if (openBrowser) openUrlInBrowser(url.href);

  let cancelled = false;
  const onSignal = () => {
    cancelled = true;
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  try {
    while (!cancelled && Date.now() < device.expiresAt) {
      const status = await convexRpc(
        origin,
        "query",
        "auth:desktopStatus",
        { request: device.id },
        undefined,
        cloudOrigin,
      );
      if (!status) throw new Error("Sign-in request expired. Try again.");
      if (status.approved) break;
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
    if (cancelled) {
      await convexRpc(
        origin,
        "mutation",
        "auth:takeDesktop",
        {
          id: device.id,
          proof: device.proof,
          cancel: true,
        },
        undefined,
        cloudOrigin,
      ).catch(() => {});
      throw new Error("Login cancelled.");
    }
    const approval = await convexRpc(
      origin,
      "mutation",
      "auth:takeDesktop",
      {
        id: device.id,
        proof: device.proof,
        cancel: false,
      },
      undefined,
      cloudOrigin,
    );
    if (!approval) throw new Error("Sign-in request expired. Try again.");

    const decrypted = await globalThis.crypto.subtle.decrypt(
      RSA_PARAMS,
      privateKey,
      decodeConvexBytes(approval.sealed),
    );
    const refreshToken = new TextDecoder().decode(decrypted);
    const rotated = await convexRpc(
      origin,
      "mutation",
      "auth:refreshSession",
      { refreshToken },
      undefined,
      cloudOrigin,
    );
    if (rotated.kind !== "rotated") throw new Error("Failed to establish session. Try again.");

    const tokens = { ...rotated.tokens, userId: approval.userId };
    const key = await mintCliKey(origin, tokens.accessToken, bin, cloudOrigin);
    saveSession(origin, { ...tokens, ...key }, scheme, env);
    return { origin, userId: approval.userId };
  } finally {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  }
}

export async function sessionToken(origin, options) {
  const session = loadSession(origin, options);
  const { accessToken, refreshToken } = session;
  const payload = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url").toString("utf8"));
  if (payload.exp * 1000 > Date.now() + 5_000) return accessToken;

  const result = await convexRpc(
    origin,
    "mutation",
    "auth:refreshSession",
    { refreshToken },
    undefined,
    options.cloudOrigin,
  );
  if (result.kind !== "rotated") {
    throw new Error(`Session expired. Run \`${options.bin || "disposabl"} login\`.`);
  }
  const updated = { ...session, ...result.tokens };
  saveSession(origin, updated, options.scheme, options.env);
  return updated.accessToken;
}

export async function resolveApiKey(origin, options) {
  const fromEnv = envApiKey(options.bin, options.env);
  if (fromEnv) return { apiKey: fromEnv, managed: false };

  const session = loadSession(origin, options);
  if (session.apiKey) return { apiKey: session.apiKey, managed: true };

  const token = await sessionToken(origin, options);
  const key = await mintCliKey(origin, token, options.bin || "disposabl", options.cloudOrigin);
  saveSession(origin, { ...session, ...key }, options.scheme, options.env);
  return { apiKey: key.apiKey, managed: true };
}

export async function rotateCliApiKey(origin, options) {
  const session = loadSession(origin, options);
  const token = await sessionToken(origin, options);
  const key = await mintCliKey(origin, token, options.bin || "disposabl", options.cloudOrigin);
  if (session.keyId) {
    await convexRpc(
      origin,
      "mutation",
      "platformKeys:revokeConnection",
      { id: session.keyId },
      token,
      options.cloudOrigin,
    ).catch(() => {});
  }
  saveSession(origin, { ...session, ...key }, options.scheme, options.env);
  return key.apiKey;
}

export async function keysRpc(origin, type, method, args, options) {
  const token = await sessionToken(origin, options);
  return convexRpc(origin, type, `platformKeys:${method}`, args, token, options.cloudOrigin);
}

export async function logout(origin, options) {
  const session = loadSession(origin, options);
  if (session.keyId) {
    try {
      const token = await sessionToken(origin, options);
      await convexRpc(
        origin,
        "mutation",
        "platformKeys:revokeConnection",
        { id: session.keyId },
        token,
        options.cloudOrigin,
      );
    } catch {
      // Best-effort revocation; still sign out the session below.
    }
  }
  if (session.refreshToken) {
    await convexRpc(
      origin,
      "mutation",
      "auth:signOut",
      { refreshToken: session.refreshToken },
      undefined,
      options.cloudOrigin,
    );
  }
  rmSync(sessionFile(origin, options.scheme, options.env), { force: true });
  return { origin, signedOut: true };
}

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";

async function readPassword() {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, "");
  const { password, isCancel } = await import("@clack/prompts");
  const value = await password({ message: "Disposabl password", output: process.stderr });
  if (isCancel(value)) throw new Error("Login cancelled.");
  return value;
}

// Auth and key management live on the deployment URL, not its HTTP site.
async function convex(origin, type, path, args, accessToken) {
  const url = new URL(`/api/${type}`, origin);
  if (url.hostname.endsWith(".convex.site")) url.hostname = url.hostname.replace(/\.site$/, ".cloud");
  else if (["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
    if (url.port === "3211") url.port = "3210";
  } else throw new Error("Use DISPOSABL_API_KEY for custom domains.");

  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(accessToken && { Authorization: `Bearer ${accessToken}` }) },
    body: JSON.stringify({ path, format: "convex_encoded_json", args: [args] }),
    signal: AbortSignal.timeout(30_000),
    redirect: "error",
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.status !== "success") throw new Error(`Authentication failed (HTTP ${response.status}).`);
  return result.value;
}

const dir = join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "disposabl");
const file = origin => join(dir, `session-${Buffer.from(origin).toString("hex")}.json`);

function save(origin, tokens) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file(origin)}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(tokens), { mode: 0o600, flag: "wx" });
  renameSync(tmp, file(origin));
}

function load(origin) {
  try {
    return JSON.parse(readFileSync(file(origin), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    throw new Error("Run disposabl login --username <name>.");
  }
}

export async function login(origin, username) {
  const password = await readPassword();
  if (!password) throw new Error("Enter a password or supply it on stdin.");
  const result = await convex(origin, "mutation", "auth:signInWithUsernamePassword", { username, password });
  if (result.status !== "complete") throw new Error(`Login failed (${result.userError.error}).`);
  save(origin, result.tokens);
  return { origin, userId: result.tokens.userId };
}

export async function logout(origin) {
  const { refreshToken } = load(origin);
  await convex(origin, "mutation", "auth:signOut", { refreshToken });
  rmSync(file(origin), { force: true });
  return { origin, signedOut: true };
}

export async function sessionToken(origin) {
  const { accessToken, refreshToken } = load(origin);
  // Only use the JWT expiry to decide when to refresh. The service verifies the token.
  const { exp } = JSON.parse(Buffer.from(accessToken.split(".")[1], "base64url"));
  if (exp * 1000 > Date.now() + 5_000) return accessToken;
  const result = await convex(origin, "mutation", "auth:refreshSession", { refreshToken });
  if (result.kind !== "rotated") throw new Error("Session expired. Run disposabl login --username <name>.");
  save(origin, result.tokens);
  return result.tokens.accessToken;
}

export async function keys(origin, type, method, args) {
  const token = await sessionToken(origin);
  return convex(origin, type, `platformKeys:${method}`, args, token);
}

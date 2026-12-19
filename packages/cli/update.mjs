import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isWorkspaceCheckout } from "./auth.mjs";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000;

const cachePath = (pkgName, env = process.env) =>
  join(env.XDG_CACHE_HOME || join(homedir() || tmpdir(), ".cache"), "disposabl", `update-check-${String(pkgName || "cli").replace(/[^a-zA-Z0-9._-]+/g, "_")}.json`);
const resolveRegistry = (env = process.env) => (env.DISPOSABL_UPDATE_REGISTRY || env.npm_config_registry || DEFAULT_REGISTRY).replace(/\/+$/, "");

function readCache(pkgName, version, registry, env) {
  if (env.DISPOSABL_UPDATE_COMMAND || env.DISPOSABL_FORCE_AUTO_UPDATE) return undefined;
  try {
    const d = JSON.parse(readFileSync(cachePath(pkgName, env), "utf8"));
    if (d?.version === version && d.registry === registry && typeof d.checkedAt === "number" && Date.now() - d.checkedAt < UPDATE_CHECK_TTL_MS) {
      return typeof d.latest === "string" ? d.latest : null;
    }
  } catch { /* missing or unreadable */ }
  return undefined;
}

function writeCache(pkgName, version, registry, latest, env) {
  if (env.DISPOSABL_UPDATE_COMMAND || env.DISPOSABL_FORCE_AUTO_UPDATE) return;
  try {
    const file = cachePath(pkgName, env);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version, registry, latest, checkedAt: Date.now() }));
  } catch { /* best-effort */ }
}

function parseSemver(version) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(String(version || "").trim().replace(/^v/, ""));
  return m ? { nums: [+m[1], +m[2], +m[3]], pre: m[4] ? m[4].split(".") : [] } : null;
}

export function compareSemver(a, b) {
  const l = parseSemver(a), r = parseSemver(b);
  if (!l || !r) return 0;
  for (let i = 0; i < 3; i++) if (l.nums[i] !== r.nums[i]) return l.nums[i] > r.nums[i] ? 1 : -1;
  if (!l.pre.length && !r.pre.length) return 0;
  if (!l.pre.length || !r.pre.length) return l.pre.length ? -1 : 1;
  for (let i = 0; i < Math.max(l.pre.length, r.pre.length); i++) {
    const x = l.pre[i], y = r.pre[i];
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const xn = /^\d+$/.test(x) ? +x : null, yn = /^\d+$/.test(y) ? +y : null;
    if (xn !== null && yn !== null) { if (xn !== yn) return xn > yn ? 1 : -1; }
    else if (xn !== null || yn !== null) return xn !== null ? -1 : 1;
    else if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function shouldAutoUpdate({ pkg, pkgDir, env = process.env, flags = {} }) {
  if (pkg.private || flags.noUpdate || env.DISPOSABL_UPDATED === "1") return false;
  if (env.DISPOSABL_NO_AUTO_UPDATE === "1" || env.DISPOSABL_NO_AUTO_UPDATE === "true") return false;
  if (env.CI === "1" || env.CI === "true") return false;
  return Boolean(env.DISPOSABL_FORCE_AUTO_UPDATE || !isWorkspaceCheckout(pkgDir));
}

export async function fetchLatestVersion(pkgName, { env = process.env, timeoutMs = 2_000, fetchImpl = globalThis.fetch } = {}) {
  try {
    const res = await fetchImpl(`${resolveRegistry(env)}/${encodeURIComponent(pkgName)}/latest`, {
      headers: { Accept: "application/vnd.npm.install-v1+json, application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = await res.json();
    return typeof data?.version === "string" ? data.version : null;
  } catch {
    return null;
  }
}

export function detectInstaller(entryPath, env = process.env) {
  let resolved = entryPath || "";
  try { if (resolved && existsSync(resolved)) resolved = realpathSync(resolved); } catch { /* keep original */ }
  const norm = resolved.replaceAll("\\", "/");
  const reg = env.DISPOSABL_UPDATE_REGISTRY ? ["--registry", env.DISPOSABL_UPDATE_REGISTRY] : [];
  if (norm.includes("/_npx/") || norm.includes("/.npm/_npx/")) return { manager: "npx", ephemeral: true, command: "npx", runArgs: (s, a) => ["--yes", ...reg, s, ...a] };
  if (norm.includes("/bunx-")) return { manager: "bunx", ephemeral: true, command: "bunx", runArgs: (s, a) => [s, ...a] };
  if (norm.includes("/.bun/") || typeof globalThis.Bun !== "undefined") return { manager: "bun", ephemeral: false, command: "bun", installArgs: (s) => ["add", "-g", ...reg, s] };
  if (norm.includes("/pnpm/")) return { manager: "pnpm", ephemeral: false, command: "pnpm", installArgs: (s) => ["add", "-g", ...reg, s] };
  return { manager: "npm", ephemeral: false, command: "npm", installArgs: (s) => ["install", "-g", ...reg, s] };
}

function runInstaller(installer, spec, { env, spawnImpl }) {
  const [cmd, ...args] = env.DISPOSABL_UPDATE_COMMAND ? JSON.parse(env.DISPOSABL_UPDATE_COMMAND) : [installer.command, ...installer.installArgs(spec)];
  return spawnImpl(cmd, env.DISPOSABL_UPDATE_COMMAND ? [...args, spec] : args, { env, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" });
}

function reexecUpdated({ entryPath, bin, argv, env, spawnImpl }) {
  const childEnv = { ...env, DISPOSABL_UPDATED: "1" };
  if (env.DISPOSABL_UPDATE_REEXEC) {
    const [cmd, ...args] = JSON.parse(env.DISPOSABL_UPDATE_REEXEC);
    return spawnImpl(cmd, [...args, ...argv], { env: childEnv, stdio: "inherit" });
  }
  return entryPath && existsSync(entryPath)
    ? spawnImpl(process.execPath, [entryPath, ...argv], { env: childEnv, stdio: "inherit" })
    : spawnImpl(bin, argv, { env: childEnv, stdio: "inherit" });
}

export async function maybeSelfUpdate({
  pkg, pkgDir, entryPath, bin, argv, env = process.env, flags = {},
  fetchImpl = globalThis.fetch, spawnImpl = spawnSync, stderr = process.stderr,
}) {
  if (!shouldAutoUpdate({ pkg, pkgDir, env, flags })) return { updated: false };
  const registry = resolveRegistry(env);
  const cached = readCache(pkg.name, pkg.version, registry, env);
  const latest = cached !== undefined ? cached : await fetchLatestVersion(pkg.name, { env, fetchImpl });
  if (cached === undefined && latest) writeCache(pkg.name, pkg.version, registry, latest, env);
  if (!latest || compareSemver(latest, pkg.version) <= 0) return { updated: false, latest };

  const spec = `${pkg.name}@${latest}`;
  const installer = detectInstaller(entryPath, env);
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);

  if (installer.ephemeral && !env.DISPOSABL_UPDATE_COMMAND) {
    const child = spawnImpl(installer.command, installer.runArgs(spec, argv), { env: { ...env, DISPOSABL_UPDATED: "1" }, stdio: "inherit" });
    if (child.error) { stderr.write(`Auto-update skipped (${child.error.message}). Continuing with ${pkg.version}.\n`); return { updated: false }; }
    return { updated: true, exitCode: child.status ?? 0, latest };
  }

  const install = runInstaller(installer, spec, { env, spawnImpl });
  if (install.error || install.status !== 0) {
    stderr.write(`Auto-update failed (${install.error?.message || install.stderr?.trim() || `exit ${install.status}`}). Continuing with ${pkg.version}.\n`);
    return { updated: false };
  }
  const child = reexecUpdated({ entryPath, bin, argv, env, spawnImpl });
  if (child.error) { stderr.write(`Updated to ${latest}, but restart failed (${child.error.message}).\n`); return { updated: false }; }
  return { updated: true, exitCode: child.status ?? 0, latest };
}

export async function runExplicitUpdate({
  pkg, pkgDir, entryPath, env = process.env, fetchImpl = globalThis.fetch, spawnImpl = spawnSync, stderr = process.stderr,
}) {
  if (pkg.private) return { updated: false, current: pkg.version, reason: "private-package" };
  if (!env.DISPOSABL_FORCE_AUTO_UPDATE && isWorkspaceCheckout(pkgDir)) return { updated: false, current: pkg.version, reason: "local-workspace" };
  const latest = await fetchLatestVersion(pkg.name, { env, timeoutMs: 10_000, fetchImpl });
  if (!latest) throw new Error(`Could not check latest version of ${pkg.name}.`);
  writeCache(pkg.name, pkg.version, resolveRegistry(env), latest, env);
  if (compareSemver(latest, pkg.version) <= 0) return { updated: false, current: pkg.version, latest };
  const spec = `${pkg.name}@${latest}`;
  const installer = detectInstaller(entryPath, env);
  if (installer.ephemeral && !env.DISPOSABL_UPDATE_COMMAND) {
    return { updated: false, current: pkg.version, latest, hint: `Run \`${installer.command} ${spec}\` to use the latest version.` };
  }
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);
  const install = runInstaller(installer, spec, { env, spawnImpl });
  if (install.error || install.status !== 0) {
    throw new Error(`Update failed: ${install.error?.message || install.stderr?.trim() || `exit ${install.status}`}`);
  }
  return { updated: true, previous: pkg.version, latest };
}

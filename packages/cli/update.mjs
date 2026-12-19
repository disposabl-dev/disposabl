import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isWorkspaceCheckout } from "./auth.mjs";

const DEFAULT_REGISTRY = "https://registry.npmjs.org";
const DEFAULT_TIMEOUT_MS = 2_000;
const UPDATE_CHECK_TTL_MS = 12 * 60 * 60 * 1000;

function updateCachePath(pkgName, env = process.env) {
  const base = env.XDG_CACHE_HOME || join(homedir() || tmpdir(), ".cache");
  const safe = String(pkgName || "cli").replace(/[^a-zA-Z0-9._-]+/g, "_");
  return join(base, "disposabl", `update-check-${safe}.json`);
}

function resolveRegistry(env = process.env) {
  return (env.DISPOSABL_UPDATE_REGISTRY || env.npm_config_registry || DEFAULT_REGISTRY).replace(/\/+$/, "");
}

function readUpdateCache(pkgName, version, registry, env) {
  if (env.DISPOSABL_UPDATE_COMMAND || env.DISPOSABL_FORCE_AUTO_UPDATE) return undefined;
  try {
    const data = JSON.parse(readFileSync(updateCachePath(pkgName, env), "utf8"));
    if (
      data &&
      data.version === version &&
      data.registry === registry &&
      typeof data.checkedAt === "number" &&
      Date.now() - data.checkedAt < UPDATE_CHECK_TTL_MS
    ) {
      return typeof data.latest === "string" ? data.latest : null;
    }
  } catch {
    // Missing or unreadable cache file.
  }
  return undefined;
}

function writeUpdateCache(pkgName, version, registry, latest, env) {
  if (env.DISPOSABL_UPDATE_COMMAND || env.DISPOSABL_FORCE_AUTO_UPDATE) return;
  try {
    const file = updateCachePath(pkgName, env);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ version, registry, latest, checkedAt: Date.now() }));
  } catch {
    // Cache writes are best-effort.
  }
}

function parseSemver(version) {
  const clean = String(version || "").trim().replace(/^v/, "");
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(clean);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] ? match[4].split(".") : [],
  };
}

export function compareSemver(a, b) {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  for (const key of ["major", "minor", "patch"]) {
    if (left[key] !== right[key]) return left[key] > right[key] ? 1 : -1;
  }
  if (!left.prerelease.length && !right.prerelease.length) return 0;
  if (!left.prerelease.length) return 1;
  if (!right.prerelease.length) return -1;
  const len = Math.max(left.prerelease.length, right.prerelease.length);
  for (let i = 0; i < len; i++) {
    const l = left.prerelease[i];
    const r = right.prerelease[i];
    if (l === undefined) return -1;
    if (r === undefined) return 1;
    const lNum = /^\d+$/.test(l) ? Number(l) : null;
    const rNum = /^\d+$/.test(r) ? Number(r) : null;
    if (lNum !== null && rNum !== null) {
      if (lNum !== rNum) return lNum > rNum ? 1 : -1;
    } else if (lNum !== null) {
      return -1;
    } else if (rNum !== null) {
      return 1;
    } else if (l !== r) {
      return l > r ? 1 : -1;
    }
  }
  return 0;
}

export function shouldAutoUpdate({ pkg, pkgDir, env = process.env, flags = {} }) {
  if (pkg.private) return false;
  if (flags.noUpdate) return false;
  if (env.DISPOSABL_NO_AUTO_UPDATE === "1" || env.DISPOSABL_NO_AUTO_UPDATE === "true") return false;
  if (env.DISPOSABL_UPDATED === "1") return false;
  if (env.CI === "1" || env.CI === "true") return false;
  if (!env.DISPOSABL_FORCE_AUTO_UPDATE && isWorkspaceCheckout(pkgDir)) return false;
  return true;
}

export async function fetchLatestVersion(
  pkgName,
  { env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS, fetchImpl = globalThis.fetch } = {},
) {
  const registry = (
    env.DISPOSABL_UPDATE_REGISTRY ||
    env.npm_config_registry ||
    DEFAULT_REGISTRY
  ).replace(/\/+$/, "");
  const url = `${registry}/${encodeURIComponent(pkgName)}/latest`;
  try {
    const response = await fetchImpl(url, {
      headers: { Accept: "application/vnd.npm.install-v1+json, application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return typeof data?.version === "string" ? data.version : null;
  } catch {
    return null;
  }
}

export function detectInstaller(entryPath, env = process.env) {
  let resolved = entryPath || "";
  try {
    if (resolved && existsSync(resolved)) resolved = realpathSync(resolved);
  } catch {
    // Keep original entryPath.
  }
  const normalized = resolved.replaceAll("\\", "/");
  const registryArgs = env.DISPOSABL_UPDATE_REGISTRY
    ? ["--registry", env.DISPOSABL_UPDATE_REGISTRY]
    : [];

  if (normalized.includes("/_npx/") || normalized.includes("/.npm/_npx/")) {
    return {
      manager: "npx",
      ephemeral: true,
      command: "npx",
      runArgs: (spec, argv) => ["--yes", ...registryArgs, spec, ...argv],
    };
  }
  if (normalized.includes("/bunx-")) {
    return {
      manager: "bunx",
      ephemeral: true,
      command: "bunx",
      runArgs: (spec, argv) => [spec, ...argv],
    };
  }
  if (normalized.includes("/.bun/") || typeof globalThis.Bun !== "undefined") {
    return {
      manager: "bun",
      ephemeral: false,
      command: "bun",
      installArgs: (spec) => ["add", "-g", ...registryArgs, spec],
    };
  }
  if (normalized.includes("/pnpm/")) {
    return {
      manager: "pnpm",
      ephemeral: false,
      command: "pnpm",
      installArgs: (spec) => ["add", "-g", ...registryArgs, spec],
    };
  }
  return {
    manager: "npm",
    ephemeral: false,
    command: "npm",
    installArgs: (spec) => ["install", "-g", ...registryArgs, spec],
  };
}

function runInstaller(installer, spec, { env, spawnImpl }) {
  if (env.DISPOSABL_UPDATE_COMMAND) {
    const [cmd, ...args] = JSON.parse(env.DISPOSABL_UPDATE_COMMAND);
    return spawnImpl(cmd, [...args, spec], {
      env,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
    });
  }
  return spawnImpl(installer.command, installer.installArgs(spec), {
    env,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
}

function reexecUpdated({ entryPath, bin, argv, env, spawnImpl }) {
  const childEnv = { ...env, DISPOSABL_UPDATED: "1" };
  if (env.DISPOSABL_UPDATE_REEXEC) {
    const [cmd, ...args] = JSON.parse(env.DISPOSABL_UPDATE_REEXEC);
    return spawnImpl(cmd, [...args, ...argv], { env: childEnv, stdio: "inherit" });
  }
  if (entryPath && existsSync(entryPath)) {
    return spawnImpl(process.execPath, [entryPath, ...argv], { env: childEnv, stdio: "inherit" });
  }
  return spawnImpl(bin, argv, { env: childEnv, stdio: "inherit" });
}

export async function maybeSelfUpdate({
  pkg,
  pkgDir,
  entryPath,
  bin,
  argv,
  env = process.env,
  flags = {},
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  stderr = process.stderr,
}) {
  if (!shouldAutoUpdate({ pkg, pkgDir, env, flags })) {
    return { updated: false };
  }
  const registry = resolveRegistry(env);
  const cached = readUpdateCache(pkg.name, pkg.version, registry, env);
  const latest =
    cached !== undefined
      ? cached
      : await fetchLatestVersion(pkg.name, { env, fetchImpl });
  if (cached === undefined && latest) {
    writeUpdateCache(pkg.name, pkg.version, registry, latest, env);
  }
  if (!latest || compareSemver(latest, pkg.version) <= 0) {
    return { updated: false, latest };
  }

  const spec = `${pkg.name}@${latest}`;
  const installer = detectInstaller(entryPath, env);
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);

  if (installer.ephemeral && !env.DISPOSABL_UPDATE_COMMAND) {
    const child = spawnImpl(installer.command, installer.runArgs(spec, argv), {
      env: { ...env, DISPOSABL_UPDATED: "1" },
      stdio: "inherit",
    });
    if (child.error) {
      stderr.write(`Auto-update skipped (${child.error.message}). Continuing with ${pkg.version}.\n`);
      return { updated: false };
    }
    return { updated: true, exitCode: child.status ?? 0, latest };
  }

  const install = runInstaller(installer, spec, { env, spawnImpl });
  if (install.error || install.status !== 0) {
    const detail = install.error?.message || install.stderr?.trim() || `exit ${install.status}`;
    stderr.write(`Auto-update failed (${detail}). Continuing with ${pkg.version}.\n`);
    return { updated: false };
  }

  const child = reexecUpdated({ entryPath, bin, argv, env, spawnImpl });
  if (child.error) {
    stderr.write(`Updated to ${latest}, but restart failed (${child.error.message}).\n`);
    return { updated: false };
  }
  return { updated: true, exitCode: child.status ?? 0, latest };
}

export async function runExplicitUpdate({
  pkg,
  pkgDir,
  entryPath,
  env = process.env,
  fetchImpl = globalThis.fetch,
  spawnImpl = spawnSync,
  stderr = process.stderr,
}) {
  if (pkg.private) {
    return { updated: false, current: pkg.version, reason: "private-package" };
  }
  if (!env.DISPOSABL_FORCE_AUTO_UPDATE && isWorkspaceCheckout(pkgDir)) {
    return { updated: false, current: pkg.version, reason: "local-workspace" };
  }
  const latest = await fetchLatestVersion(pkg.name, { env, timeoutMs: 10_000, fetchImpl });
  if (!latest) throw new Error(`Could not check latest version of ${pkg.name}.`);
  writeUpdateCache(pkg.name, pkg.version, resolveRegistry(env), latest, env);
  if (compareSemver(latest, pkg.version) <= 0) {
    return { updated: false, current: pkg.version, latest };
  }
  const spec = `${pkg.name}@${latest}`;
  const installer = detectInstaller(entryPath, env);
  if (installer.ephemeral && !env.DISPOSABL_UPDATE_COMMAND) {
    return {
      updated: false,
      current: pkg.version,
      latest,
      hint: `Run \`${installer.command} ${spec}\` to use the latest version.`,
    };
  }
  stderr.write(`Updating ${pkg.name} ${pkg.version} -> ${latest}...\n`);
  const install = runInstaller(installer, spec, { env, spawnImpl });
  if (install.error || install.status !== 0) {
    const detail = install.error?.message || install.stderr?.trim() || `exit ${install.status}`;
    throw new Error(`Update failed: ${detail}`);
  }
  return { updated: true, previous: pkg.version, latest };
}

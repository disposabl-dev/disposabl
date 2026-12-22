import { accessSync, chmodSync, constants, existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const strict = process.argv.includes("--strict") || process.env.CI === "true";
const forceUpgrade = process.argv.includes("--upgrade");
const bgWorker = process.argv.includes("--background-worker");
const bgTrigger = process.argv.includes("--background");
const offline = process.env.npm_config_offline === "true" || process.env.ONE_NO_AUTO_UPGRADE === "1";

const UPGRADE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const RELEASE_ORIGIN = (process.env.ONE_CLI_ORIGIN || "https://r2.rnxsim.com/one-cli").replace(/\/+$/, "");
const CHANNEL = process.env.ONE_CHANNEL?.trim() || "latest";

function readPinnedVersion(): string | undefined {
  const raw = process.env.ONE_VERSION?.trim();
  if (!raw || raw === "latest") return undefined;
  const normalized = raw.replace(/^[~^=v]+/, "");
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(normalized) ? normalized : undefined;
}

function readInstalledVersion(cliPath: string): string | null {
  if (!existsSync(cliPath)) return null;
  try {
    const result = Bun.spawnSync([cliPath, "version"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (result.exitCode !== 0) return null;
    const match = result.stdout.toString().match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function isWritableTarget(cliPath: string): boolean {
  try {
    if (existsSync(cliPath)) {
      accessSync(cliPath, constants.W_OK);
    }
    const dir = dirname(cliPath);
    if (existsSync(dir)) {
      accessSync(dir, constants.W_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function getStampPath(): string {
  const cacheRoot = process.env.XDG_CACHE_HOME || join(homedir(), ".cache");
  return join(cacheRoot, "disposabl", "one-upgrade-check");
}

function isCheckFresh(stampPath: string): boolean {
  try {
    return Date.now() - statSync(stampPath).mtimeMs < UPGRADE_CHECK_INTERVAL_MS;
  } catch {
    return false;
  }
}

function touchStamp(stampPath: string): void {
  try {
    mkdirSync(dirname(stampPath), { recursive: true });
    writeFileSync(stampPath, `${Date.now()}\n`);
  } catch {
    // Ignore read-only cache directories.
  }
}

async function fetchLatestVersion(timeoutMs = 3000): Promise<string | null> {
  try {
    const res = await fetch(`${RELEASE_ORIGIN}/channels/${encodeURIComponent(CHANNEL)}`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const text = (await res.text()).trim();
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

function runInstallOrUpgrade(cliPath: string, installedVersion: string | null, targetVersion: string | undefined, quiet: boolean): boolean {
  const stdio: ["ignore", "inherit" | "ignore", "inherit" | "ignore"] = quiet
    ? ["ignore", "ignore", "ignore"]
    : ["ignore", "inherit", "inherit"];

  if (installedVersion) {
    const args = targetVersion ? ["upgrade", "--to", targetVersion] : ["upgrade"];
    const upgraded = Bun.spawnSync([cliPath, ...args], {
      env: { ...process.env, ONE_NO_MODIFY_PATH: "1" },
      stdio,
    });
    if (upgraded.exitCode === 0) {
      const next = readInstalledVersion(cliPath);
      if (next && (!targetVersion || next === targetVersion)) {
        try {
          chmodSync(cliPath, 0o755);
        } catch {
          // Ignore permission changes on system binaries.
        }
        return true;
      }
    }
  }

  const installed = Bun.spawnSync(["sh", "-c", "curl -fsSL https://onestack.dev/install.sh | sh"], {
    env: {
      ...process.env,
      ONE_NO_MODIFY_PATH: "1",
      ...(targetVersion ? { ONE_VERSION: targetVersion } : {}),
    },
    stdio,
  });
  const verified = installed.exitCode === 0 ? readInstalledVersion(cliPath) : null;
  if (installed.exitCode === 0 && verified && (!targetVersion || verified === targetVersion)) {
    try {
      chmodSync(cliPath, 0o755);
    } catch {
      // Ignore permission changes on system binaries.
    }
    return true;
  }
  return false;
}

if (process.platform === "win32") {
  process.exit(0);
}

const pinnedVersion = readPinnedVersion();
const cliPrefix = process.env.ONE_CLI_PREFIX || join(homedir(), ".local");
const cliPath = join(cliPrefix, "bin", "one");
const installedVersion = readInstalledVersion(cliPath);

if (installedVersion && !isWritableTarget(cliPath)) {
  process.exit(0);
}

if (bgWorker) {
  if (offline || !installedVersion) process.exit(0);
  const target = pinnedVersion ?? (await fetchLatestVersion(5000));
  if (target && target !== installedVersion) {
    runInstallOrUpgrade(cliPath, installedVersion, target, true);
  }
  process.exit(0);
}

if (bgTrigger || (!strict && !forceUpgrade && installedVersion && !pinnedVersion)) {
  if (installedVersion && !offline) {
    const stampPath = getStampPath();
    if (!isCheckFresh(stampPath)) {
      touchStamp(stampPath);
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "--background-worker"], {
          env: process.env,
          stdio: ["ignore", "ignore", "ignore"],
          detached: true,
        });
        child.unref();
      } catch {
        // Non-fatal: background check is best-effort.
      }
    }
  }
  if (installedVersion) {
    try {
      chmodSync(cliPath, 0o755);
    } catch {
      // Ignore permission changes.
    }
    process.exit(0);
  }
}

const targetVersion =
  pinnedVersion ?? (!offline && (strict || forceUpgrade) && installedVersion ? (await fetchLatestVersion(3000)) ?? undefined : undefined);

if (installedVersion && (!targetVersion || installedVersion === targetVersion)) {
  try {
    chmodSync(cliPath, 0o755);
  } catch {
    // Ignore permission changes.
  }
  process.exit(0);
}

const manualHint = targetVersion
  ? `ONE_VERSION=${targetVersion} curl -fsSL https://onestack.dev/install.sh | sh`
  : "curl -fsSL https://onestack.dev/install.sh | sh";

if (offline) {
  if (installedVersion) {
    console.warn(`Offline install: using installed One v${installedVersion}.`);
    process.exit(0);
  }
  const message = `One CLI not found at ${cliPath} during offline install. Install manually with:\n  ${manualHint}`;
  if (strict) {
    console.error(message);
    process.exit(1);
  }
  console.warn(message);
  process.exit(0);
}

if (runInstallOrUpgrade(cliPath, installedVersion, targetVersion, false)) {
  touchStamp(getStampPath());
  process.exit(0);
}

if (installedVersion && !pinnedVersion) {
  console.warn(`Could not upgrade One CLI (continuing with v${installedVersion}).`);
  process.exit(0);
}

const message = `Could not auto-install One CLI${targetVersion ? ` v${targetVersion}` : ""}; install manually with:\n  ${manualHint}`;
if (strict) {
  console.error(message);
  process.exit(1);
}
console.warn(message);

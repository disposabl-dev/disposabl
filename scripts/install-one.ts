import { chmodSync, existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const strict = process.argv.includes("--strict") || process.env.CI === "true";
const offline = process.env.npm_config_offline === "true";

function readExpectedVersion(): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      devDependencies?: Record<string, string>;
      dependencies?: Record<string, string>;
    };
    const spec = (pkg.devDependencies?.one ?? pkg.dependencies?.one)?.trim();
    if (!spec) return undefined;
    const normalized = spec.replace(/^[~^=]+/, "");
    return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(normalized) ? normalized : undefined;
  } catch {
    return undefined;
  }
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

const expectedVersion = readExpectedVersion();
const cliPrefix = process.env.ONE_CLI_PREFIX || join(homedir(), ".local");
const cliPath = join(cliPrefix, "bin", "one");
const installedVersion = readInstalledVersion(cliPath);

const alreadySatisfied =
  installedVersion !== null && (!expectedVersion || installedVersion === expectedVersion);

if (alreadySatisfied) {
  try {
    chmodSync(cliPath, 0o755);
  } catch {
    // Ignore permission changes on read-only/system binaries.
  }
  process.exit(0);
}

if (process.platform === "win32") {
  process.exit(0);
}

const manualHint = expectedVersion
  ? `ONE_VERSION=${expectedVersion} curl -fsSL https://onestack.dev/install.sh | sh`
  : "curl -fsSL https://onestack.dev/install.sh | sh";

if (offline) {
  if (installedVersion) {
    console.warn(
      `Offline install: using installed One v${installedVersion} instead of v${expectedVersion}.`,
    );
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

const result = Bun.spawnSync(["sh", "-c", "curl -fsSL https://onestack.dev/install.sh | sh"], {
  env: {
    ...process.env,
    ONE_NO_MODIFY_PATH: "1",
    ...(expectedVersion ? { ONE_VERSION: expectedVersion } : {}),
  },
  stdio: ["ignore", "inherit", "inherit"],
});

const verifiedVersion = result.exitCode === 0 ? readInstalledVersion(cliPath) : null;
const installOk =
  result.exitCode === 0 &&
  verifiedVersion !== null &&
  (!expectedVersion || verifiedVersion === expectedVersion);

if (installOk) {
  try {
    chmodSync(cliPath, 0o755);
  } catch {
    // Ignore permission changes on read-only/system binaries.
  }
  process.exit(0);
}

const message = `Could not auto-install One CLI${expectedVersion ? ` v${expectedVersion}` : ""}; install manually with:\n  ${manualHint}`;
if (strict) {
  console.error(message);
  process.exit(result.exitCode || 1);
}
console.warn(message);

import { chmodSync, existsSync, mkdirSync, symlinkSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const localOne = join(homedir(), ".local", "bin", "one");
const binDir = join(root, "node_modules", ".bin");
const binLink = join(binDir, "one");

function findOne() {
  const fromPath = Bun.which("one");
  if (fromPath) return fromPath;
  if (existsSync(localOne)) return localOne;
  return null;
}

function linkIntoNodeModules(target: string) {
  try {
    mkdirSync(binDir, { recursive: true });
    try {
      unlinkSync(binLink);
    } catch {
      // No existing link to remove.
    }
    symlinkSync(target, binLink);
  } catch {
    // Best-effort symlink; PATH fallback still works.
  }
}

let oneBin = findOne();
if (!oneBin && process.platform !== "win32") {
  const result = Bun.spawnSync(["sh", "-c", "curl -fsSL https://onestack.dev/install.sh | sh"], {
    env: { ...process.env, ONE_NO_MODIFY_PATH: "1" },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.exitCode === 0) {
    oneBin = findOne();
  } else {
    console.warn("Could not auto-install One CLI; install manually from https://onestack.dev/install.sh");
  }
}

if (oneBin) {
  try {
    chmodSync(oneBin, 0o755);
  } catch {
    // Ignore permission changes on system-installed binaries.
  }
  linkIntoNodeModules(oneBin);
}

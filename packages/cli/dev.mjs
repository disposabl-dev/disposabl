import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(cliDir, "../..");
const backendDir = resolve(cliDir, "../backend");
const manifestPath = join(cliDir, "commands.generated.json");

function ensureManifest() {
  if (existsSync(manifestPath)) return;
  const result = spawnSync("bun", ["run", "--cwd", backendDir, "generate:platforms"], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error("Failed to generate CLI manifest from packages/backend.");
  }
}

function readManifest() {
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
}

function linkLocalBin() {
  if (process.env.CI === "1" || process.env.CI === "true") return false;
  const result = spawnSync("bun", ["link"], {
    cwd: cliDir,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  return result.status === 0;
}

ensureManifest();
const linked = linkLocalBin();
const initial = readManifest();
if (initial) {
  const count = initial.operations?.length ?? 0;
  const hint = linked ? `run \`${initial.bin} --help\`` : `run \`bunx ${initial.bin} --help\``;
  console.log(`[cli] ${initial.bin} ready (${count} operations) — ${hint}`);
}

let lastSnapshot = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "";
const watchers = [];

if (existsSync(manifestPath)) {
  watchers.push(
    watch(cliDir, (_, filename) => {
      if (filename !== "commands.generated.json" || !existsSync(manifestPath)) return;
      const next = readFileSync(manifestPath, "utf8");
      if (next === lastSnapshot) return;
      lastSnapshot = next;
      const manifest = readManifest();
      if (manifest) {
        console.log(`[cli] reloaded ${manifest.bin} (${manifest.operations?.length ?? 0} operations)`);
      }
    }),
  );
}

const projectFile = join(rootDir, "disposabl.json");
if (existsSync(projectFile)) {
  watchers.push(
    watch(projectFile, () => {
      spawnSync("bun", ["run", "--cwd", backendDir, "generate:platforms"], { stdio: "inherit" });
    }),
  );
}

const shutdown = () => {
  for (const watcher of watchers) watcher.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
setInterval(() => {}, 60_000);

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const cliDir = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(cliDir, "../backend");
const manifestPath = join(cliDir, "commands.generated.json");

if (!existsSync(manifestPath)) {
  const result = spawnSync("bun", ["run", "--cwd", backendDir, "generate:platforms"], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error("Failed to generate CLI manifest from packages/backend.");
  }
}

const readManifest = () => {
  try {
    return JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
};

const linked =
  process.env.CI !== "1" &&
  process.env.CI !== "true" &&
  spawnSync("bun", ["link"], { cwd: cliDir, stdio: "ignore" }).status === 0;

const initial = readManifest();
if (initial) {
  const hint = linked ? `run \`${initial.bin} --help\`` : `run \`bunx ${initial.bin} --help\``;
  console.log(`[cli] ${initial.bin} ready (${initial.operations?.length ?? 0} operations) — ${hint}`);
}

let lastSnapshot = existsSync(manifestPath) ? readFileSync(manifestPath, "utf8") : "";
const watcher = watch(cliDir, (_, filename) => {
  if (filename !== "commands.generated.json" || !existsSync(manifestPath)) return;
  const next = readFileSync(manifestPath, "utf8");
  if (next === lastSnapshot) return;
  lastSnapshot = next;
  const manifest = readManifest();
  if (manifest) {
    console.log(`[cli] reloaded ${manifest.bin} (${manifest.operations?.length ?? 0} operations)`);
  }
});

const shutdown = () => {
  watcher.close();
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

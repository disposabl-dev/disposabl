import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, watch } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeManifest } from "./commands.mjs";

const cliDir = dirname(fileURLToPath(import.meta.url));
const backendDir = resolve(cliDir, "../backend");
const specPath = join(backendDir, "platforms.generated.json");

if (!existsSync(specPath)) {
  const result = spawnSync("bun", ["run", "--cwd", backendDir, "generate:platforms"], {
    stdio: "inherit",
  });
  if (result.status !== 0) {
    throw new Error("Failed to generate platforms.generated.json from packages/backend.");
  }
}

const readManifest = () => {
  try {
    return normalizeManifest(JSON.parse(readFileSync(specPath, "utf8")));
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

let lastSnapshot = existsSync(specPath) ? readFileSync(specPath, "utf8") : "";
const watcher = watch(backendDir, (_, filename) => {
  if (filename !== "platforms.generated.json" || !existsSync(specPath)) return;
  const next = readFileSync(specPath, "utf8");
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

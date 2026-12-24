#!/usr/bin/env bun
/**
 * Maintains the single shared Cubicle template Box (`disposabl-template-disposabl-environment`)
 * with the latest `one` CLI, `peach` CLI + runtime, `peach-canvas`, Playwright/Chromium, and
 * `/usr/local/sbin/disposabl-toolchain-sync`, then pauses it WITH MEMORY (`$0/hr` compute) so new
 * user sandboxes fork directly from RAM by template Box name (zero snapshot UUIDs to manage).
 *
 * Also cleans up any legacy Cubicle snapshots created by older runs.
 *
 * Usage:
 *   CUBICLE_API_KEY=cbk_... [PEACH_API_KEY=...] bun scripts/refresh-cubicle-snapshot.ts \
 *     [--skip-if-unchanged] [--template-box disposabl-template-disposabl-environment] \
 *     [--size default] [--base-image ubuntu-ci] [--no-memory]
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CUBICLE_DEFAULT_API_URL,
  cubicleBoxRef,
  CubicleClient,
  cubicleTemplateBoxName,
  isIncompatibleMemoryError,
  type CubicleBaseImage,
  type CubicleBoxSize,
} from "../packages/backend/convex/agent/cubicleClient";
import { SANDBOX_SNAPSHOT } from "../packages/backend/convex/agent/config";
import {
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_KEY_FILE,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
  TOOLCHAIN_SYNC_VERSION,
} from "../packages/backend/convex/agent/toolchainSync";

function getFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1]?.trim() : undefined;
}

function parseProbe(output: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of output.split("\n")) {
    const idx = line.indexOf("=");
    if (idx <= 0) continue;
    out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim();
  }
  return out;
}

function extractSemver(raw: string | undefined, pattern: RegExp): string {
  if (!raw) return "none";
  return raw.match(pattern)?.[1] ?? "none";
}

const apiKey = process.env.CUBICLE_API_KEY?.trim() || process.env.CB_SDK_API_KEY?.trim() || "";
if (!apiKey) {
  throw new Error("Set CUBICLE_API_KEY (or CB_SDK_API_KEY) with write scope to refresh the Cubicle template Box.");
}

const skipIfUnchanged = process.argv.includes("--skip-if-unchanged");
const includeMemory = !process.argv.includes("--no-memory");
const envName =
  getFlag("--name") ||
  process.env.CUBICLE_SNAPSHOT_NAME?.trim() ||
  SANDBOX_SNAPSHOT.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
const templateBoxName =
  getFlag("--template-box") ||
  process.env.CUBICLE_TEMPLATE_BOX?.trim() ||
  cubicleTemplateBoxName(envName);
const size = (getFlag("--size") || process.env.CUBICLE_SANDBOX_SIZE?.trim() || "default") as CubicleBoxSize;
const baseImage = (getFlag("--base-image") || process.env.CUBICLE_BASE_IMAGE?.trim() || "ubuntu-ci") as CubicleBaseImage;
const apiUrl = process.env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL;
const org = process.env.CUBICLE_ORG?.trim() || undefined;
const peachKey = process.env.PEACH_API_KEY?.trim() || "";

const client = new CubicleClient({ apiKey, apiUrl, org });
const repoRoot = resolve(import.meta.dir, "..");
const setupScriptPath = resolve(repoRoot, "scripts/sandbox/setup-disposabl-sandbox.sh");
const peachCanvasPath = resolve(repoRoot, "scripts/peach-canvas.ts");
const setupScriptContent = readFileSync(setupScriptPath, "utf8");
const peachCanvasContent = readFileSync(peachCanvasPath, "utf8");
const setupSha = createHash("sha256")
  .update(setupScriptContent)
  .update("\0")
  .update(peachCanvasContent)
  .digest("hex")
  .slice(0, 16);

async function execOrThrow(boxId: string, cmd: string, timeoutSeconds = 600) {
  const res = await client.execCommand(boxId, {
    argv: ["bash", "-lc", cmd],
    timeoutSeconds,
  });
  if (res.exitCode !== 0 || res.timedOut) {
    throw new Error(
      `Command failed (exit=${res.exitCode}, timedOut=${res.timedOut}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
    );
  }
  return res.stdout.trim();
}

async function cleanupLegacySnapshots(boxId?: string) {
  const snapshots = await client.listSnapshots({ limit: 200 }).catch((err) => {
    console.warn(`Warning: failed to list Cubicle snapshots for cleanup: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  });
  const toDelete = snapshots.filter(
    (s) => s.name === envName || s.box?.name === templateBoxName || (boxId && s.box?.id === boxId),
  );
  if (toDelete.length === 0) return;

  console.log(`Cleaning up ${toDelete.length} legacy Cubicle snapshot(s)...`);
  for (const snap of toDelete) {
    if (snap.state === "pending") {
      console.log(`  Skipping pending snapshot ${snap.id} (${snap.name}).`);
      continue;
    }
    try {
      await client.deleteSnapshot(snap.id);
      console.log(`  Deleted snapshot ${snap.id} (${snap.name}, state=${snap.state}).`);
    } catch (err) {
      console.warn(`  Warning: could not delete snapshot ${snap.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

async function ensureTemplateBox() {
  const boxRef = cubicleBoxRef(templateBoxName, org);
  let box = await client.getBox(boxRef);
  let isNew = false;
  let wasMemorySaved = false;

  if (!box) {
    isNew = true;
    console.log(`Creating Cubicle template Box "${templateBoxName}" (${size}, ${baseImage})...`);
    box = await client.createBox({
      name: templateBoxName,
      size,
      baseImage,
      pauseOnIdleSeconds: 1800,
      labels: { app: "disposabl", role: "template", template: envName },
      wait: true,
    });
  } else {
    wasMemorySaved = Boolean(box.memorySaved);
    if (box.state === "paused" || box.state === "failed") {
      console.log(`Starting existing template Box "${templateBoxName}" (state=${box.state}, memorySaved=${wasMemorySaved})...`);
      try {
        box = await client.startBox(box.id, { wait: true });
      } catch (err) {
        if (isIncompatibleMemoryError(err)) {
          console.warn("Saved memory incompatible; discarding memory and booting template Box from disk...");
          await client.pauseBox(box.id, { includeMemory: false, wait: true }).catch(() => {});
          wasMemorySaved = false;
          box = await client.startBox(box.id, { wait: true });
        } else {
          throw err;
        }
      }
    }
  }

  if (box.state !== "running") {
    const waited = await client.waitForBoxState(box.id, new Set(["running"]), { timeoutMs: 180_000 });
    if (!waited || waited.state !== "running") {
      throw new Error(`Template Box ${templateBoxName} failed to reach running state (${waited?.state ?? "missing"}).`);
    }
    box = waited;
  }
  return { box, isNew, wasMemorySaved };
}

const { box, isNew, wasMemorySaved } = await ensureTemplateBox();
console.log(`Template Box ready: ${box.id} (${box.name})`);

await cleanupLegacySnapshots(box.id);

let safeForMemoryPause = false;
try {
  const probeCmd = [
    `echo "ONE=$(command -v one >/dev/null 2>&1 && one version 2>/dev/null || echo none)"`,
    `echo "PEACH=$(command -v peach >/dev/null 2>&1 && peach --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || echo none)"`,
    `echo "PW=$(find /home/cubicle/.peach/playwright-core -maxdepth 4 -path '*/node_modules/playwright-core/package.json' 2>/dev/null | head -n 1 || echo none)"`,
    `echo "SYNC=$(grep -Fq '${TOOLCHAIN_SYNC_MARKER}' '${TOOLCHAIN_SYNC_PATH}' 2>/dev/null && echo ok || echo missing)"`,
  ].join("\n");
  const beforeRaw = await execOrThrow(box.id, probeCmd, 60);
  const before = parseProbe(beforeRaw);
  console.log(`Before:\n${beforeRaw}`);

  const needsFullSetup =
    isNew ||
    !skipIfUnchanged ||
    box.labels?.setup_sha !== setupSha ||
    before.PW === "none" ||
    !before.PW ||
    before.ONE === "none" ||
    before.PEACH === "none";

  // Upload scripts via /files (never in command argv/env).
  await client.writeFile(box.id, "/tmp/disposabl-toolchain-sync", SANDBOX_TOOLCHAIN_SYNC_SCRIPT, "utf8");
  if (needsFullSetup) {
    console.log(`Uploading setup-disposabl-sandbox.sh and peach-canvas.ts (setup_sha=${setupSha})...`);
    await client.writeFile(box.id, "/tmp/setup-disposabl-sandbox.sh", setupScriptContent, "utf8");
    await client.writeFile(box.id, "/tmp/peach-canvas.ts", peachCanvasContent, "utf8");
  } else {
    console.log(`Base sandbox setup unchanged (setup_sha=${setupSha}); running unified toolchain sync only...`);
  }

  if (peachKey) {
    await client.writeFile(box.id, "/tmp/.peach-init.key", peachKey, "utf8");
    await execOrThrow(box.id, "chmod 0600 /tmp/.peach-init.key", 30);
  }

  const runLines = [
    "set -euo pipefail",
    "chmod 0755 /tmp/disposabl-toolchain-sync",
    ...(needsFullSetup
      ? [
          "chmod 0755 /tmp/setup-disposabl-sandbox.sh",
          // Run base setup without PEACH_API_KEY; disposabl-toolchain-sync handles both One and Peach
          // CLI + runtime upgrades in the right order in one single place.
          "sudo env SANDBOX_USER=cubicle PEACH_CANVAS_SRC=/tmp/peach-canvas.ts bash /tmp/setup-disposabl-sandbox.sh",
        ]
      : []),
    `sudo install -m 0755 -o root -g root /tmp/disposabl-toolchain-sync '${TOOLCHAIN_SYNC_PATH}'`,
    `if [ -r /tmp/.peach-init.key ]; then sudo sh -c 'umask 077 && cat "$1" > "$2" && chmod 0600 "$2" && rm -f "$1"' _ /tmp/.peach-init.key '${TOOLCHAIN_SYNC_KEY_FILE}'; fi`,
    `sudo '${TOOLCHAIN_SYNC_PATH}' --force --no-restart`,
    // Ensure template RAM + disk contain zero secrets, temp files, or active per-user daemons before memory pause.
    `sudo systemctl stop peach-canvas.service peach-bridge.service 2>/dev/null || true`,
    `sudo rm -f /tmp/setup-disposabl-sandbox.sh /tmp/peach-canvas.ts /tmp/disposabl-toolchain-sync /tmp/.peach-init.key '${TOOLCHAIN_SYNC_KEY_FILE}' /var/lib/peachd/.init.key /dev/shm/disposabl-env.sh /dev/shm/.peach-init.key /tmp/disposabl-toolchain-sync.log /run/peachd/daemon.json`,
    "echo '=== DISK USAGE ==='",
    "df -h /",
    "command -v one && one version",
    "command -v peach && peach --version",
    "command -v peach-canvas && command -v google-chrome || true",
  ];
  console.log(await execOrThrow(box.id, runLines.join("\n"), 600));
  safeForMemoryPause = true;

  const afterRaw = await execOrThrow(box.id, probeCmd, 60);
  const after = parseProbe(afterRaw);
  console.log(`After:\n${afterRaw}`);

  const oneVer = extractSemver(after.ONE, /v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/);
  const peachCliVer = extractSemver(after.PEACH, /peach\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i);
  const peachRuntimeVer = extractSemver(after.PEACH, /runtime\s+v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?)/i);

  const unchanged =
    skipIfUnchanged &&
    !isNew &&
    beforeRaw === afterRaw &&
    wasMemorySaved &&
    box.labels?.setup_sha === setupSha &&
    box.labels?.one_version === oneVer &&
    box.labels?.peach_cli === peachCliVer &&
    box.labels?.peach_runtime === peachRuntimeVer &&
    box.labels?.sync_version === TOOLCHAIN_SYNC_VERSION;

  if (unchanged) {
    console.log(
      `Template Box "${box.name}" is already up-to-date (one=${oneVer}, peach=${peachCliVer}, runtime=${peachRuntimeVer}); skipping metadata update.`,
    );
  } else {
    await client.updateBox(box.id, {
      labels: {
        app: "disposabl",
        role: "template",
        template: envName,
        snapshot: null,
        one_version: oneVer,
        peach_cli: peachCliVer,
        peach_runtime: peachRuntimeVer,
        sync_version: TOOLCHAIN_SYNC_VERSION,
        setup_sha: setupSha,
      },
    });
    console.log(
      `Updated template Box "${box.name}" (one=${oneVer}, peach=${peachCliVer}, runtime=${peachRuntimeVer}, setup_sha=${setupSha}).`,
    );
  }
  console.log(`CUBICLE_TEMPLATE_BOX=${box.name}`);
} finally {
  if (!safeForMemoryPause) {
    await client
      .execCommand(box.id, {
        argv: [
          "bash",
          "-lc",
          `sudo rm -f /tmp/.peach-init.key '${TOOLCHAIN_SYNC_KEY_FILE}' /var/lib/peachd/.init.key /dev/shm/disposabl-env.sh /dev/shm/.peach-init.key`,
        ],
        timeoutSeconds: 30,
      })
      .catch(() => {});
  }

  const wantMemory = includeMemory && safeForMemoryPause;
  console.log(`Pausing template Box ${box.id} to $0/hr (includeMemory=${wantMemory})...`);
  let paused = await client.pauseBox(box.id, { includeMemory: wantMemory, wait: true }).catch(() => null);
  if (!paused && wantMemory) {
    console.warn("Memory pause failed; falling back to disk-only pause...");
    paused = await client.pauseBox(box.id, { includeMemory: false, wait: true }).catch(() => null);
  }
  if (paused) {
    console.log(`Template Box ${box.name} paused (state=${paused.state}, memorySaved=${paused.memorySaved}).`);
  }
}

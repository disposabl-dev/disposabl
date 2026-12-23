#!/usr/bin/env bun
/**
 * Builds or refreshes the shared Cubicle template Box snapshot using the exact same
 * unified setup script (`scripts/sandbox/setup-disposabl-sandbox.sh`) and
 * `disposabl-toolchain-sync` used by Boat sandboxes.
 *
 * Usage:
 *   CUBICLE_API_KEY=cbk_... [PEACH_API_KEY=...] bun scripts/refresh-cubicle-snapshot.ts \
 *     [--skip-if-unchanged] [--name disposabl-lite-v5] [--size default] [--base-image ubuntu-ci] [--include-memory]
 *
 * Outputs the new snapshot ID (`CUBICLE_SNAPSHOT_ID=<uuid>`) on completion.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CUBICLE_DEFAULT_API_URL,
  CubicleClient,
  type CubicleBaseImage,
  type CubicleBoxSize,
} from "../packages/backend/convex/agent/cubicleClient";
import { SANDBOX_SNAPSHOT } from "../packages/backend/convex/agent/config";
import {
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_KEY_FILE,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
} from "../packages/backend/convex/agent/toolchainSync";

function getFlag(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1]?.trim() : undefined;
}

const apiKey = process.env.CUBICLE_API_KEY?.trim() || process.env.CB_SDK_API_KEY?.trim() || "";
if (!apiKey) {
  throw new Error("Set CUBICLE_API_KEY (or CB_SDK_API_KEY) with write scope to build/refresh the Cubicle snapshot.");
}

const skipIfUnchanged = process.argv.includes("--skip-if-unchanged");
const includeMemory = process.argv.includes("--include-memory");
const snapshotName =
  getFlag("--name") ||
  process.env.CUBICLE_SNAPSHOT_NAME?.trim() ||
  SANDBOX_SNAPSHOT.toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
const templateBoxName =
  getFlag("--template-box") ||
  process.env.CUBICLE_TEMPLATE_BOX?.trim() ||
  `disposabl-template-${snapshotName}`.slice(0, 63).replace(/-+$/g, "");
const size = (getFlag("--size") || process.env.CUBICLE_SANDBOX_SIZE?.trim() || "default") as CubicleBoxSize;
const baseImage = (getFlag("--base-image") || process.env.CUBICLE_BASE_IMAGE?.trim() || "ubuntu-ci") as CubicleBaseImage;
const apiUrl = process.env.CUBICLE_API_URL?.trim() || CUBICLE_DEFAULT_API_URL;
const org = process.env.CUBICLE_ORG?.trim() || undefined;
const peachKey = process.env.PEACH_API_KEY?.trim() || "";

const client = new CubicleClient({ apiKey, apiUrl, org });
const repoRoot = resolve(import.meta.dir, "..");
const setupScriptPath = resolve(repoRoot, "scripts/sandbox/setup-disposabl-sandbox.sh");
const peachCanvasPath = resolve(repoRoot, "scripts/peach-canvas.ts");

async function waitForSnapshot(snapshotId: string, timeoutMs = 900_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const snap = await client.getSnapshot(snapshotId);
    if (!snap) throw new Error(`Snapshot ${snapshotId} disappeared while building.`);
    if (snap.state === "complete") return snap;
    if (snap.state === "failed") throw new Error(`Snapshot ${snapshotId} failed: ${snap.failure ?? "unknown"}`);
    if (Date.now() > deadline) throw new Error(`Timed out waiting for snapshot ${snapshotId} (${snap.state}).`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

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

async function ensureTemplateBox() {
  let box = await client.getBox(templateBoxName);
  if (!box) {
    console.log(`Creating Cubicle template Box "${templateBoxName}" (${size}, ${baseImage})...`);
    box = await client.createBox({
      name: templateBoxName,
      size,
      baseImage,
      pauseOnIdleSeconds: 1800,
      labels: { app: "disposabl", role: "template", snapshot: snapshotName },
      wait: true,
    });
  } else if (box.state === "paused" || box.state === "failed") {
    console.log(`Starting existing template Box "${templateBoxName}" (${box.state})...`);
    box = await client.startBox(box.id, { wait: true });
  }
  if (box.state !== "running") {
    const waited = await client.waitForBoxState(box.id, new Set(["running"]), { timeoutMs: 180_000 });
    if (!waited || waited.state !== "running") {
      throw new Error(`Template Box ${templateBoxName} failed to reach running state (${waited?.state ?? "missing"}).`);
    }
    box = waited;
  }
  return box;
}

const box = await ensureTemplateBox();
console.log(`Template Box ready: ${box.id} (${box.name})`);

try {
  const probeCmd = [
    `echo "ONE=$(command -v one >/dev/null 2>&1 && one version 2>/dev/null || echo none)"`,
    `echo "PEACH=$(command -v peach >/dev/null 2>&1 && peach --version 2>/dev/null | tr '\\n' ' ' | sed 's/  */ /g' || echo none)"`,
    `echo "PW=$(find /home/cubicle/.peach/playwright-core -maxdepth 4 -path '*/node_modules/playwright-core/package.json' 2>/dev/null | head -n 1 || echo none)"`,
    `echo "SYNC=$(grep -Fq '${TOOLCHAIN_SYNC_MARKER}' '${TOOLCHAIN_SYNC_PATH}' 2>/dev/null && echo ok || echo missing)"`,
  ].join("\n");
  const before = await execOrThrow(box.id, probeCmd, 60);
  console.log(`Before:\n${before}`);

  // Upload unified setup script + peach-canvas.ts + toolchainSync via /files (never in argv/env).
  console.log("Uploading setup-disposabl-sandbox.sh, peach-canvas.ts, and toolchainSync...");
  await client.writeFile(box.id, "/tmp/setup-disposabl-sandbox.sh", readFileSync(setupScriptPath, "utf8"), "utf8");
  await client.writeFile(box.id, "/tmp/peach-canvas.ts", readFileSync(peachCanvasPath, "utf8"), "utf8");
  await client.writeFile(box.id, "/tmp/disposabl-toolchain-sync", SANDBOX_TOOLCHAIN_SYNC_SCRIPT, "utf8");

  if (peachKey) {
    await client.writeFile(box.id, "/tmp/.peach-init.key", peachKey, "utf8");
    await execOrThrow(box.id, "chmod 0600 /tmp/.peach-init.key", 30);
  }

  console.log("Running unified Disposabl sandbox setup...");
  const runSetup = [
    "set -euo pipefail",
    "chmod 0755 /tmp/setup-disposabl-sandbox.sh /tmp/disposabl-toolchain-sync",
    "PEACH_KEY_VAL=''",
    "if [ -r /tmp/.peach-init.key ]; then PEACH_KEY_VAL=\"$(cat /tmp/.peach-init.key)\"; rm -f /tmp/.peach-init.key; fi",
    "sudo env SANDBOX_USER=cubicle PEACH_CANVAS_SRC=/tmp/peach-canvas.ts PEACH_API_KEY=\"$PEACH_KEY_VAL\" bash /tmp/setup-disposabl-sandbox.sh",
    "sudo install -m 0755 -o root -g root /tmp/disposabl-toolchain-sync " + TOOLCHAIN_SYNC_PATH,
    "if [ -n \"$PEACH_KEY_VAL\" ]; then sudo sh -c 'umask 077 && printf \"%s\" \"$1\" > \"$2\" && chmod 0600 \"$2\"' _ \"$PEACH_KEY_VAL\" '" + TOOLCHAIN_SYNC_KEY_FILE + "'; fi",
    "unset PEACH_KEY_VAL",
    "sudo " + TOOLCHAIN_SYNC_PATH + " --force --no-restart",
    "sudo rm -f /tmp/setup-disposabl-sandbox.sh /tmp/peach-canvas.ts /tmp/disposabl-toolchain-sync /tmp/.peach-init.key '" + TOOLCHAIN_SYNC_KEY_FILE + "' /var/lib/peachd/.init.key /dev/shm/disposabl-env.sh",
    "echo '=== DISK USAGE ==='",
    "df -h /",
    "command -v one && one version",
    "command -v peach && peach --version",
    "command -v peach-canvas && command -v google-chrome || true",
  ].join("\n");
  console.log(await execOrThrow(box.id, runSetup, 600));

  const after = await execOrThrow(box.id, probeCmd, 60);
  console.log(`After:\n${after}`);

  if (skipIfUnchanged && before === after) {
    const existing = (await client.listSnapshots({ box: box.id }))
      .filter((s) => s.name === snapshotName && s.state === "complete")
      .at(0);
    if (existing) {
      console.log(`Snapshot ${snapshotName} is already up-to-date.`);
      console.log(`CUBICLE_SNAPSHOT_ID=${existing.id}`);
    } else {
      console.log("No existing complete snapshot found; creating snapshot anyway...");
      const created = await client.createSnapshot(box.id, { name: snapshotName, includeMemory, wait: true });
      const done = created.state === "complete" ? created : await waitForSnapshot(created.id);
      console.log(`CUBICLE_SNAPSHOT_ID=${done.id}`);
    }
  } else {
    console.log(`Creating Cubicle snapshot "${snapshotName}" (includeMemory=${includeMemory})...`);
    const created = await client.createSnapshot(box.id, { name: snapshotName, includeMemory, wait: true });
    const done = created.state === "complete" ? created : await waitForSnapshot(created.id);
    console.log(`Created snapshot ${done.id} (${done.name}, state=${done.state}).`);
    console.log(`CUBICLE_SNAPSHOT_ID=${done.id}`);
  }
} finally {
  console.log(`Pausing template Box ${box.id} to $0/hr...`);
  await client.pauseBox(box.id, { includeMemory: false, wait: true }).catch(() => {});
}

#!/usr/bin/env bun
/**
 * Refreshes the shared Boat sandbox snapshot (`SANDBOX_SNAPSHOT`) with the latest
 * `one` CLI, `peach` CLI + runtime, and `/usr/local/sbin/disposabl-toolchain-sync`.
 *
 * Usage:
 *   bun scripts/refresh-sandbox-snapshot.ts [--skip-if-unchanged] [--snapshot <name>]
 */
import { SANDBOX_SNAPSHOT } from "../packages/backend/convex/agent/config";
import {
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
} from "../packages/backend/convex/agent/toolchainSync";

const skipIfUnchanged = process.argv.includes("--skip-if-unchanged");
const snapFlagIdx = process.argv.indexOf("--snapshot");
const snapshotName =
  (snapFlagIdx >= 0 ? process.argv[snapFlagIdx + 1]?.trim() : undefined) ||
  process.env.SANDBOX_SNAPSHOT?.trim() ||
  SANDBOX_SNAPSHOT;

function runBoat(args: string[], options: { allowFail?: boolean } = {}): { ok: boolean; stdout: string; stderr: string } {
  const res = Bun.spawnSync(["boat", "--no-update", ...args], {
    stdout: "pipe",
    stderr: "pipe",
    env: process.env,
  });
  const stdout = res.stdout.toString();
  const stderr = res.stderr.toString();
  if (res.exitCode !== 0 && !options.allowFail) {
    throw new Error(`boat ${args.join(" ")} failed (exit ${res.exitCode}):\n${stderr || stdout}`);
  }
  return { ok: res.exitCode === 0, stdout, stderr };
}

function parseCreatedSandboxId(jsonl: string): string {
  for (const line of jsonl.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as { event?: string; id?: string };
      if (parsed.event === "created" && parsed.id) return parsed.id;
    } catch {
      // ignore non-JSON progress lines
    }
  }
  throw new Error(`Could not find created sandbox id in boat output:\n${jsonl}`);
}

const scriptB64 = Buffer.from(SANDBOX_TOOLCHAIN_SYNC_SCRIPT, "utf8").toString("base64");
const name = `toolchain-sync-${Date.now()}`;
console.log(`Creating temporary sandbox from ${snapshotName}...`);
const created = runBoat(["new", "--from", snapshotName, "--no-env", "--name", name, "--json"]);
const sandboxId = parseCreatedSandboxId(created.stdout);
console.log(`Created temp sandbox ${sandboxId}`);

try {
  const probeCmd = [
    `echo "ONE=$(command -v one >/dev/null 2>&1 && one version 2>/dev/null || echo none)"`,
    `echo "PEACH=$(/home/user/.local/bin/peach --version 2>/dev/null | tr '\\n' ' ' || echo none)"`,
    `echo "SYNC=$(grep -Fq '${TOOLCHAIN_SYNC_MARKER}' '${TOOLCHAIN_SYNC_PATH}' 2>/dev/null && echo ok || echo missing)"`,
  ].join("\n");

  const before = runBoat(["exec", "--timeout", "60", sandboxId, "--", "bash", "-lc", probeCmd]).stdout.trim();
  console.log(`Before:\n${before}`);

  const installAndSyncCmd = [
    `set -euo pipefail`,
    `printf '%s' '${scriptB64}' | base64 -d | sudo tee '${TOOLCHAIN_SYNC_PATH}.tmp' >/dev/null`,
    `sudo chmod 0755 '${TOOLCHAIN_SYNC_PATH}.tmp'`,
    `sudo chown root:root '${TOOLCHAIN_SYNC_PATH}.tmp'`,
    `sudo mv -f '${TOOLCHAIN_SYNC_PATH}.tmp' '${TOOLCHAIN_SYNC_PATH}'`,
    `sudo '${TOOLCHAIN_SYNC_PATH}' --force --no-restart`,
    // Clear any stale temp logs before snapshotting.
    `rm -f /tmp/disposabl-toolchain-sync.log`,
    // Verify systemd-run works cleanly in the snapshot environment.
    `command -v one && one version`,
    `/home/user/.local/bin/peach --version`,
  ].join("\n");

  const synced = runBoat(["exec", "--timeout", "300", sandboxId, "--", "bash", "-lc", installAndSyncCmd]);
  console.log(synced.stdout.trim());

  const after = runBoat(["exec", "--timeout", "60", sandboxId, "--", "bash", "-lc", probeCmd]).stdout.trim();
  console.log(`After:\n${after}`);

  if (skipIfUnchanged && before === after) {
    console.log(`Snapshot ${snapshotName} is already up-to-date; skipping re-snapshot.`);
  } else {
    console.log(`Saving updated snapshot ${snapshotName}...`);
    const snap = runBoat(["snapshot", sandboxId, snapshotName]);
    if (snap.stdout.trim()) console.log(snap.stdout.trim());
    console.log(`Updated snapshot ${snapshotName} successfully.`);
  }
} finally {
  console.log(`Cleaning up temp sandbox ${sandboxId}...`);
  runBoat(["delete", sandboxId, "--yes"], { allowFail: true });
}

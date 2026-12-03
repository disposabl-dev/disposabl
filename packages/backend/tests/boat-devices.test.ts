import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_DEVICE_SNAPSHOT, deviceLauncher, deviceSetupScript } from "../boat/devices";
import { bootstrapR2Kit, defaultR2BaseUrl } from "../boat/exact";

test("deviceLauncher and deviceSetupScript pass bash syntax checks and fit Boat setupScript limits", () => {
  expect(DEFAULT_DEVICE_SNAPSHOT).toBe("disposabl-devices");
  expect(Buffer.byteLength(deviceSetupScript, "utf8")).toBeLessThan(64 * 1024);

  for (const [label, script] of [
    ["deviceLauncher", deviceLauncher],
    ["deviceSetupScript", deviceSetupScript],
    ["workspace Exact kit", bootstrapR2Kit(defaultR2BaseUrl)],
    ["pinned Exact kit", bootstrapR2Kit(defaultR2BaseUrl, "versions/common/20261202200047-bd165a5e53")],
    ["snapshot setup", readFileSync(join(import.meta.dir, "../boat/setup.sh"), "utf8")],
  ]) {
    const res = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
    expect(res.status, `${label} failed bash -n: ${res.stderr}`).toBe(0);
  }

  expect(deviceLauncher).toContain("android/quick-boot");
  expect(deviceLauncher).toContain("-read-only");
  expect(deviceLauncher).toContain("9>&-");
  expect(deviceLauncher).toContain("/opt/disposabl-devices");
  expect(deviceLauncher).toContain("/var/tmp/disposabl-devices-");
  expect(deviceLauncher).toContain("runtime.sqsh");
  expect(deviceSetupScript).toContain("disposabl-device\" start-bg");
});

test("workspace and boat actions wire lean user snapshots, Exact R2 kit, and auto-started devices", () => {
  const actionsDir = join(import.meta.dir, "../convex/agent/actions");
  const boatSrc = readFileSync(join(actionsDir, "boat.ts"), "utf8");
  const workspaceSrc = readFileSync(join(actionsDir, "workspace.ts"), "utf8");
  const runSrc = readFileSync(join(actionsDir, "run.ts"), "utf8");

  expect(boatSrc).toContain("DEFAULT_DEVICE_SNAPSHOT");
  expect(boatSrc).toContain("setupScript: deviceSetupScript");
  expect(workspaceSrc).toContain("bootstrapR2Kit(r2BaseUrl)");
  expect(bootstrapR2Kit(defaultR2BaseUrl)).toContain("$HOME/.cache/exact-r2-kit");
  expect(bootstrapR2Kit(defaultR2BaseUrl)).toContain("$HOME/.boatignore");
  expect(boatSrc).toContain("if (reused || resumed) await command(ctx, ref, deviceSetupScript)");
  expect(runSrc).toContain("disposabl-device status");
  expect(runSrc).toContain("--prefetch-game-cache");
});

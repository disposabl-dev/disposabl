import { expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_DEVICE_SNAPSHOT, deviceImageCheck, deviceImageMissingExit, deviceLauncher, deviceSetupScript } from "../boat/devices";
import { bootstrapR2Kit, defaultR2BaseUrl } from "../boat/exact";
import { boat, readySandbox, sandboxRef } from "../convex/agent/actions/boat";
import type { ActionCtx } from "../convex/_generated/server";

test("deviceLauncher and deviceSetupScript pass bash syntax checks and fit Boat setupScript limits", () => {
  expect(DEFAULT_DEVICE_SNAPSHOT).toBe("disposabl-devices-v2");
  expect(Buffer.byteLength(deviceSetupScript, "utf8")).toBeLessThan(64 * 1024);

  for (const [label, script] of [
    ["deviceLauncher", deviceLauncher],
    ["deviceSetupScript", deviceSetupScript],
    ["deviceImageCheck", deviceImageCheck(true)],
    ["workspace Exact kit", bootstrapR2Kit(defaultR2BaseUrl)],
    ["pinned Exact kit", bootstrapR2Kit(defaultR2BaseUrl, "versions/common/20261202200047-bd165a5e53")],
    ["snapshot setup", readFileSync(join(import.meta.dir, "../boat/setup.sh"), "utf8")],
    ["restore training", readFileSync(join(import.meta.dir, "../boat/train-restore.sh"), "utf8")],
    ["mobile qualification", readFileSync(join(import.meta.dir, "../boat/verify-mobile.sh"), "utf8")],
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
  expect(boatSrc).toContain("deviceImageCheck(!reused)");
  expect(runSrc).toContain("disposabl-device status");
  expect(runSrc).not.toContain("--prefetch-game-cache");
});

test("a workspace stopping during a new turn resumes the same sandbox and starts its devices", async () => {
  const ref = sandboxRef("user");
  const record = { ...ref, sandboxId: "bx_workspace", updatedAt: 0 };
  const ctx = { runQuery: async () => ({ ...record, state: "ready" }) } as unknown as ActionCtx;
  const refresh = spyOn(boat, "refresh").mockResolvedValueOnce({ ...record, state: "stopping" })
    .mockResolvedValueOnce({ ...record, state: "stopped" })
    .mockResolvedValue({ ...record, state: "ready" });
  const resume = spyOn(boat, "resume").mockResolvedValue({ ...record, state: "resuming" });
  const exec = spyOn(boat, "exec").mockResolvedValue({ exitCode: 0, stdout: "", stderr: "", timedOut: false });
  const previousEnvironment = process.env.BOAT_AGENT_ENVIRONMENT;
  const previousKey = process.env.SUBQ_API_KEY;
  delete process.env.BOAT_AGENT_ENVIRONMENT;
  process.env.SUBQ_API_KEY = "local-test";
  try {
    expect(await readySandbox(ctx, ref, "https://example.invalid")).toBe(record.sandboxId);
    expect(refresh).toHaveBeenCalledTimes(3);
    expect(resume).toHaveBeenCalledWith(ctx, {
      ...ref,
      options: { noEnv: true, type: "large", ttlSeconds: 1800, env: { DISPOSABL_SANDBOX_ORIGIN: "https://example.invalid" } },
    });
    expect(exec).toHaveBeenCalledWith(ctx, { ...ref, command: deviceImageCheck(false) + deviceSetupScript, timeoutSeconds: 30 });
  } finally {
    refresh.mockRestore();
    resume.mockRestore();
    exec.mockRestore();
    if (previousEnvironment === undefined) delete process.env.BOAT_AGENT_ENVIRONMENT;
    else process.env.BOAT_AGENT_ENVIRONMENT = previousEnvironment;
    if (previousKey === undefined) delete process.env.SUBQ_API_KEY;
    else process.env.SUBQ_API_KEY = previousKey;
  }
});

test("a missing device snapshot fails creation without trying a plain sandbox", async () => {
  const ctx = { runQuery: async () => null } as unknown as ActionCtx;
  const ref = sandboxRef("user");
  const create = spyOn(boat, "create").mockRejectedValue(new Error("Boat API 404 snapshot_not_found: Snapshot not found"));
  const previousEnvironment = process.env.BOAT_AGENT_ENVIRONMENT;
  const previousKey = process.env.SUBQ_API_KEY;
  delete process.env.BOAT_AGENT_ENVIRONMENT;
  process.env.SUBQ_API_KEY = "local-test";
  try {
    expect(await readySandbox(ctx, ref, "https://example.invalid").catch(error => error.code)).toBe("device_snapshot_unavailable");
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[1].options?.from).toBe(DEFAULT_DEVICE_SNAPSHOT);
  } finally {
    create.mockRestore();
    if (previousEnvironment === undefined) delete process.env.BOAT_AGENT_ENVIRONMENT;
    else process.env.BOAT_AGENT_ENVIRONMENT = previousEnvironment;
    if (previousKey === undefined) delete process.env.SUBQ_API_KEY;
    else process.env.SUBQ_API_KEY = previousKey;
  }
});

test("a device payload missing on a fresh allocation still fails on retry", () => {
  const home = mkdtempSync(join(tmpdir(), "boat-device-image-"));
  try {
    const env = { ...process.env, HOME: home };
    const root = join(home, "device-payload");
    const check = (fresh: boolean) => spawnSync("bash", ["-s"], {
      input: deviceImageCheck(fresh).replace("/opt/disposabl-devices", root),
      env,
    }).status;
    expect(check(false)).toBe(0);
    expect(check(true)).toBe(deviceImageMissingExit);
    expect(check(false)).toBe(deviceImageMissingExit);
    for (const path of ["android/sdk/emulator", "agent-sim/bin", "runtime-parts", "ios-device-seed", "agent-sim-home", "ios/x86sim/var"]) {
      mkdirSync(join(root, path), { recursive: true });
    }
    for (const path of ["android/sdk/emulator/emulator", "agent-sim/bin/agent-sim"]) {
      writeFileSync(join(root, path), "", { mode: 0o755 });
    }
    writeFileSync(join(root, "versions.txt"), "ios-input=touch\n");
    expect(check(false)).toBe(deviceImageMissingExit);
    writeFileSync(join(root, "versions.txt"), "ios-input=touch\nios-runtime-layout=nbd-parts-32m\ndevice-state=ephemeral\n");
    for (const path of ["android/quick-boot", "runtime-parts/part-0000", "runtime-parts.py", "runtime-parts.sha256", "ephemeral-device-state"]) {
      writeFileSync(join(root, path), "test payload");
    }
    const scratch = `/var/tmp/disposabl-devices-${process.getuid?.()}/iphone-duo`;
    symlinkSync(join(scratch, "device"), join(root, "ios/x86sim/var/device-a64-disposabl-duo"));
    symlinkSync(join(scratch, "installs"), join(root, "agent-sim-home/installs"));
    expect(check(false)).toBe(0);
    rmSync(join(home, ".local/share/disposabl-device-image-ephemeral-required"));
    const v2Marker = join(home, ".local/share/disposabl-device-image-v2-required");
    writeFileSync(v2Marker, "");
    writeFileSync(join(root, "versions.txt"), "ios-input=touch\nios-runtime-layout=nbd-parts-32m\n");
    expect(check(false)).toBe(0);
    expect(check(true)).toBe(deviceImageMissingExit);
    rmSync(v2Marker);
    rmSync(join(home, ".local/share/disposabl-device-image-ephemeral-required"));
    writeFileSync(join(home, ".local/share/disposabl-device-image-required"), "");
    writeFileSync(join(root, "versions.txt"), "ios-input=headless\n");
    expect(check(false)).toBe(0);
    expect(check(true)).toBe(deviceImageMissingExit);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("Exact runs from the baked kit after Boat discards the workspace cache", () => {
  const home = mkdtempSync(join(tmpdir(), "boat-exact-"));
  const kit = join(home, ".local/share/disposabl-exact-kit");
  try {
    mkdirSync(join(kit, "sdk/scripts"), { recursive: true });
    for (const marker of [".common-ready", ".web-tools-ready"]) writeFileSync(join(kit, marker), "");
    writeFileSync(join(kit, "EXACT_REF"), "b".repeat(40));
    writeFileSync(join(kit, "sdk/scripts/exact.mjs"), 'console.log("Exact from the snapshot")');
    const env = { ...process.env, HOME: home };
    const bootstrap = spawnSync("bash", ["-s"], { input: bootstrapR2Kit(defaultR2BaseUrl), encoding: "utf8", env });
    expect(bootstrap.status, bootstrap.stderr).toBe(0);
    rmSync(join(home, ".cache"), { recursive: true });
    const exact = spawnSync(join(home, ".local/bin/exact"), ["--help"], { encoding: "utf8", env });
    expect(exact.status, exact.stderr).toBe(0);
    expect(exact.stdout.trim()).toBe("Exact from the snapshot");
  } finally {
    rmSync(home, { recursive: true });
  }
});

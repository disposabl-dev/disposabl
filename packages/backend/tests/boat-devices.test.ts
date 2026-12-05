import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_DEVICE_SNAPSHOT, deviceLauncher, deviceSetupScript } from "../convex/agent/actions/devices";

test("deviceLauncher and deviceSetupScript pass bash syntax checks and fit Boat setupScript limits", () => {
  expect(DEFAULT_DEVICE_SNAPSHOT).toBe("disposabl-devices");
  expect(Buffer.byteLength(deviceSetupScript, "utf8")).toBeLessThan(64 * 1024);

  for (const [label, script] of [
    ["deviceLauncher", deviceLauncher],
    ["deviceSetupScript", deviceSetupScript],
  ]) {
    const res = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
    expect(res.status, `${label} failed bash -n: ${res.stderr}`).toBe(0);
  }

  expect(deviceLauncher).toContain("-no-snapshot-save -read-only");
  expect(deviceLauncher).toContain("9>&-");
  expect(deviceLauncher).toContain("/opt/disposabl-devices");
  expect(deviceLauncher).toContain("/var/tmp/disposabl-devices-");
  expect(deviceLauncher).toContain("findmnt -n -o SOURCE -T /opt/disposabl-devices");
  expect(deviceSetupScript).toContain("disposabl-device\" start-bg");
});

test("workspace and boat actions wire lean user snapshots, Exact R2 kit, and auto-started devices", () => {
  const actionsDir = join(import.meta.dir, "../convex/agent/actions");
  const boatSrc = readFileSync(join(actionsDir, "boat.ts"), "utf8");
  const workspaceSrc = readFileSync(join(actionsDir, "workspace.ts"), "utf8");
  const runSrc = readFileSync(join(actionsDir, "run.ts"), "utf8");

  expect(boatSrc).toContain("DEFAULT_DEVICE_SNAPSHOT");
  expect(boatSrc).toContain("setupScript: deviceSetupScript");
  expect(workspaceSrc).toContain("$HOME/.cache/exact-r2-kit");
  expect(workspaceSrc).toContain("$HOME/.boatignore");
  expect(workspaceSrc).toContain("disposabl-device\" start-bg");
  expect(runSrc).toContain("disposabl-device status");
  expect(runSrc).toContain("--prefetch-game-cache");
});

test("run-ready releases require verified private R2 app taps on fresh workers", async () => {
  const { parseRunReadyRelease } = await import("../convex/boat/runReadyRelease");
  const release = {
    version: "pilot-1",
    imageSha256: "a".repeat(64),
    manifestSha256: "b".repeat(64),
    runs: ["first", "second", "third"].map((sandbox, index) => ({
      sandboxId: `bx_${sandbox}`,
      cpuModel: index === 2 ? "26:68" : "26:2",
      androidTapMs: 60_000,
      iosTapMs: 66_000,
      freshWorker: true,
      snapshotsDisabled: true,
      appSourceVcpus: 4,
      transport: "private-r2",
    })),
  };
  expect(parseRunReadyRelease(JSON.stringify(release)).version).toBe("pilot-1");
  for (const change of [
    { transport: "private-boat" },
    { iosTapMs: 66_001 },
    { androidTapMs: 0 },
    { androidTapMs: "42000" },
    { freshWorker: false },
    { snapshotsDisabled: false },
    { appSourceVcpus: 8 },
    { sandboxId: "bx_second" },
  ]) {
    const [first, ...others] = release.runs;
    const candidate = { ...release, runs: [{ ...first, ...change }, ...others] };
    expect(() => parseRunReadyRelease(JSON.stringify(candidate))).toThrow();
  }
  expect(() => parseRunReadyRelease(JSON.stringify({ ...release, runs: release.runs.slice(0, 2) }))).toThrow();
  expect(() => parseRunReadyRelease(JSON.stringify({
    ...release, runs: release.runs.map(run => ({ ...run, cpuModel: "26:2" })),
  }))).toThrow();
});

test("Boat image setup carries only short-lived private read URLs and fits the setup request", async () => {
  const { runReadySetup, signedRunReadySetup } = await import("../convex/boat/runReadyRelease");
  const storage = {
    accountId: "e".repeat(32),
    bucket: "private-device-images",
    accessKeyId: "test-access-id",
    secretAccessKey: "never-send-the-r2-secret-to-a-worker",
  };
  const candidate = {
    version: "v1",
    imageSha256: "a".repeat(64),
    manifestSha256: "b".repeat(64),
    runs: [],
  };
  const issuedAt = Date.UTC(2026, 11, 5, 10);
  const setup = await signedRunReadySetup(JSON.stringify(storage), candidate, issuedAt);
  expect(await signedRunReadySetup(JSON.stringify(storage), candidate, issuedAt)).toBe(setup);
  expect(setup).toContain("X-Amz-Date=20261205T100000Z");
  const result = spawnSync("bash", ["-n"], { input: setup, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
  expect(Buffer.byteLength(setup)).toBeLessThan(65_536);
  expect(setup).not.toContain(storage.secretAccessKey);
  expect(setup).toContain("X-Amz-Expires=240");
  expect(setup).toContain("X-Amz-Signature=");
  expect(setup).toContain("devices.sqsh");
  expect(setup).toContain("ranges.json");
  expect(setup).not.toContain("apt-get");
  expect(() => runReadySetup("https://public.r2.dev/image", "https://public.r2.dev/manifest", "a".repeat(64))).toThrow();
  expect(() => runReadySetup(
    `https://${storage.accountId}.r2.cloudflarestorage.com/image"\nDISPOSABL_RUN_READY_2`,
    `https://${storage.accountId}.r2.cloudflarestorage.com/ranges.json`,
    "a".repeat(64),
  )).toThrow();

  const generator = join(import.meta.dir, "../boat/runReady/generate-bootstrap.ts");
  const generated = spawnSync("bun", [generator, "--check"], { encoding: "utf8" });
  expect(generated.status, generated.stderr).toBe(0);
});

test("the existing Exact R2 grant can boot the encrypted object without exporting an R2 access key", async () => {
  const { signedRunReadySetup } = await import("../convex/boat/runReadyRelease");
  const key = `v2/ci/device-pilot/${"a".repeat(24)}-pair.bin`;
  const indexSha256 = "b".repeat(64);
  const candidate = {
    version: "v1",
    imageSha256: "a".repeat(64),
    manifestSha256: indexSha256,
    runs: [],
    sealedImage: { key, bytes: 100_020, plainBytes: 99_500, indexOffset: 100_000, indexLength: 20, indexSha256 },
  };
  const imageUrl = `https://${"e".repeat(32)}.r2.cloudflarestorage.com/cache/${key}?X-Amz-Date=20261205T100000Z&X-Amz-Expires=7200&X-Amz-Credential=fixture&X-Amz-Signature=fixture`;
  const credentials = {
    imageUrl,
    decryptionCertificate: "-----BEGIN CERTIFICATE-----\nZml4dHVyZQ==\n-----END CERTIFICATE-----",
    decryptionIdentity: "-----BEGIN PRIVATE KEY-----\nZml4dHVyZQ==\n-----END PRIVATE KEY-----",
  };
  const now = Date.UTC(2026, 11, 5, 10, 0, 30);
  const setup = await signedRunReadySetup(JSON.stringify(credentials), candidate, now);
  expect(setup).toContain("sealed-v1");
  expect(setup).toContain("sealed-image.py");
  expect(setup).not.toContain("secretAccessKey");
  expect(spawnSync("bash", ["-n"], { input: setup }).status).toBe(0);
  await expect(signedRunReadySetup(
    JSON.stringify({ ...credentials, imageUrl: imageUrl.replace("-pair.bin", "-android.bin") }), candidate, now,
  )).rejects.toThrow("does not match");
  await expect(signedRunReadySetup(JSON.stringify(credentials), candidate, now + 7_000_000)).rejects.toThrow("boot window");
});

test("paired device commands restrict worker files to the turn's transfer names", async () => {
  const { deviceCommand, deviceTransferPath } = await import("../convex/boat/deviceOperations");
  const id = "00000000-0000-0000-0000-000000000001";
  expect(deviceCommand("android", ["install", "-r", id + ".apk"], id).command)
    .toContain(`adb -s emulator-5558 install '-r' '/home/user/boat-device-${id}.apk'`);
  expect(deviceCommand("iphone-duo", ["install", id + ".tar.gz"], id).command)
    .toContain(`guest upload '/home/user/boat-device-${id}.tar.gz'`);
  expect(deviceCommand("iphone-duo", ["screenshot"], id).output).toBe(`/home/user/boat-device-${id}.png`);
  expect(deviceCommand("android", ["shell", "echo", "it's"], id).command).toContain("'it'\"'\"'s'");
  expect(() => deviceTransferPath("../../tmp/secret.apk")).toThrow();
  expect(() => deviceCommand("android", ["-H", "unrelated-host"], id)).toThrow();
  expect(() => deviceCommand("iphone-duo", ["install", "/etc/passwd"], id)).toThrow();
});

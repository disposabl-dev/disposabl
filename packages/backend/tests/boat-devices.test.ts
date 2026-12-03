import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deviceLauncher } from "../convex/agent/actions/devices";

test("device launcher installs only a verified bundle and reuses it on the same VM", () => {
  const home = mkdtempSync(join(tmpdir(), "boat-device-bundle-"));
  try {
    const bin = join(home, "bin");
    const fixture = join(home, "fixture");
    const launcher = join(bin, "disposabl-device");
    mkdirSync(bin);
    mkdirSync(fixture);
    writeFileSync(launcher, deviceLauncher("https://r2.example.invalid/v2"), { mode: 0o755 });
    writeFileSync(join(bin, "flock"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
    writeFileSync(join(fixture, "run.sh"), "#!/bin/sh\nprintf '%s\\n' \"$2\"\n", { mode: 0o755 });
    execFileSync("bash", ["-euo", "pipefail", "-c", 'tar -cf - -C "$1" . | zstd -q -o "$2"', "_", fixture, join(home, "device.tar.zst")]);
    const hash = createHash("sha256").update(readFileSync(join(home, "device.tar.zst"))).digest("hex");
    const manifest = {
      slot: "device-android",
      prefix: "versions/device-android/20261203000000-0123456789",
      sha256: "0".repeat(64),
    };
    writeFileSync(join(bin, "curl"), `#!/bin/bash
while (($#)); do
  case "$1" in
    -o) cp "$HOME/device.tar.zst" "$2"; exit ;;
    https://*/current/device-android.json) cat "$HOME/current.json"; exit ;;
    *) shift ;;
  esac
done
exit 1
`, { mode: 0o755 });
    const run = (...args: string[]) => spawnSync(launcher, ["android", ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, PATH: `${bin}:${process.env.PATH}` },
    });
    const installed = join(home, ".cache/disposabl-devices/android/bundle/run.sh");
    writeFileSync(join(home, "current.json"), JSON.stringify(manifest));
    expect(run("cache").status).toBe(1);
    expect(existsSync(installed)).toBe(false);
    writeFileSync(join(home, "current.json"), JSON.stringify({ ...manifest, sha256: hash }));
    const result = run("cache");
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(installed)).toBe(true);
    rmSync(join(home, "current.json"));
    expect(run("status").stdout.trim()).toBe("status");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildBackgroundToolchainSyncCommand,
  SANDBOX_TOOLCHAIN_SYNC_SCRIPT,
  TOOLCHAIN_SYNC_KEY_FILE,
  TOOLCHAIN_SYNC_MARKER,
  TOOLCHAIN_SYNC_PATH,
} from "../convex/v2/agent/toolchainSync";

function assertValidBash(script: string) {
  const res = Bun.spawnSync(["bash", "-n"], {
    stdin: Buffer.from(script, "utf8"),
    stdout: "pipe",
    stderr: "pipe",
  });
  if (res.exitCode !== 0) {
    throw new Error(`Invalid bash syntax:\n${res.stderr.toString()}`);
  }
}

describe("sandbox toolchain background sync", () => {
  test("SANDBOX_TOOLCHAIN_SYNC_SCRIPT has valid bash syntax and required markers", () => {
    assertValidBash(SANDBOX_TOOLCHAIN_SYNC_SCRIPT);
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain(TOOLCHAIN_SYNC_MARKER);
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain("/opt/disposabl/bin/one");
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain("https://peachsim.com/install.sh");
    const chmodIdx = SANDBOX_TOOLCHAIN_SYNC_SCRIPT.indexOf('chmod 0644 "$install_sh"');
    const runInstallIdx = SANDBOX_TOOLCHAIN_SYNC_SCRIPT.indexOf('sh "$install_sh"');
    expect(chmodIdx).toBeGreaterThan(-1);
    expect(runInstallIdx).toBeGreaterThan(chmodIdx);
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('"$peach_bin" upgrade');
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain("peach runtime install");
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('chmod -R ug+rwX,o+rX "$SB_HOME/.peach/runtimes" "$SB_HOME/.peach/cache"');
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('SB_USER="cubicle"');
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain('SB_USER="user"');
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain("active_tunnels");
    expect(SANDBOX_TOOLCHAIN_SYNC_SCRIPT).toContain("flock -n 9");
  });

  test("toolchainSync.ts avoids Node Buffer global so Convex V8 analysis succeeds", () => {
    const source = readFileSync(resolve(import.meta.dir, "../convex/v2/agent/toolchainSync.ts"), "utf8");
    expect(source).not.toContain("Buffer.from");
  });

  test("buildBackgroundToolchainSyncCommand generates valid non-blocking bash with and without peach key", () => {
    const withoutKey = buildBackgroundToolchainSyncCommand();
    assertValidBash(withoutKey);
    expect(withoutKey).toContain(TOOLCHAIN_SYNC_PATH);
    expect(withoutKey).toContain("systemd-run --quiet --no-block");
    expect(withoutKey).not.toContain(TOOLCHAIN_SYNC_KEY_FILE);

    const keyB64 = Buffer.from("pk_test_123", "utf8").toString("base64");
    const withKey = buildBackgroundToolchainSyncCommand(keyB64);
    assertValidBash(withKey);
    expect(withKey).toContain(TOOLCHAIN_SYNC_KEY_FILE);
    expect(withKey).toContain("chmod 0600");
    expect(withKey).toContain(keyB64);

    const withKeyFile = buildBackgroundToolchainSyncCommand(undefined, { keySourceFile: "/dev/shm/.peach-init.key" });
    assertValidBash(withKeyFile);
    expect(withKeyFile).toContain("/dev/shm/.peach-init.key");
    expect(withKeyFile).toContain(TOOLCHAIN_SYNC_KEY_FILE);
    expect(withKeyFile).not.toContain(keyB64);
  });
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildTemplateSyncCommand,
  TEMPLATE_PEACH_KEY_FILE,
  TEMPLATE_SCRUB_CMD,
  waitForBoatTemplateReady,
} from "../convex/v2/agent/sandbox";
import { TOOLCHAIN_SYNC_KEY_FILE, TOOLCHAIN_SYNC_PATH } from "../convex/v2/agent/toolchainSync";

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

describe("sandbox template refresh", () => {
  test("TEMPLATE_PEACH_KEY_FILE uses /tmp so Boat /files API allows writing it", () => {
    expect(TEMPLATE_PEACH_KEY_FILE.startsWith("/tmp/")).toBe(true);
    expect(TEMPLATE_PEACH_KEY_FILE.startsWith("/dev/shm/")).toBe(false);
    expect(TEMPLATE_SCRUB_CMD).toContain(TEMPLATE_PEACH_KEY_FILE);
    expect(TEMPLATE_SCRUB_CMD).toContain(TOOLCHAIN_SYNC_KEY_FILE);
  });

  test("buildTemplateSyncCommand produces valid bash and cleans up staged key before setup and on EXIT", () => {
    for (const user of ["user", "cubicle"] as const) {
      for (const needsFullSetup of [false, true]) {
        const withKey = buildTemplateSyncCommand({ user, needsFullSetup, setupSha: "deadbeef12345678", hasPeachKey: true });
        assertValidBash(withKey);

        const trapIdx = withKey.indexOf("trap cleanup EXIT");
        const chmodIdx = withKey.indexOf(`chmod 0600 '${TEMPLATE_PEACH_KEY_FILE}'`);
        const moveIdx = withKey.indexOf(`rm -f "$1"' _ '${TEMPLATE_PEACH_KEY_FILE}' '${TOOLCHAIN_SYNC_KEY_FILE}'`);
        const syncIdx = withKey.indexOf(`sudo '${TOOLCHAIN_SYNC_PATH}' --force --no-restart`);

        expect(trapIdx).toBeGreaterThan(-1);
        expect(chmodIdx).toBeGreaterThan(trapIdx);
        expect(moveIdx).toBeGreaterThan(chmodIdx);
        expect(syncIdx).toBeGreaterThan(moveIdx);

        if (needsFullSetup) {
          const setupIdx = withKey.indexOf("bash /tmp/setup-disposabl-sandbox.sh");
          expect(setupIdx).toBeGreaterThan(moveIdx);
        }

        const withoutKey = buildTemplateSyncCommand({ user, needsFullSetup, setupSha: "deadbeef12345678", hasPeachKey: false });
        assertValidBash(withoutKey);
        expect(withoutKey).toContain("trap cleanup EXIT");
        expect(withoutKey).not.toContain(`chmod 0600 '${TEMPLATE_PEACH_KEY_FILE}'`);
      }
    }
  });

  test("waitForBoatTemplateReady returns immediately when already ready", async () => {
    let polls = 0;
    const row = await waitForBoatTemplateReady(
      { state: "ready" },
      async () => {
        polls++;
        return { state: "ready" };
      },
      { sleepFn: async () => {} },
    );
    expect(row.state).toBe("ready");
    expect(polls).toBe(0);
  });

  test("waitForBoatTemplateReady polls with capped exponential backoff until ready", async () => {
    const states = ["provisioning", "provisioning", "provisioned", "provisioned", "ready"];
    const delays: number[] = [];
    let idx = 0;

    const row = await waitForBoatTemplateReady(
      { state: "creating" },
      async () => ({ state: states[idx++]! }),
      {
        sleepFn: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(row.state).toBe("ready");
    expect(delays).toEqual([250, 500, 1_000, 2_000, 2_000]);
  });

  test("waitForBoatTemplateReady throws on broken state, missing row, or timeout", async () => {
    await expect(
      waitForBoatTemplateReady(
        { state: "creating" },
        async () => ({ state: "cancelled", lastError: "no capacity" }),
        { sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/entered cancelled: no capacity/);

    await expect(
      waitForBoatTemplateReady(
        { state: "creating" },
        async () => null,
        { sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/disappeared/);

    await expect(
      waitForBoatTemplateReady(
        { state: "provisioning" },
        async () => ({ state: "provisioning" }),
        { timeoutMs: -1, sleepFn: async () => {} },
      ),
    ).rejects.toThrow(/Timed out/);
  });

  test("refreshBoatTemplate never calls boat.refresh during readiness polling", () => {
    const source = readFileSync(resolve(import.meta.dir, "../convex/v2/agent/sandbox.ts"), "utf8");
    const start = source.indexOf("export const refreshBoatTemplate = internalAction(");
    const end = source.indexOf("export const cleanupCubicleTemplate = internalAction(");
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);

    const body = source.slice(start, end);
    expect(body).toContain("waitForBoatTemplateReady");
    expect(body).toContain("components.boat.sandboxes.get");
    expect(body).not.toContain("boat.refresh(");
    expect(body).not.toContain("/dev/shm/");
  });
});

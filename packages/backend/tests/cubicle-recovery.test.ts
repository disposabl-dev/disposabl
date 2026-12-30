import { describe, expect, test } from "bun:test";
import type { CubicleBox, CubicleBoxState } from "../convex/agent/cubicleClient";
import { ensureCubicle, stopProvider, type EnsureCubicleDeps } from "../convex/agent/sandboxCore";

function makeBox(overrides: Partial<CubicleBox> = {}): CubicleBox {
  return {
    id: overrides.id ?? "box-1",
    name: overrides.name ?? "disposabl-u1",
    org: { id: "org-1", name: "disposabl" },
    size: "default",
    baseImage: "ubuntu-ci",
    isDesktop: false,
    environment: null,
    labels: overrides.labels ?? { app: "disposabl", owner: "user-1", session: "old-sid" },
    state: overrides.state ?? "running",
    memorySaved: false,
    failure: overrides.failure ?? null,
    pauseOnIdleSeconds: overrides.pauseOnIdleSeconds ?? 600,
    lastActivityAt: null,
    pauseAt: null,
    expiresAt: null,
    sourceSnapshotId: null,
    ssh: { user: "cubicle", host: null, command: null, hostname: null, hostKey: null },
    createdAt: "2026-12-30T00:00:00Z",
  };
}

function makeMockClient(overrides: Partial<NonNullable<EnsureCubicleDeps["client"]>> = {}) {
  const calls: string[] = [];
  const client: NonNullable<EnsureCubicleDeps["client"]> = {
    getBox: async () => null,
    deleteBox: async (id, opts) => {
      calls.push(`delete:${id}:${Boolean(opts?.wait)}`);
    },
    startBox: async (id) => {
      calls.push(`start:${id}`);
      return makeBox({ id, state: "running" });
    },
    pauseBox: async (id) => {
      calls.push(`pause:${id}`);
      return makeBox({ id, state: "paused" });
    },
    waitForBoxState: async (id) => {
      calls.push(`wait:${id}`);
      return makeBox({ id, state: "running" });
    },
    updateBox: async (id, patch) => {
      calls.push(`update:${id}`);
      return makeBox({
        id,
        state: "running",
        labels: { app: "disposabl", owner: "user-1", ...(patch.labels as Record<string, string>) },
        pauseOnIdleSeconds: patch.pauseOnIdleSeconds ?? 600,
      });
    },
    writeFile: async (id, path) => {
      calls.push(`write:${id}:${path}`);
    },
    execCommand: async (id) => {
      calls.push(`exec:${id}`);
      return {
        id: "cmd-1",
        exitCode: 0,
        timedOut: false,
        stdout: "",
        stderr: "",
        outputTruncated: false,
        state: "complete",
        failure: null,
      };
    },
    ...overrides,
  };
  return { client, calls };
}

describe("Cubicle failed-box self-healing", () => {
  const ref = { ownerId: "user-1", key: "user-1:disposabl-environment" };

  test("deletes an existing failed Cubicle box and recreates a fresh running box, preserving startup compute timestamp and cleanup tracking", async () => {
    const failedBox = makeBox({ id: "box-failed", state: "failed", failure: "vm_crashed" });
    const freshBox = makeBox({ id: "box-fresh", state: "running" });
    let afterDeleteMs = 0;
    const { client, calls } = makeMockClient({
      deleteBox: async (id, opts) => {
        calls.push(`delete:${id}:${Boolean(opts?.wait)}`);
        await new Promise((r) => setTimeout(r, 15));
        afterDeleteMs = Date.now();
      },
    });
    const startEvents: Array<{ sid: string; opts?: { sinceMs?: number; deferTick?: boolean } }> =
      [];
    let createdCount = 0;

    const result = await ensureCubicle(
      ref,
      async () => false,
      async (sid, opts) => {
        startEvents.push({ sid, opts });
        calls.push(opts?.deferTick ? `markStart:${sid}` : `scheduleTick:${sid}`);
      },
      {
        client,
        getExisting: async () => failedBox,
        create: async (_r, sid) => {
          createdCount++;
          calls.push(`create:${sid}`);
          return { ...freshBox, labels: { ...freshBox.labels, session: sid } };
        },
        peachApiKey: "",
      },
    );

    expect(createdCount).toBe(1);
    expect(result.id).toBe("box-fresh");
    expect(result.state).toBe("running");
    // Startup is marked before deletion (so cleanup runs if anything fails mid-recovery),
    // while the usage tick is scheduled only after updateBox labels the replacement box,
    // with `sinceMs` captured after the old box is deleted so deletion wait isn't billed.
    expect(calls[0]).toStartWith("markStart:");
    expect(calls[1]).toBe("delete:box-failed:true");
    const updateIdx = calls.indexOf("update:box-fresh");
    const scheduleIdx = calls.findIndex((c) => c.startsWith("scheduleTick:"));
    expect(updateIdx).toBeGreaterThan(1);
    expect(scheduleIdx).toBeGreaterThan(updateIdx);
    expect(startEvents).toHaveLength(2);
    expect(startEvents[0]?.opts?.deferTick).toBe(true);
    expect(startEvents[1]?.opts?.deferTick).toBeUndefined();
    expect(afterDeleteMs).toBeGreaterThan(0);
    expect(startEvents[1]?.opts?.sinceMs).toBeGreaterThanOrEqual(afterDeleteMs);
    expect(calls).toContain("exec:box-fresh");
  });

  test("marks startup attempted even if updateBox fails so callers still clean up the resumed box", async () => {
    const pausedBox = makeBox({ id: "box-paused", state: "paused" });
    const { client } = makeMockClient({
      updateBox: async () => {
        throw new Error("updateBox boom");
      },
    });
    let markedStarted = false;
    let tickScheduled = false;

    await expect(
      ensureCubicle(
        ref,
        async () => false,
        async (_sid, opts) => {
          markedStarted = true;
          if (!opts?.deferTick) tickScheduled = true;
        },
        {
          client,
          getExisting: async () => pausedBox,
          peachApiKey: "",
        },
      ),
    ).rejects.toThrow("updateBox boom");

    expect(markedStarted).toBe(true);
    expect(tickScheduled).toBe(false);
  });

  test("handles box transitioning to deleting during startup wait by including deleting in target states", async () => {
    const startingBox = makeBox({ id: "box-starting", state: "starting" });
    const freshBox = makeBox({ id: "box-after-del", state: "running" });
    const seenTargets: Array<string[]> = [];
    const { client, calls } = makeMockClient({
      waitForBoxState: async (id, targets) => {
        seenTargets.push([...targets]);
        calls.push(`wait:${id}:${[...targets].sort().join(",")}`);
        if (id === "box-starting" && targets.has("deleting")) {
          return makeBox({ id, state: "deleting" });
        }
        return null;
      },
    });

    const result = await ensureCubicle(
      ref,
      async () => false,
      async () => {},
      {
        client,
        getExisting: async () => startingBox,
        create: async (_r, sid) => ({ ...freshBox, labels: { ...freshBox.labels, session: sid } }),
        peachApiKey: "",
      },
    );

    expect(result.id).toBe("box-after-del");
    expect(seenTargets[0]).toContain("deleting");
    expect(seenTargets[0]).toContain("running");
  });

  test("refuses to delete a failed Cubicle box owned by another user", async () => {
    const foreignBox = makeBox({
      id: "box-foreign",
      state: "failed",
      labels: { owner: "other-user" },
    });
    const { client, calls } = makeMockClient();

    await expect(
      ensureCubicle(
        ref,
        async () => false,
        async () => {},
        {
          client,
          getExisting: async () => foreignBox,
          create: async () => makeBox({ id: "should-not-create" }),
          peachApiKey: "",
        },
      ),
    ).rejects.toThrow("Unexpected Cubicle owner.");
    expect(calls).toEqual([]);
  });

  test("waits for a deleting Cubicle box to finish disappearing before creating a new one", async () => {
    const deletingBox = makeBox({ id: "box-del", state: "deleting" });
    const freshBox = makeBox({ id: "box-new", state: "running" });
    const { client, calls } = makeMockClient({
      waitForBoxState: async (id) => {
        calls.push(`wait-del:${id}`);
        return null;
      },
    });

    const result = await ensureCubicle(
      ref,
      async () => false,
      async () => {},
      {
        client,
        getExisting: async () => deletingBox,
        create: async (_r, sid) => ({ ...freshBox, labels: { ...freshBox.labels, session: sid } }),
        peachApiKey: "",
      },
    );

    expect(result.id).toBe("box-new");
    expect(calls[0]).toBe("wait-del:box-del");
    expect(calls.some((c) => c.startsWith("delete:"))).toBe(false);
  });

  test("recreates once when a paused box fails during start, and does not loop if recreation also fails", async () => {
    const pausedBox = makeBox({ id: "box-paused", state: "paused" });
    const freshBox = makeBox({ id: "box-recovered", state: "running" });
    const { client, calls } = makeMockClient({
      startBox: async (id) => {
        calls.push(`start:${id}`);
        return makeBox({ id, state: "failed" });
      },
      waitForBoxState: async (id) => {
        calls.push(`wait:${id}`);
        return makeBox({ id, state: "failed" });
      },
    });

    const recovered = await ensureCubicle(
      ref,
      async () => false,
      async () => {},
      {
        client,
        getExisting: async () => pausedBox,
        create: async (_r, sid) => ({ ...freshBox, labels: { ...freshBox.labels, session: sid } }),
        peachApiKey: "",
      },
    );
    expect(recovered.id).toBe("box-recovered");
    expect(calls).toContain("delete:box-paused:true");

    // If the recreated box ALSO fails, fail cleanly without looping
    let createAttempts = 0;
    const { client: failingClient } = makeMockClient({
      waitForBoxState: async (id) => makeBox({ id, state: "failed" as CubicleBoxState }),
    });
    await expect(
      ensureCubicle(
        ref,
        async () => false,
        async () => {},
        {
          client: failingClient,
          getExisting: async () => makeBox({ id: "box-bad-1", state: "failed" }),
          create: async () => {
            createAttempts++;
            return makeBox({ id: "box-bad-2", state: "failed" });
          },
          peachApiKey: "",
        },
      ),
    ).rejects.toThrow("Cubicle could not start.");
    expect(createAttempts).toBe(1);
  });

  test("stopProvider deletes a failed Cubicle box instead of calling pauseBox", async () => {
    const failedBox = makeBox({ id: "box-failed", state: "failed" });
    const { client, calls } = makeMockClient();

    const stopped = await stopProvider({} as never, ref, "cubicle", failedBox, undefined, client);
    expect(stopped).toBe(true);
    expect(calls).toEqual(["delete:box-failed:true"]);
  });
});

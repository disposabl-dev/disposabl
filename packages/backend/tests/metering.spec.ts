import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { internal } from "../convex/_generated/api";
import { MINUTE_MS, NANOS_PER_CREDIT, nextSandboxCheckDelayMs } from "../convex/metering";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  return t;
}

describe("metering (ai-budget + Autumn single source of truth)", () => {
  test("accumulates sub-cent AI nanodollars accurately into whole credits", async () => {
    const t = setupTest();
    const userId = await t.run(async (ctx) => {
      const uid = await ctx.db.insert("users", {});
      await ctx.db.insert("agentThreads", {
        userId: uid,
        threadId: "thread_meter_1",
        state: { kind: "idle", stoppedThroughOrder: -1 },
        lastInputTokens: 0,
        lastCachedInputTokens: 0,
        lastOutputTokens: 0,
        lastCostUsd: 0,
        totalInputTokens: 0,
        totalCachedInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
      });
      return uid;
    });

    // $0.004 + $0.004 + $0.004 = $0.012 -> 1 credit deducted, $0.002 remainder carried forward.
    const c1 = await t.mutation(internal.metering.consumePendingAiNanos, {
      userId,
      costNanos: 4_000_000,
    });
    const c2 = await t.mutation(internal.metering.consumePendingAiNanos, {
      userId,
      costNanos: 4_000_000,
    });
    const c3 = await t.mutation(internal.metering.consumePendingAiNanos, {
      userId,
      costNanos: 4_000_000,
    });
    const c4 = await t.mutation(internal.metering.consumePendingAiNanos, {
      userId,
      costNanos: 8_000_000,
    });

    expect(c1).toBe(0);
    expect(c2).toBe(0);
    expect(c3).toBe(1);
    expect(c4).toBe(1);
    expect(NANOS_PER_CREDIT).toBe(10_000_000);
  });

  test("claimSandboxMinutes partitions heartbeat and stop elapsed time with zero double-billing", async () => {
    const t = setupTest();
    const userId = await t.run(async (ctx) => {
      const uid = await ctx.db.insert("users", {});
      await ctx.db.insert("agentThreads", {
        userId: uid,
        threadId: "thread_meter_2",
        state: { kind: "idle", stoppedThroughOrder: -1 },
        lastInputTokens: 0,
        lastCachedInputTokens: 0,
        lastOutputTokens: 0,
        lastCostUsd: 0,
        totalInputTokens: 0,
        totalCachedInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
        sandboxBillingActive: true,
        sandboxBilledThroughAt: Date.now() - 185_000, // 3m 5s ago
      });
      return uid;
    });

    const hb = await t.mutation(internal.metering.claimSandboxMinutes, {
      userId,
      mode: "heartbeat",
    });
    expect(hb.active).toBe(true);
    expect(hb.minutes).toBe(3);

    // Stopping right after bills only the remaining partial minute (1 min), then deactivates.
    const stop = await t.mutation(internal.metering.claimSandboxMinutes, {
      userId,
      mode: "stop",
    });
    expect(stop.active).toBe(false);
    expect(stop.minutes).toBe(1);

    // Subsequent stop/heartbeat sees inactive and charges 0.
    const again = await t.mutation(internal.metering.claimSandboxMinutes, {
      userId,
      mode: "stop",
    });
    expect(again.active).toBe(false);
    expect(again.minutes).toBe(0);
  });

  test("adaptive 10-minute sandbox checkpoint wakes early when balance is low", async () => {
    const t = setupTest();
    const userId = await t.run(async (ctx) => {
      const uid = await ctx.db.insert("users", {});
      await ctx.db.insert("agentThreads", {
        userId: uid,
        threadId: "thread_meter_3",
        state: { kind: "idle", stoppedThroughOrder: -1 },
        lastInputTokens: 0,
        lastCachedInputTokens: 0,
        lastOutputTokens: 0,
        lastCostUsd: 0,
        totalInputTokens: 0,
        totalCachedInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
        sandboxBillingActive: true,
        sandboxBilledThroughAt: Date.now() - 245_000, // 4m 5s ago
      });
      return uid;
    });

    const state = await t.query(internal.metering.getSandboxBillingState, { userId });
    expect(state.active).toBe(true);
    expect(Math.floor((Date.now() - state.billedThroughAt) / MINUTE_MS)).toBe(4);

    // Plenty of balance -> wait the remaining 6 min until the 10-min flush.
    expect(nextSandboxCheckDelayMs(4, 500)).toBe(6 * MINUTE_MS);
    // Low balance (3 credits left) -> wake in 3 min instead of 6 so balance can't overshoot!
    expect(nextSandboxCheckDelayMs(4, 3)).toBe(3 * MINUTE_MS);
    // Fresh flush with 100 credits left -> wait full 10 min.
    expect(nextSandboxCheckDelayMs(0, 100)).toBe(10 * MINUTE_MS);
  });
});

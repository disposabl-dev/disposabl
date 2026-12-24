import { AIBudget } from "@convex-dev/ai-budget";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction, internalQuery } from "./_generated/server";
import { internalMutation } from "./functions";
import { agentThread } from "./machines";
import { MODEL_ID } from "./agent/config";
import { getSandboxProvider, getSandboxRow, READY_SANDBOX_STATES, sandboxRefFor, scheduleStopSandbox } from "./agent/sandboxProvider";

export const aiBudget = new AIBudget(components.aiBudget, {
  defaultModel: MODEL_ID,
});

/** 1 credit = $0.01 = 10,000,000 nanodollars (and 1 minute of sandbox compute = 1 credit). */
export const NANOS_PER_CREDIT = 10_000_000;
export const MINUTE_MS = 60_000;
/** Flush running sandbox compute at most once every 10 minutes (or on stop/depletion). */
export const SANDBOX_FLUSH_MINUTES = 10;
const MAX_TRACK_ATTEMPTS = 5;
const READY_SANDBOX_STATES_LOCAL = READY_SANDBOX_STATES;

export function nextSandboxCheckDelayMs(unbilledMinutes: number, effectiveBalance: number): number {
  const untilFlush = Math.max(1, SANDBOX_FLUSH_MINUTES - unbilledMinutes);
  const untilEmpty = Math.max(1, Math.floor(effectiveBalance));
  return Math.min(untilFlush, untilEmpty) * MINUTE_MS;
}

export const consumePendingAiNanos = internalMutation({
  args: {
    userId: v.id("users"),
    costNanos: v.number(),
  },
  returns: v.number(),
  handler: async (ctx, { userId, costNanos }) => {
    if (!Number.isFinite(costNanos) || costNanos <= 0) return 0;
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row) return Math.floor(costNanos / NANOS_PER_CREDIT);
    const total = (row.pendingAiNanos ?? 0) + Math.round(costNanos);
    const credits = Math.floor(total / NANOS_PER_CREDIT);
    const remainder = total - credits * NANOS_PER_CREDIT;
    await ctx.db.patch("agentThreads", row._id, { pendingAiNanos: remainder });
    return credits;
  },
});

export const getSandboxBillingState = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({
    active: v.boolean(),
    billedThroughAt: v.number(),
  }),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row || !row.sandboxBillingActive || !row.sandboxBilledThroughAt) {
      return { active: false, billedThroughAt: 0 };
    }
    return { active: true, billedThroughAt: row.sandboxBilledThroughAt };
  },
});

function unbilledMinutesFromState(state: { active: boolean; billedThroughAt: number }, now = Date.now()): number {
  if (!state.active || !state.billedThroughAt) return 0;
  return Math.floor(Math.max(0, now - state.billedThroughAt) / MINUTE_MS);
}

/**
 * Checks live Autumn balance minus any currently unbilled active sandbox minutes,
 * so multi-step AI turns + subagents can never overshoot combined AI + compute balance.
 */
export const checkEffectiveCredits = internalAction({
  args: { userId: v.id("users"), required: v.optional(v.number()) },
  returns: v.object({
    enabled: v.boolean(),
    allowed: v.boolean(),
    balance: v.number(),
    unbilledMinutes: v.number(),
    effectiveBalance: v.number(),
    plan: v.union(v.string(), v.null()),
  }),
  handler: async (
    ctx,
    { userId, required = 1 },
  ): Promise<{
    enabled: boolean;
    allowed: boolean;
    balance: number;
    unbilledMinutes: number;
    effectiveBalance: number;
    plan: string | null;
  }> => {
    const [autumn, sandboxState] = await Promise.all([
      ctx.runAction(internal.stores.checkCredits, { userId, required: 1 }),
      ctx.runQuery(internal.metering.getSandboxBillingState, { userId }),
    ]);
    const unbilledMinutes = unbilledMinutesFromState(sandboxState);
    if (!autumn.enabled) {
      return {
        enabled: false,
        allowed: true,
        balance: 0,
        unbilledMinutes: 0,
        effectiveBalance: 0,
        plan: null,
      };
    }
    const effectiveBalance = autumn.balance - unbilledMinutes;
    const allowed = autumn.allowed && effectiveBalance >= required;
    return {
      enabled: true,
      allowed,
      balance: autumn.balance,
      unbilledMinutes,
      effectiveBalance,
      plan: autumn.plan,
    };
  },
});

export const syncDeduction = internalAction({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    idempotencyKey: v.string(),
    properties: v.optional(v.record(v.string(), v.any())),
    attempt: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, credits, idempotencyKey, properties, attempt = 1 }): Promise<null> => {
    if (!Number.isFinite(credits) || credits <= 0) return null;
    try {
      await ctx.runAction(internal.stores.deductCredits, {
        userId,
        credits,
        idempotencyKey,
        ...(properties ? { properties } : {}),
      });
    } catch (err) {
      if (attempt < MAX_TRACK_ATTEMPTS) {
        const delayMs = 2_000 * 2 ** (attempt - 1);
        await ctx.scheduler.runAfter(delayMs, internal.metering.syncDeduction, {
          userId,
          credits,
          idempotencyKey,
          ...(properties ? { properties } : {}),
          attempt: attempt + 1,
        });
      } else {
        console.error(
          JSON.stringify({
            category: "metering",
            event: "autumn_track_failed",
            userId,
            credits,
            idempotencyKey,
            attempt,
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
    return null;
  },
});

/**
 * Records an LLM call in @convex-dev/ai-budget (authoritative gateway cost or real model pricing)
 * and syncs whole accumulated credits to Autumn with labeled properties.
 */
export const settleAiUsage = internalAction({
  args: {
    userId: v.id("users"),
    model: v.string(),
    actionName: v.string(),
    idempotencyKey: v.string(),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    cachedTokens: v.optional(v.number()),
    costUsd: v.optional(v.number()),
    latencyMs: v.optional(v.number()),
    error: v.optional(v.string()),
  },
  returns: v.object({
    costNanos: v.number(),
    creditsDeducted: v.number(),
  }),
  handler: async (ctx, args): Promise<{ costNanos: number; creditsDeducted: number }> => {
    const authoritativeNanos =
      typeof args.costUsd === "number" && Number.isFinite(args.costUsd) && args.costUsd >= 0
        ? Math.round(args.costUsd * 1e9)
        : undefined;

    const begun = await aiBudget.begin(ctx, {
      userId: args.userId,
      model: args.model,
      action: args.actionName,
      tags: [{ dimension: "kind", value: "ai" }],
      estimatedCostNanos: authoritativeNanos ?? 0,
      idempotencyKey: args.idempotencyKey,
    });

    if (!begun.allowed) {
      return { costNanos: 0, creditsDeducted: 0 };
    }

    const settled = await aiBudget.settle(ctx, {
      requestId: begun.requestId,
      ...(args.promptTokens !== undefined ? { promptTokens: args.promptTokens } : {}),
      ...(args.completionTokens !== undefined ? { completionTokens: args.completionTokens } : {}),
      ...(args.cachedTokens !== undefined ? { cachedTokens: args.cachedTokens } : {}),
      ...(authoritativeNanos !== undefined ? { costNanos: authoritativeNanos } : {}),
      ...(args.latencyMs !== undefined ? { latencyMs: args.latencyMs } : {}),
      ...(args.error !== undefined ? { error: args.error } : {}),
    });

    const costNanos = Math.max(0, Math.round(settled.costNanos));
    if (costNanos <= 0) {
      return { costNanos: 0, creditsDeducted: 0 };
    }

    await ctx.runMutation(internal.agent.internal.recordUsage, {
      userId: args.userId,
      ...(args.promptTokens !== undefined ? { inputTokens: args.promptTokens } : {}),
      ...(args.cachedTokens !== undefined ? { cachedInputTokens: args.cachedTokens } : {}),
      ...(args.completionTokens !== undefined ? { outputTokens: args.completionTokens } : {}),
      costUsd: costNanos / 1e9,
    });

    const credits = await ctx.runMutation(internal.metering.consumePendingAiNanos, {
      userId: args.userId,
      costNanos,
    });

    if (credits > 0) {
      await ctx.runAction(internal.metering.syncDeduction, {
        userId: args.userId,
        credits,
        idempotencyKey: `ai:${args.idempotencyKey}`,
        properties: {
          kind: "ai",
          description: `AI usage (${args.model})`,
          model: args.model,
          action: args.actionName,
          ...(args.promptTokens !== undefined ? { input_tokens: args.promptTokens } : {}),
          ...(args.cachedTokens !== undefined ? { cached_tokens: args.cachedTokens } : {}),
          ...(args.completionTokens !== undefined ? { output_tokens: args.completionTokens } : {}),
          cost_usd: Number((costNanos / 1e9).toFixed(6)),
        },
      });
    }

    return { costNanos, creditsDeducted: credits };
  },
});

export const startSandboxBilling = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row || row.sandboxBillingActive) return null;
    const now = Date.now();
    await ctx.db.patch("agentThreads", row._id, {
      sandboxBillingActive: true,
      sandboxBilledThroughAt: now,
    });
    // First check runs at most 10 minutes out (or earlier if caller sees low balance via AI calls).
    await ctx.scheduler.runAfter(
      SANDBOX_FLUSH_MINUTES * MINUTE_MS,
      internal.metering.sandboxBillingTick,
      { userId },
    );
    return null;
  },
});

export const claimSandboxMinutes = internalMutation({
  args: {
    userId: v.id("users"),
    mode: v.union(v.literal("heartbeat"), v.literal("stop")),
  },
  returns: v.object({
    active: v.boolean(),
    minutes: v.number(),
    billedThroughAt: v.number(),
  }),
  handler: async (ctx, { userId, mode }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row || !row.sandboxBillingActive || !row.sandboxBilledThroughAt) {
      return { active: false, minutes: 0, billedThroughAt: 0 };
    }
    const now = Date.now();
    const elapsedMs = Math.max(0, now - row.sandboxBilledThroughAt);
    const minutes =
      mode === "stop"
        ? elapsedMs > 0
          ? Math.ceil(elapsedMs / MINUTE_MS)
          : 0
        : Math.floor(elapsedMs / MINUTE_MS);
    const nextBilledThrough =
      mode === "stop" ? now : row.sandboxBilledThroughAt + minutes * MINUTE_MS;
    await ctx.db.patch("agentThreads", row._id, {
      sandboxBillingActive: mode === "stop" ? false : true,
      sandboxBilledThroughAt: nextBilledThrough,
    });
    return {
      active: mode === "heartbeat",
      minutes,
      billedThroughAt: nextBilledThrough,
    };
  },
});

export const haltForOutOfCredits = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (row) {
      await ctx.db.patch("agentThreads", row._id, { sandboxBillingActive: false });
      if (row.state.kind !== "idle") {
        await agentThread.trySend(ctx, row._id, {
          type: "REQUEST_STOP",
          stoppedThroughOrder: row.state.activeOrder,
        });
      }
    }
    const provider = getSandboxProvider();
    const ref = sandboxRefFor(userId, provider);
    const sb = await getSandboxRow(ctx, ref, provider);
    if (READY_SANDBOX_STATES_LOCAL.has(sb?.state ?? "")) {
      await scheduleStopSandbox(ctx, ref, provider);
    }
    if (provider === "cubicle") {
      const v2Box = await ctx.db
        .query("cubicleSandboxesV2")
        .withIndex("by_ownerId_key", (q) => q.eq("ownerId", ref.ownerId).eq("key", ref.key))
        .unique();
      if (v2Box && READY_SANDBOX_STATES_LOCAL.has(v2Box.status)) {
        await ctx.scheduler.runAfter(0, internal.v2.lib.cubicle.stopBox, ref);
      }
    }
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});

async function recordSandboxMinutes(
  ctx: Parameters<typeof aiBudget.begin>[0] & {
    runAction: any;
  },
  userId: Id<"users">,
  minutes: number,
  billedThroughAt: number,
  reason: "checkpoint" | "stop" | "depleted",
) {
  if (minutes <= 0) return;
  const costNanos = minutes * NANOS_PER_CREDIT;
  const idempotencyKey = `sandbox:${userId}:${billedThroughAt}:${reason}`;
  const provider = getSandboxProvider();
  await aiBudget.meter(
    ctx,
    {
      userId,
      model: `${provider}/sandbox-compute`,
      messages: [{ role: "system", content: `Sandbox compute (${minutes} min, ${reason})` }],
      action: "sandbox.compute",
      tags: [{ dimension: "kind", value: "sandbox" }],
      estimatedCostNanos: costNanos,
      idempotencyKey,
    },
    async () => ({ costNanos }),
  );
  await ctx.runAction(internal.metering.syncDeduction, {
    userId,
    credits: minutes,
    idempotencyKey,
    properties: {
      kind: "sandbox",
      description: `Sandbox compute (${minutes} min)`,
      minutes,
      reason,
      cost_usd: Number((costNanos / 1e9).toFixed(6)),
    },
  });
}

/**
 * Adaptive 10-minute sandbox checkpoint:
 * - No noisy 1-credit-per-minute events: flushes in 10-minute chunks (or once on stop).
 * - If effective balance (Autumn minus unbilled minutes) <= 0, flushes, halts active turn, and stops sandbox immediately.
 * - If effective balance < 10, reschedules for `effectiveBalance` minutes instead of 10 so balance cannot overshoot.
 */
export const sandboxBillingTick = internalAction({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }): Promise<null> => {
    const state = await ctx.runQuery(internal.metering.getSandboxBillingState, { userId });
    if (!state.active) return null;
    const unbilledMinutes = unbilledMinutesFromState(state);

    const creditCheck = await ctx
      .runAction(internal.stores.checkCredits, { userId, required: 1 })
      .catch(() => null);

    if (creditCheck?.enabled && creditCheck.balance - unbilledMinutes <= 0) {
      const stopped = await ctx.runMutation(internal.metering.claimSandboxMinutes, {
        userId,
        mode: "stop",
      });
      if (stopped.minutes > 0) {
        await recordSandboxMinutes(ctx, userId, stopped.minutes, stopped.billedThroughAt, "depleted");
      }
      await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId });
      return null;
    }

    let remainingUnbilled = unbilledMinutes;
    const remainingEffective = creditCheck?.enabled
      ? creditCheck.balance - unbilledMinutes
      : SANDBOX_FLUSH_MINUTES;

    if (unbilledMinutes >= SANDBOX_FLUSH_MINUTES) {
      const claimed = await ctx.runMutation(internal.metering.claimSandboxMinutes, {
        userId,
        mode: "heartbeat",
      });
      if (!claimed.active) return null;
      if (claimed.minutes > 0) {
        await recordSandboxMinutes(ctx, userId, claimed.minutes, claimed.billedThroughAt, "checkpoint");
        remainingUnbilled = Math.max(0, unbilledMinutes - claimed.minutes);
      }
    }

    const delayMs = nextSandboxCheckDelayMs(remainingUnbilled, remainingEffective);
    await ctx.scheduler.runAfter(delayMs, internal.metering.sandboxBillingTick, { userId });
    return null;
  },
});

export const flushSandboxBilling = internalAction({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }): Promise<null> => {
    const claimed = await ctx.runMutation(internal.metering.claimSandboxMinutes, {
      userId,
      mode: "stop",
    });
    if (claimed.minutes > 0) {
      await recordSandboxMinutes(ctx, userId, claimed.minutes, claimed.billedThroughAt, "stop");
    }
    return null;
  },
});

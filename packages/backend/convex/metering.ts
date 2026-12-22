import { AIBudget } from "@convex-dev/ai-budget";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { internalAction } from "./_generated/server";
import { internalMutation } from "./functions";
import { agentThread } from "./machines";
import { MODEL_ID, SANDBOX_SNAPSHOT } from "./agent/config";

export const aiBudget = new AIBudget(components.aiBudget, {
  defaultModel: MODEL_ID,
});

/** 1 credit = $0.01 = 10,000,000 nanodollars (and 1 minute of Boat sandbox compute = 1 credit). */
export const NANOS_PER_CREDIT = 10_000_000;
const SANDBOX_TICK_MS = 60_000;
const MAX_TRACK_ATTEMPTS = 5;
const READY_SANDBOX_STATES = new Set(["ready", "idle", "running"]);

const sandboxRef = (userId: Id<"users">) => ({
  ownerId: userId,
  key: `${userId}:${SANDBOX_SNAPSHOT}`,
});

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

    // Track token/USD stats on the thread row when present.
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
    if (!row) return null;
    if (row.sandboxBillingActive) return null;
    const now = Date.now();
    await ctx.db.patch("agentThreads", row._id, {
      sandboxBillingActive: true,
      sandboxBilledThroughAt: now,
    });
    await ctx.scheduler.runAfter(SANDBOX_TICK_MS, internal.metering.sandboxBillingTick, { userId });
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
          ? Math.ceil(elapsedMs / SANDBOX_TICK_MS)
          : 0
        : Math.floor(elapsedMs / SANDBOX_TICK_MS);
    const nextBilledThrough =
      mode === "stop" ? now : row.sandboxBilledThroughAt + minutes * SANDBOX_TICK_MS;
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
    const ref = sandboxRef(userId);
    const sb = await ctx.runQuery(components.boat.sandboxes.get, ref);
    if (READY_SANDBOX_STATES.has(sb?.state ?? "")) {
      await ctx.scheduler.runAfter(0, components.boat.lifecycle.stop, ref);
    }
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});

async function recordSandboxMinutes(
  ctx: Parameters<typeof aiBudget.begin>[0] & {
    runAction: typeof internalAction extends never ? never : any;
  },
  userId: Id<"users">,
  minutes: number,
  billedThroughAt: number,
  reason: "heartbeat" | "stop",
) {
  if (minutes <= 0) return;
  const costNanos = minutes * NANOS_PER_CREDIT;
  const idempotencyKey = `sandbox:${userId}:${billedThroughAt}:${reason}`;
  await aiBudget.meter(
    ctx,
    {
      userId,
      model: "boat/sandbox-compute",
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

export const sandboxBillingTick = internalAction({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }): Promise<null> => {
    const claimed = await ctx.runMutation(internal.metering.claimSandboxMinutes, {
      userId,
      mode: "heartbeat",
    });
    if (!claimed.active) return null;

    if (claimed.minutes > 0) {
      await recordSandboxMinutes(ctx, userId, claimed.minutes, claimed.billedThroughAt, "heartbeat");
    }

    const creditCheck = await ctx
      .runAction(internal.stores.checkCredits, { userId, required: 1 })
      .catch(() => null);
    if (creditCheck?.enabled && !creditCheck.allowed) {
      await ctx.runMutation(internal.metering.haltForOutOfCredits, { userId });
      return null;
    }

    await ctx.scheduler.runAfter(SANDBOX_TICK_MS, internal.metering.sandboxBillingTick, { userId });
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

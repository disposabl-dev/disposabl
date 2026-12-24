import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";

export const CREDIT = 10_000_000; // $0.01 in nanodollars
const MINUTE = 60_000;
export const CHECK_INTERVAL = 10 * MINUTE;
const IDLE = 60 * MINUTE;
const account = { userId: v.id("users") };
type Account = Doc<"agentUsageV2">;
const budget = new AIBudget(components.aiBudget);
const usage = (ctx: QueryCtx, userId: Id<"users">) =>
  ctx.db
    .query("agentUsageV2")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();

async function ensureAccount(ctx: MutationCtx, userId: Id<"users">) {
  const row = await usage(ctx, userId);
  if (row) return row;
  const id = await ctx.db.insert("agentUsageV2", { userId, remainder: 0, pending: {} });
  return (await ctx.db.get("agentUsageV2", id))!;
}

export function minutesSince(through: number, now: number) {
  return Math.floor(Math.max(0, now - through) / MINUTE);
}

export const outstanding = internalQuery({
  args: { ...account, now: v.number() },
  handler: async (ctx, { userId, now }) => {
    const row = await usage(ctx, userId);
    if (!row) return 0;
    const minutes = row.sandbox ? minutesSince(row.sandbox.through, now) : 0;
    return minutes + Object.values(row.pending).reduce((a, b) => a + b, 0);
  },
});

// Queue the debit in the same transaction as the usage record. Count it against
// availability until Autumn acknowledges it, even if the worker goes away.
async function charge(ctx: MutationCtx, row: Account, key: string, nanos: number) {
  const total = row.remainder + Math.max(0, Math.round(nanos));
  const credits = Math.floor(total / CREDIT);
  if (credits) {
    row.pending[key] = credits;
    await ctx.scheduler.runAfter(0, internal.v2.billing.deliver, { userId: row.userId, key });
  }
  await ctx.db.patch("agentUsageV2", row._id, { remainder: total % CREDIT, pending: row.pending });
}

const delivery = { ...account, key: v.string() };
export const pending = internalQuery({
  args: delivery,
  handler: async (ctx, { userId, key }) => (await usage(ctx, userId))?.pending[key] ?? 0,
});
export const acknowledge = internalMutation({
  args: delivery,
  handler: async (ctx, { userId, key }) => {
    const row = await usage(ctx, userId);
    if (!row?.pending[key]) return;
    delete row.pending[key];
    await ctx.db.patch("agentUsageV2", row._id, { pending: row.pending });
  },
});
export const deliver = internalAction({
  args: { ...delivery, attempt: v.optional(v.number()) },
  handler: async (ctx, { userId, key, attempt = 0 }): Promise<void> => {
    const credits = await ctx.runQuery(internal.v2.billing.pending, { userId, key });
    if (!credits) return;
    try {
      await ctx.runAction(internal.stores.deductCredits, {
        userId,
        credits,
        idempotencyKey: `v2:${userId}:${key}`,
        properties: { kind: key.startsWith("sandbox-") ? "sandbox" : "ai" },
      });
      await ctx.runMutation(internal.v2.billing.acknowledge, { userId, key });
    } catch {
      await ctx.scheduler.runAfter(Math.min(3600000, 2000 * 2 ** attempt), internal.v2.billing.deliver, {
        userId,
        key,
        attempt: attempt + 1,
      });
    }
  },
});

export const settle = internalMutation({
  args: {
    ...account,
    requestId: v.string(),
    latencyMs: v.number(),
    costNanos: v.optional(v.number()),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    cachedTokens: v.optional(v.number()),
    cachedWriteTokens: v.optional(v.number()),
    responseText: v.optional(v.string()),
    error: v.optional(v.string()),
  },
  handler: async (ctx, { userId, ...args }) => {
    const request = await ctx.runQuery(components.aiBudget.lib.getRequest, {
      requestId: args.requestId,
    });
    if (!request || request.userId !== userId) throw new ConvexError("Unknown usage request.");
    if (request.status !== "pending" && !request.reservationExpired) return;
    const { costNanos } = await budget.settle(ctx, args);
    if (costNanos > 0) await charge(ctx, await ensureAccount(ctx, userId), args.requestId, costNanos);
  },
});

export const touch = internalMutation({
  args: { ...account, provider: v.union(v.literal("boat"), v.literal("cubicle")) },
  handler: async (ctx, { userId, provider }) => {
    const row = await ensureAccount(ctx, userId);
    const now = Date.now();
    if (row.sandbox && (row.sandbox.stopping || row.sandbox.provider !== provider))
      throw new ConvexError("Sandbox is changing. Please retry shortly.");
    const sandbox = { provider, through: row.sandbox?.through ?? now, touched: now };
    await ctx.db.patch("agentUsageV2", row._id, { sandbox });
    if (!row.sandbox)
      await ctx.scheduler.runAfter(CHECK_INTERVAL, internal.v2.lib.sandbox.tick, {
        userId,
        through: now,
      });
  },
});

const tickArgs = { ...account, through: v.number() };
export const lease = internalQuery({
  args: account,
  handler: async (ctx, { userId }) => (await usage(ctx, userId))?.sandbox ?? null,
});

export const checkpoint = internalMutation({
  args: { ...tickArgs, running: v.boolean(), balance: v.optional(v.number()) },
  handler: async (ctx, { userId, through, running, balance }) => {
    const row = await usage(ctx, userId);
    const box = row?.sandbox;
    if (!row || !box || box.through !== through || box.stopping) return;
    const now = Date.now();
    const minutes = running ? minutesSince(through, now) : 0;
    const unpaid = Object.values(row.pending).reduce((a, b) => a + b, 0);
    let stopping =
      !running || now - box.touched >= IDLE || (balance !== undefined && balance <= minutes + unpaid);
    const next = through + minutes * MINUTE;
    if (minutes) {
      const key = `sandbox-${through}`;
      const costNanos = minutes * CREDIT;
      const admission = await budget.begin(ctx, {
        userId,
        model: box.provider + "/sandbox-compute",
        action: "agent.v2.sandbox",
        estimatedCostNanos: costNanos,
        idempotencyKey: key,
      });
      if (admission.allowed) await budget.settle(ctx, { requestId: admission.requestId, costNanos });
      else stopping = true;
      await charge(ctx, row, key, costNanos);
    }
    await ctx.db.patch("agentUsageV2", row._id, { sandbox: { ...box, through: next, stopping } });
    if (stopping) {
      await ctx.scheduler.runAfter(0, internal.v2.lib.sandbox.stop, {
        userId,
        provider: box.provider,
        through: next,
      });
    } else {
      await ctx.scheduler.runAfter(CHECK_INTERVAL, internal.v2.lib.sandbox.tick, {
        userId,
        through: next,
      });
    }
  },
});

export const stopped = internalMutation({
  args: tickArgs,
  handler: async (ctx, { userId, through }) => {
    const row = await usage(ctx, userId);
    if (!row?.sandbox?.stopping || row.sandbox.through !== through) return;
    await ctx.runMutation(internal.platformKeys.revokeV2, { userId });
    await ctx.db.patch("agentUsageV2", row._id, { sandbox: undefined });
  },
});

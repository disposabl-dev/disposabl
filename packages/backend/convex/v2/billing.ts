import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";

export const CREDIT = 10_000_000; // $0.01 in nanodollars
const MINUTE = 60_000;
export const CHECK_INTERVAL = 10 * MINUTE;
const IDLE = 60 * MINUTE;
const account = { userId: v.id("users") };
const delivery = { ...account, key: v.string() };
const tickArgs = { ...account, through: v.number() };
const budget = new AIBudget(components.aiBudget);
const usage = (ctx: QueryCtx, userId: Id<"users">) =>
  ctx.db.query("agentUsageV2").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();

async function ensureAccount(ctx: MutationCtx, userId: Id<"users">) {
  const row = await usage(ctx, userId);
  if (row) return row;
  return (await ctx.db.get("agentUsageV2", await ctx.db.insert("agentUsageV2", { userId, remainder: 0, pending: {} })))!;
}

export const minutesSince = (through: number, now: number) => Math.floor(Math.max(0, now - through) / MINUTE);

export const outstanding = internalQuery({
  args: { ...account, now: v.number() },
  handler: async (ctx, { userId, now }) => {
    const row = await usage(ctx, userId);
    if (!row) return 0;
    return (row.sandbox ? minutesSince(row.sandbox.through, now) : 0) + Object.values(row.pending).reduce((a, b) => a + b, 0);
  },
});

async function charge(ctx: MutationCtx, row: Doc<"agentUsageV2">, key: string, nanos: number) {
  const total = row.remainder + Math.max(0, Math.round(nanos));
  const credits = Math.floor(total / CREDIT);
  if (credits) {
    row.pending[key] = credits;
    await ctx.scheduler.runAfter(0, internal.v2.billing.deliver, { userId: row.userId, key });
  }
  await ctx.db.patch("agentUsageV2", row._id, { remainder: total % CREDIT, pending: row.pending });
}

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
        properties: { kind: key.startsWith("sandbox-") ? "compute" : "ai" },
      });
      await ctx.runMutation(internal.v2.billing.acknowledge, { userId, key });
    } catch {
      await ctx.scheduler.runAfter(Math.min(3_600_000, 2_000 * 2 ** attempt), internal.v2.billing.deliver, {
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
    const req = await ctx.runQuery(components.aiBudget.lib.getRequest, { requestId: args.requestId });
    if (!req || req.userId !== userId) throw new ConvexError("Unknown usage request.");
    if (req.status !== "pending" && !req.reservationExpired) return;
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
    const through = row.sandbox?.through ?? now;
    await ctx.db.patch("agentUsageV2", row._id, {
      sandbox: { provider, through, touched: now },
    });
    if (!row.sandbox)
      await ctx.scheduler.runAfter(CHECK_INTERVAL, internal.v2.agent.sandbox.tick, { userId, through });
    return through;
  },
});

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
    let stopping = !running || now - box.touched >= IDLE || (balance !== undefined && balance <= minutes + unpaid);
    const next = through + minutes * MINUTE;
    if (minutes) {
      const key = `sandbox-${through}`;
      const costNanos = minutes * CREDIT;
      const admission = await budget.begin(ctx, {
        userId,
        model: `${box.provider}/sandbox-compute`,
        action: "agent.v2.sandbox",
        tags: [{ dimension: "kind", value: "compute" }],
        estimatedCostNanos: costNanos,
        idempotencyKey: `v2:${userId}:${key}`,
      });
      if (admission.allowed && !admission.reused)
        await budget.settle(ctx, { requestId: admission.requestId, costNanos });
      else if (!admission.allowed) stopping = true;
      await charge(ctx, row, key, costNanos);
    }
    await ctx.db.patch("agentUsageV2", row._id, { sandbox: { ...box, through: next, stopping } });
    if (stopping) {
      await ctx.scheduler.runAfter(0, internal.v2.agent.sandbox.stop, { userId, provider: box.provider, through: next });
    } else {
      await ctx.scheduler.runAfter(CHECK_INTERVAL, internal.v2.agent.sandbox.tick, { userId, through: next });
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

type Admission = Parameters<typeof budget.begin>[1];
type SettleUsage = Pick<
  Parameters<typeof budget.settle>[1],
  "costNanos" | "promptTokens" | "completionTokens" | "cachedTokens" | "cachedWriteTokens" | "responseText" | "error"
>;

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">) {
  const [outstandingCredits, balance] = await Promise.all([
    ctx.runQuery(internal.v2.billing.outstanding, { userId, now: Date.now() }),
    ctx.runAction(internal.stores.checkCredits, { userId }),
  ]);
  if (balance.enabled && (!balance.allowed || balance.balance <= outstandingCredits))
    throw new ConvexError("Out of credits. Add credits to continue.");
}

export async function reserve(ctx: ActionCtx, args: Admission & { userId: string }) {
  const userId = args.userId as Id<"users">;
  await checkCredits(ctx, userId);
  const start = Date.now();
  const idempotencyKey =
    args.idempotencyKey && args.idempotencyKey.length > 128
      ? Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(args.idempotencyKey))),
          (b) => b.toString(16).padStart(2, "0"),
        ).join("")
      : args.idempotencyKey;
  const admission = await budget.begin(ctx, { ...args, idempotencyKey });
  if (!admission.allowed) throw new ConvexError(admission.reason || "AI budget limit reached.");
  if (admission.reused) throw new ConvexError("This provider request has already started.");
  let result: Promise<unknown> | undefined;
  return async (settled: SettleUsage) => {
    result ??= ctx.runMutation(internal.v2.billing.settle, {
      userId,
      requestId: admission.requestId,
      latencyMs: Date.now() - start,
      ...settled,
      error: settled.error?.slice(0, 400),
    });
    try {
      await result;
    } catch {
      throw new ConvexError("Could not settle usage. Generation stopped.");
    }
  };
}

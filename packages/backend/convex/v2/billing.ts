import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";

export const CREDIT = 10_000_000; // $0.01 in nanodollars
export const budget = new AIBudget(components.aiBudget);

export const deliver = internalAction({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    idempotencyKey: v.string(),
    properties: v.optional(v.record(v.string(), v.any())),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, { userId, credits, idempotencyKey, properties, attempt = 0 }): Promise<void> => {
    if (credits <= 0) return;
    try {
      await ctx.runAction(internal.stores.deductCredits, { userId, credits, idempotencyKey, properties });
    } catch {
      await ctx.scheduler.runAfter(Math.min(3_600_000, 2_000 * 2 ** attempt), internal.v2.billing.deliver, {
        userId,
        credits,
        idempotencyKey,
        properties,
        attempt: attempt + 1,
      });
    }
  },
});

export async function deductCredits(
  ctx: ActionCtx,
  args: { userId: Id<"users">; credits: number; idempotencyKey: string; properties?: Record<string, unknown> },
): Promise<{ ok: boolean; enabled: boolean; balance: number | null }> {
  if (args.credits <= 0) return { ok: true, enabled: false, balance: null };
  for (let i = 0; i < 2; i++) {
    try {
      const res = await ctx.runAction(internal.stores.deductCredits, args);
      return { ok: true, enabled: res.enabled, balance: res.balance };
    } catch {
      if (i === 0) await new Promise((r) => setTimeout(r, 500));
    }
  }
  await ctx.scheduler.runAfter(2_000, internal.v2.billing.deliver, { ...args, attempt: 1 });
  return { ok: false, enabled: true, balance: null };
}

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">, unbilledNanos = 0) {
  const balance = await ctx.runAction(internal.stores.checkCredits, { userId });
  if (balance.enabled && (!balance.allowed || balance.balance <= Math.ceil(Math.max(0, unbilledNanos) / CREDIT)))
    throw new ConvexError("Out of credits. Add credits to continue.");
  return balance;
}

type Admission = Parameters<typeof budget.begin>[1];
type SettleUsage = Pick<
  Parameters<typeof budget.settle>[1],
  "costNanos" | "promptTokens" | "completionTokens" | "cachedTokens" | "cachedWriteTokens" | "responseText" | "error"
>;

export async function reserve(ctx: ActionCtx, args: Admission & { userId: string }, unbilledNanos = 0) {
  const userId = args.userId as Id<"users">;
  await checkCredits(ctx, userId, unbilledNanos);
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
  let result: Promise<{ costNanos: number }> | undefined;
  return async (settled: SettleUsage) => {
    result ??= budget.settle(ctx, {
      requestId: admission.requestId,
      latencyMs: Date.now() - start,
      ...settled,
      error: settled.error?.slice(0, 400),
    });
    try {
      return await result;
    } catch {
      throw new ConvexError("Could not settle usage. Generation stopped.");
    }
  };
}

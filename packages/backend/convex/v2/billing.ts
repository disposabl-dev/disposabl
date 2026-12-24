import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx } from "../_generated/server";

export const CREDIT = 10_000_000; // $0.01 in nanodollars
export const budget = new AIBudget(components.aiBudget);

export const toCredits = (nanos: number) =>
  nanos > 0 ? Math.max(1e-6, Math.round((nanos / CREDIT) * 1e6) / 1e6) : 0;

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">) {
  const balance = await ctx.runAction(internal.stores.checkCredits, { userId, required: 1e-6 });
  if (balance.enabled && !balance.allowed && balance.balance <= 0)
    throw new ConvexError("Out of credits. Add credits to continue.");
  return balance;
}

export const retryDeduct = internalAction({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    key: v.string(),
    kind: v.union(v.literal("ai"), v.literal("compute")),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, { userId, credits, key, kind, attempt = 0 }): Promise<void> => {
    try {
      await ctx.runAction(internal.stores.deductCredits, {
        userId,
        credits,
        idempotencyKey: `v2:${userId}:${key}`,
        properties: { kind },
      });
    } catch {
      await ctx.scheduler.runAfter(Math.min(3_600_000, 2_000 * 2 ** attempt), internal.v2.billing.retryDeduct, {
        userId,
        credits,
        key,
        kind,
        attempt: attempt + 1,
      });
    }
  },
});

export async function deduct(
  ctx: ActionCtx,
  args: { userId: Id<"users">; nanos: number; key: string; kind: "ai" | "compute" },
) {
  const credits = toCredits(args.nanos);
  if (!credits) return { enabled: false, balance: null as number | null, duplicate: false };
  try {
    return await ctx.runAction(internal.stores.deductCredits, {
      userId: args.userId,
      credits,
      idempotencyKey: `v2:${args.userId}:${args.key}`,
      properties: { kind: args.kind },
    });
  } catch {
    await ctx.scheduler.runAfter(2_000, internal.v2.billing.retryDeduct, {
      userId: args.userId,
      credits,
      key: args.key,
      kind: args.kind,
    });
    throw new ConvexError("Billing service temporarily unavailable. Please retry.");
  }
}

type Admission = Parameters<typeof budget.begin>[1];
type SettleUsage = Pick<
  Parameters<typeof budget.settle>[1],
  "costNanos" | "promptTokens" | "completionTokens" | "cachedTokens" | "cachedWriteTokens" | "responseText" | "error"
>;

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
  let result: Promise<void> | undefined;
  return async (settled: SettleUsage) => {
    result ??= (async () => {
      const { costNanos } = await budget.settle(ctx, {
        requestId: admission.requestId,
        latencyMs: Date.now() - start,
        ...settled,
        error: settled.error?.slice(0, 400),
      });
      if (costNanos > 0) await deduct(ctx, { userId, nanos: costNanos, key: admission.requestId, kind: "ai" });
    })();
    try {
      await result;
    } catch (err) {
      if (err instanceof ConvexError) throw err;
      throw new ConvexError("Could not settle usage. Generation stopped.");
    }
  };
}

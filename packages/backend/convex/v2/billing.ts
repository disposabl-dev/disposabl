import { AIBudget } from "@convex-dev/ai-budget";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, internalMutation, type ActionCtx } from "../_generated/server";

export const CREDIT = 10_000_000; // $0.01 in nanodollars
const BILLING_DIM = "v2_billing";
const budget = new AIBudget(components.aiBudget);
const billingTag = budget.tag(BILLING_DIM);

// Batch-sweep accumulated v2 AI + sandbox spend from ai-budget's gross-plus-credits
// ledger into Autumn whole-credit deductions (no custom table, no per-turn deduction).
export const sweep = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { cursor = null }) => {
    const page = await billingTag.paginate(ctx, { cursor, limit: 50 });
    for (const b of page.page) {
      const credited = b.creditsNanos ?? 0;
      const credits = Math.floor((b.totalSpendNanos - credited) / CREDIT);
      if (credits <= 0) continue;
      const watermark = Math.floor(credited / CREDIT);
      await billingTag.adjust(ctx, {
        value: b.value,
        deltaNanos: -(credits * CREDIT),
        reason: "autumn_batch",
      });
      await ctx.scheduler.runAfter(0, internal.v2.billing.deliver, {
        userId: b.value as Id<"users">,
        credits,
        idempotencyKey: `v2:${b.value}:${watermark}:${credits}`,
      });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.v2.billing.sweep, { cursor: page.continueCursor });
    }
  },
});

export const deliver = internalAction({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    idempotencyKey: v.string(),
    attempt: v.optional(v.number()),
  },
  handler: async (ctx, { userId, credits, idempotencyKey, attempt = 0 }): Promise<void> => {
    try {
      await ctx.runAction(internal.stores.deductCredits, {
        userId,
        credits,
        idempotencyKey,
        properties: { kind: "v2_batch" },
      });
    } catch {
      await ctx.scheduler.runAfter(Math.min(3_600_000, 2_000 * 2 ** attempt), internal.v2.billing.deliver, {
        userId,
        credits,
        idempotencyKey,
        attempt: attempt + 1,
      });
    }
  },
});

type Admission = Parameters<typeof budget.begin>[1];
type SettleUsage = Pick<
  Parameters<typeof budget.settle>[1],
  "costNanos" | "promptTokens" | "completionTokens" | "cachedTokens" | "cachedWriteTokens" | "responseText" | "error"
>;

export async function checkCredits(ctx: ActionCtx, userId: Id<"users">) {
  const [bucket, balance] = await Promise.all([
    billingTag.get(ctx, { value: userId }),
    ctx.runAction(internal.stores.checkCredits, { userId }),
  ]);
  const unbilledNanos = bucket
    ? Math.max(0, bucket.totalSpendNanos + (bucket.reservedTotalNanos ?? 0) - (bucket.creditsNanos ?? 0))
    : 0;
  if (balance.enabled && (!balance.allowed || balance.balance <= Math.floor(unbilledNanos / CREDIT)))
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
  const admission = await budget.begin(ctx, {
    ...args,
    idempotencyKey,
    tags: [...(args.tags ?? []), { dimension: BILLING_DIM, value: userId }],
  });
  if (!admission.allowed) throw new ConvexError(admission.reason || "AI budget limit reached.");
  if (admission.reused) throw new ConvexError("This provider request has already started.");
  let result: Promise<unknown> | undefined;
  return async (settled: SettleUsage) => {
    result ??= budget.settle(ctx, {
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

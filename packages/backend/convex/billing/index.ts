import { internalAction } from "@disposabl-kit/server";
import { checkoutArgs, checkoutResult, createCheckout, readBillingStatus, recordUsage, statusResult } from "@disposabl-kit/server/billing/index.ts";
import { v } from "convex/values";
import { internal } from "../_generated/api";

export { request } from "@disposabl-kit/server/billing/index.ts";

export const status = internalAction({
  platforms: true,
  feature: "payments",
  readOnly: true,
  description: "Read the account's plan, credits, and billing status.",
  args: { userId: v.id("users") },
  returns: statusResult,
  handler: (ctx, { userId }) => readBillingStatus(ctx, userId),
});

export const checkout = internalAction({
  platforms: true,
  feature: "payments",
  description: "Open Stripe Checkout for a plan or a non-expiring top-up. Reuse the same request ID when retrying.",
  args: { userId: v.id("users"), ...checkoutArgs },
  returns: checkoutResult,
  handler: (ctx, { userId, ...args }) => createCheckout(ctx, userId, args),
});

export const settleAgentUsage = internalAction({
  args: {
    userId: v.id("users"), amount: v.number(), endedAt: v.number(), operationId: v.string(), attempt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { attempt, ...charge }) => {
    if (await recordUsage(charge.userId, charge.amount, charge.endedAt, charge.operationId)) return null;
    // Keep retries within Autumn's 24-hour idempotency window.
    if (attempt < 10 && Date.now() - charge.endedAt < 22 * 60 * 60_000) {
      await ctx.scheduler.runAfter(Math.min(5000 * 2 ** attempt, 600_000), internal.billing.index.settleAgentUsage, {
        ...charge, attempt: attempt + 1,
      });
    } else {
      console.error("Disposabl agent usage needs reconciliation", charge.operationId);
    }
    return null;
  },
});

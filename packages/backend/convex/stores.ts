"use node";

import { billing } from "@disposabl/kit/server/payments/autumn";
import { autumnConfigured, autumnKey, receipt } from "@disposabl/kit/server/payments/config";
import { verifyLegacyRestore } from "@disposabl/kit/server/payments/legacy";
import { verify } from "@disposabl/kit/server/payments/stores";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalAction } from "./_generated/server";

export const reconcile = internalAction({
  args: { receipt, userId: v.optional(v.id("users")) },
  returns: v.null(),
  handler: async (ctx, { receipt, userId }): Promise<null> => {
    const key = autumnKey(env);
    const sandbox = key.startsWith("am_sk_test_");
    const { purchase, finish } = await verify(env, receipt, sandbox);
    const txSandbox = purchase.sandbox ?? sandbox;
    let owner;
    if (purchase.legacyOwnership) {
      const reference = [txSandbox ? "test" : "live", purchase.store, purchase.account].join(":");
      owner = await ctx.runMutation(internal.payments.legacyOwner, { reference });
      if (!owner) {
        // A notification cannot create an ownership link. First binding requires
        // device-held signed transaction proof (from purchase or explicit restore).
        if (!userId) return null;
        await verifyLegacyRestore(receipt, purchase, txSandbox);
        owner = await ctx.runMutation(internal.payments.legacyOwner, { reference, userId });
      }
    } else {
      owner = await ctx.runQuery(internal.payments.owner, { token: purchase.account });
    }
    if (!owner || (userId && owner !== userId)) {
      throw new ConvexError("Purchase belongs to another account.");
    }
    const customer = billing(key, owner);
    await customer.sync(purchase);
    await finish?.();
    const updated = await customer.status(env);
    await ctx.runMutation(internal.payments.writeBalance, {
      userId: owner,
      credits: updated.credits,
      plan: updated.plan,
      source: updated.source,
      sandbox: updated.sandbox,
    });
    return null;
  },
});

export const checkCredits = internalAction({
  args: { userId: v.id("users"), required: v.optional(v.number()) },
  returns: v.object({
    enabled: v.boolean(),
    allowed: v.boolean(),
    balance: v.number(),
    plan: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { userId, required = 1 }) => {
    const key = autumnConfigured(env);
    if (!key) return { enabled: false, allowed: true, balance: 0, plan: null };
    const status = await billing(key, userId).status(env);
    await ctx.runMutation(internal.payments.writeBalance, {
      userId,
      credits: status.credits,
      plan: status.plan,
      source: status.source,
      sandbox: status.sandbox,
    });
    return {
      enabled: true,
      allowed: status.credits >= required,
      balance: status.credits,
      plan: status.plan,
    };
  },
});

export const deductCredits = internalAction({
  args: { userId: v.id("users"), credits: v.number(), idempotencyKey: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, credits, idempotencyKey }) => {
    const key = autumnConfigured(env);
    if (!key || credits <= 0) return null;
    const customer = billing(key, userId);
    await customer.trackCredits(credits, idempotencyKey);
    const updated = await customer.status(env);
    await ctx.runMutation(internal.payments.writeBalance, {
      userId,
      credits: updated.credits,
      plan: updated.plan,
      source: updated.source,
      sandbox: updated.sandbox,
    });
    return null;
  },
});

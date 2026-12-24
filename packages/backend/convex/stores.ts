"use node";

import { billing } from "@disposabl/kit/server/payments/autumn";
import { autumnConfigured, autumnKey, receipt } from "@disposabl/kit/server/payments/config";
import { verifyLegacyRestore } from "@disposabl/kit/server/payments/legacy";
import { verify } from "@disposabl/kit/server/payments/stores";
import { paymentsEnabled } from "@disposabl/legacy-ui/features";
import { billingConfig, legacyRestoreConfig, storeConfig } from "@disposabl/legacy-ui/payments";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { env, internalAction } from "./_generated/server";

export const reconcile = internalAction({
  args: { receipt, userId: v.optional(v.id("users")) },
  returns: v.null(),
  handler: async (ctx, { receipt, userId }): Promise<null> => {
    const key = autumnKey(env, paymentsEnabled);
    const sandbox = key.startsWith("am_sk_test_");
    const { purchase, finish } = await verify(env, receipt, sandbox, storeConfig);
    const txSandbox = purchase.sandbox ?? sandbox;
    let owner;
    if (purchase.legacyOwnership) {
      const reference = [txSandbox ? "test" : "live", purchase.store, purchase.account].join(":");
      owner = await ctx.runMutation(internal.payments.legacyOwner, { reference });
      if (!owner) {
        if (!userId) return null;
        await verifyLegacyRestore(receipt, purchase, txSandbox, legacyRestoreConfig);
        owner = await ctx.runMutation(internal.payments.legacyOwner, { reference, userId });
      }
    } else {
      owner = await ctx.runQuery(internal.payments.owner, { token: purchase.account });
    }
    if (!owner || (userId && owner !== userId)) {
      throw new ConvexError("Purchase belongs to another account.");
    }
    const customer = billing(key, owner, billingConfig);
    await customer.sync(purchase);
    await finish?.();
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
  handler: async (_ctx, { userId, required = 1 }) => {
    const key = autumnConfigured(env, paymentsEnabled);
    if (!key) return { enabled: false, allowed: true, balance: 0, plan: null };
    const customer = billing(key, userId, billingConfig);
    const res = await customer.checkCredits(required);
    if (res.allowed) {
      return { enabled: true, allowed: true, balance: res.balance, plan: null };
    }
    // Only fetch full customer status when blocked so the out-of-credits card can show upgrade tiers.
    const full = await customer.status(env).catch(() => null);
    return {
      enabled: true,
      allowed: false,
      balance: full?.credits ?? res.balance,
      plan: full?.plan ?? null,
    };
  },
});

export const deductCredits = internalAction({
  args: {
    userId: v.id("users"),
    credits: v.number(),
    idempotencyKey: v.string(),
    properties: v.optional(v.record(v.string(), v.any())),
  },
  returns: v.object({
    enabled: v.boolean(),
    balance: v.union(v.number(), v.null()),
    duplicate: v.boolean(),
  }),
  handler: async (_ctx, { userId, credits, idempotencyKey, properties }) => {
    const key = autumnConfigured(env, paymentsEnabled);
    if (!key || credits <= 0) return { enabled: Boolean(key), balance: null, duplicate: false };
    const res = await billing(key, userId, billingConfig).trackCredits(credits, {
      idempotencyKey,
      ...(properties ? { properties } : {}),
      async: false,
    });
    return { enabled: true, balance: res.balance, duplicate: res.duplicate };
  },
});

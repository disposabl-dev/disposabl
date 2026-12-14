"use node";

import { legacyPlan } from "@disposabl/kit/payments";
import { verifyLegacyRestore } from "@disposabl/kit/server/payments/legacy";
import { billing } from "@disposabl/kit/server/payments/autumn";
import { autumnKey, receipt } from "@disposabl/kit/server/payments/config";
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
    let owner;
    if (purchase.product.id === legacyPlan.id) {
      const reference = [sandbox ? "test" : "live", purchase.store, purchase.account].join(":");
      owner = await ctx.runMutation(internal.payments.legacyOwner, { reference });
      if (!owner) {
        // A notification cannot create an ownership link. The first restore
        // re-reads the latest entitlement directly from the store.
        if (!userId) return null;
        await verifyLegacyRestore(receipt, purchase, sandbox);
        owner = await ctx.runMutation(internal.payments.legacyOwner, { reference, userId });
      }
    } else {
      owner = await ctx.runQuery(internal.payments.owner, { token: purchase.account });
    }
    if (!owner || (userId && owner !== userId)) throw new ConvexError("Purchase belongs to another account.");
    await billing(key, owner).sync(purchase);
    await finish?.();
    return null;
  },
});

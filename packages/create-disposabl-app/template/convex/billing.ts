"use node";

import { internal } from "./_generated/api";
import { AutumnCore } from "autumn-js/core";
import { customersGetOrCreate } from "autumn-js/funcs/customers-get-or-create";
import { billingAttach } from "autumn-js/funcs/billing-attach";
import { ConvexError, v } from "convex/values";
import { action, env } from "./_generated/server";

export const checkout = action({
  args: {},
  returns: v.string(),
  handler: async ctx => {
    const userId = await ctx.runQuery(internal.users.current);
    if (!userId) throw new ConvexError("Sign in first.");
    const { AUTUMN_SECRET_KEY: secretKey, AUTUMN_PLAN_ID: planId } = env;
    if (!secretKey || !planId) throw new ConvexError("Configure Autumn in Convex first.");

    const autumn = new AutumnCore({ secretKey });
    const customerId = String(userId);
    const customer = await customersGetOrCreate(autumn, { customerId });
    if (!customer.ok) throw new ConvexError("Billing unavailable.");
    if (customer.value.subscriptions.some(sub => sub.planId === planId)) {
      throw new ConvexError("You already have this plan.");
    }
    const session = await billingAttach(autumn, {
      customerId, planId, redirectMode: "always", enablePlan: "on_payment",
      successUrl: env.CONVEX_SITE_URL,
    });
    if (!session.ok || !session.value.paymentUrl?.startsWith("https://")) {
      throw new ConvexError("Checkout unavailable.");
    }
    return session.value.paymentUrl;
  },
});

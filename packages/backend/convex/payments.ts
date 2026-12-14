import { products } from "@disposabl/kit/payments";
import { paymentsEnabled } from "@disposabl/kit/features";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { internalAction } from "@disposabl/kit/server/lib/functions";
import { billing } from "@disposabl/kit/server/payments/autumn";
import { autumnKey, receipt, status, storeReady, type Status } from "@disposabl/kit/server/payments/config";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, env, internalMutation, internalQuery } from "./_generated/server";

const link = v.object({ url: v.string() });
const product = { productId: v.string() };
const identity = { userId: v.id("users") };

function account(userId: string) {
  return billing(autumnKey(env), userId);
}

// HTTP and MCP get a hosted URL. A caller can never select the customer,
// the amount, or whether the processor charges for the plan.
export const checkout = internalAction({
  platforms: paymentsEnabled,
  description:
    "Return a browser checkout URL. Top-ups require an active subscription. Choose " +
    products.map((p) => p.id + " ($" + p.dollars + ("name" in p ? "/mo)" : ")")).join(", ") +
    ".",
  args: { ...identity, ...product },
  returns: link,
  handler: (_, { userId, productId }) => account(userId).checkout(productId, env.CONVEX_SITE_URL),
});

export const balance = internalAction({
  platforms: paymentsEnabled,
  description: "Read your current subscription and remaining credits.",
  args: identity,
  returns: status,
  handler: (_, { userId }) => account(userId).status(env),
});

export const current = action({
  args: {},
  returns: status,
  handler: async (ctx): Promise<Status> => account(await requireUserId(ctx)).status(env),
});

export const open = action({
  args: { productId: v.optional(v.string()) },
  returns: link,
  handler: async (ctx, { productId }) => {
    const customer = account(await requireUserId(ctx));
    return productId === undefined
      ? customer.portal(env.CONVEX_SITE_URL)
      : customer.checkout(productId, env.CONVEX_SITE_URL);
  },
});

export const storeAccount = internalMutation({
  args: identity,
  returns: v.string(),
  handler: async (ctx, { userId }) => {
    const existing = await ctx.db
      .query("storeAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (existing) return existing.token;
    const token = crypto.randomUUID();
    await ctx.db.insert("storeAccounts", { userId, token });
    return token;
  },
});

export const owner = internalQuery({
  args: { token: v.string() },
  returns: v.union(v.id("users"), v.null()),
  handler: async (ctx, { token }) => {
    const row = await ctx.db
      .query("storeAccounts")
      .withIndex("by_token", (q) => q.eq("token", token))
      .unique();
    return row && (await ctx.db.get("users", row.userId)) ? row.userId : null;
  },
});

// Bind once, under Convex transaction isolation. A different account cannot
// claim the same subscription even when both restores arrive concurrently.
export const legacyOwner = internalMutation({
  args: { reference: v.string(), userId: v.optional(v.id("users")) },
  returns: v.union(v.id("users"), v.null()),
  handler: async (ctx, { reference, userId }) => {
    const row = await ctx.db
      .query("legacySubscriptions")
      .withIndex("by_reference", (q) => q.eq("reference", reference))
      .unique();
    if (row) return (await ctx.db.get("users", row.userId)) ? row.userId : null;
    if (!userId || !(await ctx.db.get("users", userId))) return null;
    await ctx.db.insert("legacySubscriptions", { reference, userId });
    return userId;
  },
});

export const prepare = action({
  args: { ...product, store: v.union(v.literal("apple"), v.literal("google")) },
  returns: v.string(),
  handler: async (ctx, { productId, store }): Promise<string> => {
    const userId = await requireUserId(ctx);
    if (!storeReady(env, store)) throw new ConvexError("Store purchases are unavailable.");
    await account(userId).check(productId);
    return ctx.runMutation(internal.payments.storeAccount, { userId });
  },
});

export const sync = action({
  args: { receipt },
  returns: v.null(),
  handler: async (ctx, { receipt }): Promise<null> => {
    const userId = await requireUserId(ctx);
    return ctx.runAction(internal.stores.reconcile, { receipt, userId });
  },
});

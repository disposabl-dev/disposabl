import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { billing } from "@disposabl/kit/server/payments/autumn";
import {
  autumnKey,
  mobileStore,
  receipt,
  status,
  storeReady,
  type Status,
} from "@disposabl/kit/server/payments/config";
import { paymentsEnabled } from "@disposabl/legacy-ui/features";
import { billingConfig } from "@disposabl/legacy-ui/payments";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, env, internalMutation, internalQuery } from "./_generated/server";
import { platform } from "./functions";

const identity = { userId: v.id("users") };
const product = { productId: v.string() };
const link = v.object({ url: v.string() });

const account = (userId: string) => billing(autumnKey(env, paymentsEnabled), userId, billingConfig);
const webOrigin = () => env.PUBLISHING_WEBHOOK_ORIGIN?.trim() || env.CONVEX_SITE_URL;

export const checkout = platform.internalAction({
  platforms: paymentsEnabled,
  description: "Create a hosted browser checkout link for a subscription or credit top-up.",
  args: { ...identity, ...product },
  returns: link,
  handler: async (_, { userId, productId }) => ({
    url: await account(userId).checkout(productId, webOrigin()),
  }),
});

export const balance = platform.internalAction({
  platforms: paymentsEnabled,
  description: "Read your current subscription and remaining credits directly from Autumn.",
  args: identity,
  returns: status,
  handler: async (_ctx, { userId }) => account(userId).status(env),
});

export const current = action({
  args: {},
  returns: status,
  handler: async (ctx): Promise<Status> => {
    const userId = await requireUserId(ctx);
    return account(userId).status(env);
  },
});

export const open = action({
  args: { productId: v.optional(v.string()) },
  returns: link,
  handler: async (ctx, { productId }) => {
    const customer = account(await requireUserId(ctx));
    const url =
      productId === undefined
        ? await customer.portal(webOrigin())
        : await customer.checkout(productId, webOrigin());
    return { url };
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
  args: { ...product, store: mobileStore },
  returns: v.string(),
  handler: async (ctx, { productId, store }): Promise<string> => {
    const userId = await requireUserId(ctx);
    if (!storeReady(env, store)) throw new ConvexError("Store purchases are unavailable.");
    await account(userId).check(productId, store);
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

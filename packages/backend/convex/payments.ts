import { getAuthUserId } from "@convex-dev/auth/server";
import { paymentsEnabled } from "@disposabl/kit/features";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { internalAction } from "@disposabl/kit/server/lib/functions";
import { billing } from "@disposabl/kit/server/payments/autumn";
import {
  autumnKey,
  mobileStore,
  receipt,
  status,
  storeReady,
  type Status,
} from "@disposabl/kit/server/payments/config";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, env, internalMutation, internalQuery, query } from "./_generated/server";

const identity = { userId: v.id("users") };
const product = { productId: v.string() };
const link = v.object({ url: v.string() });
const cachedStatus = v.object({
  credits: v.number(),
  plan: v.union(v.string(), v.null()),
  source: v.union(mobileStore, v.literal("test"), v.literal("web"), v.null()),
  sandbox: v.boolean(),
  updatedAt: v.number(),
});

const account = (userId: string) => billing(autumnKey(env), userId);
const webOrigin = () => env.PUBLISHING_WEBHOOK_ORIGIN?.trim() || env.CONVEX_SITE_URL;

export const writeBalance = internalMutation({
  args: {
    ...identity,
    credits: v.number(),
    plan: v.union(v.string(), v.null()),
    source: v.union(mobileStore, v.literal("test"), v.literal("web"), v.null()),
    sandbox: v.boolean(),
  },
  returns: v.null(),
  handler: async (ctx, { userId, credits, plan, source, sandbox }) => {
    const existing = await ctx.db
      .query("creditBalances")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    const patch = { credits, plan, source, sandbox, updatedAt: Date.now() };
    if (existing) {
      await ctx.db.patch("creditBalances", existing._id, patch);
    } else {
      await ctx.db.insert("creditBalances", { userId, ...patch });
    }
    return null;
  },
});

export const cachedBalance = query({
  args: {},
  returns: v.union(cachedStatus, v.null()),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const row = await ctx.db
      .query("creditBalances")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (!row) return null;
    return {
      credits: row.credits,
      plan: row.plan,
      source: row.source,
      sandbox: row.sandbox,
      updatedAt: row.updatedAt,
    };
  },
});

export const checkout = internalAction({
  platforms: paymentsEnabled,
  description: "Create a hosted browser checkout link for a subscription or credit top-up.",
  args: { ...identity, ...product },
  returns: link,
  handler: async (_, { userId, productId }) => ({
    url: await account(userId).checkout(productId, webOrigin()),
  }),
});

export const balance = internalAction({
  platforms: paymentsEnabled,
  description: "Read your current subscription and remaining credits.",
  args: identity,
  returns: status,
  handler: async (ctx, { userId }) => {
    const result = await account(userId).status(env);
    await ctx.runMutation(internal.payments.writeBalance, {
      userId,
      credits: result.credits,
      plan: result.plan,
      source: result.source,
      sandbox: result.sandbox,
    });
    return result;
  },
});

export const current = action({
  args: {},
  returns: status,
  handler: async (ctx): Promise<Status> => {
    const userId = await requireUserId(ctx);
    const result = await account(userId).status(env);
    await ctx.runMutation(internal.payments.writeBalance, {
      userId,
      credits: result.credits,
      plan: result.plan,
      source: result.source,
      sandbox: result.sandbox,
    });
    return result;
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

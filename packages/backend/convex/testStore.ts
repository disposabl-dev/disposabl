import { isSubscription, productFor, type Store } from "@disposabl/kit/payments";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { billing } from "@disposabl/kit/server/payments/autumn";
import { autumnKey, mobileStore, testStoreEnabled } from "@disposabl/kit/server/payments/config";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { action, env, internalMutation, internalQuery, mutation } from "./_generated/server";

const order = { id: v.id("testOrders") };
const lifetime = 15 * 60_000;

function testKey(store: Store) {
  const key = autumnKey(env);
  if (!testStoreEnabled(env, store)) throw new ConvexError("Test purchases are unavailable.");
  return key;
}

// A short-lived order lets the app retry a lost response with the very same
// Autumn ID. Only Autumn keeps the subscription and credit balance.
export const begin = mutation({
  args: { store: mobileStore, productId: v.string() },
  returns: v.id("testOrders"),
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    testKey(args.store);
    if (!productFor(args.productId)) throw new ConvexError("Unknown product.");
    const id = await ctx.db.insert("testOrders", { ...args, userId });
    await ctx.scheduler.runAfter(lifetime, internal.testStore.expire, { id });
    return id;
  },
});

export const expire = internalMutation({
  args: order,
  returns: v.null(),
  handler: async (ctx, { id }) => {
    await ctx.db.delete("testOrders", id);
    return null;
  },
});

export const read = internalQuery({
  args: { ...order, userId: v.id("users") },
  returns: v.object({ store: mobileStore, productId: v.string(), created: v.number() }),
  handler: async (ctx, { id, userId }) => {
    const row = await ctx.db.get("testOrders", id);
    if (!row || row.userId !== userId) {
      throw new ConvexError("Test order unavailable.");
    }
    return { store: row.store, productId: row.productId, created: row._creationTime };
  },
});

export const confirm = action({
  args: order,
  returns: v.null(),
  handler: async (ctx, { id }): Promise<null> => {
    const userId = await requireUserId(ctx);
    const { store, productId, created } = await ctx.runQuery(internal.testStore.read, { id, userId });
    // Recheck after the confirmation sheet in case credentials changed.
    const key = testKey(store);
    if (created + lifetime <= Date.now()) throw new ConvexError("Test order expired.");
    const product = productFor(productId);
    if (!product) throw new ConvexError("Unknown product.");
    const customer = billing(key, userId);
    await customer.sync({
      store: "test",
      order: id,
      product,
      expires: isSubscription(product) ? Math.floor(created) + 30 * 86_400_000 : undefined,
      revoked: false,
    });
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

export const endSubscription = action({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const customer = billing(autumnKey(env), userId);
    await customer.endTestSubscription();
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

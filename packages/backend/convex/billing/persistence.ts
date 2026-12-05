import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";

const offer = v.union(v.literal("lite"), v.literal("factory"), v.literal("topup"));
const checkoutFields = {
  userId: v.id("users"), offer, amountCents: v.number(), requestId: v.string(),
  url: v.optional(v.string()), invoiceId: v.optional(v.string()),
  status: v.union(v.literal("pending"), v.literal("closed")),
};

export const pending = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(v.object({ ...checkoutFields, _id: v.id("billingCheckouts"), _creationTime: v.number() }), v.null()),
  handler: (ctx, { userId }) => ctx.db.query("billingCheckouts")
    .withIndex("by_userId_and_status", q => q.eq("userId", userId).eq("status", "pending")).unique(),
});

export const begin = internalMutation({
  args: { userId: v.id("users"), offer, amountCents: v.number(), requestId: v.string() },
  returns: v.union(v.id("billingCheckouts"), v.literal("pending"), v.literal("closed")),
  handler: async (ctx, args) => {
    const previous = await ctx.db.query("billingCheckouts")
      .withIndex("by_userId_and_requestId", q => q.eq("userId", args.userId).eq("requestId", args.requestId)).unique();
    if (previous) return previous.status;
    const pending = await ctx.db.query("billingCheckouts")
      .withIndex("by_userId_and_status", q => q.eq("userId", args.userId).eq("status", "pending")).unique();
    if (pending) return "pending";
    return ctx.db.insert("billingCheckouts", { ...args, status: "pending" });
  },
});

export const setLink = internalMutation({
  args: { checkoutId: v.id("billingCheckouts"), url: v.string(), invoiceId: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { checkoutId, ...payment }) => {
    await ctx.db.patch("billingCheckouts", checkoutId, payment);
    return null;
  },
});

export const finish = internalMutation({
  args: { checkoutId: v.id("billingCheckouts") },
  returns: v.null(),
  handler: async (ctx, { checkoutId }) => {
    if (await ctx.db.get("billingCheckouts", checkoutId)) {
      await ctx.db.patch("billingCheckouts", checkoutId, { status: "closed", url: undefined });
    }
    return null;
  },
});

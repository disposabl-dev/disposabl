import { internalAction, internalMutation, internalQuery } from "@disposabl-kit/server";
import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import { internalQuery as query, internalMutation as mutation } from "../../_generated/server";
import { findConnection } from "../internal";
import { appleAccount, appleStatus, connectLink, connectionLinkLifetime, user } from "../validators";

export const status = internalQuery({
  platforms: true,
  description: "Get App Store Connect connection status.",
  args: user,
  returns: appleStatus,
  handler: async (ctx, { userId }) => ({ connected: Boolean((await findConnection(ctx, userId))?.apple) }),
});

export const connect = internalAction({
  platforms: true,
  description: "Open the link to connect App Store Connect.",
  args: user,
  returns: connectLink,
  handler: (ctx, args): Promise<{ url: string }> => ctx.runAction(internal.connections.apple.actions.start, args),
});

export const disconnect = internalMutation({
  platforms: true,
  description: "Disconnect App Store Connect.",
  args: user,
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const row = await findConnection(ctx, userId);
    if (row) await ctx.db.patch("connections", row._id, { apple: undefined, appleFlow: undefined });
    return null;
  },
});

export const begin = mutation({
  args: { ...user, stateHash: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, stateHash }) => {
    const row = await findConnection(ctx, userId);
    const appleFlow = { stateHash, expiresAt: Date.now() + connectionLinkLifetime };
    if (row) await ctx.db.patch("connections", row._id, { appleFlow });
    else await ctx.db.insert("connections", { userId, appleFlow });
    return null;
  },
});

const link = { stateHash: v.string() };

export const active = query({
  args: { ...link, now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { stateHash, now }) => {
    const row = await ctx.db.query("connections").withIndex("by_apple_state", q => q.eq("appleFlow.stateHash", stateHash)).unique();
    return Boolean(row?.appleFlow && !row.appleFlow.consumed && row.appleFlow.expiresAt > now);
  },
});

export const consume = mutation({
  args: link,
  returns: v.object({ userId: v.id("users"), previous: v.union(appleAccount, v.null()) }),
  handler: async (ctx, { stateHash }) => {
    const row = await ctx.db.query("connections").withIndex("by_apple_state", q => q.eq("appleFlow.stateHash", stateHash)).unique();
    if (!row?.appleFlow || row.appleFlow.consumed || row.appleFlow.expiresAt <= Date.now()) throw new ConvexError("This connection link expired.");
    await ctx.db.patch("connections", row._id, { appleFlow: { ...row.appleFlow, consumed: true } });
    return { userId: row.userId, previous: row.apple ?? null };
  },
});

export const finish = mutation({
  args: { ...user, ...link, account: appleAccount },
  returns: v.null(),
  handler: async (ctx, { userId, stateHash, account }) => {
    const row = await findConnection(ctx, userId);
    if (!row?.appleFlow?.consumed || row.appleFlow.stateHash !== stateHash || row.appleFlow.expiresAt <= Date.now()) {
      throw new ConvexError("This connection link expired.");
    }
    await ctx.db.patch("connections", row._id, { apple: account, appleFlow: undefined });
    return null;
  },
});

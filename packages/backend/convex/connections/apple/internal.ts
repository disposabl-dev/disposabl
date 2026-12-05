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
  handler: async (ctx, { userId }) => {
    const apple = (await findConnection(ctx, userId))?.apple;
    return { connected: Boolean(apple), macosExpiresAt: apple?.macos?.expiresAt };
  },
});

export const connect = internalAction({
  platforms: true,
  description: "Open the link to connect App Store Connect.",
  args: { ...user, platform: v.optional(v.union(v.literal("ios"), v.literal("macos"))) },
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

const macosLinkLifetime = 6 * connectionLinkLifetime;

export const begin = mutation({
  args: { ...user, stateHash: v.string(), platform: v.optional(v.union(v.literal("ios"), v.literal("macos"))) },
  returns: v.boolean(),
  handler: async (ctx, { userId, stateHash, platform }) => {
    const row = await findConnection(ctx, userId);
    const macos = platform !== "ios" && Boolean(row?.apple);
    const appleFlow = {
      stateHash, expiresAt: Date.now() + (macos ? macosLinkLifetime : connectionLinkLifetime),
      ...(macos ? { macos: true as const } : {}),
    };
    if (row) await ctx.db.patch("connections", row._id, { appleFlow });
    else await ctx.db.insert("connections", { userId, appleFlow });
    return macos;
  },
});

const link = { stateHash: v.string() };

export const active = query({
  args: { ...link, now: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { stateHash, now }) => {
    const row = await ctx.db.query("connections").withIndex("by_apple_state", q => q.eq("appleFlow.stateHash", stateHash)).unique();
    return Boolean(row?.appleFlow && !row.appleFlow.macos && !row.appleFlow.consumed && row.appleFlow.expiresAt > now);
  },
});

export const consume = mutation({
  args: link,
  returns: v.object({ userId: v.id("users"), previous: v.union(appleAccount, v.null()) }),
  handler: async (ctx, { stateHash }) => {
    const row = await ctx.db.query("connections").withIndex("by_apple_state", q => q.eq("appleFlow.stateHash", stateHash)).unique();
    if (!row?.appleFlow || row.appleFlow.macos || row.appleFlow.consumed || row.appleFlow.expiresAt <= Date.now()) throw new ConvexError("This connection link expired.");
    await ctx.db.patch("connections", row._id, { appleFlow: { ...row.appleFlow, consumed: true } });
    return { userId: row.userId, previous: row.apple ?? null };
  },
});

export const finish = mutation({
  args: { ...user, ...link, account: appleAccount, macosStateHash: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, stateHash, account, macosStateHash }) => {
    const row = await findConnection(ctx, userId);
    if (!row?.appleFlow?.consumed || row.appleFlow.stateHash !== stateHash || row.appleFlow.expiresAt <= Date.now()) {
      throw new ConvexError("This connection link expired.");
    }
    const current = row.apple;
    const macos = current?.issuerId === account.issuerId ? current.macos : undefined;
    const macosRequest = current?.issuerId === account.issuerId ? current.macosRequest : undefined;
    await ctx.db.patch("connections", row._id, {
      apple: { ...account, macos, macosRequest },
      appleFlow: { stateHash: macosStateHash, expiresAt: Date.now() + macosLinkLifetime, macos: true },
    });
    return null;
  },
});

const macosRequest = v.object({ csr: v.string(), encrypted: v.string() });

export const macosSetup = query({
  args: { ...link, now: v.number() },
  returns: v.union(v.null(), v.object({ userId: v.id("users"), apple: appleAccount })),
  handler: async (ctx, { stateHash, now }) => {
    const row = await ctx.db.query("connections").withIndex("by_apple_state", q => q.eq("appleFlow.stateHash", stateHash)).unique();
    if (!row?.apple || !row.appleFlow?.macos || row.appleFlow.expiresAt <= now) return null;
    return { userId: row.userId, apple: row.apple };
  },
});

export const saveMacosRequest = mutation({
  args: { ...link, ...user, issuerId: v.string(), request: macosRequest },
  returns: macosRequest,
  handler: async (ctx, { stateHash, userId, issuerId, request }) => {
    const row = await findConnection(ctx, userId);
    if (!row?.appleFlow?.macos || row.appleFlow.stateHash !== stateHash ||
        row.appleFlow.expiresAt <= Date.now() || row.apple?.issuerId !== issuerId) throw new ConvexError("This connection link expired.");
    if (row.apple.macosRequest) return row.apple.macosRequest;
    await ctx.db.patch("connections", row._id, { apple: { ...row.apple, macosRequest: request } });
    return request;
  },
});

export const finishMacos = mutation({
  args: { ...link, ...user, issuerId: v.string(), expectedRequest: v.string(), encrypted: v.string(), expiresAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { stateHash, userId, issuerId, expectedRequest, encrypted, expiresAt }) => {
    const row = await findConnection(ctx, userId);
    if (!row?.appleFlow?.macos || row.appleFlow.stateHash !== stateHash ||
        row.appleFlow.expiresAt <= Date.now() || row.apple?.issuerId !== issuerId ||
        row.apple.macosRequest?.encrypted !== expectedRequest) throw new ConvexError("This connection link expired.");
    await ctx.db.patch("connections", row._id, {
      apple: { ...row.apple, macos: { encrypted, expiresAt }, macosRequest: undefined }, appleFlow: undefined,
    });
    return null;
  },
});

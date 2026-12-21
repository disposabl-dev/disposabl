import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { convexConnectionUrl } from "../lib/convex";
import { hashState } from "../lib/core";
import { githubAuthorizationUrl, githubInstallationUrl } from "../lib/github";
import { connectionKey } from "./internal";

export const status = query({
  args: {},
  returns: v.object({
    github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
    convex: v.union(v.object({ teamSlug: v.string() }), v.null()),
    apple: v.boolean(),
    play: v.boolean(),
    appleAuth: v.boolean(),
    googleAuth: v.boolean(),
  }),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const saved = userId
      ? await ctx.db
          .query("connections")
          .withIndex("by_userId", (q) => q.eq("userId", userId))
          .unique()
      : null;
    return {
      github: saved?.github ? { owner: saved.github.owner, login: saved.github.member.login } : null,
      convex: saved?.convex ? { teamSlug: saved.convex.teamSlug } : null,
      apple: Boolean(saved?.apple),
      play: Boolean(saved?.play),
      appleAuth: Boolean(saved?.appleAuth),
      googleAuth: Boolean(saved?.googleAuth),
    };
  },
});
export const storeDetails = query({
  args: {},
  returns: v.object({
    apple: v.union(v.object({ issuerId: v.string(), hasMacos: v.boolean(), macosExpiresAt: v.optional(v.number()) }), v.null()),
    play: v.union(v.object({ clientEmail: v.string() }), v.null()),
  }),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const saved = userId ? await ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique() : null;
    return {
      apple: saved?.apple
        ? { issuerId: saved.apple.issuerId, hasMacos: Boolean(saved.apple.macos), macosExpiresAt: saved.apple.macos?.expiresAt }
        : null,
      play: saved?.play ? { clientEmail: saved.play.clientEmail } : null,
    };
  },
});
export const startFlow = action({
  args: { provider: v.union(v.literal("github"), v.literal("convex")) }, returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { provider }) => {
    const userId = await requireUserId(ctx), saved = await ctx.runQuery(internal.connections.internal.get, { userId }), state = crypto.randomUUID();
    await ctx.runMutation(internal.connections.flows.start, { userId, provider, stateHash: await hashState(state), expected: connectionKey(saved?.[provider]) });
    return provider === "convex" ? { url: convexConnectionUrl(state) } : { url: githubAuthorizationUrl(state), fallbackUrl: githubInstallationUrl(state) };
  },
});

import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { GITHUB_APP_NAME } from "../constants";
import { convexConnectionUrl } from "../lib/convex";
import { githubAuthorizationUrl } from "../lib/github";
import { hashState } from "./flows";
import { connectionKey } from "./internal";

export const status = query({
  args: {},
  returns: v.object({
    github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
    convex: v.union(v.object({ teamSlug: v.string() }), v.null()),
    apple: v.boolean(),
    play: v.boolean(),
  }),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { github: null, convex: null, apple: false, play: false };
    const saved = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    return {
      github: saved?.github ? { owner: saved.github.owner, login: saved.github.member.login } : null,
      convex: saved?.convex ? { teamSlug: saved.convex.teamSlug } : null,
      apple: Boolean(saved?.apple),
      play: Boolean(saved?.play),
    };
  },
});

export const startFlow = action({
  args: { provider: v.union(v.literal("github"), v.literal("convex")) },
  returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { provider }) => {
    const userId = await requireUserId(ctx);
    const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
    const state = crypto.randomUUID();
    const stateHash = await hashState(state);
    const expected = connectionKey(saved?.[provider]);
    await ctx.runMutation(internal.connections.flows.start, {
      userId,
      provider,
      stateHash,
      expected,
    });
    if (provider === "convex") {
      return { url: convexConnectionUrl(state) };
    }
    return {
      url: `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`,
      fallbackUrl: githubAuthorizationUrl(state),
    };
  },
});

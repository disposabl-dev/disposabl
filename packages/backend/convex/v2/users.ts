import { getAuthUserId } from "@convex-dev/auth/server";
import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { internalMutation, mutation, query } from "../_generated/server";

export const me = query({
  args: {},
  returns: v.union(
    v.null(),
    v.object({
      userId: v.id("users"),
      email: v.union(v.string(), v.null()),
      username: v.union(v.string(), v.null()),
      provider: v.union(v.literal("google"), v.literal("apple"), v.null()),
      label: v.string(),
    }),
  ),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    const user = userId && (await ctx.db.get("users", userId));
    if (!user) return null;
    const primaryEmail = user.provider
      ? null
      : await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId });
    const email = primaryEmail ?? user.verifiedEmail ?? null;
    const username =
      !user.provider && !primaryEmail
        ? await ctx.runQuery(components.authUsername.public.getUsername, { userId })
        : null;
    return {
      userId,
      email,
      username,
      provider: user.provider ?? null,
      label: email ?? username ?? providerLabel(user.provider),
    };
  },
});

export const purgeAccount = internalMutation({
  args: { userId: v.id("users") },
  returns: v.object({
    deleted: v.literal(true),
    revokedSessions: v.number(),
    revokedGrants: v.number(),
  }),
  handler: async (ctx, { userId }) => {
    const sessions = await ctx.runQuery(components.auth.public.listSessions, { userId });
    const revokedSessions = sessions.length
      ? (
          await ctx.runMutation(components.auth.public.revokeSessions, {
            sessionIds: sessions.map((s) => s.sessionId),
          })
        ).length
      : 0;

    // @convex-dev/auth@2.1.0 authPassword lacks deleteUser; once sessions, identities, and the
    // users doc are erased, the password hash is unreachable and holds no PII.
    await Promise.all([
      ctx.runMutation(components.authEmail.verifiedEmails.deleteUser, { userId }),
      ctx.runMutation(components.authGoogle.provider.deleteUser, { userId }),
      ctx.runMutation(components.authApple.provider.deleteUser, { userId }),
      ctx.runMutation(components.authUsername.public.deleteUsername, { userId }),
      ctx.runMutation(components.files.lib.deleteUserFiles, { userId }),
      ctx.runMutation(components.agent.users.deleteAllForUserIdAsync, { userId }),
    ]);

    const grants = await ctx.runQuery(components.mcp.grants.list, { userId });
    const revoked = await Promise.all(
      grants.map((g) => ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: g._id })),
    );

    const [connections, storeAccounts, rateLimits] = await Promise.all([
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("storeAccounts").withIndex("by_user", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("domainSearchRateLimits").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    ]);
    await Promise.all([
      ...connections.map((r) => ctx.db.delete("connections", r._id)),
      ...storeAccounts.map((r) => ctx.db.delete("storeAccounts", r._id)),
      ...rateLimits.map((r) => ctx.db.delete("domainSearchRateLimits", r._id)),
    ]);
    if (await ctx.db.get("users", userId)) await ctx.db.delete("users", userId);

    return { deleted: true as const, revokedSessions, revokedGrants: revoked.filter(Boolean).length };
  },
});

// Required by Apple App Store Guideline 5.1.1(v), Google Play Account Deletion policy, and GDPR Article 17.
export const deleteAccount = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    await ctx.runMutation(internal.v2.users.purgeAccount, { userId: await requireUserId(ctx) });
    return null;
  },
});

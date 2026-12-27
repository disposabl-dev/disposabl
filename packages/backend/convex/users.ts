import { getAuthUserId } from "@convex-dev/auth/server";
import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { query } from "./_generated/server";
import { internalMutation, mutation, platform } from "./functions";
import { desktopRequest, appMachine, connectionFlowMachine, deploymentMachine, domainMachine, notificationProviderMachine, previewMachine } from "./machines";
import { resolveVerifiedUserEmail } from "./apps/access";
import { resetUserDomainSearchLimit } from "./domains/internal";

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

export const profile = platform.internalQuery({
  platforms: true,
  description: "View your profile.",
  args: { userId: v.id("users") },
  returns: v.object({ userId: v.id("users"), label: v.string(), username: v.union(v.string(), v.null()) }),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account unavailable");
    const username = user.provider
      ? null
      : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
    // Connected apps get a stable ID and a label without the account's email.
    return { userId, username, label: username ?? providerLabel(user.provider) };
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

    const verifiedEmail = await resolveVerifiedUserEmail(ctx, userId);

    // @convex-dev/auth@2.1.0 authPassword lacks deleteUser; once sessions, identities, and the
    // users doc are erased, the password hash is unreachable and holds no PII.
    await Promise.all([
      ctx.runMutation(components.authEmail.verifiedEmails.deleteUser, { userId }),
      ctx.runMutation(components.authGoogle.provider.deleteUser, { userId }),
      ctx.runMutation(components.authApple.provider.deleteUser, { userId }),
      ctx.runMutation(components.authUsername.public.deleteUsername, { userId }),
      ctx.runMutation(components.files.lib.deleteUserFiles, { userId }),
      ctx.runMutation(components.agent.messages.purgeUser, { userId }),
    ]);

    // Destroy any running or archived Boat/Cubicle cloud sandboxes asynchronously.
    await ctx.scheduler.runAfter(0, internal.agent.sandbox.purgeUserSandboxes, { userId });

    const grants = await ctx.runQuery(components.mcp.grants.list, { userId });
    const revoked = await Promise.all(
      grants.map((g) => ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: g._id })),
    );

    // Purge all user-owned apps, their child tables (deployments, previews, closures, secrets, members, domains), and stored blobs.
    const apps = await ctx.db.query("apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId)).collect();
    for (const app of apps) {
      const [deployments, previews, previewClosures, appConns, secrets, members, domains] = await Promise.all([
        ctx.db.query("deployments").withIndex("by_commit", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("previews").withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("previewClosures").withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("appMembers").withIndex("by_appId_and_email", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("domains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", app._id)).collect(),
      ]);
      for (const dep of deployments) {
        await deploymentMachine.purge(ctx, dep._id, { force: true });
      }
      for (const prev of previews) {
        await previewMachine.purge(ctx, prev._id, { force: true });
      }
      await Promise.all([
        ...previewClosures.map((c) => ctx.db.delete("previewClosures", c._id)),
        ...appConns.map((c) => ctx.db.delete("appConnections", c._id)),
        ...secrets.map((s) => ctx.db.delete("appSecrets", s._id)),
        ...members.map((m) => ctx.db.delete("appMembers", m._id)),
      ]);
      for (const dom of domains) {
        await domainMachine.purge(ctx, dom._id, { force: true });
      }
      if (app.iconStorageId && (await ctx.db.system.get("_storage", app.iconStorageId))) {
        await ctx.storage.delete(app.iconStorageId);
      }
      await appMachine.purge(ctx, app._id, { force: true });
    }
    if (verifiedEmail) {
      const memberships = await ctx.db
        .query("appMembers")
        .withIndex("by_email", (q) => q.eq("email", verifiedEmail))
        .collect();
      await Promise.all(memberships.map((m) => ctx.db.delete("appMembers", m._id)));
    }

    // Purge all pending/claimed/completed OAuth connection flows so in-flight callbacks cannot recreate credentials.
    for (const provider of ["github", "convex", "cloudflare", "googleCloud"] as const) {
      for (const kind of ["pending", "claimed", "completed", "superseded", "expired"] as const) {
        const flows = await ctx.db
          .query("connectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) =>
            q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind),
          )
          .collect();
        for (const flow of flows) {
          await connectionFlowMachine.purge(ctx, flow._id, { force: true });
        }
      }
    }

    // Delete desktop approval links, credentials, leftover domains, rate limits, live balance cache, and users doc (which atomically clears storeToken).
    const [userDesktopRequests, conns, leftoverDomains, notifProviders, liveBalances] = await Promise.all([
      ctx.db
        .query("desktopRequests")
        .withIndex("by_user", (q) => q.eq("state.userId", userId))
        .collect(),
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("domains").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("notificationProviders").withIndex("by_user_and_state", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("liveBalances").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    ]);
    for (const req of userDesktopRequests) {
      await desktopRequest.purge(ctx, req._id, { force: true });
    }
    for (const dom of leftoverDomains) {
      await domainMachine.purge(ctx, dom._id, { force: true });
    }
    for (const np of notifProviders) {
      await notificationProviderMachine.purge(ctx, np._id, { force: true });
    }
    await resetUserDomainSearchLimit(ctx, userId);
    await Promise.all([
      ...conns.map((r) => ctx.db.delete("connections", r._id)),
      ...liveBalances.map((r) => ctx.db.delete("liveBalances", r._id)),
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
    await ctx.runMutation(internal.users.purgeAccount, { userId: await requireUserId(ctx) });
    return null;
  },
});

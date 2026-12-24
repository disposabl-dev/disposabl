import { getAuthUserId } from "@convex-dev/auth/server";
import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { query } from "../_generated/server";
import { internalMutation, mutation } from "../functions";
import { agentThread, appDomain, connectionFlow, deployment, desktopRequest, preview } from "../machines";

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

    // Purge all user-owned apps, their child tables (deployments, previews, secrets, domains, publishing), and stored blobs.
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    for (const app of apps) {
      const [deployments, previews, secrets, domains] = await Promise.all([
        ctx.db.query("deployments").withIndex("by_commit", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("previews").withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", app._id)).collect(),
        ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", app._id)).collect(),
      ]);
      for (const dep of deployments) {
        await deployment.purge(ctx, dep._id, { force: true });
      }
      for (const prev of previews) {
        for (const proof of prev.proofs ?? []) {
          if (await ctx.db.system.get("_storage", proof.storageId)) {
            await ctx.storage.delete(proof.storageId);
          }
        }
        await preview.purge(ctx, prev._id, { force: true });
      }
      await Promise.all(secrets.map((s) => ctx.db.delete("appSecrets", s._id)));
      for (const dom of domains) {
        await appDomain.purge(ctx, dom._id, { force: true });
      }
      if (app.iconStorageId && (await ctx.db.system.get("_storage", app.iconStorageId))) {
        await ctx.storage.delete(app.iconStorageId);
      }
      await ctx.runMutation(components.publishing.lib.purgeApp, { appId: String(app._id) });
      await ctx.db.delete("apps", app._id);
    }

    // Purge agent threads, fxSessions, fxJournal, and their stored blobs.
    const threads = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    for (const thread of threads) {
      const [fxSessions, journalRows] = await Promise.all([
        ctx.db.query("fxSessions").withIndex("by_threadId", (q) => q.eq("threadId", thread.threadId)).collect(),
        ctx.db.query("fxJournal").withIndex("by_threadId_and_seq", (q) => q.eq("threadId", thread.threadId)).collect(),
      ]);
      for (const session of fxSessions) {
        if (session.checkpointStorageId && (await ctx.db.system.get("_storage", session.checkpointStorageId))) {
          await ctx.storage.delete(session.checkpointStorageId);
        }
        await ctx.db.delete("fxSessions", session._id);
      }
      for (const row of journalRows) {
        if (row.storageId && (await ctx.db.system.get("_storage", row.storageId))) {
          await ctx.storage.delete(row.storageId);
        }
        await ctx.db.delete("fxJournal", row._id);
      }
      await agentThread.purge(ctx, thread._id, { force: true });
    }

    // Purge all pending/claimed/completed OAuth connection flows so in-flight callbacks cannot recreate credentials.
    for (const provider of ["github", "convex"] as const) {
      for (const kind of ["pending", "claimed", "completed", "superseded", "expired"] as const) {
        const flows = await ctx.db
          .query("connectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) =>
            q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind),
          )
          .collect();
        for (const flow of flows) {
          await connectionFlow.purge(ctx, flow._id, { force: true });
        }
      }
    }

    // Delete approved desktop approval links, sandboxes, credentials, store accounts, rate limits, and users doc.
    const [approvedDesktopRequests, sandboxes, connections, storeAccounts, rateLimits] = await Promise.all([
      ctx.db
        .query("desktopRequests")
        .withIndex("by_state_expiresAt", (q) => q.eq("state.kind", "approved"))
        .collect(),
      ctx.db.query("cubicleSandboxes").withIndex("by_ownerId_key", (q) => q.eq("ownerId", userId)).collect(),
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("storeAccounts").withIndex("by_user", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("domainSearchRateLimits").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    ]);
    const userDesktopRequests = approvedDesktopRequests.filter(
      (req) => req.state.kind === "approved" && req.state.userId === userId,
    );
    for (const req of userDesktopRequests) {
      await desktopRequest.purge(ctx, req._id, { force: true });
    }
    await Promise.all([
      ...sandboxes.map((r) => ctx.db.delete("cubicleSandboxes", r._id)),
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

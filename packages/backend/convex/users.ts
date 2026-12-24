import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalMutation, mutation } from "./functions";
import { agentThread, connectionFlow, deployment, preview } from "./machines";

export const me = internalQuery({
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
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    for (const app of apps) {
      const deployments = await ctx.db
        .query("deployments")
        .withIndex("by_commit", (q) => q.eq("appId", app._id))
        .collect();
      for (const dep of deployments) {
        await deployment.purge(ctx, dep._id, { force: true });
      }
      const previews = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", app._id))
        .collect();
      for (const prev of previews) {
        await preview.purge(ctx, prev._id, { force: true });
      }
      const appMemberships = await ctx.db
        .query("appMembers")
        .withIndex("by_appId_and_userId", (q) => q.eq("appId", app._id))
        .collect();
      for (const m of appMemberships) await ctx.db.delete("appMembers", m._id);
      const artifactFiles = await ctx.db
        .query("appArtifactFiles")
        .withIndex("by_appId", (q) => q.eq("appId", app._id))
        .collect();
      for (const f of artifactFiles) await ctx.db.delete("appArtifactFiles", f._id);
      await ctx.db.delete("apps", app._id);
    }

    const sharedMemberships = await ctx.db
      .query("appMembers")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    for (const m of sharedMemberships) await ctx.db.delete("appMembers", m._id);

    const thread = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (thread) {
      const sessions = await ctx.db
        .query("fxSessions")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread.threadId))
        .collect();
      for (const session of sessions) await ctx.db.delete("fxSessions", session._id);
      const journalRows = await ctx.db
        .query("fxJournal")
        .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", thread.threadId))
        .collect();
      for (const row of journalRows) await ctx.db.delete("fxJournal", row._id);
      await agentThread.purge(ctx, thread._id, { force: true });
    }

    for (const provider of ["github", "convex"] as const) {
      for (const kind of ["pending", "claimed", "completed", "superseded", "expired"] as const) {
        const flows = await ctx.db
          .query("connectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) =>
            q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind),
          )
          .collect();
        for (const flow of flows) await connectionFlow.purge(ctx, flow._id, { force: true });
      }
    }

    const conn = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (conn) await ctx.db.delete("connections", conn._id);

    const storeAccount = await ctx.db
      .query("storeAccounts")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (storeAccount) await ctx.db.delete("storeAccounts", storeAccount._id);

    await ctx.db.delete("users", userId);
    return null;
  },
});

// Required by Apple App Store Guideline 5.1.1(v) and Google Play Account Deletion policy.
export const deleteAccount = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    const userId = await requireUserId(ctx);
    await ctx.runMutation(internal.users.purgeAccount, { userId });
    return null;
  },
});

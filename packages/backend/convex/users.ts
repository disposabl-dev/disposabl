import { getAuthUserId } from "@convex-dev/auth/server";
import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { query } from "./_generated/server";
import { resolveVerifiedUserEmail } from "./apps/access";
import { purgeAppRecordsBatch } from "./apps/internal";
import { resetUserDomainSearchLimit } from "./domains/internal";
import { internalMutation, mutation, platform } from "./functions";
import {
  connectionFlowMachine,
  desktopRequest,
  domainMachine,
  notificationProviderMachine,
} from "./machines";

const PURGE_APP_BATCH_SIZE = 10,
  PURGE_USER_ROW_BATCH = 200;

async function purgeUserTablesBatch(
  ctx: Parameters<typeof purgeAppRecordsBatch>[0],
  userId: Id<"users">,
  verifiedEmail: string | null,
): Promise<boolean> {
  const apps = await ctx.db
    .query("apps")
    .withIndex("by_userId_and_state", (q) => q.eq("userId", userId))
    .take(PURGE_APP_BATCH_SIZE);
  let hasMore = apps.length === PURGE_APP_BATCH_SIZE;
  for (const app of apps)
    if (!(await purgeAppRecordsBatch(ctx, userId, app)).done) {
      hasMore = true;
      break;
    }

  const [memberships, flows, desktopReqs, conns, domains, notifProviders, usageEvents] =
    await Promise.all([
      verifiedEmail
        ? ctx.db
            .query("appMembers")
            .withIndex("by_email", (q) => q.eq("email", verifiedEmail))
            .take(PURGE_USER_ROW_BATCH)
        : Promise.resolve([]),
      ctx.db
        .query("connectionFlows")
        .withIndex("by_userId_and_provider_and_state", (q) => q.eq("userId", userId))
        .take(PURGE_USER_ROW_BATCH),
      ctx.db
        .query("desktopRequests")
        .withIndex("by_user", (q) => q.eq("state.userId", userId))
        .take(PURGE_USER_ROW_BATCH),
      ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .take(50),
      ctx.db
        .query("domains")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .take(100),
      ctx.db
        .query("notificationProviders")
        .withIndex("by_user_and_state", (q) => q.eq("userId", userId))
        .take(100),
      ctx.db
        .query("usageEvents")
        .withIndex("by_userId_and_finishedAt", (q) => q.eq("userId", userId))
        .take(PURGE_USER_ROW_BATCH),
    ]);
  if (
    memberships.length === PURGE_USER_ROW_BATCH ||
    flows.length === PURGE_USER_ROW_BATCH ||
    desktopReqs.length === PURGE_USER_ROW_BATCH ||
    conns.length === 50 ||
    domains.length === 100 ||
    notifProviders.length === 100 ||
    usageEvents.length === PURGE_USER_ROW_BATCH
  )
    hasMore = true;
  await Promise.all([
    ...memberships.map((m) => ctx.db.delete("appMembers", m._id)),
    ...conns.map((r) => ctx.db.delete("connections", r._id)),
    ...usageEvents.map((u) => ctx.db.delete("usageEvents", u._id)),
  ]);
  for (const f of flows) await connectionFlowMachine.purge(ctx, f._id, { force: true });
  for (const r of desktopReqs) await desktopRequest.purge(ctx, r._id, { force: true });
  for (const d of domains) await domainMachine.purge(ctx, d._id, { force: true });
  for (const np of notifProviders)
    await notificationProviderMachine.purge(ctx, np._id, { force: true });
  return hasMore;
}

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
    const userId = await getAuthUserId(ctx),
      user = userId && (await ctx.db.get("users", userId));
    if (!user) return null;
    const primaryEmail = user.provider
      ? null
      : await ctx.runQuery(components.authEmail.verifiedEmails.getPrimaryEmail, { userId });
    const email = primaryEmail ?? user.verifiedEmail ?? null,
      username =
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
  returns: v.object({
    userId: v.id("users"),
    label: v.string(),
    username: v.union(v.string(), v.null()),
  }),
  handler: async (ctx, { userId }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Account unavailable");
    const username = user.provider
      ? null
      : await ctx.runQuery(components.authUsername.public.getUsername, { userId });
    return { userId, username, label: username ?? providerLabel(user.provider) };
  },
});

export const purgeRemainingApps = internalMutation({
  args: { userId: v.id("users"), verifiedEmail: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, verifiedEmail }): Promise<null> => {
    if (await purgeUserTablesBatch(ctx, userId, verifiedEmail ?? null))
      await ctx.scheduler.runAfter(0, internal.users.purgeRemainingApps, {
        userId,
        ...(verifiedEmail && { verifiedEmail }),
      });
    return null;
  },
});

export const purgeAccount = internalMutation({
  args: { userId: v.id("users") },
  returns: v.object({
    deleted: v.literal(true),
    revokedSessions: v.number(),
    revokedGrants: v.number(),
  }),
  handler: async (
    ctx,
    { userId },
  ): Promise<{ deleted: true; revokedSessions: number; revokedGrants: number }> => {
    const [sessions, verifiedEmail, grants] = await Promise.all([
      ctx.runQuery(components.auth.public.listSessions, { userId }),
      resolveVerifiedUserEmail(ctx, userId),
      ctx.runQuery(components.mcp.grants.list, { userId }),
    ]);
    const [revokedSessions, revokedGrants] = await Promise.all([
      sessions.length
        ? ctx.runMutation(components.auth.public.revokeSessions, {
            sessionIds: sessions.map((s) => s.sessionId),
          })
        : Promise.resolve([]),
      Promise.all(
        grants.map((g) =>
          ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: g._id }),
        ),
      ),
      ctx.runMutation(components.authPassword.public.deleteUser, { userId }),
      ctx.runMutation(components.authEmail.verifiedEmails.deleteUser, { userId }),
      ctx.runMutation(components.authGoogle.provider.deleteUser, { userId }),
      ctx.runMutation(components.authApple.provider.deleteUser, { userId }),
      ctx.runMutation(components.authUsername.public.deleteUsername, { userId }),
      ctx.runMutation(components.files.lib.deleteUserFiles, { userId }),
      ctx.runMutation(components.agent.messages.purgeUser, { userId }),
      ctx.scheduler.runAfter(0, internal.agent.sandbox.purgeUserSandboxes, { userId }),
    ]);
    const hasMore = await purgeUserTablesBatch(ctx, userId, verifiedEmail);
    await resetUserDomainSearchLimit(ctx, userId);
    if (hasMore)
      await ctx.scheduler.runAfter(0, internal.users.purgeRemainingApps, {
        userId,
        ...(verifiedEmail && { verifiedEmail }),
      });
    if (await ctx.db.get("users", userId)) await ctx.db.delete("users", userId);
    return {
      deleted: true as const,
      revokedSessions: revokedSessions.length,
      revokedGrants: revokedGrants.filter(Boolean).length,
    };
  },
});

export const deleteAccount = mutation({
  args: {},
  returns: v.null(),
  handler: async (ctx): Promise<null> => {
    await ctx.runMutation(internal.users.purgeAccount, { userId: await requireUserId(ctx) });
    return null;
  },
});

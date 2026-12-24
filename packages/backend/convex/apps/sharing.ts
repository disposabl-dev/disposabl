import { getAuthUserId } from "@convex-dev/auth/server";
import { providerLabel } from "@disposabl/kit/server/auth/providers";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { base64url } from "jose";
import { components } from "../_generated/api";
import { internalQuery, mutation, query } from "../functions";
import { ensure } from "../lib/core";
import { getAppReadAccess, getOwnedApp, hasAppArtifact } from "./internal";

const SHARE_TOKEN_RE = /^[A-Za-z0-9_-]{20,64}$/;

function generateShareToken(): string {
  return base64url.encode(crypto.getRandomValues(new Uint8Array(24)));
}

const memberItem = v.object({
  _id: v.id("appMembers"),
  userId: v.id("users"),
  label: v.string(),
  joinedAt: v.number(),
});

export const getShareInfo = query({
  args: { appId: v.id("apps") },
  returns: v.union(
    v.object({
      shareToken: v.union(v.string(), v.null()),
      members: v.array(memberItem),
    }),
    v.null(),
  ),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const rows = await ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_userId", (q) => q.eq("appId", appId))
      .collect();
    const members = await Promise.all(
      rows
        .sort((a, b) => b.joinedAt - a.joinedAt)
        .map(async (row) => {
          const user = await ctx.db.get("users", row.userId);
          const username =
            user && !user.provider
              ? await ctx.runQuery(components.authUsername.public.getUsername, { userId: row.userId }).catch(() => null)
              : null;
          const label = username ?? user?.verifiedEmail ?? providerLabel(user?.provider);
          return { _id: row._id, userId: row.userId, label, joinedAt: row.joinedAt };
        }),
    );
    return { shareToken: app.shareToken ?? null, members };
  },
});

export const ensureLink = mutation({
  args: { appId: v.id("apps"), rotate: v.optional(v.boolean()) },
  returns: v.object({ shareToken: v.string() }),
  handler: async (ctx, { appId, rotate }) => {
    const userId = await requireUserId(ctx);
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    if (!rotate && app.shareToken) return { shareToken: app.shareToken };
    const shareToken = generateShareToken();
    await ctx.db.patch("apps", appId, { shareToken });
    return { shareToken };
  },
});

export const revokeLink = mutation({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }) => {
    const userId = await requireUserId(ctx);
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    if (app.shareToken !== undefined) {
      await ctx.db.patch("apps", appId, { shareToken: undefined });
    }
    return null;
  },
});

export const removeMember = mutation({
  args: { appId: v.id("apps"), memberId: v.id("appMembers") },
  returns: v.null(),
  handler: async (ctx, { appId, memberId }) => {
    const userId = await requireUserId(ctx);
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    const row = await ctx.db.get("appMembers", memberId);
    if (row && row.appId === appId) {
      await ctx.db.delete("appMembers", memberId);
    }
    return null;
  },
});

export const previewLink = query({
  args: { token: v.string() },
  returns: v.union(
    v.object({ status: v.literal("invalid") }),
    v.object({
      status: v.literal("valid"),
      appId: v.id("apps"),
      name: v.string(),
      slug: v.string(),
      iconUrl: v.optional(v.string()),
      isOwner: v.boolean(),
      alreadyMember: v.boolean(),
    }),
  ),
  handler: async (ctx, { token }) => {
    const clean = token.trim();
    if (!SHARE_TOKEN_RE.test(clean)) return { status: "invalid" as const };
    const app = await ctx.db
      .query("apps")
      .withIndex("by_shareToken", (q) => q.eq("shareToken", clean))
      .unique();
    if (!app) return { status: "invalid" as const };
    const userId = await getAuthUserId(ctx);
    const iconUrl = app.iconStorageId ? ((await ctx.storage.getUrl(app.iconStorageId)) ?? undefined) : undefined;
    let isOwner = false;
    let alreadyMember = false;
    if (userId) {
      if (app.userId === userId) {
        isOwner = true;
      } else {
        const existing = await ctx.db
          .query("appMembers")
          .withIndex("by_appId_and_userId", (q) => q.eq("appId", app._id).eq("userId", userId))
          .unique();
        alreadyMember = Boolean(existing);
      }
    }
    return {
      status: "valid" as const,
      appId: app._id,
      name: app.name,
      slug: app.slug,
      ...(iconUrl ? { iconUrl } : {}),
      isOwner,
      alreadyMember,
    };
  },
});

export const redeemLink = mutation({
  args: { token: v.string() },
  returns: v.object({
    appId: v.id("apps"),
    slug: v.string(),
    access: v.union(v.literal("owner"), v.literal("member")),
  }),
  handler: async (ctx, { token }) => {
    const userId = await requireUserId(ctx);
    const clean = token.trim();
    ensure(SHARE_TOKEN_RE.test(clean), "This share link is invalid or has been revoked.", 404);
    const app = await ctx.db
      .query("apps")
      .withIndex("by_shareToken", (q) => q.eq("shareToken", clean))
      .unique();
    ensure(app, "This share link is invalid or has been revoked.", 404);
    if (app.userId === userId) {
      return { appId: app._id, slug: app.slug, access: "owner" as const };
    }
    const existing = await ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_userId", (q) => q.eq("appId", app._id).eq("userId", userId))
      .unique();
    if (!existing) {
      await ctx.db.insert("appMembers", { appId: app._id, userId, joinedAt: Date.now() });
    }
    return { appId: app._id, slug: app.slug, access: "member" as const };
  },
});

export const resolveAuthorizedFileOwner = internalQuery({
  args: {
    userId: v.id("users"),
    fileId: v.string(),
    appId: v.optional(v.string()),
  },
  returns: v.union(v.id("users"), v.null()),
  handler: async (ctx, { userId, fileId, appId: rawAppId }) => {
    let targetAppId = rawAppId ? ctx.db.normalizeId("apps", rawAppId) : null;
    if (rawAppId && !targetAppId) return null;
    if (!targetAppId) {
      const indexed = await ctx.db
        .query("appArtifactFiles")
        .withIndex("by_fileId", (q) => q.eq("fileId", fileId))
        .first();
      targetAppId = indexed?.appId ?? null;
    }
    if (!targetAppId) return null;
    const entry = await getAppReadAccess(ctx, userId, targetAppId);
    if (!entry) return null;
    if (!(await hasAppArtifact(ctx, targetAppId, fileId))) return null;
    return entry.app.userId;
  },
});

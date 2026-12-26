import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { action, query } from "../../_generated/server";
import { mutation } from "../../functions";
import { appMemberRole } from "../../states";
import { MAX_APP_ICON_BYTES } from "../lib/core";
import { resolveAppAccess } from "./access";
import {
  createActionFields,
  createAppFields,
  deleteAppResult,
  preflightActionFields,
  presentV2App,
  presentV2AppSummary,
  updateAppFields,
  v2AppMemberView,
  v2AppPreflightResult,
  v2AppSummary,
  v2AppView,
  v2PublicAppResult,
  type DeleteAppResult,
  type V2AppMemberView,
  type V2AppPreflightResult,
  type V2AppSummary,
  type V2AppView,
  type V2PublicAppResult,
} from "./internal";

export const createIconUploadUrl = mutation({
  args: {},
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => {
    await requireUserId(ctx);
    return { uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_APP_ICON_BYTES };
  },
});

export const startCreate = mutation({
  args: createAppFields,
  returns: v2AppView,
  handler: async (ctx, args): Promise<V2AppView> =>
    ctx.runMutation(internal.v2.apps.internal.startCreate, { ...args, userId: await requireUserId(ctx) }),
});

export const retryCreate = mutation({
  args: { appId: v.id("v2Apps") },
  returns: v2AppView,
  handler: async (ctx, { appId }): Promise<V2AppView> =>
    ctx.runMutation(internal.v2.apps.internal.retryCreate, { userId: await requireUserId(ctx), appId }),
});

export const preflight = action({
  args: preflightActionFields,
  returns: v2AppPreflightResult,
  handler: async (ctx, args): Promise<V2AppPreflightResult> =>
    ctx.runAction(internal.v2.apps.internal.preflight, { ...args, userId: await requireUserId(ctx) }),
});

export const create = action({
  args: createActionFields,
  returns: v2AppView,
  handler: async (ctx, args): Promise<V2AppView> =>
    ctx.runAction(internal.v2.apps.internal.create, { ...args, userId: await requireUserId(ctx) }),
});

export const update = action({
  args: updateAppFields,
  returns: v2AppView,
  handler: async (ctx, args): Promise<V2AppView> =>
    ctx.runAction(internal.v2.apps.internal.update, { ...args, userId: await requireUserId(ctx) }),
});

const remove = action({
  args: { appId: v.id("v2Apps") },
  returns: deleteAppResult,
  handler: async (ctx, { appId }): Promise<DeleteAppResult> =>
    ctx.runAction(internal.v2.apps.internal.delete, { userId: await requireUserId(ctx), appId }),
});
export { remove as delete };

export const get = query({
  args: { appId: v.id("v2Apps") },
  returns: v.union(v2AppView, v.null()),
  handler: async (ctx, { appId }): Promise<V2AppView | null> => {
    const userId = await getAuthUserId(ctx);
    const app = await ctx.db.get("v2Apps", appId);
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write" && access.kind !== "read") return null;
    return presentV2App(ctx, app, access.kind);
  },
});

export const getPublic = query({
  args: { appId: v.string() },
  returns: v2PublicAppResult,
  handler: async (ctx, { appId }): Promise<V2PublicAppResult> => {
    const normalizedId = ctx.db.normalizeId("v2Apps", appId);
    if (!normalizedId) return null;
    const app = await ctx.db.get("v2Apps", normalizedId);
    if (!app) return null;
    const userId = await getAuthUserId(ctx);
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind === "none") return null;
    if (access.kind === "invite_gate") {
      const iconUrl = app.iconStorageId ? ((await ctx.storage.getUrl(app.iconStorageId)) ?? undefined) : undefined;
      return {
        kind: "invite_gate",
        appId: app._id,
        name: app.name,
        ...(iconUrl ? { iconUrl } : {}),
        visibility: "private",
      };
    }
    return { kind: "app", summary: await presentV2AppSummary(ctx, app, access.kind) };
  },
});

export const showcase = query({
  args: {},
  returns: v.array(v2AppSummary),
  handler: async (ctx): Promise<V2AppSummary[]> => {
    const apps = await ctx.db
      .query("v2Apps")
      .withIndex("by_visibility_and_state", (q) => q.eq("visibility", "public").eq("state.kind", "ready"))
      .order("desc")
      .take(60);
    const summaries = await Promise.all(apps.map((app) => presentV2AppSummary(ctx, app, "read")));
    return summaries.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  returns: v.union(v2AppSummary, v.null()),
  handler: async (ctx, { slug }): Promise<V2AppSummary | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await ctx.db.query("v2Apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first();
    return app?.userId === userId ? presentV2AppSummary(ctx, app, "owner") : null;
  },
});

export const list = query({
  args: {},
  returns: v.array(v2AppSummary),
  handler: async (ctx): Promise<V2AppSummary[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    return ctx.runQuery(internal.v2.apps.internal.list, { userId });
  },
});

export const listMembers = query({
  args: { appId: v.id("v2Apps") },
  returns: v.array(v2AppMemberView),
  handler: async (ctx, { appId }): Promise<V2AppMemberView[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    return ctx.runQuery(internal.v2.apps.internal.listMembers, { userId, appId });
  },
});

export const inviteMember = mutation({
  args: { appId: v.id("v2Apps"), email: v.string(), role: appMemberRole },
  returns: v2AppMemberView,
  handler: async (ctx, args): Promise<V2AppMemberView> =>
    ctx.runMutation(internal.v2.apps.internal.inviteMember, { ...args, userId: await requireUserId(ctx) }),
});

export const removeMember = mutation({
  args: { appId: v.id("v2Apps"), memberId: v.id("v2AppMembers") },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args): Promise<{ removed: boolean }> =>
    ctx.runMutation(internal.v2.apps.internal.removeMember, { ...args, userId: await requireUserId(ctx) }),
});

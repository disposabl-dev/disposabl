import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, query } from "../_generated/server";
import { mutation } from "../functions";
import { MAX_APP_ICON_BYTES } from "../lib/core";
import { appMemberRole } from "../states";
import { resolveAppAccess } from "./access";
import {
  appMemberView,
  appPreflightResult,
  appSummary,
  appView,
  createActionFields,
  deleteAppResult,
  preflightActionFields,
  presentApp,
  presentAppSummary,
  publicAppResult,
  startCreateFields,
  updateAppFields,
  type AppMemberView,
  type AppPreflightResult,
  type AppSummary,
  type AppView,
  type DeleteAppResult,
  type PublicAppResult,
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
  args: startCreateFields,
  returns: appView,
  handler: async (ctx, args): Promise<AppView> =>
    ctx.runMutation(internal.apps.internal.startCreate, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});
export const retryCreate = mutation({
  args: { appId: v.id("apps") },
  returns: appView,
  handler: async (ctx, { appId }): Promise<AppView> =>
    ctx.runMutation(internal.apps.internal.retryCreate, {
      userId: await requireUserId(ctx),
      appId,
    }),
});
export const preflight = action({
  args: preflightActionFields,
  returns: appPreflightResult,
  handler: async (ctx, args): Promise<AppPreflightResult> =>
    ctx.runAction(internal.apps.internal.preflight, { ...args, userId: await requireUserId(ctx) }),
});
export const create = action({
  args: createActionFields,
  returns: appView,
  handler: async (ctx, args): Promise<AppView> =>
    ctx.runAction(internal.apps.internal.create, { ...args, userId: await requireUserId(ctx) }),
});
export const update = action({
  args: updateAppFields,
  returns: appView,
  handler: async (ctx, args): Promise<AppView> =>
    ctx.runAction(internal.apps.internal.update, { ...args, userId: await requireUserId(ctx) }),
});
const remove = action({
  args: { appId: v.id("apps") },
  returns: deleteAppResult,
  handler: async (ctx, { appId }): Promise<DeleteAppResult> =>
    ctx.runAction(internal.apps.internal.delete, { userId: await requireUserId(ctx), appId }),
});
export { remove as delete };

export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { appId }): Promise<AppView | null> => {
    const app = await ctx.db.get("apps", appId);
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, await getAuthUserId(ctx));
    return access.kind === "owner" || access.kind === "write" || access.kind === "read"
      ? presentApp(ctx, app, access.kind)
      : null;
  },
});

export const getPublic = query({
  args: { appId: v.string() },
  returns: publicAppResult,
  handler: async (ctx, { appId }): Promise<PublicAppResult> => {
    const id = ctx.db.normalizeId("apps", appId),
      app = id ? await ctx.db.get("apps", id) : null;
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, await getAuthUserId(ctx));
    if (access.kind === "none") return null;
    return access.kind === "invite_gate"
      ? { kind: "invite_gate", appId: app._id, visibility: "private" }
      : { kind: "app", summary: await presentAppSummary(ctx, app, access.kind) };
  },
});

export const showcase = query({
  args: {},
  returns: v.array(appSummary),
  handler: async (ctx): Promise<AppSummary[]> => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_visibility_and_state", (q) =>
        q.eq("visibility", "public").eq("state.kind", "ready"),
      )
      .order("desc")
      .take(60);
    return (await Promise.all(apps.map((a) => presentAppSummary(ctx, a, "read")))).sort(
      (a, b) => b.lastActivityAt - a.lastActivityAt,
    );
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  returns: v.union(appSummary, v.null()),
  handler: async (ctx, { slug }): Promise<AppSummary | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.apps.internal.getBySlug, { userId, slug }) : null;
  },
});
export const list = query({
  args: {},
  returns: v.array(appSummary),
  handler: async (ctx): Promise<AppSummary[]> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.apps.internal.list, { userId }) : [];
  },
});
export const listMembers = query({
  args: { appId: v.id("apps") },
  returns: v.array(appMemberView),
  handler: async (ctx, { appId }): Promise<AppMemberView[]> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.apps.internal.listMembers, { userId, appId }) : [];
  },
});
export const inviteMember = mutation({
  args: { appId: v.id("apps"), email: v.string(), role: appMemberRole },
  returns: appMemberView,
  handler: async (ctx, args): Promise<AppMemberView> =>
    ctx.runMutation(internal.apps.internal.inviteMember, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});
export const removeMember = mutation({
  args: { appId: v.id("apps"), memberId: v.id("appMembers") },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, args): Promise<{ removed: boolean }> =>
    ctx.runMutation(internal.apps.internal.removeMember, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

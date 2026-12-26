import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { action, query } from "../../_generated/server";
import { mutation } from "../../functions";
import {
  createActionFields,
  createAppFields,
  deleteAppResult,
  preflightActionFields,
  presentV2App,
  presentV2AppSummary,
  updateAppFields,
  v2AppPreflightResult,
  v2AppSummary,
  v2AppView,
  type DeleteAppResult,
  type V2AppPreflightResult,
  type V2AppSummary,
  type V2AppView,
} from "./internal";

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
    if (!userId) return null;
    const app = await ctx.db.get("v2Apps", appId);
    return app?.userId === userId ? presentV2App(ctx, app) : null;
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  returns: v.union(v2AppSummary, v.null()),
  handler: async (ctx, { slug }): Promise<V2AppSummary | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await ctx.db.query("v2Apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first();
    return app?.userId === userId ? presentV2AppSummary(ctx, app) : null;
  },
});

export const list = query({
  args: {},
  returns: v.array(v2AppSummary),
  handler: async (ctx): Promise<V2AppSummary[]> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const apps = await ctx.db.query("v2Apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId)).collect();
    const summaries = await Promise.all(apps.map((app) => presentV2AppSummary(ctx, app)));
    return summaries.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});

import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../../_generated/api";
import { action, query } from "../../_generated/server";
import { mutation } from "../../functions";
import { createActionFields, createAppFields, presentV2App, v2AppView, type V2AppView } from "./internal";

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

export const create = action({
  args: createActionFields,
  returns: v2AppView,
  handler: async (ctx, args): Promise<V2AppView> =>
    ctx.runAction(internal.v2.apps.internal.create, { ...args, userId: await requireUserId(ctx) }),
});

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

import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { action, mutation, query } from "../_generated/server";
import {
  analyticsStatusView,
  posthogProjectsListView,
  type AnalyticsStatusView,
  type PostHogProjectsListView,
} from "./internal";
import {
  analyticsPublicConfigValidator,
  resolveAnalyticsPublicConfig,
  type AnalyticsPublicConfig,
} from "./runtime";

export const config = query({
  args: {},
  returns: analyticsPublicConfigValidator,
  handler: async (): Promise<AnalyticsPublicConfig> => resolveAnalyticsPublicConfig(),
});

export const preference = query({
  args: {},
  returns: v.union(v.null(), v.object({ optedOut: v.union(v.boolean(), v.null()) })),
  handler: async (ctx): Promise<{ optedOut: boolean | null } | null> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const row = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    return {
      optedOut: typeof row?.analyticsOptOut === "boolean" ? row.analyticsOptOut : null,
    };
  },
});

export const setPreference = mutation({
  args: { optedOut: v.boolean() },
  returns: v.object({ optedOut: v.boolean() }),
  handler: async (ctx, { optedOut }): Promise<{ optedOut: boolean }> => {
    const userId = await requireUserId(ctx);
    const existing = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (existing) {
      await ctx.db.patch("connections", existing._id, { analyticsOptOut: optedOut });
    } else {
      await ctx.db.insert("connections", { userId, analyticsOptOut: optedOut });
    }
    return { optedOut };
  },
});

export const status = query({
  args: { appId: v.id("apps") },
  returns: v.union(analyticsStatusView, v.null()),
  handler: async (ctx, { appId }): Promise<AnalyticsStatusView | null> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.analytics.internal.status, { userId, appId }) : null;
  },
});

export const enable = action({
  args: {
    appId: v.id("apps"),
    projectId: v.optional(v.number()),
    personalApiKey: v.optional(v.union(v.string(), v.null())),
  },
  returns: analyticsStatusView,
  handler: async (ctx, args): Promise<AnalyticsStatusView> =>
    ctx.runAction(internal.analytics.internal.enable, {
      userId: await requireUserId(ctx),
      ...args,
    }),
});

export const disable = action({
  args: { appId: v.id("apps") },
  returns: analyticsStatusView,
  handler: async (ctx, { appId }): Promise<AnalyticsStatusView> =>
    ctx.runAction(internal.analytics.internal.disable, {
      userId: await requireUserId(ctx),
      appId,
    }),
});

export const syncIntegrations = action({
  args: { appId: v.id("apps") },
  returns: analyticsStatusView,
  handler: async (ctx, { appId }): Promise<AnalyticsStatusView> =>
    ctx.runAction(internal.analytics.internal.syncIntegrations, {
      userId: await requireUserId(ctx),
      appId,
    }),
});

export const listProjects = action({
  args: { appId: v.id("apps") },
  returns: posthogProjectsListView,
  handler: async (ctx, { appId }): Promise<PostHogProjectsListView> =>
    ctx.runAction(internal.analytics.internal.listProjects, {
      userId: await requireUserId(ctx),
      appId,
    }),
});

import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { action, query } from "../_generated/server";
import { latestDeployments } from "../deployments/internal";
import schema from "../schema";
import { createApp, createFields, deleteApp, deleteFields, deleteResult } from "./actions";
import { getAppResult, getAppWithDeployments } from "./internal";

const appSummary = v.object({
  app: schema.doc("apps"),
  deployments: v.array(schema.doc("deployments")),
  activePreviewCount: v.number(),
  lastActivityAt: v.number(),
});

export const create = action({
  args: createFields,
  returns: v.id("apps"),
  handler: async (ctx, args) => createApp(ctx, { ...args, userId: await requireUserId(ctx) }),
});

const remove = action({
  args: deleteFields,
  returns: deleteResult,
  handler: async (ctx, args) => deleteApp(ctx, { ...args, userId: await requireUserId(ctx) }),
});

export { remove as delete };

export const get = query({
  args: { appId: v.id("apps") },
  returns: getAppResult,
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? getAppWithDeployments(ctx, userId, appId) : null;
  },
});

export const list = query({
  args: {},
  returns: v.array(appSummary),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    const enriched = await Promise.all(
      apps.map(async (app) => {
        const [deployments, previews] = await Promise.all([
          latestDeployments(ctx, app._id),
          ctx.db
            .query("previews")
            .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", app._id))
            .collect(),
        ]);
        const activePreviewCount = previews.filter((p) => p.status !== "archived").length;
        const lastActivityAt = Math.max(
          app._creationTime,
          ...deployments.map((d) => d.updatedAt),
        );
        return { app, deployments, activePreviewCount, lastActivityAt };
      }),
    );
    enriched.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return enriched;
  },
});

export const getBySlug = query({
  args: { slug: v.string() },
  returns: v.union(appSummary, v.null()),
  handler: async (ctx, { slug }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await ctx.db
      .query("apps")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (!app || app.userId !== userId) return null;
    const [deployments, previews] = await Promise.all([
      latestDeployments(ctx, app._id),
      ctx.db
        .query("previews")
        .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", app._id))
        .collect(),
    ]);
    const activePreviewCount = previews.filter((p) => p.status !== "archived").length;
    const lastActivityAt = Math.max(app._creationTime, ...deployments.map((d) => d.updatedAt));
    return { app, deployments, activePreviewCount, lastActivityAt };
  },
});

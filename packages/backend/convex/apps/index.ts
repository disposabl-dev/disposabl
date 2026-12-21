import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { action, mutation, query, type QueryCtx } from "../_generated/server";
import { latestDeployments } from "../deployments/internal";
import { MAX_APP_ICON_BYTES, defaultPackageName, ensure, normalizePackageName } from "../lib/core";
import { presentedDeployment } from "../states";
import {
  brandingActionResult,
  createApp,
  createFields,
  deleteApp,
  deleteFields,
  deleteResult,
  setAppBranding,
  setBrandingFields,
} from "./actions";
import {
  brandingResult,
  getAppResult,
  getAppWithDeployments,
  getOwnedApp,
  presentAppDeployments,
  presentedApp,
  validateIconStorage,
} from "./internal";

const appSummary = v.object({ app: presentedApp, deployments: v.array(presentedDeployment), activePreviewCount: v.number(), lastActivityAt: v.number() });
async function presentSummary(ctx: QueryCtx, app: Doc<"apps">) {
  const [deployments, activePreviewCount] = await Promise.all([
    app.latestDeployments !== undefined
      ? Promise.resolve(app.latestDeployments)
      : latestDeployments(ctx, app._id, undefined, app.platforms),
    app.activePreviewCount !== undefined
      ? Promise.resolve(app.activePreviewCount)
      : Promise.all([
          ctx.db
            .query("previews")
            .withIndex("by_appId_and_state", (q) => q.eq("appId", app._id).eq("state.kind", "pending"))
            .take(100),
          ctx.db
            .query("previews")
            .withIndex("by_appId_and_state", (q) => q.eq("appId", app._id).eq("state.kind", "published"))
            .take(100),
        ]).then(([pending, published]) => pending.length + published.length),
  ]);
  return {
    ...(await presentAppDeployments(ctx, app, deployments)),
    activePreviewCount,
    lastActivityAt: Math.max(app._creationTime, ...deployments.map((d) => d.updatedAt)),
  };
}

export const create = action({ args: createFields, returns: v.id("apps"), handler: async (ctx, args) => createApp(ctx, { ...args, userId: await requireUserId(ctx) }) });
export const setBranding = action({
  args: setBrandingFields,
  returns: brandingActionResult,
  handler: async (ctx, args) => setAppBranding(ctx, { ...args, userId: await requireUserId(ctx) }),
});
export const createIconUploadUrl = mutation({
  args: {},
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => {
    await requireUserId(ctx);
    return { uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_APP_ICON_BYTES };
  },
});
export const updateBranding = mutation({
  args: {
    appId: v.id("apps"),
    packageName: v.optional(v.string()),
    iconStorageId: v.optional(v.id("_storage")),
    clearIcon: v.optional(v.boolean()),
  },
  returns: brandingResult,
  handler: async (ctx, { appId, packageName, iconStorageId, clearIcon }) => {
    const userId = await requireUserId(ctx);
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.");
    const nextPackageName =
      packageName !== undefined
        ? normalizePackageName(packageName)
        : (app.packageName ?? defaultPackageName(app.githubOwner, app.slug));

    let nextIconStorageId = app.iconStorageId;
    if (clearIcon) {
      nextIconStorageId = undefined;
    } else if (iconStorageId !== undefined) {
      await validateIconStorage(ctx, iconStorageId);
      nextIconStorageId = iconStorageId;
    }

    if (app.iconStorageId && app.iconStorageId !== nextIconStorageId) {
      if (await ctx.db.system.get("_storage", app.iconStorageId)) {
        await ctx.storage.delete(app.iconStorageId);
      }
    }

    await ctx.db.patch("apps", appId, {
      packageName: nextPackageName,
      iconStorageId: nextIconStorageId,
    });

    const iconUrl = nextIconStorageId ? ((await ctx.storage.getUrl(nextIconStorageId)) ?? undefined) : undefined;
    return { appId, packageName: nextPackageName, ...(iconUrl ? { iconUrl } : {}) };
  },
});
const remove = action({ args: deleteFields, returns: deleteResult, handler: async (ctx, args) => deleteApp(ctx, { ...args, userId: await requireUserId(ctx) }) });
export { remove as delete };
export const get = query({ args: { appId: v.id("apps") }, returns: getAppResult, handler: async (ctx, { appId }) => { const userId = await getAuthUserId(ctx); return userId ? getAppWithDeployments(ctx, userId, appId) : null; } });
export const list = query({
  args: {}, returns: v.array(appSummary),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const apps = await ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", userId)).collect();
    return (await Promise.all(apps.map((app) => presentSummary(ctx, app)))).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});
export const getBySlug = query({
  args: { slug: v.string() }, returns: v.union(appSummary, v.null()),
  handler: async (ctx, { slug }) => {
    const userId = await getAuthUserId(ctx);
    const app = userId ? await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("slug", slug)).first() : null;
    return app?.userId === userId ? presentSummary(ctx, app) : null;
  },
});

import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { action, query, type QueryCtx } from "../_generated/server";
import { latestDeployments } from "../deployments/internal";
import { presentedDeployment } from "../states";
import { createApp, createFields, deleteApp, deleteFields, deleteResult } from "./actions";
import { getAppReadAccess, getAppResult, getAppWithDeployments, presentAppDeployments, presentedApp } from "./internal";

const appSummary = v.object({ app: presentedApp, deployments: v.array(presentedDeployment), activePreviewCount: v.number(), lastActivityAt: v.number() });
async function presentSummary(ctx: QueryCtx, app: Doc<"apps">, access: "owner" | "member") {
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
    ...(await presentAppDeployments(ctx, app, deployments, access)),
    activePreviewCount,
    lastActivityAt: Math.max(app._creationTime, ...deployments.map((d) => d.updatedAt)),
  };
}

export const create = action({ args: createFields, returns: v.id("apps"), handler: async (ctx, args) => createApp(ctx, { ...args, userId: await requireUserId(ctx) }) });
const remove = action({ args: deleteFields, returns: deleteResult, handler: async (ctx, args) => deleteApp(ctx, { ...args, userId: await requireUserId(ctx) }) });
export { remove as delete };
export const get = query({ args: { appId: v.id("apps") }, returns: getAppResult, handler: async (ctx, { appId }) => { const userId = await getAuthUserId(ctx); return userId ? getAppWithDeployments(ctx, userId, appId) : null; } });
export const list = query({
  args: {}, returns: v.array(appSummary),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const [ownedApps, memberships] = await Promise.all([
      ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("appMembers").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    ]);
    const seen = new Set(ownedApps.map((a) => a._id));
    const sharedApps = (
      await Promise.all(
        memberships
          .filter((m) => !seen.has(m.appId))
          .map((m) => ctx.db.get("apps", m.appId)),
      )
    ).filter((app): app is Doc<"apps"> => app !== null && app.userId !== userId);
    const entries: Array<{ app: Doc<"apps">; access: "owner" | "member" }> = [
      ...ownedApps.map((app) => ({ app, access: "owner" as const })),
      ...sharedApps.map((app) => ({ app, access: "member" as const })),
    ];
    return (await Promise.all(entries.map(({ app, access }) => presentSummary(ctx, app, access)))).sort(
      (a, b) => b.lastActivityAt - a.lastActivityAt,
    );
  },
});
export const getBySlug = query({
  args: { slug: v.string() }, returns: v.union(appSummary, v.null()),
  handler: async (ctx, { slug }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("slug", slug)).first();
    if (!app) return null;
    const entry = await getAppReadAccess(ctx, userId, app._id);
    return entry ? presentSummary(ctx, entry.app, entry.access) : null;
  },
});

import { v, type Infer } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { platform } from "../../functions";
import { brandDeployment } from "../../lib/core";
import { latestV2Deployments, v2DeploymentView } from "../deployments/internal";

export const v2PreviewView = v.object({
  previewId: v.id("v2Previews"),
  appId: v.id("v2Apps"),
  slug: v.string(),
  branch: v.string(),
  hostname: v.string(),
  url: v.string(),
  status: v.union(v.literal("pending"), v.literal("published")),
  siteUrl: v.optional(v.string()),
  publishedAt: v.optional(v.number()),
  createdAt: v.number(),
});

export const v2PreviewEntry = v.object({
  preview: v2PreviewView,
  deployments: v.array(v2DeploymentView),
});
export type V2PreviewEntry = Infer<typeof v2PreviewEntry>;

export function presentV2Preview(p: Doc<"v2Previews">): Infer<typeof v2PreviewView> {
  return {
    previewId: p._id,
    appId: p.appId,
    slug: p.slug,
    branch: p.branch,
    hostname: p.hostname,
    url: `https://${p.hostname}`,
    status: p.state.kind,
    ...(p.state.kind === "published" ? { siteUrl: p.state.siteUrl, publishedAt: p.state.publishedAt } : {}),
    createdAt: p._creationTime,
  };
}

async function resolvePreview(ctx: QueryCtx, preview: Doc<"v2Previews">): Promise<V2PreviewEntry> {
  const deployments = await latestV2Deployments(ctx, preview.appId, preview._id);
  const origin = `https://${preview.hostname}`;
  return {
    preview: presentV2Preview(preview),
    deployments: deployments.map((d) => brandDeployment(d, origin)),
  };
}

export async function getOwnedV2Preview(
  ctx: QueryCtx,
  userId: Id<"users">,
  previewId: Id<"v2Previews">,
): Promise<V2PreviewEntry | null> {
  const preview = await ctx.db.get("v2Previews", previewId);
  if (!preview) return null;
  const app = await ctx.db.get("v2Apps", preview.appId);
  return app?.userId === userId ? resolvePreview(ctx, preview) : null;
}

export const get = platform.internalQuery({
  platforms: true,
  description: "View a v2 app preview and its latest web deployment.",
  args: { userId: v.id("users"), previewId: v.id("v2Previews") },
  returns: v.union(v2PreviewEntry, v.null()),
  handler: (ctx, { userId, previewId }) => getOwnedV2Preview(ctx, userId, previewId),
});

export const list = platform.internalQuery({
  platforms: true,
  description: "List previews for a v2 app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.array(v2PreviewEntry),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("v2Apps", appId);
    if (!app || app.userId !== userId) return [];
    const [pending, published] = await Promise.all([
      ctx.db.query("v2Previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "pending")).order("desc").take(25),
      ctx.db.query("v2Previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "published")).order("desc").take(50),
    ]);
    const previews = [...pending, ...published].sort((a, b) => b._creationTime - a._creationTime).slice(0, 50);
    return Promise.all(previews.map((p) => resolvePreview(ctx, p)));
  },
});

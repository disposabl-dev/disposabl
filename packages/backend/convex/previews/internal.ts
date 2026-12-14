import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getOwnedApp } from "../apps/internal";
import { latestDeployments } from "../deployments/internal";
import schema from "../schema";

export const getArgs = { previewId: v.id("previews") };
const previewEntry = v.object({
  preview: schema.doc("previews"),
  deployments: v.array(schema.doc("deployments")),
});
export const getResult = v.union(previewEntry, v.null());
const args = { ...getArgs, userId: v.id("users") };

export function previewStatus(preview: Doc<"previews">, web?: Doc<"deployments"> | null) {
  if (!web || preview.status === "archived") return preview.status;
  return web.status === "success" ? "published" : "pending";
}

async function resolvePreview(ctx: QueryCtx, preview: Doc<"previews">) {
  const deployments = await latestDeployments(ctx, preview.appId, preview._id);
  // Existing previews may predate status tracking.
  const status = previewStatus(
    preview,
    deployments.find((d) => d.platform === "web"),
  );
  return { preview: { ...preview, status }, deployments };
}

export async function getPreview(ctx: QueryCtx, { userId, previewId }: ObjectType<typeof args>) {
  const preview = await ctx.db.get("previews", previewId);
  if (!preview || !(await getOwnedApp(ctx, userId, preview.appId))) return null;
  return resolvePreview(ctx, preview);
}

export const get = internalQuery({
  platforms: true,
  description: "Get a preview and its latest deployments for an app you own.",
  args,
  returns: getResult,
  handler: getPreview,
});

export const list = internalQuery({
  platforms: true,
  description: "List previews and their latest deployments for an app you own.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(previewEntry),
  handler: async (ctx, { userId, appId }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return [];
    const previews = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId))
      .collect();
    return Promise.all(previews.map((preview) => resolvePreview(ctx, preview)));
  },
});

export function findPreview(ctx: QueryCtx, appId: Id<"apps">, slug: string) {
  return ctx.db
    .query("previews")
    .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId).eq("previewSlug", slug))
    .unique();
}

export const create = internalMutation({
  args: schema.doc("previews").pick("appId", "branchId", "previewSlug").fields,
  returns: v.id("previews"),
  handler: async (ctx, input) => {
    const preview = await findPreview(ctx, input.appId, input.previewSlug);
    if (preview) return preview._id;
    return ctx.db.insert("previews", { ...input, status: "pending" });
  },
});

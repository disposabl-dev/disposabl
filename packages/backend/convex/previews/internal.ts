import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { getOwnedApp } from "../apps/internal";
import { latestDeployments } from "../deployments/internal";
import schema from "../schema";

export const getArgs = { previewId: v.id("previews") };
export const getResult = v.union(
  v.object({ preview: schema.doc("previews"), deployments: v.array(schema.doc("deployments")) }),
  v.null(),
);
const args = { ...getArgs, userId: v.id("users") };

export function previewStatus(preview: Doc<"previews">, web?: Doc<"deployments"> | null) {
  if (!web || preview.status === "archived") return preview.status;
  return web.status === "success" ? "published" : "pending";
}

export async function getPreview(ctx: QueryCtx, { userId, previewId }: ObjectType<typeof args>) {
  const preview = await ctx.db.get("previews", previewId);
  if (!preview || !(await getOwnedApp(ctx, userId, preview.appId))) return null;
  const deployments = await latestDeployments(ctx, preview.appId, previewId);
  // Existing previews may predate status tracking.
  const status = previewStatus(
    preview,
    deployments.find((d) => d.platform === "web"),
  );
  return { preview: { ...preview, status }, deployments };
}

export const get = internalQuery({
  args,
  returns: getResult,
  handler: getPreview,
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

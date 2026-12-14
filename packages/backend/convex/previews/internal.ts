import { v, type ObjectType } from "convex/values";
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

export async function getPreview(ctx: QueryCtx, { userId, previewId }: ObjectType<typeof args>) {
  const preview = await ctx.db.get("previews", previewId);
  if (!preview || !(await getOwnedApp(ctx, userId, preview.appId))) return null;
  return { preview, deployments: await latestDeployments(ctx, preview.appId, previewId) };
}

export const get = internalQuery({
  args,
  returns: getResult,
  handler: getPreview,
});

export const create = internalMutation({
  args: schema.doc("previews").pick("appId", "branchId", "previewSlug").fields,
  returns: v.id("previews"),
  handler: async (ctx, input) => {
    const preview = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) =>
        q.eq("appId", input.appId).eq("previewSlug", input.previewSlug),
      )
      .unique();
    if (preview) return preview._id;
    return ctx.db.insert("previews", { ...input, status: "pending" });
  },
});

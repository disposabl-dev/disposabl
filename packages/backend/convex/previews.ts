import { v } from "convex/values";
import { query } from "./_generated/server";
import { getOwnedApp } from "./apps/index";
import { deploymentHistory, historyFields } from "./deployments";
import schema from "./schema";

export const get = query({
  args: { previewId: v.id("previews"), cursor: v.optional(v.string()) },
  returns: v.union(v.object({ preview: schema.doc("previews"), ...historyFields }), v.null()),
  handler: async (ctx, { previewId, cursor }) => {
    const preview = await ctx.db.get("previews", previewId);
    if (!preview || !(await getOwnedApp(ctx, preview.appId))) return null;
    return { preview, ...(await deploymentHistory(ctx, { appId: preview.appId, previewId, cursor })) };
  },
});

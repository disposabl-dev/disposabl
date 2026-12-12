import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { internalQuery } from "../../../disposabl-kit/server/functions";
import { validatePageSize } from "../pagination";
import { ownedApp } from "../apps/internal";
import schema from "../schema";

export const get = internalQuery({
  platforms: true,
  args: { previewId: v.id("previews"), userId: v.id("users") },
  returns: v.union(schema.doc("previews"), v.null()),
  handler: async (ctx, { previewId, userId }) => {
    const preview = await ctx.db.get("previews", previewId);
    return preview && (await ownedApp(ctx, userId, preview.appId)) ? preview : null;
  },
});

export const list = internalQuery({
  platforms: true,
  args: { userId: v.id("users"), appId: v.id("apps"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc("previews")),
  handler: async (ctx, { userId, appId, paginationOpts }) => {
    if (!await ownedApp(ctx, userId, appId)) throw new ConvexError("App not found.");
    validatePageSize(paginationOpts.numItems);
    return ctx.db.query("previews")
      .withIndex("by_appId_and_previewSlug", q => q.eq("appId", appId))
      .paginate(paginationOpts);
  },
});

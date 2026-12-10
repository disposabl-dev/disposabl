import { v } from "convex/values";
import { internalQuery } from "../../../disposabl-kit/server/functions";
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

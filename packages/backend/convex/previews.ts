import { v } from "convex/values";
import { getOwnedApp } from "./apps";
import { requireUserId } from "./authSettings";
import { query } from "./_generated/server";
import schema from "./schema";

/** One preview (its app's owner only; null when missing or not theirs). */
export const get = query({
  args: { previewId: v.id("previews") },
  returns: v.union(schema.doc("previews"), v.null()),
  handler: async (ctx, args) => {
    await requireUserId(ctx);
    const preview = await ctx.db.get("previews", args.previewId);
    if (!preview) return null;
    if (!(await getOwnedApp(ctx, preview.appId))) return null;
    return preview;
  },
});

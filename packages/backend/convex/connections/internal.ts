import { v } from "convex/values";
import { internalQuery } from "../_generated/server";
import schema from "../schema";

export const get = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(schema.doc("connections"), v.null()),
  handler: (ctx, { userId }) =>
    ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique(),
});

import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  users: defineTable({}),
  files: defineTable({
    userId: v.id("users"),
    storage: v.union(
      v.object({ bucketUrl: v.string() }),
      v.object({ storageId: v.id("_storage") }),
      v.null(),
    ),
  }),
});

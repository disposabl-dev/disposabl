import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  // One checkpoint keeps daily orphan cleanup proportional to new uploads.
  storageScan: defineTable({ scannedBefore: v.number() }),
  files: defineTable({
    userId: v.string(),
    contentType: v.string(),
    bucketUrl: v.optional(v.string()),
    storageId: v.optional(v.id("_storage")),
    state: v.union(
      v.literal("pending"),
      v.literal("ready"),
      v.literal("deleting"),
    ),
    cleanupAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_storageId", ["storageId"])
    .index("by_cleanupAt", ["cleanupAt"]),
});

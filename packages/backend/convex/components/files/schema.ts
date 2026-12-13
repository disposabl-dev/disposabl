import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const optional = v.optional(v.string());
export const fileEnv = {
  B2_BUCKET: optional,
  B2_ENDPOINT: optional,
  B2_ACCESS_KEY_ID: optional,
  B2_SECRET_ACCESS_KEY: optional,
  R2_BUCKET: optional,
  R2_ENDPOINT: optional,
  R2_ACCESS_KEY_ID: optional,
  R2_SECRET_ACCESS_KEY: optional,
};

export default defineSchema({
  files: defineTable({
    userId: v.string(),
    bucket: optional,
    storageId: v.optional(v.id("_storage")),
    state: v.union(v.literal("pending"), v.literal("ready"), v.literal("deleting")),
    cleanupAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_storageId", ["storageId"])
    .index("by_cleanupAt", ["cleanupAt"]),
  storageScan: defineTable({ scannedBefore: v.number() }),
});

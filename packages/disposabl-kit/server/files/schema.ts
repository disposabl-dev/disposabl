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

export const uploadResult = v.object({
  fileId: v.string(),
  url: v.string(),
  method: v.union(v.literal("PUT"), v.literal("POST")),
  contentType: v.string(),
});

export default defineSchema({
  files: defineTable({
    userId: v.string(),
    bucket: optional,
    contentType: optional,
    disposition: optional,
    uploadKey: optional,
    storageId: v.optional(v.id("_storage")),
    state: v.union(v.literal("pending"), v.literal("ready"), v.literal("deleting")),
    cleanupAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_uploadKey", ["uploadKey"])
    .index("by_storageId", ["storageId"])
    .index("by_cleanupAt", ["cleanupAt"]),
  storageScan: defineTable({ scannedBefore: v.number() }),
});

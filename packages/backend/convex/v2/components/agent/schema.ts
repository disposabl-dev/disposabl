import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  fxSessions: defineTable({
    threadId: v.string(),
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.optional(v.string()),
    checkpointStorageId: v.optional(v.id("_storage")),
  }).index("by_threadId", ["threadId"]),

  fxJournal: defineTable({
    threadId: v.string(),
    seq: v.number(),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    storageId: v.optional(v.id("_storage")),
  })
    .index("by_threadId_and_seq", ["threadId", "seq"])
    .index("by_threadId_and_key", ["threadId", "idempotencyKey"]),
});

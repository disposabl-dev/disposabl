import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const vMetadata = v.record(v.string(), v.any());

export default defineSchema({
  fxSessions: defineTable({
    userId: v.string(),
    threadId: v.string(),
    metadata: v.optional(vMetadata),
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.optional(v.string()),
    checkpointFileId: v.optional(v.string()),
  })
    .index("by_threadId", ["threadId"])
    .index("by_userId", ["userId"]),

  fxJournal: defineTable({
    threadId: v.string(),
    seq: v.number(),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    fileId: v.optional(v.string()),
  })
    .index("by_threadId_and_seq", ["threadId", "seq"])
    .index("by_threadId_and_key", ["threadId", "idempotencyKey"]),
});

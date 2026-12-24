import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const agentV2Env = {
  AGENT_PROVIDER: v.optional(v.union(v.literal("convex-gateway"), v.literal("openrouter"))),
  AGENT_MODEL: v.optional(v.string()),
  OPENROUTER_API_KEY: v.optional(v.string()),
  OPENROUTER_BASE_URL: v.optional(v.string()),
};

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

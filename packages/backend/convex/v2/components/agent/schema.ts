import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const vMetadata = v.record(v.string(), v.any());

// Only the immediately preceding action can be retried by the serial workflow.
export const vContinuation = v.object({
  previousAssistantMessageId: v.string(),
  resume: v.boolean(),
});

export const agentThreadState = v.union(
  v.object({
    kind: v.literal("idle"),
    stoppedThroughOrder: v.number(),
  }),
  v.object({
    kind: v.literal("running"),
    continuation: v.optional(vContinuation),
    workflowId: v.string(),
    activeOrder: v.number(),
    assistantMessageId: v.string(),
    stoppedThroughOrder: v.number(),
  }),
  v.object({
    kind: v.literal("stopping"),
    workflowId: v.string(),
    activeOrder: v.number(),
    assistantMessageId: v.string(),
    stoppedThroughOrder: v.number(),
  }),
);

export default defineSchema({
  agentThreads: defineTable({
    userId: v.string(),
    threadId: v.string(),
    state: agentThreadState,
    // eslint-disable-next-line machines/no-optional-on-machine-tables -- App metadata survives every turn.
    metadata: vMetadata,
  }).index("by_threadId", ["threadId"]),

  fxCheckpoints: defineTable({
    threadId: v.string(),
    through: v.number(),
    fileId: v.string(),
  }).index("by_threadId", ["threadId"]),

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

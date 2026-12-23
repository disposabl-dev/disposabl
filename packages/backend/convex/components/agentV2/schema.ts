import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const threadStatus = v.union(
  v.literal("idle"),
  v.literal("running"),
  v.literal("stopping"),
);

export const messageRole = v.union(v.literal("user"), v.literal("assistant"));

export const messageStatus = v.union(
  v.literal("queued"),
  v.literal("streaming"),
  v.literal("completed"),
  v.literal("stopped"),
  v.literal("failed"),
);

export const attachmentValidator = v.object({
  fileId: v.string(),
  filename: v.string(),
  mediaType: v.string(),
  size: v.optional(v.number()),
});

export const toolStepValidator = v.object({
  id: v.string(),
  name: v.string(),
  command: v.string(),
  state: v.string(),
  exitCode: v.optional(v.number()),
  durationMs: v.optional(v.number()),
  isError: v.optional(v.boolean()),
});

export const verificationSummaryValidator = v.object({
  verdict: v.union(v.literal("PASS"), v.literal("REVISE")),
  confidence: v.optional(v.number()),
  autoMerged: v.optional(v.boolean()),
  prUrl: v.optional(v.string()),
  summary: v.optional(v.string()),
});

export const activeStreamStatus = v.union(
  v.literal("streaming"),
  v.literal("finished"),
  v.literal("aborted"),
);

export default defineSchema({
  threads: defineTable({
    userId: v.string(),
    threadKey: v.string(),
    title: v.optional(v.string()),
    status: threadStatus,
    activeWorkflowId: v.optional(v.string()),
    activeOrder: v.optional(v.number()),
    activeRunSeq: v.number(),
    nextOrder: v.number(),
    lastUserOrder: v.number(),
    stoppedThroughOrder: v.number(),
    lastTurnFinishedAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    model: v.optional(v.string()),
    lastInputTokens: v.number(),
    lastCachedInputTokens: v.number(),
    lastOutputTokens: v.number(),
    lastCostUsd: v.number(),
    totalInputTokens: v.number(),
    totalCachedInputTokens: v.number(),
    totalOutputTokens: v.number(),
    totalCostUsd: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId_and_threadKey", ["userId", "threadKey"])
    .index("by_userId_and_updatedAt", ["userId", "updatedAt"]),

  messages: defineTable({
    threadId: v.id("threads"),
    userId: v.string(),
    order: v.number(),
    role: messageRole,
    status: messageStatus,
    text: v.string(),
    attachments: v.array(attachmentValidator),
    toolSteps: v.array(toolStepValidator),
    verification: v.optional(verificationSummaryValidator),
    error: v.optional(v.string()),
    model: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
  })
    .index("by_threadId_and_order", ["threadId", "order", "role"])
    .index("by_threadId_and_createdAt", ["threadId", "createdAt"]),

  activeStreams: defineTable({
    threadId: v.id("threads"),
    streamId: v.string(),
    order: v.number(),
    stepIndex: v.number(),
    status: activeStreamStatus,
    lastSeq: v.number(),
    startedAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_threadId_and_status", ["threadId", "status"])
    .index("by_threadId_and_order", ["threadId", "order"])
    .index("by_streamId", ["streamId"]),

  streamDeltas: defineTable({
    threadId: v.id("threads"),
    streamId: v.string(),
    order: v.number(),
    stepIndex: v.number(),
    seq: v.number(),
    parts: v.array(v.any()),
    createdAt: v.number(),
  })
    .index("by_streamId_and_seq", ["streamId", "seq"])
    .index("by_threadId_and_order", ["threadId", "order"]),

  fxSessions: defineTable({
    userId: v.string(),
    threadId: v.id("threads"),
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.optional(v.string()),
    checkpointStorageId: v.optional(v.string()),
  }).index("by_threadId", ["threadId"]),

  fxJournal: defineTable({
    threadId: v.id("threads"),
    seq: v.number(),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    storageId: v.optional(v.string()),
  })
    .index("by_threadId_and_seq", ["threadId", "seq"])
    .index("by_threadId_and_key", ["threadId", "idempotencyKey"]),

  events: defineTable({
    threadId: v.id("threads"),
    userId: v.string(),
    ts: v.number(),
    category: v.string(),
    event: v.string(),
    durationMs: v.optional(v.number()),
    data: v.optional(v.any()),
  }).index("by_threadId_and_ts", ["threadId", "ts"]),
});

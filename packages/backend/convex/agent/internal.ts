import * as convexAgent from "@convex-dev/agent";
import { start } from "@convex-dev/workflow";
import {
  internalMutation as platformMutation,
  internalQuery as platformQuery,
} from "@disposabl/kit/server/lib/functions";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { ensure } from "../lib/errors";
import schema from "../schema";

const { agent, files } = components;
const userArgs = { userId: v.id("users") };
const fileArg = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  filename: v.optional(v.string()),
});
const supportedType = /^(image\/(png|jpeg|webp|gif)|application\/pdf|audio\/(mpeg|mp3|wav)|text\/.+)$/;
const empty = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

export const MODEL_ID = "meta/muse-ember-1.1:free";
export const MODEL_CONTEXT_WINDOW = 1_048_576;
export const AUTO_COMPACT_RATIO = 0.85;
export const DEFAULT_COMPACT_TOKEN_LIMIT = Math.floor(MODEL_CONTEXT_WINDOW * AUTO_COMPACT_RATIO);
export const DEFAULT_IDLE_COMPACT_TOKENS = 100_000;
export const DEFAULT_IDLE_COMPACT_DELAY_MS = 4 * 60 * 1000;
export const stopped = "Stopped by user";

export function resolveCompactTokenLimit(override?: number) {
  if (override !== undefined && Number.isFinite(override) && override > 0) return Math.floor(override);
  return DEFAULT_COMPACT_TOKEN_LIMIT;
}

export function resolveIdleCompactTokenLimit(override?: number) {
  if (override !== undefined && Number.isFinite(override) && override > 0) return Math.floor(override);
  return DEFAULT_IDLE_COMPACT_TOKENS;
}

export function resolveIdleCompactDelayMs(override?: number) {
  if (override !== undefined && Number.isFinite(override) && override >= 0) return Math.floor(override);
  return DEFAULT_IDLE_COMPACT_DELAY_MS;
}

export function checkBudget(size: number, total: number) {
  ensure(size <= 100 * 1024 * 1024, "Each attachment must be 100 MB or smaller.");
  ensure(total + size <= 500 * 1024 * 1024, "Attachments exceed the 500 MB limit.");
  return total + size;
}

async function getUserThread(ctx: QueryCtx, userId: Id<"users">) {
  return ctx.db
    .query("agentThreads")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

async function getOrCreateUserThread(ctx: MutationCtx, userId: Id<"users">) {
  const existing = await getUserThread(ctx, userId);
  if (existing) return existing;
  const threadId = await convexAgent.createThread(ctx, agent, { userId });
  const id = await ctx.db.insert("agentThreads", { userId, threadId });
  return (await ctx.db.get("agentThreads", id))!;
}

export const sendMessage = platformMutation({
  platforms: true,
  description:
    "Send text or uploaded files in your persistent chat. Messages sent while the agent is replying steer the active run.",
  args: { ...userArgs, message: v.optional(v.string()), attachments: v.optional(v.array(fileArg)) },
  returns: v.object({ userMessageId: v.string(), steered: v.boolean() }),
  handler: async (ctx, args) => {
    const { userId, message, attachments = [] } = args;
    ensure(message?.trim() || attachments.length, "Message cannot be empty.");
    const parts = [];
    let total = 0;
    for (const { fileId, storageId, filename } of attachments) {
      if (storageId !== undefined) await ctx.runMutation(files.lib.getFile, { userId, fileId, storageId });
      const { contentType, size } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
      ensure(supportedType.test(contentType), `Unsupported attachment type: ${contentType}.`);
      if (size !== undefined) total = checkBudget(size, total);
      const data = { type: "reference" as const, reference: { disposabl: fileId } };
      parts.push({ type: "file" as const, mediaType: contentType, filename, data });
    }
    const row = await getOrCreateUserThread(ctx, userId);
    const { threadId } = row;
    if (row.idleCompactJobId !== undefined) {
      await ctx.scheduler.cancel(row.idleCompactJobId).catch(() => {});
    }
    const content = message?.trim() ? [{ type: "text" as const, text: message }, ...parts] : parts;
    const msg = { role: "user" as const, content };
    const saved = await convexAgent.saveMessage(ctx, agent, { threadId, userId, message: msg });
    if (row.activeWorkflowId !== undefined) {
      if (row.idleCompactJobId !== undefined) {
        await ctx.db.patch("agentThreads", row._id, { idleCompactJobId: undefined });
      }
      return { userMessageId: saved.messageId, steered: true };
    }
    const turn = { threadId, userId, promptMessageId: saved.messageId, order: saved.message.order };
    const wf = internal.agent.workflow;
    const workflowId = await start(ctx, wf.processMessage, turn, {
      startAsync: true,
      onComplete: wf.finished,
      context: turn,
    });
    await ctx.db.patch("agentThreads", row._id, {
      activeWorkflowId: workflowId,
      activeOrder: saved.message.order,
      idleCompactJobId: undefined,
    });
    return { userMessageId: saved.messageId, steered: false };
  },
});

export const stopMessage = platformMutation({
  platforms: true,
  description: "Stop the active assistant reply and any pending steered messages in your chat.",
  args: userArgs,
  returns: v.boolean(),
  handler: async (ctx, { userId }) => {
    const row = await getUserThread(ctx, userId);
    if (!row) return false;
    const { threadId } = row;
    const paginationOpts = { cursor: null, numItems: 1 };
    const [latest] = (await convexAgent.listMessages(ctx, agent, { threadId, paginationOpts })).page;
    if (!latest) return false;

    const ordersToAbort = new Set<number>([latest.order]);
    if (row.activeOrder !== undefined) ordersToAbort.add(row.activeOrder);

    let aborted = false;
    for (const order of ordersToAbort) {
      if (await convexAgent.abortStream(ctx, agent, { threadId, order, reason: stopped })) aborted = true;
    }

    const stoppedThroughOrder = Math.max(row.stoppedThroughOrder ?? -1, latest.order, row.activeOrder ?? -1);
    const needsStopMarker = latest.status !== "pending" && latest.message?.role !== "assistant";

    if (aborted) {
      if (needsStopMarker && latest.order !== row.activeOrder) {
        const message = { role: "assistant" as const, content: stopped };
        const metadata = { status: "failed" as const, error: stopped };
        await convexAgent.saveMessage(ctx, agent, { threadId, order: latest.order, message, metadata });
      }
      await ctx.db.patch("agentThreads", row._id, { stoppedThroughOrder });
      return true;
    }

    if (!needsStopMarker) return false;
    const message = { role: "assistant" as const, content: stopped };
    const metadata = { status: "failed" as const, error: stopped };
    await convexAgent.saveMessage(ctx, agent, { threadId, order: latest.order, message, metadata });
    await ctx.db.patch("agentThreads", row._id, { stoppedThroughOrder });
    return true;
  },
});

export const getMessages = platformQuery({
  platforms: true,
  description: "Read a page of messages and sync streams in your persistent chat.",
  args: { ...userArgs, paginationOpts: paginationOptsValidator, streamArgs: convexAgent.vStreamArgs },
  returns: convexAgent.vStreamUIMessagesReturnValue,
  handler: async (ctx, args) => {
    const row = await getUserThread(ctx, args.userId);
    const { paginationOpts, streamArgs } = args;
    if (!row) {
      const streams = streamArgs && empty[streamArgs.kind];
      return { page: [], isDone: true, continueCursor: "", ...(streams && { streams }) };
    }
    const { threadId } = row;
    const messages = await convexAgent.listUIMessages(ctx, agent, { threadId, paginationOpts });
    for (const p of messages.page.flatMap((m) => m.parts)) {
      if (p.type !== "file" || !p.providerReference?.disposabl) continue;
      const fileId = p.providerReference.disposabl;
      p.url = (await ctx.runQuery(files.lib.fileInfo, { userId: args.userId, fileId })).url;
    }
    return { ...messages, streams: await convexAgent.syncStreams(ctx, agent, { threadId, streamArgs }) };
  },
});

export const getUsage = platformQuery({
  platforms: true,
  description: "Inspect token usage, prompt cache hits, and compaction status for your chat.",
  args: userArgs,
  returns: v.object({
    model: v.string(),
    contextWindow: v.number(),
    compactTokenLimit: v.number(),
    idleCompactTokenLimit: v.number(),
    idleCompactScheduled: v.boolean(),
    lastInputTokens: v.optional(v.number()),
    lastCachedInputTokens: v.optional(v.number()),
    lastOutputTokens: v.optional(v.number()),
    lastCostUsd: v.optional(v.number()),
    totalInputTokens: v.number(),
    totalCachedInputTokens: v.number(),
    totalOutputTokens: v.number(),
    totalCostUsd: v.number(),
    cacheHitRate: v.number(),
    lastCompactionInputTokens: v.optional(v.number()),
    lastCompactionCachedInputTokens: v.optional(v.number()),
    compactionCount: v.number(),
    hasSummary: v.boolean(),
    compactedThroughOrder: v.optional(v.number()),
  }),
  handler: async (ctx, { userId }) => {
    const row = await getUserThread(ctx, userId);
    const totalInputTokens = row?.totalInputTokens ?? 0;
    const totalCachedInputTokens = row?.totalCachedInputTokens ?? 0;
    return {
      model: MODEL_ID,
      contextWindow: MODEL_CONTEXT_WINDOW,
      compactTokenLimit: resolveCompactTokenLimit(row?.compactTokenLimit),
      idleCompactTokenLimit: resolveIdleCompactTokenLimit(row?.idleCompactTokenLimit),
      idleCompactScheduled: row?.idleCompactJobId !== undefined,
      lastInputTokens: row?.lastInputTokens,
      lastCachedInputTokens: row?.lastCachedInputTokens,
      lastOutputTokens: row?.lastOutputTokens,
      lastCostUsd: row?.lastCostUsd,
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens: row?.totalOutputTokens ?? 0,
      totalCostUsd: row?.totalCostUsd ?? 0,
      cacheHitRate: totalInputTokens > 0 ? totalCachedInputTokens / totalInputTokens : 0,
      lastCompactionInputTokens: row?.lastCompactionInputTokens,
      lastCompactionCachedInputTokens: row?.lastCompactionCachedInputTokens,
      compactionCount: row?.compactionCount ?? 0,
      hasSummary: row?.summary !== undefined,
      compactedThroughOrder: row?.compactedThroughOrder,
    };
  },
});

export const getThreadState = internalQuery({
  args: { threadId: v.string() },
  returns: v.union(schema.doc("agentThreads"), v.null()),
  handler: (ctx, { threadId }) =>
    ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique(),
});

export const recordUsage = internalMutation({
  args: {
    threadId: v.string(),
    inputTokens: v.optional(v.number()),
    cachedInputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    costUsd: v.optional(v.number()),
    isCompaction: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, { threadId, inputTokens, cachedInputTokens, outputTokens, costUsd, isCompaction }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!row) return null;
    await ctx.db.patch("agentThreads", row._id, {
      ...(!isCompaction && inputTokens !== undefined && { lastInputTokens: inputTokens }),
      ...(!isCompaction && cachedInputTokens !== undefined && { lastCachedInputTokens: cachedInputTokens }),
      ...(!isCompaction && outputTokens !== undefined && { lastOutputTokens: outputTokens }),
      ...(!isCompaction && costUsd !== undefined && { lastCostUsd: costUsd }),
      ...(isCompaction && inputTokens !== undefined && { lastCompactionInputTokens: inputTokens }),
      ...(isCompaction &&
        cachedInputTokens !== undefined && { lastCompactionCachedInputTokens: cachedInputTokens }),
      ...(inputTokens !== undefined && { totalInputTokens: (row.totalInputTokens ?? 0) + inputTokens }),
      ...(cachedInputTokens !== undefined && {
        totalCachedInputTokens: (row.totalCachedInputTokens ?? 0) + cachedInputTokens,
      }),
      ...(outputTokens !== undefined && { totalOutputTokens: (row.totalOutputTokens ?? 0) + outputTokens }),
      ...(costUsd !== undefined && { totalCostUsd: (row.totalCostUsd ?? 0) + costUsd }),
    });
    return null;
  },
});

export const saveCompaction = internalMutation({
  args: {
    threadId: v.string(),
    summary: v.string(),
    compactedThroughOrder: v.number(),
    upToOrder: v.number(),
    fromIdle: v.optional(v.boolean()),
  },
  returns: v.boolean(),
  handler: async (ctx, { threadId, summary, compactedThroughOrder, upToOrder, fromIdle }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!row) return false;
    if (fromIdle && row.activeWorkflowId !== undefined) return false;
    if (row.compactedThroughOrder !== undefined && compactedThroughOrder <= row.compactedThroughOrder) {
      if (fromIdle && row.idleCompactJobId !== undefined) {
        await ctx.db.patch("agentThreads", row._id, { idleCompactJobId: undefined });
      }
      return false;
    }
    await ctx.db.patch("agentThreads", row._id, {
      summary,
      compactedThroughOrder,
      compactedAtOrder: upToOrder,
      compactionCount: (row.compactionCount ?? 0) + 1,
      ...(fromIdle && { idleCompactJobId: undefined }),
    });
    return true;
  },
});

export const clearIdleCompaction = internalMutation({
  args: { threadId: v.string(), expectedOrder: v.number() },
  returns: v.null(),
  handler: async (ctx, { threadId, expectedOrder }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!row || row.idleCompactJobId === undefined) return null;
    if (row.activeWorkflowId === undefined && (row.compactedAtOrder ?? -1) <= expectedOrder) {
      await ctx.db.patch("agentThreads", row._id, { idleCompactJobId: undefined });
    }
    return null;
  },
});

export const advanceActiveOrder = internalMutation({
  args: { threadId: v.string(), activeOrder: v.number() },
  returns: v.null(),
  handler: async (ctx, { threadId, activeOrder }) => {
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!row) return null;
    if (row.activeOrder === undefined || activeOrder > row.activeOrder) {
      await ctx.db.patch("agentThreads", row._id, { activeOrder });
    }
    return null;
  },
});

export const setCompactTokenLimit = internalMutation({
  args: {
    userId: v.id("users"),
    compactTokenLimit: v.optional(v.number()),
    idleCompactTokenLimit: v.optional(v.number()),
    idleCompactDelayMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, compactTokenLimit, idleCompactTokenLimit, idleCompactDelayMs }) => {
    const row = await getOrCreateUserThread(ctx, userId);
    await ctx.db.patch("agentThreads", row._id, {
      compactTokenLimit,
      idleCompactTokenLimit,
      idleCompactDelayMs,
    });
    return null;
  },
});

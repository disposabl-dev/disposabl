import * as convexAgent from "@convex-dev/agent";
import { start } from "@convex-dev/workflow";
import { internalMutation as platformMutation, internalQuery as platformQuery } from "@disposabl/kit/server/lib/functions";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx, type QueryCtx } from "../_generated/server";
import { ensure } from "../lib/core";
import schema from "../schema";
import { MODEL_CONTEXT_WINDOW, MODEL_ID } from "./config";

export { MODEL_CONTEXT_WINDOW, MODEL_ID };
const { agent, files } = components, userArgs = { userId: v.id("users") };
const fileArg = v.object({ fileId: v.string(), storageId: v.optional(v.string()), filename: v.optional(v.string()) });
const SUPPORTED_TYPE = /^(image\/(png|jpeg|webp|gif)|application\/pdf|audio\/(mpeg|mp3|wav)|text\/.+)$/;
const EMPTY_STREAMS = { list: { kind: "list" as const, messages: [] }, deltas: { kind: "deltas" as const, deltas: [] } };
export const stopped = "Stopped by user";

export const checkBudget = (size: number, total: number) => (ensure(size <= 100 * 1024 * 1024, "Each attachment must be 100 MB or smaller."), ensure(total + size <= 500 * 1024 * 1024, "Attachments exceed the 500 MB limit."), total + size);
const getUserThread = (ctx: QueryCtx, userId: Id<"users">) => ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
const getOrCreateThread = async (ctx: MutationCtx, userId: Id<"users">) => (await getUserThread(ctx, userId)) ?? (await ctx.db.get("agentThreads", await ctx.db.insert("agentThreads", { userId, threadId: await convexAgent.createThread(ctx, agent, { userId }) })))!;

export const sendMessage = platformMutation({
  platforms: true, description: "Send text or uploaded files in your persistent chat. Messages sent while the agent is replying steer the active run.",
  args: { ...userArgs, message: v.optional(v.string()), attachments: v.optional(v.array(fileArg)) }, returns: v.object({ userMessageId: v.string(), steered: v.boolean() }),
  handler: async (ctx, { userId, message, attachments = [] }) => {
    ensure(message?.trim() || attachments.length, "Message cannot be empty.");
    const parts = [];
    let total = 0;
    for (const { fileId, storageId, filename } of attachments) {
      if (storageId !== undefined) await ctx.runMutation(files.lib.getFile, { userId, fileId, storageId });
      const { contentType, size } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
      ensure(SUPPORTED_TYPE.test(contentType), `Unsupported attachment type: ${contentType}.`);
      if (size !== undefined) total = checkBudget(size, total);
      parts.push({ type: "file" as const, mediaType: contentType, filename, data: { type: "reference" as const, reference: { disposabl: fileId } } });
    }
    const row = await getOrCreateThread(ctx, userId);
    if (row.idleCompactJobId) await ctx.scheduler.cancel(row.idleCompactJobId).catch(() => {});
    const content = message?.trim() ? [{ type: "text" as const, text: message }, ...parts] : parts;
    const saved = await convexAgent.saveMessage(ctx, agent, { threadId: row.threadId, userId, message: { role: "user", content } });
    await ctx.db.insert("benchmarkEvents", { ts: Date.now(), category: "agent", event: "prompt_sent", userId, threadId: row.threadId, data: { userMessageId: saved.messageId, order: saved.message.order, steered: row.activeWorkflowId !== undefined, messageLength: message?.length ?? 0 } });
    if (row.activeWorkflowId !== undefined) { if (row.idleCompactJobId) await ctx.db.patch("agentThreads", row._id, { idleCompactJobId: undefined }); return { userMessageId: saved.messageId, steered: true }; }
    const turn = { userId, promptMessageId: saved.messageId, order: saved.message.order };
    const workflowId = await start(ctx, internal.agent.workflow.processMessage, turn, { startAsync: true, onComplete: internal.agent.workflow.finished, context: turn });
    await ctx.db.patch("agentThreads", row._id, { activeWorkflowId: workflowId, activeOrder: saved.message.order, idleCompactJobId: undefined });
    return { userMessageId: saved.messageId, steered: false };
  },
});

export const stopMessage = platformMutation({
  platforms: true, description: "Stop the active assistant reply and any pending steered messages in your chat.", args: userArgs, returns: v.boolean(),
  handler: async (ctx, { userId }) => {
    const row = await getUserThread(ctx, userId), [latest] = row ? (await convexAgent.listMessages(ctx, agent, { threadId: row.threadId, paginationOpts: { cursor: null, numItems: 1 } })).page : [];
    if (!row || !latest) return false;
    let aborted = false;
    for (const order of new Set([latest.order, ...(row.activeOrder !== undefined ? [row.activeOrder] : [])])) if (await convexAgent.abortStream(ctx, agent, { threadId: row.threadId, order, reason: stopped })) aborted = true;
    const needsMarker = latest.status !== "pending" && latest.message?.role !== "assistant";
    if (!aborted && !needsMarker) return false;
    if (needsMarker && (!aborted || latest.order !== row.activeOrder)) await convexAgent.saveMessage(ctx, agent, { threadId: row.threadId, order: latest.order, message: { role: "assistant", content: stopped }, metadata: { status: "failed", error: stopped } });
    await ctx.db.patch("agentThreads", row._id, { stoppedThroughOrder: Math.max(row.stoppedThroughOrder ?? -1, latest.order, row.activeOrder ?? -1) });
    return true;
  },
});

export const getMessages = platformQuery({
  platforms: true, description: "Read a page of messages and sync streams in your persistent chat.",
  args: { ...userArgs, paginationOpts: paginationOptsValidator, streamArgs: convexAgent.vStreamArgs }, returns: convexAgent.vStreamUIMessagesReturnValue,
  handler: async (ctx, { userId, paginationOpts, streamArgs }) => {
    const row = await getUserThread(ctx, userId);
    if (!row) return { page: [], isDone: true, continueCursor: "", ...(streamArgs && { streams: EMPTY_STREAMS[streamArgs.kind] }) };
    const messages = await convexAgent.listUIMessages(ctx, agent, { threadId: row.threadId, paginationOpts });
    for (const p of messages.page.flatMap((m) => m.parts)) if (p.type === "file" && p.providerReference?.disposabl) p.url = (await ctx.runQuery(files.lib.fileInfo, { userId, fileId: p.providerReference.disposabl })).url;
    return { ...messages, streams: await convexAgent.syncStreams(ctx, agent, { threadId: row.threadId, streamArgs }) };
  },
});

export const getUsage = platformQuery({
  platforms: true, description: "Inspect token usage, prompt cache hits, and gateway cost for your chat.", args: userArgs,
  returns: v.object({ model: v.string(), contextWindow: v.number(), lastInputTokens: v.optional(v.number()), lastCachedInputTokens: v.optional(v.number()), lastOutputTokens: v.optional(v.number()), lastCostUsd: v.optional(v.number()), totalInputTokens: v.number(), totalCachedInputTokens: v.number(), totalOutputTokens: v.number(), totalCostUsd: v.number(), cacheHitRate: v.number() }),
  handler: async (ctx, { userId }) => {
    const r = await getUserThread(ctx, userId), totalInputTokens = r?.totalInputTokens ?? 0, totalCachedInputTokens = r?.totalCachedInputTokens ?? 0;
    return { model: MODEL_ID, contextWindow: MODEL_CONTEXT_WINDOW, lastInputTokens: r?.lastInputTokens, lastCachedInputTokens: r?.lastCachedInputTokens, lastOutputTokens: r?.lastOutputTokens, lastCostUsd: r?.lastCostUsd, totalInputTokens, totalCachedInputTokens, totalOutputTokens: r?.totalOutputTokens ?? 0, totalCostUsd: r?.totalCostUsd ?? 0, cacheHitRate: totalInputTokens > 0 ? totalCachedInputTokens / totalInputTokens : 0 };
  },
});

export const getThreadState = internalQuery({ args: userArgs, returns: v.union(schema.doc("agentThreads"), v.null()), handler: (ctx, { userId }) => getUserThread(ctx, userId) });
export const recordUsage = internalMutation({
  args: { ...userArgs, inputTokens: v.optional(v.number()), cachedInputTokens: v.optional(v.number()), outputTokens: v.optional(v.number()), costUsd: v.optional(v.number()) }, returns: v.null(),
  handler: async (ctx, { userId, inputTokens, cachedInputTokens, outputTokens, costUsd }) => {
    const r = await getUserThread(ctx, userId);
    if (r) await ctx.db.patch("agentThreads", r._id, { ...(inputTokens !== undefined && { lastInputTokens: inputTokens, totalInputTokens: (r.totalInputTokens ?? 0) + inputTokens }), ...(cachedInputTokens !== undefined && { lastCachedInputTokens: cachedInputTokens, totalCachedInputTokens: (r.totalCachedInputTokens ?? 0) + cachedInputTokens }), ...(outputTokens !== undefined && { lastOutputTokens: outputTokens, totalOutputTokens: (r.totalOutputTokens ?? 0) + outputTokens }), ...(costUsd !== undefined && { lastCostUsd: costUsd, totalCostUsd: (r.totalCostUsd ?? 0) + costUsd }) });
    return null;
  },
});
export const advanceActiveOrder = internalMutation({
  args: { ...userArgs, activeOrder: v.number() }, returns: v.null(),
  handler: async (ctx, { userId, activeOrder }) => { const r = await getUserThread(ctx, userId); if (r && (r.activeOrder === undefined || activeOrder > r.activeOrder)) await ctx.db.patch("agentThreads", r._id, { activeOrder }); return null; },
});
export const resetThread = internalMutation({
  args: userArgs, returns: v.boolean(),
  handler: async (ctx, { userId }) => { const r = await getUserThread(ctx, userId); if (!r) return false; await ctx.db.delete("agentThreads", r._id); return true; },
});

import * as convexAgent from "@convex-dev/agent";
import { cancel, start, type WorkflowId } from "@convex-dev/workflow";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { internalMutation, internalQuery, platform } from "../functions";
import { ensure } from "../lib/core";
import { agentThread } from "../machines";
import schema from "../schema";
import { MODEL_CONTEXT_WINDOW, MODEL_ID } from "./config";

export { MODEL_CONTEXT_WINDOW, MODEL_ID };
const { agent, files } = components,
  userArgs = { userId: v.id("users") };
const fileArg = v.object({ fileId: v.string(), storageId: v.optional(v.string()), filename: v.optional(v.string()) });
const SUPPORTED_TYPE = /^(image\/(png|jpeg|webp|gif)|application\/pdf|audio\/(mpeg|mp3|wav)|text\/.+)$/;
const EMPTY_STREAMS = { list: { kind: "list" as const, messages: [] }, deltas: { kind: "deltas" as const, deltas: [] } };
export const stopped = "Stopped by user";

export const checkBudget = (size: number, total: number) => (
  ensure(size <= 100 * 1024 * 1024, "Each attachment must be 100 MB or smaller."),
  ensure(total + size <= 500 * 1024 * 1024, "Attachments exceed the 500 MB limit."),
  total + size
);

export const getUserThread = (ctx: Pick<QueryCtx, "db">, userId: Id<"users">) =>
  ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();

export const sendMessage = platform.internalMutation({
  platforms: true,
  description: "Send text or uploaded files in your persistent chat. Messages sent while the agent is replying steer the active run.",
  args: { ...userArgs, message: v.optional(v.string()), attachments: v.optional(v.array(fileArg)) },
  returns: v.object({ userMessageId: v.string(), steered: v.boolean() }),
  handler: async (ctx, { userId, message, attachments = [] }) => {
    ensure(message?.trim() || attachments.length, "Message cannot be empty.");
    const resolved = await Promise.all(
      attachments.map(async ({ fileId, storageId, filename }) => {
        if (storageId !== undefined) await ctx.runMutation(files.lib.getFile, { userId, fileId, storageId });
        const { contentType, size } = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
        ensure(SUPPORTED_TYPE.test(contentType), `Unsupported attachment type: ${contentType}.`);
        return { fileId, filename, contentType, size };
      }),
    );
    let total = 0;
    const parts = resolved.map(({ fileId, filename, contentType, size }) => {
      if (size !== undefined) total = checkBudget(size, total);
      return { type: "file" as const, mediaType: contentType, filename, data: { type: "reference" as const, reference: { disposabl: fileId } } };
    });
    let row = await getUserThread(ctx, userId);
    if (!row) {
      const threadId = await convexAgent.createThread(ctx, agent, { userId });
      const created = await agentThread.create(
        ctx,
        {
          userId,
          threadId,
          lastInputTokens: 0,
          lastCachedInputTokens: 0,
          lastOutputTokens: 0,
          lastCostUsd: 0,
          totalInputTokens: 0,
          totalCachedInputTokens: 0,
          totalOutputTokens: 0,
          totalCostUsd: 0,
        },
        { type: "CREATE" },
      );
      row = (await ctx.db.get("agentThreads", created.id))!;
    }
    const content = message?.trim() ? [{ type: "text" as const, text: message }, ...parts] : parts;
    const saved = await convexAgent.saveMessage(ctx, agent, { threadId: row.threadId, userId, message: { role: "user", content } });
    await ctx.db.patch("agentThreads", row._id, { lastUserOrder: saved.message.order });
    const steered = row.state.kind !== "idle";
    await ctx.db.insert("benchmarkEvents", {
      ts: Date.now(),
      category: "agent",
      event: "prompt_sent",
      userId,
      threadId: row.threadId,
      data: { userMessageId: saved.messageId, order: saved.message.order, steered, messageLength: message?.length ?? 0 },
    });
    if (steered) return { userMessageId: saved.messageId, steered: true };
    const turn = { userId, promptMessageId: saved.messageId, order: saved.message.order };
    const workflowId = await start(ctx, internal.agent.workflow.processMessage, turn, {
      startAsync: true,
      onComplete: internal.agent.workflow.finished,
      context: turn,
    });
    await agentThread.send(ctx, row._id, {
      type: "START_TURN",
      workflowId,
      activeOrder: saved.message.order,
    });
    return { userMessageId: saved.messageId, steered: false };
  },
});

export const stopMessage = platform.internalMutation({
  platforms: true,
  description: "Stop the active assistant reply and any pending steered messages in your chat.",
  args: userArgs,
  returns: v.boolean(),
  handler: async (ctx, { userId }) => {
    const row = await getUserThread(ctx, userId);
    const [latest] = row ? (await convexAgent.listMessages(ctx, agent, { threadId: row.threadId, paginationOpts: { cursor: null, numItems: 1 } })).page : [];
    if (!row || !latest) return false;
    const activeOrder = row.state.kind !== "idle" ? row.state.activeOrder : undefined;
    let aborted = false;
    for (const order of new Set([latest.order, ...(activeOrder !== undefined ? [activeOrder] : [])])) {
      if (await convexAgent.abortStream(ctx, agent, { threadId: row.threadId, order, reason: stopped })) aborted = true;
    }
    const needsMarker = latest.status !== "pending" && latest.message?.role !== "assistant";
    if (!aborted && !needsMarker) return false;
    if (needsMarker && (!aborted || latest.order !== activeOrder)) {
      await convexAgent.saveMessage(ctx, agent, {
        threadId: row.threadId,
        order: latest.order,
        message: { role: "assistant", content: stopped },
        metadata: { status: "failed", error: stopped },
      });
    }
    const workflowId = row.state.kind !== "idle" ? row.state.workflowId : undefined;
    await agentThread.send(ctx, row._id, {
      type: "REQUEST_STOP",
      stoppedThroughOrder: Math.max(latest.order, activeOrder ?? -1),
    });
    if (workflowId) await cancel(ctx, components.workflow, workflowId as WorkflowId).catch(() => {});
    return true;
  },
});

export const getMessages = platform.internalQuery({
  platforms: true,
  description: "Read a page of messages and sync streams in your persistent chat.",
  args: { ...userArgs, paginationOpts: paginationOptsValidator, streamArgs: convexAgent.vStreamArgs },
  returns: convexAgent.vStreamUIMessagesReturnValue,
  handler: async (ctx, { userId, paginationOpts, streamArgs }) => {
    const row = await getUserThread(ctx, userId);
    if (!row) return { page: [], isDone: true, continueCursor: "", ...(streamArgs && { streams: EMPTY_STREAMS[streamArgs.kind] }) };
    const messages = await convexAgent.listUIMessages(ctx, agent, { threadId: row.threadId, paginationOpts });
    const fileParts = messages.page.flatMap((m) => m.parts).filter((p) => p.type === "file" && p.providerReference?.disposabl);
    await Promise.all(
      fileParts.map(async (p) => {
        if (p.type !== "file" || !p.providerReference?.disposabl) return;
        p.url = (await ctx.runQuery(files.lib.fileInfo, { userId, fileId: p.providerReference.disposabl })).url;
      }),
    );
    return { ...messages, streams: await convexAgent.syncStreams(ctx, agent, { threadId: row.threadId, streamArgs }) };
  },
});

export const getUsage = platform.internalQuery({
  platforms: true,
  description: "Inspect token usage, prompt cache hits, and gateway cost for your chat.",
  args: userArgs,
  returns: v.object({
    model: v.string(),
    contextWindow: v.number(),
    lastInputTokens: v.optional(v.number()),
    lastCachedInputTokens: v.optional(v.number()),
    lastOutputTokens: v.optional(v.number()),
    lastCostUsd: v.optional(v.number()),
    totalInputTokens: v.number(),
    totalCachedInputTokens: v.number(),
    totalOutputTokens: v.number(),
    totalCostUsd: v.number(),
    cacheHitRate: v.number(),
  }),
  handler: async (ctx, { userId }) => {
    const r = await getUserThread(ctx, userId),
      totalInputTokens = r?.totalInputTokens ?? 0,
      totalCachedInputTokens = r?.totalCachedInputTokens ?? 0;
    return {
      model: MODEL_ID,
      contextWindow: MODEL_CONTEXT_WINDOW,
      lastInputTokens: r?.lastInputTokens,
      lastCachedInputTokens: r?.lastCachedInputTokens,
      lastOutputTokens: r?.lastOutputTokens,
      lastCostUsd: r?.lastCostUsd,
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens: r?.totalOutputTokens ?? 0,
      totalCostUsd: r?.totalCostUsd ?? 0,
      cacheHitRate: totalInputTokens > 0 ? totalCachedInputTokens / totalInputTokens : 0,
    };
  },
});

export const getThreadState = internalQuery({
  args: userArgs,
  returns: v.union(schema.doc("agentThreads"), v.null()),
  handler: (ctx, { userId }) => getUserThread(ctx, userId),
});

export const recordUsage = internalMutation({
  args: {
    ...userArgs,
    inputTokens: v.optional(v.number()),
    cachedInputTokens: v.optional(v.number()),
    outputTokens: v.optional(v.number()),
    costUsd: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, inputTokens, cachedInputTokens, outputTokens, costUsd }) => {
    const r = await getUserThread(ctx, userId);
    if (r) {
      await ctx.db.patch("agentThreads", r._id, {
        ...(inputTokens !== undefined && { lastInputTokens: inputTokens, totalInputTokens: r.totalInputTokens + inputTokens }),
        ...(cachedInputTokens !== undefined && { lastCachedInputTokens: cachedInputTokens, totalCachedInputTokens: r.totalCachedInputTokens + cachedInputTokens }),
        ...(outputTokens !== undefined && { lastOutputTokens: outputTokens, totalOutputTokens: r.totalOutputTokens + outputTokens }),
        ...(costUsd !== undefined && { lastCostUsd: costUsd, totalCostUsd: r.totalCostUsd + costUsd }),
      });
    }
    return null;
  },
});

export const advanceActiveOrder = internalMutation({
  args: { ...userArgs, activeOrder: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, activeOrder }) => {
    const r = await getUserThread(ctx, userId);
    if (r) {
      await agentThread.trySend(ctx, r._id, { type: "ADVANCE_ORDER", activeOrder });
    }
    return null;
  },
});

export const resetThread = internalMutation({
  args: userArgs,
  returns: v.boolean(),
  handler: async (ctx, { userId }) => {
    const r = await getUserThread(ctx, userId);
    if (!r) return false;
    await agentThread.purge(ctx, r._id, { force: true });
    return true;
  },
});

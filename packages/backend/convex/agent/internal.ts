import * as convexAgent from "@convex-dev/agent";
import { start } from "@convex-dev/workflow";
import { internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { QueryCtx } from "../_generated/server";
import { ensure } from "../lib/errors";

const { agent, files } = components;
const threadArgs = { userId: v.id("users"), threadId: v.optional(v.string()) };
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
export const stopped = "Stopped by user";

export function checkBudget(size: number, total: number) {
  ensure(size <= 100 * 1024 * 1024, "Each attachment must be 100 MB or smaller.");
  ensure(total + size <= 500 * 1024 * 1024, "Attachments exceed the 500 MB limit.");
  return total + size;
}

async function ownedThread(ctx: QueryCtx, { userId, threadId }: { userId: string; threadId?: string }) {
  if (threadId === undefined) return;
  ensure((await ctx.runQuery(agent.threads.getThread, { threadId }))?.userId === userId, "Thread not found.");
  return threadId;
}

export const sendMessage = internalMutation({
  platforms: true,
  description: "Send text or uploaded files in your thread. Omit threadId to start a new thread.",
  args: { ...threadArgs, message: v.optional(v.string()), attachments: v.optional(v.array(fileArg)) },
  returns: v.object({ threadId: v.string(), userMessageId: v.string() }),
  handler: async (ctx, args) => {
    const { userId, message, attachments = [] } = args;
    ensure(message?.trim() || attachments.length, "Message cannot be empty.");
    const existing = await ownedThread(ctx, args);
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
    const threadId = existing ?? (await convexAgent.createThread(ctx, agent, { userId }));
    const content = message?.trim() ? [{ type: "text" as const, text: message }, ...parts] : parts;
    const msg = { role: "user" as const, content };
    const saved = await convexAgent.saveMessage(ctx, agent, { threadId, userId, message: msg });
    const turn = { threadId, userId, promptMessageId: saved.messageId, order: saved.message.order };
    const wf = internal.agent.workflow;
    await start(ctx, wf.processMessage, turn, { startAsync: true, onComplete: wf.finished, context: turn });
    return { threadId, userMessageId: saved.messageId };
  },
});

export const stopMessage = internalMutation({
  platforms: true,
  description: "Stop the latest pending assistant reply in your thread.",
  args: threadArgs,
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const threadId = await ownedThread(ctx, args);
    if (!threadId) return false;
    const paginationOpts = { cursor: null, numItems: 1 };
    const [latest] = (await convexAgent.listMessages(ctx, agent, { threadId, paginationOpts })).page;
    if (!latest) return false;
    const { order } = latest;
    if (await convexAgent.abortStream(ctx, agent, { threadId, order, reason: stopped })) return true;
    if (latest.status === "pending" || latest.message?.role === "assistant") return false;
    const message = { role: "assistant" as const, content: stopped };
    const metadata = { status: "failed" as const, error: stopped };
    await convexAgent.saveMessage(ctx, agent, { threadId, order, message, metadata });
    return true;
  },
});

export const getMessages = internalQuery({
  platforms: true,
  description: "Read a page of messages and sync streams in your thread.",
  args: { ...threadArgs, paginationOpts: paginationOptsValidator, streamArgs: convexAgent.vStreamArgs },
  returns: convexAgent.vStreamUIMessagesReturnValue,
  handler: async (ctx, args) => {
    const threadId = await ownedThread(ctx, args);
    const { paginationOpts, streamArgs } = args;
    if (!threadId) {
      const streams = streamArgs && empty[streamArgs.kind];
      return { page: [], isDone: true, continueCursor: "", ...(streams && { streams }) };
    }
    const messages = await convexAgent.listUIMessages(ctx, agent, { threadId, paginationOpts });
    for (const p of messages.page.flatMap((m) => m.parts)) {
      if (p.type !== "file" || !p.providerReference?.disposabl) continue;
      const fileId = p.providerReference.disposabl;
      p.url = (await ctx.runQuery(files.lib.fileInfo, { userId: args.userId, fileId })).url;
    }
    return { ...messages, streams: await convexAgent.syncStreams(ctx, agent, { threadId, streamArgs }) };
  },
});

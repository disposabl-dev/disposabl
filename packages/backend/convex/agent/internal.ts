import {
  abortStream,
  createThread,
  listMessages,
  listStreams,
  listUIMessages,
  saveMessage,
  syncStreams,
  vStreamArgs,
  vStreamUIMessagesReturnValue,
} from "@convex-dev/agent";
import { start } from "@convex-dev/workflow";
import { internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { paginationOptsValidator } from "convex/server";
import { v, type Infer, type ObjectType } from "convex/values";
import { components, internal } from "../_generated/api";
import type { QueryCtx } from "../_generated/server";
import { ensure } from "../lib/errors";
import { attachment, fileParts, resolveFiles } from "./attachments";
import { stopped } from "./workflow";

const { agent } = components;
const threadArgs = { userId: v.id("users"), threadId: v.optional(v.string()) };

async function ownedThread(ctx: QueryCtx, { userId, threadId }: ObjectType<typeof threadArgs>) {
  if (threadId === undefined) return;
  const thread = await ctx.runQuery(agent.threads.getThread, { threadId });
  ensure(thread?.userId === userId, "Thread not found.");
  return threadId;
}

export const sendMessage = internalMutation({
  platforms: true,
  description: "Send text or uploaded files in your thread. Omit threadId to start a new thread.",
  args: { ...threadArgs, message: v.optional(v.string()), attachments: v.optional(v.array(attachment)) },
  returns: v.object({ threadId: v.string(), userMessageId: v.string() }),
  handler: async (ctx, args): Promise<{ threadId: string; userMessageId: string }> => {
    const { userId, message, attachments = [] } = args;
    ensure(message?.trim() || attachments.length, "Message cannot be empty.");
    const existing = await ownedThread(ctx, args);
    const files = await fileParts(ctx, userId, attachments);
    const threadId = existing ?? (await createThread(ctx, agent, { userId }));
    const content = message?.trim() ? [{ type: "text" as const, text: message }, ...files] : files;
    const { messageId: promptMessageId, message: prompt } = await saveMessage(ctx, agent, {
      threadId,
      userId,
      message: { role: "user", content },
    });
    await start(
      ctx,
      internal.agent.workflow.processMessage,
      {
        threadId,
        userId,
        promptMessageId,
      },
      {
        startAsync: true,
        onComplete: internal.agent.workflow.finished,
        context: { threadId, order: prompt.order, promptMessageId },
      },
    );
    return { threadId, userMessageId: promptMessageId };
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
    const { page } = await listMessages(ctx, agent, {
      threadId,
      paginationOpts: { cursor: null, numItems: 1 },
    });
    const [latest] = page;
    if (!latest) return false;
    if (await abortStream(ctx, agent, { threadId, order: latest.order, reason: stopped })) {
      return true;
    }
    const streams = await listStreams(ctx, agent, { threadId });
    if (latest.status === "pending") {
      if (streams.some((s) => s.order === latest.order && s.status === "aborted")) return false;
      await ctx.runMutation(agent.messages.finalizeMessage, {
        messageId: latest._id,
        result: { status: "failed", error: stopped },
      });
      return true;
    }
    if (latest.message?.role === "user" || latest.message?.role === "tool") {
      await ctx.runMutation(agent.messages.addMessages, {
        threadId,
        order: latest.order,
        messages: [{ message: { role: "assistant", content: stopped }, status: "failed", error: stopped }],
      });
      return true;
    }
    const active = streams.find((s) => s.status === "streaming");
    if (active) {
      return await abortStream(ctx, agent, { streamId: active.streamId, reason: stopped });
    }
    return false;
  },
});

export const getMessages = internalQuery({
  platforms: true,
  description: "Read a page of messages and sync streams in your thread.",
  args: { ...threadArgs, paginationOpts: paginationOptsValidator, streamArgs: vStreamArgs },
  returns: vStreamUIMessagesReturnValue,
  handler: async (ctx, args): Promise<Infer<typeof vStreamUIMessagesReturnValue>> => {
    const threadId = await ownedThread(ctx, args);
    const { paginationOpts, streamArgs } = args;
    if (!threadId) {
      const empty = { page: [], isDone: true, continueCursor: "" };
      if (streamArgs?.kind === "list") return { ...empty, streams: { kind: "list", messages: [] } };
      if (streamArgs?.kind === "deltas") return { ...empty, streams: { kind: "deltas", deltas: [] } };
      return empty;
    }
    const messages = await listUIMessages(ctx, agent, { threadId, paginationOpts });
    await resolveFiles(ctx, args.userId, messages.page);
    const streams = await syncStreams(ctx, agent, { threadId, streamArgs });
    return { ...messages, streams };
  },
});

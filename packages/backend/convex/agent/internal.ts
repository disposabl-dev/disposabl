import {
  createThread,
  listMessages,
  listUIMessages,
  syncStreams,
  vStreamArgs,
  vStreamUIMessagesReturnValue,
} from "@convex-dev/agent";
import { internalMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { paginationOptsValidator } from "convex/server";
import { v, type Infer, type ObjectType } from "convex/values";
import { components, internal } from "../_generated/api";
import type { QueryCtx } from "../_generated/server";
import { ensure } from "../lib/errors";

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
  description: "Send a message in your thread, or start a new thread if threadId is omitted.",
  args: { ...threadArgs, message: v.string() },
  returns: v.object({ threadId: v.string(), userMessageId: v.string(), assistantMessageId: v.string() }),
  handler: async (ctx, args) => {
    ensure(args.message.trim(), "Message cannot be empty.");
    const threadId =
      (await ownedThread(ctx, args)) ?? (await createThread(ctx, agent, { userId: args.userId }));
    const { messages } = await ctx.runMutation(agent.messages.addMessages, {
      threadId,
      messages: [
        { message: { role: "user", content: args.message } },
        { message: { role: "assistant", content: "" }, status: "pending" },
      ],
      createStream: { format: "UIMessageChunk" },
    });
    const [user, assistant] = messages;
    await ctx.scheduler.runAfter(0, internal.agent.internal.processMessage, { messageId: assistant._id });
    return { threadId, userMessageId: user._id, assistantMessageId: assistant._id };
  },
});

export const processMessage = internalMutation({
  args: { messageId: v.string() },
  returns: v.null(),
  handler: async (ctx, { messageId }) => {
    const [reply] = await ctx.runQuery(agent.messages.getMessagesByIds, { messageIds: [messageId] });
    if (reply?.status !== "pending" || reply.message?.role !== "assistant") return null;

    // updateMessage can't change a pending reply's status. Finalize the reply and its stream together.
    await ctx.runMutation(agent.messages.updateMessage, {
      messageId,
      patch: { message: { role: "assistant", content: "Done" } },
    });
    await ctx.runMutation(agent.messages.finalizeMessage, { messageId, result: { status: "success" } });
    return null;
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
      statuses: ["pending"],
      paginationOpts: { cursor: null, numItems: 1 },
    });
    const [reply] = page;
    if (reply?.message?.role !== "assistant") return false;
    await ctx.runMutation(agent.messages.finalizeMessage, {
      messageId: reply._id,
      result: { status: "failed", error: "Stopped by user" },
    });
    return true;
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
    const streams = await syncStreams(ctx, agent, { threadId, streamArgs });
    return { ...messages, streams };
  },
});

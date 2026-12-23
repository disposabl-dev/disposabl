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
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api.js";
import { mutation, query, type QueryCtx } from "./_generated/server.js";

const DEFAULT_PAGINATION = { cursor: null, numItems: 50 };
const PENDING_TEXT = "Pending...";
const STOPPED_TEXT = "Stopped by user";
const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

const getMessagesReturnValue = v.object({
  ...vStreamUIMessagesReturnValue.fields,
  threadId: v.union(v.string(), v.null()),
});

async function resolveThread(
  ctx: Pick<QueryCtx, "runQuery">,
  userId: string,
  threadId?: string,
) {
  if (threadId !== undefined) {
    const thread = await ctx.runQuery(components.agent.threads.getThread, { threadId });
    return thread && thread.userId === userId ? thread : null;
  }
  const latest = await ctx.runQuery(components.agent.threads.listThreadsByUserId, {
    userId,
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  return latest.page[0] ?? null;
}

export const getMessages = query({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs,
  },
  returns: getMessagesReturnValue,
  handler: async (ctx, { userId, threadId, paginationOpts, streamArgs }) => {
    const emptyStreams = streamArgs ? EMPTY_STREAMS[streamArgs.kind] : EMPTY_STREAMS.deltas;
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) {
      return {
        threadId: null,
        page: [],
        isDone: true,
        continueCursor: "",
        streams: emptyStreams,
      };
    }

    const [messages, streams] = await Promise.all([
      listUIMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: paginationOpts ?? DEFAULT_PAGINATION,
      }),
      streamArgs
        ? syncStreams(ctx, components.agent, { threadId: thread._id, streamArgs })
        : listStreams(ctx, components.agent, {
            threadId: thread._id,
            includeStatuses: ["streaming"],
          }).then(async (active) => ({
            kind: "deltas" as const,
            deltas: active.length
              ? await ctx.runQuery(components.agent.streams.listDeltas, {
                  threadId: thread._id,
                  cursors: active.map((s) => ({ streamId: s.streamId, cursor: 0 })),
                })
              : [],
          })),
    ]);

    return {
      threadId: thread._id,
      ...messages,
      streams,
    };
  },
});

export const sendMessage = mutation({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    message: v.string(),
  },
  returns: v.object({
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
  }),
  handler: async (ctx, { userId, threadId, message }) => {
    const text = message.trim();
    if (!text) throw new ConvexError("Message cannot be empty.");

    const existing = await resolveThread(ctx, userId, threadId);
    if (threadId !== undefined && !existing) throw new ConvexError("Thread not found.");

    const resolvedThreadId =
      existing?._id ?? (await createThread(ctx, components.agent, { userId }));

    const savedUser = await saveMessage(ctx, components.agent, {
      threadId: resolvedThreadId,
      userId,
      message: { role: "user", content: text },
    });

    const savedAssistant = await saveMessage(ctx, components.agent, {
      threadId: resolvedThreadId,
      userId,
      order: savedUser.message.order,
      message: { role: "assistant", content: PENDING_TEXT },
      metadata: { status: "pending" },
    });

    return {
      threadId: resolvedThreadId,
      userMessageId: savedUser.messageId,
      assistantMessageId: savedAssistant.messageId,
    };
  },
});

export const stopMessage = mutation({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, threadId }) => {
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) return false;

    const [[latest], activeStreams] = await Promise.all([
      listMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: { cursor: null, numItems: 1 },
      }).then((res) => res.page),
      listStreams(ctx, components.agent, {
        threadId: thread._id,
        includeStatuses: ["streaming"],
      }),
    ]);

    let stopped = false;
    for (const stream of activeStreams) {
      if (await abortStream(ctx, components.agent, { streamId: stream.streamId, reason: STOPPED_TEXT })) {
        stopped = true;
      }
    }

    if (latest?.status === "pending") {
      await ctx.runMutation(components.agent.messages.updateMessage, {
        messageId: latest._id,
        patch: {
          status: "failed",
          error: STOPPED_TEXT,
          message: { role: "assistant", content: STOPPED_TEXT },
        },
      });
      stopped = true;
    }

    return stopped;
  },
});

import {
  listStreams,
  listUIMessages,
  syncStreams,
  vStreamArgs,
  vStreamUIMessagesReturnValue,
} from "@convex-dev/agent";
import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components } from "./_generated/api.js";
import { mutation, query } from "./_generated/server.js";

const DEFAULT_PAGINATION = { cursor: null, numItems: 50 };
const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

const getMessagesReturnValue = v.object({
  ...vStreamUIMessagesReturnValue.fields,
  threadId: v.union(v.string(), v.null()),
});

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
    let resolvedThreadId: string | null;
    if (threadId !== undefined) {
      const thread = await ctx.runQuery(components.agent.threads.getThread, { threadId });
      resolvedThreadId = thread && thread.userId === userId ? thread._id : null;
    } else {
      const latest = await ctx.runQuery(components.agent.threads.listThreadsByUserId, {
        userId,
        order: "desc",
        paginationOpts: { cursor: null, numItems: 1 },
      });
      resolvedThreadId = latest.page[0]?._id ?? null;
    }
    if (!resolvedThreadId) {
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
        threadId: resolvedThreadId,
        paginationOpts: paginationOpts ?? DEFAULT_PAGINATION,
      }),
      streamArgs
        ? syncStreams(ctx, components.agent, { threadId: resolvedThreadId, streamArgs })
        : listStreams(ctx, components.agent, {
            threadId: resolvedThreadId,
            includeStatuses: ["streaming"],
          }).then(async (active) => ({
            kind: "deltas" as const,
            deltas: active.length
              ? await ctx.runQuery(components.agent.streams.listDeltas, {
                  threadId: resolvedThreadId,
                  cursors: active.map((s) => ({ streamId: s.streamId, cursor: 0 })),
                })
              : [],
          })),
    ]);

    return {
      threadId: resolvedThreadId,
      ...messages,
      streams,
    };
  },
});

export const sendMessage = mutation({
  args: { userId: v.string(), message: v.optional(v.string()) },
  returns: v.object({ userMessageId: v.string(), steered: v.boolean() }),
  handler: async () => ({ userMessageId: "", steered: false }),
});

export const stopMessage = mutation({
  args: { userId: v.string() },
  returns: v.boolean(),
  handler: async () => false,
});

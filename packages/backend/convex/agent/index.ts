import { vStreamArgs } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import { mutation, query } from "../_generated/server";
import {
  attachmentArg,
  messagesReturn,
  metadataArg,
  sendMessageReturn,
  statusReturn,
  streamsReturn,
} from "./internal";

const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

export const getStatus = query({
  args: { threadId: v.optional(v.string()) },
  returns: statusReturn,
  handler: async (ctx, { threadId }): Promise<Infer<typeof statusReturn>> => {
    const userId = await getAuthUserId(ctx);
    return userId
      ? ctx.runQuery(internal.agent.internal.getStatus, {
          userId,
          ...(threadId !== undefined && { threadId }),
        })
      : { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
  },
});

export const getActiveStreams = query({
  args: { threadId: v.string(), streamArgs: vStreamArgs },
  returns: streamsReturn,
  handler: async (ctx, { threadId, streamArgs }): Promise<Infer<typeof streamsReturn>> => {
    if (!streamArgs || (streamArgs.kind === "deltas" && streamArgs.cursors.length === 0))
      return EMPTY_STREAMS.deltas;
    const userId = await getAuthUserId(ctx);
    return userId
      ? ctx.runQuery(components.agent.messages.getActiveStreams, { userId, threadId, streamArgs })
      : EMPTY_STREAMS[streamArgs.kind];
  },
});

export const getMessages = query({
  args: {
    threadId: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
    streamArgs: vStreamArgs,
    includeStreams: v.optional(v.boolean()),
  },
  returns: messagesReturn,
  handler: async (
    ctx,
    { threadId, paginationOpts, streamArgs, includeStreams },
  ): Promise<Infer<typeof messagesReturn>> => {
    const effectiveStreamArgs =
        includeStreams === false ? { kind: "deltas" as const, cursors: [] } : streamArgs,
      userId = await getAuthUserId(ctx);
    if (!userId)
      return {
        threadId: null,
        page: [],
        isDone: true,
        continueCursor: "",
        streams: effectiveStreamArgs
          ? EMPTY_STREAMS[effectiveStreamArgs.kind]
          : EMPTY_STREAMS.deltas,
      };
    return ctx.runQuery(internal.agent.internal.getMessages, {
      userId,
      ...(threadId !== undefined && { threadId }),
      paginationOpts,
      ...(effectiveStreamArgs !== undefined && { streamArgs: effectiveStreamArgs }),
    });
  },
});

export const sendMessage = mutation({
  args: {
    threadId: v.optional(v.string()),
    message: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentArg)),
    metadata: v.optional(metadataArg),
  },
  returns: sendMessageReturn,
  handler: async (ctx, args): Promise<Infer<typeof sendMessageReturn>> =>
    ctx.runMutation(internal.agent.internal.sendMessage, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const stopMessage = mutation({
  args: { threadId: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { threadId }): Promise<boolean> =>
    ctx.runMutation(internal.agent.internal.stopMessage, {
      userId: await requireUserId(ctx),
      ...(threadId !== undefined && { threadId }),
    }),
});

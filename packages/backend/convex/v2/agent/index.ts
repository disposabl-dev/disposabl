import { vStreamArgs } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import { mutation, query } from "../../_generated/server";
import { attachmentArg, messagesReturn, metadataArg, sendMessageReturn, statusReturn } from "./internal";

const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

export const getStatus = query({
  args: { threadId: v.optional(v.string()) },
  returns: statusReturn,
  handler: async (ctx, { threadId }): Promise<Infer<typeof statusReturn>> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
    return await ctx.runQuery(internal.v2.agent.internal.getStatus, {
      userId,
      ...(threadId !== undefined && { threadId }),
    });
  },
});

export const getMessages = query({
  args: { threadId: v.optional(v.string()), paginationOpts: v.optional(paginationOptsValidator), streamArgs: vStreamArgs },
  returns: messagesReturn,
  handler: async (ctx, { threadId, paginationOpts, streamArgs }): Promise<Infer<typeof messagesReturn>> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return {
        threadId: null,
        page: [],
        isDone: true,
        continueCursor: "",
        streams: streamArgs ? EMPTY_STREAMS[streamArgs.kind] : EMPTY_STREAMS.deltas,
      };
    }
    return await ctx.runQuery(internal.v2.agent.internal.getMessages, {
      userId,
      ...(threadId !== undefined && { threadId }),
      ...(paginationOpts !== undefined && { paginationOpts }),
      ...(streamArgs !== undefined && { streamArgs }),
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
    await ctx.runMutation(internal.v2.agent.internal.sendMessage, {
      ...args,
      userId: await requireUserId(ctx),
    }),
});

export const stopMessage = mutation({
  args: { threadId: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { threadId }): Promise<boolean> =>
    await ctx.runMutation(internal.v2.agent.internal.stopMessage, {
      userId: await requireUserId(ctx),
      ...(threadId !== undefined && { threadId }),
    }),
});

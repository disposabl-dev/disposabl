// Compatibility for installed One clients and the agent component's useUIMessages hook.
import { vStreamArgs, vStreamUIMessagesReturnValue, vThreadDoc, type ThreadDoc } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { paginationOptsValidator, paginationResultValidator, type PaginationResult } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import { mutation, query, type QueryCtx } from "../_generated/server";
import { messageFields } from "../agents/internal";

async function requireUser(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Unauthenticated");
  return userId;
}

export const listThreads = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(vThreadDoc),
  handler: async (ctx, args): Promise<PaginationResult<ThreadDoc>> => {
    const userId = await getAuthUserId(ctx);
    return userId ? ctx.runQuery(internal.agents.internal.list, { ...args, userId })
      : { page: [], isDone: true, continueCursor: args.paginationOpts.cursor ?? "" };
  },
});

export const getThread = query({
  args: { threadId: v.string() },
  returns: vThreadDoc,
  handler: async (ctx, { threadId }): Promise<ThreadDoc> =>
    ctx.runQuery(internal.agents.internal.get, { userId: await requireUser(ctx), agentId: threadId }),
});

export const listMessages = query({
  args: { threadId: v.string(), paginationOpts: paginationOptsValidator, streamArgs: vStreamArgs },
  returns: vStreamUIMessagesReturnValue,
  handler: async (ctx, { threadId, ...args }): Promise<Infer<typeof vStreamUIMessagesReturnValue>> =>
    ctx.runQuery(internal.agents.internal.messages, { ...args, userId: await requireUser(ctx), agentId: threadId }),
});

export const sendMessage = mutation({
  args: { threadId: v.optional(v.string()), ...messageFields },
  returns: v.object({ threadId: v.string(), messageId: v.string(), order: v.number() }),
  handler: async (ctx, { threadId, ...args }): Promise<{ threadId: string; messageId: string; order: number }> => {
    const { agentId, ...result } = await ctx.runMutation(internal.agents.internal.send, {
      ...args, userId: await requireUser(ctx), agentId: threadId,
    });
    return { threadId: agentId, ...result };
  },
});

export const stopMessage = mutation({
  args: { threadId: v.string(), order: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { threadId, order }): Promise<boolean> =>
    ctx.runMutation(internal.agents.internal.stop, { userId: await requireUser(ctx), agentId: threadId, order }),
});

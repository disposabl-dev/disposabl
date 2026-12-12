// Compatibility for installed One clients and the agent component's useUIMessages hook.
import { vStreamArgs, vStreamUIMessagesReturnValue, vThreadDoc, type ThreadDoc } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { paginationOptsValidator, paginationResultValidator, type PaginationResult } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { mutation, query, type QueryCtx } from "../_generated/server";
import { ownedApp } from "../apps/internal";
import { messageFields } from "../agents/internal";

async function requireUser(ctx: QueryCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Unauthenticated");
  return userId;
}

function linkForThread(ctx: QueryCtx, threadId: string) {
  return ctx.db.query("appChats").withIndex("by_threadId", q => q.eq("threadId", threadId)).unique();
}

async function linkedThread(ctx: QueryCtx, appId: Id<"apps">, userId: Id<"users">) {
  const app = await ownedApp(ctx, userId, appId);
  if (!app || app.provisioning?.status === "deleting") throw new ConvexError("App unavailable.");
  const link = await ctx.db.query("appChats").withIndex("by_appId", q => q.eq("appId", appId)).unique();
  return link?.threadId ?? null;
}

export const appThread = query({
  args: { appId: v.id("apps") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, { appId }) => linkedThread(ctx, appId, await requireUser(ctx)),
});

export const threadApp = query({
  args: { threadId: v.string() },
  returns: v.union(v.id("apps"), v.null()),
  handler: async (ctx, { threadId }): Promise<Id<"apps"> | null> => {
    await ctx.runQuery(internal.agents.internal.get, { userId: await requireUser(ctx), agentId: threadId });
    return (await linkForThread(ctx, threadId))?.appId ?? null;
  },
});

export const listThreads = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(vThreadDoc),
  handler: async (ctx, args): Promise<PaginationResult<ThreadDoc>> => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { page: [], isDone: true, continueCursor: args.paginationOpts.cursor ?? "" };
    // Keep the component cursor even for an all-app page. Unlinked history
    // (including messages sent from the API) needs no migration.
    const result: PaginationResult<ThreadDoc> = await ctx.runQuery(internal.agents.internal.list, { ...args, userId });
    const links = await Promise.all(result.page.map(row => linkForThread(ctx, row._id)));
    return { ...result, page: result.page.filter((_, i) => !links[i]) };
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
  args: { appId: v.optional(v.id("apps")), threadId: v.optional(v.string()), ...messageFields },
  returns: v.object({ threadId: v.string(), messageId: v.string(), order: v.number() }),
  handler: async (ctx, { appId, threadId, ...args }): Promise<{ threadId: string; messageId: string; order: number }> => {
    const userId = await requireUser(ctx);
    // Reading the index and inserting the link in the same transaction lets
    // concurrent first sends retry against the same winning thread.
    const existing = appId ? await linkedThread(ctx, appId, userId) : threadId;
    if (appId && threadId !== undefined && threadId !== existing) throw new ConvexError("Wrong app chat.");
    if (!appId && threadId && await linkForThread(ctx, threadId)) throw new ConvexError("Open this chat from its app.");
    const { agentId, ...result } = await ctx.runMutation(internal.agents.internal.send, {
      ...args, userId, agentId: existing ?? undefined,
    });
    if (appId && !existing) await ctx.db.insert("appChats", { appId, threadId: agentId });
    return { threadId: agentId, ...result };
  },
});

export const stopMessage = mutation({
  args: { threadId: v.string(), order: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { threadId, order }): Promise<boolean> =>
    ctx.runMutation(internal.agents.internal.stop, { userId: await requireUser(ctx), agentId: threadId, order }),
});

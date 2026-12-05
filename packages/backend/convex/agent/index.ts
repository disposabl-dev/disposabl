import { paginationOptsValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { api, internal } from "../_generated/api";
import { action, mutation, query } from "../_generated/server";
import { ownedApp, presentApp } from "../apps/internal";
import { appOrNull } from "../apps/validators";
import { requireUserId } from "../lib/requireUserId";
import { presentPreview } from "../previews/internal";
import { abortArgs, abortResult, conversationArgs, messagesArgs, messagesResult, sendArgs, sendResult } from "./validators";

const workspacePreview = v.object({ status: v.string(), url: v.optional(v.string()) });
const workspaceResult = v.object({
  messages: messagesResult,
  app: appOrNull,
  latestWebPreview: v.optional(workspacePreview),
});

export const sendMessage = action({
  args: sendArgs,
  returns: sendResult,
  handler: async (ctx, args): Promise<Infer<typeof sendResult>> => {
    const userId = await ctx.runQuery(api.auth.viewerId, {});
    if (!userId) throw new ConvexError("Sign in to continue.");
    return ctx.runAction(internal.agent.internal.sendMessage, { ...args, userId });
  },
});

export const getMessages = query({
  args: messagesArgs,
  returns: messagesResult,
  handler: async (ctx, args): Promise<Infer<typeof messagesResult>> =>
    ctx.runQuery(internal.agent.internal.getMessages, { ...args, userId: await requireUserId(ctx) }),
});

export const listActiveBuilds = query({
  args: {},
  returns: v.array(v.object({ threadId: v.string(), label: v.string() })),
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const [workspaces, user] = await Promise.all([
      ctx.db.query("agentWorkspaces")
        .withIndex("by_userId_and_activeTurn_messageId", q => q.eq("userId", userId).gt("activeTurn.messageId", undefined))
        .take(24),
      ctx.db.get("users", userId),
    ]);
    const builds = workspaces
      .sort((left, right) => (right.activeTurn?.startedAt ?? 0) - (left.activeTurn?.startedAt ?? 0))
      .map(({ threadId, label }) => ({ threadId, label }));
    if (user?.agentTurn) builds.push({ threadId: user.agentTurn.threadId, label: user.agentTurn.appSlug ?? "" });
    return builds;
  },
});

export const getWorkspace = query({
  args: { ...conversationArgs, paginationOpts: paginationOptsValidator },
  returns: workspaceResult,
  handler: async (ctx, args): Promise<Infer<typeof workspaceResult>> => {
    const userId = await requireUserId(ctx);
    const messages = await ctx.runQuery(internal.agent.internal.getMessages, {
      ...args,
      userId,
      includeWorkspace: true,
    });
    const appSlug = args.appSlug ?? ("workspace" in messages ? messages.workspace?.appSlug : undefined);
    const appDoc = args.appId || appSlug
      ? await ownedApp(ctx, userId, args.appId ? { appId: args.appId } : { appSlug })
      : null;
    const app = appDoc ? await presentApp(ctx, appDoc) : null;
    let latestWebPreview: Infer<typeof workspacePreview> | undefined;
    if (appDoc) {
      const previews = await ctx.db.query("previews")
        .withIndex("by_appSlug", q => q.eq("appSlug", appDoc.slug))
        .order("desc")
        .take(24);
      for (const row of previews) {
        const web = presentPreview(row, appDoc).platforms.web;
        if (web) {
          latestWebPreview = { status: web.status, url: web.url };
          break;
        }
      }
    }
    return { messages, app, latestWebPreview };
  },
});

export const abortMessage = mutation({
  args: abortArgs,
  returns: abortResult,
  handler: async (ctx, args): Promise<Infer<typeof abortResult>> =>
    ctx.runMutation(internal.agent.internal.abortMessage, { ...args, userId: await requireUserId(ctx) }),
});

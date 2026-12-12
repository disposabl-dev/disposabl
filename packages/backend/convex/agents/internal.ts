import { validatePageSize } from "../pagination";
import {
  abortStream, createThread, listMessages, listStreams, listUIMessages, syncStreams,
  vStreamArgs, vStreamUIMessagesReturnValue, vThreadDoc,
} from "@convex-dev/agent";
import { cleanup, start, vWorkflowId } from "@convex-dev/workflow";
import { vResultValidator } from "@convex-dev/workpool";
import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { downloadFile } from "../../../disposabl-kit/server/files";
import { internalMutation, internalQuery } from "../../../disposabl-kit/server/functions";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalAction, type MutationCtx, type QueryCtx } from "../_generated/server";
import { agent } from "../agents";
import { meteredModel } from "../ai";
import { sandbox } from "../bashTool";

const userId = v.id("users");
const identity = { userId, agentId: v.string() };
const page = { paginationOpts: paginationOptsValidator };
export const messageFields = { prompt: v.string(), files: v.optional(v.array(v.object({ fileId: v.string() }))) };
const run = { ...identity, promptMessageId: v.string() };

// Convex Agent owns the history. Its thread ID is the stable agent ID, including for existing users.
async function ownedAgent(ctx: QueryCtx, userId: Id<"users">, agentId: string) {
  const row = await ctx.runQuery(components.agent.threads.getThread, { threadId: agentId });
  if (!row || row.userId !== userId) throw new ConvexError("Agent not found.");
  return row;
}

export const get = internalQuery({
  platforms: true,
  args: identity,
  returns: vThreadDoc,
  handler: (ctx, { userId, agentId }) => ownedAgent(ctx, userId, agentId),
});

export const list = internalQuery({
  platforms: true,
  args: { userId, ...page },
  returns: paginationResultValidator(vThreadDoc),
  handler: (ctx, args) => {
    validatePageSize(args.paginationOpts.numItems);
    return ctx.runQuery(components.agent.threads.listThreadsByUserId, { ...args, order: "desc" });
  },
});

export const messages = internalQuery({
  platforms: true,
  args: { ...identity, ...page, streamArgs: vStreamArgs },
  returns: vStreamUIMessagesReturnValue,
  handler: async (ctx, { userId, agentId: threadId, paginationOpts, streamArgs }) => {
    await ownedAgent(ctx, userId, threadId);
    validatePageSize(paginationOpts.numItems);
    const [result, streams] = await Promise.all([
      listUIMessages(ctx, components.agent, { threadId, paginationOpts }),
      syncStreams(ctx, components.agent, { threadId, streamArgs }),
    ]);
    return { ...result, streams };
  },
});

async function startRun(ctx: MutationCtx, args: { agentId: string; userId: Id<"users">; promptMessageId: string }, order: number) {
  await start(ctx, internal.workflows.agentWorkflow, args, {
    onComplete: internal.agents.internal.complete,
    context: { agentId: args.agentId, userId: args.userId, order },
  });
}

export const send = internalMutation({
  platforms: true,
  args: { userId, agentId: v.optional(v.string()), ...messageFields },
  returns: v.object({ agentId: v.string(), messageId: v.string(), order: v.number() }),
  handler: async (ctx, { userId, agentId, prompt, files = [] }) => {
    if (!prompt.trim() && !files.length) throw new ConvexError("Message is empty.");
    if (prompt.length > 100_000 || files.length > 10) throw new ConvexError("Message is too large.");
    if (agentId !== undefined) await ownedAgent(ctx, userId, agentId);
    const resolved = await Promise.all(files.map(({ fileId }) => downloadFile(ctx, fileId, userId)));
    const threadId = agentId ?? await createThread(ctx, components.agent, {
      userId, title: (prompt.trim() || resolved[0].filename).split("\n")[0].slice(0, 80),
    });
    const { messageId, message } = await agent.saveMessage(ctx, {
      threadId, userId, skipEmbeddings: true,
      message: {
        role: "user",
        content: [
          ...(prompt.trim() ? [{ type: "text" as const, text: prompt }] : []),
          ...resolved.map(file => file.part),
        ],
      },
      metadata: { fileIds: resolved.flatMap(file => file.agentFileIds) },
    });
    const order = message.order;
    const active = agentId && await listStreams(ctx, components.agent, { threadId, includeStatuses: ["streaming"] });
    if (!active?.length) await startRun(ctx, { agentId: threadId, userId, promptMessageId: messageId }, order);
    return { agentId: threadId, messageId, order };
  },
});

export const stop = internalMutation({
  platforms: true,
  args: { ...identity, order: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, agentId: threadId, order }) => {
    await ownedAgent(ctx, userId, threadId);
    return abortStream(ctx, components.agent, { threadId, order, reason: "Stopped by user" });
  },
});

export const respond = internalAction({
  args: run,
  returns: v.null(),
  handler: async (ctx, { userId, agentId, promptMessageId }) => {
    const vm = sandbox(ctx, userId, agentId);
    try {
      const result = await agent.streamText(ctx, { userId, threadId: agentId }, {
        promptMessageId, model: meteredModel(ctx, userId), tools: { bash: vm.bash },
      }, { saveStreamDeltas: true });
      await result.consumeStream();
      await result.text;
    } finally {
      await vm.stop();
    }
    return null;
  },
});

export const complete = internalMutation({
  args: {
    workflowId: vWorkflowId, result: vResultValidator,
    context: v.object({ ...identity, order: v.number() }),
  },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { agentId, userId, order } }) => {
    if (result.kind === "failed") console.error("Agent run failed", agentId, result.error);
    await cleanup(ctx, components.workflow, workflowId);
    // Coalesce messages received while streaming into one follow-up.
    const { page: [last] } = await listMessages(ctx, components.agent, {
      threadId: agentId, paginationOpts: { numItems: 1, cursor: null },
    });
    if (last?.message?.role === "user" && last.order > order) {
      await startRun(ctx, { agentId, userId, promptMessageId: last._id }, last.order);
    }
    return null;
  },
});

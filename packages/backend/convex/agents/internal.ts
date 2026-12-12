import { validatePageSize } from "../pagination";
import {
  abortStream, createThread, listUIMessages, syncStreams,
  vStreamArgs, vStreamUIMessagesReturnValue, vThreadDoc,
} from "@convex-dev/agent";
import { cleanup, getStatus, start, vWorkflowId } from "@convex-dev/workflow";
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
const run = { ...identity, promptMessageId: v.string(), order: v.number() };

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
    // useUIMessages subscribes to stream deltas with a zero-item page.
    if (!streamArgs || paginationOpts.numItems !== 0) validatePageSize(paginationOpts.numItems);
    const [result, streams] = await Promise.all([
      listUIMessages(ctx, components.agent, { threadId, paginationOpts }),
      syncStreams(ctx, components.agent, { threadId, streamArgs }),
    ]);
    return { ...result, streams };
  },
});

function activeRun(ctx: QueryCtx, agentId: string) {
  return ctx.db.query("agentRuns").withIndex("by_agentId", q => q.eq("agentId", agentId)).unique();
}

async function startRun(ctx: MutationCtx, agentId: string, userId: Id<"users">, prompt: { promptMessageId: string; order: number }) {
  const workflowId = await start(ctx, internal.workflows.agentWorkflow, { agentId, userId, ...prompt }, {
    onComplete: internal.agents.internal.complete,
    context: { agentId, userId },
  });
  await ctx.db.insert("agentRuns", { agentId, workflowId, ...prompt });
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
    // Claim the agent in this transaction, including the gap before a stream starts.
    const current = agentId === undefined ? null : await activeRun(ctx, agentId);
    const next = { promptMessageId: messageId, order: message.order };
    if (current && (await getStatus(ctx, components.workflow, current.workflowId)).type === "inProgress") {
      await ctx.db.patch("agentRuns", current._id, { pending: next });
    } else {
      // Recover if the workflow finished but its completion callback failed.
      if (current) await ctx.db.delete("agentRuns", current._id);
      await startRun(ctx, threadId, userId, next);
    }
    return { agentId: threadId, messageId, order: message.order };
  },
});

export const stop = internalMutation({
  platforms: true,
  args: { ...identity, order: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, agentId: threadId, order }) => {
    await ownedAgent(ctx, userId, threadId);
    const current = await activeRun(ctx, threadId);
    if (!current) return false;
    const queued = current.pending?.order === order ? current.pending : undefined;
    if (!queued && current.order !== order) return false;
    // Retain the stopped message for the user, but exclude it from future model context.
    await ctx.runMutation(components.agent.messages.updateMessage, {
      messageId: (queued ?? current).promptMessageId,
      patch: { status: "failed", error: "Stopped by user" },
    });
    if (queued) {
      await ctx.db.patch("agentRuns", current._id, { pending: undefined });
      return true;
    }
    // Also cover the gap before the stream exists and a sandbox still starting up.
    await ctx.db.patch("agentRuns", current._id, { order: undefined });
    await abortStream(ctx, components.agent, { threadId, order, reason: "Stopped by user" });
    return true;
  },
});

export const running = internalQuery({
  args: { agentId: v.string(), order: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { agentId, order }) => (await activeRun(ctx, agentId))?.order === order,
});

export const respond = internalAction({
  args: run,
  returns: v.null(),
  handler: async (ctx, { userId, agentId, promptMessageId, order }) => {
    const running = (): Promise<boolean> => ctx.runQuery(internal.agents.internal.running, { agentId, order });
    if (!await running()) return null;
    const vm = sandbox(ctx, userId, agentId, running);
    try {
      const result = await agent.streamText(ctx, { userId, threadId: agentId }, {
        promptMessageId, model: meteredModel(ctx, userId), tools: { bash: vm.bash },
        prepareStep: async () => {
          if (!await running()) throw new Error("Stopped by user");
          return {};
        },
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
    context: v.object(identity),
  },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { agentId, userId } }) => {
    const current = await activeRun(ctx, agentId);
    if (current?.workflowId !== workflowId) return null;
    if (result.kind === "failed") console.error("Agent run failed", agentId, result.error);
    await cleanup(ctx, components.workflow, workflowId);
    await ctx.db.delete("agentRuns", current._id);
    // The newest prompt includes earlier queued messages in its history.
    if (current.pending) await startRun(ctx, agentId, userId, current.pending);
    return null;
  },
});

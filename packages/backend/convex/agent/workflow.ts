import { abortStream, Agent, listStreams } from "@convex-dev/agent";
import { convexGateway } from "@convex-dev/ai-sdk-provider";
import { defineWorkflow, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { APICallError, stepCountIs, tool } from "ai";
import { ConvexError, v, type Infer } from "convex/values";
import { z } from "zod";
import { components, internal } from "../_generated/api";
import { internalAction, internalMutation, type ActionCtx, type MutationCtx } from "../_generated/server";
import { ensure } from "../lib/errors";
import { modelMessages } from "./attachments";

const turn = { userId: v.id("users"), threadId: v.string(), promptMessageId: v.string() };
const maxSteps = 8;
export const stopped = "Stopped by user";
const stepResult = v.union(
  v.object({ toolMessageId: v.string() }),
  v.literal("done"),
  v.literal("stopped"),
  v.literal("failed"),
);

const agent = new Agent(components.agent, {
  name: "Disposabl",
  languageModel: convexGateway("meta/muse-ember-1.1:free"),
  tools: {
    currentTime: tool({
      description: "Get the current UTC date and time.",
      inputSchema: z.object({}),
      execute: async () => new Date().toISOString(),
    }),
  },
});

async function lastInTurn(ctx: ActionCtx | MutationCtx, threadId: string, promptMessageId: string) {
  const { page } = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
    threadId,
    upToAndIncludingMessageId: promptMessageId,
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  return page[0];
}

async function turnStopped(ctx: ActionCtx, threadId: string, promptMessageId: string, order: number) {
  const [{ page }, streams] = await Promise.all([
    ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
      threadId,
      upToAndIncludingMessageId: promptMessageId,
      statuses: ["failed"],
      order: "desc",
      paginationOpts: { cursor: null, numItems: 1 },
    }),
    listStreams(ctx, components.agent, { threadId, startOrder: order, includeStatuses: ["aborted"] }),
  ]);
  return (
    (page[0]?.order === order && page[0].error === stopped) ||
    streams.some((s) => s.order === order && s.status === "aborted" && s.abortReason === stopped)
  );
}

export const processMessage = defineWorkflow(components.workflow, {
  args: turn,
  returns: v.null(),
}).handler(async (step, args): Promise<null> => {
  let after = args.promptMessageId;
  for (let index = 0; index < maxSteps; index++) {
    const result: Infer<typeof stepResult> = await step.runAction(
      internal.agent.workflow.streamStep,
      { ...args, after, index },
      { retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 } },
    );
    if (result === "failed") throw new Error("Generation failed");
    if (result === "done" || result === "stopped") break;
    after = result.toolMessageId;
  }
  return null;
});

export const streamStep = internalAction({
  args: { ...turn, after: v.string(), index: v.number() },
  returns: stepResult,
  handler: async (
    ctx,
    { threadId, userId, promptMessageId, after, index },
  ): Promise<Infer<typeof stepResult>> => {
    const last = await lastInTurn(ctx, threadId, promptMessageId);
    const { order } = last;
    if (await turnStopped(ctx, threadId, promptMessageId, order)) return "stopped";
    // The worker can restart after Agent committed a tool result but before Workflow recorded it.
    if (last._id !== after && last.status === "success") {
      return last.message?.role === "tool" ? { toolMessageId: last._id } : "done";
    }
    if (last.status === "failed" && !last.text) {
      await ctx.runMutation(components.agent.messages.deleteByIds, { messageIds: [last._id] });
    }

    let streamError: unknown;
    try {
      const result = await agent.streamText(
        ctx,
        { threadId, userId },
        {
          promptMessageId,
          // Retries reuse the saved reply. The next workflow step sees its tool results.
          replyKey: String(index),
          stopWhen: stepCountIs(1),
          toolChoice: index === maxSteps - 1 ? "none" : "auto",
          maxRetries: 0,
          onError: ({ error }) => {
            streamError = error;
          },
        },
        {
          saveStreamDeltas: true,
          contextHandler: async (_, { allMessages }) => {
            const streams = await listStreams(ctx, components.agent, { threadId, startOrder: order });
            const live = streams.some((s) => s.order === order && s.status === "streaming");
            ensure(live && !(await turnStopped(ctx, threadId, promptMessageId, order)), stopped);
            return modelMessages(ctx, userId, allMessages);
          },
        },
      );
      const reason = await result.finishReason;
      if (await turnStopped(ctx, threadId, promptMessageId, order)) return "stopped";
      if (reason === "error") throw new Error("Generation failed");
      if (reason !== "tool-calls") return "done";
      const saved = result.savedMessages?.at(-1);
      return saved?.message?.role === "tool" ? { toolMessageId: saved._id } : "done";
    } catch (error) {
      if (await turnStopped(ctx, threadId, promptMessageId, order)) return "stopped";
      const cause = streamError ?? error;
      if (cause instanceof ConvexError || (APICallError.isInstance(cause) && !cause.isRetryable))
        return "failed";
      const failed = await lastInTurn(ctx, threadId, promptMessageId);
      if (failed.status === "failed" && !failed.text) {
        await ctx.runMutation(components.agent.messages.deleteByIds, { messageIds: [failed._id] });
      }
      throw error;
    }
  },
});

export const finished = internalMutation({
  args: {
    workflowId: vWorkflowId,
    result: vResultValidator,
    context: v.object({ threadId: v.string(), order: v.number(), promptMessageId: v.string() }),
  },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { threadId, order, promptMessageId } }) => {
    await ctx.scheduler.runAfter(24 * 60 * 60 * 1000, components.workflow.workflow.cleanup, { workflowId });
    if (result.kind !== "success") {
      const reason = result.kind === "canceled" ? stopped : "Generation failed";
      await abortStream(ctx, components.agent, { threadId, order, reason });
      const last = await lastInTurn(ctx, threadId, promptMessageId);
      if (last._id === promptMessageId || last.message?.role === "tool") {
        await ctx.runMutation(components.agent.messages.addMessages, {
          threadId,
          promptMessageId,
          messages: [{ message: { role: "assistant", content: reason }, status: "failed", error: reason }],
        });
      }
    }
    return null;
  },
});

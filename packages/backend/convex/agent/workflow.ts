import { abortStream, Agent } from "@convex-dev/agent";
import { defineWorkflow, getStatus, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { APICallError, stepCountIs, tool } from "ai";
import { getServiceToken, getServiceUrl } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { z } from "zod";
import { components, internal } from "../_generated/api";
import { internalAction, internalMutation } from "../_generated/server";
import { ensure } from "../lib/errors";
import { modelMessages } from "./attachments";

const turn = { userId: v.id("users"), threadId: v.string(), promptMessageId: v.string() };
const maxSteps = 8;
const stepResult = v.union(v.literal("continue"), v.literal("done"), v.literal("failed"));

export const processMessage = defineWorkflow(components.workflow, {
  args: turn,
  returns: v.null(),
}).handler(async (step, args): Promise<null> => {
  for (let index = 0; index < maxSteps; index++) {
    const result: Infer<typeof stepResult> = await step.runAction(
      internal.agent.workflow.streamStep,
      { ...args, index, workflowId: step.workflowId },
      { retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 } },
    );
    if (result === "failed") throw new Error("Generation failed");
    if (result === "done") break;
  }
  return null;
});

export const streamStep = internalAction({
  args: { ...turn, index: v.number(), workflowId: vWorkflowId },
  returns: stepResult,
  handler: async (
    ctx,
    { threadId, userId, promptMessageId, index, workflowId },
  ): Promise<Infer<typeof stepResult>> => {
    // Use OpenRouter's multimodal encoding with Convex's endpoint and deployment-scoped credentials.
    const gateway = createOpenRouter({
      baseURL: `${await getServiceUrl("ai-gateway")}/v1`,
      apiKey: await getServiceToken("ai-gateway"),
    });
    const agent = new Agent(components.agent, {
      name: "Disposabl",
      languageModel: gateway("meta/muse-ember-1.1:free"),
      tools: {
        currentTime: tool({
          description: "Get the current UTC date and time.",
          inputSchema: z.object({}),
          execute: async () => new Date().toISOString(),
        }),
      },
      contextHandler: async (_, { allMessages }) => {
        // A cancellation may have arrived while this action was opening its stream.
        const status = await getStatus(ctx, components.workflow, workflowId);
        ensure(status.type === "inProgress", "Stopped by user");
        return modelMessages(ctx, userId, allMessages);
      },
    });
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
        { saveStreamDeltas: true },
      );
      return (await result.finishReason) === "tool-calls" ? "continue" : "done";
    } catch (error) {
      // An empty stream can mask the provider's original error with NoOutputGeneratedError.
      const cause = streamError ?? error;
      if (cause instanceof ConvexError || (APICallError.isInstance(cause) && !cause.isRetryable))
        return "failed";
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
    const run = await ctx.db
      .query("agentRuns")
      .withIndex("by_threadId_and_order", (q) => q.eq("threadId", threadId).eq("order", order))
      .unique();
    if (run?.workflowId !== workflowId) return null;
    await ctx.db.delete("agentRuns", run._id);
    // Keep the journal for a day for debugging. The thread lives in the Agent component.
    await ctx.scheduler.runAfter(24 * 60 * 60 * 1000, components.workflow.workflow.cleanup, { workflowId });
    if (result.kind !== "success") {
      const reason = result.kind === "canceled" ? "Stopped by user" : "Generation failed";
      await abortStream(ctx, components.agent, { threadId, order, reason });
      const { page } = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
        threadId,
        upToAndIncludingMessageId: promptMessageId,
        order: "desc",
        paginationOpts: { cursor: null, numItems: 1 },
      });
      // A queued cancellation or gateway setup failure can precede the first stream.
      if (page[0]?._id === promptMessageId || page[0]?.message?.role === "tool") {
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

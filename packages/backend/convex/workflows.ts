import { WorkflowManager } from "@convex-dev/workflow";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";

export const workflow = new WorkflowManager(components.workflow, {
  workpoolOptions: {
    maxParallelism: 10,
  },
});

/**
 * One user message = one durable workflow. `sendMessage` passes its
 * outputs (threadId, userId, promptMessageId) into the workflow, and
 * each step receives the previous step's output:
 *
 *   1. chat stream step: promptMessageId -> assistant reply text
 *
 * The assistant text is the workflow's return value — the input the
 * next agent step will consume when the pipeline grows (e.g. the
 * Ember worker reacting to the chat reply). Chat-title generation is
 * deliberately OUTSIDE this workflow: it is a cosmetic side task
 * scheduled separately by `sendMessage` when a new thread is created.
 */
export const chatWorkflow = workflow
  .define({
    args: {
      threadId: v.string(),
      userId: v.string(),
      promptMessageId: v.string(),
    },
    returns: v.string(),
  })
  .handler(async (step, args): Promise<string> => {
    const assistantText = await step.runAction(
      internal.threads.index.streamResponse,
      {
        threadId: args.threadId,
        userId: args.userId,
        promptMessageId: args.promptMessageId,
      },
      // At-most-once: retrying a stream could duplicate partial output.
      { retry: false },
    );
    return assistantText;
  });

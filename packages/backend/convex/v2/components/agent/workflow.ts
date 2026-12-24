import { abortStream } from "@convex-dev/agent";
import { defineWorkflow, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { internalMutation, type MutationCtx } from "./_generated/server.js";

const FAIL_TEXT = "Generation failed";

const turnArgs = {
  userId: v.string(),
  threadId: v.string(),
  userMessageId: v.string(),
  assistantMessageId: v.string(),
  order: v.number(),
};

async function finalizeMessage(
  ctx: Pick<MutationCtx, "runQuery" | "runMutation">,
  args: {
    threadId: string;
    assistantMessageId: string;
    status: "success" | "failed";
    content: string;
    error?: string;
  },
) {
  const [msg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, {
    messageIds: [args.assistantMessageId],
    threadId: args.threadId,
  });
  if (!msg || msg.status !== "pending") return false;
  await ctx.runMutation(components.agent.messages.updateMessage, {
    messageId: args.assistantMessageId,
    patch: {
      status: args.status,
      ...(args.error !== undefined ? { error: args.error } : {}),
      message: { role: "assistant", content: args.content },
    },
  });
  return true;
}

export const finalize = internalMutation({
  args: {
    threadId: v.string(),
    assistantMessageId: v.string(),
    status: v.union(v.literal("success"), v.literal("failed")),
    content: v.string(),
    error: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: finalizeMessage,
});

type StepOutcome =
  | { kind: "done" }
  | { kind: "continue"; nextStepIndex: number; resume: boolean; accumulated: string };

export const run = defineWorkflow(components.workflow, {
  args: turnArgs,
  returns: v.null(),
}).handler(async (step, args) => {
  let stepIndex = 0;
  let resume = false;
  let accumulated = "";
  for (;;) {
    const out: StepOutcome = await step.runAction(
      internal.runner.runStep,
      { ...args, stepIndex, resume, ...(accumulated ? { accumulated } : {}) },
      { retry: { maxAttempts: 3, initialBackoffMs: 1_000, base: 2 } },
    );
    if (out.kind !== "continue") break;
    stepIndex = out.nextStepIndex;
    resume = out.resume;
    accumulated = out.accumulated;
  }
  return null;
});

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turnArgs) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { threadId, assistantMessageId, order } }) => {
    await ctx.scheduler.runAfter(86_400_000, components.workflow.workflow.cleanup, { workflowId });
    if (result.kind === "success") return null;
    await abortStream(ctx, components.agent, { threadId, order, reason: FAIL_TEXT }).catch(() => {});
    await finalizeMessage(ctx, {
      threadId,
      assistantMessageId,
      status: "failed",
      content: FAIL_TEXT,
      error: FAIL_TEXT,
    });
    return null;
  },
});

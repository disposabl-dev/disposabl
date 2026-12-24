import { abortStream } from "@convex-dev/agent";
import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import type { FunctionHandle } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server.js";
import { vMetadata } from "./schema.js";

const FAIL_TEXT = "Generation failed";
const STEPS_PER_WORKFLOW = 20;

const turnArgs = {
  userId: v.string(),
  threadId: v.string(),
  userMessageId: v.string(),
  assistantMessageId: v.string(),
  order: v.number(),
  runStepHandle: v.string(),
};

const runOutcome = v.union(
  v.object({ kind: v.literal("done") }),
  v.object({
    kind: v.literal("handoff"),
    stepIndex: v.number(),
    resume: v.boolean(),
    outputContinuations: v.number(),
    accumulated: v.string(),
  }),
);

type StepArgs = {
  userId: string;
  threadId: string;
  userMessageId: string;
  assistantMessageId: string;
  order: number;
  stepIndex: number;
  resume: boolean;
  outputContinuations: number;
  accumulated?: string;
};

type StepOutcome =
  | { kind: "done" }
  | {
      kind: "continue";
      nextStepIndex: number;
      resume: boolean;
      outputContinuations: number;
      accumulated: string;
    };

type RunOutcome =
  | { kind: "done" }
  | {
      kind: "handoff";
      stepIndex: number;
      resume: boolean;
      outputContinuations: number;
      accumulated: string;
    };

type RunStepHandle = FunctionHandle<"action", StepArgs, StepOutcome>;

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

export const finalize = mutation({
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

export const getTurnContext = query({
  args: {
    threadId: v.string(),
    assistantMessageId: v.string(),
    userMessageId: v.optional(v.string()),
  },
  returns: v.object({
    stopped: v.boolean(),
    promptContent: v.optional(v.any()),
    metadata: v.optional(vMetadata),
  }),
  handler: async (ctx, { threadId, assistantMessageId, userMessageId }) => {
    const ids = userMessageId ? [assistantMessageId, userMessageId] : [assistantMessageId];
    const [msgs, session] = await Promise.all([
      ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: ids,
        threadId,
      }),
      ctx.db
        .query("fxSessions")
        .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
        .unique(),
    ]);
    const assistantMsg = msgs[0];
    const promptMsg = userMessageId ? msgs[1] : null;
    return {
      stopped: !assistantMsg || assistantMsg.status !== "pending",
      ...(promptMsg?.message?.content !== undefined
        ? { promptContent: promptMsg.message.content }
        : {}),
      ...(session?.metadata !== undefined ? { metadata: session.metadata } : {}),
    };
  },
});

export const run = defineWorkflow(components.workflow, {
  args: {
    ...turnArgs,
    stepIndex: v.optional(v.number()),
    resume: v.optional(v.boolean()),
    outputContinuations: v.optional(v.number()),
    accumulated: v.optional(v.string()),
  },
  returns: runOutcome,
}).handler(async (step, { runStepHandle, ...args }): Promise<RunOutcome> => {
  const stepFn = runStepHandle as RunStepHandle;
  let stepIndex = args.stepIndex ?? 0;
  let resume = args.resume ?? false;
  let outputContinuations = args.outputContinuations ?? 0;
  let accumulated = args.accumulated ?? "";

  for (let i = 0; i < STEPS_PER_WORKFLOW; i++) {
    const out: StepOutcome = await step.runAction(
      stepFn,
      {
        userId: args.userId,
        threadId: args.threadId,
        userMessageId: args.userMessageId,
        assistantMessageId: args.assistantMessageId,
        order: args.order,
        stepIndex,
        resume,
        outputContinuations,
        ...(accumulated ? { accumulated } : {}),
      },
      { retry: { maxAttempts: 3, initialBackoffMs: 1_000, base: 2 } },
    );
    if (out.kind !== "continue") return { kind: "done" };
    stepIndex = out.nextStepIndex;
    resume = out.resume;
    outputContinuations = out.outputContinuations;
    accumulated = out.accumulated;
  }

  return { kind: "handoff", stepIndex, resume, outputContinuations, accumulated };
});

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turnArgs) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context }): Promise<null> => {
    await ctx.scheduler.runAfter(86_400_000, components.workflow.workflow.cleanup, { workflowId });
    if (result.kind === "success") {
      const value = result.returnValue as RunOutcome | undefined;
      if (value?.kind === "handoff") {
        const [msg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, {
          messageIds: [context.assistantMessageId],
          threadId: context.threadId,
        });
        if (msg?.status === "pending") {
          await start(
            ctx,
            internal.workflow.run,
            {
              ...context,
              stepIndex: value.stepIndex,
              resume: value.resume,
              outputContinuations: value.outputContinuations,
              ...(value.accumulated ? { accumulated: value.accumulated } : {}),
            },
            { startAsync: true, onComplete: internal.workflow.finished, context },
          );
        }
      }
      return null;
    }

    await abortStream(ctx, components.agent, {
      threadId: context.threadId,
      order: context.order,
      reason: FAIL_TEXT,
    }).catch(() => {});
    await finalizeMessage(ctx, {
      threadId: context.threadId,
      assistantMessageId: context.assistantMessageId,
      status: "failed",
      content: FAIL_TEXT,
      error: FAIL_TEXT,
    });
    return null;
  },
});

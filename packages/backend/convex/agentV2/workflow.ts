import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation } from "../_generated/server";
import {
  getSandboxProvider,
  getSandboxRow,
  READY_SANDBOX_STATES,
  sandboxRefFor,
  scheduleStopSandbox,
} from "../agent/sandboxProvider";

const { workflow, agentV2 } = components;
const IDLE_SANDBOX_GRACE_MS = 5 * 60_000;

export const turnArgs = {
  userId: v.id("users"),
  threadId: v.string(),
  promptMessageId: v.string(),
  order: v.number(),
  runSeq: v.number(),
};

export const processTurn = defineWorkflow(workflow, {
  args: turnArgs,
  returns: v.null(),
}).handler(async (step, args) => {
  let current: {
    userId: Id<"users">;
    threadId: string;
    promptMessageId: string;
    order: number;
    runSeq: number;
    resume: boolean;
    stepIndex: number;
    nudge?: boolean;
  } = {
    ...args,
    resume: false,
    stepIndex: 0,
  };

  for (;;) {
    const out = await step.runAction(internal.agentV2.runner.runStep, current, {
      retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 },
    });
    if (out.kind === "failed") throw new Error(out.error || "Generation failed");
    if (out.kind === "done") break;
    current = {
      userId: args.userId,
      threadId: args.threadId,
      promptMessageId: out.promptMessageId,
      order: out.order,
      runSeq: args.runSeq,
      resume: out.resume,
      stepIndex: out.nextStepIndex,
      ...(out.nudge && { nudge: true }),
    };
  }
  return null;
});

export const finished = internalMutation({
  args: {
    workflowId: vWorkflowId,
    result: vResultValidator,
    context: v.object(turnArgs),
  },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context }) => {
    await ctx.scheduler.runAfter(86_400_000, workflow.workflow.cleanup, { workflowId });

    const outcome: "success" | "canceled" | "failed" =
      result.kind === "success"
        ? "success"
        : result.kind === "canceled"
          ? "canceled"
          : "failed";
    const errorMessage = result.kind === "failed" ? result.error : undefined;

    const decision = await ctx.runMutation(agentV2.lib.onWorkflowFinished, {
      threadId: context.threadId,
      runSeq: context.runSeq,
      outcome,
      ...(errorMessage && { errorMessage }),
    });

    if (decision.action === "handoff") {
      const nextContext = {
        userId: context.userId,
        threadId: decision.threadId,
        promptMessageId: decision.nextPromptMessageId,
        order: decision.nextOrder,
        runSeq: decision.nextRunSeq,
      };
      const nextWorkflowId = await start(ctx, internal.agentV2.workflow.processTurn, nextContext, {
        startAsync: true,
        onComplete: internal.agentV2.workflow.finished,
        context: nextContext,
      });
      await ctx.runMutation(agentV2.lib.bindWorkflow, {
        threadId: decision.threadId,
        runSeq: decision.nextRunSeq,
        workflowId: nextWorkflowId,
      });
      return null;
    }

    if (decision.action === "idle") {
      await ctx.scheduler.runAfter(
        IDLE_SANDBOX_GRACE_MS,
        internal.agentV2.workflow.stopSandboxIfIdle,
        {
          userId: context.userId,
          threadId: decision.threadId,
          finishedAt: decision.finishedAt,
        },
      );
    }

    return null;
  },
});

export const stopSandboxIfIdle = internalMutation({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    finishedAt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { userId, threadId, finishedAt }) => {
    const state = await ctx.runQuery(agentV2.lib.getThreadState, { threadId });
    if (state && (state.status !== "idle" || state.lastTurnFinishedAt !== finishedAt)) {
      return null;
    }
    const provider = getSandboxProvider();
    const ref = sandboxRefFor(userId, provider);
    if (READY_SANDBOX_STATES.has((await getSandboxRow(ctx, ref, provider))?.state ?? "")) {
      await scheduleStopSandbox(ctx, ref, provider);
    }
    await ctx.scheduler.runAfter(0, internal.metering.flushSandboxBilling, { userId });
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});

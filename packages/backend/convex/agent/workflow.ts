import { abortStream, saveMessage } from "@convex-dev/agent";
import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { QueryCtx } from "../_generated/server";
import { internalMutation } from "../functions";
import { agentThread } from "../machines";
import { getSandboxProvider, getSandboxRow, READY_SANDBOX_STATES, sandboxRefFor, scheduleStopSandbox } from "./sandboxProvider";

const { agent: agentComp, workflow } = components;
const turn = { userId: v.id("users"), promptMessageId: v.string(), order: v.number() },
  FAIL = "Generation failed",
  READY = READY_SANDBOX_STATES,
  IDLE_SANDBOX_GRACE_MS = 5 * 60_000;
const latestMsg = async (ctx: Pick<QueryCtx, "runQuery">, threadId: string, upToAndIncludingMessageId?: string) =>
  (
    await ctx.runQuery(agentComp.messages.listMessagesByThreadId, {
      threadId,
      ...(upToAndIncludingMessageId && { upToAndIncludingMessageId }),
      order: "desc",
      paginationOpts: { cursor: null, numItems: 1 },
    })
  ).page[0];

export const processMessage = defineWorkflow(workflow, { args: turn, returns: v.null() }).handler(async (step, args) => {
  let current: { userId: typeof args.userId; promptMessageId: string; order: number; resume: boolean; stepIndex: number; nudge?: boolean } = {
    ...args,
    resume: false,
    stepIndex: 0,
  };
  for (;;) {
    const out = await step.runAction(internal.agent.fxRunner.runTurn, current, { retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 } });
    if (out.kind === "failed") throw new Error(FAIL);
    if (out.kind === "done") break;
    current = {
      userId: args.userId,
      promptMessageId: out.promptMessageId,
      order: out.order,
      resume: out.resume,
      stepIndex: out.nextStepIndex,
      ...(out.nudge && { nudge: true }),
    };
  }
  return null;
});

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turn) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { userId, order, promptMessageId } }) => {
    await ctx.scheduler.runAfter(86_400_000, workflow.workflow.cleanup, { workflowId });
    const row = await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    const activeOrder = row && row.state.kind !== "idle" ? row.state.activeOrder : order;
    if (result.kind !== "success") {
      if (row) {
        await abortStream(ctx, agentComp, { threadId: row.threadId, order: activeOrder, reason: FAIL });
        const latest = await latestMsg(ctx, row.threadId, activeOrder === order ? promptMessageId : undefined);
        if (latest?.order === activeOrder && (latest.message?.role === "user" || latest.message?.role === "tool")) {
          await saveMessage(ctx, agentComp, {
            threadId: row.threadId,
            order: activeOrder,
            message: { role: "assistant", content: FAIL },
            metadata: { status: "failed", error: FAIL },
          });
        }
        await agentThread.trySend(ctx, row._id, { type: "FAIL_TURN", workflowId });
      }
    } else if (row && row.state.kind !== "idle" && row.state.workflowId === workflowId) {
      const latest = await latestMsg(ctx, row.threadId);
      const steered =
        latest &&
        latest.order > activeOrder &&
        latest.order > row.state.stoppedThroughOrder &&
        latest.status === "success" &&
        latest.message?.role === "user"
          ? latest
          : undefined;
      if (steered) {
        const nextTurn = { userId, promptMessageId: steered._id, order: steered.order };
        const nextId = await start(ctx, internal.agent.workflow.processMessage, nextTurn, {
          startAsync: true,
          onComplete: internal.agent.workflow.finished,
          context: nextTurn,
        });
        await agentThread.send(ctx, row._id, {
          type: "HANDOFF_STEERED",
          workflowId,
          nextWorkflowId: nextId,
          activeOrder: steered.order,
        });
        return null;
      }
      await agentThread.trySend(ctx, row._id, { type: "COMPLETE_TURN", workflowId });
    }
    const finishedAt = Date.now();
    if (row) {
      await ctx.db.patch("agentThreads", row._id, { lastTurnFinishedAt: finishedAt });
      await ctx.scheduler.runAfter(IDLE_SANDBOX_GRACE_MS, internal.agent.workflow.stopSandboxIfIdle, {
        userId,
        finishedAt,
      });
    } else {
      const provider = getSandboxProvider();
      const ref = sandboxRefFor(userId, provider);
      if (READY.has((await getSandboxRow(ctx, ref, provider))?.state ?? "")) await scheduleStopSandbox(ctx, ref, provider);
      await ctx.scheduler.runAfter(0, internal.metering.flushSandboxBilling, { userId });
      await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    }
    return null;
  },
});

/** Stops or pauses the warm sandbox and revokes its ephemeral API key once the user has been idle for 5 minutes. */
export const stopSandboxIfIdle = internalMutation({
  args: { userId: v.id("users"), finishedAt: v.number() },
  returns: v.null(),
  handler: async (ctx, { userId, finishedAt }) => {
    const row = await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    if (row && (row.state.kind !== "idle" || row.lastTurnFinishedAt !== finishedAt)) return null;
    const provider = getSandboxProvider();
    const ref = sandboxRefFor(userId, provider);
    if (READY.has((await getSandboxRow(ctx, ref, provider))?.state ?? "")) {
      await scheduleStopSandbox(ctx, ref, provider);
    }
    await ctx.scheduler.runAfter(0, internal.metering.flushSandboxBilling, { userId });
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});

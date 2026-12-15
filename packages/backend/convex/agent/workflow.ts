import { abortStream, saveMessage } from "@convex-dev/agent";
import { Boat, type SandboxRef } from "@boatdev/convex";
import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { internalMutation, type MutationCtx } from "../_generated/server";

const { agent: agentComp, boat: boatComp, workflow } = components;
const boat = new Boat(boatComp);
const turn = { userId: v.id("users"), promptMessageId: v.string(), order: v.number() };
const fail = "Generation failed";
const SANDBOX_SNAPSHOT = "android-dual-emu";
const ready = new Set(["ready", "idle", "running"]);
const userRef = (userId: string): SandboxRef => ({ ownerId: userId, key: `${userId}:${SANDBOX_SNAPSHOT}` });

async function latestAt(ctx: MutationCtx, threadId: string, upToAndIncludingMessageId: string) {
  const paginationOpts = { cursor: null, numItems: 1 };
  const args = { threadId, upToAndIncludingMessageId, order: "desc" as const, paginationOpts };
  return (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, args)).page[0];
}

async function latestInThread(ctx: MutationCtx, threadId: string) {
  const paginationOpts = { cursor: null, numItems: 1 };
  const args = { threadId, order: "desc" as const, paginationOpts };
  return (await ctx.runQuery(agentComp.messages.listMessagesByThreadId, args)).page[0];
}

async function findSteeredUserMessage(
  ctx: MutationCtx,
  threadId: string,
  currentOrder: number,
  stoppedThroughOrder: number | undefined,
) {
  const latest = await latestInThread(ctx, threadId);
  if (!latest) return undefined;
  if (latest.order <= currentOrder) return undefined;
  if (stoppedThroughOrder !== undefined && latest.order <= stoppedThroughOrder) return undefined;
  if (latest.status !== "success" || latest.message?.role !== "user") return undefined;
  return latest;
}

export const processMessage = defineWorkflow(workflow, { args: turn, returns: v.null() }).handler(
  async (step, args) => {
    let current = { ...args, resume: false, stepIndex: 0 };
    const retry = { retry: { maxAttempts: 3, initialBackoffMs: 1000, base: 2 } };
    for (;;) {
      const outcome = await step.runAction(internal.agent.fxRunner.runTurn, current, retry);
      if (outcome.kind === "failed") throw new Error(fail);
      if (outcome.kind === "done") break;
      current = {
        userId: args.userId,
        promptMessageId: outcome.promptMessageId,
        order: outcome.order,
        resume: outcome.resume,
        stepIndex: outcome.nextStepIndex,
      };
    }
    return null;
  },
);

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turn) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context: { userId, order, promptMessageId } }) => {
    await ctx.scheduler.runAfter(86_400_000, workflow.workflow.cleanup, { workflowId });
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const activeOrder = row?.activeOrder ?? order;

    if (result.kind !== "success") {
      if (row) {
        const { threadId } = row;
        await abortStream(ctx, agentComp, { threadId, order: activeOrder, reason: fail });
        const latest =
          activeOrder === order
            ? await latestAt(ctx, threadId, promptMessageId)
            : await latestInThread(ctx, threadId);
        const message = { role: "assistant" as const, content: fail };
        const metadata = { status: "failed" as const, error: fail };
        if (latest && latest.order === activeOrder && (latest.message?.role === "user" || latest.message?.role === "tool")) {
          await saveMessage(ctx, agentComp, { threadId, order: activeOrder, message, metadata });
        }
        if (row.activeWorkflowId === workflowId) {
          await ctx.db.patch("agentThreads", row._id, {
            activeWorkflowId: undefined,
            activeOrder: undefined,
          });
        }
      }
      const ref = userRef(userId);
      if (ready.has((await boat.get(ctx, ref))?.state ?? "")) {
        await ctx.scheduler.runAfter(0, boatComp.lifecycle.stop, ref);
      }
      await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
      return null;
    }

    // Drain any steered user message that arrived in the race window between runTurn and finished.
    if (row && row.activeWorkflowId === workflowId) {
      const { threadId } = row;
      const steered = await findSteeredUserMessage(ctx, threadId, activeOrder, row.stoppedThroughOrder);
      if (steered) {
        const nextTurn = { userId, promptMessageId: steered._id, order: steered.order };
        const wf = internal.agent.workflow;
        const nextWorkflowId = await start(ctx, wf.processMessage, nextTurn, {
          startAsync: true,
          onComplete: wf.finished,
          context: nextTurn,
        });
        await ctx.db.patch("agentThreads", row._id, {
          activeWorkflowId: nextWorkflowId,
          activeOrder: steered.order,
        });
        return null;
      }
      await ctx.db.patch("agentThreads", row._id, {
        activeWorkflowId: undefined,
        activeOrder: undefined,
      });
    }

    const ref = userRef(userId);
    if (ready.has((await boat.get(ctx, ref))?.state ?? "")) {
      await ctx.scheduler.runAfter(0, boatComp.lifecycle.stop, ref);
    }
    await ctx.runMutation(internal.platformKeys.revokeSandboxApiKeys, { userId });
    return null;
  },
});

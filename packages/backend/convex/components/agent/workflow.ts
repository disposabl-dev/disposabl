import { abortStream, saveMessage, vUsage } from "@convex-dev/agent";
import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { createFunctionHandle, type FunctionHandle, type FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { query, type QueryCtx } from "./_generated/server.js";
import {
  FAIL_TEXT,
  MAX_STEERING_MESSAGES,
  PENDING_MESSAGES_CLEANUP_LIMIT,
  PENDING_TEXT,
  QUEUED_MESSAGES_PAGE_SIZE,
  WORKFLOW_CLEANUP_DELAY_MS,
  WORKFLOW_STEP_RETRY,
} from "./constants.js";
import { agentThread, findThreadRow, internalMutation, mutation } from "./machines.js";
import { vMetadata } from "./schema.js";

const vFinishReason = v.union(
  v.literal("stop"),
  v.literal("length"),
  v.literal("content-filter"),
  v.literal("tool-calls"),
  v.literal("error"),
  v.literal("other"),
  v.literal("unknown"),
  v.literal("interrupted"),
);
const turnArgs = {
  userId: v.string(),
  threadId: v.string(),
  userMessageId: v.string(),
  assistantMessageId: v.string(),
  order: v.number(),
  runStepHandle: v.string(),
};
type StepArgs = {
  userId: string;
  threadId: string;
  userMessageId: string;
  assistantMessageId: string;
  order: number;
  stepIndex: number;
  resume: boolean;
  outputContinuations: number;
};
type StepOutcome =
  | { kind: "done" }
  | {
      kind: "continue";
      userMessageId: string;
      assistantMessageId: string;
      order: number;
      nextStepIndex: number;
      resume: boolean;
      outputContinuations: number;
    };
const vStreamHandles = v.object({
  create: v.string(),
  heartbeat: v.string(),
  addDelta: v.string(),
  list: v.string(),
  finish: v.string(),
  fail: v.string(),
});
const createPendingAssistant = (
  ctx: Parameters<typeof saveMessage>[0],
  threadId: string,
  userId: string,
  order: number,
) =>
  saveMessage(ctx, components.agent, {
    threadId,
    userId,
    order,
    message: { role: "assistant", content: PENDING_TEXT },
    metadata: { status: "pending" },
  });
const abortOrder = (ctx: Parameters<typeof abortStream>[0], threadId: string, order: number) =>
  abortStream(ctx, components.agent, { threadId, order, reason: FAIL_TEXT }).catch(() => {});

export const commitStep = mutation({
  args: {
    userId: v.string(),
    threadId: v.string(),
    assistantMessageId: v.string(),
    order: v.number(),
    status: v.union(v.literal("success"), v.literal("failed")),
    content: v.union(v.string(), v.array(v.any())),
    error: v.optional(v.string()),
    model: v.optional(v.string()),
    provider: v.optional(v.string()),
    finishReason: v.optional(vFinishReason),
    usage: v.optional(vUsage),
    toolResults: v.optional(
      v.array(
        v.object({
          toolCallId: v.string(),
          toolName: v.string(),
          output: v.any(),
          isError: v.optional(v.boolean()),
        }),
      ),
    ),
    continuation: v.optional(v.object({ resume: v.boolean() })),
    activeOrder: v.optional(v.number()),
  },
  returns: v.object({ committed: v.boolean(), nextAssistantMessageId: v.optional(v.string()) }),
  handler: async (ctx, args) => {
    const [[msg], threadRow] = await Promise.all([
      ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: [args.assistantMessageId],
        threadId: args.threadId,
      }),
      findThreadRow(ctx, args.threadId),
    ]);
    if (
      !msg ||
      msg.status !== "pending" ||
      threadRow?.state.kind !== "running" ||
      threadRow.userId !== args.userId ||
      threadRow.state.assistantMessageId !== args.assistantMessageId ||
      threadRow.state.stoppedThroughOrder >= args.order
    )
      return { committed: false };
    await saveMessage(ctx, components.agent, {
      threadId: args.threadId,
      userId: args.userId,
      pendingMessageId: args.assistantMessageId,
      message: { role: "assistant", content: args.content },
      metadata: {
        status: args.status,
        ...(args.error !== undefined && { error: args.error }),
        ...(args.model !== undefined && { model: args.model }),
        ...(args.provider !== undefined && { provider: args.provider }),
        ...(args.finishReason !== undefined && { finishReason: args.finishReason }),
        ...(args.usage !== undefined && { usage: args.usage }),
      },
    });
    if (args.toolResults?.length) {
      await saveMessage(ctx, components.agent, {
        threadId: args.threadId,
        userId: args.userId,
        order: args.order,
        metadata: { status: "success" },
        message: {
          role: "tool",
          content: args.toolResults.map((r) => ({
            type: "tool-result" as const,
            toolCallId: r.toolCallId,
            toolName: r.toolName,
            output: r.isError
              ? typeof r.output === "string"
                ? { type: "error-text" as const, value: r.output }
                : { type: "error-json" as const, value: r.output as never }
              : typeof r.output === "string"
                ? { type: "text" as const, value: r.output }
                : { type: "json" as const, value: r.output as never },
          })),
        },
      });
    }
    if (args.continuation) {
      const nextOrder = args.activeOrder ?? args.order,
        next = await createPendingAssistant(ctx, args.threadId, args.userId, nextOrder);
      await agentThread.send(ctx, threadRow._id, {
        type: "ADVANCE_STEP",
        activeOrder: nextOrder,
        assistantMessageId: next.messageId,
        continuation: {
          previousAssistantMessageId: args.assistantMessageId,
          resume: args.continuation.resume,
        },
      });
      return { committed: true, nextAssistantMessageId: next.messageId };
    }
    if (args.activeOrder !== undefined && args.activeOrder > args.order)
      await agentThread.trySend(ctx, threadRow._id, {
        type: "ADVANCE_STEP",
        activeOrder: args.activeOrder,
        assistantMessageId: args.assistantMessageId,
      });
    return { committed: true };
  },
});

async function queuedMessages(ctx: QueryCtx, threadId: string, afterOrder: number) {
  const queued: { id: string; order: number; content: unknown }[] = [];
  for (let cursor: string | null = null; ;) {
    const page: FunctionReturnType<typeof components.agent.messages.listMessagesByThreadId> =
      await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
        threadId,
        order: "desc",
        statuses: ["success"],
        excludeToolMessages: true,
        paginationOpts: { cursor, numItems: QUEUED_MESSAGES_PAGE_SIZE },
      });
    for (const m of page.page) {
      if (m.order <= afterOrder) return queued.reverse();
      if (m.message?.role === "user")
        queued.push({ id: m._id, order: m.order, content: m.message.content });
    }
    if (page.isDone) return queued.reverse();
    cursor = page.continueCursor;
  }
}

export const getTurnContext = query({
  args: {
    threadId: v.string(),
    assistantMessageId: v.string(),
    userMessageId: v.optional(v.string()),
    afterOrder: v.optional(v.number()),
    includeStreams: v.optional(v.boolean()),
  },
  returns: v.object({
    stopped: v.boolean(),
    replay: v.optional(
      v.object({
        assistantMessageId: v.string(),
        order: v.number(),
        resume: v.boolean(),
        userMessageId: v.optional(v.string()),
      }),
    ),
    promptContent: v.optional(v.any()),
    metadata: v.optional(vMetadata),
    streams: v.optional(vStreamHandles),
    queuedUserMessages: v.array(
      v.object({ id: v.string(), order: v.number(), content: v.string() }),
    ),
  }),
  handler: async (
    ctx,
    { threadId, assistantMessageId, userMessageId, afterOrder, includeStreams },
  ) => {
    const [[assistantMsg, promptMsg], threadRow] = await Promise.all([
      ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: userMessageId ? [assistantMessageId, userMessageId] : [assistantMessageId],
        threadId,
      }),
      findThreadRow(ctx, threadId),
    ]);
    const state = threadRow?.state,
      stoppedThrough = state?.stoppedThroughOrder ?? -1;
    const stopped =
      !assistantMsg ||
      assistantMsg.status !== "pending" ||
      state?.kind !== "running" ||
      state.assistantMessageId !== assistantMessageId ||
      stoppedThrough >= assistantMsg.order;
    let replay:
      | { assistantMessageId: string; order: number; resume: boolean; userMessageId?: string }
      | undefined;
    if (
      state?.kind === "running" &&
      state.continuation?.previousAssistantMessageId === assistantMessageId
    ) {
      const activeUserMsg = (await queuedMessages(ctx, threadId, state.activeOrder - 1)).find(
        (m) => m.order === state.activeOrder,
      );
      replay = {
        assistantMessageId: state.assistantMessageId,
        order: state.activeOrder,
        resume: state.continuation.resume,
        ...(activeUserMsg && { userMessageId: activeUserMsg.id }),
      };
    }
    const queuedUserMessages = [];
    if (!stopped && afterOrder !== undefined) {
      for (const m of await queuedMessages(ctx, threadId, Math.max(afterOrder, stoppedThrough))) {
        if (typeof m.content !== "string") break;
        queuedUserMessages.push({ ...m, content: m.content });
        if (queuedUserMessages.length === MAX_STEERING_MESSAGES) break;
      }
    }
    let streams:
      | {
          create: string;
          heartbeat: string;
          addDelta: string;
          list: string;
          finish: string;
          fail: string;
        }
      | undefined;
    if (includeStreams && !stopped && !replay) {
      const [create, heartbeat, addDelta, list, finish, fail] = await Promise.all([
        createFunctionHandle(components.agent.streams.create),
        createFunctionHandle(components.agent.streams.heartbeat),
        createFunctionHandle(components.agent.streams.addDelta),
        createFunctionHandle(components.agent.streams.list),
        createFunctionHandle(components.agent.streams.finish),
        createFunctionHandle(components.agent.streams.fail),
      ]);
      streams = { create, heartbeat, addDelta, list, finish, fail };
    }
    return {
      stopped,
      replay,
      ...(promptMsg?.message?.content !== undefined && {
        promptContent: promptMsg.message.content,
      }),
      ...(threadRow?.metadata !== undefined && { metadata: threadRow.metadata }),
      ...(streams !== undefined && { streams }),
      queuedUserMessages,
    };
  },
});

export const run = defineWorkflow(components.workflow, {
  args: turnArgs,
  returns: v.null(),
}).handler(async (step, { runStepHandle, ...initial }) => {
  const stepFn = runStepHandle as FunctionHandle<"action", StepArgs, StepOutcome>;
  for (
    let current: StepArgs = { ...initial, stepIndex: 0, resume: false, outputContinuations: 0 };
    ;
  ) {
    const out: StepOutcome = await step.runAction(stepFn, current, { retry: WORKFLOW_STEP_RETRY });
    if (out.kind !== "continue") break;
    current = {
      userId: initial.userId,
      threadId: initial.threadId,
      userMessageId: out.userMessageId,
      assistantMessageId: out.assistantMessageId,
      order: out.order,
      stepIndex: out.nextStepIndex,
      resume: out.resume,
      outputContinuations: out.outputContinuations,
    };
  }
  return null;
});

export const finished = internalMutation({
  args: { workflowId: vWorkflowId, result: vResultValidator, context: v.object(turnArgs) },
  returns: v.null(),
  handler: async (ctx, { workflowId, result, context }) => {
    await ctx.scheduler.runAfter(WORKFLOW_CLEANUP_DELAY_MS, components.workflow.workflow.cleanup, {
      workflowId,
    });
    const threadRow = await findThreadRow(ctx, context.threadId);
    if (!threadRow || threadRow.state.kind === "idle" || threadRow.state.workflowId !== workflowId)
      return null;
    if (result.kind !== "success") {
      await abortOrder(ctx, context.threadId, context.order);
      for (const p of (
        await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
          threadId: context.threadId,
          order: "desc",
          statuses: ["pending"],
          paginationOpts: { cursor: null, numItems: PENDING_MESSAGES_CLEANUP_LIMIT },
        })
      ).page) {
        await abortOrder(ctx, context.threadId, p.order);
        await ctx.runMutation(components.agent.messages.finalizeMessage, {
          messageId: p._id,
          result: { status: "failed", error: FAIL_TEXT },
        });
      }
    }
    const [queued] = await queuedMessages(
      ctx,
      context.threadId,
      Math.max(threadRow.state.activeOrder, threadRow.state.stoppedThroughOrder),
    );
    if (queued) {
      const nextAssistant = await createPendingAssistant(
        ctx,
        context.threadId,
        context.userId,
        queued.order,
      );
      const nextTurn = {
        userId: context.userId,
        threadId: context.threadId,
        userMessageId: queued.id,
        assistantMessageId: nextAssistant.messageId,
        order: queued.order,
        runStepHandle: context.runStepHandle,
      };
      const nextWorkflowId = await start(ctx, internal.workflow.run, nextTurn, {
        startAsync: true,
        onComplete: internal.workflow.finished,
        context: nextTurn,
      });
      await agentThread.send(ctx, threadRow._id, {
        type: "HANDOFF_QUEUED",
        workflowId,
        nextWorkflowId,
        activeOrder: queued.order,
        assistantMessageId: nextAssistant.messageId,
      });
      return null;
    }
    await agentThread.trySend(ctx, threadRow._id, {
      type: result.kind === "success" ? "COMPLETE_TURN" : "FAIL_TURN",
      workflowId,
    });
    return null;
  },
});

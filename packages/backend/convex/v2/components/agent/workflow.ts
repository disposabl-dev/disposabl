import { abortStream, saveMessage, vUsage } from "@convex-dev/agent";
import { defineWorkflow, start, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import { createFunctionHandle, type FunctionHandle, type FunctionReturnType } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { agentThread, internalMutation, mutation } from "./machines.js";
import { vMetadata } from "./schema.js";

const FAIL_TEXT = "Generation failed";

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

type RunStepHandle = FunctionHandle<"action", StepArgs, StepOutcome>;

const vToolResultInput = v.object({
  toolCallId: v.string(),
  toolName: v.string(),
  output: v.any(),
  isError: v.optional(v.boolean()),
});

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
    toolResults: v.optional(v.array(vToolResultInput)),
    continuation: v.optional(v.object({ resume: v.boolean() })),
    activeOrder: v.optional(v.number()),
  },
  returns: v.object({
    committed: v.boolean(),
    nextAssistantMessageId: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const [[msg], threadRow] = await Promise.all([
      ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: [args.assistantMessageId],
        threadId: args.threadId,
      }),
      ctx.db
        .query("agentThreads")
        .withIndex("by_threadId", (q) => q.eq("threadId", args.threadId))
        .unique(),
    ]);
    if (!msg || msg.status !== "pending") return { committed: false };
    if (
      threadRow?.state.kind !== "running" ||
      threadRow.userId !== args.userId ||
      threadRow.state.assistantMessageId !== args.assistantMessageId ||
      threadRow.state.stoppedThroughOrder >= args.order
    ) {
      return { committed: false };
    }

    await saveMessage(ctx, components.agent, {
      threadId: args.threadId,
      userId: args.userId,
      pendingMessageId: args.assistantMessageId,
      message: { role: "assistant", content: args.content },
      metadata: {
        status: args.status,
        ...(args.error !== undefined ? { error: args.error } : {}),
        ...(args.model !== undefined ? { model: args.model } : {}),
        ...(args.provider !== undefined ? { provider: args.provider } : {}),
        ...(args.finishReason !== undefined ? { finishReason: args.finishReason } : {}),
        ...(args.usage !== undefined ? { usage: args.usage } : {}),
      },
    });

    if (args.toolResults && args.toolResults.length > 0) {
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
      const next = await saveMessage(ctx, components.agent, {
        threadId: args.threadId,
        userId: args.userId,
        order: args.activeOrder ?? args.order,
        message: { role: "assistant", content: "" },
        metadata: { status: "pending" },
      });
      await agentThread.send(ctx, threadRow._id, {
        type: "ADVANCE_STEP",
        activeOrder: args.activeOrder ?? args.order,
        assistantMessageId: next.messageId,
        continuation: {
          previousAssistantMessageId: args.assistantMessageId,
          resume: args.continuation.resume,
        },
      });
      return { committed: true, nextAssistantMessageId: next.messageId };
    }

    if (args.activeOrder !== undefined && args.activeOrder > args.order) {
      await agentThread.trySend(ctx, threadRow._id, {
        type: "ADVANCE_STEP",
        activeOrder: args.activeOrder,
        assistantMessageId: args.assistantMessageId,
      });
    }

    return { committed: true };
  },
});

// The store exposes a descending cursor but no lower order bound. Walk to the
// consumed boundary before choosing the oldest messages for steering or handoff.
async function queuedMessages(ctx: QueryCtx, threadId: string, afterOrder: number) {
  const queued: { id: string; order: number; content: unknown }[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: FunctionReturnType<typeof components.agent.messages.listMessagesByThreadId> =
      await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
        threadId,
        order: "desc",
        statuses: ["success"],
        excludeToolMessages: true,
        paginationOpts: { cursor, numItems: 16 },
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

const vStreamHandles = v.object({
  create: v.string(),
  heartbeat: v.string(),
  addDelta: v.string(),
  list: v.string(),
  finish: v.string(),
  fail: v.string(),
});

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
      v.object({ assistantMessageId: v.string(), order: v.number(), resume: v.boolean() }),
    ),
    promptContent: v.optional(v.any()),
    metadata: v.optional(vMetadata),
    streams: v.optional(vStreamHandles),
    queuedUserMessages: v.array(
      v.object({
        id: v.string(),
        order: v.number(),
        content: v.string(),
      }),
    ),
  }),
  handler: async (
    ctx,
    { threadId, assistantMessageId, userMessageId, afterOrder, includeStreams },
  ) => {
    const ids = userMessageId ? [assistantMessageId, userMessageId] : [assistantMessageId];
    const [msgs, threadRow] = await Promise.all([
      ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: ids,
        threadId,
      }),
      ctx.db
        .query("agentThreads")
        .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
        .unique(),
    ]);
    const assistantMsg = msgs[0];
    const promptMsg = userMessageId ? msgs[1] : null;
    const stoppedThrough = threadRow?.state.stoppedThroughOrder ?? -1;
    const stopped =
      !assistantMsg ||
      assistantMsg.status !== "pending" ||
      threadRow?.state.kind !== "running" ||
      threadRow.state.assistantMessageId !== assistantMessageId ||
      stoppedThrough >= assistantMsg.order;
    const state = threadRow?.state;
    // A committed handoff can outlive the action that reported it to workflow.
    const replay =
      state?.kind === "running" && state.continuation?.previousAssistantMessageId === assistantMessageId
        ? {
            assistantMessageId: state.assistantMessageId,
            order: state.activeOrder,
            resume: state.continuation.resume,
          }
        : undefined;
    const queuedUserMessages = [];
    if (!stopped && afterOrder !== undefined) {
      for (const message of await queuedMessages(ctx, threadId, Math.max(afterOrder, stoppedThrough))) {
        // Steering is text-only. The first file and everything behind it need
        // to stay in order for the full prompt builder at workflow handoff.
        if (typeof message.content !== "string") break;
        queuedUserMessages.push({ ...message, content: message.content });
        if (queuedUserMessages.length === 10) break;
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
      ...(promptMsg?.message?.content !== undefined ? { promptContent: promptMsg.message.content } : {}),
      ...(threadRow?.metadata !== undefined ? { metadata: threadRow.metadata } : {}),
      ...(streams !== undefined ? { streams } : {}),
      queuedUserMessages,
    };
  },
});

export const run = defineWorkflow(components.workflow, {
  args: turnArgs,
  returns: v.null(),
}).handler(async (step, { runStepHandle, ...initial }) => {
  const stepFn = runStepHandle as RunStepHandle;
  let current: StepArgs = {
    ...initial,
    stepIndex: 0,
    resume: false,
    outputContinuations: 0,
  };

  for (;;) {
    const out: StepOutcome = await step.runAction(stepFn, current, {
      retry: { maxAttempts: 3, initialBackoffMs: 1_000, base: 2 },
    });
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
    await ctx.scheduler.runAfter(86_400_000, components.workflow.workflow.cleanup, { workflowId });

    const threadRow = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", context.threadId))
      .unique();

    if (!threadRow || threadRow.state.kind === "idle" || threadRow.state.workflowId !== workflowId)
      return null;
    if (result.kind !== "success") {
      await abortStream(ctx, components.agent, {
        threadId: context.threadId,
        order: context.order,
        reason: FAIL_TEXT,
      }).catch(() => {});

      const pendingPage = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
        threadId: context.threadId,
        order: "desc",
        statuses: ["pending"],
        paginationOpts: { cursor: null, numItems: 5 },
      });
      for (const pending of pendingPage.page) {
        await abortStream(ctx, components.agent, {
          threadId: context.threadId,
          order: pending.order,
          reason: FAIL_TEXT,
        }).catch(() => {});
        await ctx.runMutation(components.agent.messages.finalizeMessage, {
          messageId: pending._id,
          result: { status: "failed", error: FAIL_TEXT },
        });
      }
    }

    {
      const activeState = threadRow.state;
      const [queued] = await queuedMessages(
        ctx,
        context.threadId,
        Math.max(activeState.activeOrder, activeState.stoppedThroughOrder),
      );
      if (queued) {
        const nextAssistant = await saveMessage(ctx, components.agent, {
          threadId: context.threadId,
          userId: context.userId,
          order: queued.order,
          message: { role: "assistant", content: "" },
          metadata: { status: "pending" },
        });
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
    }

    return null;
  },
});

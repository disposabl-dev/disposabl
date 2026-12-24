import { abortStream, saveMessage, vUsage } from "@convex-dev/agent";
import { defineWorkflow, vResultValidator, vWorkflowId } from "@convex-dev/workflow";
import type { FunctionHandle } from "convex/server";
import { v } from "convex/values";
import { components } from "./_generated/api.js";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server.js";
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

async function commitStepHandler(
  ctx: Pick<MutationCtx, "runQuery" | "runMutation">,
  args: {
    userId: string;
    threadId: string;
    assistantMessageId: string;
    order: number;
    status: "success" | "failed";
    content: string | Array<any>;
    error?: string;
    model?: string;
    provider?: string;
    finishReason?:
      | "stop"
      | "length"
      | "content-filter"
      | "tool-calls"
      | "error"
      | "other"
      | "unknown"
      | "interrupted";
    usage?: {
      promptTokens?: number;
      completionTokens?: number;
      totalTokens?: number;
      reasoningTokens?: number;
      cachedInputTokens?: number;
    };
    toolResults?: Array<{
      toolCallId: string;
      toolName: string;
      output: unknown;
      isError?: boolean;
    }>;
    createNextPending?: boolean;
    nextOrder?: number;
  },
): Promise<{ committed: boolean; nextAssistantMessageId?: string }> {
  const [msg] = await ctx.runQuery(components.agent.messages.getMessagesByIds, {
    messageIds: [args.assistantMessageId],
    threadId: args.threadId,
  });
  if (!msg || msg.status !== "pending") return { committed: false };

  await ctx.runMutation(components.agent.messages.updateMessage, {
    messageId: args.assistantMessageId,
    patch: {
      status: args.status,
      ...(args.error !== undefined ? { error: args.error } : {}),
      ...(args.model !== undefined ? { model: args.model } : {}),
      ...(args.provider !== undefined ? { provider: args.provider } : {}),
      ...(args.finishReason !== undefined ? { finishReason: args.finishReason } : {}),
      ...(args.usage !== undefined ? { usage: args.usage } : {}),
      message: { role: "assistant", content: args.content },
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

  if (args.createNextPending) {
    const next = await saveMessage(ctx, components.agent, {
      threadId: args.threadId,
      userId: args.userId,
      order: args.nextOrder ?? args.order,
      message: { role: "assistant", content: "" },
      metadata: { status: "pending" },
    });
    return { committed: true, nextAssistantMessageId: next.messageId };
  }

  return { committed: true };
}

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
    createNextPending: v.optional(v.boolean()),
    nextOrder: v.optional(v.number()),
  },
  returns: v.object({
    committed: v.boolean(),
    nextAssistantMessageId: v.optional(v.string()),
  }),
  handler: commitStepHandler,
});

export const getTurnContext = query({
  args: {
    threadId: v.string(),
    assistantMessageId: v.string(),
    userMessageId: v.optional(v.string()),
    afterOrder: v.optional(v.number()),
  },
  returns: v.object({
    stopped: v.boolean(),
    promptContent: v.optional(v.any()),
    metadata: v.optional(vMetadata),
    queuedUserMessages: v.array(
      v.object({
        id: v.string(),
        order: v.number(),
        content: v.any(),
      }),
    ),
  }),
  handler: async (ctx, { threadId, assistantMessageId, userMessageId, afterOrder }) => {
    const ids = userMessageId ? [assistantMessageId, userMessageId] : [assistantMessageId];
    const [msgs, session, recent] = await Promise.all([
      ctx.runQuery(components.agent.messages.getMessagesByIds, {
        messageIds: ids,
        threadId,
      }),
      ctx.db
        .query("fxSessions")
        .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
        .unique(),
      afterOrder !== undefined
        ? ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
            threadId,
            order: "desc",
            statuses: ["success"],
            paginationOpts: { cursor: null, numItems: 10 },
          })
        : Promise.resolve(null),
    ]);
    const assistantMsg = msgs[0];
    const promptMsg = userMessageId ? msgs[1] : null;
    const queuedUserMessages = recent
      ? recent.page
          .filter((m) => m.message?.role === "user" && m.order > afterOrder!)
          .sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder)
          .map((m) => ({ id: m._id, order: m.order, content: m.message!.content }))
      : [];
    return {
      stopped: !assistantMsg || assistantMsg.status !== "pending",
      ...(promptMsg?.message?.content !== undefined
        ? { promptContent: promptMsg.message.content }
        : {}),
      ...(session?.metadata !== undefined ? { metadata: session.metadata } : {}),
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
    if (result.kind === "success") return null;

    await abortStream(ctx, components.agent, {
      threadId: context.threadId,
      order: context.order,
      reason: FAIL_TEXT,
    }).catch(() => {});

    const recent = await ctx.runQuery(components.agent.messages.listMessagesByThreadId, {
      threadId: context.threadId,
      order: "desc",
      statuses: ["pending"],
      paginationOpts: { cursor: null, numItems: 5 },
    });
    for (const pending of recent.page) {
      await abortStream(ctx, components.agent, {
        threadId: context.threadId,
        order: pending.order,
        reason: FAIL_TEXT,
      }).catch(() => {});
      await commitStepHandler(ctx, {
        userId: context.userId,
        threadId: context.threadId,
        assistantMessageId: pending._id,
        order: pending.order,
        status: "failed",
        content: FAIL_TEXT,
        error: FAIL_TEXT,
        finishReason: "error",
      });
    }
    return null;
  },
});

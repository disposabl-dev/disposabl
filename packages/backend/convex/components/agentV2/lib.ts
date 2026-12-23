import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import {
  attachmentValidator,
  messageStatus,
  threadStatus,
  toolStepValidator,
  verificationSummaryValidator,
} from "./schema";
import {
  computeStopBoundary,
  isOrderHalted,
  normalizeThreadKey,
  resolveTerminalAssistantStatus,
  STOPPED_REASON,
} from "./state";

async function findThread(
  ctx: Pick<QueryCtx, "db">,
  userId: string,
  threadKey?: string,
) {
  const key = normalizeThreadKey(threadKey);
  return ctx.db
    .query("threads")
    .withIndex("by_userId_and_threadKey", (q) => q.eq("userId", userId).eq("threadKey", key))
    .unique();
}

async function ensureAssistantMessage(
  ctx: MutationCtx,
  params: {
    threadId: Id<"threads">;
    userId: string;
    order: number;
    status: "queued" | "streaming" | "completed" | "stopped" | "failed";
    now: number;
    model?: string;
  },
) {
  const existing = await ctx.db
    .query("messages")
    .withIndex("by_threadId_and_order", (q) =>
      q.eq("threadId", params.threadId).eq("order", params.order).eq("role", "assistant"),
    )
    .unique();
  if (existing) return existing;
  const id = await ctx.db.insert("messages", {
    threadId: params.threadId,
    userId: params.userId,
    order: params.order,
    role: "assistant",
    status: params.status,
    text: "",
    attachments: [],
    toolSteps: [],
    ...(params.model && { model: params.model }),
    createdAt: params.now,
    updatedAt: params.now,
  });
  return (await ctx.db.get("messages", id))!;
}

export const sendMessage = mutation({
  args: {
    userId: v.string(),
    threadKey: v.optional(v.string()),
    text: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentValidator)),
    model: v.optional(v.string()),
  },
  returns: v.object({
    threadId: v.id("threads"),
    userMessageId: v.id("messages"),
    assistantMessageId: v.optional(v.id("messages")),
    order: v.number(),
    steered: v.boolean(),
    shouldStartWorkflow: v.boolean(),
    runSeq: v.number(),
  }),
  handler: async (ctx, args) => {
    const cleanText = args.text?.trim() ?? "";
    const attachments = args.attachments ?? [];
    if (!cleanText && attachments.length === 0) {
      throw new ConvexError("Message cannot be empty.");
    }
    const now = Date.now();
    const key = normalizeThreadKey(args.threadKey);
    let thread = await findThread(ctx, args.userId, key);
    if (!thread) {
      const threadId = await ctx.db.insert("threads", {
        userId: args.userId,
        threadKey: key,
        status: "idle",
        activeRunSeq: 0,
        nextOrder: 1,
        lastUserOrder: 0,
        stoppedThroughOrder: 0,
        ...(args.model && { model: args.model }),
        lastInputTokens: 0,
        lastCachedInputTokens: 0,
        lastOutputTokens: 0,
        lastCostUsd: 0,
        totalInputTokens: 0,
        totalCachedInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
        createdAt: now,
        updatedAt: now,
      });
      thread = (await ctx.db.get("threads", threadId))!;
    }

    const order = thread.nextOrder;
    const userMessageId = await ctx.db.insert("messages", {
      threadId: thread._id,
      userId: args.userId,
      order,
      role: "user",
      status: "completed",
      text: cleanText,
      attachments,
      toolSteps: [],
      createdAt: now,
      updatedAt: now,
      completedAt: now,
    });

    const steered = thread.status !== "idle";
    await ctx.db.insert("events", {
      threadId: thread._id,
      userId: args.userId,
      ts: now,
      category: "agent",
      event: "prompt_sent",
      data: {
        userMessageId,
        order,
        steered,
        threadStatus: thread.status,
        messageLength: cleanText.length,
        attachmentCount: attachments.length,
      },
    });

    if (steered) {
      await ctx.db.patch("threads", thread._id, {
        nextOrder: order + 1,
        lastUserOrder: order,
        updatedAt: now,
      });
      return {
        threadId: thread._id,
        userMessageId,
        order,
        steered: true,
        shouldStartWorkflow: false,
        runSeq: thread.activeRunSeq,
      };
    }

    const nextRunSeq = thread.activeRunSeq + 1;
    await ctx.db.patch("threads", thread._id, {
      status: "running",
      activeOrder: order,
      activeRunSeq: nextRunSeq,
      activeWorkflowId: undefined,
      nextOrder: order + 1,
      lastUserOrder: order,
      lastError: undefined,
      ...(args.model && { model: args.model }),
      updatedAt: now,
    });

    const assistant = await ensureAssistantMessage(ctx, {
      threadId: thread._id,
      userId: args.userId,
      order,
      status: "queued",
      now,
      model: args.model ?? thread.model,
    });

    return {
      threadId: thread._id,
      userMessageId,
      assistantMessageId: assistant._id,
      order,
      steered: false,
      shouldStartWorkflow: true,
      runSeq: nextRunSeq,
    };
  },
});

export const bindWorkflow = mutation({
  args: {
    threadId: v.id("threads"),
    runSeq: v.number(),
    workflowId: v.string(),
  },
  returns: v.boolean(),
  handler: async (ctx, { threadId, runSeq, workflowId }) => {
    const thread = await ctx.db.get("threads", threadId);
    if (!thread || thread.activeRunSeq !== runSeq || thread.status === "idle") {
      return false;
    }
    await ctx.db.patch("threads", threadId, {
      activeWorkflowId: workflowId,
      updatedAt: Date.now(),
    });
    return true;
  },
});

export const stopMessage = mutation({
  args: {
    userId: v.string(),
    threadKey: v.optional(v.string()),
    reason: v.optional(v.string()),
  },
  returns: v.object({
    stopped: v.boolean(),
    threadId: v.optional(v.id("threads")),
    workflowIdToCancel: v.optional(v.string()),
    stoppedThroughOrder: v.number(),
    previousStatus: v.optional(threadStatus),
  }),
  handler: async (ctx, { userId, threadKey, reason }) => {
    const thread = await findThread(ctx, userId, threadKey);
    if (!thread) {
      return { stopped: false, stoppedThroughOrder: -1 };
    }
    const now = Date.now();
    const stopReason = reason?.trim() || STOPPED_REASON;
    const stopBoundary = computeStopBoundary({
      stoppedThroughOrder: thread.stoppedThroughOrder,
      lastUserOrder: thread.lastUserOrder,
      activeOrder: thread.activeOrder,
    });

    const openStreams = await ctx.db
      .query("activeStreams")
      .withIndex("by_threadId_and_status", (q) =>
        q.eq("threadId", thread._id).eq("status", "streaming"),
      )
      .collect();
    for (const s of openStreams) {
      await ctx.db.patch("activeStreams", s._id, { status: "aborted", updatedAt: now });
    }

    const recentMessages = await ctx.db
      .query("messages")
      .withIndex("by_threadId_and_order", (q) => q.eq("threadId", thread._id))
      .order("desc")
      .take(40);

    let markedAny = false;
    for (const msg of recentMessages) {
      if (
        msg.role === "assistant" &&
        msg.order <= stopBoundary &&
        (msg.status === "queued" || msg.status === "streaming")
      ) {
        await ctx.db.patch("messages", msg._id, {
          status: "stopped",
          error: stopReason,
          completedAt: now,
          updatedAt: now,
        });
        markedAny = true;
      }
    }

    const previousStatus = thread.status;
    if (previousStatus === "running" || previousStatus === "stopping") {
      await ctx.db.patch("threads", thread._id, {
        status: "stopping",
        stoppedThroughOrder: stopBoundary,
        updatedAt: now,
      });
      await ctx.db.insert("events", {
        threadId: thread._id,
        userId,
        ts: now,
        category: "agent",
        event: "stop_requested",
        data: {
          previousStatus,
          stopBoundary,
          abortedStreams: openStreams.length,
          workflowId: thread.activeWorkflowId,
        },
      });
      return {
        stopped: true,
        threadId: thread._id,
        ...(thread.activeWorkflowId && { workflowIdToCancel: thread.activeWorkflowId }),
        stoppedThroughOrder: stopBoundary,
        previousStatus,
      };
    }

    if (stopBoundary > thread.stoppedThroughOrder) {
      await ctx.db.patch("threads", thread._id, {
        stoppedThroughOrder: stopBoundary,
        updatedAt: now,
      });
    }
    return {
      stopped: markedAny || openStreams.length > 0,
      threadId: thread._id,
      stoppedThroughOrder: stopBoundary,
      previousStatus,
    };
  },
});

export const claimSteeredMessages = mutation({
  args: {
    threadId: v.id("threads"),
    runSeq: v.number(),
    afterOrder: v.number(),
  },
  returns: v.object({
    halted: v.boolean(),
    activeOrder: v.number(),
    messages: v.array(
      v.object({
        id: v.id("messages"),
        order: v.number(),
        text: v.string(),
        attachments: v.array(attachmentValidator),
      }),
    ),
  }),
  handler: async (ctx, { threadId, runSeq, afterOrder }) => {
    const thread = await ctx.db.get("threads", threadId);
    if (
      !thread ||
      thread.activeRunSeq !== runSeq ||
      thread.status !== "running" ||
      isOrderHalted(afterOrder, thread.stoppedThroughOrder)
    ) {
      return { halted: true, activeOrder: afterOrder, messages: [] };
    }
    if (thread.lastUserOrder <= afterOrder) {
      return { halted: false, activeOrder: afterOrder, messages: [] };
    }

    const candidates = await ctx.db
      .query("messages")
      .withIndex("by_threadId_and_order", (q) =>
        q.eq("threadId", threadId).gt("order", afterOrder),
      )
      .order("asc")
      .collect();

    const steeredUsers = candidates.filter(
      (m) =>
        m.role === "user" &&
        m.status === "completed" &&
        !isOrderHalted(m.order, thread.stoppedThroughOrder),
    );
    if (!steeredUsers.length) {
      return { halted: false, activeOrder: afterOrder, messages: [] };
    }

    const latestOrder = steeredUsers[steeredUsers.length - 1].order;
    const now = Date.now();
    await ctx.db.patch("threads", threadId, {
      activeOrder: latestOrder,
      updatedAt: now,
    });
    await ensureAssistantMessage(ctx, {
      threadId,
      userId: thread.userId,
      order: latestOrder,
      status: "streaming",
      now,
      model: thread.model,
    });

    return {
      halted: false,
      activeOrder: latestOrder,
      messages: steeredUsers.map((m) => ({
        id: m._id,
        order: m.order,
        text: m.text,
        attachments: m.attachments,
      })),
    };
  },
});

export const openStream = mutation({
  args: {
    threadId: v.id("threads"),
    streamId: v.string(),
    order: v.number(),
    stepIndex: v.number(),
    model: v.optional(v.string()),
  },
  returns: v.object({ aborted: v.boolean() }),
  handler: async (ctx, { threadId, streamId, order, stepIndex, model }) => {
    const thread = await ctx.db.get("threads", threadId);
    if (
      !thread ||
      thread.status === "stopping" ||
      isOrderHalted(order, thread.stoppedThroughOrder)
    ) {
      return { aborted: true };
    }
    const now = Date.now();
    const assistant = await ensureAssistantMessage(ctx, {
      threadId,
      userId: thread.userId,
      order,
      status: "streaming",
      now,
      model: model ?? thread.model,
    });
    if (assistant.status === "stopped") {
      return { aborted: true };
    }
    if (assistant.status !== "streaming" || (model && assistant.model !== model)) {
      await ctx.db.patch("messages", assistant._id, {
        status: "streaming",
        ...(model && { model }),
        updatedAt: now,
      });
    }

    const existing = await ctx.db
      .query("activeStreams")
      .withIndex("by_streamId", (q) => q.eq("streamId", streamId))
      .unique();
    if (existing) {
      if (existing.status === "aborted") return { aborted: true };
      await ctx.db.patch("activeStreams", existing._id, { status: "streaming", updatedAt: now });
    } else {
      await ctx.db.insert("activeStreams", {
        threadId,
        streamId,
        order,
        stepIndex,
        status: "streaming",
        lastSeq: 0,
        startedAt: now,
        updatedAt: now,
      });
    }
    return { aborted: false };
  },
});

export const appendStreamDelta = mutation({
  args: {
    threadId: v.id("threads"),
    streamId: v.string(),
    order: v.number(),
    stepIndex: v.number(),
    parts: v.array(v.any()),
  },
  returns: v.object({ aborted: v.boolean(), seq: v.number() }),
  handler: async (ctx, { threadId, streamId, order, stepIndex, parts }) => {
    const stream = await ctx.db
      .query("activeStreams")
      .withIndex("by_streamId", (q) => q.eq("streamId", streamId))
      .unique();
    if (!stream || stream.status === "aborted") {
      return { aborted: true, seq: stream?.lastSeq ?? 0 };
    }
    const seq = stream.lastSeq + 1;
    const now = Date.now();
    await ctx.db.patch("activeStreams", stream._id, { lastSeq: seq, updatedAt: now });
    if (parts.length > 0) {
      await ctx.db.insert("streamDeltas", {
        threadId,
        streamId,
        order,
        stepIndex,
        seq,
        parts,
        createdAt: now,
      });
    }
    return { aborted: false, seq };
  },
});

export const closeStream = mutation({
  args: {
    streamId: v.string(),
    status: v.union(v.literal("finished"), v.literal("aborted")),
  },
  returns: v.null(),
  handler: async (ctx, { streamId, status }) => {
    const stream = await ctx.db
      .query("activeStreams")
      .withIndex("by_streamId", (q) => q.eq("streamId", streamId))
      .unique();
    if (stream && stream.status === "streaming") {
      await ctx.db.patch("activeStreams", stream._id, { status, updatedAt: Date.now() });
    }
    return null;
  },
});

export const commitAssistantStep = mutation({
  args: {
    threadId: v.id("threads"),
    order: v.number(),
    textDelta: v.optional(v.string()),
    replaceText: v.optional(v.string()),
    toolSteps: v.optional(v.array(toolStepValidator)),
    verification: v.optional(verificationSummaryValidator),
    status: v.optional(messageStatus),
    error: v.optional(v.string()),
    model: v.optional(v.string()),
    usage: v.optional(
      v.object({
        inputTokens: v.optional(v.number()),
        cachedInputTokens: v.optional(v.number()),
        outputTokens: v.optional(v.number()),
        costUsd: v.optional(v.number()),
      }),
    ),
  },
  returns: v.id("messages"),
  handler: async (ctx, args) => {
    const thread = await ctx.db.get("threads", args.threadId);
    if (!thread) throw new ConvexError("Thread not found.");
    const now = Date.now();
    const assistant = await ensureAssistantMessage(ctx, {
      threadId: args.threadId,
      userId: thread.userId,
      order: args.order,
      status: args.status ?? "streaming",
      now,
      model: args.model ?? thread.model,
    });

    const nextText =
      args.replaceText !== undefined
        ? args.replaceText
        : args.textDelta
          ? assistant.text
            ? `${assistant.text}${args.textDelta}`
            : args.textDelta
          : assistant.text;

    const mergedTools = [...assistant.toolSteps];
    if (args.toolSteps?.length) {
      const byId = new Map(mergedTools.map((t, idx) => [t.id, idx]));
      for (const step of args.toolSteps) {
        const existingIdx = byId.get(step.id);
        if (existingIdx !== undefined) {
          mergedTools[existingIdx] = step;
        } else {
          byId.set(step.id, mergedTools.length);
          mergedTools.push(step);
        }
      }
    }

    const nextStatus =
      assistant.status === "stopped" && args.status !== "stopped"
        ? "stopped"
        : (args.status ?? assistant.status);
    const isTerminal =
      nextStatus === "completed" || nextStatus === "stopped" || nextStatus === "failed";

    await ctx.db.patch("messages", assistant._id, {
      text: nextText,
      toolSteps: mergedTools,
      status: nextStatus,
      ...(args.verification !== undefined && { verification: args.verification }),
      ...(args.error !== undefined && { error: args.error }),
      ...(args.model !== undefined && { model: args.model }),
      updatedAt: now,
      ...(isTerminal && { completedAt: now }),
    });

    if (args.usage) {
      const u = args.usage;
      await ctx.db.patch("threads", thread._id, {
        ...(args.model && { model: args.model }),
        ...(u.inputTokens !== undefined && {
          lastInputTokens: u.inputTokens,
          totalInputTokens: thread.totalInputTokens + u.inputTokens,
        }),
        ...(u.cachedInputTokens !== undefined && {
          lastCachedInputTokens: u.cachedInputTokens,
          totalCachedInputTokens: thread.totalCachedInputTokens + u.cachedInputTokens,
        }),
        ...(u.outputTokens !== undefined && {
          lastOutputTokens: u.outputTokens,
          totalOutputTokens: thread.totalOutputTokens + u.outputTokens,
        }),
        ...(u.costUsd !== undefined && {
          lastCostUsd: u.costUsd,
          totalCostUsd: thread.totalCostUsd + u.costUsd,
        }),
        updatedAt: now,
      });
    }

    if (isTerminal) {
      const deltas = await ctx.db
        .query("streamDeltas")
        .withIndex("by_threadId_and_order", (q) =>
          q.eq("threadId", args.threadId).eq("order", args.order),
        )
        .collect();
      await Promise.all(deltas.map((d) => ctx.db.delete("streamDeltas", d._id)));
    }

    return assistant._id;
  },
});

export const onWorkflowFinished = mutation({
  args: {
    threadId: v.id("threads"),
    runSeq: v.number(),
    outcome: v.union(v.literal("success"), v.literal("canceled"), v.literal("failed")),
    errorMessage: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ action: v.literal("ignored") }),
    v.object({
      action: v.literal("handoff"),
      threadId: v.id("threads"),
      nextOrder: v.number(),
      nextPromptMessageId: v.id("messages"),
      nextRunSeq: v.number(),
    }),
    v.object({
      action: v.literal("idle"),
      threadId: v.id("threads"),
      finishedAt: v.number(),
    }),
  ),
  handler: async (ctx, { threadId, runSeq, outcome, errorMessage }) => {
    const thread = await ctx.db.get("threads", threadId);
    if (!thread || thread.activeRunSeq !== runSeq || thread.status === "idle") {
      return { action: "ignored" as const };
    }

    const now = Date.now();
    const activeOrder = thread.activeOrder ?? thread.lastUserOrder;

    // Close any open streams for this thread cleanly.
    const openStreams = await ctx.db
      .query("activeStreams")
      .withIndex("by_threadId_and_status", (q) =>
        q.eq("threadId", threadId).eq("status", "streaming"),
      )
      .collect();
    const streamCloseStatus = outcome === "success" ? "finished" : "aborted";
    for (const s of openStreams) {
      await ctx.db.patch("activeStreams", s._id, { status: streamCloseStatus, updatedAt: now });
    }

    // Finalize the active assistant turn cleanly without overwriting a stop with "Generation failed".
    const terminal = resolveTerminalAssistantStatus({
      outcome,
      activeOrder,
      stoppedThroughOrder: thread.stoppedThroughOrder,
      threadStatus: thread.status,
      errorMessage,
    });
    const activeAssistant = await ctx.db
      .query("messages")
      .withIndex("by_threadId_and_order", (q) =>
        q.eq("threadId", threadId).eq("order", activeOrder).eq("role", "assistant"),
      )
      .unique();
    if (activeAssistant && (activeAssistant.status === "queued" || activeAssistant.status === "streaming")) {
      await ctx.db.patch("messages", activeAssistant._id, {
        status: terminal.status,
        ...(terminal.error && { error: terminal.error }),
        completedAt: now,
        updatedAt: now,
      });
    } else if (!activeAssistant && terminal.status !== "completed") {
      await ctx.db.insert("messages", {
        threadId,
        userId: thread.userId,
        order: activeOrder,
        role: "assistant",
        status: terminal.status,
        text: "",
        attachments: [],
        toolSteps: [],
        ...(terminal.error && { error: terminal.error }),
        createdAt: now,
        updatedAt: now,
        completedAt: now,
      });
    }

    // Clean up stream deltas for finalized order.
    const deltas = await ctx.db
      .query("streamDeltas")
      .withIndex("by_threadId_and_order", (q) =>
        q.eq("threadId", threadId).eq("order", activeOrder),
      )
      .collect();
    await Promise.all(deltas.map((d) => ctx.db.delete("streamDeltas", d._id)));

    // Check for any unconsumed follow-up user message sent AFTER activeOrder AND AFTER stoppedThroughOrder.
    // This handles BOTH steered follow-ups AND messages sent right after the user clicked Stop!
    const afterFloor = Math.max(activeOrder, thread.stoppedThroughOrder);
    if (thread.lastUserOrder > afterFloor) {
      const pending = await ctx.db
        .query("messages")
        .withIndex("by_threadId_and_order", (q) =>
          q.eq("threadId", threadId).gt("order", afterFloor),
        )
        .order("asc")
        .collect();
      const nextUser = pending.find((m) => m.role === "user" && m.status === "completed");
      if (nextUser) {
        const nextRunSeq = thread.activeRunSeq + 1;
        await ctx.db.patch("threads", threadId, {
          status: "running",
          activeOrder: nextUser.order,
          activeRunSeq: nextRunSeq,
          activeWorkflowId: undefined,
          lastError: undefined,
          updatedAt: now,
        });
        await ensureAssistantMessage(ctx, {
          threadId,
          userId: thread.userId,
          order: nextUser.order,
          status: "queued",
          now,
          model: thread.model,
        });
        return {
          action: "handoff" as const,
          threadId,
          nextOrder: nextUser.order,
          nextPromptMessageId: nextUser._id,
          nextRunSeq,
        };
      }
    }

    await ctx.db.patch("threads", threadId, {
      status: "idle",
      activeWorkflowId: undefined,
      activeOrder: undefined,
      lastTurnFinishedAt: now,
      ...(terminal.status === "failed" && terminal.error ? { lastError: terminal.error } : {}),
      updatedAt: now,
    });
    return { action: "idle" as const, threadId, finishedAt: now };
  },
});

export const postAssistantCard = mutation({
  args: {
    threadId: v.id("threads"),
    order: v.number(),
    text: v.string(),
  },
  returns: v.id("messages"),
  handler: async (ctx, { threadId, order, text }) => {
    const thread = await ctx.db.get("threads", threadId);
    if (!thread) throw new ConvexError("Thread not found.");
    const now = Date.now();
    const assistant = await ensureAssistantMessage(ctx, {
      threadId,
      userId: thread.userId,
      order,
      status: "completed",
      now,
      model: thread.model,
    });
    await ctx.db.patch("messages", assistant._id, {
      text: assistant.text ? `${assistant.text}\n\n${text}` : text,
      status: "completed",
      completedAt: now,
      updatedAt: now,
    });
    return assistant._id;
  },
});

export const getThreadState = query({
  args: { threadId: v.id("threads") },
  returns: v.union(
    v.object({
      threadId: v.id("threads"),
      userId: v.string(),
      threadKey: v.string(),
      status: threadStatus,
      activeWorkflowId: v.optional(v.string()),
      activeOrder: v.optional(v.number()),
      activeRunSeq: v.number(),
      lastUserOrder: v.number(),
      stoppedThroughOrder: v.number(),
      lastTurnFinishedAt: v.optional(v.number()),
      model: v.optional(v.string()),
    }),
    v.null(),
  ),
  handler: async (ctx, { threadId }) => {
    const t = await ctx.db.get("threads", threadId);
    if (!t) return null;
    return {
      threadId: t._id,
      userId: t.userId,
      threadKey: t.threadKey,
      status: t.status,
      ...(t.activeWorkflowId && { activeWorkflowId: t.activeWorkflowId }),
      ...(t.activeOrder !== undefined && { activeOrder: t.activeOrder }),
      activeRunSeq: t.activeRunSeq,
      lastUserOrder: t.lastUserOrder,
      stoppedThroughOrder: t.stoppedThroughOrder,
      ...(t.lastTurnFinishedAt !== undefined && { lastTurnFinishedAt: t.lastTurnFinishedAt }),
      ...(t.model && { model: t.model }),
    };
  },
});

export const getStatus = query({
  args: { userId: v.string(), threadKey: v.optional(v.string()) },
  returns: v.object({
    threadId: v.union(v.id("threads"), v.null()),
    status: threadStatus,
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    stoppedThroughOrder: v.number(),
  }),
  handler: async (ctx, { userId, threadKey }) => {
    const t = await findThread(ctx, userId, threadKey);
    if (!t) {
      return {
        threadId: null,
        status: "idle" as const,
        isActive: false,
        activeOrder: null,
        stoppedThroughOrder: 0,
      };
    }
    return {
      threadId: t._id,
      status: t.status,
      isActive: t.status !== "idle",
      activeOrder: t.status !== "idle" ? (t.activeOrder ?? null) : null,
      stoppedThroughOrder: t.stoppedThroughOrder,
    };
  },
});

export const getUsage = query({
  args: {
    userId: v.string(),
    threadKey: v.optional(v.string()),
    defaultModel: v.string(),
    contextWindow: v.number(),
  },
  returns: v.object({
    model: v.string(),
    contextWindow: v.number(),
    lastInputTokens: v.number(),
    lastCachedInputTokens: v.number(),
    lastOutputTokens: v.number(),
    lastCostUsd: v.number(),
    totalInputTokens: v.number(),
    totalCachedInputTokens: v.number(),
    totalOutputTokens: v.number(),
    totalCostUsd: v.number(),
    cacheHitRate: v.number(),
  }),
  handler: async (ctx, { userId, threadKey, defaultModel, contextWindow }) => {
    const t = await findThread(ctx, userId, threadKey);
    const totalInputTokens = t?.totalInputTokens ?? 0;
    const totalCachedInputTokens = t?.totalCachedInputTokens ?? 0;
    return {
      model: t?.model ?? defaultModel,
      contextWindow,
      lastInputTokens: t?.lastInputTokens ?? 0,
      lastCachedInputTokens: t?.lastCachedInputTokens ?? 0,
      lastOutputTokens: t?.lastOutputTokens ?? 0,
      lastCostUsd: t?.lastCostUsd ?? 0,
      totalInputTokens,
      totalCachedInputTokens,
      totalOutputTokens: t?.totalOutputTokens ?? 0,
      totalCostUsd: t?.totalCostUsd ?? 0,
      cacheHitRate: totalInputTokens > 0 ? totalCachedInputTokens / totalInputTokens : 0,
    };
  },
});

export const listThreads = query({
  args: { userId: v.string(), limit: v.optional(v.number()) },
  returns: v.array(
    v.object({
      threadId: v.id("threads"),
      threadKey: v.string(),
      title: v.optional(v.string()),
      status: threadStatus,
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx, { userId, limit }) => {
    const cap = Math.max(1, Math.min(50, Math.floor(limit ?? 20)));
    const rows = await ctx.db
      .query("threads")
      .withIndex("by_userId_and_updatedAt", (q) => q.eq("userId", userId))
      .order("desc")
      .take(cap);
    return rows.map((r) => ({
      threadId: r._id,
      threadKey: r.threadKey,
      ...(r.title && { title: r.title }),
      status: r.status,
      updatedAt: r.updatedAt,
    }));
  },
});

export const getMessage = query({
  args: { messageId: v.id("messages") },
  returns: v.union(
    v.object({
      id: v.id("messages"),
      threadId: v.id("threads"),
      order: v.number(),
      role: v.union(v.literal("user"), v.literal("assistant")),
      status: messageStatus,
      text: v.string(),
      attachments: v.array(attachmentValidator),
    }),
    v.null(),
  ),
  handler: async (ctx, { messageId }) => {
    const m = await ctx.db.get("messages", messageId);
    if (!m) return null;
    return {
      id: m._id,
      threadId: m.threadId,
      order: m.order,
      role: m.role,
      status: m.status,
      text: m.text,
      attachments: m.attachments,
    };
  },
});

export const listMessages = query({
  args: {
    userId: v.string(),
    threadKey: v.optional(v.string()),
    limit: v.optional(v.number()),
    beforeOrder: v.optional(v.number()),
  },
  returns: v.object({
    threadId: v.union(v.id("threads"), v.null()),
    status: threadStatus,
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    hasMore: v.boolean(),
    messages: v.array(
      v.object({
        id: v.id("messages"),
        order: v.number(),
        role: v.union(v.literal("user"), v.literal("assistant")),
        status: messageStatus,
        working: v.boolean(),
        text: v.string(),
        attachments: v.array(attachmentValidator),
        toolSteps: v.array(toolStepValidator),
        verification: v.optional(verificationSummaryValidator),
        error: v.optional(v.string()),
        model: v.optional(v.string()),
        createdAt: v.number(),
        completedAt: v.optional(v.number()),
      }),
    ),
  }),
  handler: async (ctx, { userId, threadKey, limit, beforeOrder }) => {
    const thread = await findThread(ctx, userId, threadKey);
    if (!thread) {
      return {
        threadId: null,
        status: "idle" as const,
        isActive: false,
        activeOrder: null,
        hasMore: false,
        messages: [],
      };
    }

    const cap = Math.max(1, Math.min(100, Math.floor(limit ?? 20)));
    const raw = await ctx.db
      .query("messages")
      .withIndex("by_threadId_and_order", (q) =>
        beforeOrder !== undefined
          ? q.eq("threadId", thread._id).lt("order", beforeOrder)
          : q.eq("threadId", thread._id),
      )
      .order("desc")
      .take(cap + 1);

    const hasMore = raw.length > cap;
    const page = raw.slice(0, cap).reverse();
    // Ensure user precedes assistant within the same order.
    page.sort((a, b) => a.order - b.order || (a.role === b.role ? 0 : a.role === "user" ? -1 : 1));

    const isActive = thread.status !== "idle";
    const activeOrder = isActive ? (thread.activeOrder ?? null) : null;

    return {
      threadId: thread._id,
      status: thread.status,
      isActive,
      activeOrder,
      hasMore,
      messages: page.map((m) => ({
        id: m._id,
        order: m.order,
        role: m.role,
        status: m.status,
        working: m.role === "assistant" && (m.status === "queued" || m.status === "streaming"),
        text: m.text,
        attachments: m.attachments,
        toolSteps: m.toolSteps,
        ...(m.verification && { verification: m.verification }),
        ...(m.error && { error: m.error }),
        ...(m.model && { model: m.model }),
        createdAt: m.createdAt,
        ...(m.completedAt !== undefined && { completedAt: m.completedAt }),
      })),
    };
  },
});

export const getActiveStreamMeta = query({
  args: { userId: v.string(), threadId: v.id("threads") },
  returns: v.array(
    v.object({
      streamId: v.string(),
      order: v.number(),
      stepIndex: v.number(),
      status: v.string(),
      lastSeq: v.number(),
    }),
  ),
  handler: async (ctx, { userId, threadId }) => {
    const thread = await ctx.db.get("threads", threadId);
    if (!thread || thread.userId !== userId) return [];
    const rows = await ctx.db
      .query("activeStreams")
      .withIndex("by_threadId_and_status", (q) =>
        q.eq("threadId", threadId).eq("status", "streaming"),
      )
      .collect();
    return rows.map((r) => ({
      streamId: r.streamId,
      order: r.order,
      stepIndex: r.stepIndex,
      status: r.status,
      lastSeq: r.lastSeq,
    }));
  },
});

export const getStreamDeltas = query({
  args: {
    userId: v.string(),
    threadId: v.id("threads"),
    cursors: v.array(v.object({ streamId: v.string(), afterSeq: v.number() })),
  },
  returns: v.array(
    v.object({
      streamId: v.string(),
      seq: v.number(),
      parts: v.array(v.any()),
    }),
  ),
  handler: async (ctx, { userId, threadId, cursors }) => {
    if (!cursors.length) return [];
    const thread = await ctx.db.get("threads", threadId);
    if (!thread || thread.userId !== userId) return [];
    const batches = await Promise.all(
      cursors.map((c) =>
        ctx.db
          .query("streamDeltas")
          .withIndex("by_streamId_and_seq", (q) =>
            q.eq("streamId", c.streamId).gt("seq", c.afterSeq),
          )
          .order("asc")
          .take(100),
      ),
    );
    return batches
      .flat()
      .filter((d) => d.threadId === threadId)
      .map((d) => ({ streamId: d.streamId, seq: d.seq, parts: d.parts }));
  },
});

export const resetThread = mutation({
  args: { userId: v.string(), threadKey: v.optional(v.string()) },
  returns: v.object({
    deleted: v.boolean(),
    deletedStorageIds: v.array(v.string()),
  }),
  handler: async (ctx, { userId, threadKey }) => {
    const thread = await findThread(ctx, userId, threadKey);
    if (!thread) return { deleted: false, deletedStorageIds: [] };
    const deletedStorageIds: string[] = [];
    const [msgs, streams, deltas, journals, events] = await Promise.all([
      ctx.db.query("messages").withIndex("by_threadId_and_order", (q) => q.eq("threadId", thread._id)).collect(),
      ctx.db.query("activeStreams").withIndex("by_threadId_and_order", (q) => q.eq("threadId", thread._id)).collect(),
      ctx.db.query("streamDeltas").withIndex("by_threadId_and_order", (q) => q.eq("threadId", thread._id)).collect(),
      ctx.db.query("fxJournal").withIndex("by_threadId_and_seq", (q) => q.eq("threadId", thread._id)).collect(),
      ctx.db.query("events").withIndex("by_threadId_and_ts", (q) => q.eq("threadId", thread._id)).collect(),
    ]);
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
      .unique();
    if (session) {
      if (session.checkpointStorageId) deletedStorageIds.push(session.checkpointStorageId);
      await ctx.db.delete("fxSessions", session._id);
    }
    await Promise.all([
      ...msgs.map((r) => ctx.db.delete("messages", r._id)),
      ...streams.map((r) => ctx.db.delete("activeStreams", r._id)),
      ...deltas.map((r) => ctx.db.delete("streamDeltas", r._id)),
      ...journals.map(async (r) => {
        if (r.storageId) deletedStorageIds.push(r.storageId);
        await ctx.db.delete("fxJournal", r._id);
      }),
      ...events.map((r) => ctx.db.delete("events", r._id)),
    ]);
    await ctx.db.delete("threads", thread._id);
    return { deleted: true, deletedStorageIds };
  },
});

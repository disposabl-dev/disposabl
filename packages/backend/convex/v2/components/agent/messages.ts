import {
  abortStream,
  createThread,
  listMessages,
  listStreams,
  listUIMessages,
  saveMessage,
  syncStreams,
  vStreamArgs,
  vStreamUIMessagesReturnValue,
} from "@convex-dev/agent";
import { start } from "@convex-dev/workflow";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { query, type QueryCtx } from "./_generated/server.js";
import { agentThread, mutation } from "./machines.js";
import { vMetadata } from "./schema.js";

const DEFAULT_PAGINATION = { cursor: null, numItems: 5 };
const PENDING_TEXT = "";
const STOPPED_TEXT = "Stopped by user";
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

const attachmentArg = v.object({
  fileId: v.string(),
  mediaType: v.string(),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});

const getMessagesReturnValue = v.object({
  ...vStreamUIMessagesReturnValue.fields,
  threadId: v.union(v.string(), v.null()),
  metadata: v.optional(vMetadata),
});

async function resolveThread(
  ctx: Pick<QueryCtx, "runQuery">,
  userId: string,
  threadId?: string,
) {
  if (threadId !== undefined) {
    const thread = await ctx.runQuery(components.agent.threads.getThread, { threadId });
    return thread && thread.userId === userId ? thread : null;
  }
  const latest = await ctx.runQuery(components.agent.threads.listThreadsByUserId, {
    userId,
    order: "desc",
    paginationOpts: { cursor: null, numItems: 1 },
  });
  return latest.page[0] ?? null;
}

export const getStatus = query({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
  },
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    metadata: v.optional(vMetadata),
  }),
  handler: async (ctx, { userId, threadId }) => {
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) {
      return { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
    }
    const [row, session] = await Promise.all([
      ctx.db
        .query("agentThreads")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
        .unique(),
      ctx.db
        .query("fxSessions")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
        .unique(),
    ]);
    const status = row?.state.kind ?? "idle";
    const isActive = status !== "idle";
    const activeOrder = row && row.state.kind !== "idle" ? row.state.activeOrder : null;
    return {
      threadId: thread._id,
      status,
      isActive,
      activeOrder,
      ...(session?.metadata !== undefined ? { metadata: session.metadata } : {}),
    };
  },
});

export const getMessages = query({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs, // already v.optional(...) in @convex-dev/agent
  },
  returns: getMessagesReturnValue,
  handler: async (ctx, { userId, threadId, paginationOpts, streamArgs }) => {
    const emptyStreams = streamArgs ? EMPTY_STREAMS[streamArgs.kind] : EMPTY_STREAMS.deltas;
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) {
      return {
        threadId: null,
        page: [],
        isDone: true,
        continueCursor: "",
        streams: emptyStreams,
      };
    }

    const [messages, streams, session] = await Promise.all([
      listUIMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: paginationOpts ?? DEFAULT_PAGINATION,
      }),
      streamArgs
        ? syncStreams(ctx, components.agent, { threadId: thread._id, streamArgs })
        : listStreams(ctx, components.agent, {
            threadId: thread._id,
            includeStatuses: ["streaming"],
          }).then(async (active) => ({
            kind: "deltas" as const,
            deltas: active.length
              ? await ctx.runQuery(components.agent.streams.listDeltas, {
                  threadId: thread._id,
                  cursors: active.map((s) => ({ streamId: s.streamId, cursor: 0 })),
                })
              : [],
          })),
      ctx.db
        .query("fxSessions")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
        .unique(),
    ]);

    return {
      threadId: thread._id,
      ...(session?.metadata !== undefined ? { metadata: session.metadata } : {}),
      ...messages,
      streams,
    };
  },
});

export const sendMessage = mutation({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    message: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentArg)),
    metadata: v.optional(vMetadata),
    runStepHandle: v.string(),
  },
  returns: v.object({
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
    steered: v.boolean(),
  }),
  handler: async (
    ctx,
    { userId, threadId, message, attachments = [], metadata, runStepHandle },
  ) => {
    const text = message?.trim() ?? "";
    if (!text && attachments.length === 0) {
      throw new ConvexError("Message cannot be empty.");
    }

    let totalBytes = 0;
    const fileParts = attachments.map(({ fileId, mediaType, filename, size }) => {
      const trimmedFileId = fileId.trim();
      if (!trimmedFileId) {
        throw new ConvexError("Attachment requires a fileId.");
      }
      const normalizedType =
        mediaType.split(";", 1)[0].trim().toLowerCase() || "application/octet-stream";
      if (size !== undefined) {
        if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) {
          throw new ConvexError("Each attachment must be 100 MB or smaller.");
        }
        totalBytes += size;
        if (totalBytes > MAX_TOTAL_BYTES) {
          throw new ConvexError("Attachments exceed the 500 MB limit.");
        }
      }
      const cleanFilename = filename?.trim() || undefined;
      return {
        type: "file" as const,
        mediaType: normalizedType,
        ...(cleanFilename ? { filename: cleanFilename } : {}),
        data: { type: "reference" as const, reference: { disposabl: trimmedFileId } },
      };
    });

    const existing = await resolveThread(ctx, userId, threadId);
    if (threadId !== undefined && !existing) throw new ConvexError("Thread not found.");

    const resolvedThreadId =
      existing?._id ?? (await createThread(ctx, components.agent, { userId }));

    let threadRow = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", resolvedThreadId))
      .unique();
    if (!threadRow) {
      const { id } = await agentThread.create(
        ctx,
        { userId, threadId: resolvedThreadId },
        { type: "CREATE" },
      );
      threadRow = (await ctx.db.get("agentThreads", id))!;
    }

    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", resolvedThreadId))
      .unique();
    if (!session) {
      await ctx.db.insert("fxSessions", {
        userId,
        threadId: resolvedThreadId,
        headCursor: null,
        ...(metadata !== undefined ? { metadata } : {}),
      });
    } else if (metadata !== undefined) {
      await ctx.db.patch("fxSessions", session._id, {
        metadata: { ...(session.metadata ?? {}), ...metadata },
      });
    }

    const content = text
      ? fileParts.length
        ? [{ type: "text" as const, text }, ...fileParts]
        : text
      : fileParts;

    const savedUser = await saveMessage(ctx, components.agent, {
      threadId: resolvedThreadId,
      userId,
      message: { role: "user", content },
    });

    // If a turn is already running or stopping, keep one active workflow per thread;
    // the worker will steer mid-turn or hand off on completion via HANDOFF_QUEUED.
    if (threadRow.state.kind !== "idle") {
      return {
        threadId: resolvedThreadId,
        userMessageId: savedUser.messageId,
        assistantMessageId: threadRow.state.assistantMessageId,
        steered: true,
      };
    }

    const savedAssistant = await saveMessage(ctx, components.agent, {
      threadId: resolvedThreadId,
      userId,
      order: savedUser.message.order,
      message: { role: "assistant", content: PENDING_TEXT },
      metadata: { status: "pending" },
    });

    const turn = {
      userId,
      threadId: resolvedThreadId,
      userMessageId: savedUser.messageId,
      assistantMessageId: savedAssistant.messageId,
      order: savedUser.message.order,
      runStepHandle,
    };
    const workflowId = await start(ctx, internal.workflow.run, turn, {
      startAsync: true,
      onComplete: internal.workflow.finished,
      context: turn,
    });

    await agentThread.send(ctx, threadRow._id, {
      type: "START_TURN",
      workflowId,
      activeOrder: savedUser.message.order,
      assistantMessageId: savedAssistant.messageId,
    });

    return {
      threadId: resolvedThreadId,
      userMessageId: savedUser.messageId,
      assistantMessageId: savedAssistant.messageId,
      steered: false,
    };
  },
});

export const stopMessage = mutation({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, threadId }) => {
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) return false;

    const [recent, activeStreams, threadRow] = await Promise.all([
      listMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: { cursor: null, numItems: 5 },
      }).then((res) => res.page),
      listStreams(ctx, components.agent, {
        threadId: thread._id,
        includeStatuses: ["streaming"],
      }),
      ctx.db
        .query("agentThreads")
        .withIndex("by_threadId", (q) => q.eq("threadId", thread._id))
        .unique(),
    ]);

    let stopped = false;
    for (const stream of activeStreams) {
      if (
        await abortStream(ctx, components.agent, {
          streamId: stream.streamId,
          reason: STOPPED_TEXT,
        })
      ) {
        stopped = true;
      }
    }

    for (const msg of recent) {
      if (msg.status === "pending") {
        await ctx.runMutation(components.agent.messages.updateMessage, {
          messageId: msg._id,
          patch: {
            status: "failed",
            error: STOPPED_TEXT,
            message: { role: "assistant", content: STOPPED_TEXT },
          },
        });
        stopped = true;
      }
    }

    if (threadRow) {
      const latestOrder = recent[0]?.order ?? -1;
      const wasRunning = threadRow.state.kind === "running";
      await agentThread.trySend(ctx, threadRow._id, {
        type: "REQUEST_STOP",
        stoppedThroughOrder: latestOrder,
      });
      if (wasRunning) stopped = true;
    }

    return stopped;
  },
});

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
import { cancel, start, type WorkflowId } from "@convex-dev/workflow";
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components, internal } from "./_generated/api.js";
import { query, type QueryCtx } from "./_generated/server.js";
import {
  DEFAULT_MEDIA_TYPE,
  DEFAULT_PAGINATION,
  EMPTY_STREAMS,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  PENDING_TEXT,
  STOP_RECENT_MESSAGES_LIMIT,
  STOPPED_TEXT,
} from "./constants.js";
import { agentThread, findThreadRow, internalMutation, mutation } from "./machines.js";
import { vMetadata } from "./schema.js";

const MAX_ACTIVE_STREAM_CURSORS = 16;
const attachmentArg = v.object({
  fileId: v.string(),
  mediaType: v.string(),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});
const streamsReturn = v.union(...vStreamUIMessagesReturnValue.fields.streams.members);

async function resolveThread(ctx: Pick<QueryCtx, "runQuery">, userId: string, threadId?: string) {
  if (threadId !== undefined) {
    const t = await ctx.runQuery(components.agent.threads.getThread, { threadId });
    return t && t.userId === userId ? t : null;
  }
  return (
    (
      await ctx.runQuery(components.agent.threads.listThreadsByUserId, {
        userId,
        order: "desc",
        paginationOpts: { cursor: null, numItems: 1 },
      })
    ).page[0] ?? null
  );
}

export const getStatus = query({
  args: { userId: v.string(), threadId: v.optional(v.string()) },
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    metadata: v.optional(vMetadata),
  }),
  handler: async (ctx, { userId, threadId }) => {
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread)
      return { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
    const row = await findThreadRow(ctx, thread._id),
      status = row?.state.kind ?? "idle";
    return {
      threadId: thread._id,
      status,
      isActive: status !== "idle",
      activeOrder: row && row.state.kind !== "idle" ? row.state.activeOrder : null,
      ...(row?.metadata !== undefined && { metadata: row.metadata }),
    };
  },
});

export const getActiveStreams = query({
  args: { userId: v.string(), threadId: v.string(), streamArgs: vStreamArgs },
  returns: streamsReturn,
  handler: async (ctx, { userId, threadId, streamArgs }) => {
    if (!streamArgs || (streamArgs.kind === "deltas" && streamArgs.cursors.length === 0))
      return EMPTY_STREAMS.deltas;
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) return EMPTY_STREAMS[streamArgs.kind];
    const bounded =
      streamArgs.kind === "list"
        ? { kind: "list" as const, startOrder: Math.max(0, streamArgs.startOrder ?? 0) }
        : {
            kind: "deltas" as const,
            cursors: streamArgs.cursors
              .slice(0, MAX_ACTIVE_STREAM_CURSORS)
              .map(({ streamId, cursor }) => ({ streamId, cursor: Math.max(0, cursor) })),
          };
    return (
      (await syncStreams(ctx, components.agent, {
        threadId: thread._id,
        streamArgs: bounded,
        includeStatuses: ["streaming"],
      })) ?? EMPTY_STREAMS[bounded.kind]
    );
  },
});

export const getMessages = query({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs,
  },
  returns: v.object({
    ...vStreamUIMessagesReturnValue.fields,
    threadId: v.union(v.string(), v.null()),
    metadata: v.optional(vMetadata),
  }),
  handler: async (ctx, { userId, threadId, paginationOpts, streamArgs }) => {
    const emptyStreams = streamArgs ? EMPTY_STREAMS[streamArgs.kind] : EMPTY_STREAMS.deltas;
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread)
      return { threadId: null, page: [], isDone: true, continueCursor: "", streams: emptyStreams };
    const [messages, streams, row] = await Promise.all([
      listUIMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: paginationOpts ?? DEFAULT_PAGINATION,
      }),
      streamArgs
        ? streamArgs.kind === "deltas" && streamArgs.cursors.length === 0
          ? EMPTY_STREAMS.deltas
          : syncStreams(ctx, components.agent, { threadId: thread._id, streamArgs })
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
      findThreadRow(ctx, thread._id),
    ]);
    return {
      threadId: thread._id,
      ...(row?.metadata !== undefined && { metadata: row.metadata }),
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
    if (!text && !attachments.length) throw new ConvexError("Message cannot be empty.");
    let totalBytes = 0;
    const fileParts = attachments.map(({ fileId, mediaType, filename, size }) => {
      const trimmedFileId = fileId.trim();
      if (!trimmedFileId) throw new ConvexError("Attachment requires a fileId.");
      if (size !== undefined) {
        if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES)
          throw new ConvexError("Each attachment must be 100 MB or smaller.");
        if ((totalBytes += size) > MAX_TOTAL_BYTES)
          throw new ConvexError("Attachments exceed the 500 MB limit.");
      }
      const cleanFilename = filename?.trim() || undefined;
      return {
        type: "file" as const,
        mediaType: mediaType.split(";", 1)[0].trim().toLowerCase() || DEFAULT_MEDIA_TYPE,
        ...(cleanFilename && { filename: cleanFilename }),
        data: { type: "reference" as const, reference: { disposabl: trimmedFileId } },
      };
    });

    const existing = await resolveThread(ctx, userId, threadId);
    if (threadId !== undefined && !existing) throw new ConvexError("Thread not found.");
    const resolvedThreadId =
      existing?._id ?? (await createThread(ctx, components.agent, { userId }));
    let threadRow = await findThreadRow(ctx, resolvedThreadId);
    if (!threadRow)
      threadRow = (await ctx.db.get(
        "agentThreads",
        (
          await agentThread.create(
            ctx,
            { userId, threadId: resolvedThreadId, metadata: metadata ?? {} },
            { type: "CREATE" },
          )
        ).id,
      ))!;
    else if (metadata !== undefined)
      await ctx.db.patch("agentThreads", threadRow._id, {
        metadata: { ...threadRow.metadata, ...metadata },
      });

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
    if (threadRow.state.kind !== "idle")
      return {
        threadId: resolvedThreadId,
        userMessageId: savedUser.messageId,
        assistantMessageId: threadRow.state.assistantMessageId,
        steered: true,
      };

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
  args: { userId: v.string(), threadId: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { userId, threadId }) => {
    const thread = await resolveThread(ctx, userId, threadId);
    if (!thread) return false;
    const [recent, activeStreams, threadRow] = await Promise.all([
      listMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: { cursor: null, numItems: STOP_RECENT_MESSAGES_LIMIT },
      }).then((r) => r.page),
      listStreams(ctx, components.agent, { threadId: thread._id, includeStatuses: ["streaming"] }),
      findThreadRow(ctx, thread._id),
    ]);
    let stopped = false;
    for (const s of activeStreams)
      if (await abortStream(ctx, components.agent, { streamId: s.streamId, reason: STOPPED_TEXT }))
        stopped = true;
    if (threadRow?.state.kind === "running") {
      await ctx.runMutation(components.agent.messages.finalizeMessage, {
        messageId: threadRow.state.assistantMessageId,
        result: { status: "failed", error: STOPPED_TEXT },
      });
      stopped = true;
    }
    if (threadRow)
      await agentThread.trySend(ctx, threadRow._id, {
        type: "REQUEST_STOP",
        stoppedThroughOrder: recent[0]?.order ?? -1,
      });
    return stopped;
  },
});

export const purgeThreadRow = internalMutation({
  args: { id: v.id("agentThreads") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    await agentThread.purge(ctx, id, { force: true });
    return null;
  },
});

export const purgeUser = mutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    for (const row of await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect()) {
      if (row.state.kind !== "idle")
        await cancel(ctx, components.workflow, row.state.workflowId as WorkflowId).catch(() => {});
      for (const s of await listStreams(ctx, components.agent, {
        threadId: row.threadId,
        includeStatuses: ["streaming"],
      }))
        await abortStream(ctx, components.agent, {
          streamId: s.streamId,
          reason: STOPPED_TEXT,
        }).catch(() => {});
      const [checkpoints, journalRows] = await Promise.all([
        ctx.db
          .query("fxCheckpoints")
          .withIndex("by_threadId", (q) => q.eq("threadId", row.threadId))
          .collect(),
        ctx.db
          .query("fxJournal")
          .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", row.threadId))
          .collect(),
      ]);
      for (const cp of checkpoints) {
        if (await ctx.db.system.get("_storage", cp.storageId))
          await ctx.storage.delete(cp.storageId);
        await ctx.db.delete("fxCheckpoints", cp._id);
      }
      for (const jr of journalRows) {
        if (jr.storageId && (await ctx.db.system.get("_storage", jr.storageId)))
          await ctx.storage.delete(jr.storageId);
        await ctx.db.delete("fxJournal", jr._id);
      }
      await ctx.runMutation(internal.messages.purgeThreadRow, { id: row._id });
    }
    await ctx.runMutation(components.agent.users.deleteAllForUserIdAsync, { userId });
    return null;
  },
});

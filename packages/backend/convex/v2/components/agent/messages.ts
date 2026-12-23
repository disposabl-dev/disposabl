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
import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api.js";
import { mutation, query, type QueryCtx } from "./_generated/server.js";

const DEFAULT_PAGINATION = { cursor: null, numItems: 50 };
const PENDING_TEXT = "Pending...";
const STOPPED_TEXT = "Stopped by user";
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const SUPPORTED_TYPE =
  /^(image\/(png|jpeg|webp|gif)|application\/pdf|audio\/(mpeg|mp3|wav)|text\/.+)$/;
const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

const attachmentArg = v.object({
  fileId: v.optional(v.string()),
  url: v.optional(v.string()),
  mediaType: v.string(),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});

const getMessagesReturnValue = v.object({
  ...vStreamUIMessagesReturnValue.fields,
  threadId: v.union(v.string(), v.null()),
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

export const getMessages = query({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs,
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

    const [messages, streams] = await Promise.all([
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
    ]);

    return {
      threadId: thread._id,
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
  },
  returns: v.object({
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
  }),
  handler: async (ctx, { userId, threadId, message, attachments = [] }) => {
    const text = message?.trim() ?? "";
    if (!text && attachments.length === 0) {
      throw new ConvexError("Message cannot be empty.");
    }

    let totalBytes = 0;
    const fileParts = attachments.map(({ fileId, url, mediaType, filename, size }) => {
      const normalizedType = mediaType.split(";", 1)[0].trim().toLowerCase();
      if (!SUPPORTED_TYPE.test(normalizedType)) {
        throw new ConvexError(`Unsupported attachment type: ${mediaType}.`);
      }
      if (size !== undefined) {
        if (!Number.isFinite(size) || size < 0 || size > MAX_FILE_BYTES) {
          throw new ConvexError("Each attachment must be 100 MB or smaller.");
        }
        totalBytes += size;
        if (totalBytes > MAX_TOTAL_BYTES) {
          throw new ConvexError("Attachments exceed the 500 MB limit.");
        }
      }
      if (fileId) {
        return {
          type: "file" as const,
          mediaType: normalizedType,
          filename,
          data: { type: "reference" as const, reference: { disposabl: fileId } },
        };
      }
      if (url) {
        if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
          throw new ConvexError("Attachment URL must use http or https.");
        }
        return {
          type: "file" as const,
          mediaType: normalizedType,
          filename,
          data: { type: "url" as const, url: new URL(url) },
        };
      }
      throw new ConvexError("Attachment requires a fileId or url.");
    });

    const existing = await resolveThread(ctx, userId, threadId);
    if (threadId !== undefined && !existing) throw new ConvexError("Thread not found.");

    const resolvedThreadId =
      existing?._id ?? (await createThread(ctx, components.agent, { userId }));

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

    const savedAssistant = await saveMessage(ctx, components.agent, {
      threadId: resolvedThreadId,
      userId,
      order: savedUser.message.order,
      message: { role: "assistant", content: PENDING_TEXT },
      metadata: { status: "pending" },
    });

    return {
      threadId: resolvedThreadId,
      userMessageId: savedUser.messageId,
      assistantMessageId: savedAssistant.messageId,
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

    const [[latest], activeStreams] = await Promise.all([
      listMessages(ctx, components.agent, {
        threadId: thread._id,
        paginationOpts: { cursor: null, numItems: 1 },
      }).then((res) => res.page),
      listStreams(ctx, components.agent, {
        threadId: thread._id,
        includeStatuses: ["streaming"],
      }),
    ]);

    let stopped = false;
    for (const stream of activeStreams) {
      if (await abortStream(ctx, components.agent, { streamId: stream.streamId, reason: STOPPED_TEXT })) {
        stopped = true;
      }
    }

    if (latest?.status === "pending") {
      await ctx.runMutation(components.agent.messages.updateMessage, {
        messageId: latest._id,
        patch: {
          status: "failed",
          error: STOPPED_TEXT,
          message: { role: "assistant", content: STOPPED_TEXT },
        },
      });
      stopped = true;
    }

    return stopped;
  },
});

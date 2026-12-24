import { vStreamArgs, vStreamUIMessagesReturnValue } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { createFunctionHandle, paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { mutation, query } from "../_generated/server";

const attachmentArg = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  mediaType: v.optional(v.string()),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});

const metadataArg = v.record(v.string(), v.any());

const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

export const getStatus = query({
  args: {
    threadId: v.optional(v.string()),
  },
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    metadata: v.optional(metadataArg),
  }),
  handler: async (ctx, { threadId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
    }
    return await ctx.runQuery(components.agentV2.messages.getStatus, {
      userId,
      ...(threadId !== undefined ? { threadId } : {}),
    });
  },
});

export const getMessages = query({
  args: {
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs,
  },
  returns: v.object({
    ...vStreamUIMessagesReturnValue.fields,
    threadId: v.union(v.string(), v.null()),
    metadata: v.optional(metadataArg),
  }),
  handler: async (ctx, { threadId, paginationOpts, streamArgs }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      const emptyStreams = streamArgs ? EMPTY_STREAMS[streamArgs.kind] : EMPTY_STREAMS.deltas;
      return {
        threadId: null,
        page: [],
        isDone: true,
        continueCursor: "",
        streams: emptyStreams,
      };
    }

    const res = await ctx.runQuery(components.agentV2.messages.getMessages, {
      userId,
      ...(threadId !== undefined ? { threadId } : {}),
      ...(paginationOpts !== undefined ? { paginationOpts } : {}),
      ...(streamArgs !== undefined ? { streamArgs } : {}),
    });

    // Hydrate disposabl file references into signed download URLs for client rendering.
    const page = await Promise.all(
      res.page.map(async (msg) => {
        if (!Array.isArray(msg.parts) || msg.parts.length === 0) return msg;
        let changed = false;
        const parts = await Promise.all(
          msg.parts.map(async (part) => {
            if (!part || typeof part !== "object" || part.type !== "file") return part;
            const refId = (part as { providerReference?: { disposabl?: string } })
              .providerReference?.disposabl;
            if (!refId) return part;
            const info = await ctx
              .runQuery(components.files.lib.fileInfo, { userId, fileId: refId })
              .catch(() => null);
            if (!info?.url) return part;
            changed = true;
            return { ...part, url: info.url };
          }),
        );
        return changed ? { ...msg, parts } : msg;
      }),
    );

    return { ...res, page };
  },
});

export const sendMessage = mutation({
  args: {
    threadId: v.optional(v.string()),
    message: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentArg)),
    metadata: v.optional(metadataArg),
  },
  returns: v.object({
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
    steered: v.boolean(),
  }),
  handler: async (
    ctx,
    { attachments, ...rest },
  ): Promise<{
    threadId: string;
    userMessageId: string;
    assistantMessageId: string;
    steered: boolean;
  }> => {
    const userId = await requireUserId(ctx);
    const resolvedAttachments = attachments?.length
      ? await Promise.all(
          attachments.map(async ({ fileId, storageId, mediaType, filename, size }) => {
            if (storageId !== undefined) {
              await ctx.runMutation(components.files.lib.getFile, { userId, fileId, storageId });
            }
            const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
            const resolvedSize = info.size ?? size;
            return {
              fileId,
              mediaType: info.contentType || mediaType || "application/octet-stream",
              ...(filename !== undefined ? { filename } : {}),
              ...(resolvedSize !== undefined ? { size: resolvedSize } : {}),
            };
          }),
        )
      : undefined;
    const runStepHandle: string = await createFunctionHandle(internal.v2.runner.runStep);
    return await ctx.runMutation(components.agentV2.messages.sendMessage, {
      ...rest,
      ...(resolvedAttachments ? { attachments: resolvedAttachments } : {}),
      userId,
      runStepHandle,
    });
  },
});

export const stopMessage = mutation({
  args: {
    threadId: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { threadId }) => {
    const userId = await requireUserId(ctx);
    return await ctx.runMutation(components.agentV2.messages.stopMessage, {
      userId,
      ...(threadId !== undefined ? { threadId } : {}),
    });
  },
});

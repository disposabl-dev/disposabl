import { vStreamArgs, vStreamUIMessagesReturnValue } from "@convex-dev/agent";
import { createFunctionHandle, paginationOptsValidator } from "convex/server";
import { v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import { platform } from "../functions";

export const metadataArg = v.record(v.string(), v.any());
export const attachmentArg = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  mediaType: v.optional(v.string()),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});
export const statusReturn = v.object({
  threadId: v.union(v.string(), v.null()),
  status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
  isActive: v.boolean(),
  activeOrder: v.union(v.number(), v.null()),
  metadata: v.optional(metadataArg),
});
export const streamsReturn = v.union(...vStreamUIMessagesReturnValue.fields.streams.members);
export const messagesReturn = v.object({
  ...vStreamUIMessagesReturnValue.fields,
  threadId: v.union(v.string(), v.null()),
  metadata: v.optional(metadataArg),
});
export const sendMessageReturn = v.object({
  threadId: v.string(),
  userMessageId: v.string(),
  assistantMessageId: v.string(),
  steered: v.boolean(),
});

export const getStatus = platform.internalQuery({
  platforms: true,
  description: "Check whether your persistent chat agent is idle, running, or stopping.",
  args: { userId: v.id("users"), threadId: v.optional(v.string()) },
  returns: statusReturn,
  handler: (ctx, { userId, threadId }) =>
    ctx.runQuery(components.agent.messages.getStatus, {
      userId,
      ...(threadId !== undefined && { threadId }),
    }),
});

export const getMessages = platform.internalQuery({
  platforms: true,
  description: "Read a page of messages and sync streams in your persistent chat.",
  args: {
    userId: v.id("users"),
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs,
  },
  returns: messagesReturn,
  handler: async (ctx, { userId, threadId, paginationOpts, streamArgs }) => {
    const res = await ctx.runQuery(components.agent.messages.getMessages, {
      userId,
      ...(threadId !== undefined && { threadId }),
      ...(paginationOpts !== undefined && { paginationOpts }),
      ...(streamArgs !== undefined && { streamArgs }),
    });
    const page = await Promise.all(
      res.page.map(async (msg) => {
        if (!Array.isArray(msg.parts) || !msg.parts.length) return msg;
        let changed = false;
        const parts = await Promise.all(
          msg.parts.map(async (part) => {
            const refId =
              part && typeof part === "object" && part.type === "file"
                ? (part as { providerReference?: { disposabl?: string } }).providerReference
                    ?.disposabl
                : undefined;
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

export const sendMessage = platform.internalMutation({
  platforms: true,
  description:
    "Send text or uploaded files in your persistent chat. Messages sent while the agent is replying steer the active run.",
  args: {
    userId: v.id("users"),
    threadId: v.optional(v.string()),
    message: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentArg)),
    metadata: v.optional(metadataArg),
  },
  returns: sendMessageReturn,
  handler: async (
    ctx,
    { userId, attachments, ...rest },
  ): Promise<Infer<typeof sendMessageReturn>> => {
    const resolvedAttachments = attachments?.length
      ? await Promise.all(
          attachments.map(async ({ fileId, storageId, mediaType, filename, size }) => {
            if (storageId !== undefined)
              await ctx.runMutation(components.files.lib.getFile, { userId, fileId, storageId });
            const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId }),
              resolvedSize = info.size ?? size;
            return {
              fileId,
              mediaType: info.contentType || mediaType || "application/octet-stream",
              ...(filename !== undefined && { filename }),
              ...(resolvedSize !== undefined && { size: resolvedSize }),
            };
          }),
        )
      : undefined;
    return ctx.runMutation(components.agent.messages.sendMessage, {
      ...rest,
      ...(resolvedAttachments && { attachments: resolvedAttachments }),
      userId,
      runStepHandle: await createFunctionHandle(internal.agent.runner.runStep),
    });
  },
});

export const stopMessage = platform.internalMutation({
  platforms: true,
  description: "Stop the active assistant reply and any pending steered messages in your chat.",
  args: { userId: v.id("users"), threadId: v.optional(v.string()) },
  returns: v.boolean(),
  handler: (ctx, { userId, threadId }) =>
    ctx.runMutation(components.agent.messages.stopMessage, {
      userId,
      ...(threadId !== undefined && { threadId }),
    }),
});

import { vStreamArgs, vStreamUIMessagesReturnValue } from "@convex-dev/agent";
import { createFunctionHandle, paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { internalMutation, internalQuery } from "../_generated/server";

const attachmentArg = v.object({
  fileId: v.string(),
  mediaType: v.string(),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});

const metadataArg = v.record(v.string(), v.any());

export const getMessages = internalQuery({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    paginationOpts: v.optional(paginationOptsValidator),
    streamArgs: vStreamArgs,
  },
  returns: v.object({
    ...vStreamUIMessagesReturnValue.fields,
    threadId: v.union(v.string(), v.null()),
    metadata: v.optional(metadataArg),
  }),
  handler: (ctx, args) => ctx.runQuery(components.agentV2.messages.getMessages, args),
});

export const sendMessage = internalMutation({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
    message: v.optional(v.string()),
    attachments: v.optional(v.array(attachmentArg)),
    metadata: v.optional(metadataArg),
  },
  returns: v.object({
    threadId: v.string(),
    userMessageId: v.string(),
    assistantMessageId: v.string(),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{ threadId: string; userMessageId: string; assistantMessageId: string }> => {
    const runStepHandle: string = await createFunctionHandle(internal.v2.runner.runStep);
    return await ctx.runMutation(components.agentV2.messages.sendMessage, {
      ...args,
      runStepHandle,
    });
  },
});

export const stopMessage = internalMutation({
  args: {
    userId: v.string(),
    threadId: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: (ctx, args) => ctx.runMutation(components.agentV2.messages.stopMessage, args),
});

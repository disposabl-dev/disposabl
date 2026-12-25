import { vStreamArgs, vStreamUIMessagesReturnValue } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { createFunctionHandle, getFunctionName, paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../../_generated/api";
import { env, internalMutation, mutation, query } from "../../_generated/server";

const metadataArg = v.record(v.string(), v.any());
const attachmentArg = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  mediaType: v.optional(v.string()),
  filename: v.optional(v.string()),
  size: v.optional(v.number()),
});
const EMPTY_STREAMS = {
  list: { kind: "list" as const, messages: [] },
  deltas: { kind: "deltas" as const, deltas: [] },
};

export const getStatus = query({
  args: { threadId: v.optional(v.string()) },
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    metadata: v.optional(metadataArg),
  }),
  handler: async (ctx, { threadId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
    return await ctx.runQuery(components.agentV2.messages.getStatus, { userId, ...(threadId !== undefined && { threadId }) });
  },
});

export const getMessages = query({
  args: { threadId: v.optional(v.string()), paginationOpts: v.optional(paginationOptsValidator), streamArgs: vStreamArgs },
  returns: v.object({ ...vStreamUIMessagesReturnValue.fields, threadId: v.union(v.string(), v.null()), metadata: v.optional(metadataArg) }),
  handler: async (ctx, { threadId, paginationOpts, streamArgs }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return { threadId: null, page: [], isDone: true, continueCursor: "", streams: streamArgs ? EMPTY_STREAMS[streamArgs.kind] : EMPTY_STREAMS.deltas };
    }
    const res = await ctx.runQuery(components.agentV2.messages.getMessages, {
      userId,
      ...(threadId !== undefined && { threadId }),
      ...(paginationOpts !== undefined && { paginationOpts }),
      ...(streamArgs !== undefined && { streamArgs }),
    });
    const page = await Promise.all(
      res.page.map(async (msg) => {
        if (!Array.isArray(msg.parts) || msg.parts.length === 0) return msg;
        let changed = false;
        const parts = await Promise.all(
          msg.parts.map(async (part) => {
            const refId = part && typeof part === "object" && part.type === "file"
              ? (part as { providerReference?: { disposabl?: string } }).providerReference?.disposabl
              : undefined;
            if (!refId) return part;
            const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId: refId }).catch(() => null);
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
  args: { threadId: v.optional(v.string()), message: v.optional(v.string()), attachments: v.optional(v.array(attachmentArg)), metadata: v.optional(metadataArg) },
  returns: v.object({ threadId: v.string(), userMessageId: v.string(), assistantMessageId: v.string(), steered: v.boolean() }),
  handler: async (
    ctx,
    { attachments, ...rest },
  ): Promise<{ threadId: string; userMessageId: string; assistantMessageId: string; steered: boolean }> => {
    const userId = await requireUserId(ctx);
    const resolvedAttachments = attachments?.length
      ? await Promise.all(
          attachments.map(async ({ fileId, storageId, mediaType, filename, size }) => {
            if (storageId !== undefined) await ctx.runMutation(components.files.lib.getFile, { userId, fileId, storageId });
            const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
            const resolvedSize = info.size ?? size;
            return {
              fileId,
              mediaType: info.contentType || mediaType || "application/octet-stream",
              ...(filename !== undefined && { filename }),
              ...(resolvedSize !== undefined && { size: resolvedSize }),
            };
          }),
        )
      : undefined;
    return await ctx.runMutation(components.agentV2.messages.sendMessage, {
      ...rest,
      ...(resolvedAttachments && { attachments: resolvedAttachments }),
      userId,
      runStepHandle: await createFunctionHandle(internal.v2.agent.runner.runStep),
    });
  },
});

export const stopMessage = mutation({
  args: { threadId: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { threadId }) => {
    const userId = await requireUserId(ctx);
    return await ctx.runMutation(components.agentV2.messages.stopMessage, { userId, ...(threadId !== undefined && { threadId }) });
  },
});

const matchesFn = (stored: string, fnName: string) =>
  stored === fnName || stored === fnName.replace(":", ".js:");

export const refreshTemplates = internalMutation({
  args: {
    provider: v.optional(v.union(v.literal("both"), v.literal("boat"), v.literal("cubicle"))),
    force: v.optional(v.boolean()),
  },
  returns: v.object({ scheduled: v.array(v.string()), skipped: v.array(v.string()) }),
  handler: async (ctx, { provider = "both", force = false }) => {
    const scheduled: string[] = [];
    const skipped: string[] = [];
    const active = await ctx.db.system
      .query("_scheduled_functions")
      .filter((q) => q.or(q.eq(q.field("state.kind"), "pending"), q.eq(q.field("state.kind"), "inProgress")))
      .collect();
    const isActive = (names: string[]) => active.some((job) => names.some((n) => matchesFn(job.name, n)));

    if (provider !== "cubicle" && env.BOAT_API_KEY.trim()) {
      const boatFns = [
        getFunctionName(internal.v2.agent.sandbox.refreshBoatTemplate),
        getFunctionName(internal.v2.agent.sandbox.finishBoatTemplateSnapshot),
      ];
      if (isActive(boatFns)) skipped.push("boat");
      else {
        await ctx.scheduler.runAfter(0, internal.v2.agent.sandbox.refreshBoatTemplate, { force });
        scheduled.push("boat");
      }
    }
    if (provider !== "boat" && env.CUBICLE_API_KEY?.trim()) {
      const cubicleFns = [
        getFunctionName(internal.v2.agent.sandbox.refreshCubicleTemplate),
        getFunctionName(internal.v2.agent.sandbox.cleanupCubicleTemplate),
      ];
      if (isActive(cubicleFns)) skipped.push("cubicle");
      else {
        await ctx.scheduler.runAfter(0, internal.v2.agent.sandbox.refreshCubicleTemplate, { force });
        scheduled.push("cubicle");
      }
    }
    return { scheduled, skipped };
  },
});

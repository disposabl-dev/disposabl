import { vStreamArgs, vStreamUIMessagesReturnValue } from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { createFunctionHandle, paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import { components, internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { env, internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "../../_generated/server";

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

const vTemplateProvider = v.union(v.literal("boat"), v.literal("cubicle"));

async function isJobActive(ctx: Pick<QueryCtx, "db">, jobId?: Id<"_scheduled_functions">) {
  if (!jobId) return false;
  const job = await ctx.db.system.get("_scheduled_functions", jobId);
  return job !== null && (job.state.kind === "pending" || job.state.kind === "inProgress");
}

async function upsertRefreshLock(
  ctx: Pick<MutationCtx, "db">,
  provider: "boat" | "cubicle",
  patch: { primaryJobId?: Id<"_scheduled_functions">; followUpJobId?: Id<"_scheduled_functions"> },
) {
  const row = await ctx.db
    .query("sandboxTemplateRefreshes")
    .withIndex("by_provider", (q) => q.eq("provider", provider))
    .unique();
  if (row) await ctx.db.patch("sandboxTemplateRefreshes", row._id, patch);
  else await ctx.db.insert("sandboxTemplateRefreshes", { provider, ...patch });
}

export const isScheduledJobActive = internalQuery({
  args: { jobId: v.id("_scheduled_functions") },
  returns: v.boolean(),
  handler: async (ctx, { jobId }) => isJobActive(ctx, jobId),
});

export const scheduleBoatFollowUp = internalMutation({
  args: { delayMs: v.number(), refKey: v.string(), startedAt: v.number() },
  returns: v.id("_scheduled_functions"),
  handler: async (ctx, { delayMs, refKey, startedAt }): Promise<Id<"_scheduled_functions">> => {
    const jobId: Id<"_scheduled_functions"> = await ctx.scheduler.runAfter(
      delayMs,
      internal.v2.agent.sandbox.finishBoatTemplateSnapshot,
      { refKey, startedAt },
    );
    await upsertRefreshLock(ctx, "boat", { followUpJobId: jobId });
    return jobId;
  },
});

export const scheduleCubicleCleanup = internalMutation({
  args: {
    delayMs: v.number(),
    boxId: v.string(),
    deleteBox: v.boolean(),
    attempt: v.optional(v.number()),
    parentJobId: v.optional(v.id("_scheduled_functions")),
    cancelJobId: v.optional(v.id("_scheduled_functions")),
  },
  returns: v.id("_scheduled_functions"),
  handler: async (
    ctx,
    { delayMs, boxId, deleteBox, attempt, parentJobId, cancelJobId },
  ): Promise<Id<"_scheduled_functions">> => {
    if (cancelJobId) {
      const existing = await ctx.db.system.get("_scheduled_functions", cancelJobId);
      if (existing?.state.kind === "pending") await ctx.scheduler.cancel(cancelJobId);
    }
    const row = await ctx.db
      .query("sandboxTemplateRefreshes")
      .withIndex("by_provider", (q) => q.eq("provider", "cubicle"))
      .unique();
    const resolvedParent =
      parentJobId ?? ((await isJobActive(ctx, row?.primaryJobId)) ? row?.primaryJobId : undefined);
    const jobId: Id<"_scheduled_functions"> = await ctx.scheduler.runAfter(
      delayMs,
      internal.v2.agent.sandbox.cleanupCubicleTemplate,
      {
        boxId,
        deleteBox,
        ...(attempt !== undefined && { attempt }),
        ...(resolvedParent !== undefined && { parentJobId: resolvedParent }),
      },
    );
    await upsertRefreshLock(ctx, "cubicle", { followUpJobId: jobId });
    return jobId;
  },
});

export const refreshTemplates = internalMutation({
  args: {
    provider: v.optional(v.union(v.literal("both"), vTemplateProvider)),
    force: v.optional(v.boolean()),
  },
  returns: v.object({ scheduled: v.array(v.string()), skipped: v.array(v.string()) }),
  handler: async (ctx, { provider = "both", force = false }) => {
    const scheduled: string[] = [];
    const skipped: string[] = [];
    const trySchedule = async (
      name: "boat" | "cubicle",
      schedule: () => Promise<Id<"_scheduled_functions">>,
    ) => {
      const row = await ctx.db
        .query("sandboxTemplateRefreshes")
        .withIndex("by_provider", (q) => q.eq("provider", name))
        .unique();
      if ((await isJobActive(ctx, row?.primaryJobId)) || (await isJobActive(ctx, row?.followUpJobId))) {
        skipped.push(name);
        return;
      }
      const jobId = await schedule();
      await upsertRefreshLock(ctx, name, { primaryJobId: jobId, followUpJobId: undefined });
      scheduled.push(name);
    };

    if (provider !== "cubicle" && env.BOAT_API_KEY.trim()) {
      await trySchedule("boat", () =>
        ctx.scheduler.runAfter(0, internal.v2.agent.sandbox.refreshBoatTemplate, { force }),
      );
    }
    if (provider !== "boat" && env.CUBICLE_API_KEY?.trim()) {
      await trySchedule("cubicle", () =>
        ctx.scheduler.runAfter(0, internal.v2.agent.sandbox.refreshCubicleTemplate, { force }),
      );
    }
    return { scheduled, skipped };
  },
});

import { getAuthUserId } from "@convex-dev/auth/server";
import { cancel, start, type WorkflowId } from "@convex-dev/workflow";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { env, mutation, query } from "../_generated/server";
import { checkBudget } from "../agent/internal";
import { inferAttachmentKind } from "../components/agentV2/state";
import { ensure } from "../lib/core";
import { MODEL_CONTEXT_WINDOW, resolveAgentV2Models } from "./config";

const { agentV2, files, workflow } = components;

const SUPPORTED_ATTACHMENT =
  /^(image\/(png|jpeg|webp|gif)|application\/pdf|audio\/(mpeg|mp3|wav)|text\/.+)$/;

const fileInputValidator = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  filename: v.optional(v.string()),
});

export const sendMessage = mutation({
  args: {
    message: v.optional(v.string()),
    attachments: v.optional(v.array(fileInputValidator)),
    threadKey: v.optional(v.string()),
  },
  returns: v.object({
    threadId: v.string(),
    userMessageId: v.string(),
    order: v.number(),
    steered: v.boolean(),
  }),
  handler: async (ctx, { message, attachments = [], threadKey }) => {
    const userId = await requireUserId(ctx);
    ensure(message?.trim() || attachments.length > 0, "Message cannot be empty.");

    let totalSize = 0;
    const resolvedAttachments = await Promise.all(
      attachments.map(async ({ fileId, storageId, filename }) => {
        if (storageId !== undefined) {
          await ctx.runMutation(files.lib.getFile, { userId, fileId, storageId });
        }
        const info = await ctx.runQuery(files.lib.fileInfo, { userId, fileId });
        ensure(
          SUPPORTED_ATTACHMENT.test(info.contentType),
          `Unsupported attachment type: ${info.contentType}.`,
        );
        if (info.size !== undefined) totalSize = checkBudget(info.size, totalSize);
        return {
          fileId,
          filename: filename?.trim() || "Attachment",
          mediaType: info.contentType,
          ...(info.size !== undefined && { size: info.size }),
        };
      }),
    );

    const models = resolveAgentV2Models({
      AGENT_V2_MODEL: env.AGENT_V2_MODEL,
      AGENT_V2_VERIFIER_MODEL: env.AGENT_V2_VERIFIER_MODEL,
    });

    const sent = await ctx.runMutation(agentV2.lib.sendMessage, {
      userId,
      ...(threadKey && { threadKey }),
      ...(message !== undefined && { text: message }),
      attachments: resolvedAttachments,
      model: models.lead.id,
    });

    if (sent.shouldStartWorkflow) {
      const turn = {
        userId,
        threadId: sent.threadId,
        promptMessageId: sent.userMessageId,
        order: sent.order,
        runSeq: sent.runSeq,
      };
      const workflowId = await start(ctx, internal.agentV2.workflow.processTurn, turn, {
        startAsync: true,
        onComplete: internal.agentV2.workflow.finished,
        context: turn,
      });
      await ctx.runMutation(agentV2.lib.bindWorkflow, {
        threadId: sent.threadId,
        runSeq: sent.runSeq,
        workflowId,
      });
    }

    return {
      threadId: sent.threadId,
      userMessageId: sent.userMessageId,
      order: sent.order,
      steered: sent.steered,
    };
  },
});

export const stopMessage = mutation({
  args: {
    threadKey: v.optional(v.string()),
    reason: v.optional(v.string()),
  },
  returns: v.object({
    stopped: v.boolean(),
    stoppedThroughOrder: v.number(),
  }),
  handler: async (ctx, { threadKey, reason }) => {
    const userId = await requireUserId(ctx);
    const res = await ctx.runMutation(agentV2.lib.stopMessage, {
      userId,
      ...(threadKey && { threadKey }),
      ...(reason && { reason }),
    });
    if (res.workflowIdToCancel) {
      await cancel(ctx, workflow, res.workflowIdToCancel as WorkflowId).catch(() => {});
    }
    return {
      stopped: res.stopped,
      stoppedThroughOrder: res.stoppedThroughOrder,
    };
  },
});

export const getStatus = query({
  args: { threadKey: v.optional(v.string()) },
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, { threadKey }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return { threadId: null, status: "idle" as const, isActive: false, activeOrder: null };
    }
    const res = await ctx.runQuery(agentV2.lib.getStatus, {
      userId,
      ...(threadKey && { threadKey }),
    });
    return {
      threadId: res.threadId,
      status: res.status,
      isActive: res.isActive,
      activeOrder: res.activeOrder,
    };
  },
});

export const listMessages = query({
  args: {
    threadKey: v.optional(v.string()),
    limit: v.optional(v.number()),
    beforeOrder: v.optional(v.number()),
  },
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
    hasMore: v.boolean(),
    messages: v.array(
      v.object({
        id: v.string(),
        order: v.number(),
        role: v.union(v.literal("user"), v.literal("assistant")),
        status: v.string(),
        working: v.boolean(),
        text: v.string(),
        createdAt: v.number(),
        completedAt: v.optional(v.number()),
        error: v.optional(v.string()),
        attachments: v.array(
          v.object({
            kind: v.union(v.literal("image"), v.literal("video"), v.literal("file")),
            url: v.string(),
            filename: v.string(),
            mediaType: v.optional(v.string()),
          }),
        ),
        toolSteps: v.array(
          v.object({
            id: v.string(),
            name: v.string(),
            command: v.string(),
            state: v.string(),
            exitCode: v.optional(v.number()),
            durationMs: v.optional(v.number()),
            isError: v.optional(v.boolean()),
          }),
        ),
        verification: v.optional(
          v.object({
            verdict: v.union(v.literal("PASS"), v.literal("REVISE")),
            confidence: v.optional(v.number()),
            autoMerged: v.optional(v.boolean()),
            prUrl: v.optional(v.string()),
            summary: v.optional(v.string()),
          }),
        ),
      }),
    ),
  }),
  handler: async (ctx, { threadKey, limit, beforeOrder }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return {
        threadId: null,
        status: "idle" as const,
        isActive: false,
        activeOrder: null,
        hasMore: false,
        messages: [],
      };
    }

    const res = await ctx.runQuery(agentV2.lib.listMessages, {
      userId,
      ...(threadKey && { threadKey }),
      ...(limit !== undefined && { limit }),
      ...(beforeOrder !== undefined && { beforeOrder }),
    });

    const messages = await Promise.all(
      res.messages.map(async (m) => {
        const attachments = (
          await Promise.all(
            m.attachments.map(async (att) => {
              const info = await ctx
                .runQuery(files.lib.fileInfo, { userId, fileId: att.fileId })
                .catch(() => null);
              if (!info?.url) return null;
              return {
                kind: inferAttachmentKind(att.mediaType, att.filename),
                url: info.url,
                filename: att.filename,
                ...(att.mediaType && { mediaType: att.mediaType }),
              };
            }),
          )
        ).filter((item): item is NonNullable<typeof item> => item !== null);

        return {
          id: m.id,
          order: m.order,
          role: m.role,
          status: m.status,
          working: m.working,
          text: m.text,
          createdAt: m.createdAt,
          ...(m.completedAt !== undefined && { completedAt: m.completedAt }),
          ...(m.error && { error: m.error }),
          attachments,
          toolSteps: m.toolSteps,
          ...(m.verification && { verification: m.verification }),
        };
      }),
    );

    return {
      threadId: res.threadId,
      status: res.status,
      isActive: res.isActive,
      activeOrder: res.activeOrder,
      hasMore: res.hasMore,
      messages,
    };
  },
});

export const getActiveStreamMeta = query({
  args: { threadId: v.string() },
  returns: v.array(
    v.object({
      streamId: v.string(),
      order: v.number(),
      stepIndex: v.number(),
      status: v.string(),
      lastSeq: v.number(),
    }),
  ),
  handler: async (ctx, { threadId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    return ctx.runQuery(agentV2.lib.getActiveStreamMeta, { userId, threadId });
  },
});

export const getStreamDeltas = query({
  args: {
    threadId: v.string(),
    cursors: v.array(v.object({ streamId: v.string(), afterSeq: v.number() })),
  },
  returns: v.array(
    v.object({
      streamId: v.string(),
      seq: v.number(),
      parts: v.array(v.any()),
    }),
  ),
  handler: async (ctx, { threadId, cursors }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId || !cursors.length) return [];
    return ctx.runQuery(agentV2.lib.getStreamDeltas, { userId, threadId, cursors });
  },
});

export const getUsage = query({
  args: { threadKey: v.optional(v.string()) },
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
  handler: async (ctx, { threadKey }) => {
    const userId = await getAuthUserId(ctx);
    const models = resolveAgentV2Models({
      AGENT_V2_MODEL: env.AGENT_V2_MODEL,
      AGENT_V2_VERIFIER_MODEL: env.AGENT_V2_VERIFIER_MODEL,
    });
    if (!userId) {
      return {
        model: models.lead.id,
        contextWindow: MODEL_CONTEXT_WINDOW,
        lastInputTokens: 0,
        lastCachedInputTokens: 0,
        lastOutputTokens: 0,
        lastCostUsd: 0,
        totalInputTokens: 0,
        totalCachedInputTokens: 0,
        totalOutputTokens: 0,
        totalCostUsd: 0,
        cacheHitRate: 0,
      };
    }
    return ctx.runQuery(agentV2.lib.getUsage, {
      userId,
      ...(threadKey && { threadKey }),
      defaultModel: models.lead.id,
      contextWindow: MODEL_CONTEXT_WINDOW,
    });
  },
});

export const listThreads = query({
  args: { limit: v.optional(v.number()) },
  returns: v.array(
    v.object({
      threadId: v.string(),
      threadKey: v.string(),
      title: v.optional(v.string()),
      status: v.union(v.literal("idle"), v.literal("running"), v.literal("stopping")),
      updatedAt: v.number(),
    }),
  ),
  handler: async (ctx, { limit }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    return ctx.runQuery(agentV2.lib.listThreads, {
      userId,
      ...(limit !== undefined && { limit }),
    });
  },
});

export const resetThread = mutation({
  args: { threadKey: v.optional(v.string()) },
  returns: v.boolean(),
  handler: async (ctx, { threadKey }) => {
    const userId = await requireUserId(ctx);
    const res = await ctx.runMutation(agentV2.lib.resetThread, {
      userId,
      ...(threadKey && { threadKey }),
    });
    await Promise.all(
      res.deletedStorageIds.map((id) =>
        ctx.storage.delete(id as never).catch(() => {}),
      ),
    );
    return res.deleted;
  },
});

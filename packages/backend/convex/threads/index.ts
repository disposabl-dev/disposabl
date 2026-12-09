import { paginationOptsValidator } from "convex/server";
import { v } from "convex/values";
import {
  abortStream,
  createThread,
  getFile,
  getThreadMetadata,
  listMessages as listAgentMessages,
  listStreams,
  listUIMessages,
  syncStreams,
  updateThreadMetadata,
  vStreamArgs,
  vStreamUIMessagesReturnValue,
} from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { cleanup, start, vWorkflowId } from "@convex-dev/workflow";
import { vResultValidator } from "@convex-dev/workpool";
import { components, internal } from "../_generated/api";
import {
  internalAction,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { meteredModel } from "../ai";
import { boat, ensureSandboxReady } from "../boat";
import {
  CHAT_MODEL_ID,
  TITLE_MODEL_ID,
  chatAgent,
  createChatTitleAgent,
} from "../agents";

// Threads API. Every function derives the user from the auth identity
// server-side; unauthenticated callers can neither list nor use threads.

async function requireUserId(ctx: QueryCtx | MutationCtx): Promise<string> {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new Error("Unauthenticated");
  return String(userId);
}

/** Attachments per message (picker + backend allowlist supported types only; see convex/files.ts). */
const MAX_ATTACHMENTS = 10;

/**
 * Resolve agent-component fileIds (from `files.registerUpload`) to
 * AI SDK file/image parts via `getFile`. Saved on the user message
 * together with `metadata.fileIds`, which is what makes the
 * component track file usage (URL parts aren't auto-linked).
 */
async function resolveFiles(
  ctx: MutationCtx,
  files: { fileId: string }[] | undefined,
) {
  const resolved = await Promise.all(
    (files ?? []).map(async ({ fileId }) => {
      const { file, filePart, imagePart } = await getFile(
        ctx,
        components.agent,
        fileId,
      );
      return {
        part: imagePart ?? filePart,
        fileId: file.fileId,
        filename: file.filename ?? "attachment",
      };
    }),
  );
  return {
    parts: resolved.map((r) => r.part),
    fileIds: resolved.map((r) => r.fileId),
    filenames: resolved.map((r) => r.filename),
  };
}

async function authorizeThread(ctx: QueryCtx | MutationCtx, threadId: string) {
  const userId = await requireUserId(ctx);
  const thread = await ctx.runQuery(components.agent.threads.getThread, {
    threadId,
  });
  if (!thread || thread.userId !== userId) throw new Error("Forbidden");
  return thread;
}

async function hasActiveStream(ctx: MutationCtx, threadId: string) {
  const streams = await listStreams(ctx, components.agent, {
    threadId,
    includeStatuses: ["streaming"],
  });
  return streams.length > 0;
}

async function startChatWorkflow(
  ctx: MutationCtx,
  args: { threadId: string; userId: string; promptMessageId: string; order: number },
) {
  await start(ctx, internal.workflows.chatWorkflow, {
    threadId: args.threadId,
    userId: args.userId,
    promptMessageId: args.promptMessageId,
  }, {
    onComplete: internal.threads.index.handleWorkflowComplete,
    context: { threadId: args.threadId, order: args.order },
  });
}

// Signed-out callers get an empty page (never anyone's threads), which
// keeps the return type a plain PaginationResult for usePaginatedQuery.
export const listThreads = query({
  args: { paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      return {
        page: [],
        isDone: true,
        continueCursor: args.paginationOpts.cursor ?? "",
      };
    }
    return await ctx.runQuery(components.agent.threads.listThreadsByUserId, {
      userId: String(userId),
      order: "desc",
      paginationOpts: args.paginationOpts,
    });
  },
});

/** One thread (owner only). */
export const getThread = query({
  args: { threadId: v.string() },
  handler: async (ctx, args) => authorizeThread(ctx, args.threadId),
});

/** UI messages + live stream deltas — the shape `useUIMessages(..., { stream: true })` consumes. */
export const listMessages = query({
  args: {
    threadId: v.string(),
    paginationOpts: paginationOptsValidator,
    streamArgs: vStreamArgs,
  },
  returns: vStreamUIMessagesReturnValue,
  handler: async (ctx, args) => {
    await authorizeThread(ctx, args.threadId);
    const streams = await syncStreams(ctx, components.agent, {
      threadId: args.threadId,
      streamArgs: args.streamArgs,
    });
    const paginated = await listUIMessages(ctx, components.agent, {
      threadId: args.threadId,
      paginationOpts: args.paginationOpts,
    });
    return { ...paginated, streams };
  },
});

/**
 * Save a user message and start streaming its reply in the background.
 * Creates the thread on first send. If a generation is already running
 * on this thread, the message is just saved — handleWorkflowComplete
 * starts a follow-up generation for it when the current run ends.
 */
export const sendMessage = mutation({
  args: {
    threadId: v.optional(v.string()),
    prompt: v.string(),
    files: v.optional(v.array(v.object({ fileId: v.string() }))),
  },
  returns: v.object({
    threadId: v.string(),
    messageId: v.string(),
    order: v.number(),
  }),
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const hasFiles = (args.files?.length ?? 0) > 0;
    if (!args.prompt.trim() && !hasFiles) throw new Error("Message is empty");
    if (args.prompt.length > 100_000) throw new Error("Message is too long");
    if ((args.files?.length ?? 0) > MAX_ATTACHMENTS) {
      throw new Error(`Too many attachments (max ${MAX_ATTACHMENTS})`);
    }

    const isNewThread = !args.threadId;
    const threadId = args.threadId
      ? (await authorizeThread(ctx, args.threadId))._id
      : await createThread(ctx, components.agent, {
          userId,
          title: "New chat",
        });

    // Attachments are agent-component files (see convex/files.ts):
    // resolve fileIds to AI SDK parts and save them on the user
    // message with `metadata.fileIds` tracking usage. Text-only
    // sends keep the plain prompt form.
    const resolved = await resolveFiles(ctx, args.files);
    const hasResolvedFiles = resolved.parts.length > 0;
    const { messageId, message } = hasResolvedFiles
      ? await chatAgent.saveMessage(ctx, {
          threadId,
          userId,
          message: {
            role: "user",
            content: [
              ...(args.prompt.trim()
                ? [{ type: "text" as const, text: args.prompt }]
                : []),
              ...resolved.parts,
            ],
          },
          metadata: { fileIds: resolved.fileIds },
          skipEmbeddings: true,
        })
      : await chatAgent.saveMessage(ctx, {
          threadId,
          userId,
          prompt: args.prompt,
          skipEmbeddings: true,
        });
    const order = message.order ?? 0;

    // Title generation is cosmetic and runs outside the chat workflow,
    // once per thread, right after its first message is saved.
    if (isNewThread) {
      await ctx.scheduler.runAfter(0, internal.threads.index.generateTitle, {
        threadId,
        userId,
        prompt: args.prompt.trim() ? args.prompt : resolved.filenames.join(", "),
      });
    }

    if (!(await hasActiveStream(ctx, threadId))) {
      await startChatWorkflow(ctx, { threadId, userId, promptMessageId: messageId, order });
    }
    return { threadId, messageId, order };
  },
});

/** Abort the in-flight stream for the user message at `order`. */
export const stopMessage = mutation({
  args: { threadId: v.string(), order: v.number() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    await authorizeThread(ctx, args.threadId);
    return await abortStream(ctx, components.agent, {
      threadId: args.threadId,
      order: args.order,
      reason: "Stopped by user",
    });
  },
});

/**
 * Stream the assistant reply for a saved prompt. The chat's Boat
 * sandbox is created-or-resumed once here (see convex/boat.ts) and
 * stopped when the run ends; deltas persist to the thread and stream
 * to subscribed clients.
 */
export const streamResponse = internalAction({
  args: {
    threadId: v.string(),
    userId: v.string(),
    promptMessageId: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    const sandboxRef = { ownerId: args.userId, key: args.threadId };
    // Cast: Boat's client expects ctx picks our generated types lag on.
    await ensureSandboxReady(ctx as never, sandboxRef);
    try {
      const result = await chatAgent.streamText(
        ctx,
        { threadId: args.threadId, userId: args.userId },
        {
          promptMessageId: args.promptMessageId,
          // Per-user metered model so spend rolls up to this user
          // (ai-budget component; see convex/ai.ts).
          model: meteredModel(ctx, { userId: args.userId, model: CHAT_MODEL_ID }),
        },
        { saveStreamDeltas: true },
      );
      try {
        await result.consumeStream();
        return await result.text;
      } catch (error) {
        // Partial text is already persisted as deltas. Log non-abort
        // failures so a broken model/provider config stays visible.
        const reason = error instanceof Error ? error.message : String(error);
        if (!/abort/i.test(reason)) {
          console.error("streamResponse failed", { threadId: args.threadId, error: reason });
        }
        return "";
      }
    } finally {
      try {
        await boat.stop(ctx, sandboxRef);
      } catch {
        // Best-effort: ttlSeconds auto-stop is the backstop.
      }
    }
  },
});

/** One-shot chat title; cosmetic — any failure keeps the "New chat" placeholder. */
export const generateTitle = internalAction({
  args: {
    threadId: v.string(),
    userId: v.string(),
    prompt: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      const existing = await getThreadMetadata(ctx, components.agent, {
        threadId: args.threadId,
      });
      if (existing.title && existing.title !== "New chat") return;

      const { text } = await createChatTitleAgent(
        meteredModel(ctx, { userId: args.userId, model: TITLE_MODEL_ID }),
      ).generate({ prompt: args.prompt });
      const title = text
        .replace(/\*\*/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^["'`“”‘’]+|["'`“”‘’.,]+$/g, "")
        .trim()
        .slice(0, 80)
        .trim();
      if (!title) return;
      await updateThreadMetadata(ctx, components.agent, {
        threadId: args.threadId,
        patch: { title },
      });
    } catch (error) {
      console.error("generateTitle failed", {
        threadId: args.threadId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
});

/**
 * chatWorkflow onComplete (exactly once per workflow): log failures,
 * clean up journal storage, and — if the newest message is a user
 * message sent mid-generation that no reply covers yet — start one
 * follow-up workflow for it (thread history covers any others).
 */
export const handleWorkflowComplete = internalMutation({
  args: {
    workflowId: vWorkflowId,
    result: vResultValidator,
    context: v.object({ threadId: v.string(), order: v.number() }),
  },
  handler: async (ctx, args) => {
    if (args.result.kind === "failed") {
      console.error("chatWorkflow failed", {
        threadId: args.context.threadId,
        order: args.context.order,
        error: args.result.error,
      });
    }
    await cleanup(ctx, components.workflow, args.workflowId);

    const { threadId, order } = args.context;
    const recent = await listAgentMessages(ctx, components.agent, {
      threadId,
      paginationOpts: { numItems: 50, cursor: null },
    });
    const newest = recent.page[0];
    // Assistant steps share their prompt's order; one at this order
    // means a generation for this message already exists.
    const unanswered =
      newest?.message?.role === "user" &&
      newest.order > order &&
      !recent.page.some(
        (entry) => entry.order === newest.order && entry.message?.role === "assistant",
      );
    if (!unanswered || (await hasActiveStream(ctx, threadId))) return;

    const userId =
      newest.userId ??
      (await ctx.runQuery(components.agent.threads.getThread, { threadId }))?.userId;
    if (userId) {
      await startChatWorkflow(ctx, {
        threadId,
        userId,
        promptMessageId: newest._id,
        order: newest.order,
      });
    }
  },
});

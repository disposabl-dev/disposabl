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
import {
  experimental_createSteering,
  type FilePart,
  type ImagePart,
  type TextPart,
  type UserModelMessage,
} from "ai";
import { getAuthUserId } from "@convex-dev/auth/server";
import { cleanup, start, vWorkflowId } from "@convex-dev/workflow";
import { vResultValidator } from "@convex-dev/workpool";
import { components, internal } from "../_generated/api";
import {
  internalAction,
  internalMutation,
  internalQuery,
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

/**
 * Threads API — Convex functions only (no HTTP routes).
 * Every function derives the user from the auth identity server-side:
 * unauthenticated callers can neither list nor read/send/stop threads.
 */

async function requireUserId(ctx: QueryCtx | MutationCtx): Promise<string> {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new Error("Unauthenticated");
  return String(userId);
}

/** Attachments per message (picker + backend allowlist supported types only; see convex/files.ts). */
const MAX_ATTACHMENTS = 10;

const vAttachmentFile = v.object({
  fileId: v.string(),
});

type ResolvedFiles = {
  parts: (FilePart | ImagePart)[];
  fileIds: string[];
  filenames: string[];
};

/**
 * Resolve agent-component fileIds (from `files.registerUpload`) to
 * AI SDK file/image parts via the component's `getFile`, for saving
 * on the user message together with `metadata.fileIds` (which is
 * what makes the component track file usage).
 */
async function resolveFiles(
  ctx: MutationCtx,
  files: { fileId: string }[] | undefined,
): Promise<ResolvedFiles> {
  const parts: ResolvedFiles["parts"] = [];
  const fileIds: string[] = [];
  const filenames: string[] = [];
  for (const file of files ?? []) {
    const {
      file: meta,
      filePart,
      imagePart,
    } = await getFile(ctx, components.agent, file.fileId);
    parts.push(imagePart ?? filePart);
    fileIds.push(meta.fileId);
    filenames.push(meta.filename ?? "attachment");
  }
  return { parts, fileIds, filenames };
}

/**
 * Convert a saved user message's stored content back into an AI SDK
 * user message for steering. Our user messages only carry text and
 * file/image URL parts (see resolveFiles), so conversion is narrow;
 * anything else is dropped.
 */
function toSteeringMessage(content: unknown): UserModelMessage {
  if (typeof content === "string") return { role: "user", content };
  if (!Array.isArray(content)) return { role: "user", content: "" };
  const dataOf = (data: unknown): string | undefined => {
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
      const record = data as Record<string, unknown>;
      if (record.type === "url" && typeof record.url === "string") {
        return record.url;
      }
      if (record.type === "data" && typeof record.data === "string") {
        return record.data;
      }
    }
    return undefined;
  };
  const parts: (TextPart | FilePart | ImagePart)[] = [];
  for (const part of content) {
    if (!part || typeof part !== "object") continue;
    const record = part as Record<string, unknown>;
    if (record.type === "text" && typeof record.text === "string") {
      parts.push({ type: "text", text: record.text });
    } else if (record.type === "file") {
      const data = dataOf(record.data);
      if (data) {
        parts.push({
          type: "file",
          data,
          mediaType:
            typeof record.mediaType === "string"
              ? record.mediaType
              : "application/octet-stream",
          filename:
            typeof record.filename === "string" ? record.filename : undefined,
        });
      }
    } else if (record.type === "image") {
      const image = dataOf(record.image);
      if (image) {
        parts.push({
          type: "image",
          image,
          mediaType:
            typeof record.mediaType === "string"
              ? record.mediaType
              : "image/jpeg",
        });
      }
    }
  }
  return { role: "user", content: parts };
}

async function authorizeThread(ctx: QueryCtx | MutationCtx, threadId: string) {
  const userId = await requireUserId(ctx);
  const thread = await ctx.runQuery(components.agent.threads.getThread, {
    threadId,
  });
  if (!thread || thread.userId !== userId) throw new Error("Forbidden");
  return thread;
}

/**
 * Signed-in user's threads, newest first (paginated).
 * Signed-out callers get an empty page — never anyone's threads —
 * which keeps the return type a plain PaginationResult for
 * `usePaginatedQuery` on the client.
 */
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
  handler: async (ctx, args) => {
    return await authorizeThread(ctx, args.threadId);
  },
});

/**
 * UI messages for a thread + live stream deltas.
 * This is the exact shape `useUIMessages(..., { stream: true })` consumes.
 */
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
 * Send a message: creates the thread on first send, saves the user
 * message immediately (visible + optimistic), and schedules streaming
 * in the background. Returns synchronously so the client can navigate
 * to /threads/:threadId without waiting for generation.
 */
export const sendMessage = mutation({
  args: {
    threadId: v.optional(v.string()),
    prompt: v.string(),
    files: v.optional(v.array(vAttachmentFile)),
  },
  returns: v.object({
    threadId: v.string(),
    messageId: v.string(),
    order: v.number(),
    steered: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const hasFiles = (args.files?.length ?? 0) > 0;
    if (!args.prompt.trim() && !hasFiles) {
      throw new Error("Message is empty");
    }
    if (args.prompt.length > 100_000) {
      throw new Error("Message is too long");
    }
    if ((args.files?.length ?? 0) > MAX_ATTACHMENTS) {
      throw new Error(`Too many attachments (max ${MAX_ATTACHMENTS})`);
    }

    let threadId = args.threadId;
    const isNewThread = !threadId;
    if (threadId) {
      await authorizeThread(ctx, threadId);
    } else {
      // Placeholder only — the chatTitle agent replaces it asynchronously
      // (see generateTitle below), exactly once, for this new thread.
      threadId = await createThread(ctx, components.agent, {
        userId,
        title: "New chat",
      });
    }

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

    // Chat title runs OUTSIDE the workflow: triggered right after the
    // first user message is saved, only when this send created the
    // thread (no incoming threadId). It runs once and patches the
    // thread title whenever the title agent answers.
    if (isNewThread) {
      await ctx.scheduler.runAfter(0, internal.threads.index.generateTitle, {
        threadId,
        userId,
        prompt: args.prompt.trim()
          ? args.prompt
          : resolved.filenames.join(", "),
      });
    }

    // Steering: if a generation is already running on this thread,
    // the saved message is picked up by that run — streamResponse
    // fetches it in `prepareStep` and steers it in at the next step
    // boundary (AI SDK `experimental_steering`). No new workflow is
    // started; if the run ends before delivery,
    // handleWorkflowComplete starts a follow-up generation for the
    // still-unanswered message (it's newest in thread history).
    if (!isNewThread) {
      const activeStreams = await listStreams(ctx, components.agent, {
        threadId,
        includeStatuses: ["streaming"],
      });
      if (activeStreams.length > 0) {
        return { threadId, messageId, order, steered: true };
      }
    }

    // Durable workflow for the chat reply: this mutation's outputs
    // (threadId, userId, promptMessageId) become the workflow args,
    // and the stream step's output (assistant text) is its result.
    // Nothing about the workflow is persisted by this app.
    // onComplete (handleWorkflowComplete) logs failures and cleans up
    // the workflow's journal storage exactly once.
    await start(
      ctx,
      internal.workflows.chatWorkflow,
      {
        threadId,
        userId,
        promptMessageId: messageId,
      },
      {
        onComplete: internal.threads.index.handleWorkflowComplete,
        context: { threadId, order },
      },
    );

    return { threadId, messageId, order, steered: false };
  },
});

/**
 * Abort the in-flight stream for the user message at `order`.
 * Returns false when no stream exists yet at that order (e.g. stop
 * pressed in the brief window before generation starts).
 */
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
 * Stream the assistant reply for a saved prompt via the Vercel AI SDK
 * `streamText` call inside the Agent component; deltas persist to the
 * thread (`saveStreamDeltas`) and stream to subscribed clients.
 *
 * Sandbox lifecycle (via the @boatdev/convex component): the chat's
 * Boat sandbox is created-or-resumed ONCE here at generation start
 * (ensureSandboxReady in convex/boat.ts; identity ownerId=userId,
 * key=threadId — a stopped sandbox from an earlier message in this
 * chat resumes with its disk intact), used by every bash tool call
 * in the loop (defined on the agent in agents.ts), and stopped
 * (disk snapshotted, billing halted) when the run ends. Sandbox
 * create/resume deliberately does NOT happen in prepareStep — that
 * runs before every step; prepareStep here only fetches steering
 * candidates. See convex/boat.ts.
 */
export const streamResponse = internalAction({
  args: {
    threadId: v.string(),
    userId: v.string(),
    promptMessageId: v.string(),
  },
  returns: v.string(),
  handler: async (ctx, args): Promise<string> => {
    // Defense in depth: this internal action trusts its caller (the
    // workflow started by sendMessage), but re-verify ownership so a
    // future internal caller can't stream into someone else's thread.
    const thread = await ctx.runQuery(components.agent.threads.getThread, {
      threadId: args.threadId,
    });
    if (!thread || thread.userId !== args.userId) {
      throw new Error("Forbidden");
    }

    // Create-or-resume this chat's Boat sandbox once, before
    // generation starts (throws on missing/invalid Boat
    // credentials or a sandbox error state — fail fast before
    // spending tokens).
    const sandboxRef = { ownerId: args.userId, key: args.threadId };
    // Cast: Boat's client expects GenericDataModel ctx picks; our
    // generated ActionCtx lags on runQuery options (same ctx-type
    // lag as the auth casts in convex/files.ts).
    await ensureSandboxReady(ctx as never, sandboxRef);
    try {
      // AI SDK steering (`experimental_steering`): user messages sent
      // while this generation runs are saved to the thread by
      // sendMessage (which detects the active stream and starts no
      // competing workflow). The steering object is in-memory in this
      // invocation, unreachable from sendMessage — so candidates are
      // fetched in `prepareStep` below (once per step, no polling
      // timer) and steered in; the SDK delivers each at the next step
      // boundary. A message arriving after the final step's
      // prepareStep misses this run and is picked up by
      // handleWorkflowComplete's follow-up generation instead.
      const steering = experimental_createSteering();
      let steeredAfterOrder = -1;

      // Actual agent execution: the AI SDK `streamText` tool loop
      // (see agents.ts) runs model -> tools -> model against the saved
      // prompt, persisting each step and streaming deltas to clients.
      const result = await chatAgent.streamText(
        ctx,
        { threadId: args.threadId, userId: args.userId },
        {
          promptMessageId: args.promptMessageId,
          experimental_steering: steering,
          // Once per step (agent passes prepareStep through): fetch
          // user messages saved after the prompt that we haven't
          // steered yet (order watermark) and steer them in.
          prepareStep: async () => {
            try {
              const candidates = await ctx.runQuery(
                internal.threads.index.listSteeringCandidates,
                {
                  threadId: args.threadId,
                  promptMessageId: args.promptMessageId,
                  afterOrder: steeredAfterOrder,
                },
              );
              for (const candidate of candidates) {
                steeredAfterOrder = Math.max(
                  steeredAfterOrder,
                  candidate.order,
                );
                steering
                  .steer(candidate.message, { id: candidate.id })
                  .catch(() => undefined);
              }
            } catch {
              // Transient query failure — retried at the next step;
              // the follow-up generation covers any permanent miss.
            }
            return undefined;
          },
          // Metered per-user model (ai-budget component): overrides the
          // singleton agent's model for this generation so every step's
          // cost is priced and rolled up to this user — no app-side
          // counters or pricing math. See convex/ai.ts.
          model: meteredModel(ctx, {
            userId: args.userId,
            model: CHAT_MODEL_ID,
          }),
        },
        { saveStreamDeltas: true },
      );
      try {
        await result.consumeStream();
        // The step's output, passed onward as the workflow result.
        return await result.text;
      } catch (error) {
        // Aborted/errored stream: partial text already persisted as
        // deltas. Log non-abort failures so a broken model/provider
        // config is visible instead of silently returning "".
        const reason = error instanceof Error ? error.message : String(error);
        if (!/abort/i.test(reason)) {
          console.error("streamResponse failed", {
            threadId: args.threadId,
            error: reason,
          });
        }
        return "";
      }
    } finally {
      // Shut the sandbox down (stop — disk snapshotted, resumable
      // next message in this chat, files preserved) when done.
      try {
        await boat.stop(ctx, sandboxRef);
      } catch {
        // Best-effort: ttlSeconds auto-stop is the backstop.
      }
    }
  },
});

/**
 * Chat-title generation — deliberately OUTSIDE `chatWorkflow`.
 * Scheduled by `sendMessage` exactly once per thread: after the first
 * user message is saved, only when that send created the thread
 * (no incoming threadId). Executes the title `ToolLoopAgent` directly
 * (AI SDK tool loop, `.generate()`), sanitizes its output, and patches
 * it onto the thread. Cosmetic only: any failure keeps the "New chat"
 * placeholder and never affects the chat reply.
 */
export const generateTitle = internalAction({
  args: {
    threadId: v.string(),
    userId: v.string(),
    prompt: v.string(),
  },
  handler: async (ctx, args) => {
    try {
      // Enforce once at execution, not just at scheduling: a duplicate
      // delivery or rerun must not regenerate/overwrite a real title.
      const existing = await getThreadMetadata(ctx, components.agent, {
        threadId: args.threadId,
      });
      if (existing.title && existing.title !== "New chat") return;

      // Metered like the chat generation (see streamResponse) so
      // title spend is included in the user's API cost total.
      const { text } = await createChatTitleAgent(
        meteredModel(ctx, { userId: args.userId, model: TITLE_MODEL_ID }),
      ).generate({
        prompt: args.prompt,
      });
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
      // Keep the placeholder title; the chat itself is unaffected.
      // Logged so a permanently broken title model config is visible.
      console.error("generateTitle failed", {
        threadId: args.threadId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },
});

/**
 * `chatWorkflow` onComplete (exactly once per workflow): surface
 * failures in logs with their thread/order context, and clean up the
 * workflow's journal storage so it doesn't accumulate forever.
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

    // Steering follow-up: a user message sent while this workflow
    // was generating may not have been steered into the finished run
    // (it landed after the last step boundary, or just as the run
    // ended). If the newest thread message is such a user message
    // and no generation is already answering it, start one follow-up
    // workflow for it — thread history already contains any other
    // steered-but-unanswered messages, so one run covers them all.
    const recent = await listAgentMessages(ctx, components.agent, {
      threadId: args.context.threadId,
      paginationOpts: { numItems: 50, cursor: null },
    });
    const newest = recent.page[0];
    if (
      newest?.message?.role === "user" &&
      newest.order > args.context.order &&
      // Assistant steps share their prompt's order; one at this
      // order means a generation for this message already exists.
      !recent.page.some(
        (entry) =>
          entry.order === newest.order && entry.message?.role === "assistant",
      )
    ) {
      const activeStreams = await listStreams(ctx, components.agent, {
        threadId: args.context.threadId,
        includeStatuses: ["streaming"],
      });
      if (activeStreams.length === 0) {
        const thread = await ctx.runQuery(components.agent.threads.getThread, {
          threadId: args.context.threadId,
        });
        const userId = newest.userId ?? thread?.userId;
        if (userId) {
          await start(
            ctx,
            internal.workflows.chatWorkflow,
            {
              threadId: args.context.threadId,
              userId,
              promptMessageId: newest._id,
            },
            {
              onComplete: internal.threads.index.handleWorkflowComplete,
              context: { threadId: args.context.threadId, order: newest.order },
            },
          );
        }
      }
    }
  },
});

/**
 * User messages newer than this generation's prompt (and newer than
 * `afterOrder`, the caller's steered-up-to watermark), oldest first —
 * the steering candidates `streamResponse` fetches in `prepareStep`
 * (no separate queue: the saved messages themselves are the queue,
 * and the watermark replaces per-message dedup tracking).
 */
export const listSteeringCandidates = internalQuery({
  args: {
    threadId: v.string(),
    promptMessageId: v.string(),
    afterOrder: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const { page } = await listAgentMessages(ctx, components.agent, {
      threadId: args.threadId,
      paginationOpts: { numItems: 50, cursor: null },
    });
    const prompt = page.find((entry) => entry._id === args.promptMessageId);
    if (!prompt) return [];
    const afterOrder = args.afterOrder ?? -1;
    return page
      .filter(
        (entry) =>
          entry.message?.role === "user" &&
          entry.order > prompt.order &&
          entry.order > afterOrder,
      )
      .reverse()
      .map((entry) => ({
        id: entry._id,
        order: entry.order,
        message: toSteeringMessage(entry.message?.content),
      }));
  },
});

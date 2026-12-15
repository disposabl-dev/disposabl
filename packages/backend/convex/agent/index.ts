import * as convexAgent from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { mutation, query } from "../_generated/server";

const { agent, files } = components;

const fileArg = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  filename: v.optional(v.string()),
});

const attachmentDto = v.object({
  kind: v.union(v.literal("image"), v.literal("video"), v.literal("file")),
  url: v.string(),
  filename: v.string(),
  mediaType: v.optional(v.string()),
});

const toolStepDto = v.object({
  name: v.string(),
  command: v.string(),
  state: v.string(),
  exitCode: v.optional(v.number()),
});

const messageDto = v.object({
  id: v.string(),
  key: v.string(),
  order: v.number(),
  role: v.union(v.literal("user"), v.literal("assistant")),
  status: v.string(),
  text: v.string(),
  createdAt: v.number(),
  working: v.boolean(),
  attachments: v.array(attachmentDto),
  toolSteps: v.array(toolStepDto),
});

function inferAttachmentKind(mediaType?: string, filename?: string): "image" | "video" | "file" {
  const mime = (mediaType ?? "").toLowerCase();
  const name = (filename ?? "").toLowerCase();
  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|gif|avif|heic)$/.test(name)) return "image";
  if (mime.startsWith("video/") || /\.(mp4|mov|webm|m4v)$/.test(name)) return "video";
  return "file";
}

function summarizeCommand(input: unknown): string {
  if (!input || typeof input !== "object") return "";
  const rec = input as Record<string, unknown>;
  const cmd = rec.command ?? rec.cmd ?? rec.script ?? rec.path ?? rec.query ?? rec.task ?? rec.name ?? "";
  return typeof cmd === "string" ? cmd.trim().slice(0, 120) : "";
}

function extractExitCode(output: unknown): number | undefined {
  if (!output || typeof output !== "object") return undefined;
  const code = (output as Record<string, unknown>).exitCode;
  return typeof code === "number" ? code : undefined;
}

export const getStatus = query({
  args: {},
  returns: v.object({
    threadId: v.union(v.string(), v.null()),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
  }),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { threadId: null, isActive: false, activeOrder: null };
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row) return { threadId: null, isActive: false, activeOrder: null };
    return {
      threadId: row.threadId,
      isActive: row.activeWorkflowId !== undefined,
      activeOrder: row.activeOrder ?? null,
    };
  },
});

export const listRecent = query({
  args: { limit: v.optional(v.number()) },
  returns: v.object({
    messages: v.array(messageDto),
    hasMore: v.boolean(),
    isActive: v.boolean(),
    activeOrder: v.union(v.number(), v.null()),
  }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return { messages: [], hasMore: false, isActive: false, activeOrder: null };

    const limit = Math.max(5, Math.min(100, Math.floor(args.limit ?? 5)));
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!row) return { messages: [], hasMore: false, isActive: false, activeOrder: null };

    const { threadId } = row;
    const isActive = row.activeWorkflowId !== undefined;
    const activeOrder = row.activeOrder ?? null;

    // Collect enough raw MessageDocs so tool-heavy turns never truncate visible user/assistant turns.
    const rawDocs: Array<Parameters<typeof convexAgent.toUIMessages>[0][number]> = [];
    let cursor: string | null = null;
    let reachedEnd = false;

    for (let round = 0; round < 6; round++) {
      const page = await convexAgent.listMessages(ctx, agent, {
        threadId,
        paginationOpts: { cursor, numItems: Math.min(limit * 6, 100) },
      });
      rawDocs.push(...page.page);
      const preview = convexAgent
        .toUIMessages([...rawDocs].reverse())
        .filter((m) => m.role === "user" || m.role === "assistant");
      if (page.isDone || !page.continueCursor) {
        reachedEnd = true;
        break;
      }
      cursor = page.continueCursor;
      if (preview.length >= limit + 1) break;
    }

    const uiMessages = convexAgent
      .toUIMessages([...rawDocs].reverse())
      .filter((m) => m.role === "user" || m.role === "assistant");

    // Merge live streaming deltas so active responses update reactively on every flush.
    const activeStreams = await convexAgent.listStreams(ctx, agent, {
      threadId,
      includeStatuses: ["streaming"],
    });
    if (activeStreams.length > 0) {
      const cursors = activeStreams.map((s) => ({ streamId: s.streamId, cursor: 0 }));
      const deltas = await ctx.runQuery(agent.streams.listDeltas, { threadId, cursors });
      const derived = await convexAgent.deriveUIMessagesFromDeltas(threadId, activeStreams, deltas);
      for (const streamMsg of derived) {
        if (streamMsg.role !== "assistant" && streamMsg.role !== "user") continue;
        const idx = uiMessages.findIndex(
          (m) => m.key === streamMsg.key || (m.order === streamMsg.order && m.role === streamMsg.role),
        );
        if (idx >= 0) uiMessages[idx] = streamMsg;
        else uiMessages.push(streamMsg);
      }
    }

    uiMessages.sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
    const hasMore = uiMessages.length > limit || !reachedEnd;
    const sliced = uiMessages.slice(-limit);

    const shaped = await Promise.all(
      sliced.map(async (m) => {
        const attachments: Array<{
          kind: "image" | "video" | "file";
          url: string;
          filename: string;
          mediaType?: string;
        }> = [];
        const toolSteps: Array<{
          name: string;
          command: string;
          state: string;
          exitCode?: number;
        }> = [];

        for (const p of m.parts) {
          if (p.type === "file") {
            let url = p.url ?? "";
            const ref = (p as { providerReference?: { disposabl?: string } }).providerReference;
            if (ref?.disposabl) {
              try {
                const info = await ctx.runQuery(files.lib.fileInfo, {
                  userId,
                  fileId: ref.disposabl,
                });
                url = info.url;
              } catch {
                // Keep fallback URL if file info lookup fails.
              }
            }
            if (url) {
              const filename = p.filename ?? "Attachment";
              attachments.push({
                kind: inferAttachmentKind(p.mediaType, filename),
                url,
                filename,
                ...(p.mediaType ? { mediaType: p.mediaType } : {}),
              });
            }
          } else if (typeof p.type === "string" && p.type.startsWith("tool-")) {
            const toolPart = p as {
              type: string;
              state?: string;
              input?: unknown;
              output?: unknown;
            };
            const exitCode = extractExitCode(toolPart.output);
            toolSteps.push({
              name: toolPart.type.slice("tool-".length),
              command: summarizeCommand(toolPart.input),
              state: toolPart.state ?? "done",
              ...(exitCode !== undefined ? { exitCode } : {}),
            });
          }
        }

        const role: "user" | "assistant" = m.role === "user" ? "user" : "assistant";
        const working =
          role === "assistant" &&
          (m.status === "streaming" || (isActive && activeOrder !== null && m.order >= activeOrder));

        return {
          id: m.id,
          key: m.key,
          order: m.order,
          role,
          status: m.status,
          text: m.text ?? "",
          createdAt: m._creationTime,
          working,
          attachments,
          toolSteps,
        };
      }),
    );

    return { messages: shaped, hasMore, isActive, activeOrder };
  },
});

export const sendMessage = mutation({
  args: { message: v.optional(v.string()), attachments: v.optional(v.array(fileArg)) },
  returns: v.object({ userMessageId: v.string(), steered: v.boolean() }),
  handler: async (ctx, args): Promise<{ userMessageId: string; steered: boolean }> => {
    const userId = await requireUserId(ctx);
    return ctx.runMutation(internal.agent.internal.sendMessage, { ...args, userId });
  },
});

export const stopMessage = mutation({
  args: {},
  returns: v.boolean(),
  handler: async (ctx): Promise<boolean> => {
    const userId = await requireUserId(ctx);
    return ctx.runMutation(internal.agent.internal.stopMessage, { userId });
  },
});

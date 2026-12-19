import * as convexAgent from "@convex-dev/agent";
import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v } from "convex/values";
import { components, internal } from "../_generated/api";
import { mutation, query, type QueryCtx } from "../_generated/server";

const { agent, files } = components;
const fileArg = v.object({ fileId: v.string(), storageId: v.optional(v.string()), filename: v.optional(v.string()) });
const messageDto = v.object({
  id: v.string(), key: v.string(), order: v.number(), role: v.union(v.literal("user"), v.literal("assistant")),
  status: v.string(), text: v.string(), createdAt: v.number(), working: v.boolean(),
  attachments: v.array(v.object({ kind: v.union(v.literal("image"), v.literal("video"), v.literal("file")), url: v.string(), filename: v.string(), mediaType: v.optional(v.string()) })),
  toolSteps: v.array(v.object({ name: v.string(), command: v.string(), state: v.string(), exitCode: v.optional(v.number()) })),
});
const inferKind = (mime = "", name = ""): "image" | "video" | "file" =>
  mime.toLowerCase().startsWith("image/") || /\.(png|jpe?g|webp|gif|avif|heic)$/i.test(name) ? "image"
    : mime.toLowerCase().startsWith("video/") || /\.(mp4|mov|webm|m4v)$/i.test(name) ? "video" : "file";
const summarizeCmd = (input: unknown) => { const r = input && typeof input === "object" ? (input as Record<string, unknown>) : null; const c = r ? r.command ?? r.cmd ?? r.script ?? r.path ?? r.query ?? r.task ?? r.brief ?? r.summary ?? r.name ?? "" : ""; return typeof c === "string" ? c.trim().slice(0, 120) : ""; };

async function loadPersistedUiMessages(ctx: QueryCtx, threadId: string, limit: number) {
  const rawDocs: Array<Parameters<typeof convexAgent.toUIMessages>[0][number]> = [];
  const seenTurns = new Set<string>();
  let cursor: string | null = null;
  let reachedEnd = false;
  for (let round = 0; round < 6; round++) {
    const page = await convexAgent.listMessages(ctx, agent, {
      threadId,
      paginationOpts: { cursor, numItems: Math.min(limit * 4, 80) },
    });
    for (const doc of page.page) {
      rawDocs.push(doc);
      const role = doc.message?.role;
      if (role === "user" || role === "assistant") seenTurns.add(`${doc.order}:${role}`);
    }
    if (page.isDone || !page.continueCursor) {
      reachedEnd = true;
      break;
    }
    cursor = page.continueCursor;
    if (seenTurns.size >= limit + 1) break;
  }
  const uiMessages = convexAgent
    .toUIMessages([...rawDocs].reverse())
    .filter((m) => m.role === "user" || m.role === "assistant");
  return { uiMessages, reachedEnd };
}

async function loadStreamingUiMessages(ctx: QueryCtx, threadId: string) {
  const streams = await convexAgent.listStreams(ctx, agent, { threadId, includeStatuses: ["streaming"] });
  if (!streams.length) return [];

  // Advance cursors past @convex-dev/agent's 100-delta page limit so long responses never truncate.
  const cursors = new Map<string, number>(streams.map((s) => [s.streamId, 0]));
  const allDeltas: Array<{ streamId: string; start: number; end: number; parts: unknown[] }> = [];
  for (let page = 0; page < 20; page++) {
    const batch = await ctx.runQuery(agent.streams.listDeltas, {
      threadId,
      cursors: [...cursors.entries()].map(([streamId, cursor]) => ({ streamId, cursor })),
    });
    if (!batch.length) break;
    let advanced = false;
    for (const d of batch) {
      allDeltas.push(d);
      if (d.end > (cursors.get(d.streamId) ?? 0)) {
        cursors.set(d.streamId, d.end);
        advanced = true;
      }
    }
    if (!advanced || batch.length < 100) break;
  }
  return (await convexAgent.deriveUIMessagesFromDeltas(threadId, streams, allDeltas)).filter(
    (sm) => sm.role === "assistant" || sm.role === "user",
  );
}

async function presentUiMessages(
  ctx: QueryCtx,
  userId: string,
  uiMessages: ReturnType<typeof convexAgent.toUIMessages>,
  isActive: boolean,
  activeOrder: number | null,
) {
  return Promise.all(
    uiMessages.map(async (m) => {
      const fileParts = m.parts.filter((p): p is Extract<typeof p, { type: "file" }> => p.type === "file");
      const resolvedAttachments = await Promise.all(
        fileParts.map(async (p) => {
          const refId = (p as { providerReference?: { disposabl?: string } }).providerReference?.disposabl;
          const url =
            (refId ? (await ctx.runQuery(files.lib.fileInfo, { userId, fileId: refId }).catch(() => null))?.url : null) ??
            p.url ??
            "";
          if (!url) return null;
          const filename = p.filename ?? "Attachment";
          return {
            kind: inferKind(p.mediaType, filename),
            url,
            filename,
            ...(p.mediaType && { mediaType: p.mediaType }),
          };
        }),
      );
      const toolSteps: Array<{ name: string; command: string; state: string; exitCode?: number }> = [];
      for (const p of m.parts) {
        if (typeof p.type === "string" && p.type.startsWith("tool-")) {
          const tp = p as { type: string; state?: string; input?: unknown; output?: unknown };
          const exitCode =
            tp.output && typeof tp.output === "object" && typeof (tp.output as { exitCode?: unknown }).exitCode === "number"
              ? (tp.output as { exitCode: number }).exitCode
              : undefined;
          toolSteps.push({
            name: tp.type.slice(5),
            command: summarizeCmd(tp.input),
            state: tp.state ?? "done",
            ...(exitCode !== undefined && { exitCode }),
          });
        }
      }
      const role: "user" | "assistant" = m.role === "user" ? "user" : "assistant";
      return {
        id: m.id,
        key: m.key,
        order: m.order,
        role,
        status: m.status,
        text: m.text ?? "",
        createdAt: m._creationTime,
        working: role === "assistant" && (m.status === "streaming" || (isActive && activeOrder !== null && m.order >= activeOrder)),
        attachments: resolvedAttachments.filter((a) => a !== null),
        toolSteps,
      };
    }),
  );
}

export const getStatus = query({
  args: {}, returns: v.object({ threadId: v.union(v.string(), v.null()), isActive: v.boolean(), activeOrder: v.union(v.number(), v.null()) }),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx), row = userId ? await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique() : null;
    return {
      threadId: row?.threadId ?? null,
      isActive: row !== null && row.state.kind !== "idle",
      activeOrder: row && row.state.kind !== "idle" ? row.state.activeOrder : null,
    };
  },
});

export const listHistory = query({
  args: { limit: v.optional(v.number()) },
  returns: v.object({ messages: v.array(messageDto), hasMore: v.boolean(), isActive: v.boolean(), activeOrder: v.union(v.number(), v.null()), threadId: v.union(v.string(), v.null()) }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx), row = userId ? await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique() : null;
    if (!userId || !row) return { messages: [], hasMore: false, isActive: false, activeOrder: null, threadId: null };
    const limit = Math.max(5, Math.min(100, Math.floor(args.limit ?? 5))),
      isActive = row.state.kind !== "idle",
      activeOrder = row.state.kind !== "idle" ? row.state.activeOrder : null;
    const { uiMessages, reachedEnd } = await loadPersistedUiMessages(ctx, row.threadId, limit);
    uiMessages.sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
    const messages = await presentUiMessages(ctx, userId, uiMessages.slice(-limit), isActive, activeOrder);
    return { messages, hasMore: uiMessages.length > limit || !reachedEnd, isActive, activeOrder, threadId: row.threadId };
  },
});

export const getActiveStream = query({
  args: { threadId: v.string(), activeOrder: v.union(v.number(), v.null()) },
  returns: v.array(messageDto),
  handler: async (ctx, { threadId, activeOrder }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return [];
    const row = await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    if (!row || row.threadId !== threadId) return [];
    const streaming = await loadStreamingUiMessages(ctx, threadId);
    if (!streaming.length) return [];
    streaming.sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
    return presentUiMessages(ctx, userId, streaming, true, activeOrder);
  },
});

export const listRecent = query({
  args: { limit: v.optional(v.number()) }, returns: v.object({ messages: v.array(messageDto), hasMore: v.boolean(), isActive: v.boolean(), activeOrder: v.union(v.number(), v.null()) }),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx), row = userId ? await ctx.db.query("agentThreads").withIndex("by_userId", (q) => q.eq("userId", userId)).unique() : null;
    if (!userId || !row) return { messages: [], hasMore: false, isActive: false, activeOrder: null };
    const limit = Math.max(5, Math.min(100, Math.floor(args.limit ?? 5))),
      { threadId } = row,
      isActive = row.state.kind !== "idle",
      activeOrder = row.state.kind !== "idle" ? row.state.activeOrder : null;
    const { uiMessages, reachedEnd } = await loadPersistedUiMessages(ctx, threadId, limit);
    if (isActive) {
      for (const sm of await loadStreamingUiMessages(ctx, threadId)) {
        const idx = uiMessages.findIndex((m) => m.key === sm.key || (m.order === sm.order && m.role === sm.role));
        if (idx >= 0) uiMessages[idx] = sm;
        else uiMessages.push(sm);
      }
    }
    uiMessages.sort((a, b) => a.order - b.order || a.stepOrder - b.stepOrder);
    const messages = await presentUiMessages(ctx, userId, uiMessages.slice(-limit), isActive, activeOrder);
    return { messages, hasMore: uiMessages.length > limit || !reachedEnd, isActive, activeOrder };
  },
});

export const sendMessage = mutation({ args: { message: v.optional(v.string()), attachments: v.optional(v.array(fileArg)) }, returns: v.object({ userMessageId: v.string(), steered: v.boolean() }), handler: async (ctx, args): Promise<{ userMessageId: string; steered: boolean }> => ctx.runMutation(internal.agent.internal.sendMessage, { ...args, userId: await requireUserId(ctx) }) });
export const stopMessage = mutation({ args: {}, returns: v.boolean(), handler: async (ctx): Promise<boolean> => ctx.runMutation(internal.agent.internal.stopMessage, { userId: await requireUserId(ctx) }) });

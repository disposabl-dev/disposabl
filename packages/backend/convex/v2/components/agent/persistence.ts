import { v } from "convex/values";
import { mutation, query } from "./_generated/server.js";
import { vMetadata } from "./schema.js";

export const load = query({
  args: { threadId: v.string() },
  returns: v.object({
    metadata: v.optional(vMetadata),
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.union(v.string(), v.null()),
    checkpointFileId: v.union(v.string(), v.null()),
    records: v.array(
      v.object({
        cursor: v.string(),
        data: v.union(v.bytes(), v.null()),
        fileId: v.union(v.string(), v.null()),
      }),
    ),
  }),
  handler: async (ctx, { threadId }) => {
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!session) {
      return { headCursor: null, checkpointThrough: null, checkpointFileId: null, records: [] };
    }
    const afterSeq = session.checkpointThrough ? Number(session.checkpointThrough) : 0;
    const rows = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", afterSeq))
      .order("asc")
      .collect();
    return {
      ...(session.metadata !== undefined ? { metadata: session.metadata } : {}),
      headCursor: session.headCursor,
      checkpointThrough: session.checkpointThrough ?? null,
      checkpointFileId: session.checkpointFileId ?? null,
      records: rows.map((r) => ({
        cursor: String(r.seq),
        data: r.data ?? null,
        fileId: r.fileId ?? null,
      })),
    };
  },
});

export const append = mutation({
  args: {
    userId: v.string(),
    threadId: v.string(),
    metadata: v.optional(vMetadata),
    expected: v.union(v.string(), v.null()),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    fileId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), cursor: v.string(), staleFileIds: v.array(v.string()) }),
    v.object({ ok: v.literal(false), fenced: v.literal(true), staleFileIds: v.array(v.string()) }),
  ),
  handler: async (ctx, { userId, threadId, metadata, expected, idempotencyKey, data, fileId }) => {
    const dup = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_key", (q) =>
        q.eq("threadId", threadId).eq("idempotencyKey", idempotencyKey),
      )
      .unique();
    if (dup) {
      const staleFileIds = fileId && dup.fileId !== fileId ? [fileId] : [];
      return { ok: true as const, cursor: String(dup.seq), staleFileIds };
    }

    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if ((session?.headCursor ?? null) !== expected) {
      return { ok: false as const, fenced: true as const, staleFileIds: fileId ? [fileId] : [] };
    }

    const seq = session?.headCursor ? Number(session.headCursor) + 1 : 1;
    const cursor = String(seq);
    await ctx.db.insert("fxJournal", {
      threadId,
      seq,
      idempotencyKey,
      ...(data !== undefined && { data }),
      ...(fileId !== undefined && { fileId }),
    });
    if (session) {
      await ctx.db.patch("fxSessions", session._id, {
        headCursor: cursor,
        ...(metadata !== undefined ? { metadata: { ...(session.metadata ?? {}), ...metadata } } : {}),
      });
    } else {
      await ctx.db.insert("fxSessions", {
        userId,
        threadId,
        headCursor: cursor,
        ...(metadata !== undefined ? { metadata } : {}),
      });
    }
    return { ok: true as const, cursor, staleFileIds: [] };
  },
});

export const saveCheckpoint = mutation({
  args: {
    userId: v.string(),
    threadId: v.string(),
    metadata: v.optional(vMetadata),
    through: v.string(),
    fileId: v.string(),
  },
  returns: v.object({ staleFileIds: v.array(v.string()) }),
  handler: async (ctx, { userId, threadId, metadata, through, fileId }) => {
    const staleFileIds: string[] = [];
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (session) {
      if (session.checkpointFileId && session.checkpointFileId !== fileId) {
        staleFileIds.push(session.checkpointFileId);
      }
      await ctx.db.patch("fxSessions", session._id, {
        checkpointThrough: through,
        checkpointFileId: fileId,
        ...(session.headCursor === null && { headCursor: through }),
        ...(metadata !== undefined ? { metadata: { ...(session.metadata ?? {}), ...metadata } } : {}),
      });
    } else {
      await ctx.db.insert("fxSessions", {
        userId,
        threadId,
        headCursor: through,
        checkpointThrough: through,
        checkpointFileId: fileId,
        ...(metadata !== undefined ? { metadata } : {}),
      });
    }

    const seq = Number(through);
    if (Number.isFinite(seq)) {
      const stale = await ctx.db
        .query("fxJournal")
        .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).lte("seq", seq))
        .collect();
      await Promise.all(
        stale.map(async (row) => {
          if (row.fileId) staleFileIds.push(row.fileId);
          await ctx.db.delete("fxJournal", row._id);
        }),
      );
    }
    return { staleFileIds };
  },
});

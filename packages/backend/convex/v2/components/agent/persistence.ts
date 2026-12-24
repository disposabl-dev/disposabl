import { v } from "convex/values";
import { query } from "./_generated/server.js";
import { mutation } from "./machines.js";

export const load = query({
  args: { threadId: v.string() },
  returns: v.object({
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
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!row) {
      return { headCursor: null, checkpointThrough: null, checkpointFileId: null, records: [] };
    }
    const afterSeq = Number(row.session.checkpoint?.through ?? 0);
    const rows = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", afterSeq))
      .order("asc")
      .collect();
    return {
      headCursor: row.session.head ? String(row.session.head) : null,
      checkpointThrough: row.session.checkpoint?.through ?? null,
      checkpointFileId: row.session.checkpoint?.fileId ?? null,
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
    expected: v.union(v.string(), v.null()),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    fileId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), cursor: v.string(), staleFileIds: v.array(v.string()) }),
    v.object({ ok: v.literal(false), fenced: v.literal(true), staleFileIds: v.array(v.string()) }),
  ),
  handler: async (ctx, { userId, threadId, expected, idempotencyKey, data, fileId }) => {
    if ((data === undefined) === (fileId === undefined))
      throw new Error("Expected one journal payload.");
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

    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!row || row.userId !== userId || row.session.head !== Number(expected)) {
      return { ok: false as const, fenced: true as const, staleFileIds: fileId ? [fileId] : [] };
    }

    const seq = row.session.head + 1;
    const cursor = String(seq);
    await ctx.db.insert("fxJournal", {
      threadId,
      seq,
      idempotencyKey,
      ...(data !== undefined && { data }),
      ...(fileId !== undefined && { fileId }),
    });
    await ctx.db.patch("agentThreads", row._id, { session: { ...row.session, head: seq } });
    return { ok: true as const, cursor, staleFileIds: [] };
  },
});

export const saveCheckpoint = mutation({
  args: {
    userId: v.string(),
    threadId: v.string(),
    through: v.string(),
    fileId: v.string(),
  },
  returns: v.object({ staleFileIds: v.array(v.string()) }),
  handler: async (ctx, { userId, threadId, through, fileId }) => {
    const staleFileIds: string[] = [];
    const row = await ctx.db
      .query("agentThreads")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (
      !row ||
      row.userId !== userId ||
      !Number.isSafeInteger(Number(through)) ||
      Number(through) > row.session.head ||
      Number(through) <= Number(row.session.checkpoint?.through ?? 0)
    ) {
      return { staleFileIds: row?.session.checkpoint?.fileId === fileId ? [] : [fileId] };
    }
    if (row.session.checkpoint && row.session.checkpoint.fileId !== fileId)
      staleFileIds.push(row.session.checkpoint.fileId);
    await ctx.db.patch("agentThreads", row._id, {
      session: { ...row.session, checkpoint: { through, fileId } },
    });
    const seq = Number(through);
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
    return { staleFileIds };
  },
});

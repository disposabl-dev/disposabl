import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";

export const load = internalQuery({
  args: { threadId: v.string() },
  returns: v.object({
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.union(v.string(), v.null()),
    checkpointStorageId: v.union(v.id("_storage"), v.null()),
    records: v.array(
      v.object({
        cursor: v.string(),
        data: v.union(v.bytes(), v.null()),
        storageId: v.union(v.id("_storage"), v.null()),
      }),
    ),
  }),
  handler: async (ctx, { threadId }) => {
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (!session) {
      return {
        headCursor: null,
        checkpointThrough: null,
        checkpointStorageId: null,
        records: [],
      };
    }
    const minSeq = session.checkpointThrough ? Number(session.checkpointThrough) : 0;
    const rows = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", minSeq))
      .order("asc")
      .collect();
    return {
      headCursor: session.headCursor,
      checkpointThrough: session.checkpointThrough ?? null,
      checkpointStorageId: session.checkpointStorageId ?? null,
      records: rows.map((row) => ({
        cursor: String(row.seq),
        data: row.data ?? null,
        storageId: row.storageId ?? null,
      })),
    };
  },
});

export const append = internalMutation({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    expected: v.union(v.string(), v.null()),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    storageId: v.optional(v.id("_storage")),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), cursor: v.string() }),
    v.object({ ok: v.literal(false), fenced: v.literal(true) }),
  ),
  handler: async (ctx, { userId, threadId, expected, idempotencyKey, data, storageId }) => {
    const existing = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_key", (q) => q.eq("threadId", threadId).eq("idempotencyKey", idempotencyKey))
      .unique();
    if (existing) {
      if (storageId && existing.storageId !== storageId) {
        await ctx.storage.delete(storageId).catch(() => {});
      }
      return { ok: true as const, cursor: String(existing.seq) };
    }

    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    const currentHead = session?.headCursor ?? null;
    if (currentHead !== expected) {
      if (storageId) await ctx.storage.delete(storageId).catch(() => {});
      return { ok: false as const, fenced: true as const };
    }

    const nextSeq = currentHead ? Number(currentHead) + 1 : 1;
    const cursor = String(nextSeq);
    await ctx.db.insert("fxJournal", {
      threadId,
      seq: nextSeq,
      idempotencyKey,
      ...(data !== undefined ? { data } : {}),
      ...(storageId !== undefined ? { storageId } : {}),
    });

    if (session) {
      await ctx.db.patch("fxSessions", session._id, { headCursor: cursor });
    } else {
      await ctx.db.insert("fxSessions", { userId, threadId, headCursor: cursor });
    }
    return { ok: true as const, cursor };
  },
});

export const saveCheckpoint = internalMutation({
  args: {
    userId: v.id("users"),
    threadId: v.string(),
    through: v.string(),
    storageId: v.id("_storage"),
  },
  returns: v.null(),
  handler: async (ctx, { userId, threadId, through, storageId }) => {
    const throughSeq = Number(through);
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (session) {
      if (session.checkpointStorageId && session.checkpointStorageId !== storageId) {
        await ctx.storage.delete(session.checkpointStorageId).catch(() => {});
      }
      await ctx.db.patch("fxSessions", session._id, {
        checkpointThrough: through,
        checkpointStorageId: storageId,
        ...(session.headCursor === null ? { headCursor: through } : {}),
      });
    } else {
      await ctx.db.insert("fxSessions", {
        userId,
        threadId,
        headCursor: through,
        checkpointThrough: through,
        checkpointStorageId: storageId,
      });
    }

    if (Number.isFinite(throughSeq)) {
      const stale = await ctx.db
        .query("fxJournal")
        .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).lte("seq", throughSeq))
        .collect();
      for (const row of stale) {
        if (row.storageId) await ctx.storage.delete(row.storageId).catch(() => {});
        await ctx.db.delete("fxJournal", row._id);
      }
    }
    return null;
  },
});

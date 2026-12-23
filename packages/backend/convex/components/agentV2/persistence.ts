import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

export const load = query({
  args: { threadId: v.id("threads") },
  returns: v.object({
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.union(v.string(), v.null()),
    checkpointStorageId: v.union(v.string(), v.null()),
    records: v.array(
      v.object({
        cursor: v.string(),
        data: v.union(v.bytes(), v.null()),
        storageId: v.union(v.string(), v.null()),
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
    const afterSeq = session.checkpointThrough ? Number(session.checkpointThrough) : 0;
    const rows = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", afterSeq))
      .order("asc")
      .collect();
    return {
      headCursor: session.headCursor,
      checkpointThrough: session.checkpointThrough ?? null,
      checkpointStorageId: session.checkpointStorageId ?? null,
      records: rows.map((r) => ({
        cursor: String(r.seq),
        data: r.data ?? null,
        storageId: r.storageId ?? null,
      })),
    };
  },
});

export const append = mutation({
  args: {
    userId: v.string(),
    threadId: v.id("threads"),
    expected: v.union(v.string(), v.null()),
    idempotencyKey: v.string(),
    data: v.optional(v.bytes()),
    storageId: v.optional(v.string()),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      cursor: v.string(),
      orphanStorageId: v.optional(v.string()),
    }),
    v.object({
      ok: v.literal(false),
      fenced: v.literal(true),
      orphanStorageId: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { userId, threadId, expected, idempotencyKey, data, storageId }) => {
    const dup = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_key", (q) =>
        q.eq("threadId", threadId).eq("idempotencyKey", idempotencyKey),
      )
      .unique();
    if (dup) {
      const orphanStorageId =
        storageId && dup.storageId !== storageId ? storageId : undefined;
      return {
        ok: true as const,
        cursor: String(dup.seq),
        ...(orphanStorageId && { orphanStorageId }),
      };
    }
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if ((session?.headCursor ?? null) !== expected) {
      return {
        ok: false as const,
        fenced: true as const,
        ...(storageId && { orphanStorageId: storageId }),
      };
    }
    const seq = session?.headCursor ? Number(session.headCursor) + 1 : 1;
    const cursor = String(seq);
    await ctx.db.insert("fxJournal", {
      threadId,
      seq,
      idempotencyKey,
      ...(data !== undefined && { data }),
      ...(storageId !== undefined && { storageId }),
    });
    if (session) {
      await ctx.db.patch("fxSessions", session._id, { headCursor: cursor });
    } else {
      await ctx.db.insert("fxSessions", { userId, threadId, headCursor: cursor });
    }
    return { ok: true as const, cursor };
  },
});

export const saveCheckpoint = mutation({
  args: {
    userId: v.string(),
    threadId: v.id("threads"),
    through: v.string(),
    storageId: v.string(),
  },
  returns: v.object({
    deletedStorageIds: v.array(v.string()),
  }),
  handler: async (ctx, { userId, threadId, through, storageId }) => {
    const deletedStorageIds: string[] = [];
    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if (session) {
      if (session.checkpointStorageId && session.checkpointStorageId !== storageId) {
        deletedStorageIds.push(session.checkpointStorageId);
      }
      await ctx.db.patch("fxSessions", session._id, {
        checkpointThrough: through,
        checkpointStorageId: storageId,
        ...(session.headCursor === null && { headCursor: through }),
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
    const seq = Number(through);
    if (Number.isFinite(seq)) {
      const stale = await ctx.db
        .query("fxJournal")
        .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).lte("seq", seq))
        .collect();
      await Promise.all(
        stale.map(async (row) => {
          if (row.storageId) deletedStorageIds.push(row.storageId);
          await ctx.db.delete("fxJournal", row._id);
        }),
      );
    }
    return { deletedStorageIds };
  },
});

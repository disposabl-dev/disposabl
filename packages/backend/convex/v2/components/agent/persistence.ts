import { v } from "convex/values";
import { internal } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel.js";
import { action, internalMutation, internalQuery } from "./_generated/server.js";

const INLINE_MAX = 32 * 1024;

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
      return { headCursor: null, checkpointThrough: null, checkpointStorageId: null, records: [] };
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

export const append = internalMutation({
  args: {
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
  handler: async (ctx, { threadId, expected, idempotencyKey, data, storageId }) => {
    const dup = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_key", (q) =>
        q.eq("threadId", threadId).eq("idempotencyKey", idempotencyKey),
      )
      .unique();
    if (dup) {
      if (storageId && dup.storageId !== storageId) await ctx.storage.delete(storageId).catch(() => {});
      return { ok: true as const, cursor: String(dup.seq) };
    }

    const session = await ctx.db
      .query("fxSessions")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    if ((session?.headCursor ?? null) !== expected) {
      if (storageId) await ctx.storage.delete(storageId).catch(() => {});
      return { ok: false as const, fenced: true as const };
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
    if (session) await ctx.db.patch("fxSessions", session._id, { headCursor: cursor });
    else await ctx.db.insert("fxSessions", { threadId, headCursor: cursor });
    return { ok: true as const, cursor };
  },
});

export const saveCheckpoint = internalMutation({
  args: {
    threadId: v.string(),
    through: v.string(),
    storageId: v.id("_storage"),
  },
  returns: v.null(),
  handler: async (ctx, { threadId, through, storageId }) => {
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
        ...(session.headCursor === null && { headCursor: through }),
      });
    } else {
      await ctx.db.insert("fxSessions", {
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
          if (row.storageId) await ctx.storage.delete(row.storageId).catch(() => {});
          await ctx.db.delete("fxJournal", row._id);
        }),
      );
    }
    return null;
  },
});

type LoadedState = {
  headCursor: string | null;
  checkpointThrough: string | null;
  checkpointStorageId: Id<"_storage"> | null;
  records: Array<{ cursor: string; data: ArrayBuffer | null; storageId: Id<"_storage"> | null }>;
};

type AppendResult = { ok: true; cursor: string } | { ok: false; fenced: true };

export const loadState = action({
  args: { threadId: v.string() },
  returns: v.object({
    headCursor: v.union(v.string(), v.null()),
    checkpointThrough: v.union(v.string(), v.null()),
    checkpointData: v.union(v.bytes(), v.null()),
    records: v.array(v.object({ cursor: v.string(), data: v.bytes() })),
  }),
  handler: async (
    ctx,
    { threadId },
  ): Promise<{
    headCursor: string | null;
    checkpointThrough: string | null;
    checkpointData: ArrayBuffer | null;
    records: Array<{ cursor: string; data: ArrayBuffer }>;
  }> => {
    const state: LoadedState = await ctx.runQuery(internal.persistence.load, { threadId });
    const readBlob = async (id: Id<"_storage">) => (await ctx.storage.get(id))?.arrayBuffer() ?? null;
    const [checkpointData, records] = await Promise.all([
      state.checkpointStorageId && state.checkpointThrough
        ? readBlob(state.checkpointStorageId)
        : Promise.resolve(null),
      Promise.all(
        state.records.map(async (r) => {
          const data = r.data ?? (r.storageId ? await readBlob(r.storageId) : null);
          return data ? { cursor: r.cursor, data } : null;
        }),
      ),
    ]);
    return {
      headCursor: state.headCursor,
      checkpointThrough: state.checkpointThrough,
      checkpointData,
      records: records.filter((r): r is { cursor: string; data: ArrayBuffer } => r !== null),
    };
  },
});

export const appendRecord = action({
  args: {
    threadId: v.string(),
    expected: v.union(v.string(), v.null()),
    idempotencyKey: v.string(),
    data: v.bytes(),
  },
  returns: v.union(
    v.object({ ok: v.literal(true), cursor: v.string() }),
    v.object({ ok: v.literal(false), fenced: v.literal(true) }),
  ),
  handler: async (ctx, { threadId, expected, idempotencyKey, data }): Promise<AppendResult> => {
    const big = data.byteLength > INLINE_MAX;
    const storageId = big
      ? await ctx.storage.store(new Blob([data], { type: "application/octet-stream" }))
      : undefined;
    return await ctx.runMutation(internal.persistence.append, {
      threadId,
      expected,
      idempotencyKey,
      ...(big ? { storageId } : { data }),
    });
  },
});

export const saveCheckpointData = action({
  args: { threadId: v.string(), through: v.string(), data: v.bytes() },
  returns: v.null(),
  handler: async (ctx, { threadId, through, data }): Promise<null> => {
    const storageId = await ctx.storage.store(
      new Blob([data], { type: "application/octet-stream" }),
    );
    await ctx.runMutation(internal.persistence.saveCheckpoint, { threadId, through, storageId });
    return null;
  },
});

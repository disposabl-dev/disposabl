import { v } from "convex/values";
import { journalDropsCheckpoint, journalTail } from "./journal";
import { mutation, query, type QueryCtx } from "./_generated/server.js";

async function currentHead(ctx: Pick<QueryCtx, "db">, threadId: string) {
  const [latest, checkpoint] = await Promise.all([
    ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId))
      .order("desc")
      .first(),
    ctx.db
      .query("fxCheckpoints")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique(),
  ]);
  return { head: Math.max(latest?.seq ?? 0, checkpoint?.through ?? 0), checkpoint };
}

export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: (ctx) => ctx.storage.generateUploadUrl(),
});
export const deleteUpload = mutation({
  args: { storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { storageId }) => {
    await ctx.storage.delete(storageId).catch(() => {});
    return null;
  },
});

export const load = query({
  args: { threadId: v.string() },
  returns: v.object({
    checkpointThrough: v.union(v.string(), v.null()),
    checkpointUrl: v.union(v.string(), v.null()),
    records: v.array(
      v.object({
        cursor: v.string(),
        data: v.union(v.bytes(), v.null()),
        url: v.union(v.string(), v.null()),
      }),
    ),
  }),
  handler: async (ctx, { threadId }) => {
    const checkpoint = await ctx.db
      .query("fxCheckpoints")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    const afterSeq = checkpoint?.through ?? 0;
    const [checkpointUrl, rows] = await Promise.all([
      checkpoint ? ctx.storage.getUrl(checkpoint.storageId) : Promise.resolve(null),
      ctx.db
        .query("fxJournal")
        .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", afterSeq))
        .order("asc")
        .collect(),
    ]);
    const checkpointThrough = checkpoint ? String(checkpoint.through) : null;
    const dropCheckpoint = journalDropsCheckpoint(rows, checkpointThrough);
    const records = await Promise.all(
      journalTail(rows).map(async (r) => ({
        cursor: String(r.seq),
        data: r.data ?? null,
        url: r.storageId ? await ctx.storage.getUrl(r.storageId) : null,
      })),
    );
    return {
      checkpointThrough: dropCheckpoint ? null : checkpointThrough,
      checkpointUrl: dropCheckpoint ? null : checkpointUrl,
      records,
    };
  },
});

export const append = mutation({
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
    if ((data === undefined) === (storageId === undefined))
      throw new Error("Expected one journal payload.");
    const dup = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_key", (q) =>
        q.eq("threadId", threadId).eq("idempotencyKey", idempotencyKey),
      )
      .unique();
    if (dup) {
      if (storageId && dup.storageId !== storageId)
        await ctx.storage.delete(storageId).catch(() => {});
      return { ok: true as const, cursor: String(dup.seq) };
    }
    const { head } = await currentHead(ctx, threadId);
    if (expected !== (head === 0 ? null : String(head))) {
      if (storageId) await ctx.storage.delete(storageId).catch(() => {});
      return { ok: false as const, fenced: true as const };
    }
    const seq = head + 1;
    await ctx.db.insert("fxJournal", {
      threadId,
      seq,
      idempotencyKey,
      ...(data !== undefined && { data }),
      ...(storageId !== undefined && { storageId }),
    });
    return { ok: true as const, cursor: String(seq) };
  },
});

export const saveCheckpoint = mutation({
  args: { threadId: v.string(), through: v.string(), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { threadId, through, storageId }) => {
    const seq = Number(through),
      { head, checkpoint } = await currentHead(ctx, threadId);
    if (
      !Number.isSafeInteger(seq) ||
      seq <= 0 ||
      String(seq) !== through ||
      seq > head ||
      seq <= (checkpoint?.through ?? 0)
    ) {
      if (checkpoint?.storageId !== storageId) await ctx.storage.delete(storageId).catch(() => {});
      return null;
    }
    if (checkpoint) {
      if (checkpoint.storageId !== storageId)
        await ctx.storage.delete(checkpoint.storageId).catch(() => {});
      await ctx.db.patch("fxCheckpoints", checkpoint._id, { through: seq, storageId });
    } else await ctx.db.insert("fxCheckpoints", { threadId, through: seq, storageId });
    const stale = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).lte("seq", seq))
      .collect();
    await Promise.all(
      stale.map(async (r) => {
        if (r.storageId) await ctx.storage.delete(r.storageId).catch(() => {});
        await ctx.db.delete("fxJournal", r._id);
      }),
    );
    return null;
  },
});

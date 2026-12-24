import { v } from "convex/values";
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

export const load = query({
  args: { threadId: v.string() },
  returns: v.object({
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
    const checkpoint = await ctx.db
      .query("fxCheckpoints")
      .withIndex("by_threadId", (q) => q.eq("threadId", threadId))
      .unique();
    const afterSeq = checkpoint?.through ?? 0;
    const rows = await ctx.db
      .query("fxJournal")
      .withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", afterSeq))
      .order("asc")
      .collect();
    return {
      checkpointThrough: checkpoint ? String(checkpoint.through) : null,
      checkpointFileId: checkpoint?.fileId ?? null,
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
  handler: async (ctx, { threadId, expected, idempotencyKey, data, fileId }) => {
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

    const { head } = await currentHead(ctx, threadId);
    const expectedHead = head === 0 ? null : String(head);
    if (expected !== expectedHead) {
      return { ok: false as const, fenced: true as const, staleFileIds: fileId ? [fileId] : [] };
    }

    const seq = head + 1;
    await ctx.db.insert("fxJournal", {
      threadId,
      seq,
      idempotencyKey,
      ...(data !== undefined && { data }),
      ...(fileId !== undefined && { fileId }),
    });
    return { ok: true as const, cursor: String(seq), staleFileIds: [] };
  },
});

export const saveCheckpoint = mutation({
  args: {
    threadId: v.string(),
    through: v.string(),
    fileId: v.string(),
  },
  returns: v.object({ staleFileIds: v.array(v.string()) }),
  handler: async (ctx, { threadId, through, fileId }) => {
    const seq = Number(through);
    const { head, checkpoint } = await currentHead(ctx, threadId);
    if (
      !Number.isSafeInteger(seq) ||
      seq <= 0 ||
      String(seq) !== through ||
      seq > head ||
      seq <= (checkpoint?.through ?? 0)
    ) {
      return { staleFileIds: checkpoint?.fileId === fileId ? [] : [fileId] };
    }

    const staleFileIds: string[] = [];
    if (checkpoint) {
      if (checkpoint.fileId !== fileId) staleFileIds.push(checkpoint.fileId);
      await ctx.db.patch("fxCheckpoints", checkpoint._id, { through: seq, fileId });
    } else {
      await ctx.db.insert("fxCheckpoints", { threadId, through: seq, fileId });
    }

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

import { v } from "convex/values";
import { FxFencedError, type Persistence } from "libfx";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type ActionCtx } from "../_generated/server";

const INLINE_MAX = 512 * 1024;
const toBuf = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

export const load = internalQuery({
  args: { threadId: v.string() },
  returns: v.object({ headCursor: v.union(v.string(), v.null()), checkpointThrough: v.union(v.string(), v.null()), checkpointStorageId: v.union(v.id("_storage"), v.null()), records: v.array(v.object({ cursor: v.string(), data: v.union(v.bytes(), v.null()), storageId: v.union(v.id("_storage"), v.null()) })) }),
  handler: async (ctx, { threadId }) => {
    const s = await ctx.db.query("fxSessions").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique();
    if (!s) return { headCursor: null, checkpointThrough: null, checkpointStorageId: null, records: [] };
    const rows = await ctx.db.query("fxJournal").withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).gt("seq", s.checkpointThrough ? Number(s.checkpointThrough) : 0)).order("asc").collect();
    return { headCursor: s.headCursor, checkpointThrough: s.checkpointThrough ?? null, checkpointStorageId: s.checkpointStorageId ?? null, records: rows.map((r) => ({ cursor: String(r.seq), data: r.data ?? null, storageId: r.storageId ?? null })) };
  },
});

export const append = internalMutation({
  args: { userId: v.id("users"), threadId: v.string(), expected: v.union(v.string(), v.null()), idempotencyKey: v.string(), data: v.optional(v.bytes()), storageId: v.optional(v.id("_storage")) },
  returns: v.union(v.object({ ok: v.literal(true), cursor: v.string() }), v.object({ ok: v.literal(false), fenced: v.literal(true) })),
  handler: async (ctx, { userId, threadId, expected, idempotencyKey, data, storageId }) => {
    const dup = await ctx.db.query("fxJournal").withIndex("by_threadId_and_key", (q) => q.eq("threadId", threadId).eq("idempotencyKey", idempotencyKey)).unique();
    if (dup) { if (storageId && dup.storageId !== storageId) await ctx.storage.delete(storageId).catch(() => {}); return { ok: true as const, cursor: String(dup.seq) }; }
    const s = await ctx.db.query("fxSessions").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique();
    if ((s?.headCursor ?? null) !== expected) { if (storageId) await ctx.storage.delete(storageId).catch(() => {}); return { ok: false as const, fenced: true as const }; }
    const seq = s?.headCursor ? Number(s.headCursor) + 1 : 1, cursor = String(seq);
    await ctx.db.insert("fxJournal", { threadId, seq, idempotencyKey, ...(data !== undefined && { data }), ...(storageId !== undefined && { storageId }) });
    if (s) await ctx.db.patch("fxSessions", s._id, { headCursor: cursor }); else await ctx.db.insert("fxSessions", { userId, threadId, headCursor: cursor });
    return { ok: true as const, cursor };
  },
});

export const saveCheckpoint = internalMutation({
  args: { userId: v.id("users"), threadId: v.string(), through: v.string(), storageId: v.id("_storage") }, returns: v.null(),
  handler: async (ctx, { userId, threadId, through, storageId }) => {
    const s = await ctx.db.query("fxSessions").withIndex("by_threadId", (q) => q.eq("threadId", threadId)).unique();
    if (s) { if (s.checkpointStorageId && s.checkpointStorageId !== storageId) await ctx.storage.delete(s.checkpointStorageId).catch(() => {}); await ctx.db.patch("fxSessions", s._id, { checkpointThrough: through, checkpointStorageId: storageId, ...(s.headCursor === null && { headCursor: through }) }); }
    else await ctx.db.insert("fxSessions", { userId, threadId, headCursor: through, checkpointThrough: through, checkpointStorageId: storageId });
    const seq = Number(through);
    if (Number.isFinite(seq)) {
      const stale = await ctx.db.query("fxJournal").withIndex("by_threadId_and_seq", (q) => q.eq("threadId", threadId).lte("seq", seq)).collect();
      await Promise.all(stale.map(async (r) => { if (r.storageId) await ctx.storage.delete(r.storageId).catch(() => {}); await ctx.db.delete("fxJournal", r._id); }));
    }
    return null;
  },
});

export const createConvexPersistence = (ctx: ActionCtx, userId: Id<"users">, threadId: string): Persistence => ({
  async load() {
    const state = await ctx.runQuery(internal.agent.persistence.load, { threadId });
    const readBlob = async (id: Id<"_storage">) => (await ctx.storage.get(id))?.arrayBuffer().then((b) => new Uint8Array(b));
    const [cpData, journal] = await Promise.all([
      state.checkpointStorageId && state.checkpointThrough ? readBlob(state.checkpointStorageId) : Promise.resolve(undefined),
      Promise.all(state.records.map(async (r) => { const bytes = r.data ? new Uint8Array(r.data) : r.storageId ? await readBlob(r.storageId) : undefined; return bytes ? { cursor: r.cursor, data: bytes } : null; })),
    ]);
    const valid = journal.filter((x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null);
    return { ...(cpData && state.checkpointThrough && { checkpoint: { through: state.checkpointThrough, data: cpData } }), ...(valid.length && { journal: valid }), head: state.headCursor };
  },
  async append({ expected, idempotencyKey, data }) {
    const buf = toBuf(data), big = buf.byteLength > INLINE_MAX;
    const storageId = big ? await ctx.storage.store(new Blob([buf], { type: "application/octet-stream" })) : undefined;
    const res = await ctx.runMutation(internal.agent.persistence.append, { userId, threadId, expected, idempotencyKey, ...(big ? { storageId } : { data: buf }) });
    if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
    return { cursor: res.cursor };
  },
  async saveCheckpoint({ through, data }) {
    await ctx.runMutation(internal.agent.persistence.saveCheckpoint, { userId, threadId, through, storageId: await ctx.storage.store(new Blob([toBuf(data)], { type: "application/octet-stream" })) });
  },
});

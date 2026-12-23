import { v } from "convex/values";
import { mutation, query } from "./_generated/server";

export const logBatch = mutation({
  args: {
    events: v.array(
      v.object({
        threadId: v.id("threads"),
        userId: v.string(),
        ts: v.number(),
        category: v.string(),
        event: v.string(),
        durationMs: v.optional(v.number()),
        data: v.optional(v.any()),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { events }) => {
    for (const ev of events) {
      await ctx.db.insert("events", ev);
    }
    return null;
  },
});

export const listRecent = query({
  args: {
    threadId: v.id("threads"),
    limit: v.optional(v.number()),
  },
  returns: v.array(
    v.object({
      id: v.id("events"),
      ts: v.number(),
      category: v.string(),
      event: v.string(),
      durationMs: v.optional(v.number()),
      data: v.optional(v.any()),
    }),
  ),
  handler: async (ctx, { threadId, limit }) => {
    const cap = Math.max(1, Math.min(200, Math.floor(limit ?? 50)));
    const rows = await ctx.db
      .query("events")
      .withIndex("by_threadId_and_ts", (q) => q.eq("threadId", threadId))
      .order("desc")
      .take(cap);
    return rows.map((r) => ({
      id: r._id,
      ts: r.ts,
      category: r.category,
      event: r.event,
      ...(r.durationMs !== undefined && { durationMs: r.durationMs }),
      ...(r.data !== undefined && { data: r.data }),
    }));
  },
});

import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";

export const logEvent = internalMutation({
  args: { ts: v.optional(v.number()), category: v.string(), event: v.string(), userId: v.optional(v.string()), threadId: v.optional(v.string()), appId: v.optional(v.string()), runId: v.optional(v.number()), durationMs: v.optional(v.number()), data: v.optional(v.any()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const ts = args.ts ?? Date.now();
    await ctx.db.insert("benchmarkEvents", { ...args, ts });
    console.log("[BENCH]", JSON.stringify({ ts, category: args.category, event: args.event, ...(args.durationMs !== undefined && { durationMs: args.durationMs }), ...(args.runId !== undefined && { runId: args.runId }), ...(args.data !== undefined && { data: args.data }) }));
    return null;
  },
});
export const listEvents = internalQuery({ args: { sinceTs: v.optional(v.number()), limit: v.optional(v.number()) }, returns: v.array(v.any()), handler: (ctx, { sinceTs = 0, limit = 500 }) => ctx.db.query("benchmarkEvents").withIndex("by_ts", (q) => q.gte("ts", sinceTs)).order("asc").take(Math.min(limit, 2000)) });
export const clearEvents = internalMutation({ args: {}, returns: v.number(), handler: async (ctx) => { const rows = await ctx.db.query("benchmarkEvents").take(500); await Promise.all(rows.map((r) => ctx.db.delete("benchmarkEvents", r._id))); return rows.length; } });
export const pruneOldEvents = internalMutation({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const rows = await ctx.db.query("benchmarkEvents").withIndex("by_ts", (q) => q.lt("ts", cutoff)).take(500);
    await Promise.all(rows.map((r) => ctx.db.delete("benchmarkEvents", r._id)));
    return rows.length;
  },
});

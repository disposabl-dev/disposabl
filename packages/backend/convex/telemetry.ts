import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";

const eventArgs = {
  ts: v.optional(v.number()),
  category: v.string(),
  event: v.string(),
  userId: v.optional(v.string()),
  threadId: v.optional(v.string()),
  appId: v.optional(v.string()),
  runId: v.optional(v.number()),
  durationMs: v.optional(v.number()),
  data: v.optional(v.any()),
};

export const logEvent = internalMutation({
  args: eventArgs,
  returns: v.null(),
  handler: async (ctx, args) => {
    const ts = args.ts ?? Date.now();
    await ctx.db.insert("benchmarkEvents", { ...args, ts });
    console.log("[BENCH]", JSON.stringify({ ts, category: args.category, event: args.event, ...(args.durationMs !== undefined && { durationMs: args.durationMs }), ...(args.runId !== undefined && { runId: args.runId }), ...(args.data !== undefined && { data: args.data }) }));
    return null;
  },
});

export const logEventsBatch = internalMutation({
  args: { events: v.array(v.object(eventArgs)) },
  returns: v.null(),
  handler: async (ctx, { events }) => {
    const now = Date.now();
    await Promise.all(
      events.map((e) => {
        const ts = e.ts ?? now;
        console.log("[BENCH]", JSON.stringify({ ts, category: e.category, event: e.event, ...(e.durationMs !== undefined && { durationMs: e.durationMs }), ...(e.runId !== undefined && { runId: e.runId }), ...(e.data !== undefined && { data: e.data }) }));
        return ctx.db.insert("benchmarkEvents", { ...e, ts });
      }),
    );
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
    if (rows.length === 500) {
      await ctx.scheduler.runAfter(0, internal.telemetry.pruneOldEvents, {});
    }
    return rows.length;
  },
});

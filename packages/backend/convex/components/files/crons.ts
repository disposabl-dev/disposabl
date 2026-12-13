import { cronJobs } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

const crons = cronJobs();
crons.interval("Expire uploads and retry deletions", { minutes: 15 }, internal.lib.sweep);
crons.daily("Remove unclaimed uploads", { hourUTC: 3 }, internal.crons.sweepBlobs, {});
export default crons;

// A client may finish a POST without ever sending us the storage ID.
// Only scan new blobs in this component's own storage, after a day's grace.
export const sweepBlobs = internalMutation({
  args: { cursor: v.optional(v.string()), before: v.optional(v.number()) },
  handler: async (ctx, { cursor, before = Date.now() - 86_400_000 }) => {
    const scan = await ctx.db.query("storageScan").unique();
    if (scan && scan.scannedBefore >= before) return;
    const batch = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        q.gte("_creationTime", scan?.scannedBefore ?? 0).lt("_creationTime", before),
      )
      .paginate({ numItems: 50, cursor: cursor ?? null });
    for (const blob of batch.page) {
      const file = await ctx.db
        .query("files")
        .withIndex("by_storageId", (q) => q.eq("storageId", blob._id))
        .first();
      if (!file) await ctx.storage.delete(blob._id);
    }
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.crons.sweepBlobs, { cursor: batch.continueCursor, before });
    } else if (scan) {
      await ctx.db.patch("storageScan", scan._id, { scannedBefore: before });
    } else {
      await ctx.db.insert("storageScan", { scannedBefore: before });
    }
  },
});

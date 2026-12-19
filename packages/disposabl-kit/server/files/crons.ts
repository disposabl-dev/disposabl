import { cronJobs } from "convex/server";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { readUploadKey, saveBlob } from "./lib";

const crons = cronJobs();
crons.interval("Reconcile uploads and retry deletions", { minutes: 15 }, internal.crons.sweepBlobs, {});
export default crons;

// Recover interrupted POSTs before expiring reservations. Only scan new blobs in this component.
export const sweepBlobs = internalMutation({
  args: { cursor: v.optional(v.string()), before: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { cursor, before = Date.now() }) => {
    const scan = await ctx.db.query("storageScan").first();
    if (scan && scan.scannedBefore >= before) return;
    const batch = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        q.gte("_creationTime", scan?.scannedBefore ?? 0).lt("_creationTime", before),
      )
      .paginate({ numItems: 50, cursor: cursor ?? null });
    for (const blob of batch.page) {
      const attached = await ctx.db
        .query("files")
        .withIndex("by_storageId", (q) => q.eq("storageId", blob._id))
        .first();
      if (attached) continue;
      // A file ID alone must never authorize attaching a client-supplied blob.
      const key = readUploadKey(blob.contentType);
      const file =
        key &&
        (await ctx.db
          .query("files")
          .withIndex("by_uploadKey", (q) => q.eq("uploadKey", key))
          .first());
      if (file && file.state === "pending" && !file.bucket) {
        await saveBlob(ctx, file._id, blob._id);
      } else {
        await ctx.storage.delete(blob._id);
      }
    }
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.crons.sweepBlobs, { cursor: batch.continueCursor, before });
      return;
    }
    const dueCleanup = await ctx.db
      .query("files")
      .withIndex("by_cleanupAt", (q) => q.gt("cleanupAt", 0).lte("cleanupAt", before))
      .first();
    if (batch.page.length === 0 && !dueCleanup) return;
    if (scan) await ctx.db.patch("storageScan", scan._id, { scannedBefore: before });
    else await ctx.db.insert("storageScan", { scannedBefore: before });
    if (dueCleanup) await ctx.scheduler.runAfter(0, internal.lib.sweep, { before });
  },
});

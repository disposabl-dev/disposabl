import { v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  mutation,
  type MutationCtx,
} from "./_generated/server";
import { objectFor, uploadGraceMs } from "./bucket";

const batchSize = 50;
const hour = 60 * 60 * 1000;

async function remove(ctx: MutationCtx, file: Doc<"files">) {
  if (!file.bucketUrl) {
    if (
      file.storageId &&
      (await ctx.db.system.get("_storage", file.storageId))
    ) {
      await ctx.storage.delete(file.storageId);
    }
    await ctx.db.delete("files", file._id);
    return;
  }

  // Hide it transactionally. Keep a durable retry time if the action fails
  // or the bucket credentials are temporarily unavailable.
  await ctx.db.patch("files", file._id, {
    state: "deleting",
    cleanupAt: Math.max(Date.now() + hour, file._creationTime + uploadGraceMs),
  });
  await ctx.scheduler.runAfter(0, internal.cleanup.deleteObject, {
    fileId: file._id,
    userId: file.userId,
    bucketUrl: file.bucketUrl,
  });
}

export const deleteUserFiles = mutation({
  args: { userId: v.string(), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, cursor }) => {
    const batch = await ctx.db
      .query("files")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .paginate({ numItems: batchSize, cursor: cursor ?? null });
    for (const file of batch.page) {
      if (file.state !== "deleting") await remove(ctx, file);
    }
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, api.cleanup.deleteUserFiles, {
        userId,
        cursor: batch.continueCursor,
      });
    }
    return null;
  },
});

export const deleteObject = internalAction({
  args: { fileId: v.id("files"), userId: v.string(), bucketUrl: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, userId, bucketUrl }) => {
    await objectFor(bucketUrl, userId, fileId).remove();
    await ctx.runMutation(internal.cleanup.confirmDelete, { fileId });
    return null;
  },
});

export const confirmDelete = internalMutation({
  args: { fileId: v.id("files") },
  returns: v.null(),
  handler: async (ctx, { fileId }) => {
    const file = await ctx.db.get("files", fileId);
    // A still-valid PUT can recreate an object. Leave the retry in place
    // for a second pass after the URL expires, including time for in-flight uploads.
    if (
      file?.state === "deleting" &&
      Date.now() >= file._creationTime + uploadGraceMs
    ) {
      await ctx.db.delete("files", fileId);
    }
    return null;
  },
});

export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const files = await ctx.db
      .query("files")
      .withIndex("by_cleanupAt", (q) =>
        q.gt("cleanupAt", undefined).lte("cleanupAt", Date.now()),
      )
      .take(batchSize);
    for (const file of files) await remove(ctx, file);
    if (files.length === batchSize) {
      await ctx.scheduler.runAfter(0, internal.cleanup.sweep);
    }
    return null;
  },
});

// An interrupted client may POST to Convex without ever sending us the storage ID.
// This component's isolated storage contains only uploads managed here.
export const sweepBlobs = internalMutation({
  args: { cursor: v.optional(v.string()), before: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { cursor, before = Date.now() - 24 * hour }) => {
    const scan = await ctx.db.query("storageScan").unique();
    if (scan && scan.scannedBefore >= before) return null;
    const batch = await ctx.db.system
      .query("_storage")
      .withIndex("by_creation_time", (q) =>
        q
          .gte("_creationTime", scan?.scannedBefore ?? 0)
          .lt("_creationTime", before),
      )
      .paginate({ numItems: batchSize, cursor: cursor ?? null });
    for (const blob of batch.page) {
      const file = await ctx.db
        .query("files")
        .withIndex("by_storageId", (q) => q.eq("storageId", blob._id))
        .first();
      if (!file) await ctx.storage.delete(blob._id);
    }
    if (!batch.isDone) {
      await ctx.scheduler.runAfter(0, internal.cleanup.sweepBlobs, {
        cursor: batch.continueCursor,
        before,
      });
    } else if (scan) {
      await ctx.db.patch("storageScan", scan._id, { scannedBefore: before });
    } else {
      await ctx.db.insert("storageScan", { scannedBefore: before });
    }
    return null;
  },
});

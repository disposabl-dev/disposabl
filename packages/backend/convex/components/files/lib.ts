import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  type QueryCtx,
} from "./_generated/server";
import { objectFor, uploadBucket, uploadGraceMs } from "./bucket";

const ownedFile = { userId: v.string(), fileId: v.id("files") };
const completion = { ...ownedFile, storageId: v.optional(v.id("_storage")) };

async function requireFile(ctx: QueryCtx, userId: string, fileId: Id<"files">) {
  const file = await ctx.db.get("files", fileId);
  if (!file || file.userId !== userId || file.state === "deleting") {
    throw new ConvexError("File not found");
  }
  return file;
}

// A Convex POST returns a new storage ID. Bind it to this specific reservation
// so knowing someone else's storage ID is insufficient to claim their blob.
function uploadType(type: string, id: Id<"files">) {
  return `${type}; disposabl-upload=${id}`;
}

export const generateUploadUrl = mutation({
  args: { userId: v.string(), contentType: v.optional(v.string()) },
  returns: v.object({
    fileId: v.id("files"),
    method: v.union(v.literal("PUT"), v.literal("POST")),
    url: v.string(),
    contentType: v.string(),
  }),
  handler: async (ctx, args) => {
    const contentType = args.contentType?.trim() || "application/octet-stream";
    if (contentType.length > 255 || /[^ -~]/.test(contentType)) {
      throw new ConvexError("Invalid content type");
    }
    const bucketUrl = uploadBucket();
    const fileId = await ctx.db.insert("files", {
      userId: args.userId,
      contentType,
      bucketUrl,
      state: "pending",
      cleanupAt: Date.now() + uploadGraceMs,
    });
    if (bucketUrl) {
      const url = await objectFor(bucketUrl, args.userId, fileId).signedUrl(
        "PUT",
      );
      return { fileId, method: "PUT" as const, url, contentType };
    }
    return {
      fileId,
      method: "POST" as const,
      url: await ctx.storage.generateUploadUrl(),
      contentType: uploadType(contentType, fileId),
    };
  },
});

export const pendingBucket = internalQuery({
  args: ownedFile,
  returns: v.union(v.null(), v.string()),
  handler: async (ctx, { userId, fileId }) => {
    const file = await requireFile(ctx, userId, fileId);
    if (!file.bucketUrl) throw new ConvexError("Missing storage ID");
    return file.state === "pending" ? file.bucketUrl : null;
  },
});

export const completeUpload = action({
  args: completion,
  returns: v.id("files"),
  handler: async (ctx, args): Promise<Id<"files">> => {
    const { userId, fileId } = args;
    if (!args.storageId) {
      const url = await ctx.runQuery(internal.lib.pendingBucket, {
        userId,
        fileId,
      });
      if (url) await objectFor(url, userId, fileId).verify();
    }
    return await ctx.runMutation(internal.lib.finish, args);
  },
});

export const finish = internalMutation({
  args: completion,
  returns: v.id("files"),
  handler: async (ctx, { userId, fileId, storageId }) => {
    // Recheck ownership and deletion after the network call.
    const file = await requireFile(ctx, userId, fileId);
    if (file.state === "ready") {
      if (file.storageId !== storageId) {
        throw new ConvexError("Already uploaded");
      }
      return fileId;
    }
    if (storageId) {
      const blob = await ctx.db.system.get("_storage", storageId);
      if (
        file.bucketUrl ||
        blob?.contentType !== uploadType(file.contentType, fileId)
      ) {
        throw new ConvexError("Upload does not match file");
      }
    } else if (!file.bucketUrl) {
      throw new ConvexError("Missing storage ID");
    }
    await ctx.db.patch("files", fileId, {
      storageId,
      state: "ready",
      cleanupAt: undefined,
    });
    return fileId;
  },
});

export const getFile = mutation({
  args: ownedFile,
  returns: v.string(),
  handler: async (ctx, { userId, fileId }) => {
    const file = await requireFile(ctx, userId, fileId);
    if (file.state === "ready") {
      if (file.bucketUrl) {
        return await objectFor(file.bucketUrl, userId, fileId).signedUrl("GET");
      }
      if (file.storageId) {
        const url = await ctx.storage.getUrl(file.storageId);
        if (url) return url;
      }
    }
    throw new ConvexError("File not found");
  },
});

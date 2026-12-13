import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, type MutationCtx } from "./_generated/server";
import { downloadBucket, signedUrl, uploadBucket } from "./buckets";

async function requireUser(ctx: MutationCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Sign in required");
  return userId;
}

async function ownedFile(ctx: MutationCtx, fileId: Id<"files">) {
  const userId = await requireUser(ctx);
  const file = await ctx.db.get("files", fileId);
  if (!file || file.userId !== userId) throw new ConvexError("File not found");
  return file;
}

// Convex returns a storage ID to the client. Bind it to this exact upload
// through the stored MIME parameter so another user can't claim a known ID.
const uploadTag = (fileId: Id<"files">) => `disposabl-upload=${fileId}`;

export const generateUploadUrl = mutation({
  args: { contentType: v.string() },
  returns: v.object({
    fileId: v.id("files"),
    url: v.string(),
    method: v.union(v.literal("PUT"), v.literal("POST")),
    contentType: v.string(),
  }),
  handler: async (ctx, { contentType }) => {
    const userId = await requireUser(ctx);
    const bucket = uploadBucket();
    const fileId = await ctx.db.insert("files", {
      userId,
      storage: bucket ? { bucketUrl: bucket.bucketUrl } : null,
    });
    const type = contentType || "application/octet-stream";
    if (bucket) {
      return {
        fileId,
        url: await signedUrl(bucket, userId, fileId, "PUT"),
        method: "PUT" as const,
        contentType: type,
      };
    }
    return {
      fileId,
      url: await ctx.storage.generateUploadUrl(),
      method: "POST" as const,
      contentType: `${type}; ${uploadTag(fileId)}`,
    };
  },
});

export const finishConvexUpload = mutation({
  args: { fileId: v.id("files"), storageId: v.id("_storage") },
  returns: v.null(),
  handler: async (ctx, { fileId, storageId }) => {
    const { storage } = await ownedFile(ctx, fileId);
    if (storage !== null) {
      throw new ConvexError("Upload already complete");
    }
    const metadata = await ctx.db.system.get("_storage", storageId);
    if (
      metadata?.contentType?.split(";").at(-1)?.trim() !== uploadTag(fileId)
    ) {
      throw new ConvexError("Invalid upload");
    }
    await ctx.db.patch("files", fileId, { storage: { storageId } });
    return null;
  },
});

// A fresh signature is required on each call, even when the row hasn't changed.
export const getFile = mutation({
  args: { fileId: v.id("files") },
  returns: v.string(),
  handler: async (ctx, { fileId }) => {
    const { userId, storage } = await ownedFile(ctx, fileId);
    if (!storage) throw new ConvexError("File not found");
    if ("bucketUrl" in storage) {
      return signedUrl(
        downloadBucket(storage.bucketUrl),
        userId,
        fileId,
        "GET",
      );
    }
    const url = await ctx.storage.getUrl(storage.storageId);
    if (!url) throw new ConvexError("File not found");
    return url;
  },
});

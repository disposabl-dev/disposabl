import { AwsClient } from "aws4fetch";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  env,
  internalAction,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { uploadResult } from "./schema";

const hour = 60 * 60 * 1000;
const uploadTag = "; disposabl-upload=";
const job = { fileId: v.id("files"), state: v.union(v.literal("pending"), v.literal("deleting")) };

type BucketTarget = {
  url: string;
  client: AwsClient;
  key: (userId: string, fileId: string) => URL;
  sign: (userId: string, fileId: string, contentType?: string, disposition?: string) => Promise<string>;
  versioned: boolean;
};

const bucketCache = new Map<string, BucketTarget>();

// New files use the first configured bucket. Existing files keep their original location.
function bucket(original?: string): BucketTarget | undefined {
  for (const prefix of ["B2", "R2"] as const) {
    const name = env[`${prefix}_BUCKET`]?.trim();
    const endpoint = env[`${prefix}_ENDPOINT`]?.trim();
    const accessKeyId = env[`${prefix}_ACCESS_KEY_ID`]?.trim();
    const secretAccessKey = env[`${prefix}_SECRET_ACCESS_KEY`]?.trim();
    if (!name || !endpoint || !accessKeyId || !secretAccessKey) continue;

    if (!URL.canParse(endpoint)) throw new ConvexError(`Invalid ${prefix} endpoint`);
    const host = new URL(endpoint);
    const url = `${host.origin}/${encodeURIComponent(name)}`;
    if (original && original !== url) continue;
    // Some installations use R2_* with a Backblaze endpoint.
    const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(host.hostname)?.[1];
    if (host.protocol !== "https:" || (prefix === "B2" && !region)) {
      throw new ConvexError(`Invalid ${prefix} endpoint`);
    }
    const cacheKey = `${url}|${region ?? "auto"}|${accessKeyId}|${secretAccessKey}`;
    const cached = bucketCache.get(cacheKey);
    if (cached) return cached;

    const client = new AwsClient({
      accessKeyId,
      secretAccessKey,
      service: "s3",
      region: region ?? "auto",
      retries: 2,
    });
    // Keep opaque subjects in one path segment even after the S3 signer decodes it.
    const key = (userId: string, fileId: string) => {
      const owner = encodeURIComponent(userId).replaceAll(".", "%2E").replaceAll("%", "%25");
      return new URL(`${url}/files/${owner}/${fileId}`);
    };
    async function sign(userId: string, fileId: string, contentType?: string, disposition?: string) {
      const method = contentType ? "PUT" : "GET";
      const object = key(userId, fileId);
      object.searchParams.set("X-Amz-Expires", method === "PUT" ? "3600" : "300");
      if (method === "GET" && disposition) {
        object.searchParams.set("response-content-disposition", disposition);
      }
      const signed = await client.sign(object, {
        method,
        headers: contentType
          ? { "Content-Type": contentType, ...(disposition && { "Content-Disposition": disposition }) }
          : undefined,
        aws: { signQuery: true, allHeaders: true },
      });
      return signed.url;
    }
    const target: BucketTarget = { url, client, key, sign, versioned: !!region };
    bucketCache.set(cacheKey, target);
    return target;
  }
  if (original) throw new ConvexError("File bucket is no longer configured");
}

export const generateUploadUrl = mutation({
  args: { userId: v.string(), contentType: v.optional(v.string()), disposition: v.optional(v.string()) },
  returns: uploadResult,
  handler: async (ctx, { userId, contentType: type, disposition }) => {
    const contentType = type?.split(";", 1)[0].trim() || "application/octet-stream";
    if (contentType.length > 255 || !/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(contentType))
      throw new ConvexError("Invalid content type");
    const target = bucket();
    const uploadKey = target ? undefined : crypto.randomUUID();
    const fileId = await ctx.db.insert("files", {
      userId,
      bucket: target?.url,
      // The bucket PUT signature binds Content-Type. Convex uploads have blob metadata instead.
      contentType: target ? contentType : undefined,
      ...(disposition ? { disposition } : {}),
      uploadKey,
      state: "pending",
      cleanupAt: Date.now() + (target ? 2 : 24) * hour,
    });
    if (target) {
      const url = await target.sign(userId, fileId, contentType, disposition);
      return { fileId, url, method: "PUT" as const, contentType };
    }
    // Bind the blob returned by Convex POST to this specific upload.
    const url = await ctx.storage.generateUploadUrl();
    return { fileId, url, method: "POST" as const, contentType: contentType + uploadTag + uploadKey };
  },
});

export function readUploadKey(contentType?: string) {
  const parts = contentType?.split(uploadTag);
  return parts?.length === 2 ? parts[1] : undefined;
}

export function saveBlob(ctx: MutationCtx, fileId: Id<"files">, storageId: Id<"_storage">) {
  return ctx.db.patch("files", fileId, {
    storageId,
    uploadKey: undefined,
    state: "ready",
    cleanupAt: undefined,
  });
}

async function attachBlob(ctx: MutationCtx, file: Doc<"files">, rawId: string) {
  const storageId = ctx.db.system.normalizeId("_storage", rawId);
  if (!storageId) throw new ConvexError("File not found");
  if (file.bucket) throw new ConvexError("Unexpected storage ID");
  if (file.storageId === storageId) return storageId;
  if (file.storageId) throw new ConvexError("Already uploaded");
  const blob = await ctx.db.system.get("_storage", storageId);
  // Reservations issued before upload keys were introduced carry the file ID instead.
  if (readUploadKey(blob?.contentType) !== (file.uploadKey ?? file._id))
    throw new ConvexError("Upload does not match file");
  await saveBlob(ctx, file._id, storageId);
  return storageId;
}

async function ownedFile(ctx: QueryCtx, userId: string, fileId: string) {
  const id = ctx.db.normalizeId("files", fileId);
  const file = id && (await ctx.db.get("files", id));
  if (!file || file.userId !== userId || file.state === "deleting") throw new ConvexError("File not found");
  return file;
}

async function downloadUrl(ctx: QueryCtx, file: Doc<"files">, storageId = file.storageId) {
  if (file.bucket) return bucket(file.bucket)!.sign(file.userId, file._id, undefined, file.disposition);
  const url = storageId && (await ctx.storage.getUrl(storageId));
  if (!url) throw new ConvexError("File not found");
  return url;
}

export const getFile = mutation({
  args: { fileId: v.string(), userId: v.string(), storageId: v.optional(v.string()) },
  returns: v.string(),
  handler: async (ctx, { fileId, userId, storageId }) => {
    const file = await ownedFile(ctx, userId, fileId);
    // A successful PUT is immediately readable. A POST can attach its blob on first read.
    const blob = storageId === undefined ? file.storageId : await attachBlob(ctx, file, storageId);
    return downloadUrl(ctx, file, blob);
  },
});

export const fileInfo = query({
  args: { fileId: v.string(), userId: v.string() },
  returns: v.object({ url: v.string(), contentType: v.string(), size: v.optional(v.number()) }),
  handler: async (ctx, { fileId, userId }) => {
    const file = await ownedFile(ctx, userId, fileId);
    const blob = file.storageId && (await ctx.db.system.get("_storage", file.storageId));
    const contentType = blob?.contentType ?? file.contentType;
    return {
      url: await downloadUrl(ctx, file),
      size: blob?.size,
      contentType: contentType?.split(";", 1)[0].trim().toLowerCase() || "application/octet-stream",
    };
  },
});

async function cleanup(ctx: MutationCtx, file: Doc<"files">, state: "pending" | "deleting") {
  const fileId = file._id;
  if (!file.bucket) {
    if (file.storageId && (await ctx.db.system.get("_storage", file.storageId)))
      await ctx.storage.delete(file.storageId);
    return ctx.db.delete("files", fileId);
  }
  // Retry failures and recheck recent PUTs after their upload URL has expired.
  const cleanupAt = Math.max(Date.now() + hour, file._creationTime + 2 * hour);
  await ctx.db.patch("files", fileId, { state, cleanupAt });
  await ctx.scheduler.runAfter(0, internal.lib.reconcile, {
    fileId,
    state,
    userId: file.userId,
    bucketUrl: file.bucket,
  });
}

async function deletePage(ctx: MutationCtx, { userId, cursor }: { userId: string; cursor?: string }) {
  const batch = await ctx.db
    .query("files")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .paginate({ numItems: 50, cursor: cursor ?? null });
  await Promise.all(batch.page.filter((f) => f.state !== "deleting").map((f) => cleanup(ctx, f, "deleting")));
  if (!batch.isDone)
    await ctx.scheduler.runAfter(0, internal.lib.deleteBatch, { userId, cursor: batch.continueCursor });
}

export const deleteFiles = mutation({
  args: { userId: v.string(), fileIds: v.array(v.string()) },
  returns: v.number(),
  handler: async (ctx, { userId, fileIds }) => {
    const docs = await Promise.all(
      [...new Set(fileIds)].map(async (rawId) => {
        const id = ctx.db.normalizeId("files", rawId);
        return id ? ctx.db.get("files", id) : null;
      }),
    );
    const owned = docs.filter((f): f is Doc<"files"> => Boolean(f && f.userId === userId && f.state !== "deleting"));
    await Promise.all(owned.map((f) => cleanup(ctx, f, "deleting")));
    return owned.length;
  },
});

export const deleteUserFiles = mutation({
  args: { userId: v.string() },
  returns: v.null(),
  handler: deletePage,
});

export const deleteBatch = internalMutation({
  args: { userId: v.string(), cursor: v.string() },
  returns: v.null(),
  handler: deletePage,
});

export const reconcile = internalAction({
  args: { ...job, userId: v.string(), bucketUrl: v.string() },
  returns: v.null(),
  handler: async (ctx, { fileId, state, userId, bucketUrl }) => {
    const target = bucket(bucketUrl)!;
    const { client, versioned } = target;
    if (state === "pending") {
      // A client can close immediately after PUT. Only a definitive 404 means it was abandoned.
      const head = await client.fetch(target.key(userId, fileId), { method: "HEAD", redirect: "error" });
      if (!head.ok && head.status !== 404) throw new Error(`Upload check failed (${head.status})`);
      const exists = head.ok || head.headers.get("x-amz-delete-marker") === "true";
      await ctx.runMutation(internal.lib.settle, { fileId, state, exists });
      return;
    }
    for (let remaining = 20; remaining > 0; remaining--) {
      const key = target.key(userId, fileId);
      // B2 needs an explicit version ID to erase each PUT instead of hiding it.
      if (versioned) {
        const head = await client.fetch(key, { method: "HEAD", redirect: "error" });
        const marker = head.status === 404 && head.headers.get("x-amz-delete-marker") === "true";
        if (head.status === 404 && !marker) break;
        const version = head.headers.get("x-amz-version-id");
        if ((!head.ok && !marker) || !version) throw new Error("Cannot identify B2 version");
        key.searchParams.set("versionId", version);
      }
      const result = await client.fetch(key, { method: "DELETE", redirect: "error" });
      if (!result.ok && result.status !== 404) throw new Error(`File deletion failed (${result.status})`);
      if (!versioned) break;
      if (remaining === 1) return; // Continue on the next cleanup pass.
    }
    await ctx.runMutation(internal.lib.settle, { fileId, state, exists: false });
  },
});

export const settle = internalMutation({
  args: { ...job, exists: v.boolean() },
  returns: v.null(),
  handler: async (ctx, { fileId, state, exists }) => {
    // Ignore a stale HEAD if the user was deleted while it was in flight.
    const file = await ctx.db.get("files", fileId);
    if (file?.state !== state || Date.now() < file._creationTime + 2 * hour) return;
    if (exists) await ctx.db.patch("files", fileId, { state: "ready", cleanupAt: undefined });
    else await ctx.db.delete("files", fileId);
  },
});

export const sweep = internalMutation({
  args: { before: v.number() },
  returns: v.null(),
  handler: async (ctx, { before }) => {
    const files = await ctx.db
      .query("files")
      .withIndex("by_cleanupAt", (q) => q.gt("cleanupAt", undefined).lte("cleanupAt", before))
      .take(50);
    await Promise.all(
      files.map((file) =>
        file.state === "ready"
          ? ctx.db.patch("files", file._id, { cleanupAt: undefined })
          : cleanup(ctx, file, file.state),
      ),
    );
    if (files.length === 50) await ctx.scheduler.runAfter(0, internal.lib.sweep, { before });
  },
});

import { AwsClient } from "aws4fetch";
import { ConvexError, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { env, internalAction, internalMutation, mutation, type MutationCtx } from "./_generated/server";

const hour = 60 * 60 * 1000;
const uploadTag = (id: Id<"files">) => `; disposabl-upload=${id}`;
const job = { fileId: v.id("files"), state: v.union(v.literal("pending"), v.literal("deleting")) };

// New files use the first configured bucket. Existing files keep their original location.
function bucket(original?: string) {
  for (const prefix of ["B2", "R2"] as const) {
    const name = env[`${prefix}_BUCKET`]?.trim();
    const endpoint = env[`${prefix}_ENDPOINT`]?.trim();
    const accessKeyId = env[`${prefix}_ACCESS_KEY_ID`]?.trim();
    const secretAccessKey = env[`${prefix}_SECRET_ACCESS_KEY`]?.trim();
    if (!name || !endpoint || !accessKeyId || !secretAccessKey) continue;

    const host = new URL(endpoint);
    const url = `${host.origin}/${encodeURIComponent(name)}`;
    if (original && original !== url) continue;
    // Some installations use R2_* with a Backblaze endpoint.
    const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(host.hostname)?.[1];
    if (host.protocol !== "https:" || (prefix === "B2" && !region)) {
      throw new ConvexError(`Invalid ${prefix} endpoint`);
    }
    const client = new AwsClient({
      accessKeyId,
      secretAccessKey,
      service: "s3",
      region: region ?? "auto",
      retries: 2,
    });
    const key = (userId: string, fileId: string) => new URL(`${url}/files/${userId}/${fileId}`);
    async function sign(method: "GET" | "PUT", userId: string, fileId: string) {
      const object = key(userId, fileId);
      object.searchParams.set("X-Amz-Expires", method === "PUT" ? "3600" : "300");
      return (await client.sign(object, { method, aws: { signQuery: true } })).url;
    }
    return { url, client, key, sign, versioned: !!region };
  }
  if (original) throw new ConvexError("File bucket is no longer configured");
}

export const generateUploadUrl = mutation({
  args: { userId: v.string(), contentType: v.optional(v.string()) },
  returns: v.object({
    fileId: v.id("files"),
    url: v.string(),
    method: v.union(v.literal("PUT"), v.literal("POST")),
    contentType: v.string(),
  }),
  handler: async (ctx, { userId, contentType: type }) => {
    const contentType = type?.trim() || "application/octet-stream";
    if (contentType.length > 255 || /[^ -~]/.test(contentType)) throw new ConvexError("Invalid content type");
    const target = bucket();
    const fileId = await ctx.db.insert("files", {
      userId,
      bucket: target?.url,
      state: "pending",
      // Match the orphan scan's 24-hour grace period for interrupted POST clients.
      cleanupAt: Date.now() + (target ? 2 : 24) * hour,
    });
    if (target) {
      const url = await target.sign("PUT", userId, fileId);
      return { fileId, url, method: "PUT" as const, contentType };
    }
    // Bind the blob returned by Convex POST to this specific upload.
    const url = await ctx.storage.generateUploadUrl();
    return { fileId, url, method: "POST" as const, contentType: contentType + uploadTag(fileId) };
  },
});

async function attachBlob(ctx: MutationCtx, file: Doc<"files">, storageId: Id<"_storage">) {
  if (file.bucket) throw new ConvexError("Unexpected storage ID");
  if (file.storageId === storageId) return;
  if (file.storageId) throw new ConvexError("Already uploaded");
  const blob = await ctx.db.system.get("_storage", storageId);
  if (!blob?.contentType?.endsWith(uploadTag(file._id))) throw new ConvexError("Upload does not match file");
  await ctx.db.patch("files", file._id, { storageId, state: "ready", cleanupAt: undefined });
}

export const getFile = mutation({
  args: { fileId: v.id("files"), userId: v.string(), storageId: v.optional(v.id("_storage")) },
  returns: v.string(),
  handler: async (ctx, { fileId, userId, storageId }) => {
    const file = await ctx.db.get("files", fileId);
    if (!file || file.userId !== userId || file.state === "deleting") throw new ConvexError("File not found");
    // A successful PUT is immediately readable. A POST can attach its blob on first read.
    if (storageId) await attachBlob(ctx, file, storageId);
    if (file.bucket) return bucket(file.bucket)!.sign("GET", userId, fileId);
    const id = storageId ?? file.storageId;
    const url = id && (await ctx.storage.getUrl(id));
    if (!url) throw new ConvexError("File not found");
    return url;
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

export const deleteUserFiles = mutation({
  args: { userId: v.string(), cursor: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, cursor }) => {
    const batch = await ctx.db
      .query("files")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .paginate({ numItems: 50, cursor: cursor ?? null });
    for (const file of batch.page) {
      if (file.state !== "deleting") await cleanup(ctx, file, "deleting");
    }
    if (!batch.isDone)
      await ctx.scheduler.runAfter(0, api.lib.deleteUserFiles, { userId, cursor: batch.continueCursor });
  },
});

export const reconcile = internalAction({
  args: { ...job, userId: v.string(), bucketUrl: v.string() },
  handler: async (ctx, { fileId, state, userId, bucketUrl }) => {
    const target = bucket(bucketUrl)!;
    const { client, versioned } = target;
    if (state === "pending") {
      // A client can close immediately after PUT. Only a definitive 404 means it was abandoned.
      const head = await client.fetch(target.key(userId, fileId), { method: "HEAD", redirect: "error" });
      if (!head.ok && head.status !== 404) throw new Error(`Upload check failed (${head.status})`);
      await ctx.runMutation(internal.lib.settle, { fileId, state, exists: head.ok });
      return;
    }
    for (let remaining = 20; remaining > 0; remaining--) {
      const key = target.key(userId, fileId);
      // B2 needs an explicit version ID to erase each PUT instead of hiding it.
      if (versioned) {
        const head = await client.fetch(key, { method: "HEAD", redirect: "error" });
        if (head.status === 404) break;
        const version = head.headers.get("x-amz-version-id");
        if (!head.ok || !version) throw new Error("Cannot identify B2 version");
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
  handler: async (ctx, { fileId, state, exists }) => {
    // Ignore a stale HEAD if the user was deleted while it was in flight.
    const file = await ctx.db.get("files", fileId);
    if (file?.state !== state || Date.now() < file._creationTime + 2 * hour) return;
    if (exists) await ctx.db.patch("files", fileId, { state: "ready", cleanupAt: undefined });
    else await ctx.db.delete("files", fileId);
  },
});

export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const files = await ctx.db
      .query("files")
      .withIndex("by_cleanupAt", (q) => q.gt("cleanupAt", undefined).lte("cleanupAt", Date.now()))
      .take(50);
    for (const file of files) {
      if (file.state !== "ready") await cleanup(ctx, file, file.state);
    }
    if (files.length === 50) await ctx.scheduler.runAfter(0, internal.lib.sweep);
  },
});

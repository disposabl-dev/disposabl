import { AwsClient } from "aws4fetch";
import { ConvexError, v } from "convex/values";
import { api, internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  env,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  type MutationCtx,
} from "./_generated/server";

const hour = 60 * 60 * 1000;
const uploadTag = (id: Id<"files">) => `; disposabl-upload=${id}`;
const byId = { fileId: v.id("files") };
const owned = { ...byId, userId: v.string() };
const completion = { ...owned, storageId: v.optional(v.id("_storage")) };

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

function requireOwner(file: Doc<"files"> | null, userId: string) {
  if (!file || file.userId !== userId || file.state === "deleting") throw new ConvexError("File not found");
  return file;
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
      cleanupAt: Date.now() + 2 * hour,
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

export const lookup = internalQuery({
  args: byId,
  handler: (ctx, { fileId }) => ctx.db.get("files", fileId),
});

export const completeUpload = action({
  args: completion,
  returns: v.id("files"),
  handler: async (ctx, args): Promise<Id<"files">> => {
    const { fileId, userId, storageId } = args;
    // Convex POSTs can check ownership and the stored blob in one mutation.
    if (storageId) return ctx.runMutation(internal.lib.finish, args);

    const file = requireOwner(await ctx.runQuery(internal.lib.lookup, { fileId }), userId);
    if (!file.bucket) throw new ConvexError("Missing storage ID");
    if (file.state === "ready") return fileId;

    const { client, key } = bucket(file.bucket)!;
    const response = await client.fetch(key(userId, fileId), { method: "HEAD", redirect: "error" });
    if (!response.ok) throw new ConvexError("Could not verify upload");
    return ctx.runMutation(internal.lib.finish, args);
  },
});

export const finish = internalMutation({
  args: completion,
  handler: async (ctx, args) => {
    const file = requireOwner(await ctx.db.get("files", args.fileId), args.userId);
    const { fileId, storageId } = args;
    if (file.state === "ready") {
      if (storageId !== file.storageId) throw new ConvexError("Already uploaded");
      return fileId;
    }
    if (file.bucket) {
      if (storageId) throw new ConvexError("Unexpected storage ID");
    } else {
      const blob = storageId && (await ctx.db.system.get("_storage", storageId));
      if (!blob?.contentType?.endsWith(uploadTag(fileId)))
        throw new ConvexError("Upload does not match file");
    }
    await ctx.db.patch("files", fileId, { storageId, state: "ready", cleanupAt: undefined });
    return fileId;
  },
});

export const getFile = mutation({
  args: owned,
  returns: v.string(),
  handler: async (ctx, args) => {
    const file = requireOwner(await ctx.db.get("files", args.fileId), args.userId);
    if (file.state !== "ready") throw new ConvexError("File not found");
    if (file.bucket) return bucket(file.bucket)!.sign("GET", file.userId, file._id);
    const url = await ctx.storage.getUrl(file.storageId!);
    if (!url) throw new ConvexError("File not found");
    return url;
  },
});

async function remove(ctx: MutationCtx, file: Doc<"files">) {
  const fileId = file._id;
  if (!file.bucket) {
    if (file.storageId && (await ctx.db.system.get("_storage", file.storageId)))
      await ctx.storage.delete(file.storageId);
    return ctx.db.delete("files", fileId);
  }
  // Retry failures and recheck recent PUTs after their upload URL has expired.
  const cleanupAt = Math.max(Date.now() + hour, file._creationTime + 2 * hour);
  await ctx.db.patch("files", fileId, { state: "deleting", cleanupAt });
  await ctx.scheduler.runAfter(0, internal.lib.deleteObject, { fileId });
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
      if (file.state !== "deleting") await remove(ctx, file);
    }
    if (!batch.isDone)
      await ctx.scheduler.runAfter(0, api.lib.deleteUserFiles, { userId, cursor: batch.continueCursor });
  },
});

export const deleteObject = internalAction({
  args: byId,
  handler: async (ctx, { fileId }) => {
    const file = await ctx.runQuery(internal.lib.lookup, { fileId });
    if (file?.state !== "deleting" || !file.bucket) return;
    const target = bucket(file.bucket)!;
    const { client, versioned } = target;
    for (let remaining = 20; remaining > 0; remaining--) {
      const key = target.key(file.userId, fileId);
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
    if (Date.now() >= file._creationTime + 2 * hour) await ctx.runMutation(internal.lib.deleted, { fileId });
  },
});

export const deleted = internalMutation({
  args: byId,
  handler: async (ctx, { fileId }) => ctx.db.delete("files", fileId),
});

export const sweep = internalMutation({
  args: {},
  handler: async (ctx) => {
    const files = await ctx.db
      .query("files")
      .withIndex("by_cleanupAt", (q) => q.gt("cleanupAt", undefined).lte("cleanupAt", Date.now()))
      .take(50);
    for (const file of files) await remove(ctx, file);
    if (files.length === 50) await ctx.scheduler.runAfter(0, internal.lib.sweep);
  },
});

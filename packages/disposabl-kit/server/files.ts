import { getAuthUserId } from "@convex-dev/auth/server";
import { getFile, storeFile } from "@convex-dev/agent";
import { R2 } from "@convex-dev/r2";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../../backend/convex/_generated/api";
import type { Id } from "../../backend/convex/_generated/dataModel";
import {
  action, env, httpAction, internalMutation, internalQuery, mutation, type ActionCtx, type QueryCtx,
} from "../../backend/convex/_generated/server";

const MAX_ATTACHMENT_SIZE_BYTES = 20 * 1024 * 1024;

const SUPPORTED_ATTACHMENT_TYPES = new Set([
  "application/pdf",
  "text/plain",
  "text/markdown",
  "text/csv",
  "application/json",
]);
const SUPPORTED_ATTACHMENT_EXTENSIONS = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "avif",
  "heic",
  "heif",
  "bmp",
  "tif",
  "tiff",
  "pdf",
  "txt",
  "md",
  "markdown",
  "csv",
  "json",
]);

function isSupportedAttachment(mediaType: string, filename: string): boolean {
  const type = mediaType.toLowerCase();
  if (type.startsWith("image/")) return type !== "image/svg+xml";
  if (SUPPORTED_ATTACHMENT_TYPES.has(type)) return true;
  if (type && type !== "application/octet-stream") return false;
  const ext = filename.toLowerCase().split(".").pop();
  return ext !== undefined && SUPPORTED_ATTACHMENT_EXTENSIONS.has(ext);
}

const filePrefix = "object:";
const downloadPath = "/files/";
const objectKey = (key: string) => `one/files/${key}`;
const urlFor = (key: string) => `${env.CONVEX_SITE_URL}/api${downloadPath}${key}`;

function bucket() {
  const { R2_BUCKET: bucket, R2_ENDPOINT: endpoint, R2_ACCESS_KEY_ID: accessKeyId, R2_SECRET_ACCESS_KEY: secretAccessKey } = env;
  if (!bucket && !endpoint && !accessKeyId && !secretAccessKey) return null;
  if (!bucket || !endpoint || !accessKeyId || !secretAccessKey) {
    throw new ConvexError("Object storage configuration is incomplete.");
  }
  return new R2(components.r2, { bucket, endpoint, accessKeyId, secretAccessKey });
}

export async function uploadFile(ctx: ActionCtx, blob: Blob, userId: Id<"users">, filename: string) {
  const mediaType = blob.type || "application/octet-stream";
  const objects = bucket();
  if (!objects) {
    const { file } = await storeFile(ctx, components.agent, blob, { filename });
    return { fileId: file.fileId, url: file.url, mediaType };
  }
  const key = crypto.randomUUID();
  try {
    await objects.store(ctx, blob, { key: objectKey(key), type: mediaType });
    await ctx.runMutation(internal.files.recordObject, { key, userId, filename, mediaType });
  } catch (error) {
    await objects.deleteObject(ctx, objectKey(key)).catch(() => {});
    throw error;
  }
  return { fileId: filePrefix + key, url: urlFor(key), mediaType };
}

export async function downloadFile(ctx: QueryCtx, fileId: string, userId: Id<"users">) {
  if (!fileId.startsWith(filePrefix)) {
    const { file, filePart, imagePart } = await getFile(ctx, components.agent, fileId);
    return { part: imagePart ?? filePart, filename: file.filename ?? "attachment", agentFileIds: [fileId] };
  }
  const key = fileId.slice(filePrefix.length);
  const file = await ctx.db.query("fileObjects").withIndex("by_key", q => q.eq("key", key)).unique();
  if (!file || file.userId !== userId) throw new ConvexError("Attachment not found.");
  const { filename, mediaType } = file;
  const data = new URL(urlFor(key));
  const part = mediaType.startsWith("image/")
    ? { type: "image" as const, image: data, mediaType }
    : { type: "file" as const, data, mediaType, filename };
  return { part, filename, agentFileIds: [] };
}

export const recordObject = internalMutation({
  args: { key: v.string(), userId: v.id("users"), filename: v.string(), mediaType: v.string() },
  returns: v.null(),
  handler: async (ctx, file) => {
    await ctx.db.insert("fileObjects", file);
    return null;
  },
});

export async function artifactUrls(key: string, size: number) {
  const objects = bucket();
  if (!objects) return null;
  const upload = new PutObjectCommand({ Bucket: objects.config.bucket, Key: key, ContentLength: size });
  const [uploadUrl, downloadUrl] = await Promise.all([
    getSignedUrl(objects.client, upload, { expiresIn: 600, signableHeaders: new Set(["content-length"]) }),
    objects.getUrl(key, { expiresIn: 604_800 }),
  ]);
  return { uploadUrl, downloadUrl };
}

export const objectExists = internalQuery({
  args: { key: v.string() },
  returns: v.boolean(),
  handler: async (ctx, { key }) =>
    await ctx.db.query("fileObjects").withIndex("by_key", q => q.eq("key", key)).unique() !== null,
});

export const downloadPathPrefix = downloadPath;
export const redirectDownload = httpAction(async (ctx, req) => {
  const key = new URL(req.url).pathname.split("/").pop() ?? "";
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(key) ||
      !await ctx.runQuery(internal.files.objectExists, { key })) {
    return new Response(null, { status: 404 });
  }
  const objects = bucket();
  if (!objects) return new Response(null, { status: 503 });
  return new Response(null, {
    status: 302,
    headers: { Location: await objects.getUrl(objectKey(key), { expiresIn: 300 }), "Cache-Control": "private, no-store" },
  });
});

export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    if (!await getAuthUserId(ctx)) throw new ConvexError("Unauthenticated");
    return ctx.storage.generateUploadUrl();
  },
});

const fileResult = v.object({ fileId: v.string(), url: v.string(), mediaType: v.string() });
export const registerUpload = action({
  args: { storageId: v.id("_storage"), filename: v.string() },
  returns: fileResult,
  handler: async (ctx, { storageId, filename }): Promise<typeof fileResult.type> => {
    const userId = await getAuthUserId(ctx as unknown as Parameters<typeof getAuthUserId>[0]);
    if (!userId) throw new ConvexError("Unauthenticated");
    const blob = await ctx.storage.get(storageId);
    if (!blob) throw new ConvexError("Attachment not found.");
    const validationError = blob.size > MAX_ATTACHMENT_SIZE_BYTES
      ? "Attachment is too large (max 20MB)."
      : !isSupportedAttachment(blob.type, filename) ? "Unsupported attachment type." : null;
    if (validationError) {
      await ctx.storage.delete(storageId);
      throw new ConvexError(validationError);
    }
    const name = filename.split(/[\\/]/).pop()?.slice(0, 255) || "attachment";
    const file = await uploadFile(ctx, blob, userId, name);
    await ctx.storage.delete(storageId);
    return file;
  },
});

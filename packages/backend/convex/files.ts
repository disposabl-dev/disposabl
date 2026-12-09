import { v } from "convex/values";
import { getAuthUserId } from "@convex-dev/auth/server";
import { storeFile } from "@convex-dev/agent";
import { components } from "./_generated/api";
import { action, mutation } from "./_generated/server";

/** Per-file size ceiling (Convex storage's upload limit is 20MB). */
const MAX_ATTACHMENT_SIZE_BYTES = 20 * 1024 * 1024;

/**
 * File types the model/gateway accepts as attachments — mirrors the
 * client-side picker/submit validation in src/components/chat-view.tsx.
 * Unsupported types (video like .mp4, audio, archives, …) are rejected
 * here, before the blob is registered with the agent component, so
 * they never reach generation and fail there. SVG is excluded (not a
 * supported image input).
 */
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

/**
 * Chat attachments use the agent component's own file storage (no
 * app-side attachments table): the client POSTs bytes to an upload
 * URL, then `registerUpload` stores the blob with the component via
 * `storeFile` (hash-deduped, usage-tracked), returning the
 * component fileId. `threads.sendMessage` resolves fileIds back to
 * AI SDK file parts with `getFile` and saves `metadata.fileIds` on
 * the user message so the component tracks usage.
 */
export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthenticated");
    return await ctx.storage.generateUploadUrl();
  },
});

export const registerUpload = action({
  args: {
    storageId: v.id("_storage"),
    filename: v.string(),
  },
  returns: v.object({
    fileId: v.string(),
    url: v.string(),
    mediaType: v.string(),
  }),
  handler: async (ctx, args) => {
    // Same ctx-type lag as storeFile below (action ctxs only).
    const userId = await getAuthUserId(
      ctx as unknown as Parameters<typeof getAuthUserId>[0],
    );
    if (!userId) throw new Error("Unauthenticated");
    const blob = await ctx.storage.get(args.storageId);
    if (!blob) throw new Error("Attachment not found");
    if (blob.size > MAX_ATTACHMENT_SIZE_BYTES) {
      await ctx.storage.delete(args.storageId);
      throw new Error("Attachment is too large (max 20MB)");
    }
    if (!isSupportedAttachment(blob.type, args.filename)) {
      await ctx.storage.delete(args.storageId);
      throw new Error(
        `Unsupported file type${blob.type ? ` "${blob.type}"` : ""}. ` +
          "Supported types: images, PDF, text, Markdown, CSV, and JSON.",
      );
    }
    const filename =
      args.filename.split(/[\\/]/).pop()?.slice(0, 255) || "attachment";
    const { file } = await storeFile(ctx, components.agent, blob, {
      filename,
    });
    // storeFile dedupes by content hash: when it returns a
    // pre-existing file, the copy just uploaded here is orphaned.
    if (file.storageId !== args.storageId) {
      await ctx.storage.delete(args.storageId);
    }
    return {
      fileId: file.fileId,
      url: file.url,
      mediaType: blob.type || "application/octet-stream",
    };
  },
});

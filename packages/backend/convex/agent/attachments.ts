import type { UIMessage } from "@convex-dev/agent";
import type { ModelMessage } from "ai";
import { v, type Infer } from "convex/values";
import { components } from "../_generated/api";
import type { ActionCtx, MutationCtx, QueryCtx } from "../_generated/server";
import { ensure } from "../lib/errors";

export const attachment = v.object({
  fileId: v.string(),
  storageId: v.optional(v.string()),
  filename: v.optional(v.string()),
});

// Muse Ember 1.1 chat inputs. https://openrouter.ai/docs/guides/overview/multimodal/overview
const supportedTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "video/mp4",
  "video/mpeg",
  "video/mov",
  "video/webm",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/aiff",
  "audio/x-aiff",
  "audio/aac",
  "audio/x-aac",
  "audio/ogg",
  "audio/vorbis",
  "audio/flac",
  "audio/x-flac",
  "audio/m4a",
  "audio/mp4",
  "audio/x-m4a",
  "audio/pcm16",
  "audio/pcm24",
]);

const { lib } = components.files;

// Base64 expands the files by a third. Leave room for text in the Gateway's 16 MiB request.
const fileBudget = 11 * 1024 * 1024;
const tooLarge = "Attachments exceed the 11 MiB limit.";

export async function fileParts(ctx: MutationCtx, userId: string, uploads: Infer<typeof attachment>[]) {
  const parts = [];
  let remaining = fileBudget;
  for (const { fileId, storageId, filename } of uploads) {
    if (storageId !== undefined) await ctx.runMutation(lib.getFile, { userId, fileId, storageId });
    const { contentType, size } = await ctx.runQuery(lib.fileInfo, { userId, fileId });
    const mediaType = contentType === "video/quicktime" ? "video/mov" : contentType;
    ensure(supportedTypes.has(mediaType), `Unsupported attachment type: ${contentType}.`);
    // Bucket sizes are only available at download time.
    remaining -= size ?? 0;
    ensure(remaining >= 0, tooLarge);
    // Keep only the owned file ID in the thread. Bucket download URLs expire in five minutes.
    parts.push({
      type: "file",
      mediaType,
      filename,
      data: { type: "reference", reference: { disposabl: fileId } },
    } as const);
  }
  return parts;
}

export async function resolveFiles(ctx: QueryCtx, userId: string, page: UIMessage[]) {
  for (const message of page) {
    for (const part of message.parts) {
      if (part.type !== "file" || !part.providerReference?.disposabl) continue;
      const fileId = part.providerReference.disposabl;
      part.url = (await ctx.runQuery(lib.fileInfo, { userId, fileId })).url;
    }
  }
}

export async function modelMessages(ctx: ActionCtx, userId: string, messages: ModelMessage[]) {
  let remaining = fileBudget;
  for (const message of messages) {
    if (message.role !== "user" || typeof message.content === "string") continue;
    for (const part of message.content) {
      if (
        part.type !== "file" ||
        typeof part.data !== "object" ||
        !("type" in part.data) ||
        part.data.type !== "reference"
      )
        continue;
      const fileId = part.data.reference.disposabl;
      const { url } = await ctx.runQuery(lib.fileInfo, { userId, fileId });
      const response = await fetch(url, { redirect: "error" });
      ensure(response.ok, "Attachment download failed.");
      const size = Number(response.headers.get("content-length"));
      ensure(size <= remaining, tooLarge);
      const bytes = await response.arrayBuffer();
      remaining -= bytes.byteLength;
      ensure(remaining >= 0, tooLarge);
      part.data = new Uint8Array(bytes);
    }
  }
  return messages;
}

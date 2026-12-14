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

export const maxFileSize = 100 * 1024 * 1024;
export const maxTotalSize = 500 * 1024 * 1024;
const fileTooLarge = "Each attachment must be 100 MB or smaller.";
const totalTooLarge = "Attachments exceed the 500 MB limit.";

function checkBudget(size: number, total: number) {
  ensure(size <= maxFileSize, fileTooLarge);
  const next = total + size;
  ensure(next <= maxTotalSize, totalTooLarge);
  return next;
}

function isPublicHttpsUrl(value: string) {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname } = new URL(value);
  return (
    protocol === "https:" && hostname !== "localhost" && hostname !== "127.0.0.1" && hostname !== "[::1]"
  );
}

function parseContentRangeSize(header: string | null) {
  const match = header && /\/(\d+)$/.exec(header.trim());
  return match ? Number(match[1]) : undefined;
}

async function remoteFileSize(url: string) {
  const response = await fetch(url, {
    headers: { Range: "bytes=0-0" },
    redirect: "error",
  });
  await response.body?.cancel();
  if (response.status === 416) {
    const size = parseContentRangeSize(response.headers.get("content-range"));
    ensure(size !== undefined, "Attachment download failed.");
    return size;
  }
  ensure(response.ok, "Attachment download failed.");
  const length = response.headers.get("content-length");
  const size =
    parseContentRangeSize(response.headers.get("content-range")) ??
    (length !== null ? Number(length) : undefined);
  ensure(size !== undefined && Number.isFinite(size), "Attachment size could not be determined.");
  return size;
}

export async function fileParts(ctx: MutationCtx, userId: string, uploads: Infer<typeof attachment>[]) {
  const parts = [];
  let total = 0;
  for (const { fileId, storageId, filename } of uploads) {
    if (storageId !== undefined) await ctx.runMutation(lib.getFile, { userId, fileId, storageId });
    const { contentType, size } = await ctx.runQuery(lib.fileInfo, { userId, fileId });
    const mediaType = contentType === "video/quicktime" ? "video/mov" : contentType;
    ensure(supportedTypes.has(mediaType), `Unsupported attachment type: ${contentType}.`);
    // Bucket sizes are only available via range request in an action.
    if (size !== undefined) total = checkBudget(size, total);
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
  let total = 0;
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
      const { url, size: storedSize } = await ctx.runQuery(lib.fileInfo, { userId, fileId });
      // Pass public HTTPS URLs directly for image, PDF and video so large files stay out of action memory.
      // OpenRouter requires base64 for audio, and cannot reach local development URLs.
      if (!part.mediaType.startsWith("audio/") && isPublicHttpsUrl(url)) {
        const size = storedSize ?? (await remoteFileSize(url));
        total = checkBudget(size, total);
        part.data = new URL(url);
        continue;
      }
      if (storedSize !== undefined) checkBudget(storedSize, total);
      const response = await fetch(url, { redirect: "error" });
      ensure(response.ok, "Attachment download failed.");
      const length = response.headers.get("content-length");
      if (length !== null) {
        const headerSize = Number(length);
        if (Number.isFinite(headerSize)) checkBudget(headerSize, total);
      }
      const bytes = await response.arrayBuffer();
      total = checkBudget(bytes.byteLength, total);
      part.data = new Uint8Array(bytes);
    }
  }
  return messages;
}

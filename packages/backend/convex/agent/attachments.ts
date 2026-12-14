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

// File formats natively supported by @convex-dev/ai-sdk-provider chat completions.
const supportedTypes = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
  "audio/mpeg",
  "audio/mp3",
  "audio/wav",
]);

function isSupportedType(mediaType: string) {
  return supportedTypes.has(mediaType) || mediaType.startsWith("text/");
}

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

async function remoteFileSize(url: string) {
  const response = await fetch(url, { headers: { Range: "bytes=0-0" }, redirect: "error" });
  await response.body?.cancel();
  const rangeSize = /\/(\d+)$/.exec(response.headers.get("content-range")?.trim() ?? "")?.[1];
  if (response.status === 416) {
    ensure(rangeSize !== undefined, "Attachment download failed.");
    return Number(rangeSize);
  }
  ensure(response.ok, "Attachment download failed.");
  const length = response.headers.get("content-length");
  const size = rangeSize !== undefined ? Number(rangeSize) : length !== null ? Number(length) : NaN;
  ensure(Number.isFinite(size), "Attachment size could not be determined.");
  return size;
}

export async function fileParts(ctx: MutationCtx, userId: string, uploads: Infer<typeof attachment>[]) {
  const parts = [];
  let total = 0;
  for (const { fileId, storageId, filename } of uploads) {
    if (storageId !== undefined) await ctx.runMutation(lib.getFile, { userId, fileId, storageId });
    const { contentType, size } = await ctx.runQuery(lib.fileInfo, { userId, fileId });
    ensure(isSupportedType(contentType), `Unsupported attachment type: ${contentType}.`);
    // Bucket sizes are only available via range request in an action.
    if (size !== undefined) total = checkBudget(size, total);
    // Keep only the owned file ID in the thread. Bucket download URLs expire in five minutes.
    parts.push({
      type: "file",
      mediaType: contentType,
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
      const { url, size } = await ctx.runQuery(lib.fileInfo, { userId, fileId });
      total = checkBudget(size ?? (await remoteFileSize(url)), total);
      part.data = new URL(url);
    }
  }
  return messages;
}

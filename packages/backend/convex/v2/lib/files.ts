"use node";
import { FxFencedError, type FxPromptBlock, type Persistence } from "libfx";
import type { ActionCtx } from "../../_generated/server";
import { components } from "../../_generated/api";
const INLINE_MAX = 32 * 1024;
const toBuf = (bytes: Uint8Array) =>
  bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;

const detectImageMime = (b: Uint8Array): string | null => {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47)
    return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38)
    return "image/gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  )
    return "image/webp";
  return null;
};

export const extractText = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((p) =>
      p && typeof p === "object" && (p as { type?: string }).type === "text"
        ? String((p as { text?: string }).text ?? "")
        : "",
    )
    .filter(Boolean)
    .join("\n");
};

export async function buildPromptBlocks(
  ctx: ActionCtx,
  userId: string,
  content: unknown,
): Promise<FxPromptBlock[]> {
  if (typeof content === "string") {
    const trimmed = content.trim();
    return trimmed ? [{ type: "text", text: trimmed }] : [];
  }
  if (!Array.isArray(content)) return [];

  const blocks = await Promise.all(
    content.map(async (part): Promise<FxPromptBlock | null> => {
      if (!part || typeof part !== "object") return null;
      const rec = part as Record<string, unknown>;
      if (rec.type === "text" && typeof rec.text === "string") {
        return rec.text.trim() ? { type: "text", text: rec.text } : null;
      }
      if (rec.type !== "file") return null;
      const fileId = (rec.data as { reference?: { disposabl?: string } } | undefined)?.reference
        ?.disposabl;
      if (!fileId) return null;
      const info = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
      const mediaType =
        (typeof rec.mediaType === "string" ? rec.mediaType : info.contentType) ||
        "application/octet-stream";
      const filename = typeof rec.filename === "string" ? rec.filename : fileId;
      if (/^image\/(png|jpeg|webp|gif)$/i.test(mediaType)) {
        const res = await fetch(info.url, { redirect: "error" });
        if (res.ok) {
          const bytes = new Uint8Array(await res.arrayBuffer());
          const detected = detectImageMime(bytes);
          if (detected) return { type: "image", data: bytes, mimeType: detected };
        }
      }
      return {
        type: "text",
        text: `[Attached file (${mediaType}): ${filename} (fileId: ${fileId}) — ${info.url}]`,
      };
    }),
  );
  return blocks.filter((b): b is FxPromptBlock => b !== null);
}

async function uploadFile(ctx: ActionCtx, userId: string, buf: ArrayBuffer): Promise<string> {
  const { fileId, url, method, contentType } = await ctx.runMutation(
    components.files.lib.generateUploadUrl,
    { userId, contentType: "application/octet-stream" },
  );
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": contentType },
    body: buf,
  });
  if (!res.ok) {
    await ctx
      .runMutation(components.files.lib.deleteFiles, { userId, fileIds: [fileId] })
      .catch(() => {});
    throw new Error(`File upload failed (${res.status})`);
  }
  if (method === "POST") {
    const { storageId } = (await res.json()) as { storageId?: string };
    if (!storageId) {
      await ctx
        .runMutation(components.files.lib.deleteFiles, { userId, fileIds: [fileId] })
        .catch(() => {});
      throw new Error("File upload response missing storageId");
    }
    await ctx.runMutation(components.files.lib.getFile, { userId, fileId, storageId });
  }
  return fileId;
}

async function downloadFile(
  ctx: ActionCtx,
  userId: string,
  fileId: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const { url } = await ctx.runQuery(components.files.lib.fileInfo, { userId, fileId });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`File download failed (${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

async function cleanupFiles(ctx: ActionCtx, userId: string, fileIds: string[]) {
  if (fileIds.length === 0) return;
  await ctx.runMutation(components.files.lib.deleteFiles, { userId, fileIds }).catch(() => {});
}

export const createPersistence = (ctx: ActionCtx, userId: string, threadId: string): Persistence => ({
  async load() {
    const state = await ctx.runQuery(components.agentV2.persistence.load, { threadId });
    const [cpData, journal] = await Promise.all([
      state.checkpointFileId && state.checkpointThrough
        ? downloadFile(ctx, userId, state.checkpointFileId)
        : Promise.resolve(undefined),
      Promise.all(
        state.records.map(async (r) => {
          const bytes = r.data
            ? new Uint8Array(r.data)
            : r.fileId
              ? await downloadFile(ctx, userId, r.fileId)
              : undefined;
          return bytes ? { cursor: r.cursor, data: bytes } : null;
        }),
      ),
    ]);
    const valid = journal.filter(
      (x): x is { cursor: string; data: Uint8Array<ArrayBuffer> } => x !== null,
    );
    return {
      ...(cpData &&
        state.checkpointThrough && { checkpoint: { through: state.checkpointThrough, data: cpData } }),
      ...(valid.length && { journal: valid }),
      head: state.headCursor,
    };
  },
  async append({ expected, idempotencyKey, data }) {
    const buf = toBuf(data);
    const big = buf.byteLength > INLINE_MAX;
    const fileId = big ? await uploadFile(ctx, userId, buf) : undefined;
    let res;
    try {
      res = await ctx.runMutation(components.agentV2.persistence.append, {
        userId,
        threadId,
        expected,
        idempotencyKey,
        ...(big ? { fileId } : { data: buf }),
      });
    } catch (err) {
      if (fileId) await cleanupFiles(ctx, userId, [fileId]);
      throw err;
    }
    await cleanupFiles(ctx, userId, res.staleFileIds);
    if (!res.ok) throw new FxFencedError(`Session ${threadId} was taken over by another worker`);
    return { cursor: res.cursor };
  },
  async saveCheckpoint({ through, data }) {
    const fileId = await uploadFile(ctx, userId, toBuf(data));
    let staleFileIds: string[];
    try {
      ({ staleFileIds } = await ctx.runMutation(components.agentV2.persistence.saveCheckpoint, {
        userId,
        threadId,
        through,
        fileId,
      }));
    } catch (err) {
      await cleanupFiles(ctx, userId, [fileId]);
      throw err;
    }
    await cleanupFiles(ctx, userId, staleFileIds);
  },
});

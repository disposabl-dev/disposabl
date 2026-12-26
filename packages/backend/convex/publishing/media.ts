import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, type ActionCtx } from "../_generated/server";
import { resolveStorePublishingCredentials } from "../v2/lib/account";
import { platform } from "../functions";
import { ensure } from "../v2/lib/core";
import { storeKind } from "../components/publishing/schema";

const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0);

/** Pure-TS RFC 1321 MD5 hex digest (Convex V8 isolate safe; required by App Store Connect `sourceFileChecksum`). */
export function md5Hex(input: Uint8Array): string {
  const len = input.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(input);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLen = len * 8;
  view.setUint32(paddedLen - 8, bitLen >>> 0, true);
  view.setUint32(paddedLen - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const m = new Uint32Array(16);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) m[j] = view.getUint32(offset + j * 4, true);
    let a = a0, b = b0, c = c0, d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number, g: number;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const sum = (a + f + MD5_K[i] + m[g]) >>> 0;
      const shift = MD5_S[i];
      a = d; d = c; c = b;
      b = (b + (((sum << shift) | (sum >>> (32 - shift))) >>> 0)) >>> 0;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true);
  ov.setUint32(4, b0, true);
  ov.setUint32(8, c0, true);
  ov.setUint32(12, d0, true);
  return Array.from(out, (b) => b.toString(16).padStart(2, "0")).join("");
}

const assetInputValidator = v.object({
  storageId: v.id("_storage"),
  fileName: v.string(),
  contentType: v.optional(v.string()),
});

const appleAssetResult = v.object({
  id: v.string(),
  fileName: v.string(),
  state: v.string(),
  errors: v.optional(v.array(v.string())),
});

function isPngOrJpeg(bytes: Uint8Array): "image/png" | "image/jpeg" | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }
  return null;
}

function isIsoVideo(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 12 &&
    bytes[4] === 0x66 && // f
    bytes[5] === 0x74 && // t
    bytes[6] === 0x79 && // y
    bytes[7] === 0x70 // p
  );
}

async function uploadToApplePresignedUrls(
  ops: Array<{
    method?: string;
    url: string;
    offset: number;
    length: number;
    requestHeaders?: Array<{ name: string; value: string }>;
  }>,
  bytes: Uint8Array,
): Promise<void> {
  for (const op of ops) {
    const headers: Record<string, string> = {};
    for (const h of op.requestHeaders ?? []) {
      if (h?.name && typeof h.value === "string") headers[h.name] = h.value;
    }
    const chunk = bytes.subarray(op.offset, op.offset + op.length);
    const bodyBuf = chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.byteLength) as ArrayBuffer;
    const res = await fetch(op.url, {
      method: (op.method || "PUT").toUpperCase(),
      headers,
      body: bodyBuf,
    });
    if (!res.ok) {
      throw new ConvexError(`Apple asset upload chunk failed (HTTP ${res.status}).`);
    }
  }
}

async function requireOwnedApp(ctx: ActionCtx, userId: Id<"users">, appId: Id<"v2Apps">) {
  const app = await ctx.runQuery(internal.v2.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  return app;
}

const uploadScreenshotsArgs = {
  appId: v.id("v2Apps"),
  store: storeKind,
  displayType: v.string(),
  locale: v.optional(v.string()),
  versionName: v.optional(v.string()),
  replace: v.optional(v.boolean()),
  assets: v.array(assetInputValidator),
};

const uploadScreenshotsResult = v.object({
  store: storeKind,
  locale: v.string(),
  displayType: v.string(),
  uploadedCount: v.number(),
  deletedCount: v.optional(v.number()),
  versionName: v.optional(v.string()),
  storeVersionId: v.optional(v.string()),
  consoleUrl: v.string(),
  changesNotSentForReview: v.optional(v.boolean()),
  assets: v.array(
    v.object({
      id: v.string(),
      fileName: v.string(),
      state: v.optional(v.string()),
      sha256: v.optional(v.string()),
      errors: v.optional(v.array(v.string())),
    }),
  ),
});

async function uploadScreenshotsImpl(
  ctx: ActionCtx,
  args: {
    userId: Id<"users">;
    appId: Id<"v2Apps">;
    store: "apple" | "play";
    displayType: string;
    locale?: string;
    versionName?: string;
    replace?: boolean;
    assets: Array<{ storageId: Id<"_storage">; fileName: string; contentType?: string }>;
  },
): Promise<{
  store: "apple" | "play";
  locale: string;
  displayType: string;
  uploadedCount: number;
  deletedCount?: number;
  versionName?: string;
  storeVersionId?: string;
  consoleUrl: string;
  changesNotSentForReview?: boolean;
  assets: Array<{
    id: string;
    fileName: string;
    state?: string;
    sha256?: string;
    errors?: string[];
  }>;
}> {
  await requireOwnedApp(ctx, args.userId, args.appId);
  ensure(args.assets.length > 0, "Provide at least one screenshot to upload.");
  ensure(args.assets.length <= 10, "Upload at most 10 screenshots per display type.");

  const storageIds = args.assets.map((a) => a.storageId);
  const locale = args.locale?.trim() || "en-US";
  const replace = Boolean(args.replace);

  try {
    const creds = await resolveStorePublishingCredentials(ctx, args.userId);
    const staged = await ctx.runQuery(internal.publishing.index.getStorageAssetUrls, { storageIds });
    for (let i = 0; i < args.assets.length; i++) {
      if (!staged[i]?.url) {
        throw new ConvexError(`Staged file "${args.assets[i].fileName}" was not found in storage.`);
      }
    }

    if (args.store === "play") {
      if (!creds.play?.serviceAccountJson) {
        throw new ConvexError("Connect your Google Play Service Account first.");
      }
      const res = await ctx.runAction(components.publishing.lib.uploadPlayImages, {
        appId: String(args.appId),
        locale,
        imageType: args.displayType.trim(),
        replace,
        playServiceAccountJson: creds.play.serviceAccountJson,
        assets: args.assets.map((a, i) => ({
          storageUrl: staged[i].url!,
          fileName: a.fileName,
          contentType: a.contentType || staged[i]?.contentType || "image/png",
        })),
      });
      return {
        store: "play" as const,
        locale: res.locale,
        displayType: res.imageType,
        uploadedCount: res.uploadedCount,
        deletedCount: res.deletedPrevious ? 1 : 0,
        consoleUrl: res.consoleUrl,
        ...(res.changesNotSentForReview !== undefined
          ? { changesNotSentForReview: res.changesNotSentForReview }
          : {}),
        assets: res.assets.map((a) => ({
          id: a.id,
          fileName: a.fileName,
          state: "UPLOADED",
          ...(a.sha256 ? { sha256: a.sha256 } : {}),
        })),
      };
    }

    if (!creds.apple) {
      throw new ConvexError("Connect your Apple App Store Connect API key first.");
    }
    const prep = await ctx.runAction(components.publishing.lib.prepareAppleMedia, {
      appId: String(args.appId),
      locale,
      versionName: args.versionName,
      kind: "screenshot",
      mediaType: args.displayType.trim().toUpperCase(),
      replace,
      appleCreds: creds.apple,
    });

    const uploaded: Array<{
      id: string;
      fileName: string;
      state: string;
      errors?: string[];
    }> = [];
    for (let i = 0; i < args.assets.length; i++) {
      const meta = args.assets[i];
      const url = staged[i].url!;
      const dl = await fetch(url, { redirect: "error" });
      if (!dl.ok) throw new ConvexError(`Failed reading staged file "${meta.fileName}".`);
      const bytes = new Uint8Array(await dl.arrayBuffer());
      ensure(isPngOrJpeg(bytes), `"${meta.fileName}" must be a valid PNG or JPEG image.`);
      const checksum = md5Hex(bytes);

      const reserved = await ctx.runAction(components.publishing.lib.reserveAppleMediaAsset, {
        kind: "screenshot",
        setId: prep.setId,
        fileName: meta.fileName,
        fileSize: bytes.byteLength,
        appleCreds: creds.apple,
      });
      await uploadToApplePresignedUrls(reserved.uploadOperations, bytes);
      const committed = await ctx.runAction(components.publishing.lib.commitAppleMediaAsset, {
        kind: "screenshot",
        assetId: reserved.id,
        fileName: meta.fileName,
        md5Hex: checksum,
        appleCreds: creds.apple,
      });
      uploaded.push(committed);
    }

    return {
      store: "apple" as const,
      locale,
      displayType: args.displayType.trim().toUpperCase(),
      uploadedCount: uploaded.length,
      deletedCount: prep.deletedCount,
      versionName: prep.versionName,
      storeVersionId: prep.storeVersionId,
      consoleUrl: prep.consoleUrl,
      assets: uploaded,
    };
  } catch (err) {
    if (err instanceof ConvexError) throw err;
    throw new ConvexError(
      err instanceof Error && err.message ? err.message : "Failed to upload screenshots.",
    );
  } finally {
    await ctx.runMutation(internal.publishing.index.deleteTempAssets, { storageIds }).catch(() => {});
  }
}

export const uploadScreenshots = action({
  args: uploadScreenshotsArgs,
  returns: uploadScreenshotsResult,
  handler: async (ctx, args) =>
    uploadScreenshotsImpl(ctx, { userId: await requireUserId(ctx), ...args }),
});

export const uploadScreenshotsForUser = platform.internalAction({
  platforms: true,
  description: "Upload staged screenshots (including iPhone Duo, iPhone 6.9\", Android phone, or Play feature graphic) to App Store Connect or Google Play.",
  args: { userId: v.id("users"), ...uploadScreenshotsArgs },
  returns: uploadScreenshotsResult,
  handler: async (ctx, args) => uploadScreenshotsImpl(ctx, args),
});

const uploadVideoArgs = {
  appId: v.id("v2Apps"),
  previewType: v.string(),
  locale: v.optional(v.string()),
  versionName: v.optional(v.string()),
  previewFrameTimeCode: v.optional(v.string()),
  replace: v.optional(v.boolean()),
  storageId: v.id("_storage"),
  fileName: v.string(),
};

const uploadVideoResult = v.object({
  store: v.literal("apple"),
  locale: v.string(),
  previewType: v.string(),
  versionName: v.string(),
  storeVersionId: v.string(),
  deletedCount: v.number(),
  consoleUrl: v.string(),
  asset: appleAssetResult,
});

async function uploadVideoImpl(
  ctx: ActionCtx,
  args: {
    userId: Id<"users">;
    appId: Id<"v2Apps">;
    previewType: string;
    locale?: string;
    versionName?: string;
    previewFrameTimeCode?: string;
    replace?: boolean;
    storageId: Id<"_storage">;
    fileName: string;
  },
): Promise<{
  store: "apple";
  locale: string;
  previewType: string;
  versionName: string;
  storeVersionId: string;
  deletedCount: number;
  consoleUrl: string;
  asset: { id: string; fileName: string; state: string; errors?: string[] };
}> {
  await requireOwnedApp(ctx, args.userId, args.appId);
  const locale = args.locale?.trim() || "en-US";
  const storageIds = [args.storageId];

  try {
    const creds = await resolveStorePublishingCredentials(ctx, args.userId);
    if (!creds.apple) {
      throw new ConvexError("Connect your Apple App Store Connect API key first.");
    }
    const staged = await ctx.runQuery(internal.publishing.index.getStorageAssetUrls, { storageIds });
    const url = staged[0]?.url;
    if (!url) throw new ConvexError(`Staged video "${args.fileName}" was not found in storage.`);

    const dl = await fetch(url, { redirect: "error" });
    if (!dl.ok) throw new ConvexError(`Failed reading staged video "${args.fileName}".`);
    const bytes = new Uint8Array(await dl.arrayBuffer());
    ensure(isIsoVideo(bytes), `"${args.fileName}" must be a valid MP4/MOV/M4V video file.`);
    const checksum = md5Hex(bytes);

    const prep = await ctx.runAction(components.publishing.lib.prepareAppleMedia, {
      appId: String(args.appId),
      locale,
      versionName: args.versionName,
      kind: "preview" as const,
      mediaType: args.previewType.trim().toUpperCase(),
      replace: Boolean(args.replace),
      appleCreds: creds.apple,
    });

    const reserved = await ctx.runAction(components.publishing.lib.reserveAppleMediaAsset, {
      kind: "preview" as const,
      setId: prep.setId,
      fileName: args.fileName,
      fileSize: bytes.byteLength,
      previewFrameTimeCode: args.previewFrameTimeCode,
      appleCreds: creds.apple,
    });
    await uploadToApplePresignedUrls(reserved.uploadOperations, bytes);
    const asset = await ctx.runAction(components.publishing.lib.commitAppleMediaAsset, {
      kind: "preview" as const,
      assetId: reserved.id,
      fileName: args.fileName,
      md5Hex: checksum,
      previewFrameTimeCode: args.previewFrameTimeCode,
      appleCreds: creds.apple,
    });

    return {
      store: "apple" as const,
      locale,
      previewType: args.previewType.trim().toUpperCase(),
      versionName: prep.versionName,
      storeVersionId: prep.storeVersionId,
      deletedCount: prep.deletedCount,
      consoleUrl: prep.consoleUrl,
      asset,
    };
  } finally {
    await ctx.runMutation(internal.publishing.index.deleteTempAssets, { storageIds }).catch(() => {});
  }
}

export const uploadVideo = action({
  args: uploadVideoArgs,
  returns: uploadVideoResult,
  handler: async (ctx, args) => uploadVideoImpl(ctx, { userId: await requireUserId(ctx), ...args }),
});

export const uploadVideoForUser = platform.internalAction({
  platforms: true,
  description: "Upload a staged App Preview video (.mp4/.mov/.m4v) to App Store Connect.",
  args: { userId: v.id("users"), ...uploadVideoArgs },
  returns: uploadVideoResult,
  handler: async (ctx, args) => uploadVideoImpl(ctx, args),
});

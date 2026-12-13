import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import { env, mutation, type MutationCtx } from "./_generated/server";

async function requireUser(ctx: MutationCtx) {
  const userId = await getAuthUserId(ctx);
  if (!userId) throw new ConvexError("Sign in required");
  return userId;
}

function storage(prefix: "B2" | "R2") {
  const variables: Readonly<Record<string, string | undefined>> = env;
  const read = (key: string) => variables[`${prefix}_${key}`]?.trim();
  const bucket = read("BUCKET");
  const endpoint = read("ENDPOINT");
  const keyId = read("ACCESS_KEY_ID");
  const secret = read("SECRET_ACCESS_KEY");
  if (!bucket || !endpoint || !keyId || !secret) return null;

  // One also uses R2_* with a regional Backblaze S3 endpoint.
  const url = new URL(endpoint);
  const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(url.hostname)?.[1];
  if (url.protocol !== "https:" || (prefix === "B2" && !region)) {
    throw new ConvexError(`Invalid ${prefix} endpoint`);
  }
  const base = `${url.origin}/${encodeURIComponent(bucket)}/files`;
  return { base, region: region ?? "auto", keyId, secret };
}

const encoder = new TextEncoder();
const hex = (bytes: ArrayBuffer) =>
  Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

async function hmac(key: ArrayBuffer, text: string) {
  const signingKey = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return crypto.subtle.sign("HMAC", signingKey, encoder.encode(text));
}

// S3 Signature V4 for a direct GET or PUT. Only the host header is signed.
async function presign(
  { region, keyId, secret }: NonNullable<ReturnType<typeof storage>>,
  method: "GET" | "PUT",
  fileId: string,
) {
  const url = new URL(fileId);
  const timestamp = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
  const scope = [timestamp.slice(0, 8), region, "s3", "aws4_request"];
  const algorithm = "AWS4-HMAC-SHA256";
  const query = new URLSearchParams({
    "X-Amz-Algorithm": algorithm,
    "X-Amz-Credential": [keyId, ...scope].join("/"),
    "X-Amz-Date": timestamp,
    "X-Amz-Expires": method === "PUT" ? "3600" : "300",
    "X-Amz-SignedHeaders": "host",
  });
  const request = [
    method,
    url.pathname,
    query.toString(),
    `host:${url.host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(request));
  const message = [algorithm, timestamp, scope.join("/"), hex(digest)].join(
    "\n",
  );
  let key = encoder.encode("AWS4" + secret).buffer;
  for (const part of scope) key = await hmac(key, part);
  query.set("X-Amz-Signature", hex(await hmac(key, message)));
  return `${fileId}?${query.toString()}`;
}

const ownerTag = (userId: string) => `disposabl-owner=${userId}`;

// Send the raw bytes using the returned method and exact Content-Type.
// Save fileId for PUT, or the storageId from the POST response for Convex.
export const generateUploadUrl = mutation({
  args: { contentType: v.optional(v.string()) },
  returns: v.object({
    method: v.union(v.literal("POST"), v.literal("PUT")),
    url: v.string(),
    contentType: v.string(),
    fileId: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const userId = await requireUser(ctx);
    const contentType = args.contentType || "application/octet-stream";
    const target = storage("B2") ?? storage("R2");
    if (!target) {
      return {
        method: "POST" as const,
        url: await ctx.storage.generateUploadUrl(),
        contentType: `${contentType}; ${ownerTag(userId)}`,
      };
    }

    const fileId = `${target.base}/${userId}/${crypto.randomUUID()}`;
    const url = await presign(target, "PUT", fileId);
    return { method: "PUT" as const, url, contentType, fileId };
  },
});

export const getFile = mutation({
  args: { fileId: v.string() },
  returns: v.string(),
  handler: async (ctx, { fileId }) => {
    const userId = await requireUser(ctx);
    const id = ctx.db.system.normalizeId("_storage", fileId);
    if (id) {
      const file = await ctx.db.system.get("_storage", id);
      if (file?.contentType?.split(";").at(-1)?.trim() === ownerTag(userId)) {
        const url = await ctx.storage.getUrl(id);
        if (url) return url;
      }
    } else {
      // Only sign a configured location under this user's exact prefix.
      for (const provider of ["B2", "R2"] as const) {
        const target = storage(provider);
        if (!target) continue;
        const prefix = `${target.base}/${userId}/`;
        if (
          fileId.startsWith(prefix) &&
          /^[a-f0-9-]{36}$/.test(fileId.slice(prefix.length))
        ) {
          return presign(target, "GET", fileId);
        }
      }
    }
    throw new ConvexError("File not found");
  },
});

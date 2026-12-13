import { AwsV4Signer } from "aws4fetch";
import { ConvexError } from "convex/values";
import { env } from "./_generated/server";
import type { Id } from "./_generated/dataModel";

function bucket(prefix: "B2" | "R2") {
  const name = env[`${prefix}_BUCKET`]?.trim();
  const endpoint = env[`${prefix}_ENDPOINT`]?.trim();
  const accessKeyId = env[`${prefix}_ACCESS_KEY_ID`]?.trim();
  const secretAccessKey = env[`${prefix}_SECRET_ACCESS_KEY`]?.trim();
  if (!name || !endpoint || !accessKeyId || !secretAccessKey) return null;

  // Disposabl One also uses R2_* for a regional Backblaze S3 endpoint.
  const url = new URL(endpoint);
  const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(url.hostname)?.[1];
  if (url.protocol !== "https:" || (prefix === "B2" && !region)) {
    throw new ConvexError(`Invalid ${prefix} endpoint`);
  }
  return {
    bucketUrl: `${url.origin}/${encodeURIComponent(name)}`,
    region: region ?? "auto",
    accessKeyId,
    secretAccessKey,
  };
}

export function uploadBucket() {
  return bucket("B2") ?? bucket("R2");
}

export function downloadBucket(bucketUrl: string) {
  for (const prefix of ["B2", "R2"] as const) {
    const config = bucket(prefix);
    if (config?.bucketUrl === bucketUrl) return config;
  }
  throw new ConvexError("File storage is no longer configured");
}

export async function signedUrl(
  config: NonNullable<ReturnType<typeof bucket>>,
  userId: Id<"users">,
  fileId: Id<"files">,
  method: "PUT" | "GET",
) {
  const url = new URL(`${config.bucketUrl}/files/${userId}/${fileId}`);
  url.searchParams.set("X-Amz-Expires", method === "PUT" ? "3600" : "300");
  const signer = new AwsV4Signer({
    ...config,
    service: "s3",
    method,
    url: url.href,
    signQuery: true,
  });
  return (await signer.sign()).url.href;
}

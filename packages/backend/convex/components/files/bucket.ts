import { AwsClient } from "aws4fetch";
import { ConvexError } from "convex/values";
import { env } from "./_generated/server";

const uploadSeconds = 3600;
// Allow an extra hour for a transfer that started just before URL expiry.
export const uploadGraceMs = 2 * uploadSeconds * 1000;

function bucket(prefix: "B2" | "R2") {
  const name = env[`${prefix}_BUCKET`]?.trim();
  const endpoint = env[`${prefix}_ENDPOINT`]?.trim();
  const accessKeyId = env[`${prefix}_ACCESS_KEY_ID`]?.trim();
  const secretAccessKey = env[`${prefix}_SECRET_ACCESS_KEY`]?.trim();
  if (!name || !endpoint || !accessKeyId || !secretAccessKey) return;

  // One also uses R2_* with a regional B2 endpoint.
  const url = new URL(endpoint);
  const region = /^s3\.([a-z0-9-]+)\.backblazeb2\.com$/.exec(url.hostname)?.[1];
  if (url.protocol !== "https:" || (prefix === "B2" && !region)) {
    throw new ConvexError(`Invalid ${prefix} endpoint`);
  }
  return {
    url: `${url.origin}/${encodeURIComponent(name)}`,
    versioned: !!region,
    client: new AwsClient({
      accessKeyId,
      secretAccessKey,
      service: "s3",
      region: region ?? "auto",
      retries: 2,
    }),
  };
}

export function uploadBucket() {
  return (bucket("B2") ?? bucket("R2"))?.url;
}

// Resolve credentials afresh, but keep the original location across changes
// to the preferred provider. Only sign keys constructed from server-owned IDs.
export function objectFor(bucketUrl: string, userId: string, fileId: string) {
  const b2 = bucket("B2");
  const target = b2?.url === bucketUrl ? b2 : bucket("R2");
  if (target?.url !== bucketUrl) {
    throw new ConvexError("File bucket is no longer configured");
  }
  const { client, versioned } = target;
  const key = `${target.url}/files/${userId}/${fileId}`;

  return {
    async signedUrl(method: "PUT" | "GET") {
      const url = new URL(key);
      url.searchParams.set(
        "X-Amz-Expires",
        String(method === "PUT" ? uploadSeconds : 300),
      );
      return (await client.sign(url, { method, aws: { signQuery: true } })).url;
    },
    async verify() {
      const response = await client.fetch(key, {
        method: "HEAD",
        redirect: "error",
      });
      if (!response.ok) throw new ConvexError("Could not verify upload");
    },
    async remove() {
      // On B2 a plain DELETE creates a hide marker. Remove actual versions,
      // including any retries of the same PUT. The cleanup job can resume.
      for (let i = 0; i < 20; i++) {
        const url = new URL(key);
        if (versioned) {
          const head = await client.fetch(key, {
            method: "HEAD",
            redirect: "error",
          });
          if (head.status === 404) return;
          const version = head.headers.get("x-amz-version-id");
          if (!head.ok || !version) {
            throw new Error("Cannot identify B2 version");
          }
          url.searchParams.set("versionId", version);
        }
        const result = await client.fetch(url, {
          method: "DELETE",
          redirect: "error",
        });
        if (!result.ok && result.status !== 404) {
          throw new Error(`File deletion failed (${result.status})`);
        }
        if (!versioned) return;
      }
      throw new Error("More file versions remain for the next cleanup pass");
    },
  };
}

import { checkValue, McpServer } from "@convex-dev/mcp";
import { v, type Infer } from "convex/values";
import { siteOrigin } from "../../../disposabl-kit/server/authSettings";
import { reply } from "../../../disposabl-kit/server/requests";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { httpAction } from "../_generated/server";
import { publishPath, publishResultArgs } from "./validators";

const publisher = new McpServer<Id<"users">>(components.mcp, {
  name: "disposabl-publish",
  title: "Disposabl app publishing",
  version: "1.0.0",
  siteUrl: siteOrigin(),
  consentUrl: siteOrigin() + "/consent",
  path: publishPath,
  tools: {},
});

function httpsUrl(value: string) {
  if (value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

function githubReleaseAssetUrl(value: string) {
  if (!httpsUrl(value)) return false;
  const parsed = new URL(value);
  return parsed.hostname === "github.com" &&
    /^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/releases\/download\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(parsed.pathname);
}

function validPackageId(value: string) {
  return value.length <= 255 && /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value);
}

const publishBody = publishResultArgs.extend({ iconPng: v.optional(v.string()) });
const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
const maxIconBytes = 160 * 1024;

function decodeIcon(value: string) {
  if (value.length > Math.ceil(maxIconBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return null;
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = Uint8Array.from(atob(value), letter => letter.charCodeAt(0)); }
  catch { return null; }
  if (bytes.length < 45 || bytes.length > maxIconBytes ||
      !pngSignature.every((byte, index) => bytes[index] === byte)) return null;
  const header = new DataView(bytes.buffer);
  const side = header.getUint32(16);
  return side === 192 && header.getUint32(20) === side ? bytes : null;
}

export const publish = httpAction(async (ctx, request) => {
  const key = await publisher.authenticate(ctx, request);
  if (!key?.connectionId) return reply({ error: "unauthorized" }, 401);

  const result = checkValue(publishBody, await request.json().catch(() => null));
  if (!result.ok) return reply({ error: "invalid_arguments" }, 400);
  const { iconPng, ...input } = result.value as Infer<typeof publishBody>;
  if (!/^[a-f0-9]{40}$/.test(input.commitSha) ||
      (input.url !== undefined && ((input.status ?? "done") !== "done" || !httpsUrl(input.url))) ||
      (input.artifactUrl !== undefined && ((input.status ?? "done") !== "done" || !githubReleaseAssetUrl(input.artifactUrl))) ||
      (input.buildNumber !== undefined && (!Number.isSafeInteger(input.buildNumber) || input.buildNumber < 1)) ||
      (input.packageId !== undefined && !validPackageId(input.packageId)) ||
      (input.run && Object.values(input.run).some(value => !Number.isSafeInteger(value) || value < 1))) {
    return reply({ error: "invalid_arguments" }, 400);
  }
  const owner = { userId: key.userId, keyId: key.connectionId };
  let icon: { storageId: Id<"_storage">; sha256: string } | undefined;
  if (iconPng !== undefined) {
    const bytes = input.platform === "web" && input.run && (input.status ?? "done") === "done" && decodeIcon(iconPng);
    if (!bytes) return reply({ error: "invalid_arguments" }, 400);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const sha256 = Array.from(hash, byte => byte.toString(16).padStart(2, "0")).join("");
    const storageId = await ctx.storage.store(new Blob([bytes], { type: "image/png" }));
    icon = { storageId, sha256 };
  }
  try {
    const saved = await ctx.runMutation(internal.apps.internal.recordPublish, { ...input, ...owner, icon });
    return saved ? reply({ ok: true }) : reply({ error: "unauthorized" }, 401);
  } catch (error) {
    if (icon) await ctx.storage.delete(icon.storageId);
    throw error;
  }
});

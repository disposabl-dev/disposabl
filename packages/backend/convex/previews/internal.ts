import { internalMutation as platformMutation, internalQuery } from "@disposabl/kit/server/lib/functions";
import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getOwnedApp } from "../apps/internal";
import { latestDeployments } from "../deployments/internal";
import { brandDeployment, ensure, previewHostname, previewOriginFor } from "../lib/core";
import schema from "../schema";

const MAX_PROOFS = 24;
const MAX_PROOF_BYTES = 15 * 1024 * 1024;

export const proofStage = v.union(v.literal("before"), v.literal("after"));
export const proofItem = v.object({
  storageId: v.id("_storage"),
  label: v.optional(v.string()),
  device: v.optional(v.string()),
  stage: v.optional(proofStage),
});
export const proofUrlItem = v.object({
  storageId: v.id("_storage"),
  url: v.string(),
  contentType: v.optional(v.string()),
  label: v.optional(v.string()),
  device: v.optional(v.string()),
  stage: v.optional(proofStage),
});
export const verificationChecks = v.object({
  checkErrors: v.optional(v.number()),
  verifyPassed: v.optional(v.number()),
  verifyFailed: v.optional(v.number()),
  overflows: v.optional(v.number()),
  slowFramePct: v.optional(v.number()),
  consoleErrors: v.optional(v.number()),
  propertyTestsPassed: v.optional(v.number()),
});
export const verificationInput = v.object({
  summary: v.optional(v.string()),
  baseRef: v.optional(v.string()),
  commitSha: v.optional(v.string()),
  checks: v.optional(verificationChecks),
});

export const getArgs = { previewId: v.id("previews") };
const previewEntry = v.object({ preview: schema.doc("previews"), deployments: v.array(schema.doc("deployments")) });
export const getResult = v.union(previewEntry, v.null());
const args = { ...getArgs, userId: v.id("users") };

export const previewStatus = (p: Doc<"previews">, web?: Doc<"deployments"> | null) => !web || p.status === "archived" ? p.status : web.status === "success" ? "published" : "pending";
export async function resolvePreview(ctx: QueryCtx, preview: Doc<"previews">, app: Doc<"apps">) {
  const deployments = await latestDeployments(ctx, preview.appId, preview._id), origin = previewOriginFor(app.slug, preview);
  return { preview: { ...preview, status: previewStatus(preview, deployments.find((d) => d.platform === "web")) }, deployments: deployments.map((d) => brandDeployment(d, origin)) };
}
export async function getPreview(ctx: QueryCtx, { userId, previewId }: ObjectType<typeof args>) {
  const preview = await ctx.db.get("previews", previewId), app = preview ? await getOwnedApp(ctx, userId, preview.appId) : null;
  return preview && app ? resolvePreview(ctx, preview, app) : null;
}
export const get = internalQuery({ platforms: true, description: "View app previews.", args, returns: getResult, handler: getPreview });
export const list = internalQuery({
  platforms: true, description: "See app previews.", args: { userId: v.id("users"), appId: v.id("apps") }, returns: v.array(previewEntry),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return [];
    const previews = await ctx.db.query("previews").withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId)).collect();
    return Promise.all(previews.map((p) => resolvePreview(ctx, p, app)));
  },
});
export const findPreview = (ctx: QueryCtx, appId: Id<"apps">, slug: string) => ctx.db.query("previews").withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId).eq("previewSlug", slug)).unique();
export const create = internalMutation({
  args: schema.doc("previews").pick("appId", "branchId", "previewSlug").fields, returns: v.id("previews"),
  handler: async (ctx, input) => {
    const [preview, app] = await Promise.all([findPreview(ctx, input.appId, input.previewSlug), ctx.db.get("apps", input.appId)]);
    const hostname = app ? previewHostname(app.slug, input.previewSlug) : undefined;
    if (preview) { if (!preview.hostname && hostname) await ctx.db.patch("previews", preview._id, { hostname }); return preview._id; }
    return ctx.db.insert("previews", { ...input, ...(hostname && { hostname }), status: "pending" });
  },
});

export const createProofUploadUrl = platformMutation({
  platforms: true,
  description: "Get a one-time upload URL for attaching a Before/After screenshot or clip to a preview proof.",
  args: { userId: v.id("users") },
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => ({ uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_PROOF_BYTES }),
});

export const attachProof = platformMutation({
  platforms: true,
  description: "Attach Before/After visual proofs and deterministic verification metrics to an app preview.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    previewId: v.optional(v.id("previews")),
    previewSlug: v.optional(v.string()),
    proofs: v.array(proofItem),
    verification: v.optional(verificationInput),
    replace: v.optional(v.boolean()),
  },
  returns: v.object({
    previewId: v.id("previews"),
    previewSlug: v.string(),
    proofUrls: v.array(proofUrlItem),
  }),
  handler: async (ctx, { userId, appId, previewId, previewSlug, proofs, verification, replace = true }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.");
    ensure(proofs.length <= MAX_PROOFS, `At most ${MAX_PROOFS} proof files can be attached per preview.`);
    ensure(previewId || previewSlug?.trim(), "Pass either previewId or previewSlug.");

    let preview: Doc<"previews"> | null;
    if (previewId) {
      preview = await ctx.db.get("previews", previewId);
      ensure(preview && preview.appId === appId, "Preview not found.");
    } else {
      const slug = previewSlug!.trim();
      preview = await findPreview(ctx, appId, slug);
      if (!preview) {
        const hostname = previewHostname(app.slug, slug);
        const createdId = await ctx.db.insert("previews", { appId, previewSlug: slug, hostname, status: "pending" });
        preview = (await ctx.db.get("previews", createdId))!;
      }
    }

    const sanitized = [];
    for (const item of proofs) {
      const meta = await ctx.db.system.get("_storage", item.storageId);
      ensure(meta, "Uploaded proof file not found.");
      ensure(meta.size <= MAX_PROOF_BYTES, "Proof file exceeds 15 MB.");
      sanitized.push({
        storageId: item.storageId,
        ...(item.label?.trim() ? { label: item.label.trim().slice(0, 120) } : {}),
        ...(item.device?.trim() ? { device: item.device.trim().slice(0, 64) } : {}),
        ...(item.stage ? { stage: item.stage } : {}),
      });
    }

    const existing = preview.proofs ?? [];
    const nextProofs = replace ? sanitized : [...existing, ...sanitized].slice(-MAX_PROOFS);
    const keepIds = new Set(nextProofs.map((p) => p.storageId));
    for (const old of existing) {
      if (!keepIds.has(old.storageId) && (await ctx.db.system.get("_storage", old.storageId))) {
        await ctx.storage.delete(old.storageId);
      }
    }

    const nextVerification = verification
      ? {
          ...(verification.summary?.trim() ? { summary: verification.summary.trim().slice(0, 2000) } : {}),
          ...(verification.baseRef?.trim() ? { baseRef: verification.baseRef.trim().slice(0, 120) } : {}),
          ...(verification.commitSha?.trim() ? { commitSha: verification.commitSha.trim().slice(0, 64) } : {}),
          ...(verification.checks ? { checks: verification.checks } : {}),
          updatedAt: Date.now(),
        }
      : preview.verification;

    await ctx.db.patch("previews", preview._id, {
      proofs: nextProofs,
      ...(nextVerification ? { verification: nextVerification } : {}),
    });

    const resolved = await Promise.all(
      nextProofs.map(async (p) => {
        const [url, meta] = await Promise.all([
          ctx.storage.getUrl(p.storageId),
          ctx.db.system.get("_storage", p.storageId),
        ]);
        return url
          ? {
              storageId: p.storageId,
              url,
              ...(meta?.contentType ? { contentType: meta.contentType } : {}),
              ...(p.label ? { label: p.label } : {}),
              ...(p.device ? { device: p.device } : {}),
              ...(p.stage ? { stage: p.stage } : {}),
            }
          : null;
      }),
    );

    return {
      previewId: preview._id,
      previewSlug: preview.previewSlug,
      proofUrls: resolved.filter((x) => x !== null),
    };
  },
});

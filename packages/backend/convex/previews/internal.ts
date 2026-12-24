import { v, type ObjectType } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getAppReadAccess, getOwnedApp } from "../apps/internal";
import { latestDeployments } from "../deployments/internal";
import { internalMutation, platform } from "../functions";
import { brandDeployment, ensure, previewHostname, previewOriginFor } from "../lib/core";
import { preview as previewMachine } from "../machines";
import { presentedDeployment, presentedPreview, proofItem, proofMergeTier, proofProducer, proofStage, proofVerdict, verificationChecks } from "../states";

export { presentedPreview };

const MAX_PROOFS = 24;
const MAX_PROOF_BYTES = 15 * 1024 * 1024;

export { proofItem, proofStage, verificationChecks };
export const proofUrlItem = v.object({
  storageId: v.id("_storage"),
  url: v.string(),
  contentType: v.optional(v.string()),
  label: v.optional(v.string()),
  device: v.optional(v.string()),
  stage: v.optional(proofStage),
});
export const verificationInput = v.object({
  summary: v.optional(v.string()),
  baseRef: v.optional(v.string()),
  baseSha: v.optional(v.string()),
  commitSha: v.optional(v.string()),
  producer: v.optional(proofProducer),
  confidenceScore: v.optional(v.number()),
  mergeTier: v.optional(proofMergeTier),
  verdict: v.optional(proofVerdict),
  checks: v.optional(verificationChecks),
});

export function presentPreview(p: Doc<"previews">) {
  return {
    _id: p._id,
    _creationTime: p._creationTime,
    appId: p.appId,
    ...(p.branchId !== undefined ? { branchId: p.branchId } : {}),
    previewSlug: p.previewSlug,
    hostname: p.hostname,
    status: p.state.kind,
    ...(p.proofs !== undefined ? { proofs: p.proofs } : {}),
    ...(p.verification !== undefined ? { verification: p.verification } : {}),
  };
}

export const getArgs = { previewId: v.id("previews") };
const previewEntry = v.object({ preview: presentedPreview, deployments: v.array(presentedDeployment) });
export const getResult = v.union(previewEntry, v.null());
const args = { ...getArgs, userId: v.id("users") };

export async function resolveProofUrls(
  ctx: QueryCtx,
  proofs: Doc<"previews">["proofs"],
) {
  if (!proofs?.length) return [];
  const items = await Promise.all(
    proofs.map(async (p) => {
      const [url, contentType] = await Promise.all([
        ctx.storage.getUrl(p.storageId),
        p.contentType !== undefined
          ? Promise.resolve(p.contentType)
          : ctx.db.system.get("_storage", p.storageId).then((m) => m?.contentType),
      ]);
      return url
        ? {
            storageId: p.storageId,
            url,
            ...(contentType ? { contentType } : {}),
            ...(p.label ? { label: p.label } : {}),
            ...(p.device ? { device: p.device } : {}),
            ...(p.stage ? { stage: p.stage } : {}),
          }
        : null;
    }),
  );
  return items.filter((x) => x !== null);
}

export async function resolvePreview(ctx: QueryCtx, preview: Doc<"previews">, app: Doc<"apps">) {
  const deployments = await latestDeployments(ctx, preview.appId, preview._id),
    origin = previewOriginFor(app.slug, preview);
  return {
    preview: presentPreview(preview),
    deployments: deployments.map((d) => brandDeployment(d, origin)),
  };
}
export async function getPreview(ctx: QueryCtx, { userId, previewId }: ObjectType<typeof args>) {
  const preview = await ctx.db.get("previews", previewId),
    entry = preview ? await getAppReadAccess(ctx, userId, preview.appId) : null;
  return preview && entry ? resolvePreview(ctx, preview, entry.app) : null;
}

export const get = platform.internalQuery({ platforms: true, description: "View app previews.", args, returns: getResult, handler: getPreview });
export const list = platform.internalQuery({
  platforms: true,
  description: "See app previews.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(previewEntry),
  handler: async (ctx, { userId, appId }) => {
    const entry = await getAppReadAccess(ctx, userId, appId);
    if (!entry) return [];
    const app = entry.app;
    const [pending, published, archived] = await Promise.all([
      ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "pending")).order("desc").take(25),
      ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "published")).order("desc").take(25),
      ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "archived")).order("desc").take(10),
    ]);
    const previews = [...pending, ...published, ...archived].sort((a, b) => b._creationTime - a._creationTime);
    return Promise.all(previews.map((p) => resolvePreview(ctx, p, app)));
  },
});

export const findPreview = (ctx: QueryCtx, appId: Id<"apps">, slug: string) =>
  ctx.db.query("previews").withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId).eq("previewSlug", slug)).unique();

async function syncAppPreviewCount(
  ctx: { db: QueryCtx["db"] & { patch: (table: "apps", id: Id<"apps">, value: { activePreviewCount: number }) => Promise<void> } },
  appId: Id<"apps">,
) {
  const [pending, published] = await Promise.all([
    ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "pending")).take(100),
    ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "published")).take(100),
  ]);
  await ctx.db.patch("apps", appId, { activePreviewCount: pending.length + published.length });
}

export const create = internalMutation({
  args: { appId: v.id("apps"), branchId: v.optional(v.string()), previewSlug: v.string() },
  returns: v.id("previews"),
  handler: async (ctx, input) => {
    const [existing, app] = await Promise.all([findPreview(ctx, input.appId, input.previewSlug), ctx.db.get("apps", input.appId)]);
    ensure(app, "App not found.");
    if (existing) return existing._id;
    const hostname = previewHostname(app.slug, input.previewSlug);
    const created = await previewMachine.create(ctx, { ...input, hostname }, { type: "CREATE" });
    await syncAppPreviewCount(ctx, input.appId);
    return created.id;
  },
});

export const archive = internalMutation({
  args: { previewId: v.id("previews") },
  returns: v.boolean(),
  handler: async (ctx, { previewId }) => {
    const previewDoc = await ctx.db.get("previews", previewId);
    const res = await previewMachine.trySend(ctx, previewId, { type: "ARCHIVE" });
    if (res.status === "done" && previewDoc) await syncAppPreviewCount(ctx, previewDoc.appId);
    return res.status === "done";
  },
});

export const createProofUploadUrl = platform.internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for attaching a Before/After screenshot or clip to a preview proof.",
  args: { userId: v.id("users") },
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => ({ uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_PROOF_BYTES }),
});

export const attachProof = platform.internalMutation({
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

    let previewDoc: Doc<"previews"> | null;
    if (previewId) {
      previewDoc = await ctx.db.get("previews", previewId);
      ensure(previewDoc && previewDoc.appId === appId, "Preview not found.");
    } else {
      const slug = previewSlug!.trim();
      previewDoc = await findPreview(ctx, appId, slug);
      if (!previewDoc) {
        const hostname = previewHostname(app.slug, slug);
        const created = await previewMachine.create(ctx, { appId, previewSlug: slug, hostname }, { type: "CREATE" });
        await syncAppPreviewCount(ctx, appId);
        previewDoc = (await ctx.db.get("previews", created.id))!;
      }
    }

    const sanitized = await Promise.all(
      proofs.map(async (item) => {
        const meta = await ctx.db.system.get("_storage", item.storageId);
        ensure(meta, "Uploaded proof file not found.");
        ensure(meta.size <= MAX_PROOF_BYTES, "Proof file exceeds 15 MB.");
        return {
          storageId: item.storageId,
          ...(meta.contentType ? { contentType: meta.contentType } : {}),
          ...(item.label?.trim() ? { label: item.label.trim().slice(0, 120) } : {}),
          ...(item.device?.trim() ? { device: item.device.trim().slice(0, 64) } : {}),
          ...(item.stage ? { stage: item.stage } : {}),
        };
      }),
    );

    const existing = previewDoc.proofs ?? [];
    const nextProofs = replace ? sanitized : [...existing, ...sanitized].slice(-MAX_PROOFS);
    const keepIds = new Set(nextProofs.map((p) => p.storageId));
    await Promise.all(
      existing
        .filter((old) => !keepIds.has(old.storageId))
        .map(async (old) => {
          if (await ctx.db.system.get("_storage", old.storageId)) await ctx.storage.delete(old.storageId);
        }),
    );

    const nextVerification = verification
      ? {
          ...(verification.summary?.trim() ? { summary: verification.summary.trim().slice(0, 2000) } : {}),
          ...(verification.baseRef?.trim() ? { baseRef: verification.baseRef.trim().slice(0, 120) } : {}),
          ...(verification.baseSha?.trim() ? { baseSha: verification.baseSha.trim().slice(0, 64) } : {}),
          ...(verification.commitSha?.trim() ? { commitSha: verification.commitSha.trim().slice(0, 64) } : {}),
          ...(verification.producer ? { producer: verification.producer } : {}),
          ...(typeof verification.confidenceScore === "number"
            ? { confidenceScore: Math.max(0, Math.min(100, Math.round(verification.confidenceScore))) }
            : {}),
          ...(verification.mergeTier ? { mergeTier: verification.mergeTier } : {}),
          ...(verification.verdict ? { verdict: verification.verdict } : {}),
          ...(verification.checks ? { checks: verification.checks } : {}),
          updatedAt: Date.now(),
        }
      : previewDoc.verification;

    await ctx.db.patch("previews", previewDoc._id, {
      proofs: nextProofs,
      ...(nextVerification ? { verification: nextVerification } : {}),
    });

    const proofUrls = await resolveProofUrls(ctx, nextProofs);
    return {
      previewId: previewDoc._id,
      previewSlug: previewDoc.previewSlug,
      proofUrls,
    };
  },
});

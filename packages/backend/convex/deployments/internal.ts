import { paginationOptsValidator, paginationResultValidator } from "convex/server";
import { ConvexError, v, type Infer } from "convex/values";
import { internalQuery } from "../../../disposabl-kit/server/functions";
import { validatePageSize } from "../pagination";
import { ownedApp } from "../apps/internal";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation } from "../_generated/server";
import schema, { deploymentFields, reportOrder } from "../schema";

export const get = internalQuery({
  platforms: true,
  args: { deploymentId: v.id("deployments"), userId: v.id("users") },
  returns: v.union(schema.doc("deployments"), v.null()),
  handler: async (ctx, { deploymentId, userId }) => {
    const deployment = await ctx.db.get("deployments", deploymentId);
    return deployment && (await ownedApp(ctx, userId, deployment.appId)) ? deployment : null;
  },
});

export const list = internalQuery({
  platforms: true,
  args: { userId: v.id("users"), appId: v.id("apps"), paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(schema.doc("deployments")),
  handler: async (ctx, { userId, appId, paginationOpts }) => {
    if (!await ownedApp(ctx, userId, appId)) throw new ConvexError("App not found.");
    validatePageSize(paginationOpts.numItems);
    return ctx.db.query("deployments")
      .withIndex("by_appId_and_environment_and_platform", q => q.eq("appId", appId))
      .paginate(paginationOpts);
  },
});

function shouldApply(
  existing: Doc<"deployments">,
  incoming: Infer<typeof reportOrder>,
  status: Doc<"deployments">["status"],
) {
  const previous = existing.reportOrder;
  if (!previous) return true;
  if (incoming.workflow === previous.workflow) {
    if (incoming.run !== previous.run) return incoming.run > previous.run;
    if (incoming.attempt !== previous.attempt) return incoming.attempt > previous.attempt;
    // Only a new attempt can replace a terminal result.
    return existing.status === "building" && status !== "building";
  }
  return incoming.issuedAt > previous.issuedAt;
}

export const reportFromOidc = internalMutation({
  args: {
    repositoryId: v.number(),
    order: reportOrder,
    report: v.union(
      v.object({
        environment: v.literal("preview"),
        previewSlug: v.string(),
        prNumber: v.number(),
        link: v.literal(true),
      }),
      v.object({ ...deploymentFields, environment: v.literal("production") }),
      v.object({
        ...deploymentFields,
        environment: v.literal("preview"),
        previewSlug: v.string(),
        prNumber: v.optional(v.number()),
      }),
    ),
  },
  returns: v.union(
    v.object({ status: v.literal("not_found") }),
    v.object({ status: v.literal("linked"), previewId: v.id("previews") }),
    v.object({ status: v.literal("preview_conflict") }),
    v.object({
      status: v.literal("ok"),
      deploymentId: v.id("deployments"),
      previewId: v.optional(v.id("previews")),
    }),
  ),
  handler: async (ctx, { repositoryId, order, report }) => {
    const app = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", repositoryId))
      .unique();
    if (!app || app.provisioning?.status === "deleting" || app.provisioning?.status === "deleteFailed") {
      return { status: "not_found" as const };
    }

    let preview: Doc<"previews"> | null = null;
    let previewId: Id<"previews"> | undefined;
    if (report.environment === "preview") {
      const { previewSlug, prNumber } = report;
      const [branch, pull] = await Promise.all([
        ctx.db.query("previews")
          .withIndex("by_appId_and_previewSlug", q => q.eq("appId", app._id).eq("previewSlug", previewSlug))
          .unique(),
        prNumber === undefined ? null : ctx.db.query("previews")
          .withIndex("by_appId_and_prNumber", q => q.eq("appId", app._id).eq("prNumber", prNumber))
          .unique(),
      ]);
      if (branch && pull && branch._id !== pull._id) {
        if (pull.previewSlug !== `pr-${prNumber}`) return { status: "preview_conflict" as const };
        // Preserve old PR-only deployment history while the signed branch becomes canonical.
        await ctx.db.patch("previews", pull._id, { status: "archived", prNumber: undefined });
      }
      preview = branch ?? pull ?? null;
      previewId = preview?._id ?? await ctx.db.insert("previews", {
        appId: app._id, previewSlug, prNumber,
        status: "status" in report && report.status === "success" ? "published" : "pending",
      });
      // A PR can arrive after a newer push. Link it independently of deployment order.
      if (preview && prNumber !== undefined && prNumber > (preview.prNumber ?? 0)) {
        await ctx.db.patch("previews", previewId, { prNumber });
      }
      if ("link" in report) {
        if (!branch && pull && pull.previewSlug !== previewSlug) {
          await ctx.db.patch("previews", pull._id, { previewSlug });
        }
        return { status: "linked" as const, previewId };
      }
    }

    const { environment, platform, commitSha, status, url, type } = report;
    const existing = previewId
      ? await ctx.db
          .query("deployments")
          .withIndex("by_previewId_and_platform", (q) =>
            q.eq("previewId", previewId).eq("platform", platform),
          )
          .unique()
      : await ctx.db
          .query("deployments")
          .withIndex("by_appId_and_environment_and_platform", (q) =>
            q.eq("appId", app._id).eq("environment", environment).eq("platform", platform),
          )
          .unique();

    const apply = !existing || shouldApply(existing, order, status);
    if (apply && preview && report.environment === "preview") {
      const next = status === "success" ? "published" : platform === "web" ? "pending" : preview.status;
      if (report.previewSlug !== preview.previewSlug || next !== preview.status) {
        await ctx.db.patch("previews", preview._id, { previewSlug: report.previewSlug, status: next });
      }
    }
    const result = {
      commitSha, status, type, url: status === "success" ? url : undefined,
      reportOrder: order, updatedAt: Date.now(),
    };
    if (existing && apply) await ctx.db.patch("deployments", existing._id, result);
    const deploymentId = existing?._id ?? await ctx.db.insert("deployments", {
      ...result, appId: app._id, previewId, environment, platform,
    });
    return { status: "ok" as const, deploymentId, previewId };
  },
});

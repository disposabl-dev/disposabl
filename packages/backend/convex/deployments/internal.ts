import { v, type Infer } from "convex/values";
import { internalQuery } from "../../../disposabl-kit/server/functions";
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
    if (status !== existing.status) {
      if (existing.status === "building") return true;
      if (status === "building") return false;
    }
  }
  return incoming.issuedAt > previous.issuedAt;
}

export const reportFromOidc = internalMutation({
  args: {
    repositoryId: v.number(),
    order: reportOrder,
    report: v.union(
      v.object({ ...deploymentFields, environment: v.literal("production") }),
      v.object({
        ...deploymentFields,
        environment: v.literal("preview"),
        previewSlug: v.string(),
        prNumber: v.number(),
      }),
    ),
  },
  returns: v.union(
    v.object({ status: v.literal("not_found") }),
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

    let previewId: Id<"previews"> | undefined;
    if (report.environment === "preview") {
      const { previewSlug, prNumber } = report;
      const preview = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_previewSlug", (q) =>
          q.eq("appId", app._id).eq("previewSlug", previewSlug),
        )
        .unique();
      if (preview && preview.prNumber !== prNumber) {
        return { status: "preview_conflict" as const };
      }
      previewId = preview?._id ?? await ctx.db.insert("previews", {
        appId: app._id,
        previewSlug,
        prNumber,
        status: "pending",
      });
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

    const result = { commitSha, status, url, type, reportOrder: order, updatedAt: Date.now() };
    if (existing) {
      if (shouldApply(existing, order, status)) {
        await ctx.db.patch("deployments", existing._id, result);
      }
      return { status: "ok" as const, deploymentId: existing._id, previewId };
    }

    const deploymentId = await ctx.db.insert("deployments", {
      ...result, appId: app._id, previewId, environment, platform,
    });
    return { status: "ok" as const, deploymentId, previewId };
  },
});

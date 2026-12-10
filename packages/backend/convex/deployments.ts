import { v } from "convex/values";
import { getOwnedApp } from "./apps";
import { requireUserId } from "./authSettings";
import type { Id } from "./_generated/dataModel";
import { internalMutation, query } from "./_generated/server";
import schema from "./schema";

/** One deployment row (its app's owner only; null when missing or not theirs). */
export const get = query({
  args: { deploymentId: v.id("deployments") },
  returns: v.union(schema.doc("deployments"), v.null()),
  handler: async (ctx, args) => {
    await requireUserId(ctx);
    const deployment = await ctx.db.get("deployments", args.deploymentId);
    if (!deployment) return null;
    if (!(await getOwnedApp(ctx, deployment.appId))) return null;
    return deployment;
  },
});

const deploymentPlatform = v.union(
  v.literal("web"),
  v.literal("ios"),
  v.literal("android"),
  v.literal("macos"),
  v.literal("api"),
  v.literal("mcp"),
  v.literal("cli"),
  v.literal("sdk"),
  v.literal("claude-plugin"),
  v.literal("codex-plugin"),
);

/**
 * Record a deployment report arriving via GitHub Actions OIDC
 * (convex/http.ts verifies the token and passes the repository id
 * from its claims). The app is resolved by githubRepositoryId —
 * reports never create apps, but previews are created on first
 * report (status "pending"; an existing preview's status is never
 * reset). Deployments hold one current row per preview+platform or
 * app+production+platform, overwritten in place.
 */
export const reportFromOidc = internalMutation({
  args: {
    githubRepositoryId: v.number(),
    environment: v.union(v.literal("preview"), v.literal("production")),
    platform: deploymentPlatform,
    commitSha: v.string(),
    status: v.union(
      v.literal("building"),
      v.literal("success"),
      v.literal("error"),
      v.literal("failed"),
    ),
    url: v.optional(v.string()),
    type: v.optional(v.union(v.literal("ota"), v.literal("native"))),
    previewSlug: v.optional(v.string()),
    prNumber: v.optional(v.number()),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      deploymentId: v.id("deployments"),
      previewId: v.optional(v.id("previews")),
    }),
    v.object({ ok: v.literal(false) }),
  ),
  handler: async (ctx, args) => {
    const app = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) =>
        q.eq("githubRepositoryId", args.githubRepositoryId),
      )
      .first();
    if (!app) return { ok: false as const };

    let previewId: Id<"previews"> | undefined;
    if (args.environment === "preview") {
      if (!args.previewSlug || args.prNumber === undefined) {
        throw new Error(
          "Preview deployment reports require previewSlug and prNumber",
        );
      }
      const previewSlug = args.previewSlug;
      const prNumber = args.prNumber;
      const sameSlug = await ctx.db
        .query("previews")
        .withIndex("by_previewSlug", (q) => q.eq("previewSlug", previewSlug))
        .collect();
      const existingPreview = sameSlug.find((p) => p.appId === app._id);
      previewId =
        existingPreview?._id ??
        (await ctx.db.insert("previews", {
          appId: app._id,
          previewSlug,
          prNumber,
          status: "pending",
        }));
    }

    const updatedAt = Date.now();
    const existingDeployment = previewId
      ? await ctx.db
          .query("deployments")
          .withIndex("by_previewId_and_platform", (q) =>
            q.eq("previewId", previewId).eq("platform", args.platform),
          )
          .first()
      : await ctx.db
          .query("deployments")
          .withIndex("by_appId_and_environment_and_platform", (q) =>
            q
              .eq("appId", app._id)
              .eq("environment", "production")
              .eq("platform", args.platform),
          )
          .first();

    let deploymentId: Id<"deployments">;
    if (existingDeployment) {
      await ctx.db.patch("deployments", existingDeployment._id, {
        commitSha: args.commitSha,
        status: args.status,
        url: args.url,
        type: args.type,
        updatedAt,
      });
      deploymentId = existingDeployment._id;
    } else {
      deploymentId = await ctx.db.insert("deployments", {
        appId: app._id,
        ...(previewId ? { previewId } : {}),
        environment: args.environment,
        platform: args.platform,
        commitSha: args.commitSha,
        status: args.status,
        ...(args.url !== undefined ? { url: args.url } : {}),
        ...(args.type !== undefined ? { type: args.type } : {}),
        updatedAt,
      });
    }
    return {
      ok: true as const,
      deploymentId,
      ...(previewId ? { previewId } : {}),
    };
  },
});

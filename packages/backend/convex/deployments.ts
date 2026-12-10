import { v } from "convex/values";
import { getOwnedApp } from "./apps";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, query } from "./_generated/server";
import schema from "./schema";

/** One deployment row (its app's owner only; null when signed out, missing, or not theirs). */
export const get = query({
  args: { deploymentId: v.id("deployments") },
  returns: v.union(schema.doc("deployments"), v.null()),
  handler: async (ctx, args) => {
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
 * report (status "pending"). An existing preview keeps its status
 * (published stays published), except an archived preview re-enters
 * pending when its slug is genuinely reused; a slug bound to a
 * different PR is rejected. Deployments hold one current row per
 * preview+platform or app+production+platform, overwritten in
 * place — unless the report predates the row (`reportedAt`, from
 * the token's `iat`), in which case it's ignored as stale.
 * Lookups use .unique(): duplicate keys fail loudly instead of
 * silently syncing one arbitrary row.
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
    // Token `iat` in ms, when called via http.ts. Older reports are stale.
    reportedAt: v.optional(v.number()),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      deploymentId: v.id("deployments"),
      previewId: v.optional(v.id("previews")),
    }),
    v.object({ ok: v.literal(false) }),
    v.object({
      ok: v.literal(false),
      reason: v.literal("preview_pr_mismatch"),
    }),
  ),
  handler: async (ctx, args) => {
    if (!args.commitSha) throw new Error("commitSha is required");
    const app = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) =>
        q.eq("githubRepositoryId", args.githubRepositoryId),
      )
      .unique();
    if (!app) return { ok: false as const };

    // Read phase: resolve preview/deployment without writing, so a
    // stale report (below) leaves every row untouched.
    let previewId: Id<"previews"> | undefined;
    let existingPreview: Doc<"previews"> | null = null;
    if (args.environment === "preview") {
      if (
        !args.previewSlug ||
        args.prNumber === undefined ||
        !Number.isInteger(args.prNumber) ||
        args.prNumber <= 0
      ) {
        throw new Error(
          "Preview deployment reports require previewSlug and a positive-integer prNumber",
        );
      }
      const previewSlug = args.previewSlug;
      const prNumber = args.prNumber;
      existingPreview = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_previewSlug", (q) =>
          q.eq("appId", app._id).eq("previewSlug", previewSlug),
        )
        .unique();
      if (existingPreview && existingPreview.prNumber !== prNumber) {
        return { ok: false as const, reason: "preview_pr_mismatch" as const };
      }
      previewId = existingPreview?._id;
    }

    const existingDeployment = previewId
      ? await ctx.db
          .query("deployments")
          .withIndex("by_previewId_and_platform", (q) =>
            q.eq("previewId", previewId).eq("platform", args.platform),
          )
          .unique()
      : args.environment === "preview"
        ? null
        : await ctx.db
            .query("deployments")
            .withIndex("by_appId_and_environment_and_platform", (q) =>
              q
                .eq("appId", app._id)
                .eq("environment", args.environment)
                .eq("platform", args.platform),
            )
            .unique();

    // Stale report (retried/out-of-order older token): leave rows as is.
    if (
      existingDeployment &&
      args.reportedAt !== undefined &&
      existingDeployment.updatedAt > args.reportedAt
    ) {
      return {
        ok: true as const,
        deploymentId: existingDeployment._id,
        ...(previewId ? { previewId } : {}),
      };
    }

    // Write phase.
    if (args.environment === "preview") {
      if (existingPreview) {
        if (existingPreview.status === "archived") {
          await ctx.db.patch("previews", existingPreview._id, {
            status: "pending",
          });
        }
      } else {
        previewId = await ctx.db.insert("previews", {
          appId: app._id,
          // Validated present in the read phase above.
          previewSlug: args.previewSlug as string,
          prNumber: args.prNumber as number,
          status: "pending",
        });
      }
    }

    const updatedAt = Date.now();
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

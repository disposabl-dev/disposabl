import type { UserIdentity } from "convex/server";
import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, type QueryCtx } from "./_generated/server";
import { GITHUB_ACTIONS_ISSUER } from "./constants";
import schema from "./schema";

const { platform, type, status, errorMessage, url } = schema.doc("deployments").fields;

async function githubRun(ctx: QueryCtx) {
  const identity = await ctx.auth.getUserIdentity();
  if (identity?.issuer !== GITHUB_ACTIONS_ISSUER) throw new ConvexError("GitHub Actions required.");
  const { repository_id, run_id, run_attempt, sha } = identity;
  const githubRepoId = Number(repository_id);
  if (
    !Number.isSafeInteger(githubRepoId) ||
    githubRepoId < 1 ||
    typeof run_id !== "string" ||
    !run_id ||
    typeof run_attempt !== "string" ||
    !run_attempt ||
    typeof sha !== "string" ||
    !sha
  ) {
    throw new ConvexError("Invalid GitHub Actions claims.");
  }

  // A fresh token from the same workflow attempt can finish a long build.
  const githubRunKey = `${githubRepoId}:${run_id}:${run_attempt}`;
  return { identity, githubRepoId, githubRunKey, commitSha: sha };
}

function deploymentBranch({ event_name, ref, head_ref }: UserIdentity) {
  if (event_name === "push" && ref === "refs/heads/main") return "main";
  const pr = typeof ref === "string" && /^refs\/pull\/([1-9]\d*)\/merge$/.exec(ref);
  if (event_name !== "pull_request" || !pr || typeof head_ref !== "string" || !head_ref) {
    throw new ConvexError("Expected a pull request or a push to main.");
  }
  // Match CONVEX_PREVIEW_NAME in pipeline.yml, including the all-symbols fallback.
  const slug =
    head_ref
      .match(/[A-Za-z0-9]+/g)
      ?.join("-")
      .toLowerCase() ?? "preview";
  return `${slug}-${pr[1]}`;
}

export const create = mutation({
  args: {
    githubRepoId: v.number(),
    branchId: v.string(),
    branchName: v.string(),
    platform,
    type: v.optional(type),
  },
  returns: v.id("deployments"),
  handler: async (ctx, { githubRepoId, branchId, branchName, platform, type = "native" }) => {
    const run = await githubRun(ctx);
    if (githubRepoId !== run.githubRepoId || branchId !== run.identity.ref) {
      throw new ConvexError("Repository or ref does not match this GitHub run.");
    }
    if (branchName !== deploymentBranch(run.identity)) {
      throw new ConvexError("Branch name does not match this GitHub run.");
    }
    const app = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", githubRepoId))
      .unique();
    if (!app) throw new ConvexError("No app registered for this GitHub repository.");

    let previewId: Id<"previews"> | undefined;
    if (branchName !== "main") {
      const preview = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_previewSlug", (q) =>
          q.eq("appId", app._id).eq("previewSlug", branchName),
        )
        .unique();
      previewId =
        preview?._id ??
        (await ctx.db.insert("previews", {
          appId: app._id,
          branchId,
          previewSlug: branchName,
          status: "pending",
        }));
    }

    return ctx.db.insert("deployments", {
      appId: app._id,
      previewId,
      environment: previewId ? "preview" : "production",
      githubRunKey: run.githubRunKey,
      commitSha: run.commitSha,
      platform,
      type,
      status: "pending",
      updatedAt: Date.now(),
    });
  },
});

function isDeploymentUrl(url: string) {
  try {
    return url.length <= 2048 && new URL(url).protocol === "https:";
  } catch {
    return false;
  }
}

export const update = mutation({
  args: { deploymentId: v.id("deployments"), status, type: v.optional(type), errorMessage, url },
  returns: v.null(),
  handler: async (ctx, { deploymentId, status, type, errorMessage, url }) => {
    const { githubRunKey } = await githubRun(ctx);
    const deployment = await ctx.db.get("deployments", deploymentId);
    if (deployment?.githubRunKey !== githubRunKey) {
      throw new ConvexError("Deployment not found for this GitHub run.");
    }
    if (url !== undefined && !isDeploymentUrl(url)) {
      throw new ConvexError("Expected an HTTPS deployment URL.");
    }
    await ctx.db.patch("deployments", deploymentId, {
      status,
      type: type ?? deployment.type,
      errorMessage: status === "error" || status === "failed" ? errorMessage?.slice(0, 4096) : undefined,
      url: url ?? deployment.url,
      updatedAt: Date.now(),
    });
    return null;
  },
});

export const historyFields = {
  deployments: v.array(schema.doc("deployments")),
  nextCursor: v.union(v.string(), v.null()),
};

export async function deploymentHistory(
  ctx: QueryCtx,
  { appId, previewId, cursor }: { appId: Id<"apps">; previewId?: Id<"previews">; cursor?: string },
) {
  const { page, isDone, continueCursor } = await ctx.db
    .query("deployments")
    .withIndex("by_appId_and_environment_and_previewId", (q) =>
      q
        .eq("appId", appId)
        .eq("environment", previewId ? "preview" : "production")
        .eq("previewId", previewId),
    )
    .order("desc")
    .paginate({ numItems: 50, cursor: cursor ?? null });
  return { deployments: page, nextCursor: isDone ? null : continueCursor };
}

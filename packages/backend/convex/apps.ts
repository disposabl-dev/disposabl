import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import slugify from "slugify";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type QueryCtx } from "./_generated/server";
import schema from "./schema";

/** App ownership is inherited by its previews and deployments. */
export async function getOwnedApp(
  ctx: QueryCtx,
  appId: Id<"apps">,
): Promise<Doc<"apps"> | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

const MAX_SLUG_LENGTH = 64;
const MAX_SLUG_SUFFIX = 99;

export const create = mutation({
  args: { name: v.string() },
  returns: v.id("apps"),
  handler: async (ctx, { name: rawName }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthenticated");
    const name = rawName.trim();
    if ([...name].length > 100) throw new Error("name must be at most 100 characters");
    if ([...name].length < 3) {
      throw new Error("name must be at least 3 characters");
    }
    if (!/[\p{L}\p{N}]/u.test(name)) {
      throw new Error("name must contain a letter or number");
    }

    const base = slugify(name, { lower: true, strict: true }) || "app";
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();

    for (let suffix = 1; suffix <= MAX_SLUG_SUFFIX; suffix++) {
      const ending = suffix === 1 ? "" : `-${suffix}`;
      const slug =
        base.slice(0, MAX_SLUG_LENGTH - ending.length).replace(/-+$/, "") + ending;
      const existing = await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first();
      if (!existing) {
        const appId = await ctx.db.insert("apps", {
          userId,
          slug,
          name,
          githubOwner: connection?.github?.owner,
          provisioning: { status: "pending", updatedAt: Date.now() },
        });
        await ctx.scheduler.runAfter(0, internal.provisioning.setup.run, { appId });
        return appId;
      }
    }
    throw new Error("Could not allocate a unique slug");
  },
});

export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { appId }) => getOwnedApp(ctx, appId),
});

/** Resume the same app after a failed provisioning attempt. */
export const retryProvisioning = mutation({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }) => {
    const app = await getOwnedApp(ctx, appId);
    if (!app) throw new Error("App not found");
    const state = app.provisioning;
    if (state?.status === "ready") return null;
    if (state && (state.status === "pending" || state.status === "running") &&
        Date.now() - state.updatedAt < 15 * 60 * 1000) return null;
    if (!state && (app.githubRepositoryId || app.convexProjectId)) {
      throw new Error("This app is already linked to provider resources");
    }
    await ctx.db.patch("apps", appId, {
      provisioning: { status: "pending", updatedAt: Date.now(), convexTeamId: state?.convexTeamId },
    });
    await ctx.scheduler.runAfter(0, internal.provisioning.setup.run, { appId });
    return null;
  },
});

/** Called by trusted provisioning or a deployment administrator with verified repository metadata. */
export const linkGitHubRepository = internalMutation({
  args: {
    appId: v.id("apps"),
    repositoryId: v.number(),
    owner: v.string(),
    repo: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { appId, repositoryId, owner, repo }) => {
    if (!Number.isSafeInteger(repositoryId) || repositoryId <= 0 || !owner.trim() || !repo.trim()) {
      throw new Error("Valid GitHub repository metadata is required");
    }
    const app = await ctx.db.get("apps", appId);
    if (!app) throw new Error("App not found");
    if (app.githubRepositoryId !== undefined && app.githubRepositoryId !== repositoryId) {
      throw new Error("App is already linked to a different GitHub repository");
    }

    const linked = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", repositoryId))
      .unique();
    if (linked && linked._id !== appId) {
      throw new Error("GitHub repository is already linked to another app");
    }

    await ctx.db.patch("apps", appId, {
      githubRepositoryId: repositoryId,
      githubOwner: owner.trim(),
      githubRepoName: repo.trim(),
    });
    return null;
  },
});

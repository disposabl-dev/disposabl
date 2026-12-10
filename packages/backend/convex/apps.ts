import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
import {
  AUTH_DISABLED_MESSAGE,
  authenticationEnabled,
} from "./authSettings";
import type { Doc, Id } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import schema from "./schema";

/**
 * The signed-in caller's app, or null when signed out, missing, or
 * owned by someone else. Returning null (never throwing) keeps
 * get-by-id queries usable in subscriptions without error boundaries
 * and leaks nothing about other users' ids. Shared with previews.ts
 * and deployments.ts for their transitive ownership checks.
 */
export async function getOwnedApp(
  ctx: QueryCtx | MutationCtx,
  appId: Id<"apps">,
): Promise<Doc<"apps"> | null> {
  const userId = await getAuthUserId(ctx);
  if (!userId) return null;
  const app = await ctx.db.get("apps", appId);
  if (!app || app.userId !== userId) return null;
  return app;
}

/**
 * Register an app for the signed-in user. Args are the registration
 * fields only (default-deny pick from the apps doc): server-managed
 * fields like `live` and `agentThreadId` are never client-writable.
 * `githubRepositoryId` must be unique — it's the OIDC join key deploy
 * reports resolve through — and `slug` is globally unique (by_slug).
 *
 * Known limitation: repository ownership isn't verified yet (that
 * arrives with the connections functions); uniqueness is still
 * enforced atomically in this mutation.
 */
export const create = mutation({
  args: schema
    .doc("apps")
    .pick(
      "slug",
      "name",
      "icon",
      "githubOwner",
      "githubRepoName",
      "githubRepositoryId",
      "convexProjectId",
    ).fields,
  returns: v.id("apps"),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) {
      throw new Error(
        authenticationEnabled() ? "Unauthenticated" : AUTH_DISABLED_MESSAGE,
      );
    }
    if (
      !Number.isSafeInteger(args.githubRepositoryId) ||
      args.githubRepositoryId <= 0
    ) {
      throw new Error("githubRepositoryId must be a positive integer");
    }
    if (
      !Number.isSafeInteger(args.convexProjectId) ||
      args.convexProjectId <= 0
    ) {
      throw new Error("convexProjectId must be a positive integer");
    }
    if (
      args.slug.length > 64 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(args.slug)
    ) {
      throw new Error("Invalid slug");
    }
    const byRepository = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) =>
        q.eq("githubRepositoryId", args.githubRepositoryId),
      )
      .unique();
    if (byRepository) {
      throw new Error("An app already exists for this GitHub repository");
    }
    const bySlug = await ctx.db
      .query("apps")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    if (bySlug) throw new Error("Slug already taken");
    return await ctx.db.insert("apps", { ...args, userId });
  },
});

/** One app (owner only; null when signed out, missing, or not theirs). */
export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, args) => await getOwnedApp(ctx, args.appId),
});

import { v } from "convex/values";
import { requireUserId } from "./authSettings";
import type { Doc, Id } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import schema from "./schema";

/** The caller's app, or null when it doesn't exist or isn't theirs. */
export async function getOwnedApp(
  ctx: QueryCtx | MutationCtx,
  appId: Id<"apps">,
): Promise<Doc<"apps"> | null> {
  const userId = await requireUserId(ctx);
  const app = await ctx.db.get("apps", appId);
  if (!app || app.userId !== userId) return null;
  return app;
}

/**
 * Register an app for the signed-in user. Args are the apps doc minus
 * server-owned fields, so they stay in sync with schema.ts by
 * construction. `githubRepositoryId` must be unique — it's the OIDC
 * join key deploy reports resolve through — and `slug` is globally
 * unique (by_slug).
 */
export const create = mutation({
  args: schema
    .doc("apps")
    .omit("userId", "_id", "_creationTime")
    .fields,
  returns: v.id("apps"),
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const byRepository = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) =>
        q.eq("githubRepositoryId", args.githubRepositoryId),
      )
      .first();
    if (byRepository) {
      throw new Error("An app already exists for this GitHub repository");
    }
    const bySlug = await ctx.db
      .query("apps")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .first();
    if (bySlug) throw new Error("Slug already taken");
    return await ctx.db.insert("apps", { ...args, userId });
  },
});

/** One app (owner only; null when missing or not the caller's). */
export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, args) => await getOwnedApp(ctx, args.appId),
});

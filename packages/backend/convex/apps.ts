import { getAuthUserId } from "@convex-dev/auth/server";
import { v } from "convex/values";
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
 * Resolve the (slug, name) pair from whichever the caller supplied:
 * slug is slugified from name, name is title-cased from slug.
 */
export function deriveSlugAndName(args: {
  slug?: string;
  name?: string;
}): { slug: string; name: string } {
  let slug = args.slug;
  const name = args.name?.trim() || undefined;
  if (!slug && name) {
    slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64)
      .replace(/-+$/g, "");
  }
  if (!slug) throw new Error("slug or name is required");
  if (slug.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new Error("Invalid slug");
  }
  return {
    slug,
    name:
      name ??
      slug
        .split("-")
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(" "),
  };
}

/**
 * Register an app for the signed-in user from just a slug and/or a
 * name (the missing one is derived). Everything else is added
 * server-side: `githubOwner` is copied from the caller's GitHub
 * connection when one exists, and the remaining linkage fields
 * (repo name/id, Convex project) stay unset until the repo/project
 * is linked — `githubRepositoryId` must be set by then for OIDC
 * deploy reports to resolve this app. Slugs are globally unique
 * (by_slug): a slug derived from the name is made unique with a
 * small numeric suffix (-2, -3, ...) on collision instead of
 * failing, while an explicitly provided slug that is taken is
 * rejected. GitHub repo creation (connections step) should apply
 * the same suffix strategy if GitHub reports the derived repo
 * name as taken.
 */
export const create = mutation({
  args: {
    slug: v.optional(v.string()),
    name: v.optional(v.string()),
  },
  returns: v.id("apps"),
  handler: async (ctx, args) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) throw new Error("Unauthenticated");
    const derived = deriveSlugAndName(args);
    let slug = derived.slug;
    const name = derived.name;
    const slugTaken = async (candidate: string) =>
      Boolean(
        await ctx.db
          .query("apps")
          .withIndex("by_slug", (q) => q.eq("slug", candidate))
          .unique(),
      );
    if (args.slug) {
      if (await slugTaken(slug)) throw new Error("Slug already taken");
    } else {
      // Slug came from the name: suffix until unique (base truncated
      // so slug + "-99" stays within the 64-char limit).
      let suffix = 2;
      while (await slugTaken(slug)) {
        slug = `${derived.slug.slice(0, 61)}-${suffix}`;
        suffix += 1;
        if (suffix > 99) throw new Error("Could not allocate a unique slug");
      }
    }
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const githubOwner = connection?.github?.owner;
    return await ctx.db.insert("apps", {
      userId,
      slug,
      name,
      ...(githubOwner ? { githubOwner } : {}),
    });
  },
});

/** One app (owner only; null when signed out, missing, or not theirs). */
export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: async (ctx, args) => await getOwnedApp(ctx, args.appId),
});

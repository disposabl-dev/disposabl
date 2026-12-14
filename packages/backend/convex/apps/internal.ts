import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import schema from "../schema";

function bySlug(ctx: QueryCtx, slug: string) {
  return ctx.db
    .query("apps")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .first();
}

export const nextSlug = internalQuery({
  args: { userId: v.id("users"), name: v.string(), from: v.number() },
  returns: v.object({ slug: v.string(), next: v.number() }),
  handler: async (ctx, { userId, name, from }) => {
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "app";
    for (let n = from; n <= 99; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const slug = base.slice(0, 64 - suffix.length).replace(/-$/, "") + suffix;
      if (!(await bySlug(ctx, slug))) return { slug, next: n + 1 };
    }
    throw new ConvexError("Could not allocate a unique app slug.");
  },
});

export const create = internalMutation({
  args: schema.doc("apps").omit("_id", "_creationTime", "githubRepoName").fields,
  returns: v.id("apps"),
  handler: async (ctx, args) => {
    if (!(await ctx.db.get("users", args.userId))) throw new ConvexError("Account unavailable.");
    if (await bySlug(ctx, args.slug)) throw new ConvexError("This slug was claimed during creation.");
    return ctx.db.insert("apps", { ...args, githubRepoName: args.slug });
  },
});

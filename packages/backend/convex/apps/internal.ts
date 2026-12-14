import { ConvexError, v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { slugs } from "../lib/slugs";
import schema, { convex, github } from "../schema";

export const connections = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({ github, convex }),
  handler: async (ctx, { userId }) => {
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable");
    const connection = await ctx.db
      .query("connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    if (!connection?.github) throw new ConvexError("Connect your GitHub organization first.");
    if (!connection.convex) throw new ConvexError("Connect your Convex team first.");
    return { github: connection.github, convex: connection.convex };
  },
});

export const resources = v.object({
  githubOwner: v.string(),
  githubRepoName: v.string(),
  githubRepositoryId: v.number(),
  convexProjectId: v.number(),
});

export const save = internalMutation({
  args: {
    ...schema.doc("apps").pick("userId", "name", "platforms", "features").fields,
    ...resources.fields,
  },
  returns: v.id("apps"),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("apps")
      .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", args.githubRepositoryId))
      .first();
    if (existing) throw new ConvexError("This repository is already linked to an app.");

    // Repository names are unique per organization, while app slugs are global.
    for (const slug of slugs(args.githubRepoName, 99)) {
      const taken = await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first();
      if (!taken) return ctx.db.insert("apps", { ...args, slug });
    }
    throw new ConvexError("Could not allocate a unique app slug.");
  },
});

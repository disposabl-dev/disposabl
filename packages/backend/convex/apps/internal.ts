import { ConvexError, v } from "convex/values";
import { internalMutation } from "../_generated/server";
import schema from "../schema";

export const create = internalMutation({
  args: schema.doc("apps").pick("userId", "name", "platforms", "features").fields,
  returns: v.id("apps"),
  handler: async (ctx, args) => {
    if (!(await ctx.db.get("users", args.userId))) throw new ConvexError("Account unavailable");
    const base = args.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "app";
    for (let n = 1; n <= 99; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const slug = base.slice(0, 64 - suffix.length).replace(/-$/, "") + suffix;
      const taken = await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first();
      if (taken) continue;
      return ctx.db.insert("apps", {
        ...args,
        slug,
        githubOwner: "yast-ai",
        githubRepoName: slug,
        githubRepositoryId: 0,
        convexProjectId: 0,
      });
    }
    throw new ConvexError("Could not allocate a unique app slug.");
  },
});

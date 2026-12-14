import { ConvexError, v } from "convex/values";
import { internalMutation } from "../_generated/server";
import schema from "../schema";

const id = v.id("appCreations");

export const reserve = internalMutation({
  args: {
    ...schema.doc("appCreations").pick("userId", "name", "githubOwner", "teamId").fields,
    from: v.number(),
  },
  returns: v.object({ id, slug: v.string(), next: v.number(), repositoryId: v.optional(v.number()) }),
  handler: async (ctx, { from, ...args }) => {
    const { userId, name } = args;
    const busyUntil = Date.now() + 10 * 60_000;
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
    const pending = await ctx.db
      .query("appCreations")
      .withIndex("by_userId_and_name", (q) => q.eq("userId", userId).eq("name", name))
      .unique();
    if (pending && pending.busyUntil > Date.now())
      throw new ConvexError("This app is already being created.");
    if (pending?.githubRepositoryId) {
      if (pending.githubOwner !== args.githubOwner || pending.teamId !== args.teamId) {
        throw new ConvexError("Reconnect the original accounts to finish creating this app.");
      }
      await ctx.db.patch("appCreations", pending._id, { busyUntil });
      return {
        id: pending._id,
        slug: pending.slug,
        next: from + 1,
        repositoryId: pending.githubRepositoryId,
      };
    }
    if (pending) await ctx.db.delete("appCreations", pending._id);
    const base =
      name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || "app";
    for (let n = from; n <= 99; n++) {
      const suffix = n === 1 ? "" : `-${n}`;
      const slug = base.slice(0, 64 - suffix.length).replace(/-$/, "") + suffix;
      const existing = await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first();
      if (existing) continue;
      const reserved = await ctx.db
        .query("appCreations")
        .withIndex("by_slug", (q) => q.eq("slug", slug))
        .first();
      if (reserved) {
        if (reserved.githubRepositoryId || reserved.busyUntil > Date.now()) continue;
        await ctx.db.delete("appCreations", reserved._id);
      }
      const id = await ctx.db.insert("appCreations", { ...args, slug, busyUntil });
      return { id, slug, next: n + 1 };
    }
    throw new ConvexError("Could not allocate a unique app slug.");
  },
});

export const saveRepository = internalMutation({
  args: { id, githubRepositoryId: v.number() },
  returns: v.null(),
  handler: async (ctx, { id, githubRepositoryId }) =>
    ctx.db.patch("appCreations", id, { githubRepositoryId }),
});

export const release = internalMutation({
  args: { id },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const pending = await ctx.db.get("appCreations", id);
    if (!pending) return;
    if (pending.githubRepositoryId) await ctx.db.patch("appCreations", id, { busyUntil: 0 });
    else await ctx.db.delete("appCreations", id);
  },
});

export const create = internalMutation({
  args: { id, ...schema.doc("apps").pick("platforms", "features", "convexProjectId").fields },
  returns: v.id("apps"),
  handler: async (ctx, { id, ...args }) => {
    const pending = await ctx.db.get("appCreations", id);
    if (!pending?.githubRepositoryId) throw new ConvexError("Missing GitHub repository.");
    const { userId, name, slug, githubOwner, githubRepositoryId } = pending;
    if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
    await ctx.db.delete("appCreations", id);
    return ctx.db.insert("apps", {
      ...args,
      userId,
      name,
      slug,
      githubOwner,
      githubRepoName: slug,
      githubRepositoryId,
    });
  },
});

import { ConvexError, v, type ObjectType } from "convex/values";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { githubIdentity } from "../connections/flows";
import { getConnections } from "../connections/internal";
import schema, { github } from "../schema";

const target = { userId: v.id("users"), name: v.string(), github, teamId: v.number(), from: v.number() };

async function availableSlug(
  ctx: QueryCtx,
  { userId, name, github, teamId, from }: ObjectType<typeof target>,
) {
  if (!(await ctx.db.get("users", userId))) throw new ConvexError("Account unavailable.");
  const saved = await getConnections(ctx, { userId });
  if (githubIdentity(saved?.github) !== githubIdentity(github) || saved?.convex?.teamId !== teamId) {
    throw new ConvexError("Connections changed during app creation. Check both accounts before retrying.");
  }

  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "") || "app";
  for (let n = from; n <= 99; n++) {
    const suffix = n === 1 ? "" : `-${n}`;
    const slug = base.slice(0, 64 - suffix.length).replace(/-$/, "") + suffix;
    const taken = await ctx.db
      .query("apps")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (!taken) return { slug, attempt: n };
  }
  throw new ConvexError("Could not allocate a unique app slug.");
}

export const nextSlug = internalQuery({
  args: target,
  returns: v.object({ slug: v.string(), attempt: v.number() }),
  handler: availableSlug,
});

export const create = internalMutation({
  args: {
    target: v.object(target),
    ...schema
      .doc("apps")
      .pick("githubRepoName", "githubRepositoryId", "convexProjectId", "platforms", "features").fields,
  },
  returns: v.id("apps"),
  handler: async (ctx, { target, ...app }) => {
    // Another organization may have claimed the same app slug while the providers were working.
    const { slug } = await availableSlug(ctx, target);
    const { userId, name, github } = target;
    return ctx.db.insert("apps", { ...app, userId, name, slug, githubOwner: github.owner });
  },
});

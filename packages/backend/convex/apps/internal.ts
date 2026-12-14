import { ConvexError, v, type ObjectType } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery, type QueryCtx } from "../_generated/server";
import { getConnections, connectionKey } from "../connections/internal";
import { ensure } from "../lib/errors";
import schema, { github } from "../schema";

export async function getOwnedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

const target = { userId: v.id("users"), name: v.string(), github, teamId: v.number(), from: v.number() };

async function availableSlug(ctx: QueryCtx, input: ObjectType<typeof target>) {
  const { userId, name, github, teamId, from } = input;
  const saved = await getConnections(ctx, userId);
  const sameOwner = connectionKey(saved?.github) === connectionKey(github);
  ensure(sameOwner && saved?.convex?.teamId === teamId, "Connections changed during app creation.");

  const words = name.toLowerCase().match(/[a-z0-9]+/g);
  const base = words?.join("-") ?? "app";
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
    // Another account may have claimed the same app slug while the providers were working.
    const { slug } = await availableSlug(ctx, target);
    const { userId, name, github } = target;
    return ctx.db.insert("apps", {
      ...app,
      userId,
      name,
      slug,
      githubOwner: github.owner,
      githubInstallationId: github.installationId,
    });
  },
});

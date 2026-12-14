import { internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v, type ObjectType } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getConnections, connectionKey } from "../connections/internal";
import { latestDeployments } from "../deployments/internal";
import { ensure } from "../lib/errors";
import schema, { github } from "../schema";

export async function getOwnedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
}

export const getAppResult = v.union(
  v.object({ app: schema.doc("apps"), deployments: v.array(schema.doc("deployments")) }),
  v.null(),
);

export async function getAppWithDeployments(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  return { app, deployments: await latestDeployments(ctx, appId) };
}

export const get = internalQuery({
  platforms: true,
  description: "Get an app you own along with its latest production deployments and download links.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: getAppResult,
  handler: (ctx, { userId, appId }) => getAppWithDeployments(ctx, userId, appId),
});

export const list = internalQuery({
  platforms: true,
  description: "List the apps you own.",
  args: { userId: v.id("users") },
  returns: v.array(schema.doc("apps")),
  handler: (ctx, { userId }) =>
    ctx.db
      .query("apps")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect(),
});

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

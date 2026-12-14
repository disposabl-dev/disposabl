import { internalAction, internalQuery } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v, type ObjectType } from "convex/values";
import { components } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, internalQuery as rawInternalQuery, type QueryCtx } from "../_generated/server";
import { getConnections, connectionKey } from "../connections/internal";
import { latestDeployments } from "../deployments/internal";
import { ensure } from "../lib/errors";
import schema, { github } from "../schema";
import { deleteApp, deleteFields, deleteResult } from "./actions";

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
  description: "View your apps and downloads.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: getAppResult,
  handler: (ctx, { userId, appId }) => getAppWithDeployments(ctx, userId, appId),
});

export const list = internalQuery({
  platforms: true,
  description: "See your list of apps.",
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
      .pick("githubRepoName", "githubRepositoryId", "convexProjectId", "feedbackKeyHash", "platforms", "features").fields,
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

export const getOwned = rawInternalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { userId, appId }) => getOwnedApp(ctx, userId, appId),
});

const deleteBatchSize = 25;

export const purgeRecords = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.object({
    done: v.boolean(),
    deletedDeployments: v.number(),
    deletedPreviews: v.number(),
    deletedFiles: v.number(),
  }),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return { done: true, deletedDeployments: 0, deletedPreviews: 0, deletedFiles: 0 };

    const deployments = await ctx.db
      .query("deployments")
      .withIndex("by_commit", (q) => q.eq("appId", appId))
      .take(deleteBatchSize);

    const fileIds: string[] = [];
    for (const deployment of deployments) {
      for (const artifact of deployment.artifacts ?? []) {
        fileIds.push(artifact.fileId);
      }
      await ctx.db.delete("deployments", deployment._id);
    }
    let deletedFiles = 0;
    if (fileIds.length > 0) {
      deletedFiles += await ctx.runMutation(components.files.lib.deleteFiles, { userId, fileIds });
    }
    if (deployments.length === deleteBatchSize) {
      return { done: false, deletedDeployments: deployments.length, deletedPreviews: 0, deletedFiles };
    }

    const previews = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId))
      .take(deleteBatchSize);

    for (const preview of previews) {
      for (const proof of preview.proofs ?? []) {
        if (await ctx.db.system.get("_storage", proof.storageId)) {
          await ctx.storage.delete(proof.storageId);
          deletedFiles++;
        }
      }
      await ctx.db.delete("previews", preview._id);
    }
    if (previews.length === deleteBatchSize) {
      return {
        done: false,
        deletedDeployments: deployments.length,
        deletedPreviews: previews.length,
        deletedFiles,
      };
    }

    await ctx.db.delete("apps", appId);
    return {
      done: true,
      deletedDeployments: deployments.length,
      deletedPreviews: previews.length,
      deletedFiles,
    };
  },
});

const remove = internalAction({
  platforms: true,
  destructive: true,
  description:
    "Delete an app along with its GitHub repository, Convex project, previews, deployments, and storage files.",
  args: { userId: v.id("users"), ...deleteFields },
  returns: deleteResult,
  handler: deleteApp,
});

export { remove as delete };

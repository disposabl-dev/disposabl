import { ConvexError, v, type ObjectType } from "convex/values";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { connectionKey, getConnections } from "../connections/internal";
import { latestDeployments, latestSuccessfulWebUrl, type PresentedDeployment } from "../deployments/internal";
import { internalMutation, internalQuery as rawInternalQuery, platform } from "../functions";
import { appOrigin, brandDeployment, convexSiteOrigin, ensure, MAX_DNS_LABEL } from "../lib/core";
import { appDomain as appDomainMachine, deployment as deploymentMachine, preview as previewMachine } from "../machines";
import schema, { github } from "../schema";
import { presentedDeployment } from "../states";
import { deleteApp, deleteFields, deleteResult } from "./actions";

export const presentedApp = schema
  .doc("apps")
  .omit("activePreviewCount", "latestDeployments")
  .extend({ url: v.optional(v.string()) });
export const getAppResult = v.union(v.object({ app: presentedApp, deployments: v.array(presentedDeployment) }), v.null());
export const getOwnedApp = async (ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) => {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
};
export const presentApp = (
  app: Doc<"apps">,
  fallbackSite?: string,
): Omit<Doc<"apps">, "activePreviewCount" | "latestDeployments"> & { url?: string } => {
  const { activePreviewCount: _c, latestDeployments: _d, ...rest } = app;
  return convexSiteOrigin(app.convexSiteUrl ?? fallbackSite) ? { ...rest, url: appOrigin(app.slug) } : rest;
};

export function presentAppDeployments(app: Doc<"apps">, deployments: PresentedDeployment[]) {
  const presented = presentApp(app, deployments.find((d) => d.platform === "web" && d.status === "success")?.url);
  return { app: presented, deployments: deployments.map((d) => brandDeployment(d, presented.url)) };
}
export async function getAppWithDeployments(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  const deployments = app.latestDeployments ?? (await latestDeployments(ctx, appId, undefined, app.platforms));
  return presentAppDeployments(app, deployments);
}

export const get = platform.internalQuery({
  platforms: true,
  ui: "components/apps/AppsListView",
  description: "View your apps and downloads.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: getAppResult,
  handler: (ctx, { userId, appId }) => getAppWithDeployments(ctx, userId, appId),
});
export const list = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/apps/AppsListView",
    title: "Disposabl Apps",
    description: "Interactive list of your Disposabl apps and production deployments.",
  },
  description: "See your list of apps.",
  args: { userId: v.id("users") },
  returns: v.array(presentedApp),
  handler: async (ctx, { userId }) => {
    const rows = await ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", userId)).collect();
    return Promise.all(rows.map(async (r) => presentApp(r, r.convexSiteUrl ? undefined : await latestSuccessfulWebUrl(ctx, r._id))));
  },
});

const target = { userId: v.id("users"), name: v.string(), github, teamId: v.number(), from: v.number() };
async function availableSlug(ctx: QueryCtx, { userId, name, github: gh, teamId, from }: ObjectType<typeof target>) {
  const saved = await getConnections(ctx, userId);
  ensure(connectionKey(saved?.github) === connectionKey(gh) && saved?.convex?.teamId === teamId, "Connections changed during app creation.");
  const base = name.toLowerCase().match(/[a-z0-9]+/g)?.join("-") ?? "app";
  for (let n = from; n <= 99; n++) {
    const sfx = n === 1 ? "" : `-${n}`,
      slug = (base.slice(0, MAX_DNS_LABEL - sfx.length).replace(/-+$/, "") || "app") + sfx;
    if (!(await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("slug", slug)).first())) return { slug, attempt: n };
  }
  throw new ConvexError("Could not allocate a unique app slug.");
}

export const nextSlug = rawInternalQuery({ args: target, returns: v.object({ slug: v.string(), attempt: v.number() }), handler: availableSlug });
export const create = internalMutation({
  args: {
    target: v.object(target),
    ...schema.doc("apps").pick("githubRepoName", "githubRepositoryId", "convexProjectId", "convexSiteUrl", "feedbackKeyHash", "platforms", "features").fields,
  },
  returns: v.id("apps"),
  handler: async (ctx, { target: t, ...app }) => {
    const { slug } = await availableSlug(ctx, t);
    return ctx.db.insert("apps", {
      ...app,
      userId: t.userId,
      name: t.name,
      slug,
      githubOwner: t.github.owner,
      githubInstallationId: t.github.installationId,
      activePreviewCount: 0,
      latestDeployments: [],
    });
  },
});
export const getOwned = rawInternalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(schema.doc("apps"), v.null()),
  handler: (ctx, { userId, appId }) => getOwnedApp(ctx, userId, appId),
});

export const purgeRecords = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.object({ done: v.boolean(), deletedDeployments: v.number(), deletedPreviews: v.number(), deletedFiles: v.number() }),
  handler: async (ctx, { userId, appId }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return { done: true, deletedDeployments: 0, deletedPreviews: 0, deletedFiles: 0 };
    const deployments = await ctx.db.query("deployments").withIndex("by_commit", (q) => q.eq("appId", appId)).take(25);
    const fileIds = deployments.flatMap((d) =>
      d.state.kind === "building" || d.state.kind === "success" ? d.state.artifacts.map((a) => a.fileId) : [],
    );
    for (const d of deployments) {
      await deploymentMachine.purge(ctx, d._id, { force: true });
    }
    let deletedFiles = fileIds.length ? await ctx.runMutation(components.files.lib.deleteFiles, { userId, fileIds }) : 0;
    if (deployments.length === 25) return { done: false, deletedDeployments: 25, deletedPreviews: 0, deletedFiles };
    const previews = await ctx.db.query("previews").withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId)).take(25);
    for (const p of previews) {
      for (const proof of p.proofs ?? []) {
        if (await ctx.db.system.get("_storage", proof.storageId)) {
          await ctx.storage.delete(proof.storageId);
          deletedFiles++;
        }
      }
      await previewMachine.purge(ctx, p._id, { force: true });
    }
    if (previews.length === 25) return { done: false, deletedDeployments: deployments.length, deletedPreviews: 25, deletedFiles };
    const secrets = await ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).take(50);
    for (const s of secrets) {
      await ctx.db.delete("appSecrets", s._id);
    }
    if (secrets.length === 50) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };
    const domains = await ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).take(25);
    for (const dom of domains) {
      await appDomainMachine.purge(ctx, dom._id, { force: true });
    }
    if (domains.length === 25) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };
    await ctx.runMutation(components.publishing.lib.purgeApp, { appId: String(appId) });
    await ctx.db.delete("apps", appId);
    return { done: true, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };
  },
});

const remove = platform.internalAction({
  platforms: true,
  destructive: true,
  description: "Delete an app along with its GitHub repository, Convex project, previews, deployments, and storage files.",
  args: { userId: v.id("users"), ...deleteFields },
  returns: deleteResult,
  handler: deleteApp,
});
export { remove as delete };

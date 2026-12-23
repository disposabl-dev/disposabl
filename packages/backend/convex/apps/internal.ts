import { ConvexError, v, type ObjectType } from "convex/values";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { connectionKey, getConnections } from "../connections/internal";
import { latestDeployments, latestSuccessfulWebUrl, type PresentedDeployment } from "../deployments/internal";
import { internalMutation, internalQuery as rawInternalQuery, platform } from "../functions";
import {
  ALLOWED_APP_ICON_TYPES,
  appOrigin,
  brandDeployment,
  convexSiteOrigin,
  defaultPackageName,
  ensure,
  MAX_APP_ICON_BYTES,
  MAX_DNS_LABEL,
  normalizePackageName,
} from "../lib/core";
import { appDomain as appDomainMachine, deployment as deploymentMachine, preview as previewMachine } from "../machines";
import schema, { github } from "../schema";
import { presentedDeployment } from "../states";
import { deleteApp, deleteFields, deleteResult } from "./actions";

export const appAccess = v.union(v.literal("owner"), v.literal("member"));
export const presentedApp = schema
  .doc("apps")
  .omit("activePreviewCount", "latestDeployments", "iconStorageId", "shareToken")
  .extend({
    url: v.optional(v.string()),
    iconUrl: v.optional(v.string()),
    access: v.optional(appAccess),
  });
export const getAppResult = v.union(v.object({ app: presentedApp, deployments: v.array(presentedDeployment) }), v.null());
export const getOwnedApp = async (ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) => {
  const app = await ctx.db.get("apps", appId);
  return app?.userId === userId ? app : null;
};

export async function getAppReadAccess(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<{ app: Doc<"apps">; access: "owner" | "member" } | null> {
  const app = await ctx.db.get("apps", appId);
  if (!app) return null;
  if (app.userId === userId) return { app, access: "owner" };
  const member = await ctx.db
    .query("appMembers")
    .withIndex("by_appId_and_userId", (q) => q.eq("appId", appId).eq("userId", userId))
    .unique();
  return member ? { app, access: "member" } : null;
}

export async function hasAppArtifact(ctx: QueryCtx, appId: Id<"apps">, fileId: string): Promise<boolean> {
  const indexed = await ctx.db
    .query("appArtifactFiles")
    .withIndex("by_fileId", (q) => q.eq("fileId", fileId))
    .first();
  if (indexed) return indexed.appId === appId;
  // Fallback for historical deployments recorded before appArtifactFiles existed.
  const deployments = await ctx.db
    .query("deployments")
    .withIndex("by_commit", (q) => q.eq("appId", appId))
    .take(200);
  return deployments.some(
    (d) =>
      (d.state.kind === "building" || d.state.kind === "success") &&
      d.state.artifacts.some((a) => a.fileId === fileId),
  );
}

function withAppIdParam(url: string | undefined, appId: Id<"apps">): string | undefined {
  if (!url || !url.includes("/download?file=")) return url;
  try {
    const parsed = new URL(url);
    if (parsed.pathname !== "/download" || !parsed.searchParams.get("file")) return url;
    if (!parsed.searchParams.has("app")) parsed.searchParams.set("app", String(appId));
    return parsed.href;
  } catch {
    return url;
  }
}

function tagDeploymentArtifacts(d: PresentedDeployment, appId: Id<"apps">): PresentedDeployment {
  const url = withAppIdParam(d.url, appId);
  const artifacts = d.artifacts?.map((a) => {
    const nextUrl = withAppIdParam(a.url, appId);
    return nextUrl && nextUrl !== a.url ? { ...a, url: nextUrl } : a;
  });
  if (url === d.url && (!artifacts || artifacts.every((a, i) => a === d.artifacts![i]))) return d;
  return {
    ...d,
    ...(url !== undefined ? { url } : {}),
    ...(artifacts ? { artifacts } : {}),
  };
}

export async function validateIconStorage(ctx: QueryCtx, iconStorageId: Id<"_storage">) {
  const meta = await ctx.db.system.get("_storage", iconStorageId);
  ensure(meta, "Uploaded app icon not found.");
  ensure(meta.size <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.");
  const contentType = meta.contentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  ensure(
    !contentType || ALLOWED_APP_ICON_TYPES.has(contentType),
    "App icon must be a PNG, JPEG, WebP, or SVG image.",
  );
  return meta;
}

export async function presentApp(
  ctx: Pick<QueryCtx, "storage">,
  app: Doc<"apps">,
  fallbackSite?: string,
  access: "owner" | "member" = "owner",
): Promise<
  Omit<Doc<"apps">, "activePreviewCount" | "latestDeployments" | "iconStorageId" | "shareToken"> & {
    url?: string;
    iconUrl?: string;
    access: "owner" | "member";
  }
> {
  const { activePreviewCount: _c, latestDeployments: _d, iconStorageId, shareToken: _s, ...rest } = app;
  const iconUrl = iconStorageId ? (await ctx.storage.getUrl(iconStorageId)) ?? undefined : undefined;
  const packageName = app.packageName ?? defaultPackageName(app.githubOwner, app.slug);
  return {
    ...rest,
    packageName,
    access,
    ...(iconUrl ? { iconUrl } : {}),
    ...(convexSiteOrigin(app.convexSiteUrl ?? fallbackSite) ? { url: appOrigin(app.slug) } : {}),
  };
}

export async function presentAppDeployments(
  ctx: Pick<QueryCtx, "storage">,
  app: Doc<"apps">,
  deployments: PresentedDeployment[],
  access: "owner" | "member" = "owner",
) {
  const presented = await presentApp(
    ctx,
    app,
    deployments.find((d) => d.platform === "web" && d.status === "success")?.url,
    access,
  );
  return {
    app: presented,
    deployments: deployments.map((d) => tagDeploymentArtifacts(brandDeployment(d, presented.url), app._id)),
  };
}
export async function getAppWithDeployments(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const entry = await getAppReadAccess(ctx, userId, appId);
  if (!entry) return null;
  const deployments = entry.app.latestDeployments ?? (await latestDeployments(ctx, appId, undefined, entry.app.platforms));
  return presentAppDeployments(ctx, entry.app, deployments, entry.access);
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
    return Promise.all(
      rows.map(async (r) => presentApp(ctx, r, r.convexSiteUrl ? undefined : await latestSuccessfulWebUrl(ctx, r._id))),
    );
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
    ...schema
      .doc("apps")
      .pick("packageName", "iconStorageId", "githubRepoName", "githubRepositoryId", "convexProjectId", "convexSiteUrl", "feedbackKeyHash", "platforms", "features")
      .fields,
  },
  returns: v.id("apps"),
  handler: async (ctx, { target: t, ...app }) => {
    const { slug } = await availableSlug(ctx, t);
    const packageName = app.packageName ? normalizePackageName(app.packageName) : defaultPackageName(t.github.owner, slug);
    if (app.iconStorageId) await validateIconStorage(ctx, app.iconStorageId);
    return ctx.db.insert("apps", {
      ...app,
      userId: t.userId,
      name: t.name,
      slug,
      packageName,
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

export const brandingResult = v.object({
  appId: v.id("apps"),
  packageName: v.string(),
  iconUrl: v.optional(v.string()),
});

export const createIconUploadUrl = platform.internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for uploading an app logo/icon image (PNG, JPEG, WebP, or SVG).",
  args: { userId: v.id("users") },
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => ({ uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_APP_ICON_BYTES }),
});

export const updateBranding = platform.internalMutation({
  platforms: true,
  description: "Update an app's package name and/or uploaded logo icon.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    packageName: v.optional(v.string()),
    iconStorageId: v.optional(v.id("_storage")),
    clearIcon: v.optional(v.boolean()),
  },
  returns: brandingResult,
  handler: async (ctx, { userId, appId, packageName, iconStorageId, clearIcon }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.");
    const nextPackageName =
      packageName !== undefined
        ? normalizePackageName(packageName)
        : (app.packageName ?? defaultPackageName(app.githubOwner, app.slug));

    let nextIconStorageId = app.iconStorageId;
    if (clearIcon) {
      nextIconStorageId = undefined;
    } else if (iconStorageId !== undefined) {
      await validateIconStorage(ctx, iconStorageId);
      nextIconStorageId = iconStorageId;
    }

    if (app.iconStorageId && app.iconStorageId !== nextIconStorageId) {
      if (await ctx.db.system.get("_storage", app.iconStorageId)) {
        await ctx.storage.delete(app.iconStorageId);
      }
    }

    await ctx.db.patch("apps", appId, {
      packageName: nextPackageName,
      iconStorageId: nextIconStorageId,
    });

    const iconUrl = nextIconStorageId ? ((await ctx.storage.getUrl(nextIconStorageId)) ?? undefined) : undefined;
    return { appId, packageName: nextPackageName, ...(iconUrl ? { iconUrl } : {}) };
  },
});

export const purgeRecords = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.object({ done: v.boolean(), deletedDeployments: v.number(), deletedPreviews: v.number(), deletedFiles: v.number() }),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return { done: true, deletedDeployments: 0, deletedPreviews: 0, deletedFiles: 0 };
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
    const members = await ctx.db.query("appMembers").withIndex("by_appId_and_userId", (q) => q.eq("appId", appId)).take(50);
    for (const m of members) {
      await ctx.db.delete("appMembers", m._id);
    }
    if (members.length === 50) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };
    const artifactFiles = await ctx.db.query("appArtifactFiles").withIndex("by_appId", (q) => q.eq("appId", appId)).take(50);
    for (const f of artifactFiles) {
      await ctx.db.delete("appArtifactFiles", f._id);
    }
    if (artifactFiles.length === 50) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };
    if (app.iconStorageId && (await ctx.db.system.get("_storage", app.iconStorageId))) {
      await ctx.storage.delete(app.iconStorageId);
      deletedFiles++;
    }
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

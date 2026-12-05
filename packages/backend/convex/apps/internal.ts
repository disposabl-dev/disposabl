import { internalAction, internalMutation, internalQuery } from "@disposabl-kit/server";
import { ConvexError, v, type Infer } from "convex/values";
import { siteOrigin } from "../../../disposabl-kit/server/authSettings";
import { appOrigin, brandedResult } from "../../../disposabl-kit/server/domains";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, type QueryCtx } from "../_generated/server";
import { findAppTurn, findThreadTurn, findWorkspace } from "../agent/workspaces";
import { findConnection } from "../connections/internal";
import { acceptsRelease, platformField } from "../deployments/validation";
import { defaultPagination } from "../lib/pagination";
import {
  app, appRef, appOrNull, appPage, createdApp, createForUserArgs,
  creationPlan, listArgs, publishPath, publishResultArgs, removalPlan, removeForUserArgs, saveCreatedAppArgs,
} from "./validators";

const identity = { userId: v.id("users") };

export async function presentApp(ctx: Pick<QueryCtx, "storage">, row: Doc<"apps">): Promise<Infer<typeof app>> {
  const { _id, userId: _userId, agentThreadId: _agentThreadId, publishKeyId: _publishKeyId, name, slug, convexSiteUrl, prod, live, icon, ...fields } = row;
  const url = convexSiteUrl ? appOrigin(slug) : undefined;
  const deployment = convexSiteUrl?.match(/^https:\/\/([a-z0-9-]+)\.convex\.site$/)?.[1];
  const convexUrl = deployment ? `https://dashboard.convex.dev/d/${deployment}` : undefined;
  const present = (platforms: Doc<"apps">["prod"]) => platforms && url ? {
    ...platforms, web: brandedResult(platforms.web, url),
    api: brandedResult(platforms.api, url), mcp: brandedResult(platforms.mcp, url),
  } : platforms;
  const iconUrl = icon && await ctx.storage.getUrl(icon.storageId);
  return { ...fields, appId: _id, appName: name, appSlug: slug, url, convexUrl, iconUrl: iconUrl ?? undefined, prod: present(prod), live: present(live) };
}

export function findAppBySlug(ctx: Pick<QueryCtx, "db">, appSlug: string) {
  return ctx.db.query("apps").withIndex("by_slug", q => q.eq("slug", appSlug)).unique();
}

export async function ownedApp(ctx: Pick<QueryCtx, "db">, userId: Id<"users">, { appId, appSlug }: Infer<typeof appRef>) {
  if ((!appId && !appSlug) || (appId && appSlug !== undefined)) throw new ConvexError("Provide either appId or appSlug.");
  const row = appId ? await ctx.db.get("apps", appId) : await findAppBySlug(ctx, appSlug ?? "");
  return row?.userId === userId ? row : null;
}

export async function requireOwnedApp(ctx: Pick<QueryCtx, "db">, userId: Id<"users">, ref: Infer<typeof appRef>) {
  const row = await ownedApp(ctx, userId, ref);
  if (!row) throw new ConvexError("App not found.");
  return row;
}

export const list = internalQuery({
  platforms: true,
  description: "List your apps.",
  args: { ...identity, ...listArgs },
  returns: appPage,
  handler: async (ctx, { userId, paginationOpts = defaultPagination }) => {
    const page = await ctx.db.query("apps")
      .withIndex("by_userId", q => q.eq("userId", userId))
      .order("desc")
      .paginate(paginationOpts);
    return { ...page, page: await Promise.all(page.page.map(row => presentApp(ctx, row))) };
  },
});

export const get = internalQuery({
  platforms: true,
  description: "Get an app and its saved platform results by slug or ID.",
  args: { ...identity, ...appRef.fields },
  returns: appOrNull,
  handler: async (ctx, { userId, ...ref }) => {
    const row = await ownedApp(ctx, userId, ref);
    return row ? presentApp(ctx, row) : null;
  },
});

export const create = internalAction({
  platforms: true,
  description: "Create a private GitHub repository and a Convex project, then configure GitHub Actions.",
  args: createForUserArgs,
  returns: createdApp,
  handler: (ctx, args): Promise<Infer<typeof createdApp>> =>
    ctx.runAction(internal.apps.actions.create.provision, args),
});

async function requireAvailableAppHostname(ctx: Pick<QueryCtx, "db">, slug: string) {
  const preview = await ctx.db.query("previews").withIndex("by_previewSlug", q => q.eq("previewSlug", slug)).unique();
  if (preview?.githubPullRequest) throw new ConvexError("App slug is already in use by a preview.");
}

export const prepareCreation = internalQuery({
  args: createForUserArgs,
  returns: creationPlan,
  handler: async (ctx, args): Promise<Infer<typeof creationPlan>> => {
    const { userId } = args;
    const name = args.appName.trim();
    const slug = args.appSlug.trim().toLowerCase();
    if (!name || name.length > 100) throw new ConvexError("App name must be 1–100 characters.");
    if (slug.length > 63 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      throw new ConvexError("Use a slug of up to 63 letters, numbers, and single hyphens.");
    }

    const user = await ctx.db.get("users", userId);
    if (!user) throw new ConvexError("Sign in to continue.");
    const existing = await findAppBySlug(ctx, slug);
    if (existing && (existing.userId !== userId || existing.name !== name)) {
      throw new ConvexError("App slug is already in use.");
    }
    if (existing?.publishKeyId) return { status: "complete", app: await presentApp(ctx, existing) };

    const connection = await findConnection(ctx, userId);
    if (!connection?.github) throw new ConvexError("Connect GitHub before creating the app.");
    if (!connection.convex) throw new ConvexError("Connect Convex before creating the app.");
    if (!existing) await requireAvailableAppHostname(ctx, slug);
    if (!existing && await ctx.db.query("previews").withIndex("by_appSlug", q => q.eq("appSlug", slug)).first()) {
      throw new ConvexError("This app is still being removed. Try again shortly.");
    }

    const githubOwner = connection.github.owner.toLowerCase();
    if (existing && existing.githubOwner !== githubOwner) throw new ConvexError("Connect the GitHub account that owns this app.");
    const githubInstallationId = connection.github.installationId;
    const { teamId: convexTeamId, accessToken: convexAccessToken } = connection.convex;
    if (!env.DISPOSABL_GITHUB_APP_ID || !env.DISPOSABL_GITHUB_APP_PRIVATE_KEY) {
      throw new ConvexError("GitHub app provisioning is unavailable.");
    }
    if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(githubOwner) || !/^[1-9][0-9]*$/.test(githubInstallationId)) {
      throw new ConvexError("Reconnect GitHub before creating the app.");
    }
    if (convexTeamId < 1 || !Number.isSafeInteger(convexTeamId) || !convexAccessToken.trim()) {
      throw new ConvexError("Reconnect Convex before creating the app.");
    }
    return {
      status: "provision", appSlug: slug, appName: name,
      githubOwner, githubInstallationId, convexTeamId, convexAccessToken,
    };
  },
});

export const saveCreatedApp = internalMutation({
  args: saveCreatedAppArgs,
  returns: createdApp,
  handler: async (ctx, { appSlug: slug, appName: name, ...fields }) => {
    const existing = await findAppBySlug(ctx, slug);
    if (existing) {
      if (existing.userId === fields.userId && existing.name === name &&
          existing.githubOwner === fields.githubOwner && existing.githubRepoName === fields.githubRepoName &&
          existing.convexProjectId === fields.convexProjectId) return presentApp(ctx, existing);
      throw new ConvexError("App slug is already in use.");
    }
    await requireAvailableAppHostname(ctx, slug);
    const registered = await ctx.db.query("apps")
      .withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", fields.githubRepositoryId)).first();
    if (registered) throw new ConvexError("The GitHub repository is already linked to an app.");

    const id = await ctx.db.insert("apps", { ...fields, slug, name, prod: null, live: null });
    const row = await ctx.db.get("apps", id);
    if (!row) throw new ConvexError("App could not be saved.");
    return presentApp(ctx, row);
  },
});

export const activatePublishKey = internalMutation({
  args: { ...identity, appId: v.id("apps"), hash: v.string() },
  returns: v.null(),
  handler: async (ctx, { userId, appId, hash }) => {
    const row = await requireOwnedApp(ctx, userId, { appId });
    if (row.publishKeyId) return null;
    const publishKeyId = await ctx.runMutation(components.mcp.grants.createApiKey, {
      userId, hash, name: `GitHub Actions (${row.slug})`, scopes: [], resource: siteOrigin() + publishPath,
    });
    await ctx.db.patch("apps", row._id, { publishKeyId });
    return null;
  },
});

async function publisherApp(ctx: Pick<QueryCtx, "db">, userId: Id<"users">, keyId: string) {
  const row = await ctx.db.query("apps").withIndex("by_publishKeyId", q => q.eq("publishKeyId", keyId)).unique();
  return row?.userId === userId ? row : null;
}

export const recordPublish = internalMutation({
  args: { ...identity, keyId: v.string(), ...publishResultArgs.fields,
    icon: v.optional(v.object({ storageId: v.id("_storage"), sha256: v.string() })),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, keyId, platform, url, artifactUrl, buildNumber, packageId, commitSha, status = "done", mode, run, icon }) => {
    const row = await publisherApp(ctx, userId, keyId);
    if (!row) {
      if (icon) await ctx.storage.delete(icon.storageId);
      return false;
    }
    const field = platformField(platform);
    const previous = row.prod?.[field];
    if (run && !acceptsRelease(previous, run)) {
      if (icon) await ctx.storage.delete(icon.storageId);
      return true;
    }
    let savedIcon: Doc<"apps">["icon"];
    if (icon) {
      const old = row.icon;
      if (platform === "web" && status === "done" && run && acceptsRelease(old && { status: "done", run: old.run }, run)) {
        if (old?.sha256 === icon.sha256 && await ctx.db.system.get("_storage", old.storageId)) {
          await ctx.storage.delete(icon.storageId);
          savedIcon = { ...old, run };
        } else {
          if (old) await ctx.storage.delete(old.storageId);
          savedIcon = { ...icon, run };
        }
      } else {
        await ctx.storage.delete(icon.storageId);
      }
    }
    await ctx.db.patch("apps", row._id, {
      ...(savedIcon ? { icon: savedIcon } : {}),
      prod: {
        ...row.prod,
        [field]: {
          status,
          mode,
          run,
          url: url ?? previous?.url,
          artifactUrl: artifactUrl ?? previous?.artifactUrl,
          buildNumber: buildNumber ?? (status === "done" && mode !== "update" ? run?.number : undefined) ?? previous?.buildNumber,
          packageId: packageId ?? previous?.packageId,
          commitSha,
          updatedAt: Date.now(),
        },
      },
    });
    return true;
  },
});

export const remove = internalAction({
  platforms: true,
  description: "Delete an app's GitHub repository, Convex project, records, and conversation if it has no live data.",
  args: removeForUserArgs,
  returns: v.null(),
  handler: (ctx, args): Promise<null> =>
    ctx.runAction(internal.apps.actions.remove.destroy, args),
});

export const prepareRemoval = internalQuery({
  args: removeForUserArgs,
  returns: removalPlan,
  handler: async (ctx, { userId, confirm: _confirm, ...ref }) => {
    const row = await ownedApp(ctx, userId, ref);
    if (!row) return null;
    if (row.live !== null) throw new ConvexError("An app with live data cannot be deleted.");
    if (await findAppTurn(ctx, userId, row.slug) || (row.agentThreadId && await findThreadTurn(ctx, userId, row.agentThreadId))) {
      throw new ConvexError("Stop the coding turn before deleting this app.");
    }
    const connection = await findConnection(ctx, userId);
    if (!connection?.github || connection.github.owner.toLowerCase() !== row.githubOwner.toLowerCase()) {
      throw new ConvexError("Connect the GitHub account that owns this app before deleting it.");
    }
    if (!connection.convex) throw new ConvexError("Connect the Convex team that owns this app before deleting it.");
    if (!env.DISPOSABL_GITHUB_APP_ID || !env.DISPOSABL_GITHUB_APP_PRIVATE_KEY) {
      throw new ConvexError("GitHub app provisioning is unavailable.");
    }
    return {
      appId: row._id,
      githubOwner: row.githubOwner,
      githubRepoName: row.githubRepoName,
      githubRepositoryId: row.githubRepositoryId,
      githubInstallationId: connection.github.installationId,
      convexProjectId: row.convexProjectId,
      convexTeamId: connection.convex.teamId,
      convexAccessToken: connection.convex.accessToken,
    };
  },
});

export const finalizeRemoval = internalMutation({
  args: { ...identity, appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { userId, appId }): Promise<null> => {
    const row = await ownedApp(ctx, userId, { appId });
    if (!row) return null;
    if (row.live !== null) throw new ConvexError("An app with live data cannot be deleted.");

    if (await findAppTurn(ctx, userId, row.slug) || (row.agentThreadId && await findThreadTurn(ctx, userId, row.agentThreadId))) {
      throw new ConvexError("Stop the coding turn before deleting this app.");
    }
    if (row.agentThreadId) {
      const threadId = row.agentThreadId;
      const workspace = await findWorkspace(ctx, userId, threadId);
      if (workspace) await ctx.db.delete("agentWorkspaces", workspace._id);
      for (const timing of await ctx.db.query("turnTimings").withIndex("by_threadId", q => q.eq("threadId", threadId)).collect()) {
        await ctx.db.delete("turnTimings", timing._id);
      }
      await ctx.runMutation(components.agent.threads.deleteAllForThreadIdAsync, { threadId });
    }
    if (row.publishKeyId) await ctx.runMutation(components.mcp.grants.revoke, { userId, grantId: row.publishKeyId });
    if (row.icon) await ctx.storage.delete(row.icon.storageId);
    await ctx.db.delete("apps", row._id);
    await ctx.runMutation(internal.previews.internal.removeForApp, { appSlug: row.slug });
    return null;
  },
});

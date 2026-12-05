import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { acceptsRelease, platformField, recordResult, releaseRun, report } from "./validation";
import { findConnection } from "../connections/internal";
import { findMessageTurn } from "../agent/workspaces";

export const relayTarget = internalQuery({
  args: { repositoryId: v.number(), sandboxMessage: v.optional(v.string()), now: v.optional(v.number()) },
  returns: v.union(v.null(), v.object({
    userId: v.id("users"), githubOwner: v.string(), githubRepoName: v.string(), installationId: v.string(),
    projectId: v.number(), teamId: v.number(), accessToken: v.string(),
  })),
  handler: async (ctx, { repositoryId, sandboxMessage, now }) => {
    const app = await ctx.db.query("apps").withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", repositoryId)).unique();
    if (!app?.publishKeyId) return null;
    if (sandboxMessage) {
      const turn = (await findMessageTurn(ctx, { userId: app.userId, messageId: sandboxMessage }))?.turn;
      if (!turn || turn.cancelled || !now || turn.deadline <= now || turn.appSlug !== app.slug) return null;
    }
    const connection = await findConnection(ctx, app.userId);
    if (!connection?.convex || connection.github?.owner.toLowerCase() !== app.githubOwner.toLowerCase()) return null;
    return {
      userId: app.userId, githubOwner: app.githubOwner, githubRepoName: app.githubRepoName,
      installationId: connection.github.installationId, projectId: app.convexProjectId,
      teamId: connection.convex.teamId, accessToken: connection.convex.accessToken,
    };
  },
});

export const record = internalMutation({
  args: {
    ...report.fields,
    repositoryId: v.number(),
    githubOwner: v.string(),
    pullRequest: v.optional(v.number()),
    commitSha: v.string(),
    run: releaseRun,
  },
  returns: recordResult,
  handler: async (ctx, { repositoryId, githubOwner, pullRequest, platform, status, url, commitSha, run }) => {
    const app = await ctx.db.query("apps")
      .withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", repositoryId)).unique();
    if (!app || app.githubOwner.toLowerCase() !== githubOwner) return "not_found" as const;

    const name = `pr-${pullRequest}`;
    const previewSlug = `${app.slug}--${name}`;
    const preview = pullRequest ? await ctx.db.query("previews")
      .withIndex("by_previewSlug", q => q.eq("previewSlug", previewSlug)).unique() : null;
    const field = platformField(platform);
    const platforms = pullRequest ? preview?.platforms : app.prod;
    const previous = platforms?.[field];
    if (!acceptsRelease(previous, run)) return "ignored" as const;
    if (!pullRequest && url && (platform === "web" || platform === "api" || platform === "mcp") &&
        (!app.convexSiteUrl || new URL(url).origin !== new URL(app.convexSiteUrl).origin)) return "invalid_url" as const;

    const mode = status === "updating" || (previous?.run?.id === run.id && previous.mode === "update") ? "update" : "build";
    const updated = { ...platforms, [field]: { status, mode, commitSha, run, url: url ?? previous?.url, updatedAt: Date.now() } } as const;
    if (preview) await ctx.db.patch("previews", preview._id, { platforms: updated });
    else if (pullRequest) await ctx.db.insert("previews", { appSlug: app.slug, previewName: name, previewSlug, platforms: updated });
    else await ctx.db.patch("apps", app._id, { prod: updated });
    return "recorded" as const;
  },
});

export const appleTarget = internalQuery({
  args: { repositoryId: v.number(), buildNumber: v.number() },
  returns: v.union(v.null(), v.object({
    appId: v.id("apps"), userId: v.id("users"), githubOwner: v.string(), githubRepoName: v.string(), installationId: v.string(),
    apple: v.object({ issuerId: v.string(), encrypted: v.string() }),
    reserved: v.union(v.null(), v.object({ version: v.string(), commitSha: v.string(), assetDigest: v.string() })),
    ios: v.union(v.null(), v.object({
      status: v.string(), mode: v.optional(v.string()), run: v.optional(releaseRun), buildNumber: v.optional(v.number()),
      packageId: v.optional(v.string()), commitSha: v.optional(v.string()), artifactUrl: v.optional(v.string()),
    })),
  })),
  handler: async (ctx, { repositoryId, buildNumber }) => {
    const app = await ctx.db.query("apps").withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", repositoryId)).unique();
    if (!app) return null;
    const connection = await findConnection(ctx, app.userId);
    if (!connection?.apple || connection.github?.owner.toLowerCase() !== app.githubOwner.toLowerCase()) return null;
    const ios = app.prod?.ios;
    const reserved = await ctx.db.query("appleUploads").withIndex("by_appId_and_buildNumber", q =>
      q.eq("appId", app._id).eq("buildNumber", buildNumber)).unique();
    return {
      appId: app._id, userId: app.userId, githubOwner: app.githubOwner, githubRepoName: app.githubRepoName,
      installationId: connection.github.installationId, apple: connection.apple,
      reserved: reserved ? { version: reserved.version, commitSha: reserved.commitSha, assetDigest: reserved.assetDigest } : null,
      ios: ios ? {
        status: ios.status, mode: ios.mode, run: ios.run, buildNumber: ios.buildNumber,
        packageId: ios.packageId, commitSha: ios.commitSha, artifactUrl: ios.artifactUrl,
      } : null,
    };
  },
});

export const reserveAppleUpload = internalMutation({
  args: {
    appId: v.id("apps"), buildNumber: v.number(), version: v.string(), commitSha: v.string(), assetDigest: v.string(),
    expectedConnection: v.string(), start: v.boolean(),
  },
  returns: v.union(v.literal("new"), v.literal("retry"), v.literal("conflict")),
  handler: async (ctx, { expectedConnection, start, ...args }) => {
    const app = await ctx.db.get("apps", args.appId);
    if (!app || (await findConnection(ctx, app.userId))?.apple?.encrypted !== expectedConnection) return "conflict" as const;
    const existing = await ctx.db.query("appleUploads").withIndex("by_appId_and_buildNumber", q =>
      q.eq("appId", args.appId).eq("buildNumber", args.buildNumber)).unique();
    if (existing) {
      if (existing.version !== args.version || existing.commitSha !== args.commitSha || existing.assetDigest !== args.assetDigest) {
        return "conflict" as const;
      }
      if (start && !existing.started) await ctx.db.patch("appleUploads", existing._id, { started: true });
      return existing.started ? "retry" as const : "new" as const;
    }
    if (start) return "conflict" as const;
    await ctx.db.insert("appleUploads", args);
    return "new" as const;
  },
});

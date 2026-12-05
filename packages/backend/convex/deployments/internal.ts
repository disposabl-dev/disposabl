import { appleAccount } from "../connections/validators";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { acceptsRelease, platformField, prPreviewNames, recordedDeployment, releaseRun, report } from "./validation";
import { findConnection } from "../connections/internal";
import { findMessageTurn } from "../agent/workspaces";
import { findPullRequestPreview, selectPreviewOrigin } from "../previews/internal";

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
    headBranch: v.optional(v.string()),
    commitSha: v.string(),
    run: releaseRun,
  },
  returns: recordedDeployment,
  handler: async (ctx, { repositoryId, githubOwner, pullRequest, headBranch, platform, status, url, publicOrigin, commitSha, run }) => {
    const app = await ctx.db.query("apps")
      .withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", repositoryId)).unique();
    if (!app || app.githubOwner.toLowerCase() !== githubOwner) return { status: "not_found" } as const;

    const preview = pullRequest ? await findPullRequestPreview(ctx, app.slug, pullRequest) : null;
    const field = platformField(platform);
    const platforms = pullRequest ? preview?.platforms : app.prod;
    const previous = platforms?.[field];
    if (!acceptsRelease(previous, run)) return { status: "ignored" } as const;
    if (!pullRequest && url && (platform === "web" || platform === "api" || platform === "mcp") &&
        (!app.convexSiteUrl || new URL(url).origin !== new URL(app.convexSiteUrl).origin)) return { status: "invalid_url" } as const;

    if (!pullRequest && publicOrigin) return { status: "invalid_url" } as const;

    const mode = status === "updating" || (previous?.run?.id === run.id && previous.mode === "update") ? "update" : "build";
    const updated = { ...platforms, [field]: { status, mode, commitSha, run, url: url ?? previous?.url, updatedAt: Date.now() } } as const;
    if (!pullRequest) {
      await ctx.db.patch("apps", app._id, { prod: updated });
      return { status: "recorded" } as const;
    }

    let names = prPreviewNames(app.slug, pullRequest, headBranch);
    if (preview && (!headBranch || preview.previewName === names.previewName)) {
      names = { previewSlug: preview.previewSlug, previewName: preview.previewName };
    } else if (headBranch) {
      const existing = await ctx.db.query("previews")
        .withIndex("by_previewSlug", q => q.eq("previewSlug", names.previewSlug)).unique();
      if (existing && existing._id !== preview?._id) names = prPreviewNames(app.slug, pullRequest, headBranch, repositoryId);
    }

    const origin = await selectPreviewOrigin(ctx, app.slug, repositoryId, pullRequest, names.previewSlug);
    if (publicOrigin && publicOrigin !== origin) return { status: "invalid_url" } as const;
    const deployment = { githubPullRequest: pullRequest, platforms: updated };
    if (preview) {
      const activeOrigin = names.previewSlug === preview.previewSlug ? preview.publicOrigin : undefined;
      await ctx.db.patch("previews", preview._id, { ...names, ...deployment, publicOrigin: publicOrigin ?? activeOrigin });
    } else {
      await ctx.db.insert("previews", { appSlug: app.slug, ...names, ...deployment, ...(publicOrigin ? { publicOrigin } : {}) });
    }
    return { status: "recorded", previewOrigin: origin } as const;
  },
});

const appleRelease = v.object({
  status: v.string(), mode: v.optional(v.string()), run: v.optional(releaseRun), buildNumber: v.optional(v.number()),
  packageId: v.optional(v.string()), commitSha: v.optional(v.string()), artifactUrl: v.optional(v.string()), url: v.optional(v.string()),
});

export const appleTarget = internalQuery({
  args: { repositoryId: v.number(), buildNumber: v.number(), platform: v.optional(v.union(v.literal("ios"), v.literal("macos"))) },
  returns: v.union(v.null(), v.object({
    appId: v.id("apps"), userId: v.id("users"), githubOwner: v.string(), githubRepoName: v.string(), installationId: v.string(),
    apple: appleAccount,
    reserved: v.union(v.null(), v.object({ version: v.string(), commitSha: v.string(), assetDigest: v.string() })),
    ios: v.union(v.null(), appleRelease),
    macos: v.union(v.null(), appleRelease),
  })),
  handler: async (ctx, { repositoryId, buildNumber, platform = "ios" }) => {
    const app = await ctx.db.query("apps").withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", repositoryId)).unique();
    if (!app) return null;
    const connection = await findConnection(ctx, app.userId);
    if (!connection?.apple || connection.github?.owner.toLowerCase() !== app.githubOwner.toLowerCase()) return null;
    const release = app.prod?.[platform];
    const reserved = platform === "macos" ? null : await ctx.db.query("appleUploads").withIndex("by_appId_and_buildNumber", q =>
      q.eq("appId", app._id).eq("buildNumber", buildNumber)).unique();
    const project = release ? {
      status: release.status, mode: release.mode, run: release.run, buildNumber: release.buildNumber,
      packageId: release.packageId, commitSha: release.commitSha, artifactUrl: release.artifactUrl, url: release.url,
    } : null;
    return {
      appId: app._id, userId: app.userId, githubOwner: app.githubOwner, githubRepoName: app.githubRepoName,
      installationId: connection.github.installationId, apple: connection.apple,
      reserved: reserved ? { version: reserved.version, commitSha: reserved.commitSha, assetDigest: reserved.assetDigest } : null,
      ios: platform === "ios" ? project : null, macos: platform === "macos" ? project : null,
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

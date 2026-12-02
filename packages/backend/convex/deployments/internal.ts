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

import { v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { internalAction, type QueryCtx } from "../../_generated/server";
import { internalMutation, internalQuery, platform } from "../../functions";
import { brandDeployment, ensure, HttpError } from "../lib/core";
import { v2Preview } from "../../machines";
import schema from "../../schema";
import { resolveAppAccess } from "../apps/access";
import { findV2AppByRepo, latestV2Deployments, v2DeploymentView } from "../deployments/internal";
import { readAccount } from "../lib/account";
import { appConvex, pauseConvexDeployment, unpauseConvexDeployment } from "../lib/convex";
import { appGithub, verifyGithubBranchDeleted } from "../lib/github";

export const V2_PREVIEW_DELETE_VERIFY_RETRY_DELAYS_MS = [5_000, 30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000] as const;

export const v2PreviewView = v.object({
  previewId: v.id("v2Previews"),
  appId: v.id("v2Apps"),
  slug: v.string(),
  branch: v.string(),
  hostname: v.string(),
  url: v.string(),
  status: v.union(v.literal("pending"), v.literal("published"), v.literal("archived")),
  siteUrl: v.optional(v.string()),
  publishedAt: v.optional(v.number()),
  archiveAt: v.optional(v.number()),
  archivedAt: v.optional(v.number()),
  createdAt: v.number(),
});

export const v2PreviewEntry = v.object({
  preview: v2PreviewView,
  deployments: v.array(v2DeploymentView),
});
export type V2PreviewEntry = Infer<typeof v2PreviewEntry>;

export function presentV2Preview(p: Doc<"v2Previews">, includeInternal = true): Infer<typeof v2PreviewView> {
  return {
    previewId: p._id,
    appId: p.appId,
    slug: p.slug,
    branch: p.branch,
    hostname: p.hostname,
    url: `https://${p.hostname}`,
    status: p.state.kind === "archiving" ? "archived" : p.state.kind,
    ...(p.state.kind === "published"
      ? {
          ...(includeInternal ? { siteUrl: p.state.siteUrl } : {}),
          publishedAt: p.state.publishedAt,
          archiveAt: p.state.archiveAt,
        }
      : p.state.kind === "archived" || p.state.kind === "archiving"
        ? {
            ...(includeInternal ? { siteUrl: p.state.siteUrl } : {}),
            archivedAt: p.state.archivedAt,
          }
        : {}),
    createdAt: p._creationTime,
  };
}

async function resolvePreview(ctx: QueryCtx, preview: Doc<"v2Previews">, includeInternal = true): Promise<V2PreviewEntry> {
  const deployments = await latestV2Deployments(ctx, preview.appId, preview._id);
  const origin = `https://${preview.hostname}`;
  return {
    preview: presentV2Preview(preview, includeInternal),
    deployments: deployments.map((d) => brandDeployment(d, origin)),
  };
}

export async function getOwnedV2Preview(
  ctx: QueryCtx,
  userId: Id<"users">,
  previewId: Id<"v2Previews">,
): Promise<V2PreviewEntry | null> {
  const preview = await ctx.db.get("v2Previews", previewId);
  if (!preview) return null;
  const app = await ctx.db.get("v2Apps", preview.appId);
  if (!app) return null;
  const access = await resolveAppAccess(ctx, app, userId);
  if (access.kind !== "owner" && access.kind !== "write") return null;
  return resolvePreview(ctx, preview, access.kind === "owner");
}

export const getResumeContext = internalQuery({
  args: { previewId: v.id("v2Previews"), callerUserId: v.optional(v.id("users")) },
  returns: v.union(
    v.object({
      preview: schema.doc("v2Previews"),
      app: schema.doc("v2Apps"),
      account: v.union(schema.doc("v2Connections"), v.null()),
      canWrite: v.boolean(),
      isOwner: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, { previewId, callerUserId }) => {
    const preview = await ctx.db.get("v2Previews", previewId);
    if (!preview) return null;
    const app = await ctx.db.get("v2Apps", preview.appId);
    if (!app) return null;
    const [account, access] = await Promise.all([
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", app.userId)).unique(),
      callerUserId ? resolveAppAccess(ctx, app, callerUserId) : Promise.resolve({ kind: "owner" as const }),
    ]);
    const canWrite = access.kind === "owner" || access.kind === "write";
    return { preview, app, account, canWrite, isOwner: access.kind === "owner" };
  },
});

export const markResumed = internalMutation({
  args: { userId: v.id("users"), previewId: v.id("v2Previews"), expectedSiteUrl: v.string() },
  returns: v.union(v2PreviewEntry, v.null()),
  handler: async (ctx, { userId, previewId, expectedSiteUrl }) => {
    const preview = await ctx.db.get("v2Previews", previewId);
    if (!preview) return null;
    const app = await ctx.db.get("v2Apps", preview.appId);
    if (!app || app.state.kind === "deleting") return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write") return null;
    if ((preview.state.kind === "archived" || preview.state.kind === "archiving") && preview.state.siteUrl === expectedSiteUrl) {
      // Preserve closedAt watermark so delayed pre-close builds still cannot overwrite the resumed preview.
      const closure = await ctx.db
        .query("v2PreviewClosures")
        .withIndex("by_appId_and_branch", (q) => q.eq("appId", preview.appId).eq("branch", preview.branch))
        .unique();
      if (closure) {
        await ctx.db.patch("v2PreviewClosures", closure._id, {
          reopenedAt: Math.max(closure.reopenedAt ?? 0, closure.closedAt + 1, Date.now()),
        });
      }
      await v2Preview.trySend(ctx, previewId, { type: "RESUME" });
    }
    const updated = await ctx.db.get("v2Previews", previewId);
    return updated ? resolvePreview(ctx, updated, access.kind === "owner") : null;
  },
});

export const recordPauseResult = internalMutation({
  args: {
    previewId: v.id("v2Previews"),
    archivedAt: v.number(),
    attempt: v.number(),
    outcome: v.union(v.literal("done"), v.literal("retry")),
  },
  returns: v.null(),
  handler: async (ctx, { previewId, archivedAt, attempt, outcome }) => {
    await v2Preview.trySend(
      ctx,
      previewId,
      outcome === "done" ? { type: "PAUSE_SUCCEEDED", archivedAt } : { type: "PAUSE_FAILED", archivedAt, attempt },
    );
    return null;
  },
});

export const enqueueBranchDeleteArchive = internalMutation({
  args: {
    repositoryId: v.number(),
    installationId: v.string(),
    branchName: v.string(),
    repoName: v.optional(v.string()),
    repoOwner: v.optional(v.string()),
  },
  returns: v.boolean(),
  handler: async (ctx, { repositoryId, installationId, branchName, repoName, repoOwner }) => {
    const app = await findV2AppByRepo(ctx, repositoryId);
    if (!app || app.state.kind === "deleting") return false;
    const gh = appGithub(app);
    if (!gh) return false;
    if (gh.installationId !== installationId) {
      const accountGh = (await readAccount(ctx, app.userId))?.github;
      if (accountGh?.owner.toLowerCase() !== gh.owner.toLowerCase() || accountGh.installationId !== installationId) {
        return false;
      }
    }
    const owner =
      repoOwner && repoOwner.toLowerCase() === gh.owner.toLowerCase() ? repoOwner : gh.owner;
    const targetRepo = repoName ?? gh.repoName;
    await ctx.scheduler.runAfter(0, internal.v2.previews.internal.verifyAndArchiveDeletedBranch, {
      repositoryId,
      installationId,
      owner,
      repoName: targetRepo,
      branchName,
      attempt: 0,
    });
    return true;
  },
});

export const verifyAndArchiveDeletedBranch = internalAction({
  args: {
    repositoryId: v.number(),
    installationId: v.string(),
    owner: v.string(),
    repoName: v.string(),
    branchName: v.string(),
    attempt: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, { repositoryId, installationId, owner, repoName, branchName, attempt }) => {
    try {
      const verified = await verifyGithubBranchDeleted(Number(installationId), owner, repoName, branchName);
      if (!verified.deleted) return null;
      await ctx.runMutation(internal.v2.previews.internal.archiveByBranch, {
        repositoryId,
        installationId,
        branch: `refs/heads/${branchName}`,
        closedAt: verified.checkedAt,
      });
    } catch (err) {
      const delay = err instanceof HttpError ? V2_PREVIEW_DELETE_VERIFY_RETRY_DELAYS_MS[attempt] : undefined;
      console.error(
        `[v2/previews] verifyAndArchiveDeletedBranch ${delay !== undefined ? "transient failure, retrying" : "failed"} for ${owner}/${repoName}@${branchName} (attempt ${attempt + 1}):`,
        err,
      );
      if (delay !== undefined) {
        await ctx.scheduler.runAfter(delay, internal.v2.previews.internal.verifyAndArchiveDeletedBranch, {
          repositoryId,
          installationId,
          owner,
          repoName,
          branchName,
          attempt: attempt + 1,
        });
      }
    }
    return null;
  },
});

export const archiveByBranch = internalMutation({
  args: {
    repositoryId: v.number(),
    installationId: v.string(),
    branch: v.string(),
    closedAt: v.number(),
  },
  returns: v.number(),
  handler: async (ctx, { repositoryId, installationId, branch, closedAt }) => {
    const app = await findV2AppByRepo(ctx, repositoryId);
    if (!app || app.state.kind === "deleting") return 0;
    const gh = appGithub(app);
    if (!gh) return 0;
    if (gh.installationId !== installationId) {
      const accountGh = (await readAccount(ctx, app.userId))?.github;
      if (accountGh?.owner.toLowerCase() !== gh.owner.toLowerCase() || accountGh.installationId !== installationId) {
        return 0;
      }
    }
    // Record close/delete independently of whether a preview row exists yet so delayed
    // pre-close workflow_job completions cannot publish or resurrect this preview.
    const existingClosure = await ctx.db
      .query("v2PreviewClosures")
      .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
      .unique();
    if (existingClosure) {
      const nextClosedAt = Math.max(existingClosure.closedAt, closedAt);
      // Ignore delayed or redelivered close webhooks strictly predating a newer reopen/resume.
      // Same-second closes (closedAt === reopenedAt) are treated as a new close so an in-flight
      // same-second build stays blocked by the inclusive closedAt cutoff.
      if (existingClosure.reopenedAt !== undefined && closedAt < existingClosure.reopenedAt) {
        if (nextClosedAt > existingClosure.closedAt) {
          await ctx.db.patch("v2PreviewClosures", existingClosure._id, { closedAt: nextClosedAt });
        }
        return 0;
      }
      await ctx.db.patch("v2PreviewClosures", existingClosure._id, {
        closedAt: nextClosedAt,
        reopenedAt: undefined,
      });
    } else {
      await ctx.db.insert("v2PreviewClosures", { appId: app._id, branch, closedAt });
    }
    const previews = await ctx.db
      .query("v2Previews")
      .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
      .collect();
    let archived = 0;
    for (const preview of previews) {
      const res = await v2Preview.trySend(ctx, preview._id, { type: "ARCHIVE" });
      if (res.status === "done") archived++;
    }
    return archived;
  },
});

export const pauseRemote = internalAction({
  args: { previewId: v.id("v2Previews"), archivedAt: v.number(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { previewId, archivedAt, attempt }) => {
    const data = await ctx.runQuery(internal.v2.previews.internal.getResumeContext, { previewId });
    if (
      !data ||
      data.preview.state.kind !== "archiving" ||
      data.preview.state.archivedAt !== archivedAt ||
      data.preview.state.pauseAttempts !== attempt ||
      data.app.state.kind === "deleting"
    ) {
      return null;
    }
    const cx = appConvex(data.app);
    if (!cx || !data.account?.convex || data.account.convex.teamId !== cx.teamId) {
      await ctx.runMutation(internal.v2.previews.internal.recordPauseResult, { previewId, archivedAt, attempt, outcome: "done" });
      return null;
    }
    try {
      await pauseConvexDeployment(data.app.userId, data.account.convex, cx.projectId, data.preview.state.siteUrl);
      await ctx.runMutation(internal.v2.previews.internal.recordPauseResult, { previewId, archivedAt, attempt, outcome: "done" });
    } catch (err) {
      const transient = err instanceof HttpError;
      console.error(`[v2/previews] pauseRemote ${transient ? "transient failure" : "failed"} for ${previewId}:`, err);
      await ctx.runMutation(internal.v2.previews.internal.recordPauseResult, {
        previewId,
        archivedAt,
        attempt,
        outcome: transient ? "retry" : "done",
      });
    }
    return null;
  },
});

export const get = platform.internalQuery({
  platforms: true,
  description: "View a v2 app preview and its latest web deployment.",
  args: { userId: v.id("users"), previewId: v.id("v2Previews") },
  returns: v.union(v2PreviewEntry, v.null()),
  handler: (ctx, { userId, previewId }) => getOwnedV2Preview(ctx, userId, previewId),
});

export const list = platform.internalQuery({
  platforms: true,
  description: "List active and archived previews for a v2 app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.array(v2PreviewEntry),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("v2Apps", appId);
    if (!app) return [];
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write") return [];
    const [pending, published, archiving, archived] = await Promise.all([
      ctx.db.query("v2Previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "pending")).order("desc").take(25),
      ctx.db.query("v2Previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "published")).order("desc").take(50),
      ctx.db.query("v2Previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "archiving")).order("desc").take(50),
      ctx.db.query("v2Previews").withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", "archived")).order("desc").take(50),
    ]);
    const activePending = (
      await Promise.all(
        pending.map(async (p) => {
          const closure = await ctx.db
            .query("v2PreviewClosures")
            .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", p.branch))
            .unique();
          const isClosed =
            closure !== null && (closure.reopenedAt === undefined || closure.reopenedAt <= closure.closedAt);
          return isClosed ? null : p;
        }),
      )
    ).filter((p): p is Doc<"v2Previews"> => p !== null);
    const previews = [...activePending, ...published, ...archiving, ...archived].sort((a, b) => b._creationTime - a._creationTime).slice(0, 50);
    return Promise.all(previews.map((p) => resolvePreview(ctx, p, access.kind === "owner")));
  },
});

export const resume = platform.internalAction({
  platforms: true,
  description: "Resume an archived v2 preview by unpausing its Convex preview deployment.",
  args: { userId: v.id("users"), previewId: v.id("v2Previews") },
  returns: v2PreviewEntry,
  handler: async (ctx, { userId, previewId }): Promise<V2PreviewEntry> => {
    const data = await ctx.runQuery(internal.v2.previews.internal.getResumeContext, { previewId, callerUserId: userId });
    ensure(data && data.canWrite, "Preview not found.", 404);
    ensure(data.app.state.kind !== "deleting", "Cannot resume a preview while its app is being deleted.", 409);
    const { preview, app, account, isOwner } = data;
    if (preview.state.kind === "published") {
      const entry = await ctx.runQuery(internal.v2.previews.internal.get, { userId, previewId });
      ensure(entry, "Preview not found.", 404);
      return entry;
    }
    ensure(preview.state.kind === "archived" || preview.state.kind === "archiving", "Preview has not been published yet.", 400);
    const cx = appConvex(app);
    ensure(cx, "App Convex project is not provisioned yet.", 400);
    ensure(
      account?.convex && account.convex.teamId === cx.teamId,
      isOwner
        ? 'Connect the Convex team that owns this app via v2/connections/startFlow with provider="convex" first.'
        : "The app owner needs to reconnect Convex before this preview can be resumed.",
      400,
    );
    await unpauseConvexDeployment(app.userId, account.convex, cx.projectId, preview.state.siteUrl);
    const resumed = await ctx.runMutation(internal.v2.previews.internal.markResumed, {
      userId,
      previewId,
      expectedSiteUrl: preview.state.siteUrl,
    });
    ensure(resumed, "Preview not found.", 404);
    return resumed;
  },
});

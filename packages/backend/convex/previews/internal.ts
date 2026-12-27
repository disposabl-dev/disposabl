import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type QueryCtx } from "../_generated/server";
import { resolveAppAccess } from "../apps/access";
import { authorizeWebhookApp, deploymentView, latestDeployments } from "../deployments/internal";
import { internalMutation, internalQuery, platform } from "../functions";
import { appConvex, pauseConvexDeployment, unpauseConvexDeployment } from "../lib/convex";
import { brandDeployment, ensure, HttpError } from "../lib/core";
import { verifyGithubBranchDeleted } from "../lib/github";
import { previewMachine } from "../machines";
import schema from "../schema";

export const PREVIEW_DELETE_VERIFY_RETRY_DELAYS_MS = [
  5_000,
  30_000,
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
] as const;

export const previewView = v.object({
  previewId: v.id("previews"),
  appId: v.id("apps"),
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
export const previewEntry = v.object({
  preview: previewView,
  deployments: v.array(deploymentView),
});
export type PreviewEntry = Infer<typeof previewEntry>;

const readClosure = (ctx: Pick<QueryCtx, "db">, appId: Id<"apps">, branch: string) =>
  ctx.db
    .query("previewClosures")
    .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", branch))
    .unique();

export function presentPreview(
  p: Doc<"previews">,
  includeInternal = true,
): Infer<typeof previewView> {
  return {
    previewId: p._id,
    appId: p.appId,
    slug: p.slug,
    branch: p.branch,
    hostname: p.hostname,
    url: `https://${p.hostname}`,
    status: p.state.kind === "archiving" ? "archived" : p.state.kind,
    createdAt: p._creationTime,
    ...(p.state.kind === "published"
      ? {
          ...(includeInternal && { siteUrl: p.state.siteUrl }),
          publishedAt: p.state.publishedAt,
          archiveAt: p.state.archiveAt,
        }
      : p.state.kind === "archived" || p.state.kind === "archiving"
        ? { ...(includeInternal && { siteUrl: p.state.siteUrl }), archivedAt: p.state.archivedAt }
        : {}),
  };
}

async function resolvePreview(
  ctx: QueryCtx,
  preview: Doc<"previews">,
  includeInternal = true,
): Promise<PreviewEntry> {
  const deployments = await latestDeployments(ctx, preview.appId, preview._id);
  return {
    preview: presentPreview(preview, includeInternal),
    deployments: deployments.map((d) => brandDeployment(d, `https://${preview.hostname}`)),
  };
}

export async function getOwnedPreview(
  ctx: QueryCtx,
  userId: Id<"users">,
  previewId: Id<"previews">,
): Promise<PreviewEntry | null> {
  const preview = await ctx.db.get("previews", previewId),
    app = preview ? await ctx.db.get("apps", preview.appId) : null;
  const access = preview && app ? await resolveAppAccess(ctx, app, userId) : null;
  return preview && access && (access.kind === "owner" || access.kind === "write")
    ? resolvePreview(ctx, preview, access.kind === "owner")
    : null;
}

export const getResumeContext = internalQuery({
  args: { previewId: v.id("previews"), callerUserId: v.optional(v.id("users")) },
  returns: v.union(
    v.object({
      preview: schema.doc("previews"),
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      canWrite: v.boolean(),
      isOwner: v.boolean(),
    }),
    v.null(),
  ),
  handler: async (ctx, { previewId, callerUserId }) => {
    const preview = await ctx.db.get("previews", previewId),
      app = preview ? await ctx.db.get("apps", preview.appId) : null;
    if (!preview || !app) return null;
    const [account, access] = await Promise.all([
      ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", app.userId))
        .unique(),
      callerUserId
        ? resolveAppAccess(ctx, app, callerUserId)
        : Promise.resolve({ kind: "owner" as const }),
    ]);
    return {
      preview,
      app,
      account,
      canWrite: access.kind === "owner" || access.kind === "write",
      isOwner: access.kind === "owner",
    };
  },
});

export const markResumed = internalMutation({
  args: { userId: v.id("users"), previewId: v.id("previews"), expectedSiteUrl: v.string() },
  returns: v.union(previewEntry, v.null()),
  handler: async (ctx, { userId, previewId, expectedSiteUrl }) => {
    const preview = await ctx.db.get("previews", previewId),
      app = preview ? await ctx.db.get("apps", preview.appId) : null;
    if (!preview || !app || app.state.kind === "deleting") return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write") return null;
    if (
      (preview.state.kind === "archived" || preview.state.kind === "archiving") &&
      preview.state.siteUrl === expectedSiteUrl
    ) {
      const closure = await readClosure(ctx, preview.appId, preview.branch);
      if (closure)
        await ctx.db.patch("previewClosures", closure._id, {
          reopenedAt: Math.max(closure.reopenedAt ?? 0, closure.closedAt + 1, Date.now()),
        });
      await previewMachine.trySend(ctx, previewId, { type: "RESUME" });
    }
    const updated = await ctx.db.get("previews", previewId);
    return updated ? resolvePreview(ctx, updated, access.kind === "owner") : null;
  },
});

export const recordPauseResult = internalMutation({
  args: {
    previewId: v.id("previews"),
    archivedAt: v.number(),
    attempt: v.number(),
    outcome: v.union(v.literal("done"), v.literal("retry")),
  },
  returns: v.null(),
  handler: async (ctx, { previewId, archivedAt, attempt, outcome }) => {
    await previewMachine.trySend(
      ctx,
      previewId,
      outcome === "done"
        ? { type: "PAUSE_SUCCEEDED", archivedAt }
        : { type: "PAUSE_FAILED", archivedAt, attempt },
    );
    return null;
  },
});

export async function closedPreviewBranches(
  ctx: QueryCtx,
  appId: Id<"apps">,
  branches: readonly string[],
): Promise<Set<string>> {
  const unique = [...new Set(branches)];
  if (!unique.length) return new Set();
  const rows = await Promise.all(
    unique.map((branch) =>
      ctx.db
        .query("previewClosures")
        .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", branch))
        .first(),
    ),
  );
  return new Set(
    rows.flatMap((c) =>
      c && (c.reopenedAt === undefined || c.reopenedAt <= c.closedAt) ? [c.branch] : [],
    ),
  );
}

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
    const auth = await authorizeWebhookApp(ctx, repositoryId, installationId);
    if (auth.status !== "ok") return false;
    const owner =
      repoOwner && repoOwner.toLowerCase() === auth.gh.owner.toLowerCase()
        ? repoOwner
        : auth.gh.owner;
    await ctx.scheduler.runAfter(0, internal.previews.internal.verifyAndArchiveDeletedBranch, {
      repositoryId,
      installationId,
      owner,
      repoName: repoName ?? auth.gh.repoName,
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
  handler: async (ctx, args) => {
    try {
      const verified = await verifyGithubBranchDeleted(
        Number(args.installationId),
        args.owner,
        args.repoName,
        args.branchName,
      );
      if (verified.deleted)
        await ctx.runMutation(internal.previews.internal.archiveByBranch, {
          repositoryId: args.repositoryId,
          installationId: args.installationId,
          branch: `refs/heads/${args.branchName}`,
          closedAt: verified.checkedAt,
        });
    } catch (err) {
      const delay =
        err instanceof HttpError ? PREVIEW_DELETE_VERIFY_RETRY_DELAYS_MS[args.attempt] : undefined;
      console.error(
        `[previews] verifyAndArchiveDeletedBranch failed for ${args.owner}/${args.repoName}@${args.branchName}:`,
        err,
      );
      if (delay !== undefined)
        await ctx.scheduler.runAfter(
          delay,
          internal.previews.internal.verifyAndArchiveDeletedBranch,
          { ...args, attempt: args.attempt + 1 },
        );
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
    const auth = await authorizeWebhookApp(ctx, repositoryId, installationId);
    if (auth.status !== "ok") return 0;
    const { app } = auth,
      existing = await readClosure(ctx, app._id, branch);
    if (existing) {
      const nextClosedAt = Math.max(existing.closedAt, closedAt);
      if (existing.reopenedAt !== undefined && closedAt < existing.reopenedAt) {
        if (nextClosedAt > existing.closedAt)
          await ctx.db.patch("previewClosures", existing._id, { closedAt: nextClosedAt });
        return 0;
      }
      await ctx.db.patch("previewClosures", existing._id, {
        closedAt: nextClosedAt,
        reopenedAt: undefined,
      });
    } else await ctx.db.insert("previewClosures", { appId: app._id, branch, closedAt });
    let archived = 0;
    for (const p of await ctx.db
      .query("previews")
      .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
      .collect()) {
      if ((await previewMachine.trySend(ctx, p._id, { type: "ARCHIVE" })).status === "done")
        archived++;
    }
    return archived;
  },
});

export const pauseRemote = internalAction({
  args: { previewId: v.id("previews"), archivedAt: v.number(), attempt: v.number() },
  returns: v.null(),
  handler: async (ctx, { previewId, archivedAt, attempt }) => {
    const data = await ctx.runQuery(internal.previews.internal.getResumeContext, { previewId });
    if (
      !data ||
      data.preview.state.kind !== "archiving" ||
      data.preview.state.archivedAt !== archivedAt ||
      data.preview.state.pauseAttempts !== attempt ||
      data.app.state.kind === "deleting"
    )
      return null;
    const cx = appConvex(data.app),
      finish = (outcome: "done" | "retry") =>
        ctx.runMutation(internal.previews.internal.recordPauseResult, {
          previewId,
          archivedAt,
          attempt,
          outcome,
        });
    if (!cx || !data.account?.convex || data.account.convex.teamId !== cx.teamId) {
      await finish("done");
      return null;
    }
    try {
      await pauseConvexDeployment(
        data.app.userId,
        data.account.convex,
        cx.projectId,
        data.preview.state.siteUrl,
      );
      await finish("done");
    } catch (err) {
      console.error(
        `[previews] pauseRemote ${err instanceof HttpError ? "transient failure" : "failed"} for ${previewId}:`,
        err,
      );
      await finish(err instanceof HttpError ? "retry" : "done");
    }
    return null;
  },
});

export const get = platform.internalQuery({
  platforms: true,
  description: "View an app preview and its latest web deployment.",
  args: { userId: v.id("users"), previewId: v.id("previews") },
  returns: v.union(previewEntry, v.null()),
  handler: (ctx, { userId, previewId }) => getOwnedPreview(ctx, userId, previewId),
});

export const list = platform.internalQuery({
  platforms: true,
  description: "List active and archived previews for an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(previewEntry),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("apps", appId),
      access = app ? await resolveAppAccess(ctx, app, userId) : null;
    if (!app || !access || (access.kind !== "owner" && access.kind !== "write")) return [];
    const byState = (k: "pending" | "published" | "archiving" | "archived", n: number) =>
      ctx.db
        .query("previews")
        .withIndex("by_appId_and_state", (q) => q.eq("appId", appId).eq("state.kind", k))
        .order("desc")
        .take(n);
    const [pending, published, archiving, archived] = await Promise.all([
      byState("pending", 25),
      byState("published", 50),
      byState("archiving", 50),
      byState("archived", 50),
    ]);
    const closed = pending.length
      ? await closedPreviewBranches(
          ctx,
          appId,
          pending.map((p) => p.branch),
        )
      : null;
    const previews = [
      ...(closed ? pending.filter((p) => !closed.has(p.branch)) : pending),
      ...published,
      ...archiving,
      ...archived,
    ]
      .sort((a, b) => b._creationTime - a._creationTime)
      .slice(0, 50);
    return Promise.all(previews.map((p) => resolvePreview(ctx, p, access.kind === "owner")));
  },
});

export const resume = platform.internalAction({
  platforms: true,
  description: "Resume an archived preview by unpausing its Convex preview deployment.",
  args: { userId: v.id("users"), previewId: v.id("previews") },
  returns: previewEntry,
  handler: async (ctx, { userId, previewId }): Promise<PreviewEntry> => {
    const data = await ctx.runQuery(internal.previews.internal.getResumeContext, {
      previewId,
      callerUserId: userId,
    });
    ensure(data && data.canWrite, "Preview not found.", 404);
    ensure(
      data.app.state.kind !== "deleting",
      "Cannot resume a preview while its app is being deleted.",
      409,
    );
    const { preview, app, account, isOwner } = data;
    if (preview.state.kind === "published") {
      const e = await ctx.runQuery(internal.previews.internal.get, { userId, previewId });
      ensure(e, "Preview not found.", 404);
      return e;
    }
    ensure(
      preview.state.kind === "archived" || preview.state.kind === "archiving",
      "Preview has not been published yet.",
      400,
    );
    const cx = appConvex(app);
    ensure(cx, "App Convex project is not provisioned yet.", 400);
    ensure(
      account?.convex && account.convex.teamId === cx.teamId,
      isOwner
        ? 'Connect the Convex team that owns this app via connections/startFlow with provider="convex" first.'
        : "The app owner needs to reconnect Convex before this preview can be resumed.",
      400,
    );
    await unpauseConvexDeployment(app.userId, account.convex, cx.projectId, preview.state.siteUrl);
    const resumed = await ctx.runMutation(internal.previews.internal.markResumed, {
      userId,
      previewId,
      expectedSiteUrl: preview.state.siteUrl,
    });
    ensure(resumed, "Preview not found.", 404);
    return resumed;
  },
});

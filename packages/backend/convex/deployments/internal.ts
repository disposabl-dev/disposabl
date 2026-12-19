import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { getConnections } from "../connections/internal";
import { internalMutation } from "../functions";
import { convexSiteOrigin } from "../lib/core";
import { deployment, preview as previewMachine } from "../machines";
import { findPreview } from "../previews/internal";
import { deploymentType, platform as platformValidator, presentedDeployment } from "../states";

export { presentedDeployment };

const PLATFORMS = ["web", "ios", "android", "macos"] as const;
const jobStatusValidator = v.union(
  v.literal("pending"),
  v.literal("building"),
  v.literal("success"),
  v.literal("error"),
  v.literal("skipped"),
);

export type PresentedDeployment = Infer<typeof presentedDeployment>;

export function presentDeployment(d: Doc<"deployments">): PresentedDeployment {
  const { state, _id, _creationTime, appId, previewId, environment, platform, commitSha, type } = d;
  return {
    _id,
    _creationTime,
    appId,
    ...(previewId !== undefined ? { previewId } : {}),
    environment,
    platform,
    commitSha,
    runCreatedAt: state.runCreatedAt,
    runId: state.runId,
    status: state.kind,
    type,
    ...(state.kind === "success" && state.artifacts.length > 0 ? { artifacts: state.artifacts } : {}),
    ...(state.kind === "error" || state.kind === "failed" ? { errorMessage: state.errorMessage } : {}),
    ...(state.kind === "success" && state.url !== undefined ? { url: state.url } : {}),
    updatedAt: state.updatedAt,
  };
}

export const findApp = (ctx: QueryCtx, repositoryId: number) =>
  ctx.db.query("apps").withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", repositoryId)).unique();

const eventValidator = v.object({
  repositoryId: v.number(),
  installationId: v.string(),
  commitSha: v.string(),
  runCreatedAt: v.optional(v.number()),
  runId: v.optional(v.number()),
  preview: v.optional(v.object({ branchId: v.optional(v.string()), previewSlug: v.string() })),
  updatedAt: v.number(),
  finished: v.boolean(),
  job: v.optional(
    v.object({
      platforms: v.array(platformValidator),
      createdAt: v.number(),
      type: deploymentType,
      status: jobStatusValidator,
      url: v.optional(v.string()),
      errorMessage: v.optional(v.string()),
    }),
  ),
});

const latestSuccessfulNative = (
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
  env: "preview" | "production",
  previewId: Id<"previews"> | undefined,
  platform: (typeof PLATFORMS)[number],
) =>
  ctx.db
    .query("deployments")
    .withIndex("by_target_and_type_and_status", (q) =>
      q
        .eq("appId", appId)
        .eq("environment", env)
        .eq("previewId", previewId)
        .eq("platform", platform)
        .eq("type", "native")
        .eq("state.kind", "success"),
    )
    .order("desc")
    .first();

async function latestTarget(
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
  previewId: Id<"previews"> | undefined,
  platform: (typeof PLATFORMS)[number],
) {
  const [first, second] = await ctx.db
    .query("deployments")
    .withIndex("by_target", (q) =>
      q
        .eq("appId", appId)
        .eq("environment", previewId ? "preview" : "production")
        .eq("previewId", previewId)
        .eq("platform", platform),
    )
    .order("desc")
    .take(2);
  if (
    first?.type === "native" &&
    first.state.kind === "skipped" &&
    second?.type === "ota" &&
    second.commitSha === first.commitSha &&
    second.state.runId === first.state.runId
  )
    return second;
  if (
    first?.type === "ota" &&
    second?.type === "native" &&
    second.state.runId === first.state.runId &&
    second.commitSha === first.commitSha &&
    second.state.kind === "success"
  )
    return second;
  return first ?? null;
}

export const latestSuccessfulWebUrl = async (ctx: QueryCtx, appId: Id<"apps">, previewId?: Id<"previews">) => {
  const dep = await latestSuccessfulNative(ctx, appId, previewId ? "preview" : "production", previewId, "web");
  return dep?.state.kind === "success" ? dep.state.url : undefined;
};

export async function latestDeployments(
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
  previewId?: Id<"previews">,
  platforms?: ReadonlyArray<Doc<"deployments">["platform"]>,
): Promise<PresentedDeployment[]> {
  const targets = previewId
    ? (["web"] as const)
    : platforms
      ? PLATFORMS.filter((p) => p === "web" || platforms.includes(p))
      : PLATFORMS;
  const rows = await Promise.all(
    targets.map(async (platform) => {
      const latest = await latestTarget(ctx, appId, previewId, platform);
      if (!latest) return null;
      const presented = presentDeployment(latest);
      if (latest.type === "ota" && !presented.url && (platform === "ios" || platform === "android")) {
        const native = await latestSuccessfulNative(ctx, appId, latest.environment, previewId, platform);
        if (native?.state.kind === "success" && native.state.url) {
          return {
            ...presented,
            url: native.state.url,
            ...(native.state.artifacts.length > 0 ? { artifacts: native.state.artifacts } : {}),
          };
        }
      }
      return presented;
    }),
  );
  return rows.filter((r): r is PresentedDeployment => r !== null);
}

export async function syncAppDeployments(
  ctx: { db: QueryCtx["db"] & { patch: (table: "apps", id: Id<"apps">, value: { latestDeployments: PresentedDeployment[] }) => Promise<void> } },
  appId: Id<"apps">,
) {
  const app = await ctx.db.get("apps", appId);
  if (!app) return;
  const cached = await latestDeployments(ctx, appId, undefined, app.platforms);
  await ctx.db.patch("apps", appId, { latestDeployments: cached });
}

export const syncAppCache = internalMutation({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }) => {
    await syncAppDeployments(ctx, appId);
    return null;
  },
});

export const report = internalMutation({
  args: { event: eventValidator, retry: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { event, retry = 0 }) => {
    const app = await findApp(ctx, event.repositoryId);
    if (!app) return null;
    if (app.githubInstallationId !== event.installationId) {
      const gh = (await getConnections(ctx, app.userId))?.github;
      if (gh?.owner !== app.githubOwner || gh.installationId !== event.installationId) return null;
      await ctx.db.patch("apps", app._id, { githubInstallationId: event.installationId });
    }

    const previewId = event.preview
      ? event.job
        ? (await findPreview(ctx, app._id, event.preview.previewSlug))?._id
        : await ctx.runMutation(internal.previews.internal.create, { appId: app._id, ...event.preview })
      : undefined;

    const syncPreviewForCreatedWeb = async (createdId: Id<"deployments">, published: boolean) => {
      if (!previewId) return;
      const latestWeb = await latestTarget(ctx, app._id, previewId, "web");
      if (latestWeb?._id === createdId) {
        await previewMachine.trySend(ctx, previewId, {
          type: published ? "SYNC_PUBLISHED" : "SYNC_PENDING",
        });
      }
    };

    const scope = { appId: app._id, previewId, commitSha: event.commitSha };
    const environment = event.preview ? ("preview" as const) : ("production" as const);
    const rows =
      event.preview && !previewId
        ? []
        : await ctx.db
            .query("deployments")
            .withIndex("by_commit", (q) => q.eq("appId", app._id).eq("previewId", previewId).eq("commitSha", event.commitSha))
            .take(6);
    const web = rows.find((r) => r.platform === "web");
    const runId = event.runId ?? web?.state.runId ?? 0;
    const runCreatedAt = event.runCreatedAt ?? web?.state.runCreatedAt ?? event.updatedAt;

    if (web && event.runId !== undefined && event.runId < web.state.runId) return null;
    const differentRun = web !== undefined && event.runId !== undefined && event.runId !== web.state.runId;

    if (!web || differentRun) {
      if (event.job) {
        const delay = [1000, 5000, 30000][retry];
        if (delay) await ctx.scheduler.runAfter(delay, internal.deployments.internal.report, { event, retry: retry + 1 });
        return null;
      }
      for (const platform of PLATFORMS) {
        if (platform !== "web" && (event.preview || !app.platforms.includes(platform))) continue;
        const existing = rows.find((d) => d.platform === platform && d.type === "native");
        if (existing) {
          await deployment.trySend(ctx, existing._id, {
            type: "RESTART_RUN",
            runId,
            runCreatedAt,
            updatedAt: event.updatedAt,
            skipped: event.finished,
          });
        } else {
          const created = await deployment.create(
            ctx,
            { ...scope, environment, platform, type: "native" },
            event.finished
              ? { type: "START_SKIPPED", runId, runCreatedAt, updatedAt: event.updatedAt }
              : { type: "START_PENDING", runId, runCreatedAt, updatedAt: event.updatedAt },
          );
          if (platform === "web") await syncPreviewForCreatedWeb(created.id, false);
        }
      }
      if (!event.preview) await syncAppDeployments(ctx, app._id);
      return null;
    }

    if (event.job) {
      const { platforms: targets, createdAt, type, status, url, errorMessage } = event.job;
      const baseJob = { runId: web.state.runId, runCreatedAt: web.state.runCreatedAt, createdAt, updatedAt: event.updatedAt };
      const errMsg = errorMessage ?? "CI job failed.";
      const optUrl = url !== undefined ? { url } : {};
      for (const platform of targets) {
        const row = rows.find((d) => d.platform === platform && d.type === type);
        let applied = false;
        if (!row) {
          const startEvent =
            status === "pending" ? ({ type: "START_PENDING", runId: baseJob.runId, runCreatedAt: baseJob.runCreatedAt, updatedAt: event.updatedAt } as const)
              : status === "building" ? ({ type: "START_BUILDING", ...baseJob } as const)
              : status === "success" ? ({ type: "START_SUCCEEDED", ...baseJob, ...optUrl } as const)
              : status === "error" ? ({ type: "START_ERRORED", ...baseJob, errorMessage: errMsg } as const)
              : ({ type: "START_JOB_SKIPPED", ...baseJob } as const);
          const created = await deployment.create(ctx, { ...scope, environment, platform, type }, startEvent);
          applied = true;
          if (platform === "web") await syncPreviewForCreatedWeb(created.id, status === "success");
        } else if (status !== "pending") {
          const jobEvent =
            status === "building" ? ({ type: "JOB_PROGRESS", ...baseJob } as const)
              : status === "success" ? ({ type: "JOB_SUCCEEDED", ...baseJob, ...optUrl } as const)
              : status === "error" ? ({ type: "JOB_ERRORED", ...baseJob, errorMessage: errMsg } as const)
              : ({ type: "JOB_SKIPPED", ...baseJob } as const);
          applied = (await deployment.trySend(ctx, row._id, jobEvent)).status === "done";
        }

        if (applied && platform === "web" && status === "success") {
          const origin = convexSiteOrigin(url);
          if (origin) {
            if (previewId) await ctx.db.patch("previews", previewId, { convexSiteUrl: origin });
            else if (!app.convexSiteUrl) await ctx.db.patch("apps", app._id, { convexSiteUrl: origin });
          }
        }
      }
    }

    if (event.finished) {
      for (const r of rows) {
        if ((r.state.kind === "pending" || r.state.kind === "failed") && !event.job?.platforms.includes(r.platform)) {
          await deployment.trySend(ctx, r._id, {
            type: "FINISH_RUN",
            runId: web.state.runId,
            updatedAt: event.updatedAt,
          });
        }
      }
    }

    if (!event.preview) await syncAppDeployments(ctx, app._id);
    return null;
  },
});

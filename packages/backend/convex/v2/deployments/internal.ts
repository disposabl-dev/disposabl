import { v, type Infer } from "convex/values";
import { z } from "zod/mini";
import { components } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { env, type MutationCtx, type QueryCtx } from "../../_generated/server";
import { GITHUB_ACTIONS_ISSUER } from "../../constants";
import { internalMutation, internalQuery, platform } from "../../functions";
import {
  appOrigin,
  artifactFilename,
  brandDeployment,
  contentDispositionAttachment,
  convexSiteOrigin,
  ensure,
  previewHostname,
} from "../lib/core";
import { v2Deployment, v2Preview } from "../../machines";
import { deploymentType, platform as platformValidator } from "../../states";
import { resolveAppAccess } from "../apps/access";
import { readAccount } from "../lib/account";
import { appConvex } from "../lib/convex";
import { appGithub } from "../lib/github";

const PLATFORMS = ["web", "ios", "android", "macos"] as const;
const jobStatusValidator = v.union(
  v.literal("pending"),
  v.literal("building"),
  v.literal("success"),
  v.literal("error"),
  v.literal("skipped"),
);

export const v2DeploymentView = v.object({
  _id: v.id("v2Deployments"),
  appId: v.id("v2Apps"),
  previewId: v.optional(v.id("v2Previews")),
  platform: platformValidator,
  commitSha: v.string(),
  type: deploymentType,
  status: jobStatusValidator,
  runId: v.number(),
  url: v.optional(v.string()),
  artifacts: v.optional(v.array(v.object({ fileId: v.string(), name: v.string(), url: v.string() }))),
  errorMessage: v.optional(v.string()),
  updatedAt: v.number(),
  createdAt: v.number(),
});
export type V2DeploymentView = Infer<typeof v2DeploymentView>;

const artifactUrl = (fileId: string, appId: Id<"v2Apps">) =>
  `${env.CONVEX_SITE_URL}/download?file=${encodeURIComponent(fileId)}&app=${encodeURIComponent(String(appId))}`;

export function presentV2Deployment(d: Doc<"v2Deployments">): V2DeploymentView {
  const { state, _id, _creationTime, appId, previewId, platform, commitSha, type } = d;
  const artifacts =
    state.kind === "success" && state.artifacts?.length
      ? state.artifacts.map((a) => ({ fileId: a.fileId, name: a.name, url: artifactUrl(a.fileId, appId) }))
      : undefined;
  const url = state.kind === "success" ? (state.url ?? artifacts?.[0]?.url) : undefined;
  return {
    _id,
    appId,
    ...(previewId !== undefined ? { previewId } : {}),
    platform,
    commitSha,
    type,
    status: state.kind,
    runId: state.runId,
    ...(url !== undefined ? { url } : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    ...(state.kind === "error" ? { errorMessage: state.errorMessage } : {}),
    updatedAt: state.updatedAt,
    createdAt: _creationTime,
  };
}

export const findV2AppByRepo = (ctx: Pick<QueryCtx, "db">, repositoryId: number) =>
  ctx.db.query("v2Apps").withIndex("by_githubRepositoryId", (q) => q.eq("state.github.repositoryId", repositoryId)).unique();

const latestSuccessfulNative = (
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"v2Apps">,
  previewId: Id<"v2Previews"> | undefined,
  plat: (typeof PLATFORMS)[number],
) =>
  ctx.db
    .query("v2Deployments")
    .withIndex("by_target_and_status", (q) =>
      q.eq("appId", appId).eq("previewId", previewId).eq("platform", plat).eq("type", "native").eq("state.kind", "success"),
    )
    .order("desc")
    .first();

const latestDownloadableNative = async (
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"v2Apps">,
  previewId: Id<"v2Previews"> | undefined,
  plat: (typeof PLATFORMS)[number],
) => {
  const candidates = await ctx.db
    .query("v2Deployments")
    .withIndex("by_target_and_status", (q) =>
      q.eq("appId", appId).eq("previewId", previewId).eq("platform", plat).eq("type", "native").eq("state.kind", "success"),
    )
    .order("desc")
    .take(10);
  return candidates.find((d) => d.state.kind === "success" && Boolean(d.state.url || d.state.artifacts?.length)) ?? null;
};

export async function latestV2Deployments(
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"v2Apps">,
  previewId?: Id<"v2Previews">,
  platforms?: ReadonlyArray<Doc<"v2Deployments">["platform"]>,
  opts?: { onlySuccess?: boolean },
): Promise<V2DeploymentView[]> {
  const targets = previewId
    ? (["web"] as const)
    : platforms
      ? PLATFORMS.filter((p) => p === "web" || platforms.includes(p))
      : PLATFORMS;
  const onlySuccess = Boolean(opts?.onlySuccess);
  const rows = await Promise.all(
    targets.map(async (plat) => {
      let latest: Doc<"v2Deployments"> | null;
      if (onlySuccess) {
        const [latestNative, latestOta] = await Promise.all([
          ctx.db
            .query("v2Deployments")
            .withIndex("by_target_and_status", (q) =>
              q.eq("appId", appId).eq("previewId", previewId).eq("platform", plat).eq("type", "native").eq("state.kind", "success"),
            )
            .order("desc")
            .first(),
          ctx.db
            .query("v2Deployments")
            .withIndex("by_target_and_status", (q) =>
              q.eq("appId", appId).eq("previewId", previewId).eq("platform", plat).eq("type", "ota").eq("state.kind", "success"),
            )
            .order("desc")
            .first(),
        ]);
        latest =
          latestNative && latestOta
            ? latestOta.state.runId > latestNative.state.runId
              ? latestOta
              : latestNative
            : (latestNative ?? latestOta);
      } else {
        const [first, second] = await ctx.db
          .query("v2Deployments")
          .withIndex("by_target", (q) => q.eq("appId", appId).eq("previewId", previewId).eq("platform", plat))
          .order("desc")
          .take(2);
        if (
          first?.type === "native" &&
          first.state.kind === "skipped" &&
          second?.type === "ota" &&
          second.commitSha === first.commitSha &&
          second.state.runId === first.state.runId
        ) {
          latest = second;
        } else if (
          first?.type === "ota" &&
          second?.type === "native" &&
          second.commitSha === first.commitSha &&
          second.state.runId === first.state.runId &&
          second.state.kind === "success"
        ) {
          latest = second;
        } else {
          latest = first ?? null;
        }
      }
      if (!latest) return null;
      const presented = presentV2Deployment(latest);
      if (latest.type === "ota" && !presented.url && (plat === "ios" || plat === "android")) {
        const native = await latestDownloadableNative(ctx, appId, previewId, plat);
        if (native?.state.kind === "success") {
          const fallback = presentV2Deployment(native);
          if (fallback.url) {
            return {
              ...presented,
              url: fallback.url,
              ...(fallback.artifacts ? { artifacts: fallback.artifacts } : {}),
            };
          }
        }
      }
      return presented;
    }),
  );
  return rows.filter((r): r is V2DeploymentView => r !== null);
}

const jobEventValidator = v.object({
  repositoryId: v.number(),
  installationId: v.string(),
  commitSha: v.string(),
  runId: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  preview: v.optional(v.object({ branch: v.string(), slug: v.string() })),
  platforms: v.array(platformValidator),
  type: deploymentType,
  status: jobStatusValidator,
  url: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
});

export const reportJob = internalMutation({
  args: { event: jobEventValidator },
  returns: v.boolean(),
  handler: async (ctx, { event }) => {
    const app = await findV2AppByRepo(ctx, event.repositoryId);
    if (!app) return false;
    if (app.state.kind === "deleting") return true;
    const gh = appGithub(app);
    if (!gh) return false;
    if (gh.installationId !== event.installationId) {
      const accountGh = (await readAccount(ctx, app.userId))?.github;
      if (accountGh?.owner.toLowerCase() !== gh.owner.toLowerCase() || accountGh.installationId !== event.installationId) return true;
    }

    let previewId: Id<"v2Previews"> | undefined;
    let staleClosure = false;
    if (event.preview) {
      const { slug, branch } = event.preview;
      const closure = await ctx.db
        .query("v2PreviewClosures")
        .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
        .unique();
      if (closure && event.createdAt > closure.closedAt) {
        // Legitimate PR reopen or branch recreation: mark branch active again while keeping the
        // monotonic closedAt watermark so any still-in-flight pre-close run remains rejected.
        if (closure.reopenedAt === undefined || event.createdAt > closure.reopenedAt) {
          await ctx.db.patch("v2PreviewClosures", closure._id, { reopenedAt: event.createdAt });
        }
      } else if (closure) {
        staleClosure = true;
      }
      const existing =
        (await ctx.db
          .query("v2Previews")
          .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
          .first()) ??
        (await ctx.db
          .query("v2Previews")
          .withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id).eq("slug", slug))
          .unique());
      if (existing) {
        previewId = existing._id;
      } else if (staleClosure) {
        const origin = event.status === "success" ? convexSiteOrigin(event.url) : undefined;
        const prodOrigin = appConvex(app)?.siteUrl.toLowerCase();
        // Avoid creating ghost pending preview rows for pre-close non-publishing jobs; only create
        // a row if this stale build actually deployed a Convex preview URL that must be paused.
        if (!origin || origin.toLowerCase() === prodOrigin) {
          return true;
        }
        const created = await v2Preview.create(
          ctx,
          { appId: app._id, slug, branch, hostname: previewHostname(app.state.slug, slug) },
          { type: "CREATE" },
        );
        previewId = created.id;
      } else {
        const created = await v2Preview.create(
          ctx,
          { appId: app._id, slug, branch, hostname: previewHostname(app.state.slug, slug) },
          { type: "CREATE" },
        );
        previewId = created.id;
      }
    }

    const errMsg = event.errorMessage ?? "CI job failed.";
    const optUrl = event.url !== undefined ? { url: event.url } : {};

    for (const plat of event.platforms) {
      if (plat !== "web" && previewId !== undefined) continue;
      const row = await ctx.db
        .query("v2Deployments")
        .withIndex("by_commit", (q) =>
          q.eq("appId", app._id).eq("previewId", previewId).eq("commitSha", event.commitSha).eq("platform", plat).eq("type", event.type),
        )
        .unique();
      if (!row && plat !== "web" && !app.platforms.includes(plat)) continue;

      let depId: Id<"v2Deployments"> | undefined;
      let applied = false;
      if (!row) {
        const startEvent =
          event.status === "pending"
            ? ({ type: "START_PENDING", runId: event.runId, updatedAt: event.updatedAt } as const)
            : event.status === "building"
              ? ({ type: "START_BUILDING", runId: event.runId, updatedAt: event.updatedAt } as const)
              : event.status === "success"
                ? ({ type: "START_SUCCEEDED", runId: event.runId, updatedAt: event.updatedAt, ...optUrl } as const)
                : event.status === "error"
                  ? ({ type: "START_ERRORED", runId: event.runId, updatedAt: event.updatedAt, errorMessage: errMsg } as const)
                  : ({ type: "START_SKIPPED", runId: event.runId, updatedAt: event.updatedAt } as const);
        const created = await v2Deployment.create(
          ctx,
          { appId: app._id, ...(previewId ? { previewId } : {}), platform: plat, commitSha: event.commitSha, type: event.type },
          startEvent,
        );
        depId = created.id;
        applied = true;
      } else if (event.status !== "pending") {
        const jobEvent =
          event.status === "building"
            ? ({ type: "JOB_PROGRESS", runId: event.runId, createdAt: event.createdAt, updatedAt: event.updatedAt } as const)
            : event.status === "success"
              ? ({ type: "JOB_SUCCEEDED", runId: event.runId, createdAt: event.createdAt, updatedAt: event.updatedAt, ...optUrl } as const)
              : event.status === "error"
                ? ({ type: "JOB_ERRORED", runId: event.runId, createdAt: event.createdAt, updatedAt: event.updatedAt, errorMessage: errMsg } as const)
                : ({ type: "JOB_SKIPPED", runId: event.runId, createdAt: event.createdAt, updatedAt: event.updatedAt } as const);
        applied = (await v2Deployment.trySend(ctx, row._id, jobEvent)).status === "done";
        depId = row._id;
      }

      if (applied && plat === "web" && event.status === "success" && previewId && depId) {
        const origin = convexSiteOrigin(event.url);
        const prodOrigin = appConvex(app)?.siteUrl.toLowerCase();
        if (origin && origin.toLowerCase() !== prodOrigin) {
          const latestSuccessfulWeb = await latestSuccessfulNative(ctx, app._id, previewId, "web");
          if (latestSuccessfulWeb?._id === depId) {
            if (staleClosure) {
              // Stale pre-close build finished after PR close / branch delete: pause immediately instead of publishing.
              await v2Preview.trySend(ctx, previewId, { type: "ARCHIVE_STALE_PUBLISH", siteUrl: origin });
            } else {
              await v2Preview.trySend(ctx, previewId, { type: "PUBLISH", siteUrl: origin });
            }
          }
        }
      }
    }

    return true;
  },
});

export const list = platform.internalQuery({
  platforms: true,
  description: "View the latest deployments for a v2 app or preview.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), previewId: v.optional(v.id("v2Previews")) },
  returns: v.array(v2DeploymentView),
  handler: async (ctx, { userId, appId, previewId }) => {
    const app = await ctx.db.get("v2Apps", appId);
    if (!app) return [];
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write" && access.kind !== "read") return [];
    if (previewId && access.kind === "read") return [];
    let origin = appOrigin(app.state.slug);
    if (previewId) {
      const preview = await ctx.db.get("v2Previews", previewId);
      if (!preview || preview.appId !== appId) return [];
      origin = `https://${preview.hostname}`;
    }
    const deps = await latestV2Deployments(ctx, appId, previewId, app.platforms, {
      onlySuccess: access.kind === "read",
    });
    return deps.map((d) => brandDeployment(d, origin));
  },
});

export const resolveDownloadOwner = internalQuery({
  args: { fileId: v.string(), appId: v.string(), userId: v.union(v.id("users"), v.null()) },
  returns: v.union(
    v.object({ kind: v.literal("ok"), ownerId: v.id("users") }),
    v.object({ kind: v.literal("auth_required") }),
    v.null(),
  ),
  handler: async (ctx, { fileId, appId, userId }) => {
    const normalizedId = ctx.db.normalizeId("v2Apps", appId);
    if (!normalizedId) return null;
    const app = await ctx.db.get("v2Apps", normalizedId);
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind === "invite_gate" || (access.kind === "none" && !userId)) {
      return { kind: "auth_required" as const };
    }
    if (access.kind === "none") return null;

    const allowPreviews = access.kind === "owner" || access.kind === "write";
    for (const plat of ["ios", "android", "macos"] as const) {
      const prodRows = await ctx.db
        .query("v2Deployments")
        .withIndex("by_target_and_status", (q) =>
          q.eq("appId", app._id).eq("previewId", undefined).eq("platform", plat).eq("type", "native").eq("state.kind", "success"),
        )
        .order("desc")
        .take(20);
      if (prodRows.some((d) => d.state.kind === "success" && d.state.artifacts?.some((a) => a.fileId === fileId))) {
        return { kind: "ok" as const, ownerId: app.userId };
      }
    }
    if (allowPreviews) {
      // Descending order on by_commit (["appId", "previewId", ...]) visits non-undefined previewIds first,
      // so production rows never crowd out preview deployments.
      const previewRows = await ctx.db
        .query("v2Deployments")
        .withIndex("by_commit", (q) => q.eq("appId", app._id))
        .order("desc")
        .take(200);
      if (
        previewRows.some(
          (d) => d.previewId !== undefined && d.state.kind === "success" && d.state.artifacts?.some((a) => a.fileId === fileId),
        )
      ) {
        return { kind: "ok" as const, ownerId: app.userId };
      }
    }
    return null;
  },
});

const idRe = z.string().check(z.regex(/^[1-9]\d*$/));
const githubJob = z.object({
  issuer: z.literal(GITHUB_ACTIONS_ISSUER),
  event_name: z.enum(["push", "workflow_dispatch"]),
  ref: z.literal("refs/heads/main"),
  repository: z.string(),
  repository_id: idRe,
  run_id: idRe,
  workflow_ref: z.string(),
  sha: z.string(),
});
const primaryExt = { ios: "ipa", android: "apk", macos: "dmg" } as const;
const contentTypes: Record<string, string> = {
  apk: "application/vnd.android.package-archive",
  ipa: "application/octet-stream",
  dmg: "application/x-apple-diskimage",
  "sim.zip": "application/zip",
};

type UploadCtx = Parameters<typeof v2Deployment.send>[0] & Pick<MutationCtx, "auth" | "runMutation"> & { db: QueryCtx["db"] };

export async function generateV2UploadUrls(
  ctx: UploadCtx,
  args: { platform: "ios" | "android" | "macos"; includeBundle?: boolean; includeSimulator?: boolean },
) {
  const job = githubJob.safeParse(await ctx.auth.getUserIdentity()).data;
  ensure(job && job.workflow_ref === `${job.repository}/.github/workflows/pipeline.yml@${job.ref}`, "A production Pipeline job is required.");
  ensure(!args.includeBundle || args.platform === "android", "Only Android publishes a bundle.");
  ensure(!args.includeSimulator || args.platform === "ios", "Only iOS publishes a simulator archive.");
  const app = await findV2AppByRepo(ctx, Number(job.repository_id));
  if (!app) return null;
  const gh = appGithub(app);
  ensure(gh && String(gh.repositoryId) === job.repository_id, "Repository mismatch.");
  const build = await ctx.db
    .query("v2Deployments")
    .withIndex("by_commit", (q) =>
      q.eq("appId", app._id).eq("previewId", undefined).eq("commitSha", job.sha).eq("platform", args.platform).eq("type", "native"),
    )
    .unique();
  ensure(build?.state.kind === "building" && String(build.state.runId) === job.run_id, "No active native job for this platform.");
  ensure(!build.state.artifacts?.length, "Upload URLs already issued for this build.");
  const exts: Array<{ extension: string; name: string }> = [
    { extension: primaryExt[args.platform], name: artifactFilename(app.name, app.state.slug, primaryExt[args.platform]) },
  ];
  if (args.platform === "ios" && args.includeSimulator) {
    exts.push({ extension: "sim.zip", name: artifactFilename(app.name, app.state.slug, "sim.zip") });
  }
  const artifacts: Array<{ fileId: string; name: string }> = [];
  const results: Array<{ extension: string; contentType: string; disposition: string; url: string }> = [];
  for (const item of exts) {
    const disposition = contentDispositionAttachment(item.name);
    const { method, fileId, contentType, url } = await ctx.runMutation(components.files.lib.generateUploadUrl, {
      userId: app.userId,
      disposition,
      contentType: contentTypes[item.extension] ?? "application/octet-stream",
    });
    ensure(method === "PUT" && /^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\//.test(url), "Configure Backblaze B2 for native builds.");
    artifacts.push({ fileId, name: item.name });
    results.push({ extension: item.extension, contentType, disposition, url });
  }
  await v2Deployment.send(ctx, build._id, {
    type: "REGISTER_ARTIFACTS",
    runId: Number(job.run_id),
    artifacts,
  });
  return results;
}

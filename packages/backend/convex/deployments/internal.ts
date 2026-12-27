import { v, type Infer } from "convex/values";
import { z } from "zod/mini";
import { components } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { env, type MutationCtx, type QueryCtx } from "../_generated/server";
import { resolveAppAccess } from "../apps/access";
import { GITHUB_ACTIONS_ISSUER } from "../constants";
import { internalMutation, internalQuery, platform } from "../functions";
import { readAccount } from "../lib/account";
import { appConvex } from "../lib/convex";
import {
  appOrigin,
  artifactFilename,
  brandDeployment,
  contentDispositionAttachment,
  convexSiteOrigin,
  ensure,
  previewHostname,
} from "../lib/core";
import { appGithub } from "../lib/github";
import { deploymentMachine, previewMachine } from "../machines";
import { deploymentType, platform as platformValidator } from "../states";

const PLATFORMS = ["web", "ios", "android", "macos"] as const;
const jobStatusValidator = v.union(
  v.literal("pending"),
  v.literal("building"),
  v.literal("success"),
  v.literal("error"),
  v.literal("skipped"),
);

export const deploymentView = v.object({
  _id: v.id("deployments"),
  appId: v.id("apps"),
  previewId: v.optional(v.id("previews")),
  platform: platformValidator,
  commitSha: v.string(),
  type: deploymentType,
  status: jobStatusValidator,
  runId: v.number(),
  url: v.optional(v.string()),
  artifacts: v.optional(
    v.array(v.object({ fileId: v.string(), name: v.string(), url: v.string() })),
  ),
  errorMessage: v.optional(v.string()),
  updatedAt: v.number(),
  createdAt: v.number(),
});
export type DeploymentView = Infer<typeof deploymentView>;

const artifactUrl = (fileId: string, appId: Id<"apps">) =>
  `${env.CONVEX_SITE_URL}/download?file=${encodeURIComponent(fileId)}&app=${encodeURIComponent(String(appId))}`;

export function presentDeployment(d: Doc<"deployments">): DeploymentView {
  const { state, _id, _creationTime, appId, previewId, platform, commitSha, type } = d;
  const artifacts =
    state.kind === "success" && state.artifacts?.length
      ? state.artifacts.map((a) => ({
          fileId: a.fileId,
          name: a.name,
          url: artifactUrl(a.fileId, appId),
        }))
      : undefined;
  const url = state.kind === "success" ? (state.url ?? artifacts?.[0]?.url) : undefined;
  return {
    _id,
    appId,
    ...(previewId !== undefined && { previewId }),
    platform,
    commitSha,
    type,
    status: state.kind,
    runId: state.runId,
    ...(url !== undefined && { url }),
    ...(artifacts !== undefined && { artifacts }),
    ...(state.kind === "error" && { errorMessage: state.errorMessage }),
    updatedAt: state.updatedAt,
    createdAt: _creationTime,
  };
}

export const findAppByRepo = (ctx: Pick<QueryCtx, "db">, repositoryId: number) =>
  ctx.db
    .query("apps")
    .withIndex("by_githubRepositoryId", (q) => q.eq("state.github.repositoryId", repositoryId))
    .unique();

export async function authorizeWebhookApp(
  ctx: QueryCtx,
  repositoryId: number,
  installationId: string,
): Promise<
  | { status: "ok"; app: Doc<"apps">; gh: NonNullable<ReturnType<typeof appGithub>> }
  | { status: "missing" }
  | { status: "ignored" }
> {
  const app = await findAppByRepo(ctx, repositoryId);
  if (!app) return { status: "missing" };
  if (app.state.kind === "deleting") return { status: "ignored" };
  const gh = appGithub(app);
  if (!gh) return { status: "missing" };
  if (gh.installationId !== installationId) {
    const accountGh = (await readAccount(ctx, app.userId))?.github;
    if (
      accountGh?.owner.toLowerCase() !== gh.owner.toLowerCase() ||
      accountGh.installationId !== installationId
    )
      return { status: "ignored" };
  }
  return { status: "ok", app, gh };
}

const byTargetSuccess = (
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
  previewId: Id<"previews"> | undefined,
  plat: (typeof PLATFORMS)[number],
  type: "native" | "ota",
) =>
  ctx.db
    .query("deployments")
    .withIndex("by_target_and_status", (q) =>
      q
        .eq("appId", appId)
        .eq("previewId", previewId)
        .eq("platform", plat)
        .eq("type", type)
        .eq("state.kind", "success"),
    )
    .order("desc");

export async function latestDeployments(
  ctx: Pick<QueryCtx, "db">,
  appId: Id<"apps">,
  previewId?: Id<"previews">,
  platforms?: ReadonlyArray<Doc<"deployments">["platform"]>,
  opts?: { onlySuccess?: boolean },
): Promise<DeploymentView[]> {
  const targets = previewId
    ? (["web"] as const)
    : platforms
      ? PLATFORMS.filter((p) => p === "web" || platforms.includes(p))
      : PLATFORMS;
  const rows = await Promise.all(
    targets.map(async (plat) => {
      let latest: Doc<"deployments"> | null;
      if (opts?.onlySuccess) {
        const [nat, ota] = await Promise.all([
          byTargetSuccess(ctx, appId, previewId, plat, "native").first(),
          plat === "ios" || plat === "android"
            ? byTargetSuccess(ctx, appId, previewId, plat, "ota").first()
            : Promise.resolve(null),
        ]);
        latest = nat && ota ? (ota.state.runId > nat.state.runId ? ota : nat) : (nat ?? ota);
      } else {
        const [first, second] = await ctx.db
          .query("deployments")
          .withIndex("by_target", (q) =>
            q.eq("appId", appId).eq("previewId", previewId).eq("platform", plat),
          )
          .order("desc")
          .take(2);
        const sameRun = Boolean(
          first &&
          second &&
          second.commitSha === first.commitSha &&
          second.state.runId === first.state.runId,
        );
        latest =
          first &&
          second &&
          sameRun &&
          ((first.type === "native" && first.state.kind === "skipped" && second.type === "ota") ||
            (first.type === "ota" && second.type === "native" && second.state.kind === "success"))
            ? second
            : (first ?? null);
      }
      if (!latest) return null;
      const presented = presentDeployment(latest);
      if (latest.type === "ota" && !presented.url && (plat === "ios" || plat === "android")) {
        const native = (await byTargetSuccess(ctx, appId, previewId, plat, "native").take(10)).find(
          (d) => d.state.kind === "success" && Boolean(d.state.url || d.state.artifacts?.length),
        );
        if (native?.state.kind === "success") {
          const fb = presentDeployment(native);
          if (fb.url)
            return { ...presented, url: fb.url, ...(fb.artifacts && { artifacts: fb.artifacts }) };
        }
      }
      return presented;
    }),
  );
  return rows.filter((r): r is DeploymentView => r !== null);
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
    const auth = await authorizeWebhookApp(ctx, event.repositoryId, event.installationId);
    if (auth.status !== "ok") return auth.status === "ignored";
    const { app } = auth;
    let previewId: Id<"previews"> | undefined,
      staleClosure = false;
    if (event.preview) {
      const { slug, branch } = event.preview;
      const closure = await ctx.db
        .query("previewClosures")
        .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
        .unique();
      if (closure && event.createdAt > closure.closedAt) {
        if (closure.reopenedAt === undefined || event.createdAt > closure.reopenedAt)
          await ctx.db.patch("previewClosures", closure._id, { reopenedAt: event.createdAt });
      } else if (closure) staleClosure = true;
      const existing =
        (await ctx.db
          .query("previews")
          .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", branch))
          .first()) ??
        (await ctx.db
          .query("previews")
          .withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id).eq("slug", slug))
          .unique());
      if (existing) previewId = existing._id;
      else {
        if (staleClosure) {
          const origin = event.status === "success" ? convexSiteOrigin(event.url) : undefined;
          if (!origin || origin.toLowerCase() === appConvex(app)?.siteUrl.toLowerCase())
            return true;
        }
        previewId = (
          await previewMachine.create(
            ctx,
            { appId: app._id, slug, branch, hostname: previewHostname(app.state.slug, slug) },
            { type: "CREATE" },
          )
        ).id;
      }
    }

    const errMsg = event.errorMessage ?? "CI job failed.",
      optUrl = event.url !== undefined ? { url: event.url } : {},
      startBase = { runId: event.runId, updatedAt: event.updatedAt },
      jobBase = { ...startBase, createdAt: event.createdAt };
    for (const plat of event.platforms) {
      if (plat !== "web" && previewId !== undefined) continue;
      const row = await ctx.db
        .query("deployments")
        .withIndex("by_commit", (q) =>
          q
            .eq("appId", app._id)
            .eq("previewId", previewId)
            .eq("commitSha", event.commitSha)
            .eq("platform", plat)
            .eq("type", event.type),
        )
        .unique();
      if (!row && plat !== "web" && !app.platforms.includes(plat)) continue;
      let depId: Id<"deployments"> | undefined,
        applied = false;
      if (!row) {
        const startEvent =
          event.status === "pending"
            ? ({ type: "START_PENDING", ...startBase } as const)
            : event.status === "building"
              ? ({ type: "START_BUILDING", ...startBase } as const)
              : event.status === "success"
                ? ({ type: "START_SUCCEEDED", ...startBase, ...optUrl } as const)
                : event.status === "error"
                  ? ({ type: "START_ERRORED", ...startBase, errorMessage: errMsg } as const)
                  : ({ type: "START_SKIPPED", ...startBase } as const);
        depId = (
          await deploymentMachine.create(
            ctx,
            {
              appId: app._id,
              ...(previewId && { previewId }),
              platform: plat,
              commitSha: event.commitSha,
              type: event.type,
            },
            startEvent,
          )
        ).id;
        applied = true;
      } else if (event.status !== "pending") {
        const jobEvent =
          event.status === "building"
            ? ({ type: "JOB_PROGRESS", ...jobBase } as const)
            : event.status === "success"
              ? ({ type: "JOB_SUCCEEDED", ...jobBase, ...optUrl } as const)
              : event.status === "error"
                ? ({ type: "JOB_ERRORED", ...jobBase, errorMessage: errMsg } as const)
                : ({ type: "JOB_SKIPPED", ...jobBase } as const);
        applied = (await deploymentMachine.trySend(ctx, row._id, jobEvent)).status === "done";
        depId = row._id;
      }
      if (applied && plat === "web" && event.status === "success" && previewId && depId) {
        const origin = convexSiteOrigin(event.url),
          prodOrigin = appConvex(app)?.siteUrl.toLowerCase();
        if (
          origin &&
          origin.toLowerCase() !== prodOrigin &&
          (await byTargetSuccess(ctx, app._id, previewId, "web", "native").first())?._id === depId
        )
          await previewMachine.trySend(ctx, previewId, {
            type: staleClosure ? "ARCHIVE_STALE_PUBLISH" : "PUBLISH",
            siteUrl: origin,
          });
      }
    }
    return true;
  },
});

export const list = platform.internalQuery({
  platforms: true,
  description: "View the latest deployments for an app or preview.",
  args: { userId: v.id("users"), appId: v.id("apps"), previewId: v.optional(v.id("previews")) },
  returns: v.array(deploymentView),
  handler: async (ctx, { userId, appId, previewId }) => {
    const app = await ctx.db.get("apps", appId),
      access = app ? await resolveAppAccess(ctx, app, userId) : null;
    if (
      !app ||
      !access ||
      (access.kind !== "owner" && access.kind !== "write" && access.kind !== "read") ||
      (previewId && access.kind === "read")
    )
      return [];
    let origin = appOrigin(app.state.slug);
    if (previewId) {
      const preview = await ctx.db.get("previews", previewId);
      if (!preview || preview.appId !== appId) return [];
      origin = `https://${preview.hostname}`;
    }
    return (
      await latestDeployments(ctx, appId, previewId, app.platforms, {
        onlySuccess: access.kind === "read",
      })
    ).map((d) => brandDeployment(d, origin));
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
    const id = ctx.db.normalizeId("apps", appId),
      app = id ? await ctx.db.get("apps", id) : null;
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind === "invite_gate" || (access.kind === "none" && !userId))
      return { kind: "auth_required" as const };
    if (access.kind === "none") return null;
    const hasFile = (d: Doc<"deployments">) =>
      d.state.kind === "success" && Boolean(d.state.artifacts?.some((a) => a.fileId === fileId));
    for (const plat of ["ios", "android", "macos"] as const)
      if ((await byTargetSuccess(ctx, app._id, undefined, plat, "native").take(20)).some(hasFile))
        return { kind: "ok" as const, ownerId: app.userId };
    if (
      (access.kind === "owner" || access.kind === "write") &&
      (
        await ctx.db
          .query("deployments")
          .withIndex("by_commit", (q) => q.eq("appId", app._id))
          .order("desc")
          .take(200)
      ).some((d) => d.previewId !== undefined && hasFile(d))
    )
      return { kind: "ok" as const, ownerId: app.userId };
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
type UploadCtx = Parameters<typeof deploymentMachine.send>[0] &
  Pick<MutationCtx, "auth" | "runMutation"> & { db: QueryCtx["db"] };

export async function generateUploadUrls(
  ctx: UploadCtx,
  args: {
    platform: "ios" | "android" | "macos";
    includeBundle?: boolean;
    includeSimulator?: boolean;
  },
) {
  const job = githubJob.safeParse(await ctx.auth.getUserIdentity()).data;
  ensure(
    job && job.workflow_ref === `${job.repository}/.github/workflows/pipeline.yml@${job.ref}`,
    "A production Pipeline job is required.",
  );
  ensure(!args.includeBundle || args.platform === "android", "Only Android publishes a bundle.");
  ensure(
    !args.includeSimulator || args.platform === "ios",
    "Only iOS publishes a simulator archive.",
  );
  const app = await findAppByRepo(ctx, Number(job.repository_id));
  if (!app) return null;
  const gh = appGithub(app);
  ensure(gh && String(gh.repositoryId) === job.repository_id, "Repository mismatch.");
  const build = await ctx.db
    .query("deployments")
    .withIndex("by_commit", (q) =>
      q
        .eq("appId", app._id)
        .eq("previewId", undefined)
        .eq("commitSha", job.sha)
        .eq("platform", args.platform)
        .eq("type", "native"),
    )
    .unique();
  ensure(
    build?.state.kind === "building" && String(build.state.runId) === job.run_id,
    "No active native job for this platform.",
  );
  ensure(!build.state.artifacts?.length, "Upload URLs already issued for this build.");
  const exts = [
    {
      extension: primaryExt[args.platform],
      name: artifactFilename(app.name, app.state.slug, primaryExt[args.platform]),
    },
    ...(args.platform === "ios" && args.includeSimulator
      ? [{ extension: "sim.zip", name: artifactFilename(app.name, app.state.slug, "sim.zip") }]
      : []),
  ];
  const artifacts: Array<{ fileId: string; name: string }> = [],
    results: Array<{ extension: string; contentType: string; disposition: string; url: string }> =
      [];
  for (const item of exts) {
    const disposition = contentDispositionAttachment(item.name);
    const { method, fileId, contentType, url } = await ctx.runMutation(
      components.files.lib.generateUploadUrl,
      {
        userId: app.userId,
        disposition,
        contentType: contentTypes[item.extension] ?? "application/octet-stream",
      },
    );
    ensure(
      method === "PUT" && /^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\//.test(url),
      "Configure Backblaze B2 for native builds.",
    );
    artifacts.push({ fileId, name: item.name });
    results.push({ extension: item.extension, contentType, disposition, url });
  }
  await deploymentMachine.send(ctx, build._id, {
    type: "REGISTER_ARTIFACTS",
    runId: Number(job.run_id),
    artifacts,
  });
  return results;
}

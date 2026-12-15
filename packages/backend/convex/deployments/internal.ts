import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getConnections } from "../connections/internal";
import { convexSiteOrigin } from "../lib/domains";
import { findPreview, previewStatus } from "../previews/internal";
import schema from "../schema";

type Scope = Pick<Doc<"deployments">, "appId" | "previewId" | "commitSha">;
const platforms = ["web", "ios", "android", "macos"] as const;

export function findApp(ctx: QueryCtx, repositoryId: number) {
  return ctx.db
    .query("apps")
    .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", repositoryId))
    .unique();
}

function builds(ctx: QueryCtx, { appId, previewId, commitSha }: Scope) {
  return ctx.db
    .query("deployments")
    .withIndex("by_commit", (q) => q.eq("appId", appId).eq("previewId", previewId).eq("commitSha", commitSha))
    .take(6); // Web, three native platforms and two mobile updates.
}

const event = v.object({
  repositoryId: v.number(),
  installationId: v.string(),
  commitSha: v.string(),
  runCreatedAt: v.optional(v.number()),
  runId: v.optional(v.number()),
  preview: v.optional(schema.doc("previews").pick("branchId", "previewSlug")),
  updatedAt: v.number(),
  finished: v.boolean(),
  job: v.optional(
    v.object({
      platforms: v.array(schema.doc("deployments").fields.platform),
      createdAt: v.number(),
      ...schema.doc("deployments").pick("type", "status", "url", "errorMessage").fields,
    }),
  ),
});

export const report = internalMutation({
  args: { event, retry: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { event, retry = 0 }) => {
    const { repositoryId, installationId, commitSha, preview, job, updatedAt } = event;
    const app = await findApp(ctx, repositoryId);
    if (!app) return null;
    if (app.githubInstallationId !== installationId) {
      // Older apps and reinstalls can bind only to the verified owner of this repository.
      const current = (await getConnections(ctx, app.userId))?.github;
      if (current?.owner !== app.githubOwner || current.installationId !== installationId) return null;
      await ctx.db.patch("apps", app._id, { githubInstallationId: installationId });
    }

    const appId = app._id;
    let previewId: Id<"previews"> | undefined;
    if (preview) {
      previewId = job
        ? (await findPreview(ctx, appId, preview.previewSlug))?._id
        : await ctx.runMutation(internal.previews.internal.create, { appId, ...preview });
    }
    const scope = { appId, previewId, commitSha };
    const environment = preview ? "preview" : "production";
    const rows = preview && !previewId ? [] : await builds(ctx, scope);
    // The web row identifies the verified run. A force-push can return to a
    // previous SHA, while a job retry stays on the same run.
    const web = rows.find((row) => row.platform === "web");
    const previousId = web?.runId;
    if (previousId !== undefined && event.runId !== undefined && event.runId < previousId) return null;
    const differentRun = previousId !== undefined && event.runId !== undefined && event.runId !== previousId;
    if (!web || differentRun) {
      if (job) {
        // Only a verified workflow_run can open a deployment. Delivery order is not guaranteed.
        const delay = [1000, 5000, 30000][retry];
        if (delay)
          await ctx.scheduler.runAfter(delay, internal.deployments.internal.report, {
            event,
            retry: retry + 1,
          });
        return null;
      }
      for (const platform of platforms) {
        if (platform !== "web" && (preview || !app.platforms.includes(platform))) continue;
        const row = rows.find((d) => d.platform === platform && d.type === "native");
        const build = {
          ...scope,
          runCreatedAt: event.runCreatedAt,
          runId: event.runId,
          environment,
          platform,
          type: "native",
          status: event.finished ? "skipped" : "pending",
          updatedAt,
        } as const;
        if (row) await ctx.db.replace("deployments", row._id, build);
        else await ctx.db.insert("deployments", build);
      }
    } else if (job) {
      const { platforms: targets, createdAt, ...result } = job;
      for (const platform of targets) {
        const row = rows.find((d) => d.platform === platform && d.type === job.type);
        if (!row) {
          // OTA rows are created by job events, after the run opened its native rows.
          const { runCreatedAt, runId } = web;
          await ctx.db.insert("deployments", {
            ...scope,
            runCreatedAt,
            runId,
            environment,
            platform,
            ...result,
            updatedAt,
          });
          continue;
        }
        // A new job for the same commit can reopen a finished deployment.
        const newJob = row.runId !== web.runId || createdAt > row.updatedAt;
        const terminal = job.status !== "pending" && job.status !== "building";
        // A real result can arrive after workflow completion inferred a skip.
        const lateResult = row.status === "skipped" && terminal && job.status !== "skipped";
        if (!newJob && !lateResult) {
          if (updatedAt < row.updatedAt || row.status === job.status) continue;
          if (row.status !== "pending" && !(row.status === "building" && terminal)) continue;
        }
        const artifacts = newJob || (terminal && job.status !== "success") ? undefined : row.artifacts;
        await ctx.db.patch("deployments", row._id, {
          runId: web.runId,
          runCreatedAt: web.runCreatedAt,
          status: job.status,
          updatedAt,
          errorMessage: job.errorMessage,
          artifacts,
          url: job.status === "success" ? (artifacts?.[0]?.url ?? job.url) : undefined,
        });
        if (!previewId && platform === "web" && job.status === "success" && !app.convexSiteUrl) {
          const origin = convexSiteOrigin(job.url);
          if (origin) await ctx.db.patch("apps", app._id, { convexSiteUrl: origin });
        }
      }
    }

    // GitHub can skip an entire matrix without sending a job event for each blocked platform.
    if (event.finished && !differentRun) {
      for (const row of rows) {
        if (
          row.status === "pending" &&
          row.updatedAt <= updatedAt &&
          !job?.platforms.includes(row.platform)
        ) {
          await ctx.db.patch("deployments", row._id, { status: "skipped", updatedAt });
        }
      }
    }
    if (previewId) {
      // A delayed delivery can update an older commit. Use the same ordering as the preview query.
      const current = await ctx.db.get("previews", previewId);
      if (current) {
        const status = previewStatus(current, await latestTarget(ctx, appId, previewId, "web"));
        if (current.status !== status) await ctx.db.patch("previews", previewId, { status });
      }
    }
    return null;
  },
});

async function latestTarget(
  ctx: QueryCtx,
  appId: Id<"apps">,
  previewId: Id<"previews"> | undefined,
  platform: (typeof platforms)[number],
) {
  const rows = await ctx.db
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
  const [first, second] = rows;
  // On OTA-only runs, workflow completion marks unused native rows as skipped after OTA succeeded.
  if (
    first?.type === "native" &&
    first.status === "skipped" &&
    second?.type === "ota" &&
    second.commitSha === first.commitSha &&
    second.runId === first.runId
  ) {
    return second;
  }
  // When a run actually built a native binary, never let a post-native OTA manifest
  // publish override the succeeded native deployment for the same run and commit.
  if (
    first?.type === "ota" &&
    second?.type === "native" &&
    second.runId !== undefined &&
    second.runId === first.runId &&
    second.commitSha === first.commitSha &&
    second.status === "success"
  ) {
    return second;
  }
  return first ?? null;
}

export async function latestSuccessfulWebUrl(
  ctx: QueryCtx,
  appId: Id<"apps">,
  previewId?: Id<"previews">,
) {
  const row = await ctx.db
    .query("deployments")
    .withIndex("by_target_and_type_and_status", (q) =>
      q
        .eq("appId", appId)
        .eq("environment", previewId ? "preview" : "production")
        .eq("previewId", previewId)
        .eq("platform", "web")
        .eq("type", "native")
        .eq("status", "success"),
    )
    .order("desc")
    .first();
  return row?.url;
}

export async function latestDeployments(ctx: QueryCtx, appId: Id<"apps">, previewId?: Id<"previews">) {
  const rows = await Promise.all(
    platforms.map(async (platform) => {
      const latest = await latestTarget(ctx, appId, previewId, platform);
      if (!latest) return null;

      // OTA bundles need an installed app. Resolve the installable build at read time
      // so a late native result is picked up without writing a stale URL to the OTA row.
      if (latest.type === "ota" && !latest.url && (platform === "ios" || platform === "android")) {
        const native = await ctx.db
          .query("deployments")
          .withIndex("by_target_and_type_and_status", (q) =>
            q
              .eq("appId", appId)
              .eq("environment", latest.environment)
              .eq("previewId", previewId)
              .eq("platform", platform)
              .eq("type", "native")
              .eq("status", "success"),
          )
          .order("desc")
          .first();
        if (native?.url) return { ...latest, url: native.url, artifacts: native.artifacts };
      }

      // Keep reservations private until the upload job succeeds.
      if (latest.status === "success" || !latest.artifacts) return latest;
      const { artifacts: _reserved, ...build } = latest;
      return build;
    }),
  );
  return rows.filter((row) => row !== null);
}

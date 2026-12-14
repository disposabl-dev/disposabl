import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getConnections } from "../connections/internal";
import { findPreview } from "../previews/internal";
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
    .withIndex("by_commit", (q) =>
      q.eq("appId", appId).eq("previewId", previewId).eq("commitSha", commitSha),
    )
    .take(6); // Web, three native platforms and two mobile updates.
}

const event = v.object({
  repositoryId: v.number(),
  installationId: v.string(),
  commitSha: v.string(),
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
    if (!app || (await getConnections(ctx, app.userId))?.github?.installationId !== installationId)
      return null;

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
    if (!rows.length) {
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
        await ctx.db.insert("deployments", {
          ...scope,
          environment,
          platform,
          type: "native",
          status: event.finished ? "skipped" : "pending",
          updatedAt,
        });
      }
      return null;
    }

    if (job) {
      const { platforms: targets, createdAt, ...result } = job;
      for (const platform of targets) {
        const row = rows.find((d) => d.platform === platform && d.type === job.type);
        if (!row) {
          await ctx.db.insert("deployments", { ...scope, environment, platform, ...result, updatedAt });
          continue;
        }
        // A new job for the same commit can reopen a finished deployment.
        const newJob = createdAt > row.updatedAt;
        const terminal = job.status !== "pending" && job.status !== "building";
        // A real result can arrive after workflow completion inferred a skip.
        const lateResult = row.status === "skipped" && terminal && job.status !== "skipped";
        if (!newJob && !lateResult) {
          if (updatedAt < row.updatedAt || row.status === job.status) continue;
          if (row.status !== "pending" && !(row.status === "building" && terminal)) continue;
        }
        const artifacts = newJob || (terminal && job.status !== "success") ? undefined : row.artifacts;
        await ctx.db.patch("deployments", row._id, {
          status: job.status,
          updatedAt,
          errorMessage: job.errorMessage,
          artifacts,
          url: job.status === "success" ? (artifacts?.[0]?.url ?? job.url) : undefined,
        });
      }
    }

    // GitHub can skip an entire matrix without sending a job event for each blocked platform.
    if (event.finished) {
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
    return null;
  },
});

export async function latestDeployments(ctx: QueryCtx, appId: Id<"apps">, previewId?: Id<"previews">) {
  const environment = previewId ? "preview" : "production";
  const rows = await Promise.all(
    platforms.map(async (platform) => {
      const latest = await ctx.db
        .query("deployments")
        .withIndex("by_target", (q) =>
          q
            .eq("appId", appId)
            .eq("environment", environment)
            .eq("previewId", previewId)
            .eq("platform", platform),
        )
        .order("desc")
        .first();
      if (!latest) return null;

      // OTA bundles need an installed app. Resolve the installable build at read time
      // so a late native result is picked up without writing a stale URL to the OTA row.
      if (latest.type === "ota" && !latest.url && (platform === "ios" || platform === "android")) {
        const native = await ctx.db
          .query("deployments")
          .withIndex("by_target_and_type_and_status", (q) =>
            q
              .eq("appId", appId)
              .eq("environment", environment)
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

import type { WithoutSystemFields } from "convex/server";
import { v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalMutation, type MutationCtx, type QueryCtx } from "../_generated/server";
import { getConnections } from "../connections/internal";
import schema, { deploymentTypes } from "../schema";

const source = {
  repositoryId: v.number(),
  installationId: v.string(),
  runId: v.number(),
  attempt: v.number(),
  commitSha: v.string(),
};
const runEvent = v.object({
  ...source,
  preview: v.optional(schema.doc("previews").pick("branchId", "previewSlug")),
  requestedAt: v.number(),
  completedAt: v.optional(v.number()),
});
const jobEvent = v.object({
  ...source,
  jobId: v.number(),
  platforms: v.array(schema.doc("deployments").fields.platform),
  ...deploymentTypes.fields,
  ...schema
    .doc("deployments")
    .pick("status", "queuedAt", "startedAt", "completedAt", "url", "errorMessage").fields,
});

type Run = Infer<typeof runEvent>;
type Job = Infer<typeof jobEvent>;
type Target = Pick<Doc<"deployments">, "platform" | "type">;

export function findDeployment(ctx: QueryCtx, githubRunKey: string, { platform, type }: Target) {
  return ctx.db
    .query("deployments")
    .withIndex("by_githubRunKey_and_platform_and_type", (q) =>
      q.eq("githubRunKey", githubRunKey).eq("platform", platform).eq("type", type),
    )
    .unique();
}

async function context(ctx: MutationCtx, event: Run | Job) {
  const { repositoryId, installationId, runId, attempt, commitSha } = event;
  const app = await ctx.db
    .query("apps")
    .withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", repositoryId))
    .unique();
  if (!app) return null;
  const connection = await getConnections(ctx, app.userId);
  if (connection?.github?.installationId !== installationId) return null;

  const githubRunKey = `${repositoryId}:${runId}:${attempt}`;
  const run = await ctx.db
    .query("workflowRuns")
    .withIndex("by_githubRunKey", (q) => q.eq("githubRunKey", githubRunKey))
    .unique();
  if (run && (run.appId !== app._id || run.commitSha !== commitSha)) return null;
  return { app, run, githubRunKey };
}

async function skipPending(ctx: MutationCtx, githubRunKey: string, completedAt: number) {
  // A blocked matrix may never emit platform jobs. An active job can still deliver its result late.
  const builds = await ctx.db
    .query("deployments")
    .withIndex("by_githubRunKey_and_platform_and_type", (q) => q.eq("githubRunKey", githubRunKey))
    .take(6); // Four native targets and two mobile OTA releases.
  for (const build of builds) {
    if (build.status === "pending") {
      await ctx.db.patch("deployments", build._id, {
        status: "skipped",
        completedAt,
        updatedAt: Date.now(),
      });
    }
  }
}

function create(ctx: MutationCtx, run: WithoutSystemFields<Doc<"workflowRuns">>, target: Target) {
  const { appId, previewId, githubRunKey, commitSha, requestedAt } = run;
  return ctx.db.insert("deployments", {
    appId,
    previewId,
    githubRunKey,
    commitSha,
    requestedAt,
    ...target,
    environment: previewId ? "preview" : "production",
    status: "pending",
    updatedAt: Date.now(),
  });
}

export const reportRun = internalMutation({
  args: { event: runEvent },
  returns: v.null(),
  handler: async (ctx, { event }) => {
    const source = await context(ctx, event);
    if (!source || source.run?.completedAt) return null;
    const { app, githubRunKey } = source;
    let runId = source.run?._id;
    if (!runId) {
      const previewId: Id<"previews"> | undefined =
        event.preview &&
        (await ctx.runMutation(internal.previews.internal.create, { appId: app._id, ...event.preview }));
      const run = {
        githubRunKey,
        appId: app._id,
        previewId,
        commitSha: event.commitSha,
        requestedAt: event.requestedAt,
      };
      runId = await ctx.db.insert("workflowRuns", run);
      // A rerun can include just one failed job. Let those jobs declare their own targets.
      if (event.attempt === 1) {
        await create(ctx, run, { platform: "web", type: "native" });
        if (!previewId) {
          for (const platform of new Set(app.platforms)) {
            if (platform === "ios" || platform === "android" || platform === "macos") {
              await create(ctx, run, { platform, type: "native" });
            }
          }
        }
      }
    }

    if (event.completedAt !== undefined) {
      const completedAt = event.completedAt;
      await ctx.db.patch("workflowRuns", runId, { completedAt });
      await skipPending(ctx, githubRunKey, completedAt);
    }
    return null;
  },
});

export const reportJob = internalMutation({
  args: { event: jobEvent, retry: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, { event, retry = 0 }) => {
    const source = await context(ctx, event);
    if (!source) return null;
    const { run, githubRunKey } = source;
    if (!run) {
      // Job deliveries can beat the run event containing the workflow path and PR number.
      const delay = [1000, 5000, 30000][retry];
      if (delay)
        await ctx.scheduler.runAfter(delay, internal.deployments.internal.reportJob, {
          event,
          retry: retry + 1,
        });
      return null;
    }
    const { platforms, type, status, queuedAt, startedAt, completedAt, jobId, errorMessage, url } =
      event;
    if (run.completedAt && !completedAt) return null;
    for (const platform of platforms) {
      if (run.previewId && platform !== "web") continue;
      const row = await findDeployment(ctx, githubRunKey, { platform, type });
      if (row?.githubJobId && row.githubJobId !== jobId) continue;
      if (row?.status === status && row.githubJobId && row.completedAt === completedAt) continue;
      if (!completedAt && (row?.completedAt || row?.status === "building")) continue;
      const id = row?._id ?? (await create(ctx, run, { platform, type }));
      await ctx.db.patch("deployments", id, {
        githubJobId: jobId,
        status,
        queuedAt,
        startedAt,
        completedAt,
        ...(completedAt && status !== "success" && { artifacts: undefined }),
        url: status === "success" ? (row?.artifacts?.[0]?.url ?? url) : undefined,
        errorMessage,
        updatedAt: Date.now(),
      });
      if (platform === "web" && !run.previewId && completedAt && status !== "success") {
        await skipPending(ctx, githubRunKey, completedAt);
      }
    }
    return null;
  },
});

const platforms = ["web", "ios", "android", "macos"] as const;

export async function latestDeployments(ctx: QueryCtx, appId: Id<"apps">, previewId?: Id<"previews">) {
  const environment = previewId ? "preview" : "production";
  const rows = await Promise.all(
    platforms.map(async (platform) => {
      const latest = await ctx.db
        .query("deployments")
        .withIndex("by_target_and_requestedAt", (q) =>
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

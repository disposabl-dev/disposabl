import { v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { internalMutation, type QueryCtx } from "../_generated/server";
import { getConnections } from "../connections/internal";
import { convexSiteOrigin } from "../lib/core";
import { findPreview, previewStatus } from "../previews/internal";
import schema from "../schema";

const PLATFORMS = ["web", "ios", "android", "macos"] as const;
export const findApp = (ctx: QueryCtx, repositoryId: number) => ctx.db.query("apps").withIndex("by_githubRepositoryId", (q) => q.eq("githubRepositoryId", repositoryId)).unique();
const eventValidator = v.object({
  repositoryId: v.number(), installationId: v.string(), commitSha: v.string(), runCreatedAt: v.optional(v.number()), runId: v.optional(v.number()),
  preview: v.optional(schema.doc("previews").pick("branchId", "previewSlug")), updatedAt: v.number(), finished: v.boolean(),
  job: v.optional(v.object({ platforms: v.array(schema.doc("deployments").fields.platform), createdAt: v.number(), ...schema.doc("deployments").pick("type", "status", "url", "errorMessage").fields })),
});
const latestSuccessfulNative = (ctx: QueryCtx, appId: Id<"apps">, env: "preview" | "production", previewId: Id<"previews"> | undefined, platform: (typeof PLATFORMS)[number]) =>
  ctx.db.query("deployments").withIndex("by_target_and_type_and_status", (q) => q.eq("appId", appId).eq("environment", env).eq("previewId", previewId).eq("platform", platform).eq("type", "native").eq("status", "success")).order("desc").first();

async function latestTarget(ctx: QueryCtx, appId: Id<"apps">, previewId: Id<"previews"> | undefined, platform: (typeof PLATFORMS)[number]) {
  const [first, second] = await ctx.db.query("deployments").withIndex("by_target", (q) => q.eq("appId", appId).eq("environment", previewId ? "preview" : "production").eq("previewId", previewId).eq("platform", platform)).order("desc").take(2);
  if (first?.type === "native" && first.status === "skipped" && second?.type === "ota" && second.commitSha === first.commitSha && second.runId === first.runId) return second;
  if (first?.type === "ota" && second?.type === "native" && second.runId !== undefined && second.runId === first.runId && second.commitSha === first.commitSha && second.status === "success") return second;
  return first ?? null;
}

export const latestSuccessfulWebUrl = async (ctx: QueryCtx, appId: Id<"apps">, previewId?: Id<"previews">) => (await latestSuccessfulNative(ctx, appId, previewId ? "preview" : "production", previewId, "web"))?.url;
export async function latestDeployments(ctx: QueryCtx, appId: Id<"apps">, previewId?: Id<"previews">) {
  const rows = await Promise.all(PLATFORMS.map(async (platform) => {
    const latest = await latestTarget(ctx, appId, previewId, platform);
    if (!latest) return null;
    if (latest.type === "ota" && !latest.url && (platform === "ios" || platform === "android")) {
      const native = await latestSuccessfulNative(ctx, appId, latest.environment, previewId, platform);
      if (native?.url) return { ...latest, url: native.url, artifacts: native.artifacts };
    }
    if (latest.status === "success" || !latest.artifacts) return latest;
    const { artifacts: _reserved, ...build } = latest;
    return build;
  }));
  return rows.filter((r) => r !== null);
}

export const report = internalMutation({
  args: { event: eventValidator, retry: v.optional(v.number()) }, returns: v.null(),
  handler: async (ctx, { event, retry = 0 }) => {
    const app = await findApp(ctx, event.repositoryId);
    if (!app) return null;
    if (app.githubInstallationId !== event.installationId) {
      const gh = (await getConnections(ctx, app.userId))?.github;
      if (gh?.owner !== app.githubOwner || gh.installationId !== event.installationId) return null;
      await ctx.db.patch("apps", app._id, { githubInstallationId: event.installationId });
    }
    const previewId = event.preview ? (event.job ? (await findPreview(ctx, app._id, event.preview.previewSlug))?._id : await ctx.runMutation(internal.previews.internal.create, { appId: app._id, ...event.preview })) : undefined;
    const scope = { appId: app._id, previewId, commitSha: event.commitSha }, environment = event.preview ? ("preview" as const) : ("production" as const);
    const rows = event.preview && !previewId ? [] : await ctx.db.query("deployments").withIndex("by_commit", (q) => q.eq("appId", app._id).eq("previewId", previewId).eq("commitSha", event.commitSha)).take(6);
    const web = rows.find((r) => r.platform === "web");
    if (web?.runId !== undefined && event.runId !== undefined && event.runId < web.runId) return null;
    const differentRun = web?.runId !== undefined && event.runId !== undefined && event.runId !== web.runId;
    if (!web || differentRun) {
      if (event.job) { const delay = [1000, 5000, 30000][retry]; if (delay) await ctx.scheduler.runAfter(delay, internal.deployments.internal.report, { event, retry: retry + 1 }); return null; }
      for (const platform of PLATFORMS) {
        if (platform !== "web" && (event.preview || !app.platforms.includes(platform))) continue;
        const row = rows.find((d) => d.platform === platform && d.type === "native");
        const doc = { ...scope, runCreatedAt: event.runCreatedAt, runId: event.runId, environment, platform, type: "native" as const, status: event.finished ? ("skipped" as const) : ("pending" as const), updatedAt: event.updatedAt };
        if (row) await ctx.db.replace("deployments", row._id, doc); else await ctx.db.insert("deployments", doc);
      }
    } else if (event.job) {
      const { platforms: targets, createdAt, ...res } = event.job;
      for (const platform of targets) {
        const row = rows.find((d) => d.platform === platform && d.type === res.type);
        if (!row) { await ctx.db.insert("deployments", { ...scope, runCreatedAt: web.runCreatedAt, runId: web.runId, environment, platform, ...res, updatedAt: event.updatedAt }); continue; }
        const newJob = row.runId !== web.runId || createdAt > row.updatedAt, terminal = res.status !== "pending" && res.status !== "building", lateResult = row.status === "skipped" && terminal && res.status !== "skipped";
        if (!newJob && !lateResult && (event.updatedAt < row.updatedAt || row.status === res.status || (row.status !== "pending" && !(row.status === "building" && terminal)))) continue;
        const artifacts = newJob || (terminal && res.status !== "success") ? undefined : row.artifacts;
        await ctx.db.patch("deployments", row._id, { runId: web.runId, runCreatedAt: web.runCreatedAt, status: res.status, updatedAt: event.updatedAt, errorMessage: res.errorMessage, artifacts, url: res.status === "success" ? (artifacts?.[0]?.url ?? res.url) : undefined });
        if (!previewId && platform === "web" && res.status === "success" && !app.convexSiteUrl) { const origin = convexSiteOrigin(res.url); if (origin) await ctx.db.patch("apps", app._id, { convexSiteUrl: origin }); }
      }
    }
    if (event.finished && !differentRun) for (const r of rows) if (r.status === "pending" && r.updatedAt <= event.updatedAt && !event.job?.platforms.includes(r.platform)) await ctx.db.patch("deployments", r._id, { status: "skipped", updatedAt: event.updatedAt });
    if (previewId) { const cur = await ctx.db.get("previews", previewId); if (cur) { const status = previewStatus(cur, await latestTarget(ctx, app._id, previewId, "web")); if (cur.status !== status) await ctx.db.patch("previews", previewId, { status }); } }
    return null;
  },
});

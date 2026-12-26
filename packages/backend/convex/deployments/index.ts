import { v } from "convex/values";
import { z } from "zod/mini";
import { components } from "../_generated/api";
import { env } from "../_generated/server";
import { GITHUB_ACTIONS_ISSUER } from "../constants";
import { mutation } from "../functions";
import { artifactFilename, contentDispositionAttachment, ensure } from "../lib/core";
import { deployment } from "../machines";
import { generateV2UploadUrls } from "../v2/deployments/internal";
import { findApp } from "./internal";

const id = z.string().check(z.regex(/^[1-9]\d*$/));
const githubJob = z.object({
  issuer: z.literal(GITHUB_ACTIONS_ISSUER),
  event_name: z.enum(["push", "workflow_dispatch"]),
  ref: z.literal("refs/heads/main"),
  repository: z.string(),
  repository_id: id,
  run_id: id,
  workflow_ref: z.string(),
  sha: z.string(),
});
const primary = { ios: "ipa", android: "apk", macos: "dmg" } as const;
const contentTypes: Record<string, string> = {
  apk: "application/vnd.android.package-archive",
  ipa: "application/octet-stream",
  dmg: "application/x-apple-diskimage",
  "sim.zip": "application/zip",
};

export const generateUploadUrls = mutation({
  args: {
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("macos")),
    includeBundle: v.optional(v.boolean()),
    includeSimulator: v.optional(v.boolean()),
  },
  returns: v.array(v.object({ extension: v.string(), contentType: v.string(), disposition: v.string(), url: v.string() })),
  handler: async (ctx, { platform, includeBundle, includeSimulator }) => {
    const v2Result = await generateV2UploadUrls(ctx, { platform, includeBundle, includeSimulator });
    if (v2Result) return v2Result;
    const job = githubJob.safeParse(await ctx.auth.getUserIdentity()).data;
    ensure(job && job.workflow_ref === `${job.repository}/.github/workflows/pipeline.yml@${job.ref}`, "A production Pipeline job is required.");
    ensure(!includeBundle || platform === "android", "Only Android publishes a bundle.");
    ensure(!includeSimulator || platform === "ios", "Only iOS publishes a simulator archive.");
    const app = await findApp(ctx, Number(job.repository_id));
    ensure(app && String(app.githubRepositoryId) === job.repository_id, "Repository mismatch.");
    const build = await ctx.db
      .query("deployments")
      .withIndex("by_commit", (q) => q.eq("appId", app._id).eq("previewId", undefined).eq("commitSha", job.sha).eq("platform", platform).eq("type", "native"))
      .unique();
    ensure(build?.environment === "production" && build.state.kind === "building" && String(build.state.runId) === job.run_id, "No active native job for this platform.");
    ensure(build.state.artifacts.length === 0, "Upload URLs already issued for this build.");
    const exts: Array<{ extension: string; name: string }> = [
      { extension: primary[platform], name: artifactFilename(app.name, app.slug, primary[platform]) },
    ];
    if (platform === "ios" && includeSimulator) {
      exts.push({ extension: "sim.zip", name: artifactFilename(app.name, app.slug, "sim.zip") });
    }
    const artifacts: Array<{ fileId: string; name: string; url: string }> = [];
    const results: Array<{ extension: string; contentType: string; disposition: string; url: string }> = [];
    for (const item of exts) {
      const disposition = contentDispositionAttachment(item.name);
      const { method, fileId, contentType, url } = await ctx.runMutation(components.files.lib.generateUploadUrl, {
        userId: app.userId,
        disposition,
        contentType: contentTypes[item.extension] ?? "application/octet-stream",
      });
      ensure(method === "PUT" && /^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\//.test(url), "Configure Backblaze B2 for native builds.");
      artifacts.push({ fileId, name: item.name, url: `${env.CONVEX_SITE_URL}/download?file=${fileId}` });
      results.push({ extension: item.extension, contentType, disposition, url });
    }
    await deployment.send(ctx, build._id, {
      type: "REGISTER_ARTIFACTS",
      runId: Number(job.run_id),
      artifacts,
    });
    return results;
  },
});

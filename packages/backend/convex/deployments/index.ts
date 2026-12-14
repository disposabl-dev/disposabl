import { v } from "convex/values";
import { z } from "zod/mini";
import { components } from "../_generated/api";
import { env, mutation } from "../_generated/server";
import { GITHUB_ACTIONS_ISSUER } from "../constants";
import { ensure } from "../lib/errors";
import { findApp } from "./internal";

const id = z.string().check(z.regex(/^[1-9]\d*$/));
const githubJob = z.object({
  issuer: z.literal(GITHUB_ACTIONS_ISSUER),
  event_name: z.literal("push"),
  ref: z.literal("refs/heads/main"),
  repository: z.string(),
  repository_id: id,
  run_id: id,
  workflow_ref: z.string(),
  sha: z.string(),
});
const primary = { ios: "ipa", android: "apk", macos: "dmg" } as const;
const contentTypes = {
  apk: "application/vnd.android.package-archive",
  aab: "application/octet-stream",
  ipa: "application/octet-stream",
  dmg: "application/x-apple-diskimage",
};

export const generateUploadUrls = mutation({
  args: {
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("macos")),
    includeBundle: v.boolean(),
  },
  returns: v.array(
    v.object({
      extension: v.string(),
      contentType: v.string(),
      disposition: v.string(),
      url: v.string(),
    }),
  ),
  handler: async (ctx, { platform, includeBundle }) => {
    // Convex verifies the GitHub signature, expiry and this deployment's audience.
    const job = githubJob.safeParse(await ctx.auth.getUserIdentity()).data;
    ensure(
      job && job.workflow_ref === `${job.repository}/.github/workflows/pipeline.yml@${job.ref}`,
      "A production Pipeline job is required.",
    );
    ensure(!includeBundle || platform === "android", "Only Android publishes a bundle.");

    const app = await findApp(ctx, Number(job.repository_id));
    ensure(app && String(app.githubRepositoryId) === job.repository_id, "Repository mismatch.");
    const build = await ctx.db
      .query("deployments")
      .withIndex("by_commit", (q) =>
        q
          .eq("appId", app._id)
          .eq("previewId", undefined)
          .eq("commitSha", job.sha)
          .eq("platform", platform)
          .eq("type", "native"),
      )
      .unique();
    ensure(
      build?.environment === "production" &&
        build.status === "building" &&
        (build.runId === undefined || String(build.runId) === job.run_id),
      "No active native job for this platform.",
    );
    ensure(!build.artifacts, "Upload URLs already issued for this build.");

    const extensions: (keyof typeof contentTypes)[] = [primary[platform]];
    if (includeBundle) extensions.push("aab");
    const artifacts = [];
    const uploads = [];
    for (const extension of extensions) {
      const name = `${app.slug}.${extension}`;
      const disposition = `attachment; filename="${name}"`;
      const { method, fileId, contentType, url } = await ctx.runMutation(
        components.files.lib.generateUploadUrl,
        {
          userId: app.userId,
          disposition,
          contentType: contentTypes[extension],
        },
      );
      // The general files API can fall back to other storage. Native builds require B2.
      ensure(
        method === "PUT" && /^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com\//.test(url),
        "Configure Backblaze B2 for native builds.",
      );
      artifacts.push({ fileId, name, url: `${env.CONVEX_SITE_URL}/download?file=${fileId}` });
      uploads.push({ extension, contentType, disposition, url });
    }
    await ctx.db.patch("deployments", build._id, { artifacts });
    return uploads;
  },
});

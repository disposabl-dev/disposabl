import { v } from "convex/values";
import { appOrigin, appSlugPattern, branchPreviewOrigin, convexSitePattern, hostnameLabel, previewOrigin } from "../../../disposabl-kit/server/domains";
import type { Doc } from "../_generated/dataModel";
import { query } from "../_generated/server";
import { findAppBySlug } from "../apps/internal";
import { findPullRequestPreview } from "../previews/internal";

function previewTarget(preview: Doc<"previews"> | null) {
  const url = preview?.platforms.web?.url ?? preview?.platforms.api?.url ?? preview?.platforms.mcp?.url;
  if (!url) return null;
  const origin = new URL(url).origin;
  return convexSitePattern.test(origin) ? { origin } : null;
}

export const resolve = query({
  args: { hostname: v.string() },
  returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (!label) return null;
    if (appSlugPattern.test(label)) {
      const app = await findAppBySlug(ctx, label);
      if (app) return app.convexSiteUrl && convexSitePattern.test(app.convexSiteUrl) ? { origin: app.convexSiteUrl } : null;
    }

    const qualified = /^[a-z0-9-]+--([1-9]\d*)--([1-9]\d*)$/.exec(label);
    if (qualified) {
      const repositoryId = Number(qualified[1]);
      const pullRequest = Number(qualified[2]);
      if (!Number.isSafeInteger(repositoryId) || !Number.isSafeInteger(pullRequest)) return null;
      const app = await ctx.db.query("apps").withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", repositoryId)).unique();
      if (!app) return null;
      const preview = await findPullRequestPreview(ctx, app.slug, pullRequest);
      if (!preview || branchPreviewOrigin(preview.previewSlug, repositoryId, pullRequest) !== appOrigin(label)) return null;
      return previewTarget(preview);
    }

    const legacy = /^([a-z0-9-]+?)(?:--([1-9]\d*))?--pr-([1-9]\d*)$/.exec(label);
    if (legacy) {
      const [, slug, repository, pr] = legacy;
      const pullRequest = Number(pr);
      if (!Number.isSafeInteger(pullRequest) || (repository && !Number.isSafeInteger(Number(repository)))) return null;
      const app = repository
        ? await ctx.db.query("apps").withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", Number(repository))).unique()
        : await findAppBySlug(ctx, slug);
      if (!app?.githubRepositoryId || previewOrigin(app.slug, app.githubRepositoryId, pullRequest) !== appOrigin(label)) return null;
      return previewTarget(await findPullRequestPreview(ctx, app.slug, pullRequest));
    }

    const preview = await ctx.db.query("previews").withIndex("by_previewSlug", q => q.eq("previewSlug", label)).unique();
    if (!preview?.githubPullRequest || !await findAppBySlug(ctx, preview.appSlug)) return null;
    return previewTarget(preview);
  },
});

import { v } from "convex/values";
import { appOrigin, appSlugPattern, convexSitePattern, hostnameLabel, previewOrigin } from "../../../disposabl-kit/server/domains";
import { query } from "../_generated/server";
import { findAppBySlug } from "../apps/internal";

export const resolve = query({
  args: { hostname: v.string() },
  returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (!label) return null;
    if (appSlugPattern.test(label)) {
      const app = await findAppBySlug(ctx, label);
      return app?.convexSiteUrl && convexSitePattern.test(app.convexSiteUrl) ? { origin: app.convexSiteUrl } : null;
    }

    const match = /^([a-z0-9-]+?)(?:--([1-9]\d*))?--pr-([1-9]\d*)$/.exec(label);
    if (!match) return null;
    const [, slug, repository, pullRequest] = match;
    const app = repository
      ? await ctx.db.query("apps").withIndex("by_githubRepositoryId", q => q.eq("githubRepositoryId", Number(repository))).unique()
      : await findAppBySlug(ctx, slug);
    if (!app?.githubRepositoryId || previewOrigin(app.slug, app.githubRepositoryId, Number(pullRequest)) !== appOrigin(label)) return null;
    const preview = await ctx.db.query("previews").withIndex("by_previewSlug", q => q.eq("previewSlug", `${app.slug}--pr-${pullRequest}`)).unique();
    const url = preview?.platforms.web?.url ?? preview?.platforms.api?.url ?? preview?.platforms.mcp?.url;
    if (!url) return null;
    const origin = new URL(url).origin;
    return convexSitePattern.test(origin) ? { origin } : null;
  },
});

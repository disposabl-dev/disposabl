import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { latestSuccessfulWebUrl } from "../deployments/internal";
import { appHostname, appSlugPattern, convexSiteOrigin, hostnameLabel, previewLabel } from "../lib/domains";
import { findPreview } from "../previews/internal";

const findAppBySlug = (ctx: QueryCtx, slug: string) =>
  ctx.db
    .query("apps")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();

async function resolvePreviewTarget(ctx: QueryCtx, preview: Doc<"previews">, appVerified = false) {
  const [app, webUrl] = await Promise.all([
    appVerified ? true : ctx.db.get("apps", preview.appId),
    latestSuccessfulWebUrl(ctx, preview.appId, preview._id),
  ]);
  if (!app) return null;
  const origin = convexSiteOrigin(webUrl);
  return origin ? { origin } : null;
}

export const resolve = query({
  args: { hostname: v.string() },
  returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (!label) return null;

    if (appSlugPattern.test(label)) {
      const app = await findAppBySlug(ctx, label);
      if (!app) return null;
      const origin = convexSiteOrigin(app.convexSiteUrl) ?? convexSiteOrigin(await latestSuccessfulWebUrl(ctx, app._id));
      return origin ? { origin } : null;
    }

    const indexedPreview = await ctx.db
      .query("previews")
      .withIndex("by_hostname", (q) => q.eq("hostname", appHostname(label)))
      .unique();
    if (indexedPreview) return resolvePreviewTarget(ctx, indexedPreview);

    // Fallback for previews created before `hostname` was persisted:
    // resolve `<appSlug>--<previewSlug>` and legacy `<appSlug>--pr-<N>`.
    const separator = label.indexOf("--");
    if (separator <= 0) return null;
    const slug = label.slice(0, separator);
    const rest = label.slice(separator + 2);
    if (!appSlugPattern.test(slug) || !rest) return null;

    const app = await findAppBySlug(ctx, slug);
    if (!app) return null;

    const directPreview = await findPreview(ctx, app._id, rest);
    if (directPreview && previewLabel(app.slug, directPreview.previewSlug) === label) {
      return resolvePreviewTarget(ctx, directPreview, true);
    }

    const prMatch = /^pr-([1-9]\d*)$/.exec(rest);
    if (!prMatch) return null;
    const branchId = `refs/pull/${prMatch[1]}/merge`;
    const previews = await ctx.db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", app._id))
      .take(200);
    const prPreview = previews.find((row) => row.branchId === branchId);
    return prPreview ? resolvePreviewTarget(ctx, prPreview, true) : null;
  },
});

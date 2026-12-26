import { v } from "convex/values";
import type { Doc } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { latestSuccessfulWebUrl } from "../deployments/internal";
import { appHostname, appSlugPattern, convexSiteOrigin, hostnameLabel, previewLabel } from "../lib/core";
import { findPreview } from "../previews/internal";

const bySlug = (ctx: QueryCtx, slug: string) => ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("slug", slug)).unique();
async function previewOrigin(ctx: QueryCtx, preview: Doc<"previews">, verified = false) {
  const cached = convexSiteOrigin(preview.convexSiteUrl);
  if (cached && verified) return { origin: cached };
  const [app, url] = await Promise.all([
    verified ? true : ctx.db.get("apps", preview.appId),
    cached ? Promise.resolve(cached) : latestSuccessfulWebUrl(ctx, preview.appId, preview._id),
  ]);
  const origin = app ? convexSiteOrigin(url) : undefined;
  return origin ? { origin } : null;
}

export const resolve = query({
  args: { hostname: v.string() }, returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (label) {
      if (appSlugPattern.test(label)) {
        const app = await bySlug(ctx, label);
        if (app) {
          const origin = convexSiteOrigin(app.convexSiteUrl) ?? convexSiteOrigin(await latestSuccessfulWebUrl(ctx, app._id));
          return origin ? { origin } : null;
        }
        const v2App = await ctx.db.query("v2Apps").withIndex("by_slug", (q) => q.eq("state.slug", label)).first();
        const origin = v2App?.state.kind === "ready" ? convexSiteOrigin(v2App.state.convex.siteUrl) : undefined;
        return origin ? { origin } : null;
      }
      const indexed = await ctx.db.query("previews").withIndex("by_hostname", (q) => q.eq("hostname", appHostname(label))).unique();
      if (indexed) return previewOrigin(ctx, indexed);
      const sep = label.indexOf("--");
      if (sep <= 0) return null;
      const [slug, rest] = [label.slice(0, sep), label.slice(sep + 2)], app = appSlugPattern.test(slug) && rest ? await bySlug(ctx, slug) : null;
      if (!app) return null;
      const direct = await findPreview(ctx, app._id, rest);
      if (direct && previewLabel(app.slug, direct.previewSlug) === label) return previewOrigin(ctx, direct, true);
      const pr = /^pr-([1-9]\d*)$/.exec(rest);
      const match = pr
        ? await ctx.db
            .query("previews")
            .withIndex("by_appId_and_branchId", (q) => q.eq("appId", app._id).eq("branchId", `refs/pull/${pr[1]}/merge`))
            .first()
        : null;
      return match ? previewOrigin(ctx, match, true) : null;
    }

    // Free Disposabl Edge Routing for verified custom domains (zero Convex Pro gating)
    const normalized = hostname.trim().toLowerCase().replace(/\.+$/, "");
    if (!normalized || !normalized.includes(".")) return null;
    const directDomain = await ctx.db
      .query("appDomains")
      .withIndex("by_hostname", (q) => q.eq("hostname", normalized))
      .first();
    const matchedDomain =
      directDomain?.state.kind === "active"
        ? directDomain
        : normalized.startsWith("www.")
          ? await ctx.db
              .query("appDomains")
              .withIndex("by_hostname", (q) => q.eq("hostname", normalized.slice(4)))
              .first()
          : null;
    if (!matchedDomain || matchedDomain.state.kind !== "active") return null;
    const app = await ctx.db.get("apps", matchedDomain.appId);
    if (!app) return null;
    const origin = convexSiteOrigin(app.convexSiteUrl) ?? convexSiteOrigin(await latestSuccessfulWebUrl(ctx, app._id));
    return origin ? { origin } : null;
  },
});

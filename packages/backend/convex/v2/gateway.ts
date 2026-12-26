import { v } from "convex/values";
import { query } from "../_generated/server";
import { appHostname, appSlugPattern, convexSiteOrigin, hostnameLabel, previewLabel } from "./lib/core";

export const resolve = query({
  args: { hostname: v.string() },
  returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (label) {
      if (appSlugPattern.test(label)) {
        const app = await ctx.db.query("v2Apps").withIndex("by_slug", (q) => q.eq("state.slug", label)).first();
        const origin = app?.state.kind === "ready" ? convexSiteOrigin(app.state.convex.siteUrl) : undefined;
        return origin ? { origin } : null;
      }

      const indexed = await ctx.db
        .query("v2Previews")
        .withIndex("by_hostname", (q) => q.eq("hostname", appHostname(label)))
        .unique();
      if (indexed) {
        const origin = indexed.state.kind === "published" ? convexSiteOrigin(indexed.state.siteUrl) : undefined;
        return origin ? { origin } : null;
      }

      const sep = label.indexOf("--");
      if (sep <= 0) return null;
      const [slug, rest] = [label.slice(0, sep), label.slice(sep + 2)];
      if (!appSlugPattern.test(slug) || !rest) return null;

      const app = await ctx.db.query("v2Apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first();
      if (!app) return null;

      const direct = await ctx.db
        .query("v2Previews")
        .withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id).eq("slug", rest))
        .unique();
      if (direct && previewLabel(app.state.slug, direct.slug) === label) {
        const origin = direct.state.kind === "published" ? convexSiteOrigin(direct.state.siteUrl) : undefined;
        return origin ? { origin } : null;
      }

      const pr = /^pr-([1-9]\d*)$/.exec(rest);
      const match = pr
        ? await ctx.db
            .query("v2Previews")
            .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", `refs/pull/${pr[1]}/merge`))
            .first()
        : null;
      const origin = match?.state.kind === "published" ? convexSiteOrigin(match.state.siteUrl) : undefined;
      return origin ? { origin } : null;
    }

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
    const app = await ctx.db.get("v2Apps", matchedDomain.appId);
    const origin = app?.state.kind === "ready" ? convexSiteOrigin(app.state.convex.siteUrl) : undefined;
    return origin ? { origin } : null;
  },
});

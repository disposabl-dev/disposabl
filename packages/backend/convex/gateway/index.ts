import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import {
  appHostname,
  appSlugPattern,
  convexSiteOrigin,
  hostnameLabel,
  previewLabel,
} from "../lib/core";
import { isValidCustomHostname, normalizeCustomHostname } from "../lib/domains";

const GATEWAY_RESERVED = ["disposabl.dev", "vercel.app"] as const;
type DomainLookup =
  { kind: "none" } | { kind: "verified"; domain: Doc<"domains"> } | { kind: "ambiguous" };

const originResult = (siteUrl?: string) => {
  const origin = convexSiteOrigin(siteUrl);
  return origin ? { origin } : null;
};
async function lookupVerifiedDomain(ctx: QueryCtx, hostname: string): Promise<DomainLookup> {
  const rows = await ctx.db
    .query("domains")
    .withIndex("by_hostname", (q) => q.eq("hostname", hostname))
    .take(2);
  const verified = rows.filter((row) => row.state.kind === "verified");
  if (!verified.length) return { kind: "none" };
  return rows.length > 1 ? { kind: "ambiguous" } : { kind: "verified", domain: verified[0] };
}
const resolveReadyAppOrigin = async (ctx: QueryCtx, appId: Id<"apps">) => {
  const app = await ctx.db.get("apps", appId);
  return app?.state.kind === "ready" ? originResult(app.state.convex.siteUrl) : null;
};

export const resolve = query({
  args: { hostname: v.string() },
  returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (label) {
      if (appSlugPattern.test(label)) {
        const app = await ctx.db
          .query("apps")
          .withIndex("by_slug", (q) => q.eq("state.slug", label))
          .first();
        return app?.state.kind === "ready" ? originResult(app.state.convex.siteUrl) : null;
      }
      const indexed = await ctx.db
        .query("previews")
        .withIndex("by_hostname", (q) => q.eq("hostname", appHostname(label)))
        .unique();
      if (indexed)
        return indexed.state.kind === "published" ? originResult(indexed.state.siteUrl) : null;

      const sep = label.indexOf("--"),
        [slug, rest] = sep > 0 ? [label.slice(0, sep), label.slice(sep + 2)] : ["", ""];
      if (!appSlugPattern.test(slug) || !rest) return null;
      const app = await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("state.slug", slug))
        .first();
      if (!app) return null;

      const direct = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id).eq("slug", rest))
        .unique();
      if (direct && previewLabel(app.state.slug, direct.slug) === label)
        return direct.state.kind === "published" ? originResult(direct.state.siteUrl) : null;
      const pr = /^pr-([1-9]\d*)$/.exec(rest);
      const match = pr
        ? await ctx.db
            .query("previews")
            .withIndex("by_appId_and_branch", (q) =>
              q.eq("appId", app._id).eq("branch", `refs/pull/${pr[1]}/merge`),
            )
            .first()
        : null;
      return match?.state.kind === "published" ? originResult(match.state.siteUrl) : null;
    }

    const normalized = normalizeCustomHostname(hostname, GATEWAY_RESERVED);
    if (!normalized) return null;
    const direct = await lookupVerifiedDomain(ctx, normalized);
    if (direct.kind !== "none")
      return direct.kind === "verified" ? resolveReadyAppOrigin(ctx, direct.domain.appId) : null;
    if (!normalized.startsWith("www.")) return null;

    const apex = normalized.slice(4);
    if (!isValidCustomHostname(apex, GATEWAY_RESERVED)) return null;
    const apexLookup = await lookupVerifiedDomain(ctx, apex);
    return apexLookup.kind === "verified" && apexLookup.domain.isApex
      ? resolveReadyAppOrigin(ctx, apexLookup.domain.appId)
      : null;
  },
});

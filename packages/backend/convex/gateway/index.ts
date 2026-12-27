import { v } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { query, type QueryCtx } from "../_generated/server";
import { appHostname, appSlugPattern, convexSiteOrigin, hostnameLabel, previewLabel } from "../lib/core";

const HOST_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const RESERVED_PLATFORM_DOMAINS = [
  "disposabl.xyz",
  "disposabl.dev",
  "convex.site",
  "convex.cloud",
  "convex.domains",
  "vercel.app",
  "localhost",
  "local",
  "internal",
] as const;

function isValidCustomHostname(normalized: string): boolean {
  if (!normalized || normalized.length > 253 || IPV4_RE.test(normalized)) return false;
  const labels = normalized.split(".");
  if (labels.length < 2 || labels.some((label) => !HOST_LABEL_RE.test(label))) return false;
  const tld = labels[labels.length - 1] ?? "";
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  if (RESERVED_PLATFORM_DOMAINS.some((domain) => normalized === domain || normalized.endsWith(`.${domain}`))) {
    return false;
  }
  return true;
}

function normalizeCustomHostname(raw: string): string | null {
  const normalized = raw.trim().toLowerCase().replace(/\.+$/, "");
  return isValidCustomHostname(normalized) ? normalized : null;
}

type DomainLookup =
  | { kind: "none" }
  | { kind: "verified"; domain: Doc<"domains"> }
  | { kind: "ambiguous" };

async function lookupVerifiedDomain(ctx: QueryCtx, hostname: string): Promise<DomainLookup> {
  const rows = await ctx.db
    .query("domains")
    .withIndex("by_hostname", (q) => q.eq("hostname", hostname))
    .take(2);
  const verified = rows.filter((row) => row.state.kind === "verified");
  if (verified.length === 0) return { kind: "none" };
  // domains/internal.ts purges other unverified rows on verification and blocks new links
  // for verified hostnames, so fail closed if duplicate rows somehow exist alongside a verified row.
  if (rows.length > 1) return { kind: "ambiguous" };
  return { kind: "verified", domain: verified[0] };
}

async function resolveReadyAppOrigin(ctx: QueryCtx, appId: Id<"apps">): Promise<{ origin: string } | null> {
  const app = await ctx.db.get("apps", appId);
  const origin = app?.state.kind === "ready" ? convexSiteOrigin(app.state.convex.siteUrl) : undefined;
  return origin ? { origin } : null;
}

export const resolve = query({
  args: { hostname: v.string() },
  returns: v.union(v.null(), v.object({ origin: v.string() })),
  handler: async (ctx, { hostname }) => {
    const label = hostnameLabel(hostname);
    if (label) {
      if (appSlugPattern.test(label)) {
        const app = await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("state.slug", label)).first();
        const origin = app?.state.kind === "ready" ? convexSiteOrigin(app.state.convex.siteUrl) : undefined;
        return origin ? { origin } : null;
      }

      const indexed = await ctx.db
        .query("previews")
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

      const app = await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first();
      if (!app) return null;

      const direct = await ctx.db
        .query("previews")
        .withIndex("by_appId_and_slug", (q) => q.eq("appId", app._id).eq("slug", rest))
        .unique();
      if (direct && previewLabel(app.state.slug, direct.slug) === label) {
        const origin = direct.state.kind === "published" ? convexSiteOrigin(direct.state.siteUrl) : undefined;
        return origin ? { origin } : null;
      }

      const pr = /^pr-([1-9]\d*)$/.exec(rest);
      const match = pr
        ? await ctx.db
            .query("previews")
            .withIndex("by_appId_and_branch", (q) => q.eq("appId", app._id).eq("branch", `refs/pull/${pr[1]}/merge`))
            .first()
        : null;
      const origin = match?.state.kind === "published" ? convexSiteOrigin(match.state.siteUrl) : undefined;
      return origin ? { origin } : null;
    }

    const normalized = normalizeCustomHostname(hostname);
    if (!normalized) return null;

    const direct = await lookupVerifiedDomain(ctx, normalized);
    if (direct.kind === "ambiguous") return null;
    if (direct.kind === "verified") return resolveReadyAppOrigin(ctx, direct.domain.appId);

    if (!normalized.startsWith("www.")) return null;
    const apex = normalized.slice(4);
    if (!isValidCustomHostname(apex)) return null;

    const apexLookup = await lookupVerifiedDomain(ctx, apex);
    if (apexLookup.kind !== "verified" || !apexLookup.domain.isApex) return null;
    return resolveReadyAppOrigin(ctx, apexLookup.domain.appId);
  },
});

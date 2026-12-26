import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx, type QueryCtx } from "../_generated/server";
import { getOwnedApp } from "../v2/apps/access";
import { readAccount } from "../v2/lib/account";
import { resolveConvexToken } from "../v2/lib/convex";
import { ensure } from "../v2/lib/core";
import { internalMutation, internalQuery, platform } from "../functions";
import {
  buildRequiredDnsRecords,
  buildSearchCandidates,
  checkAvailabilityViaRdap,
  createConvexCustomDomain,
  DEFAULT_TLD_PRICES_CENTS,
  deleteConvexCustomDomain,
  deploymentNameFromSiteUrl,
  generateVerificationToken,
  listConvexCustomDomains,
  lookupDomainsKeyless,
  normalizeDomain,
  parseDomainParts,
  registrarCheckoutUrl,
  resolveDeploymentNameForProject,
  validateConvexCustomDomains,
  verifyLiveDnsRecords,
  type ConvexCustomDomain,
  type DnsRecord,
  type DomainAvailability,
  type DomainSearchOption,
  type RoutingMode,
} from "../lib/domains";
import { appDomain as appDomainMachine } from "../machines";
import {
  convexDomainSyncStatus,
  domainDnsRecord,
  domainRoutingMode,
  domainSource,
  presentedAppDomain,
} from "../states";

export const SEARCH_WINDOW_MS = 10 * 60 * 1000;
export const SEARCH_WINDOW_LIMIT = 12;
export const SEARCH_DAILY_LIMIT = 60;
const DEFAULT_MAX_PURCHASE_CENTS = 2500;

export type PresentedAppDomain = Infer<typeof presentedAppDomain>;

export const domainSearchOptionValidator = v.object({
  domain: v.string(),
  tld: v.string(),
  available: v.union(
    v.literal("available"),
    v.literal("taken"),
    v.literal("premium"),
    v.literal("unknown"),
  ),
  priceCents: v.union(v.number(), v.null()),
  renewalPriceCents: v.union(v.number(), v.null()),
  currency: v.literal("USD"),
  premium: v.boolean(),
  source: v.union(v.literal("live"), v.literal("rdap"), v.literal("dns")),
  purchasable: v.boolean(),
});

export const rateLimitValidator = v.object({
  remaining: v.number(),
  limit: v.number(),
  dailyRemaining: v.number(),
  dailyLimit: v.number(),
  resetAt: v.number(),
});

export const searchResultValidator = v.object({
  query: v.string(),
  results: v.array(domainSearchOptionValidator),
  rateLimit: rateLimitValidator,
  pricingSource: v.union(v.literal("live"), v.literal("fallback")),
  availabilitySource: v.union(v.literal("live"), v.literal("rdap")),
});

export const convexDomainItemValidator = v.object({
  domain: v.string(),
  deploymentName: v.string(),
  requestDestination: v.union(v.literal("convexSite"), v.literal("convexCloud")),
  verified: v.boolean(),
  creationTime: v.number(),
  verificationTime: v.union(v.number(), v.null()),
});

export const refreshResultValidator = v.object({
  appId: v.id("v2Apps"),
  domains: v.array(presentedAppDomain),
  convexDomains: v.array(convexDomainItemValidator),
  convexPlanNote: v.optional(v.string()),
  refreshedAt: v.number(),
});

export const buyResultValidator = v.object({
  domain: presentedAppDomain,
  purchased: v.boolean(),
  dnsAutoConfigured: v.boolean(),
  checkoutRequired: v.boolean(),
  checkoutUrl: v.optional(v.string()),
  priceCents: v.union(v.number(), v.null()),
  message: v.string(),
});

export const listResultValidator = v.object({
  appId: v.id("v2Apps"),
  appSlug: v.string(),
  defaultUrl: v.string(),
  convexConnected: v.boolean(),
  domains: v.array(presentedAppDomain),
  rateLimit: rateLimitValidator,
});

export function presentDomain(doc: Doc<"appDomains">): PresentedAppDomain {
  const s = doc.state;
  const base = {
    _id: doc._id,
    appId: doc.appId,
    hostname: doc.hostname,
    apexDomain: doc.apexDomain,
    isApex: doc.isApex,
    url: `https://${doc.hostname}`,
    routingMode: doc.routingMode,
    source: doc.source,
    isPrimary: doc.isPrimary,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  };
  if (s.kind === "pending_dns") {
    return {
      ...base,
      status: "pending_dns",
      statusSummary: s.statusSummary,
      convexSyncStatus: s.convexSyncStatus,
      convexPlanNote: s.convexPlanNote,
      dnsRecords: s.dnsRecords,
      checkoutUrl: s.checkoutUrl,
      lastCheckedAt: s.lastCheckedAt,
    };
  }
  if (s.kind === "active") {
    return {
      ...base,
      status: "active",
      statusSummary: s.statusSummary,
      convexSyncStatus: s.convexSyncStatus,
      convexPlanNote: s.convexPlanNote,
      dnsRecords: s.dnsRecords,
      verifiedAt: s.verifiedAt,
      convexVerifiedAt: s.convexVerifiedAt,
      lastCheckedAt: s.lastCheckedAt,
    };
  }
  return {
    ...base,
    status: "error",
    statusSummary: s.errorMessage,
    convexSyncStatus: s.convexSyncStatus,
    convexPlanNote: s.convexPlanNote,
    dnsRecords: s.dnsRecords,
    errorMessage: s.errorMessage,
    checkoutUrl: s.checkoutUrl,
    lastCheckedAt: s.lastCheckedAt,
  };
}

function utcDayKey(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

function summarizeRateLimit(
  row: Doc<"domainSearchRateLimits"> | null,
  now: number,
): Infer<typeof rateLimitValidator> {
  const cutoff = now - SEARCH_WINDOW_MS;
  const recent = (row?.windowTimestamps ?? []).filter((ts) => ts > cutoff);
  const today = utcDayKey(now);
  const dayCount = row && row.dayKey === today ? row.dayCount : 0;
  const oldest = recent[0];
  return {
    remaining: Math.max(0, SEARCH_WINDOW_LIMIT - recent.length),
    limit: SEARCH_WINDOW_LIMIT,
    dailyRemaining: Math.max(0, SEARCH_DAILY_LIMIT - dayCount),
    dailyLimit: SEARCH_DAILY_LIMIT,
    resetAt: oldest ? oldest + SEARCH_WINDOW_MS : now + SEARCH_WINDOW_MS,
  };
}

export async function listAppDomainsView(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
): Promise<Infer<typeof listResultValidator> | null> {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  const [rows, conns, rateRow] = await Promise.all([
    ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect(),
    readAccount(ctx, userId),
    ctx.db.query("domainSearchRateLimits").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
  ]);
  const sorted = rows
    .map(presentDomain)
    .sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || b.createdAt - a.createdAt);
  return {
    appId,
    appSlug: app.state.slug,
    defaultUrl: `https://${app.state.slug}.disposabl.xyz`,
    convexConnected: Boolean(conns?.convex),
    domains: sorted,
    rateLimit: summarizeRateLimit(rateRow, Date.now()),
  };
}

export const consumeSearchQuota = internalMutation({
  args: { userId: v.id("users") },
  returns: rateLimitValidator,
  handler: async (ctx, { userId }) => {
    const now = Date.now();
    const cutoff = now - SEARCH_WINDOW_MS;
    const today = utcDayKey(now);
    const existing = await ctx.db
      .query("domainSearchRateLimits")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const recent = (existing?.windowTimestamps ?? []).filter((ts) => ts > cutoff);
    const dayCount = existing && existing.dayKey === today ? existing.dayCount : 0;

    if (recent.length >= SEARCH_WINDOW_LIMIT) {
      const waitSec = Math.max(1, Math.ceil(((recent[0] ?? now) + SEARCH_WINDOW_MS - now) / 1000));
      const waitLabel = waitSec >= 60 ? `${Math.ceil(waitSec / 60)} min` : `${waitSec}s`;
      throw new ConvexError(
        `Domain search rate limit reached (${SEARCH_WINDOW_LIMIT} per 10 min). Try again in ${waitLabel}.`,
      );
    }
    if (dayCount >= SEARCH_DAILY_LIMIT) {
      throw new ConvexError(
        `Daily domain search limit reached (${SEARCH_DAILY_LIMIT}/day). Try again tomorrow UTC.`,
      );
    }

    const nextWindow = [...recent, now];
    const nextDayCount = dayCount + 1;
    if (existing) {
      await ctx.db.patch("domainSearchRateLimits", existing._id, {
        windowTimestamps: nextWindow,
        dayKey: today,
        dayCount: nextDayCount,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("domainSearchRateLimits", {
        userId,
        windowTimestamps: nextWindow,
        dayKey: today,
        dayCount: nextDayCount,
        updatedAt: now,
      });
    }

    return {
      remaining: Math.max(0, SEARCH_WINDOW_LIMIT - nextWindow.length),
      limit: SEARCH_WINDOW_LIMIT,
      dailyRemaining: Math.max(0, SEARCH_DAILY_LIMIT - nextDayCount),
      dailyLimit: SEARCH_DAILY_LIMIT,
      resetAt: (nextWindow[0] ?? now) + SEARCH_WINDOW_MS,
    };
  },
});

export const getByHostname = internalQuery({
  args: { hostname: v.string() },
  returns: v.union(
    v.object({
      _id: v.id("appDomains"),
      userId: v.id("users"),
      appId: v.id("v2Apps"),
      hostname: v.string(),
      apexDomain: v.string(),
      isApex: v.boolean(),
      routingMode: domainRoutingMode,
      source: domainSource,
      isPrimary: v.boolean(),
      verificationToken: v.string(),
      stateKind: v.union(v.literal("pending_dns"), v.literal("active"), v.literal("error")),
    }),
    v.null(),
  ),
  handler: async (ctx, { hostname }) => {
    const row = await ctx.db
      .query("appDomains")
      .withIndex("by_hostname", (q) => q.eq("hostname", hostname))
      .first();
    if (!row) return null;
    return {
      _id: row._id,
      userId: row.userId,
      appId: row.appId,
      hostname: row.hostname,
      apexDomain: row.apexDomain,
      isApex: row.isApex,
      routingMode: row.routingMode,
      source: row.source,
      isPrimary: row.isPrimary,
      verificationToken: row.verificationToken,
      stateKind: row.state.kind,
    };
  },
});

export const listRawForApp = internalQuery({
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.array(
    v.object({
      _id: v.id("appDomains"),
      hostname: v.string(),
      apexDomain: v.string(),
      isApex: v.boolean(),
      routingMode: domainRoutingMode,
      source: domainSource,
      isPrimary: v.boolean(),
      verificationToken: v.string(),
      stateKind: v.union(v.literal("pending_dns"), v.literal("active"), v.literal("error")),
      checkoutUrl: v.optional(v.string()),
      convexSyncStatus: convexDomainSyncStatus,
      convexPlanNote: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return [];
    const rows = await ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect();
    return rows.map((row) => ({
      _id: row._id,
      hostname: row.hostname,
      apexDomain: row.apexDomain,
      isApex: row.isApex,
      routingMode: row.routingMode,
      source: row.source,
      isPrimary: row.isPrimary,
      verificationToken: row.verificationToken,
      stateKind: row.state.kind,
      checkoutUrl:
        row.state.kind === "pending_dns" || row.state.kind === "error" ? row.state.checkoutUrl : undefined,
      convexSyncStatus: row.state.convexSyncStatus,
      convexPlanNote: row.state.convexPlanNote,
    }));
  },
});

export const getPresentedById = internalQuery({
  args: { userId: v.id("users"), domainId: v.id("appDomains") },
  returns: v.union(presentedAppDomain, v.null()),
  handler: async (ctx, { userId, domainId }) => {
    const row = await ctx.db.get("appDomains", domainId);
    if (!row || row.userId !== userId) return null;
    return presentDomain(row);
  },
});

export const createDomainRecord = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    hostname: v.string(),
    apexDomain: v.string(),
    isApex: v.boolean(),
    routingMode: domainRoutingMode,
    source: domainSource,
    verificationToken: v.string(),
    dnsRecords: v.array(domainDnsRecord),
    convexSyncStatus: convexDomainSyncStatus,
    convexPlanNote: v.optional(v.string()),
    statusSummary: v.string(),
    checkoutUrl: v.optional(v.string()),
  },
  returns: v.id("appDomains"),
  handler: async (ctx, args) => {
    ensure(await getOwnedApp(ctx, args.userId, args.appId), "App not found.", 404);
    const conflict = await ctx.db
      .query("appDomains")
      .withIndex("by_hostname", (q) => q.eq("hostname", args.hostname))
      .first();
    if (conflict) {
      if (conflict.appId === args.appId && conflict.userId === args.userId) {
        return conflict._id;
      }
      throw new ConvexError(`"${args.hostname}" is already connected to another app.`);
    }
    const existingForApp = await ctx.db
      .query("appDomains")
      .withIndex("by_appId_and_hostname", (q) => q.eq("appId", args.appId))
      .collect();
    const isPrimary = existingForApp.length === 0;
    const now = Date.now();
    const created = await appDomainMachine.create(
      ctx,
      {
        userId: args.userId,
        appId: args.appId,
        hostname: args.hostname,
        apexDomain: args.apexDomain,
        isApex: args.isApex,
        routingMode: args.routingMode,
        source: args.source,
        isPrimary,
        verificationToken: args.verificationToken,
        createdAt: now,
        updatedAt: now,
      },
      {
        type: "START_CONNECT",
        routingMode: args.routingMode,
        dnsRecords: args.dnsRecords,
        convexSyncStatus: args.convexSyncStatus,
        convexPlanNote: args.convexPlanNote,
        statusSummary: args.statusSummary,
        checkoutUrl: args.checkoutUrl,
      },
    );
    return created.id;
  },
});

export const transitionDomainState = internalMutation({
  args: {
    userId: v.id("users"),
    domainId: v.id("appDomains"),
    routingMode: v.optional(domainRoutingMode),
    convexPlanNote: v.optional(v.string()),
    next: v.union(
      v.object({
        kind: v.literal("pending_dns"),
        dnsRecords: v.array(domainDnsRecord),
        convexSyncStatus: convexDomainSyncStatus,
        statusSummary: v.string(),
        checkoutUrl: v.optional(v.string()),
      }),
      v.object({
        kind: v.literal("active"),
        dnsRecords: v.array(domainDnsRecord),
        convexSyncStatus: convexDomainSyncStatus,
        statusSummary: v.string(),
        convexVerifiedAt: v.optional(v.number()),
      }),
      v.object({
        kind: v.literal("error"),
        errorMessage: v.string(),
        dnsRecords: v.array(domainDnsRecord),
        convexSyncStatus: convexDomainSyncStatus,
        checkoutUrl: v.optional(v.string()),
      }),
    ),
  },
  returns: presentedAppDomain,
  handler: async (ctx, { userId, domainId, routingMode, convexPlanNote, next }) => {
    const doc = await ctx.db.get("appDomains", domainId);
    ensure(doc && doc.userId === userId, "Domain not found.", 404);
    if (next.kind === "pending_dns") {
      await appDomainMachine.send(ctx, domainId, {
        type: "MARK_PENDING_DNS",
        routingMode,
        dnsRecords: next.dnsRecords,
        convexSyncStatus: next.convexSyncStatus,
        convexPlanNote,
        statusSummary: next.statusSummary,
        checkoutUrl: next.checkoutUrl,
      });
    } else if (next.kind === "active") {
      await appDomainMachine.send(ctx, domainId, {
        type: "MARK_ACTIVE",
        routingMode,
        dnsRecords: next.dnsRecords,
        convexSyncStatus: next.convexSyncStatus,
        convexPlanNote,
        statusSummary: next.statusSummary,
        convexVerifiedAt: next.convexVerifiedAt,
      });
    } else {
      await appDomainMachine.send(ctx, domainId, {
        type: "MARK_ERROR",
        routingMode,
        errorMessage: next.errorMessage,
        dnsRecords: next.dnsRecords,
        convexSyncStatus: next.convexSyncStatus,
        convexPlanNote,
        checkoutUrl: next.checkoutUrl,
      });
    }
    const updated = await ctx.db.get("appDomains", domainId);
    ensure(updated, "Domain not found after update.", 404);
    return presentDomain(updated);
  },
});

export type RawDomainForApp = {
  _id: Id<"appDomains">;
  hostname: string;
  apexDomain: string;
  isApex: boolean;
  routingMode: RoutingMode;
  source: Infer<typeof domainSource>;
  isPrimary: boolean;
  verificationToken: string;
  stateKind: "pending_dns" | "active" | "error";
  checkoutUrl?: string;
  convexSyncStatus: Infer<typeof convexDomainSyncStatus>;
  convexPlanNote?: string;
};

export const purgeDomainRecord = internalMutation({
  args: { userId: v.id("users"), appId: v.id("v2Apps"), domainId: v.id("appDomains") },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, domainId }) => {
    const doc = await ctx.db.get("appDomains", domainId);
    if (!doc || doc.userId !== userId || doc.appId !== appId) return false;
    const wasPrimary = doc.isPrimary;
    await appDomainMachine.purge(ctx, domainId, { force: true });
    if (wasPrimary) {
      const next = await ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).first();
      if (next && !next.isPrimary) {
        await appDomainMachine.send(ctx, next._id, { type: "SET_PRIMARY", isPrimary: true });
      }
    }
    return true;
  },
});

export const listDuePending = internalQuery({
  args: { now: v.number(), limit: v.number() },
  returns: v.array(v.object({ userId: v.id("users"), appId: v.id("v2Apps"), domainId: v.id("appDomains") })),
  handler: async (ctx, { now, limit }) => {
    const rows = await ctx.db
      .query("appDomains")
      .withIndex("by_state_nextCheckAt", (q) => q.eq("state.kind", "pending_dns").lte("state.nextCheckAt", now))
      .take(limit);
    return rows.map((r) => ({ userId: r.userId, appId: r.appId, domainId: r._id }));
  },
});

async function resolveConvexContext(
  ctx: ActionCtx,
  userId: Id<"users">,
  app: { convexProjectId?: number; convexSiteUrl?: string },
): Promise<{ token: string | null; deploymentName: string | null }> {
  const saved = await ctx.runQuery(internal.v2.connections.internal.getAccountRow, { userId });
  const token = saved?.convex ? await resolveConvexToken(userId, saved.convex) : null;
  const deploymentName =
    token && app.convexProjectId !== undefined
      ? await resolveDeploymentNameForProject(token, app.convexProjectId, app.convexSiteUrl)
      : deploymentNameFromSiteUrl(app.convexSiteUrl);
  return { token, deploymentName };
}

async function provisionRoutingForHostname(input: {
  hostname: string;
  apexDomain: string;
  subdomain: string;
  isApex: boolean;
  appSlug: string;
  verificationToken: string;
  preferredRouting?: RoutingMode;
  convexToken: string | null;
  convexDeploymentName: string | null;
}): Promise<{
  routingMode: RoutingMode;
  convexSyncStatus: Infer<typeof convexDomainSyncStatus>;
  convexPlanNote?: string;
  dnsRecords: DnsRecord[];
}> {
  let routingMode: RoutingMode = input.preferredRouting ?? "convex";
  let convexSyncStatus: Infer<typeof convexDomainSyncStatus> = "not_connected";
  let convexPlanNote: string | undefined;

  if (routingMode === "convex") {
    if (input.convexToken && input.convexDeploymentName) {
      const created = await createConvexCustomDomain(
        input.convexToken,
        input.convexDeploymentName,
        input.hostname,
        "convexSite",
      );
      if (created.ok) {
        convexSyncStatus = "pending_verification";
      } else if (created.proPlanRequired) {
        routingMode = "gateway";
        convexSyncStatus = "pro_plan_required";
        convexPlanNote =
          "Convex native custom domains require Convex Pro. Connected free via Disposabl Edge — upgrade Convex anytime to sync natively.";
      } else {
        routingMode = "gateway";
        convexSyncStatus = "error";
        convexPlanNote = `Convex custom domain unavailable (${created.reason}). Connected free via Disposabl Edge.`;
      }
    } else {
      routingMode = "gateway";
      convexSyncStatus = "not_connected";
      convexPlanNote = "Connected free via Disposabl Edge. Connect Convex Pro to also sync native Convex custom domains.";
    }
  } else {
    convexPlanNote = "Routed free via Disposabl Edge (no Convex Pro plan required).";
  }

  const dnsRecords = buildRequiredDnsRecords({
    hostname: input.hostname,
    apexDomain: input.apexDomain,
    subdomain: input.subdomain,
    isApex: input.isApex,
    routingMode,
    appSlug: input.appSlug,
    convexDeploymentName: input.convexDeploymentName,
    verificationToken: input.verificationToken,
  });

  return { routingMode, convexSyncStatus, convexPlanNote, dnsRecords };
}

export async function searchDomainsImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  queryText: string,
  tlds?: string[],
): Promise<Infer<typeof searchResultValidator>> {
  const candidates = buildSearchCandidates(queryText, tlds);
  const rateLimit = await ctx.runMutation(internal.domains.internal.consumeSearchQuota, { userId });
  const liveMap = await lookupDomainsKeyless(candidates.map((c) => c.domain));

  let usedLive = false;
  const results: DomainSearchOption[] = await Promise.all(
    candidates.map(async ({ domain, tld }): Promise<DomainSearchOption> => {
      const fallbackPrice = DEFAULT_TLD_PRICES_CENTS[tld] ?? null;
      const live = liveMap?.get(domain.toLowerCase());
      if (live) {
        usedLive = true;
        return {
          domain,
          tld,
          available: live.available,
          priceCents: live.priceCents ?? fallbackPrice?.regCents ?? null,
          renewalPriceCents: live.renewalPriceCents ?? fallbackPrice?.renewCents ?? null,
          currency: "USD",
          premium: live.premium,
          source: "live",
          purchasable: live.available === "available" || live.available === "premium",
        };
      }

      const rdap = await checkAvailabilityViaRdap(domain, tld);
      const available: DomainAvailability = rdap.available;
      return {
        domain,
        tld,
        available,
        priceCents: fallbackPrice?.regCents ?? null,
        renewalPriceCents: fallbackPrice?.renewCents ?? null,
        currency: "USD",
        premium: false,
        source: rdap.source,
        purchasable: available === "available",
      };
    }),
  );

  return {
    query: queryText.trim(),
    results,
    rateLimit,
    pricingSource: usedLive ? "live" : "fallback",
    availabilitySource: usedLive ? "live" : "rdap",
  };
}

export async function connectDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  rawDomain: string,
  preferredRouting?: RoutingMode,
): Promise<PresentedAppDomain> {
  const app = await ctx.runQuery(internal.v2.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);

  const hostname = normalizeDomain(rawDomain);
  const parts = parseDomainParts(hostname);
  const existing = await ctx.runQuery(internal.domains.internal.getByHostname, { hostname });
  if (existing) {
    if (existing.appId === appId && existing.userId === userId) {
      const refreshed = await refreshDomainsImpl(ctx, userId, appId, existing._id, preferredRouting === "convex");
      const found = refreshed.domains.find((d) => d._id === existing._id);
      if (found) return found;
    }
    throw new ConvexError(`"${hostname}" is already connected to another app.`);
  }

  const verificationToken = generateVerificationToken();
  const { token, deploymentName } = await resolveConvexContext(ctx, userId, app);
  const prov = await provisionRoutingForHostname({
    hostname,
    apexDomain: parts.apexDomain,
    subdomain: parts.subdomain,
    isApex: parts.isApex,
    appSlug: app.slug,
    verificationToken,
    preferredRouting,
    convexToken: token,
    convexDeploymentName: deploymentName,
  });

  const liveDns = await verifyLiveDnsRecords(prov.dnsRecords);
  const initialSummary =
    prov.routingMode === "convex"
      ? `Add ${parts.isApex ? "ALIAS" : "CNAME"} record to ${deploymentName}.convex.site and click Refresh.`
      : `Add ${parts.isApex ? "ALIAS" : "CNAME"} and TXT records at your DNS provider and click Refresh.`;

  const domainId: Id<"appDomains"> = await ctx.runMutation(internal.domains.internal.createDomainRecord, {
    userId,
    appId,
    hostname,
    apexDomain: parts.apexDomain,
    isApex: parts.isApex,
    routingMode: prov.routingMode,
    source: "external",
    verificationToken,
    dnsRecords: liveDns.records,
    convexSyncStatus: prov.convexSyncStatus,
    convexPlanNote: prov.convexPlanNote,
    statusSummary: initialSummary,
  });

  if (prov.routingMode === "gateway" && liveDns.allVerified) {
    return ctx.runMutation(internal.domains.internal.transitionDomainState, {
      userId,
      domainId,
      routingMode: "gateway",
      convexPlanNote: prov.convexPlanNote,
      next: {
        kind: "active",
        dnsRecords: liveDns.records,
        convexSyncStatus: prov.convexSyncStatus,
        statusSummary: "Active via Free Disposabl Edge",
      },
    });
  }

  if (prov.routingMode === "convex" && token && deploymentName) {
    await validateConvexCustomDomains(token, deploymentName).catch(() => null);
    const listed = await listConvexCustomDomains(token, deploymentName);
    const match = listed.ok ? listed.domains.find((d) => d.domain.toLowerCase() === hostname) : undefined;
    if (match?.verificationTime) {
      return ctx.runMutation(internal.domains.internal.transitionDomainState, {
        userId,
        domainId,
        routingMode: "convex",
        next: {
          kind: "active",
          dnsRecords: liveDns.records.map((r) => ({ ...r, verified: true })),
          convexSyncStatus: "synced",
          statusSummary: "Active via Convex Custom Domain",
          convexVerifiedAt: match.verificationTime,
        },
      });
    }
  }

  const presented = await ctx.runQuery(internal.domains.internal.getPresentedById, { userId, domainId });
  ensure(presented, "Could not load created domain.", 500);
  return presented;
}

export async function buyDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  rawDomain: string,
  maxPriceCents?: number,
  preferredRouting?: RoutingMode,
): Promise<Infer<typeof buyResultValidator>> {
  const app = await ctx.runQuery(internal.v2.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);

  const hostname = normalizeDomain(rawDomain);
  const parts = parseDomainParts(hostname);
  const apexDomain = parts.apexDomain;

  const conflict = await ctx.runQuery(internal.domains.internal.getByHostname, { hostname });
  if (conflict) {
    throw new ConvexError(`"${hostname}" is already connected to an app.`);
  }

  const fallbackPrice = DEFAULT_TLD_PRICES_CENTS[parts.tld]?.regCents ?? null;
  const liveMap = await lookupDomainsKeyless([apexDomain]);
  const live = liveMap?.get(apexDomain.toLowerCase());

  let availability: DomainAvailability = live?.available ?? "unknown";
  const priceCents = live?.priceCents ?? fallbackPrice;

  if (!live) {
    const rdap = await checkAvailabilityViaRdap(apexDomain, parts.tld);
    availability = rdap.available;
  }

  if (availability === "taken") {
    throw new ConvexError(`"${apexDomain}" is already registered. If you own it, connect it directly instead.`);
  }

  const ceiling = maxPriceCents ?? DEFAULT_MAX_PURCHASE_CENTS;
  if (priceCents !== null && priceCents > ceiling) {
    throw new ConvexError(
      `"${apexDomain}" costs $${(priceCents / 100).toFixed(2)}/yr, which exceeds maxPriceCents ($${(ceiling / 100).toFixed(2)}). Pass a higher maxPriceCents to confirm.`,
    );
  }

  const verificationToken = generateVerificationToken();
  const { token, deploymentName } = await resolveConvexContext(ctx, userId, app);
  const prov = await provisionRoutingForHostname({
    hostname,
    apexDomain,
    subdomain: parts.subdomain,
    isApex: parts.isApex,
    appSlug: app.slug,
    verificationToken,
    preferredRouting,
    convexToken: token,
    convexDeploymentName: deploymentName,
  });

  const checkoutUrl = registrarCheckoutUrl(apexDomain);
  const domainId: Id<"appDomains"> = await ctx.runMutation(internal.domains.internal.createDomainRecord, {
    userId,
    appId,
    hostname,
    apexDomain,
    isApex: parts.isApex,
    routingMode: prov.routingMode,
    source: "purchased",
    verificationToken,
    dnsRecords: prov.dnsRecords,
    convexSyncStatus: prov.convexSyncStatus,
    convexPlanNote: prov.convexPlanNote,
    statusSummary: "Connected · Complete checkout & add DNS records",
    checkoutUrl,
  });

  const domain = await ctx.runQuery(internal.domains.internal.getPresentedById, { userId, domainId });
  ensure(domain, "Could not load created domain.", 500);

  return {
    domain,
    purchased: false,
    dnsAutoConfigured: false,
    checkoutRequired: true,
    checkoutUrl,
    priceCents,
    message: `Connected ${hostname} to ${app.name}. Open checkout to register ${apexDomain}, then add the DNS records below and click Refresh.`,
  };
}

export async function refreshDomainsImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  domainId?: Id<"appDomains">,
  tryConvexUpgrade = false,
): Promise<Infer<typeof refreshResultValidator>> {
  const app = await ctx.runQuery(internal.v2.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);

  const allRaw: RawDomainForApp[] = await ctx.runQuery(internal.domains.internal.listRawForApp, { userId, appId });
  const targets = domainId ? allRaw.filter((d) => d._id === domainId) : allRaw;
  if (domainId) ensure(targets.length > 0, "Domain not found.", 404);

  const { token, deploymentName } = await resolveConvexContext(ctx, userId, app);
  let convexDomains: ConvexCustomDomain[] = [];
  let globalConvexPlanNote: string | undefined;

  if (token && deploymentName) {
    const val = await validateConvexCustomDomains(token, deploymentName);
    if (!val.ok && val.proPlanRequired) {
      globalConvexPlanNote = "Convex custom domains require Convex Pro. Free Disposabl Edge Routing stays active.";
    }
    const listed = await listConvexCustomDomains(token, deploymentName);
    if (listed.ok) {
      convexDomains = listed.domains;
    } else if (listed.proPlanRequired) {
      globalConvexPlanNote = "Convex custom domains require Convex Pro. Free Disposabl Edge Routing stays active.";
    }
  }

  const convexByHost = new Map<string, ConvexCustomDomain>();
  for (const cd of convexDomains) {
    convexByHost.set(cd.domain.toLowerCase(), cd);
  }

  for (const row of targets) {
    const parts = parseDomainParts(row.hostname);
    let routingMode: RoutingMode = row.routingMode;
    let convexSyncStatus = row.convexSyncStatus;
    let convexPlanNote = row.convexPlanNote;
    let convexEntry = convexByHost.get(row.hostname.toLowerCase());

    if (tryConvexUpgrade && routingMode === "gateway" && token && deploymentName) {
      const promoted = await createConvexCustomDomain(token, deploymentName, row.hostname, "convexSite");
      if (promoted.ok) {
        routingMode = "convex";
        convexSyncStatus = "pending_verification";
        convexPlanNote = undefined;
        await validateConvexCustomDomains(token, deploymentName).catch(() => null);
        const relisted = await listConvexCustomDomains(token, deploymentName);
        if (relisted.ok) {
          convexDomains = relisted.domains;
          convexEntry = relisted.domains.find((d) => d.domain.toLowerCase() === row.hostname.toLowerCase());
        }
      } else if (promoted.proPlanRequired) {
        convexSyncStatus = "pro_plan_required";
        convexPlanNote =
          "Convex native custom domains require Convex Pro. Staying on Free Disposabl Edge Routing.";
      }
    } else if (routingMode === "convex" && !convexEntry && token && deploymentName && !globalConvexPlanNote) {
      const recreated = await createConvexCustomDomain(token, deploymentName, row.hostname, "convexSite");
      if (recreated.ok) {
        await validateConvexCustomDomains(token, deploymentName).catch(() => null);
        const relisted = await listConvexCustomDomains(token, deploymentName);
        if (relisted.ok) {
          convexDomains = relisted.domains;
          convexEntry = relisted.domains.find((d) => d.domain.toLowerCase() === row.hostname.toLowerCase());
        }
      } else if (recreated.proPlanRequired) {
        routingMode = "gateway";
        convexSyncStatus = "pro_plan_required";
        convexPlanNote =
          "Convex Pro plan required for native Convex custom domains. Switched to Free Disposabl Edge Routing.";
      }
    }

    const baseRecords = buildRequiredDnsRecords({
      hostname: row.hostname,
      apexDomain: parts.apexDomain,
      subdomain: parts.subdomain,
      isApex: parts.isApex,
      routingMode,
      appSlug: app.slug,
      convexDeploymentName: deploymentName,
      verificationToken: row.verificationToken,
    });
    const liveDns = await verifyLiveDnsRecords(baseRecords);

    if (routingMode === "convex") {
      if (convexEntry?.verificationTime) {
        await ctx.runMutation(internal.domains.internal.transitionDomainState, {
          userId,
          domainId: row._id,
          routingMode: "convex",
          next: {
            kind: "active",
            dnsRecords: liveDns.records.map((r) => ({ ...r, verified: true })),
            convexSyncStatus: "synced",
            statusSummary: "Active via Convex Custom Domain",
            convexVerifiedAt: convexEntry.verificationTime,
          },
        });
      } else {
        await ctx.runMutation(internal.domains.internal.transitionDomainState, {
          userId,
          domainId: row._id,
          routingMode: "convex",
          convexPlanNote,
          next: {
            kind: "pending_dns",
            dnsRecords: liveDns.records,
            convexSyncStatus: convexEntry ? "pending_verification" : "error",
            statusSummary: liveDns.routingVerified
              ? "DNS pointed · Waiting for Convex SSL verification"
              : `Waiting for DNS · Point ${parts.isApex ? "ALIAS" : "CNAME"} to ${deploymentName ?? "your"}.convex.site`,
            checkoutUrl: row.checkoutUrl,
          },
        });
      }
      continue;
    }

    if (liveDns.allVerified) {
      await ctx.runMutation(internal.domains.internal.transitionDomainState, {
        userId,
        domainId: row._id,
        routingMode: "gateway",
        convexPlanNote: convexPlanNote ?? globalConvexPlanNote,
        next: {
          kind: "active",
          dnsRecords: liveDns.records,
          convexSyncStatus,
          statusSummary: "Active via Free Disposabl Edge",
        },
      });
    } else {
      const summary =
        liveDns.routingVerified && !liveDns.ownershipVerified
          ? "Routing pointed · Add TXT verification record"
          : !liveDns.routingVerified && liveDns.ownershipVerified
            ? "Ownership verified · Add CNAME/ALIAS record"
            : "Waiting for DNS · Add CNAME/ALIAS and TXT records";
      await ctx.runMutation(internal.domains.internal.transitionDomainState, {
        userId,
        domainId: row._id,
        routingMode: "gateway",
        convexPlanNote: convexPlanNote ?? globalConvexPlanNote,
        next: {
          kind: "pending_dns",
          dnsRecords: liveDns.records,
          convexSyncStatus,
          statusSummary: summary,
          checkoutUrl: row.checkoutUrl,
        },
      });
    }
  }

  const finalView: Infer<typeof listResultValidator> | null = await ctx.runQuery(
    internal.domains.internal.list,
    { userId, appId },
  );
  return {
    appId,
    domains: finalView?.domains ?? [],
    convexDomains: convexDomains.map((d) => ({
      domain: d.domain,
      deploymentName: d.deploymentName,
      requestDestination: d.requestDestination,
      verified: d.verificationTime !== null,
      creationTime: d.creationTime,
      verificationTime: d.verificationTime,
    })),
    ...(globalConvexPlanNote ? { convexPlanNote: globalConvexPlanNote } : {}),
    refreshedAt: Date.now(),
  };
}

export async function removeDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  domainId: Id<"appDomains">,
): Promise<{ removed: boolean; hostname?: string }> {
  const app = await ctx.runQuery(internal.v2.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const rows: RawDomainForApp[] = await ctx.runQuery(internal.domains.internal.listRawForApp, { userId, appId });
  const target = rows.find((r) => r._id === domainId);
  if (!target) return { removed: false };

  if (target.routingMode === "convex") {
    const { token, deploymentName } = await resolveConvexContext(ctx, userId, app);
    if (token && deploymentName) {
      await deleteConvexCustomDomain(token, deploymentName, target.hostname, "convexSite").catch(() => null);
    }
  }

  const removed = await ctx.runMutation(internal.domains.internal.purgeDomainRecord, {
    userId,
    appId,
    domainId,
  });
  return { removed, hostname: target.hostname };
}

export const reconcilePending = internalAction({
  args: {},
  returns: v.object({ checked: v.number() }),
  handler: async (ctx): Promise<{ checked: number }> => {
    const due: Array<{ userId: Id<"users">; appId: Id<"v2Apps">; domainId: Id<"appDomains"> }> =
      await ctx.runQuery(internal.domains.internal.listDuePending, {
        now: Date.now(),
        limit: 20,
      });
    for (const item of due) {
      await refreshDomainsImpl(ctx, item.userId, item.appId, item.domainId, false).catch(() => {});
    }
    return { checked: due.length };
  },
});

// ---------------------------------------------------------------------------
// Platform-exposed functions (CLI, MCP + MCP App, REST API, SDK, Plugins)
// ---------------------------------------------------------------------------

export const list = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/domains/DomainsView",
    title: "App Domains",
    description: "Interactive custom domain manager for searching, buying, connecting, and refreshing app domains.",
  },
  description: "List custom domains, verification status, DNS records, and search quota for an app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.union(listResultValidator, v.null()),
  handler: (ctx, { userId, appId }) => listAppDomainsView(ctx, userId, appId),
});

export const search = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Search domain availability and annual registration/renewal prices across popular TLDs (keyless, rate limited per user).",
  args: {
    userId: v.id("users"),
    query: v.string(),
    tlds: v.optional(v.array(v.string())),
  },
  returns: searchResultValidator,
  handler: (ctx, { userId, query, tlds }) => searchDomainsImpl(ctx, userId, query, tlds),
});

export const connect = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Connect an existing custom domain to an app. Uses Convex Custom Domains when available and automatically falls back to Free Disposabl Edge Routing with zero gating.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    domain: v.string(),
    routingMode: v.optional(domainRoutingMode),
  },
  returns: presentedAppDomain,
  handler: (ctx, { userId, appId, domain, routingMode }) =>
    connectDomainImpl(ctx, userId, appId, domain, routingMode),
});

export const buy = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Reserve and connect an available domain to an app and return a direct checkout URL to complete registration.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    domain: v.string(),
    maxPriceCents: v.optional(v.number()),
    routingMode: v.optional(domainRoutingMode),
  },
  returns: buyResultValidator,
  handler: (ctx, { userId, appId, domain, maxPriceCents, routingMode }) =>
    buyDomainImpl(ctx, userId, appId, domain, maxPriceCents, routingMode),
});

export const refresh = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Refresh custom domain status by revalidating Convex custom domains and checking live DNS records.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    domainId: v.optional(v.id("appDomains")),
    syncConvex: v.optional(v.boolean()),
  },
  returns: refreshResultValidator,
  handler: (ctx, { userId, appId, domainId, syncConvex }) =>
    refreshDomainsImpl(ctx, userId, appId, domainId, syncConvex ?? false),
});

export const setPrimary = platform.internalMutation({
  platforms: true,
  description: "Mark one of an app's connected custom domains as its primary domain.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), domainId: v.id("appDomains") },
  returns: presentedAppDomain,
  handler: async (ctx, { userId, appId, domainId }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const rows = await ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect();
    const target = rows.find((r) => r._id === domainId && r.userId === userId);
    ensure(target, "Domain not found.", 404);
    for (const row of rows) {
      const want = row._id === domainId;
      if (row.isPrimary !== want) {
        await appDomainMachine.send(ctx, row._id, { type: "SET_PRIMARY", isPrimary: want });
      }
    }
    const updated = await ctx.db.get("appDomains", domainId);
    ensure(updated, "Domain not found.", 404);
    return presentDomain(updated);
  },
});

export const remove = platform.internalAction({
  platforms: true,
  destructive: true,
  description: "Disconnect and remove a custom domain from an app and from Convex.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), domainId: v.id("appDomains") },
  returns: v.object({ removed: v.boolean(), hostname: v.optional(v.string()) }),
  handler: (ctx, { userId, appId, domainId }) => removeDomainImpl(ctx, userId, appId, domainId),
});

import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { env, internalAction, type ActionCtx, type MutationCtx, type QueryCtx } from "../../_generated/server";
import { internalMutation, internalQuery, platform } from "../../functions";
import { appOrigin, ensure } from "../lib/core";
import { v2Domain } from "../../machines";
import schema from "../../schema";
import { v2DomainDnsRecord } from "../../states";
import { readAccount } from "../lib/account";
import {
  checkCloudflareBuyEligibility,
  checkCloudflareDomains,
  CLOUDFLARE_REGISTER_URL,
  registerCloudflareDomain,
  resolveCloudflareAccessToken,
  searchCloudflareDomains,
  upsertCloudflareDnsRecords,
} from "../lib/cloudflare";
import {
  createConvexCustomDomain,
  deleteConvexCustomDomain,
  listConvexCustomDomains,
  resolveAppDeploymentName,
  updateConvexCanonicalUrl,
  validateConvexCustomDomains,
  verifyConvexToken,
} from "../lib/convex";
import {
  buildConvexDnsRecords,
  buildSearchCandidates,
  checkAvailabilityViaDnsThenRdap,
  DEFAULT_TLD_PRICES_CENTS,
  normalizeDomain,
  parseDomainParts,
  primaryVerifiedDomain,
  verifyConvexDnsRecords,
  type DnsRecord,
  type DomainAvailability,
} from "../lib/domains";

export const SEARCH_USER_LIMIT = 30;
export const SEARCH_USER_PERIOD_MS = 10 * MINUTE;
export const SEARCH_GLOBAL_LIMIT = 1000;
export const SEARCH_GLOBAL_PERIOD_MS = 5 * MINUTE;
export const DEFAULT_MAX_BUY_PRICE_CENTS = 2500;
export const VALIDATE_COOLDOWN_MS = MINUTE;

export const domainRateLimiter = new RateLimiter(components.rateLimiter, {
  domainSearchUser: {
    kind: "token bucket",
    rate: SEARCH_USER_LIMIT,
    period: SEARCH_USER_PERIOD_MS,
    capacity: SEARCH_USER_LIMIT,
  },
  domainSearchGlobal: {
    kind: "fixed window",
    rate: SEARCH_GLOBAL_LIMIT,
    period: SEARCH_GLOBAL_PERIOD_MS,
    shards: 4,
  },
});

export async function resetUserDomainSearchLimit(
  ctx: Pick<MutationCtx, "runQuery" | "runMutation" | "meta">,
  userId: Id<"users">,
) {
  await domainRateLimiter.reset(ctx, "domainSearchUser", { key: userId });
}

async function getOwnedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"v2Apps">): Promise<Doc<"v2Apps"> | null> {
  const app = await ctx.db.get("v2Apps", appId);
  return app?.userId === userId ? app : null;
}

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
  purchasable: v.boolean(),
  buyUrl: v.string(),
});

export const searchResultValidator = v.object({
  query: v.string(),
  provider: v.union(v.literal("cloudflare"), v.literal("rdap")),
  buyUrl: v.string(),
  cloudflareConnected: v.boolean(),
  results: v.array(domainSearchOptionValidator),
});

export const presentedDomainValidator = v.object({
  domainId: v.id("v2Domains"),
  appId: v.id("v2Apps"),
  domain: v.string(),
  apexDomain: v.string(),
  isApex: v.boolean(),
  url: v.string(),
  status: v.union(v.literal("unverified"), v.literal("verified")),
  records: v.array(v2DomainDnsRecord),
  dnsAutoConfigured: v.optional(v.boolean()),
  verifiedAt: v.optional(v.number()),
  lastCheckedAt: v.number(),
  createdAt: v.number(),
});

export const listResultValidator = v.object({
  appId: v.id("v2Apps"),
  appSlug: v.string(),
  defaultUrl: v.string(),
  convexConnected: v.boolean(),
  cloudflareConnected: v.boolean(),
  domains: v.array(presentedDomainValidator),
});

export const buyResultValidator = v.object({
  purchased: v.literal(true),
  domainName: v.string(),
  priceCents: v.number(),
  registrationState: v.string(),
  completed: v.boolean(),
  setupPending: v.boolean(),
  setupError: v.optional(v.string()),
  domain: presentedDomainValidator,
});

export const removeResultValidator = v.object({
  removed: v.boolean(),
  domain: v.optional(v.string()),
});

export type PresentedDomain = Infer<typeof presentedDomainValidator>;
export type DomainSearchResult = Infer<typeof searchResultValidator>;
export type DomainsListResult = Infer<typeof listResultValidator>;
export type BuyDomainResult = Infer<typeof buyResultValidator>;

export function presentDomain(
  doc: Doc<"v2Domains">,
  liveRecords?: DnsRecord[],
  dnsAutoConfigured?: boolean,
): PresentedDomain {
  const isVerified = doc.state.kind === "verified";
  const records = liveRecords ?? buildConvexDnsRecords(doc.hostname, doc.deploymentName, isVerified);
  return {
    domainId: doc._id,
    appId: doc.appId,
    domain: doc.hostname,
    apexDomain: doc.apexDomain,
    isApex: doc.isApex,
    url: `https://${doc.hostname}`,
    status: doc.state.kind,
    records,
    ...(dnsAutoConfigured !== undefined ? { dnsAutoConfigured } : {}),
    ...(doc.state.kind === "verified" ? { verifiedAt: doc.state.verifiedAt } : {}),
    lastCheckedAt: doc.state.lastCheckedAt,
    createdAt: doc._creationTime,
  };
}

function formatRetryWait(retryAfterMs?: number): string {
  const sec = Math.max(1, Math.ceil((retryAfterMs ?? 60_000) / 1000));
  return sec >= 60 ? `${Math.ceil(sec / 60)} min` : `${sec}s`;
}

function formatConvexDomainError(op: { proPlanRequired: boolean; authRevoked: boolean; reason: string }): ConvexError<string> {
  if (op.proPlanRequired) {
    return new ConvexError(
      "Custom domains require a Convex Pro plan. Upgrade your Convex team at https://dashboard.convex.dev/team/settings/billing and try again.",
    );
  }
  if (op.authRevoked) {
    return new ConvexError(
      "Convex authorization expired. Reconnect Convex via v2/connections/startFlow and try again.",
    );
  }
  return new ConvexError(`Convex custom domain error: ${op.reason}`);
}

const primaryVerifiedRefValidator = v.union(
  v.object({ hostname: v.string(), verifiedAt: v.number() }),
  v.null(),
);

async function findOtherPrimaryVerified(
  ctx: QueryCtx,
  appId: Id<"v2Apps">,
  excludeHostname: string,
): Promise<{ hostname: string; verifiedAt: number } | null> {
  const rows = await ctx.db
    .query("v2Domains")
    .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId))
    .collect();
  const best = primaryVerifiedDomain(rows.filter((r) => r.hostname !== excludeHostname));
  return best ? { hostname: best.hostname, verifiedAt: best.state.verifiedAt } : null;
}

function resolveCanonicalTarget(
  verificationTime: number,
  otherPrimary: { hostname: string; verifiedAt: number } | null,
): { effectiveVerifiedAt: number; shouldUpdateCanonical: boolean } {
  if (!otherPrimary) {
    return { effectiveVerifiedAt: verificationTime, shouldUpdateCanonical: true };
  }
  if (verificationTime >= otherPrimary.verifiedAt) {
    return {
      effectiveVerifiedAt: Math.max(verificationTime, otherPrimary.verifiedAt + 1),
      shouldUpdateCanonical: true,
    };
  }
  return { effectiveVerifiedAt: verificationTime, shouldUpdateCanonical: false };
}

// --- Internal DB & Rate-Limit Primitives ---

export const consumeSearchQuota = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const userStatus = await domainRateLimiter.limit(ctx, "domainSearchUser", { key: userId });
    if (!userStatus.ok) {
      throw new ConvexError(
        `Domain search rate limit reached. Try again in ${formatRetryWait(userStatus.retryAfter)}.`,
      );
    }
    const globalStatus = await domainRateLimiter.limit(ctx, "domainSearchGlobal");
    if (!globalStatus.ok) {
      throw new ConvexError(
        `Domain search is temporarily busy. Try again in ${formatRetryWait(globalStatus.retryAfter)}.`,
      );
    }
    return null;
  },
});

export const getLinkContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("v2Apps"), hostname: v.string() },
  returns: v.union(
    v.object({
      app: schema.doc("v2Apps"),
      account: v.union(schema.doc("v2Connections"), v.null()),
      existing: v.union(schema.doc("v2Domains"), v.null()),
      conflictOtherApp: v.boolean(),
      otherPrimaryVerified: primaryVerifiedRefValidator,
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId, hostname }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [account, existing, byHostRows, otherPrimaryVerified] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db
        .query("v2Domains")
        .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId).eq("hostname", hostname))
        .first(),
      ctx.db.query("v2Domains").withIndex("by_hostname", (q) => q.eq("hostname", hostname)).collect(),
      findOtherPrimaryVerified(ctx, appId, hostname),
    ]);
    const conflictOtherApp = byHostRows.some(
      (row) =>
        (row.appId !== appId || row.userId !== userId) &&
        (row.state.kind === "verified" || row.userId === userId),
    );
    return { app, account, existing, conflictOtherApp, otherPrimaryVerified };
  },
});

export const getRemoveContext = internalQuery({
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    hostname: v.optional(v.string()),
    domainId: v.optional(v.id("v2Domains")),
  },
  returns: v.union(
    v.object({
      domain: schema.doc("v2Domains"),
      account: v.union(schema.doc("v2Connections"), v.null()),
      otherPrimaryVerified: primaryVerifiedRefValidator,
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId, hostname, domainId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    let doc: Doc<"v2Domains"> | null = null;
    if (domainId) {
      const byId = await ctx.db.get("v2Domains", domainId);
      if (byId && byId.userId === userId && byId.appId === appId) doc = byId;
    } else if (hostname) {
      const byHost = await ctx.db
        .query("v2Domains")
        .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId).eq("hostname", hostname))
        .first();
      if (byHost && byHost.userId === userId) doc = byHost;
    }
    if (!doc) return null;
    const [account, otherPrimaryVerified] = await Promise.all([
      readAccount(ctx, userId),
      findOtherPrimaryVerified(ctx, appId, doc.hostname),
    ]);
    return { domain: doc, account, otherPrimaryVerified };
  },
});

export const getScheduledContext = internalQuery({
  args: { domainId: v.id("v2Domains") },
  returns: v.union(
    v.object({
      domain: schema.doc("v2Domains"),
      account: v.union(schema.doc("v2Connections"), v.null()),
      otherPrimaryVerified: primaryVerifiedRefValidator,
    }),
    v.null(),
  ),
  handler: async (ctx, { domainId }) => {
    const domain = await ctx.db.get("v2Domains", domainId);
    if (!domain || domain.state.kind !== "unverified") return null;
    const [account, otherPrimaryVerified] = await Promise.all([
      readAccount(ctx, domain.userId),
      findOtherPrimaryVerified(ctx, domain.appId, domain.hostname),
    ]);
    return { domain, account, otherPrimaryVerified };
  },
});

export const upsertLinkState = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    hostname: v.string(),
    apexDomain: v.string(),
    isApex: v.boolean(),
    deploymentName: v.string(),
    verifiedAt: v.optional(v.number()),
  },
  returns: schema.doc("v2Domains"),
  handler: async (ctx, args) => {
    ensure(await getOwnedApp(ctx, args.userId, args.appId), "App not found.", 404);
    const [existing, byHostRows] = await Promise.all([
      ctx.db
        .query("v2Domains")
        .withIndex("by_appId_and_hostname", (q) =>
          q.eq("appId", args.appId).eq("hostname", args.hostname),
        )
        .first(),
      ctx.db
        .query("v2Domains")
        .withIndex("by_hostname", (q) => q.eq("hostname", args.hostname))
        .collect(),
    ]);

    const conflictOtherApp = byHostRows.some(
      (row) =>
        (row.appId !== args.appId || row.userId !== args.userId) &&
        (row.state.kind === "verified" || row.userId === args.userId),
    );
    if (conflictOtherApp) {
      throw new ConvexError(`"${args.hostname}" is already linked to another app.`);
    }

    const purgeForeignUnverified = async (keepId: Id<"v2Domains">) => {
      for (const row of byHostRows) {
        if (row._id !== keepId && row.state.kind === "unverified") {
          await v2Domain.purge(ctx, row._id, { force: true });
        }
      }
    };

    if (existing) {
      if (existing.state.kind === "verified") {
        return existing;
      }
      if (args.verifiedAt !== undefined) {
        await v2Domain.send(ctx, existing._id, { type: "MARK_VERIFIED", verifiedAt: args.verifiedAt });
        await purgeForeignUnverified(existing._id);
      } else {
        await v2Domain.send(ctx, existing._id, { type: "SYNC_UNVERIFIED" });
      }
      const updated = await ctx.db.get("v2Domains", existing._id);
      ensure(updated, "Domain not found after update.", 500);
      return updated;
    }

    const base = {
      userId: args.userId,
      appId: args.appId,
      hostname: args.hostname,
      apexDomain: args.apexDomain,
      isApex: args.isApex,
      deploymentName: args.deploymentName,
    };
    const created =
      args.verifiedAt !== undefined
        ? await v2Domain.create(ctx, base, { type: "LINK_VERIFIED", verifiedAt: args.verifiedAt })
        : await v2Domain.create(ctx, base, { type: "LINK" });
    if (args.verifiedAt !== undefined) {
      await purgeForeignUnverified(created.id);
    }
    const row = await ctx.db.get("v2Domains", created.id);
    ensure(row, "Failed to load newly linked domain.", 500);
    return row;
  },
});

export const markVerifiedIfUnverified = internalMutation({
  args: { domainId: v.id("v2Domains"), verifiedAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { domainId, verifiedAt }) => {
    const doc = await ctx.db.get("v2Domains", domainId);
    if (!doc) return false;
    const res = await v2Domain.trySend(ctx, domainId, { type: "MARK_VERIFIED", verifiedAt });
    if (res.status === "done") {
      const sameHost = await ctx.db
        .query("v2Domains")
        .withIndex("by_hostname", (q) => q.eq("hostname", doc.hostname))
        .collect();
      for (const row of sameHost) {
        if (row._id !== domainId && row.state.kind === "unverified") {
          await v2Domain.purge(ctx, row._id, { force: true });
        }
      }
      return true;
    }
    return false;
  },
});

export const purgeUnverifiedDomain = internalMutation({
  args: { userId: v.id("users"), appId: v.id("v2Apps"), domainId: v.id("v2Domains") },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, domainId }) => {
    const doc = await ctx.db.get("v2Domains", domainId);
    if (!doc || doc.userId !== userId || doc.appId !== appId) return false;
    if (doc.state.kind === "verified") {
      throw new ConvexError("Verified domains cannot be deleted.");
    }
    await v2Domain.purge(ctx, domainId, { force: true });
    return true;
  },
});

// --- Background Timer Verification ---

export const verifyScheduled = internalAction({
  args: { domainId: v.id("v2Domains") },
  returns: v.null(),
  handler: async (ctx, { domainId }) => {
    const data = await ctx.runQuery(internal.v2.domains.internal.getScheduledContext, { domainId });
    if (!data || !data.account?.convex) return null;
    const tokenRes = await verifyConvexToken(data.domain.userId, data.account.convex).catch(() => null);
    if (!tokenRes?.ok) return null;

    // Check read-only custom domains first so we skip Convex's tightly rate-limited
    // validate_custom_domains endpoint whenever Convex has already verified the domain.
    const initialList = await listConvexCustomDomains(tokenRes.data, data.domain.deploymentName).catch(
      () => null,
    );
    if (!initialList?.ok) return null;
    let match = initialList.data.find(
      (d) =>
        d.domain.toLowerCase() === data.domain.hostname &&
        d.requestDestination === "convexSite",
    );
    if (!match) return null;
    if (match.verificationTime === null || match.verificationTime === undefined) {
      await validateConvexCustomDomains(tokenRes.data, data.domain.deploymentName).catch(() => null);
      const listed = await listConvexCustomDomains(tokenRes.data, data.domain.deploymentName).catch(
        () => null,
      );
      if (!listed?.ok) return null;
      match = listed.data.find(
        (d) =>
          d.domain.toLowerCase() === data.domain.hostname &&
          d.requestDestination === "convexSite",
      );
    }
    if (match?.verificationTime !== null && match?.verificationTime !== undefined) {
      const { effectiveVerifiedAt, shouldUpdateCanonical } = resolveCanonicalTarget(
        match.verificationTime,
        data.otherPrimaryVerified,
      );
      if (shouldUpdateCanonical) {
        const canonRes = await updateConvexCanonicalUrl(
          tokenRes.data,
          data.domain.deploymentName,
          `https://${data.domain.hostname}`,
          "convexSite",
        );
        // Keep domain in unverified so the backoff RECHECK timer retries until CONVEX_SITE_URL updates.
        if (!canonRes.ok) return null;
      }
      await ctx.runMutation(internal.v2.domains.internal.markVerifiedIfUnverified, {
        domainId,
        verifiedAt: effectiveVerifiedAt,
      });
    }
    return null;
  },
});

// --- Cloudflare Auth Helper (user OAuth; read-only API token fallback for search only) ---

type CloudflareSession = {
  accountId: string;
  accessToken: string;
  source: "user" | "api_token";
  refresh?: () => Promise<string | null>;
};

async function resolveCloudflareSession(
  ctx: ActionCtx,
  userId: Id<"users">,
  account: Doc<"v2Connections"> | null,
  opts: { allowApiTokenFallback: boolean },
): Promise<CloudflareSession | null> {
  if (account?.cloudflare) {
    let currentConn = account.cloudflare;
    const onRefresh = async (update: { accessToken: string; refreshToken?: string; expiresAt?: number }) => {
      const updated = await ctx.runMutation(internal.v2.connections.internal.updateCloudflareTokens, {
        userId,
        accountId: currentConn.accountId,
        expectedAccessToken: currentConn.accessToken,
        ...update,
      });
      if (updated) {
        currentConn = {
          ...currentConn,
          accessToken: update.accessToken,
          ...(update.refreshToken !== undefined ? { refreshToken: update.refreshToken } : {}),
          ...(update.expiresAt !== undefined ? { expiresAt: update.expiresAt } : {}),
        };
      }
    };
    const initialAccessToken = await resolveCloudflareAccessToken(
      userId,
      currentConn,
      onRefresh,
    ).catch(() => null);
    if (initialAccessToken) {
      let currentAccessToken = initialAccessToken;
      return {
        accountId: currentConn.accountId,
        get accessToken() {
          return currentAccessToken;
        },
        source: "user",
        refresh: async () => {
          const next = await resolveCloudflareAccessToken(userId, currentConn, onRefresh, {
            forceRefresh: true,
          });
          if (next) currentAccessToken = next;
          return next;
        },
      };
    }
  }

  if (!opts.allowApiTokenFallback) return null;
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim();
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  if (!apiToken || !accountId) return null;

  return {
    accountId,
    accessToken: apiToken,
    source: "api_token",
  };
}

// --- Core Implementations ---

export async function listAppDomainsView(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
): Promise<DomainsListResult | null> {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  const [rows, account] = await Promise.all([
    ctx.db.query("v2Domains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect(),
    readAccount(ctx, userId),
  ]);
  const appSlug = app.state.slug;
  const domains = rows
    .map((row) => presentDomain(row))
    .sort(
      (a, b) =>
        Number(b.status === "verified") - Number(a.status === "verified") ||
        (b.verifiedAt ?? 0) - (a.verifiedAt ?? 0) ||
        b.createdAt - a.createdAt ||
        b.domain.localeCompare(a.domain),
    );
  return {
    appId,
    appSlug,
    defaultUrl: appOrigin(appSlug),
    convexConnected: Boolean(account?.convex),
    cloudflareConnected: Boolean(account?.cloudflare),
    domains,
  };
}

export async function searchDomainsImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  queryText: string,
  tlds?: string[],
): Promise<DomainSearchResult> {
  const candidates = buildSearchCandidates(queryText, tlds);
  await ctx.runMutation(internal.v2.domains.internal.consumeSearchQuota, { userId });

  const account = await ctx.runQuery(internal.v2.connections.internal.getAccountRow, { userId });
  const cfSession = await resolveCloudflareSession(ctx, userId, account, { allowApiTokenFallback: true });
  const domainNames = candidates.map((c) => c.domain);

  let cfMap = cfSession
    ? await checkCloudflareDomains(
        cfSession.accountId,
        cfSession.accessToken,
        domainNames,
        cfSession.refresh,
      )
    : null;
  if (!cfMap && cfSession) {
    cfMap = await searchCloudflareDomains(
      cfSession.accountId,
      cfSession.accessToken,
      queryText.trim(),
      candidates.map((c) => c.tld),
      candidates.length,
      cfSession.refresh,
    );
  }

  let usedCloudflare = false;

  const results = await Promise.all(
    candidates.map(async ({ domain, tld }) => {
      const fallbackPrice = DEFAULT_TLD_PRICES_CENTS[tld] ?? null;
      const cf = cfMap?.get(domain.toLowerCase());
      if (cf && cf.supported) {
        usedCloudflare = true;
        return {
          domain,
          tld,
          available: cf.available,
          priceCents: cf.priceCents ?? fallbackPrice?.regCents ?? null,
          renewalPriceCents: cf.renewalPriceCents ?? fallbackPrice?.renewCents ?? null,
          currency: "USD" as const,
          premium: cf.premium,
          purchasable: cf.available === "available",
          buyUrl: CLOUDFLARE_REGISTER_URL,
        };
      }

      const probed = await checkAvailabilityViaDnsThenRdap(domain, tld);
      const available: DomainAvailability = probed.available;
      return {
        domain,
        tld,
        available,
        priceCents: fallbackPrice?.regCents ?? null,
        renewalPriceCents: fallbackPrice?.renewCents ?? null,
        currency: "USD" as const,
        premium: false,
        purchasable: available === "available",
        buyUrl: CLOUDFLARE_REGISTER_URL,
      };
    }),
  );

  return {
    query: queryText.trim(),
    provider: usedCloudflare ? "cloudflare" : "rdap",
    buyUrl: CLOUDFLARE_REGISTER_URL,
    cloudflareConnected: Boolean(account?.cloudflare),
    results,
  };
}

export async function linkDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  rawDomain: string,
): Promise<PresentedDomain> {
  const hostname = normalizeDomain(rawDomain);
  const parts = parseDomainParts(hostname);

  const linkCtx = await ctx.runQuery(internal.v2.domains.internal.getLinkContext, {
    userId,
    appId,
    hostname,
  });
  ensure(linkCtx, "App not found.", 404);
  if (linkCtx.conflictOtherApp) {
    throw new ConvexError(`"${hostname}" is already linked to another app.`);
  }

  // Already permanently verified: idempotent read, no mutation or remote write needed.
  if (linkCtx.existing?.state.kind === "verified") {
    return presentDomain(linkCtx.existing);
  }

  ensure(
    linkCtx.account?.convex,
    'Convex is not connected. Call v2/connections/startFlow with provider="convex" first.',
    400,
  );
  const tokenRes = await verifyConvexToken(userId, linkCtx.account.convex);
  if (!tokenRes.ok) throw new ConvexError(tokenRes.message);
  const token = tokenRes.data;

  const depRes = await resolveAppDeploymentName(token, linkCtx.app);
  if (!depRes.ok) throw new ConvexError(depRes.message);
  const deploymentName = depRes.data;

  // Check read-only custom domains first (surfaces auth or Pro-plan blocks before creating).
  const preList = await listConvexCustomDomains(token, deploymentName);
  if (!preList.ok) throw formatConvexDomainError(preList);
  const preMatch = preList.data.find(
    (d) => d.domain.toLowerCase() === hostname && d.requestDestination === "convexSite",
  );
  const alreadyOnConvex = Boolean(preMatch);
  const alreadyVerifiedOnConvex =
    preMatch?.verificationTime !== null && preMatch?.verificationTime !== undefined;

  if (!alreadyOnConvex) {
    const created = await createConvexCustomDomain(token, deploymentName, hostname, "convexSite");
    if (!created.ok) throw formatConvexDomainError(created);
  }

  // If the user connected Cloudflare OAuth and owns the apex zone, auto-upsert the Convex DNS records.
  let dnsAutoConfigured: boolean | undefined;
  let dnsChanged = false;
  if (!alreadyVerifiedOnConvex && linkCtx.account?.cloudflare) {
    const cfSession = await resolveCloudflareSession(ctx, userId, linkCtx.account, {
      allowApiTokenFallback: false,
    });
    if (cfSession) {
      const records = buildConvexDnsRecords(hostname, deploymentName, false);
      const upserted = await upsertCloudflareDnsRecords(
        cfSession.accountId,
        cfSession.accessToken,
        parts.apexDomain,
        records,
        cfSession.refresh,
      ).catch(() => ({ configured: false, changed: false }));
      if (upserted.configured) dnsAutoConfigured = true;
      if (upserted.changed) dnsChanged = true;
    }
  }

  // Convex rate-limits POST /validate_custom_domains (~1 req / 4 min). Skip it when Convex
  // already reports verified or when this unverified domain was already validated within VALIDATE_COOLDOWN_MS.
  let match = preMatch;
  let ranValidate = false;
  if (!alreadyVerifiedOnConvex) {
    const withinCooldown =
      alreadyOnConvex &&
      !dnsChanged &&
      linkCtx.existing?.state.kind === "unverified" &&
      Date.now() - linkCtx.existing.state.lastCheckedAt < VALIDATE_COOLDOWN_MS;
    if (!withinCooldown) {
      ranValidate = true;
      const validated = await validateConvexCustomDomains(token, deploymentName);
      if (!validated.ok && (validated.proPlanRequired || validated.authRevoked)) {
        throw formatConvexDomainError(validated);
      }

      const listed = await listConvexCustomDomains(token, deploymentName);
      if (!listed.ok) throw formatConvexDomainError(listed);

      match = listed.data.find(
        (d) => d.domain.toLowerCase() === hostname && d.requestDestination === "convexSite",
      );
    }
  }

  const rawVerifiedAt = match?.verificationTime ?? undefined;
  if (
    rawVerifiedAt === undefined &&
    !ranValidate &&
    linkCtx.existing?.state.kind === "unverified"
  ) {
    const liveRecords = await verifyConvexDnsRecords(
      buildConvexDnsRecords(hostname, deploymentName, false),
    );
    return presentDomain(linkCtx.existing, liveRecords, dnsAutoConfigured);
  }

  let verifiedAt: number | undefined;
  let canonicalFailure: { proPlanRequired: boolean; authRevoked: boolean; reason: string } | null = null;
  if (rawVerifiedAt !== undefined) {
    const { effectiveVerifiedAt, shouldUpdateCanonical } = resolveCanonicalTarget(
      rawVerifiedAt,
      linkCtx.otherPrimaryVerified,
    );
    if (shouldUpdateCanonical) {
      const canonRes = await updateConvexCanonicalUrl(
        token,
        deploymentName,
        `https://${hostname}`,
        "convexSite",
      );
      if (canonRes.ok) {
        verifiedAt = effectiveVerifiedAt;
      } else {
        canonicalFailure = canonRes;
      }
    } else {
      verifiedAt = effectiveVerifiedAt;
    }
  }

  const saved: Doc<"v2Domains"> = await ctx.runMutation(internal.v2.domains.internal.upsertLinkState, {
    userId,
    appId,
    hostname,
    apexDomain: parts.apexDomain,
    isApex: parts.isApex,
    deploymentName,
    ...(verifiedAt !== undefined ? { verifiedAt } : {}),
  });

  if (canonicalFailure) {
    throw formatConvexDomainError(canonicalFailure);
  }

  if (saved.state.kind === "verified") {
    return presentDomain(saved, undefined, dnsAutoConfigured);
  }

  const liveRecords = await verifyConvexDnsRecords(buildConvexDnsRecords(hostname, deploymentName, false));
  return presentDomain(saved, liveRecords, dnsAutoConfigured);
}

export async function buyDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  rawDomain: string,
  opts?: { maxPriceCents?: number; autoRenew?: boolean },
): Promise<BuyDomainResult> {
  const hostname = normalizeDomain(rawDomain);
  const parts = parseDomainParts(hostname);
  const maxPriceCents = opts?.maxPriceCents ?? DEFAULT_MAX_BUY_PRICE_CENTS;
  ensure(
    Number.isFinite(maxPriceCents) && maxPriceCents > 0,
    "maxPriceCents must be a positive number.",
    400,
  );

  const linkCtx = await ctx.runQuery(internal.v2.domains.internal.getLinkContext, {
    userId,
    appId,
    hostname,
  });
  ensure(linkCtx, "App not found.", 404);
  if (linkCtx.conflictOtherApp) {
    throw new ConvexError(`"${hostname}" is already linked to another app.`);
  }
  if (linkCtx.existing?.state.kind === "verified") {
    throw new ConvexError(`"${hostname}" is already verified on this app.`);
  }

  ensure(
    linkCtx.account?.cloudflare,
    'Cloudflare is not connected. Call v2/connections/startFlow with provider="cloudflare" first.',
    400,
  );
  const cfSession = await resolveCloudflareSession(ctx, userId, linkCtx.account, {
    allowApiTokenFallback: false,
  });
  ensure(
    cfSession,
    'Cloudflare authorization expired. Reconnect Cloudflare via v2/connections/startFlow with provider="cloudflare".',
    400,
  );

  ensure(
    linkCtx.account?.convex,
    'Convex is not connected. Call v2/connections/startFlow with provider="convex" first.',
    400,
  );
  const tokenRes = await verifyConvexToken(userId, linkCtx.account.convex);
  if (!tokenRes.ok) throw new ConvexError(tokenRes.message);
  const convexToken = tokenRes.data;

  const depRes = await resolveAppDeploymentName(convexToken, linkCtx.app);
  if (!depRes.ok) throw new ConvexError(depRes.message);
  const deploymentName = depRes.data;

  // 1. Verify availability and at-cost price on Cloudflare before touching Convex.
  const { priceCents, accessToken: freshCfToken } = await checkCloudflareBuyEligibility(
    cfSession.accountId,
    cfSession.accessToken,
    parts.apexDomain,
    maxPriceCents,
    cfSession.refresh,
  );

  // 2. Authoritatively confirm Convex Pro custom-domain eligibility BEFORE charging Cloudflare.
  const preList = await listConvexCustomDomains(convexToken, deploymentName);
  if (!preList.ok) throw formatConvexDomainError(preList);
  const alreadyOnConvex = preList.data.some(
    (d) => d.domain.toLowerCase() === hostname && d.requestDestination === "convexSite",
  );
  let createdOnConvex = false;
  if (!alreadyOnConvex) {
    const created = await createConvexCustomDomain(convexToken, deploymentName, hostname, "convexSite");
    if (!created.ok) throw formatConvexDomainError(created);
    createdOnConvex = !created.data.alreadyExists;
  }

  // 3. Register the apex domain at cost on the user's connected Cloudflare account.
  // Only roll back Convex on definitive pre-registration failures (4xx or workflow failed) so ambiguous timeouts/5xx never delete an active setup.
  const reg = await registerCloudflareDomain(
    cfSession.accountId,
    freshCfToken,
    parts.apexDomain,
    opts?.autoRenew ?? false,
  );
  if (!reg.ok) {
    if (createdOnConvex && reg.definitive) {
      await deleteConvexCustomDomain(convexToken, deploymentName, hostname, "convexSite").catch(
        () => null,
      );
    }
    throw new ConvexError(reg.message);
  }

  // 4. Persist the purchased domain immediately so a transient setup failure never loses track of a paid registration.
  const savedRow: Doc<"v2Domains"> = await ctx.runMutation(
    internal.v2.domains.internal.upsertLinkState,
    {
      userId,
      appId,
      hostname,
      apexDomain: parts.apexDomain,
      isApex: parts.isApex,
      deploymentName,
    },
  );

  // 5. Link to Convex, auto-upsert Cloudflare DNS records, and update CONVEX_SITE_URL once verified.
  try {
    const domain = await linkDomainImpl(ctx, userId, appId, hostname);
    return {
      purchased: true,
      domainName: reg.domainName,
      priceCents,
      registrationState: reg.registrationState,
      completed: reg.completed,
      setupPending: false,
      domain,
    };
  } catch (err) {
    const reason =
      err instanceof ConvexError && typeof err.data === "string" && err.data.trim()
        ? err.data.trim()
        : err instanceof Error && err.message.trim()
          ? err.message.trim()
          : "automatic setup did not finish";
    return {
      purchased: true,
      domainName: reg.domainName,
      priceCents,
      registrationState: reg.registrationState,
      completed: reg.completed,
      setupPending: true,
      setupError: `Domain was purchased on Cloudflare, but automatic setup is still pending (${reason}). Re-run v2/domains/link for ${hostname} to finish DNS setup and verification.`,
      domain: presentDomain(savedRow),
    };
  }
}

export async function removeDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  opts: { domain?: string; domainId?: Id<"v2Domains"> },
): Promise<Infer<typeof removeResultValidator>> {
  const hostname = opts.domain !== undefined ? normalizeDomain(opts.domain) : undefined;
  ensure(hostname || opts.domainId, "Provide domain or domainId to remove.", 400);

  const removeCtx = await ctx.runQuery(internal.v2.domains.internal.getRemoveContext, {
    userId,
    appId,
    ...(hostname ? { hostname } : {}),
    ...(opts.domainId ? { domainId: opts.domainId } : {}),
  });
  if (!removeCtx) return { removed: false };

  const { domain: row, account, otherPrimaryVerified } = removeCtx;
  if (row.state.kind === "verified") {
    throw new ConvexError("Verified domains cannot be deleted.");
  }

  // Fail closed: require a live Convex verification check before deleting so a newly verified domain can never be removed.
  ensure(
    account?.convex,
    'Convex is not connected. Reconnect Convex via v2/connections/startFlow with provider="convex" before removing this domain.',
    400,
  );
  const tokenRes = await verifyConvexToken(userId, account.convex);
  if (!tokenRes.ok) throw new ConvexError(tokenRes.message);

  const listed = await listConvexCustomDomains(tokenRes.data, row.deploymentName);
  if (!listed.ok) throw formatConvexDomainError(listed);
  const match = listed.data.find(
    (d) => d.domain.toLowerCase() === row.hostname && d.requestDestination === "convexSite",
  );
  if (match?.verificationTime !== null && match?.verificationTime !== undefined) {
    const { effectiveVerifiedAt, shouldUpdateCanonical } = resolveCanonicalTarget(
      match.verificationTime,
      otherPrimaryVerified,
    );
    const canonOk = shouldUpdateCanonical
      ? (
          await updateConvexCanonicalUrl(
            tokenRes.data,
            row.deploymentName,
            `https://${row.hostname}`,
            "convexSite",
          )
        ).ok
      : true;
    if (canonOk) {
      await ctx.runMutation(internal.v2.domains.internal.markVerifiedIfUnverified, {
        domainId: row._id,
        verifiedAt: effectiveVerifiedAt,
      });
    }
    throw new ConvexError("Verified domains cannot be deleted.");
  }
  if (match) {
    const deleted = await deleteConvexCustomDomain(
      tokenRes.data,
      row.deploymentName,
      row.hostname,
      "convexSite",
    );
    if (!deleted.ok) throw formatConvexDomainError(deleted);
  }

  const removed = await ctx.runMutation(internal.v2.domains.internal.purgeUnverifiedDomain, {
    userId,
    appId,
    domainId: row._id,
  });
  return { removed, domain: row.hostname };
}

// --- Platform-Exposed Operations (CLI, MCP + MCP App, REST API, SDK, Plugins) ---

export const list = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/domains/DomainsView",
    title: "App Domains",
    description: "Search available domains on Cloudflare and link custom domains to your Convex deployment.",
  },
  description: "List custom domains, verification status, and required Convex DNS records for an app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.union(listResultValidator, v.null()),
  handler: (ctx, { userId, appId }) => listAppDomainsView(ctx, userId, appId),
});

export const search = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Search domain availability and at-cost annual prices via Cloudflare Registrar with a direct Cloudflare buy link.",
  args: {
    userId: v.id("users"),
    query: v.string(),
    tlds: v.optional(v.array(v.string())),
  },
  returns: searchResultValidator,
  handler: (ctx, { userId, query, tlds }) => searchDomainsImpl(ctx, userId, query, tlds),
});

export const link = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Idempotently link a custom domain to an app's Convex deployment (or check live verification status), auto-configure DNS if Cloudflare OAuth is connected, update CONVEX_SITE_URL when verified, and return required DNS records.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    domain: v.string(),
  },
  returns: presentedDomainValidator,
  handler: (ctx, { userId, appId, domain }) => linkDomainImpl(ctx, userId, appId, domain),
});

export const buy = platform.internalAction({
  platforms: true,
  description:
    "Purchase an available domain at-cost via your connected Cloudflare OAuth account (after checking Convex Pro eligibility), link it to your app's Convex deployment, and auto-configure DNS records.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    domain: v.string(),
    maxPriceCents: v.optional(v.number()),
    autoRenew: v.optional(v.boolean()),
  },
  returns: buyResultValidator,
  handler: (ctx, { userId, appId, domain, maxPriceCents, autoRenew }) =>
    buyDomainImpl(ctx, userId, appId, domain, { maxPriceCents, autoRenew }),
});

export const remove = platform.internalAction({
  platforms: true,
  destructive: true,
  description:
    "Delete an unverified custom domain from an app and Convex. Verified domains cannot be deleted.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    domain: v.optional(v.string()),
    domainId: v.optional(v.id("v2Domains")),
  },
  returns: removeResultValidator,
  handler: (ctx, { userId, appId, domain, domainId }) =>
    removeDomainImpl(ctx, userId, appId, { domain, domainId }),
});

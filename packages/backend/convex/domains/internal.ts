import { MINUTE, RateLimiter } from "@convex-dev/rate-limiter";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import {
  env,
  internalAction,
  type ActionCtx,
  type MutationCtx,
  type QueryCtx,
} from "../_generated/server";
import { getOwnedApp } from "../apps/access";
import { internalMutation, internalQuery, platform } from "../functions";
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
  appConvex,
  createConvexCustomDomain,
  deleteConvexCustomDomain,
  listConvexCustomDomains,
  updateConvexCanonicalUrl,
  validateConvexCustomDomains,
  verifyConvexToken,
  type ConvexCustomDomain,
} from "../lib/convex";
import { appOrigin, ensure } from "../lib/core";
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
import { domainMachine } from "../machines";
import schema from "../schema";
import { domainDnsRecord } from "../states";

export const SEARCH_USER_LIMIT = 30,
  SEARCH_USER_PERIOD_MS = 10 * MINUTE,
  SEARCH_GLOBAL_LIMIT = 1000,
  SEARCH_GLOBAL_PERIOD_MS = 5 * MINUTE;
export const DEFAULT_MAX_BUY_PRICE_CENTS = 2500,
  VALIDATE_COOLDOWN_MS = MINUTE;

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

export const resetUserDomainSearchLimit = async (
  ctx: Pick<MutationCtx, "runQuery" | "runMutation" | "meta">,
  userId: Id<"users">,
) => {
  await domainRateLimiter.reset(ctx, "domainSearchUser", { key: userId });
};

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
  domainId: v.id("domains"),
  appId: v.id("apps"),
  domain: v.string(),
  apexDomain: v.string(),
  isApex: v.boolean(),
  url: v.string(),
  status: v.union(v.literal("unverified"), v.literal("verified")),
  records: v.array(domainDnsRecord),
  dnsAutoConfigured: v.optional(v.boolean()),
  verifiedAt: v.optional(v.number()),
  lastCheckedAt: v.number(),
  createdAt: v.number(),
});
export const listResultValidator = v.object({
  appId: v.id("apps"),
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

type PrimaryVerifiedRef = { hostname: string; verifiedAt: number } | null;
type DomainErr = { proPlanRequired: boolean; authRevoked: boolean; reason: string };
const primaryVerifiedRefValidator = v.union(
  v.object({ hostname: v.string(), verifiedAt: v.number() }),
  v.null(),
);

export function presentDomain(
  doc: Doc<"domains">,
  liveRecords?: DnsRecord[],
  dnsAutoConfigured?: boolean,
): PresentedDomain {
  const records =
    liveRecords ??
    buildConvexDnsRecords(doc.hostname, doc.deploymentName, doc.state.kind === "verified");
  return {
    domainId: doc._id,
    appId: doc.appId,
    domain: doc.hostname,
    apexDomain: doc.apexDomain,
    isApex: doc.isApex,
    url: `https://${doc.hostname}`,
    status: doc.state.kind,
    records,
    ...(dnsAutoConfigured !== undefined && { dnsAutoConfigured }),
    ...(doc.state.kind === "verified" && { verifiedAt: doc.state.verifiedAt }),
    lastCheckedAt: doc.state.lastCheckedAt,
    createdAt: doc._creationTime,
  };
}

const formatRetryWait = (ms?: number) => {
  const s = Math.max(1, Math.ceil((ms ?? 60_000) / 1000));
  return s >= 60 ? `${Math.ceil(s / 60)} min` : `${s}s`;
};
const formatConvexDomainError = (op: DomainErr) =>
  new ConvexError(
    op.proPlanRequired
      ? "Custom domains require a Convex Pro plan. Upgrade your Convex team at https://dashboard.convex.dev/team/settings/billing and try again."
      : op.authRevoked
        ? "Convex authorization expired. Reconnect Convex via connections/startFlow and try again."
        : `Convex custom domain error: ${op.reason}`,
  );
const findConvexSiteDomain = (domains: readonly ConvexCustomDomain[], hostname: string) =>
  domains.find((d) => d.domain.toLowerCase() === hostname && d.requestDestination === "convexSite");
const requireAppDeploymentName = (app: Doc<"apps">) => {
  const cx = appConvex(app);
  ensure(
    cx,
    "App is still provisioning its Convex deployment. Wait until the app is ready before linking a domain.",
  );
  return cx.deploymentName;
};
const hasOtherAppConflict = (
  rows: readonly Doc<"domains">[],
  appId: Id<"apps">,
  userId: Id<"users">,
) =>
  rows.some(
    (r) =>
      (r.appId !== appId || r.userId !== userId) &&
      (r.state.kind === "verified" || r.userId === userId),
  );
const readAppDomains = (ctx: Pick<QueryCtx, "db">, appId: Id<"apps">) =>
  ctx.db
    .query("domains")
    .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId))
    .collect();
const readHostDomains = (ctx: Pick<QueryCtx, "db">, hostname: string) =>
  ctx.db
    .query("domains")
    .withIndex("by_hostname", (q) => q.eq("hostname", hostname))
    .collect();
const readAppHostDomain = (ctx: Pick<QueryCtx, "db">, appId: Id<"apps">, hostname: string) =>
  ctx.db
    .query("domains")
    .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId).eq("hostname", hostname))
    .first();

async function requireConvexToken(
  userId: Id<"users">,
  account: Doc<"connections"> | null,
  missingMsg: string,
) {
  ensure(account?.convex, missingMsg, 400);
  const res = await verifyConvexToken(userId, account.convex);
  if (!res.ok) throw new ConvexError(res.message);
  return res.data;
}

async function listConvexSiteDomainOrThrow(
  token: string,
  deploymentName: string,
  hostname: string,
) {
  const res = await listConvexCustomDomains(token, deploymentName);
  if (!res.ok) throw formatConvexDomainError(res);
  return findConvexSiteDomain(res.data, hostname);
}

async function findOtherPrimaryVerified(
  ctx: QueryCtx,
  appId: Id<"apps">,
  excludeHostname: string,
): Promise<PrimaryVerifiedRef> {
  const best = primaryVerifiedDomain(
    (await readAppDomains(ctx, appId)).filter((r) => r.hostname !== excludeHostname),
  );
  return best ? { hostname: best.hostname, verifiedAt: best.state.verifiedAt } : null;
}

async function purgeOtherUnverifiedForHost(
  ctx: Parameters<typeof domainMachine.purge>[0] & QueryCtx,
  hostname: string,
  keepId: Id<"domains">,
  prefetched?: readonly Doc<"domains">[],
) {
  for (const row of prefetched ?? (await readHostDomains(ctx, hostname)))
    if (row._id !== keepId && row.state.kind === "unverified")
      await domainMachine.purge(ctx, row._id, { force: true });
}

async function syncCanonicalDomain(
  token: string,
  deploymentName: string,
  hostname: string,
  verificationTime: number,
  otherPrimary: PrimaryVerifiedRef,
): Promise<{ ok: true; verifiedAt: number } | { ok: false; error: DomainErr }> {
  if (!otherPrimary || verificationTime >= otherPrimary.verifiedAt) {
    const effective = otherPrimary
      ? Math.max(verificationTime, otherPrimary.verifiedAt + 1)
      : verificationTime;
    const res = await updateConvexCanonicalUrl(
      token,
      deploymentName,
      `https://${hostname}`,
      "convexSite",
    );
    return res.ok ? { ok: true, verifiedAt: effective } : { ok: false, error: res };
  }
  return { ok: true, verifiedAt: verificationTime };
}

export const consumeSearchQuota = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    const u = await domainRateLimiter.limit(ctx, "domainSearchUser", { key: userId });
    if (!u.ok)
      throw new ConvexError(
        `Domain search rate limit reached. Try again in ${formatRetryWait(u.retryAfter)}.`,
      );
    const g = await domainRateLimiter.limit(ctx, "domainSearchGlobal");
    if (!g.ok)
      throw new ConvexError(
        `Domain search is temporarily busy. Try again in ${formatRetryWait(g.retryAfter)}.`,
      );
    return null;
  },
});

export const getLinkContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps"), hostname: v.string() },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      existing: v.union(schema.doc("domains"), v.null()),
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
      readAppHostDomain(ctx, appId, hostname),
      readHostDomains(ctx, hostname),
      findOtherPrimaryVerified(ctx, appId, hostname),
    ]);
    return {
      app,
      account,
      existing,
      conflictOtherApp: hasOtherAppConflict(byHostRows, appId, userId),
      otherPrimaryVerified,
    };
  },
});

export const getRemoveContext = internalQuery({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    hostname: v.optional(v.string()),
    domainId: v.optional(v.id("domains")),
  },
  returns: v.union(
    v.object({
      domain: schema.doc("domains"),
      account: v.union(schema.doc("connections"), v.null()),
      otherPrimaryVerified: primaryVerifiedRefValidator,
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId, hostname, domainId }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return null;
    const doc = domainId
      ? await ctx.db
          .get("domains", domainId)
          .then((d) => (d && d.userId === userId && d.appId === appId ? d : null))
      : hostname
        ? await readAppHostDomain(ctx, appId, hostname).then((d) =>
            d?.userId === userId ? d : null,
          )
        : null;
    if (!doc) return null;
    const [account, otherPrimaryVerified] = await Promise.all([
      readAccount(ctx, userId),
      findOtherPrimaryVerified(ctx, appId, doc.hostname),
    ]);
    return { domain: doc, account, otherPrimaryVerified };
  },
});

export const getScheduledContext = internalQuery({
  args: { domainId: v.id("domains") },
  returns: v.union(
    v.object({
      domain: schema.doc("domains"),
      account: v.union(schema.doc("connections"), v.null()),
      otherPrimaryVerified: primaryVerifiedRefValidator,
    }),
    v.null(),
  ),
  handler: async (ctx, { domainId }) => {
    const domain = await ctx.db.get("domains", domainId);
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
    appId: v.id("apps"),
    hostname: v.string(),
    apexDomain: v.string(),
    isApex: v.boolean(),
    deploymentName: v.string(),
    verifiedAt: v.optional(v.number()),
  },
  returns: schema.doc("domains"),
  handler: async (ctx, args) => {
    ensure(await getOwnedApp(ctx, args.userId, args.appId), "App not found.", 404);
    const [existing, byHostRows] = await Promise.all([
      readAppHostDomain(ctx, args.appId, args.hostname),
      readHostDomains(ctx, args.hostname),
    ]);
    if (hasOtherAppConflict(byHostRows, args.appId, args.userId))
      throw new ConvexError(`"${args.hostname}" is already linked to another app.`);
    let id: Id<"domains">;
    if (existing) {
      if (existing.state.kind === "verified") return existing;
      await domainMachine.send(
        ctx,
        existing._id,
        args.verifiedAt !== undefined
          ? { type: "MARK_VERIFIED", verifiedAt: args.verifiedAt }
          : { type: "SYNC_UNVERIFIED" },
      );
      id = existing._id;
    } else {
      const { verifiedAt, ...base } = args;
      id = (
        await domainMachine.create(
          ctx,
          base,
          verifiedAt !== undefined ? { type: "LINK_VERIFIED", verifiedAt } : { type: "LINK" },
        )
      ).id;
    }
    if (args.verifiedAt !== undefined)
      await purgeOtherUnverifiedForHost(ctx, args.hostname, id, byHostRows);
    const row = await ctx.db.get("domains", id);
    ensure(row, "Failed to load domain.", 500);
    return row;
  },
});

export const markVerifiedIfUnverified = internalMutation({
  args: { domainId: v.id("domains"), verifiedAt: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { domainId, verifiedAt }) => {
    const doc = await ctx.db.get("domains", domainId);
    if (
      !doc ||
      (await domainMachine.trySend(ctx, domainId, { type: "MARK_VERIFIED", verifiedAt })).status !==
        "done"
    )
      return false;
    await purgeOtherUnverifiedForHost(ctx, doc.hostname, domainId);
    return true;
  },
});

export const purgeUnverifiedDomain = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), domainId: v.id("domains") },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, domainId }) => {
    const doc = await ctx.db.get("domains", domainId);
    if (!doc || doc.userId !== userId || doc.appId !== appId) return false;
    if (doc.state.kind === "verified") throw new ConvexError("Verified domains cannot be deleted.");
    await domainMachine.purge(ctx, domainId, { force: true });
    return true;
  },
});

export const verifyScheduled = internalAction({
  args: { domainId: v.id("domains") },
  returns: v.null(),
  handler: async (ctx, { domainId }) => {
    const data = await ctx.runQuery(internal.domains.internal.getScheduledContext, { domainId });
    const tokenRes = data?.account?.convex
      ? await verifyConvexToken(data.domain.userId, data.account.convex).catch(() => null)
      : null;
    const initial = tokenRes?.ok
      ? await listConvexCustomDomains(tokenRes.data, data!.domain.deploymentName).catch(() => null)
      : null;
    let match = initial?.ok ? findConvexSiteDomain(initial.data, data!.domain.hostname) : undefined;
    if (!data || !tokenRes?.ok || !match) return null;
    if (match.verificationTime == null) {
      await validateConvexCustomDomains(tokenRes.data, data.domain.deploymentName).catch(
        () => null,
      );
      const listed = await listConvexCustomDomains(tokenRes.data, data.domain.deploymentName).catch(
        () => null,
      );
      match = listed?.ok ? findConvexSiteDomain(listed.data, data.domain.hostname) : undefined;
    }
    if (match?.verificationTime != null) {
      const synced = await syncCanonicalDomain(
        tokenRes.data,
        data.domain.deploymentName,
        data.domain.hostname,
        match.verificationTime,
        data.otherPrimaryVerified,
      );
      if (synced.ok)
        await ctx.runMutation(internal.domains.internal.markVerifiedIfUnverified, {
          domainId,
          verifiedAt: synced.verifiedAt,
        });
    }
    return null;
  },
});

type CloudflareSession = {
  accountId: string;
  accessToken: string;
  source: "user" | "api_token";
  refresh?: () => Promise<string | null>;
};

async function resolveCloudflareSession(
  ctx: ActionCtx,
  userId: Id<"users">,
  account: Doc<"connections"> | null,
  allowFallback: boolean,
): Promise<CloudflareSession | null> {
  if (account?.cloudflare) {
    let conn = account.cloudflare;
    const onRefresh = async (update: {
      accessToken: string;
      refreshToken?: string;
      expiresAt?: number;
    }) => {
      if (
        await ctx.runMutation(internal.connections.internal.updateCloudflareTokens, {
          userId,
          accountId: conn.accountId,
          expectedAccessToken: conn.accessToken,
          ...update,
        })
      )
        conn = { ...conn, ...update };
    };
    const initial = await resolveCloudflareAccessToken(userId, conn, onRefresh).catch(() => null);
    if (initial) {
      let currentToken = initial;
      return {
        accountId: conn.accountId,
        get accessToken() {
          return currentToken;
        },
        source: "user",
        refresh: async () => {
          const next = await resolveCloudflareAccessToken(userId, conn, onRefresh, {
            forceRefresh: true,
          });
          if (next) currentToken = next;
          return next;
        },
      };
    }
  }
  if (!allowFallback) return null;
  const apiToken = env.CLOUDFLARE_API_TOKEN?.trim(),
    accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  return apiToken && accountId ? { accountId, accessToken: apiToken, source: "api_token" } : null;
}

export async function listAppDomainsView(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<DomainsListResult | null> {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  const [rows, account] = await Promise.all([readAppDomains(ctx, appId), readAccount(ctx, userId)]);
  return {
    appId,
    appSlug: app.state.slug,
    defaultUrl: appOrigin(app.state.slug),
    convexConnected: Boolean(account?.convex),
    cloudflareConnected: Boolean(account?.cloudflare),
    domains: rows
      .map((r) => presentDomain(r))
      .sort(
        (a, b) =>
          Number(b.status === "verified") - Number(a.status === "verified") ||
          (b.verifiedAt ?? 0) - (a.verifiedAt ?? 0) ||
          b.createdAt - a.createdAt ||
          b.domain.localeCompare(a.domain),
      ),
  };
}

export async function searchDomainsImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  queryText: string,
  tlds?: string[],
): Promise<DomainSearchResult> {
  const candidates = buildSearchCandidates(queryText, tlds);
  await ctx.runMutation(internal.domains.internal.consumeSearchQuota, { userId });
  const account = await ctx.runQuery(internal.connections.internal.getAccountRow, { userId });
  const cf = await resolveCloudflareSession(ctx, userId, account, true);
  let cfMap = cf
    ? await checkCloudflareDomains(
        cf.accountId,
        cf.accessToken,
        candidates.map((c) => c.domain),
        cf.refresh,
      )
    : null;
  if (!cfMap && cf)
    cfMap = await searchCloudflareDomains(
      cf.accountId,
      cf.accessToken,
      queryText.trim(),
      candidates.map((c) => c.tld),
      candidates.length,
      cf.refresh,
    );
  let usedCloudflare = false;
  const results = await Promise.all(
    candidates.map(async ({ domain, tld }) => {
      const fb = DEFAULT_TLD_PRICES_CENTS[tld] ?? null,
        entry = cfMap?.get(domain.toLowerCase());
      if (entry?.supported) {
        usedCloudflare = true;
        return {
          domain,
          tld,
          available: entry.available,
          priceCents: entry.priceCents ?? fb?.regCents ?? null,
          renewalPriceCents: entry.renewalPriceCents ?? fb?.renewCents ?? null,
          currency: "USD" as const,
          premium: entry.premium,
          purchasable: entry.available === "available",
          buyUrl: CLOUDFLARE_REGISTER_URL,
        };
      }
      const available: DomainAvailability = (await checkAvailabilityViaDnsThenRdap(domain, tld))
        .available;
      return {
        domain,
        tld,
        available,
        priceCents: fb?.regCents ?? null,
        renewalPriceCents: fb?.renewCents ?? null,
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
  appId: Id<"apps">,
  rawDomain: string,
): Promise<PresentedDomain> {
  const hostname = normalizeDomain(rawDomain),
    parts = parseDomainParts(hostname);
  const linkCtx = await ctx.runQuery(internal.domains.internal.getLinkContext, {
    userId,
    appId,
    hostname,
  });
  ensure(linkCtx, "App not found.", 404);
  if (linkCtx.conflictOtherApp)
    throw new ConvexError(`"${hostname}" is already linked to another app.`);
  if (linkCtx.existing?.state.kind === "verified") return presentDomain(linkCtx.existing);
  const token = await requireConvexToken(
    userId,
    linkCtx.account,
    'Convex is not connected. Call connections/startFlow with provider="convex" first.',
  );
  const deploymentName = requireAppDeploymentName(linkCtx.app);
  const preMatch = await listConvexSiteDomainOrThrow(token, deploymentName, hostname),
    alreadyOnConvex = Boolean(preMatch),
    alreadyVerified = preMatch?.verificationTime != null;
  if (!alreadyOnConvex) {
    const created = await createConvexCustomDomain(token, deploymentName, hostname, "convexSite");
    if (!created.ok) throw formatConvexDomainError(created);
  }

  let dnsAutoConfigured: boolean | undefined,
    dnsChanged = false;
  if (!alreadyVerified && linkCtx.account?.cloudflare) {
    const cf = await resolveCloudflareSession(ctx, userId, linkCtx.account, false);
    if (cf) {
      const up = await upsertCloudflareDnsRecords(
        cf.accountId,
        cf.accessToken,
        parts.apexDomain,
        buildConvexDnsRecords(hostname, deploymentName, false),
        cf.refresh,
      ).catch(() => ({ configured: false, changed: false }));
      if (up.configured) dnsAutoConfigured = true;
      if (up.changed) dnsChanged = true;
    }
  }

  let match = preMatch,
    ranValidate = false;
  if (!alreadyVerified) {
    const withinCooldown =
      alreadyOnConvex &&
      !dnsChanged &&
      linkCtx.existing?.state.kind === "unverified" &&
      Date.now() - linkCtx.existing.state.lastCheckedAt < VALIDATE_COOLDOWN_MS;
    if (!withinCooldown) {
      ranValidate = true;
      const validated = await validateConvexCustomDomains(token, deploymentName);
      if (!validated.ok && (validated.proPlanRequired || validated.authRevoked))
        throw formatConvexDomainError(validated);
      match = await listConvexSiteDomainOrThrow(token, deploymentName, hostname);
    }
  }

  const rawVerifiedAt = match?.verificationTime ?? undefined;
  const liveDns = () =>
    verifyConvexDnsRecords(buildConvexDnsRecords(hostname, deploymentName, false));
  if (rawVerifiedAt === undefined && !ranValidate && linkCtx.existing?.state.kind === "unverified")
    return presentDomain(linkCtx.existing, await liveDns(), dnsAutoConfigured);
  let verifiedAt: number | undefined,
    canonicalFailure: DomainErr | null = null;
  if (rawVerifiedAt !== undefined) {
    const synced = await syncCanonicalDomain(
      token,
      deploymentName,
      hostname,
      rawVerifiedAt,
      linkCtx.otherPrimaryVerified,
    );
    if (synced.ok) verifiedAt = synced.verifiedAt;
    else canonicalFailure = synced.error;
  }
  const saved: Doc<"domains"> = await ctx.runMutation(internal.domains.internal.upsertLinkState, {
    userId,
    appId,
    hostname,
    apexDomain: parts.apexDomain,
    isApex: parts.isApex,
    deploymentName,
    ...(verifiedAt !== undefined && { verifiedAt }),
  });
  if (canonicalFailure) throw formatConvexDomainError(canonicalFailure);
  return saved.state.kind === "verified"
    ? presentDomain(saved, undefined, dnsAutoConfigured)
    : presentDomain(saved, await liveDns(), dnsAutoConfigured);
}

export async function buyDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  rawDomain: string,
  opts?: { maxPriceCents?: number; autoRenew?: boolean },
): Promise<BuyDomainResult> {
  const hostname = normalizeDomain(rawDomain),
    parts = parseDomainParts(hostname),
    maxPriceCents = opts?.maxPriceCents ?? DEFAULT_MAX_BUY_PRICE_CENTS;
  ensure(
    Number.isFinite(maxPriceCents) && maxPriceCents > 0,
    "maxPriceCents must be a positive number.",
    400,
  );
  const linkCtx = await ctx.runQuery(internal.domains.internal.getLinkContext, {
    userId,
    appId,
    hostname,
  });
  ensure(linkCtx, "App not found.", 404);
  if (linkCtx.conflictOtherApp)
    throw new ConvexError(`"${hostname}" is already linked to another app.`);
  if (linkCtx.existing?.state.kind === "verified")
    throw new ConvexError(`"${hostname}" is already verified on this app.`);
  ensure(
    linkCtx.account?.cloudflare,
    'Cloudflare is not connected. Call connections/startFlow with provider="cloudflare" first.',
    400,
  );
  const cf = await resolveCloudflareSession(ctx, userId, linkCtx.account, false);
  ensure(
    cf,
    'Cloudflare authorization expired. Reconnect Cloudflare via connections/startFlow with provider="cloudflare".',
    400,
  );
  const convexToken = await requireConvexToken(
    userId,
    linkCtx.account,
    'Convex is not connected. Call connections/startFlow with provider="convex" first.',
  );
  const deploymentName = requireAppDeploymentName(linkCtx.app);

  const { priceCents, accessToken: freshCfToken } = await checkCloudflareBuyEligibility(
    cf.accountId,
    cf.accessToken,
    parts.apexDomain,
    maxPriceCents,
    cf.refresh,
  );
  let createdOnConvex = false;
  if (!(await listConvexSiteDomainOrThrow(convexToken, deploymentName, hostname))) {
    const created = await createConvexCustomDomain(
      convexToken,
      deploymentName,
      hostname,
      "convexSite",
    );
    if (!created.ok) throw formatConvexDomainError(created);
    createdOnConvex = !created.data.alreadyExists;
  }

  const reg = await registerCloudflareDomain(
    cf.accountId,
    freshCfToken,
    parts.apexDomain,
    opts?.autoRenew ?? false,
  );
  if (!reg.ok) {
    if (createdOnConvex && reg.definitive)
      await deleteConvexCustomDomain(convexToken, deploymentName, hostname, "convexSite").catch(
        () => null,
      );
    throw new ConvexError(reg.message);
  }
  const savedRow: Doc<"domains"> = await ctx.runMutation(
    internal.domains.internal.upsertLinkState,
    { userId, appId, hostname, apexDomain: parts.apexDomain, isApex: parts.isApex, deploymentName },
  );
  try {
    return {
      purchased: true,
      domainName: reg.domainName,
      priceCents,
      registrationState: reg.registrationState,
      completed: reg.completed,
      setupPending: false,
      domain: await linkDomainImpl(ctx, userId, appId, hostname),
    };
  } catch (err) {
    const reason =
      (err instanceof ConvexError && typeof err.data === "string" && err.data.trim()) ||
      (err instanceof Error && err.message.trim()) ||
      "automatic setup did not finish";
    return {
      purchased: true,
      domainName: reg.domainName,
      priceCents,
      registrationState: reg.registrationState,
      completed: reg.completed,
      setupPending: true,
      setupError: `Domain was purchased on Cloudflare, but automatic setup is still pending (${reason}). Re-run domains/link for ${hostname} to finish DNS setup and verification.`,
      domain: presentDomain(savedRow),
    };
  }
}

export async function removeDomainImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  opts: { domain?: string; domainId?: Id<"domains"> },
): Promise<Infer<typeof removeResultValidator>> {
  const hostname = opts.domain !== undefined ? normalizeDomain(opts.domain) : undefined;
  ensure(hostname || opts.domainId, "Provide domain or domainId to remove.", 400);
  const removeCtx = await ctx.runQuery(internal.domains.internal.getRemoveContext, {
    userId,
    appId,
    ...(hostname && { hostname }),
    ...(opts.domainId && { domainId: opts.domainId }),
  });
  if (!removeCtx) return { removed: false };
  const { domain: row, account, otherPrimaryVerified } = removeCtx;
  if (row.state.kind === "verified") throw new ConvexError("Verified domains cannot be deleted.");
  const token = await requireConvexToken(
    userId,
    account,
    'Convex is not connected. Reconnect Convex via connections/startFlow with provider="convex" before removing this domain.',
  );
  const match = await listConvexSiteDomainOrThrow(token, row.deploymentName, row.hostname);
  if (match?.verificationTime != null) {
    const synced = await syncCanonicalDomain(
      token,
      row.deploymentName,
      row.hostname,
      match.verificationTime,
      otherPrimaryVerified,
    );
    if (synced.ok)
      await ctx.runMutation(internal.domains.internal.markVerifiedIfUnverified, {
        domainId: row._id,
        verifiedAt: synced.verifiedAt,
      });
    throw new ConvexError("Verified domains cannot be deleted.");
  }
  if (match) {
    const deleted = await deleteConvexCustomDomain(
      token,
      row.deploymentName,
      row.hostname,
      "convexSite",
    );
    if (!deleted.ok) throw formatConvexDomainError(deleted);
  }
  return {
    removed: await ctx.runMutation(internal.domains.internal.purgeUnverifiedDomain, {
      userId,
      appId,
      domainId: row._id,
    }),
    domain: row.hostname,
  };
}

export const list = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/domains/DomainsView",
    title: "App Domains",
    description:
      "Search available domains on Cloudflare and link custom domains to your Convex deployment.",
  },
  description:
    "List custom domains, verification status, and required Convex DNS records for an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(listResultValidator, v.null()),
  handler: (ctx, { userId, appId }) => listAppDomainsView(ctx, userId, appId),
});

export const search = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Search domain availability and at-cost annual prices via Cloudflare Registrar with a direct Cloudflare buy link.",
  args: { userId: v.id("users"), query: v.string(), tlds: v.optional(v.array(v.string())) },
  returns: searchResultValidator,
  handler: (ctx, { userId, query, tlds }) => searchDomainsImpl(ctx, userId, query, tlds),
});

export const link = platform.internalAction({
  platforms: true,
  ui: "components/domains/DomainsView",
  description:
    "Idempotently link a custom domain to an app's Convex deployment (or check live verification status), auto-configure DNS if Cloudflare OAuth is connected, update CONVEX_SITE_URL when verified, and return required DNS records.",
  args: { userId: v.id("users"), appId: v.id("apps"), domain: v.string() },
  returns: presentedDomainValidator,
  handler: (ctx, { userId, appId, domain }) => linkDomainImpl(ctx, userId, appId, domain),
});

export const buy = platform.internalAction({
  platforms: true,
  description:
    "Purchase an available domain at-cost via your connected Cloudflare OAuth account (after checking Convex Pro eligibility), link it to your app's Convex deployment, and auto-configure DNS records.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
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
    appId: v.id("apps"),
    domain: v.optional(v.string()),
    domainId: v.optional(v.id("domains")),
  },
  returns: removeResultValidator,
  handler: (ctx, { userId, appId, domain, domainId }) =>
    removeDomainImpl(ctx, userId, appId, { domain, domainId }),
});

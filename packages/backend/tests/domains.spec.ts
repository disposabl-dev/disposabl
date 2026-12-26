import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { advanceTime, register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import publishingSchema from "../convex/components/publishing/schema";
import { sealSecret } from "../convex/v2/lib/core";
import { SEARCH_USER_LIMIT, VALIDATE_COOLDOWN_MS } from "../convex/v2/domains/internal";
import { V2_DOMAIN_RECHECK_DELAYS_MS } from "../convex/v2/domains/machine";
import { basicAuthHeader, CLOUDFLARE_REGISTER_URL } from "../convex/v2/lib/cloudflare";
import {
  buildConvexDnsRecords,
  buildSearchCandidates,
  CONVEX_CNAME_TARGET,
  CONVEX_TXT_PREFIX,
  normalizeDomain,
  parseDomainParts,
} from "../convex/v2/lib/domains";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const publishingModules = import.meta.glob("../convex/components/publishing/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

const mockFilesModules = {
  "./_generated/api.js": async () => ({}),
  "./lib.ts": async () => ({
    generateUploadUrl: mutationGeneric({
      args: { userId: v.string(), disposition: v.string(), contentType: v.string() },
      handler: async (_ctx, { disposition, contentType }) => ({
        method: "PUT",
        fileId: "file_1",
        contentType,
        disposition,
        url: "https://example.invalid/upload",
      }),
    }),
    deleteFiles: mutationGeneric({
      args: { userId: v.string(), fileIds: v.array(v.string()) },
      handler: async (_ctx, { fileIds }) => fileIds.length,
    }),
  }),
};

const TEST_ENC_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  rateLimiterTest.register(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("files", defineSchema({}), mockFilesModules);
  t.registerComponent("publishing", publishingSchema, publishingModules);
  return t;
}

async function seedUserAndApps(
  t: ReturnType<typeof setupTest>,
  opts: {
    withConvex?: boolean;
    withCloudflare?: boolean | { accountId: string; accountName?: string; accessToken: string; refreshToken?: string; expiresAt?: number };
  } = {},
): Promise<{ userId: Id<"users">; v1AppId: Id<"v2Apps">; v2AppId: Id<"v2Apps"> }> {
  const userId = await t.run(async (ctx) => ctx.db.insert("users", {}));
  const v1AppId = await t.run(async (ctx) =>
    ctx.db.insert("v2Apps", {
      userId,
      idempotencyKey: "domains-test-app",
      name: "SnowGlobe 3D",
      platforms: ["web", "ios", "android"],
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug: "snowglobe-3d",
        github: { owner: "disposabl", installationId: "1", repoName: "snowglobe-3d", repositoryId: 9001 },
        convex: { teamId: 77, projectId: 4242, deploymentName: "cool-chef-123", siteUrl: "https://cool-chef-123.convex.site" },
        readyAt: Date.now(),
      },
    }),
  );
  const v2AppId = await t.run(async (ctx) =>
    ctx.db.insert("v2Apps", {
      userId,
      idempotencyKey: "k-v2-app-1",
      name: "Orbit V2",
      platforms: ["web"],
      features: [],
      state: {
        kind: "ready",
        slug: "orbit-v2",
        github: { owner: "disposabl", installationId: "123", repoName: "orbit-v2", repositoryId: 9002 },
        convex: {
          teamId: 77,
          projectId: 5151,
          deploymentName: "vivid-otter-456",
          siteUrl: "https://vivid-otter-456.convex.site",
        },
        readyAt: Date.now(),
      },
    }),
  );
  const convex = opts.withConvex
    ? {
        teamId: 77,
        teamSlug: "acme",
        accessToken: await sealSecret(userId, "convex:77", "team:acme|secret-token"),
      }
    : undefined;
  let cloudflare:
    | { accountId: string; accountName: string; accessToken: string; refreshToken?: string; expiresAt?: number }
    | undefined;
  if (opts.withCloudflare) {
    const cfg =
      opts.withCloudflare === true
        ? { accountId: "cf_user_acct", accountName: "User CF", accessToken: "cf_user_tok", refreshToken: "cf_user_ref" }
        : {
            accountId: opts.withCloudflare.accountId,
            accountName: opts.withCloudflare.accountName ?? "User CF",
            accessToken: opts.withCloudflare.accessToken,
            refreshToken: opts.withCloudflare.refreshToken,
            expiresAt: opts.withCloudflare.expiresAt,
          };
    const scope = `cloudflare:${cfg.accountId}`;
    cloudflare = {
      accountId: cfg.accountId,
      accountName: cfg.accountName,
      accessToken: await sealSecret(userId, scope, cfg.accessToken),
      ...(cfg.refreshToken ? { refreshToken: await sealSecret(userId, scope, cfg.refreshToken) } : {}),
      ...(cfg.expiresAt !== undefined ? { expiresAt: cfg.expiresAt } : {}),
    };
  }
  if (convex || cloudflare) {
    await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId,
        ...(convex ? { convex } : {}),
        ...(cloudflare ? { cloudflare } : {}),
      });
    });
  }
  return { userId, v1AppId, v2AppId };
}

describe("v2 domain utilities", () => {
  test("normalizes valid domains and rejects reserved/invalid hosts", () => {
    expect(normalizeDomain("  HTTPS://App.MyBrand.COM/path?x=1 ")).toBe("app.mybrand.com");
    expect(normalizeDomain("snowglobe3d.app.")).toBe("snowglobe3d.app");
    expect(() => normalizeDomain("my-app.disposabl.xyz")).toThrow(/reserved/i);
    expect(() => normalizeDomain("foo.convex.site")).toThrow(/reserved/i);
    expect(() => normalizeDomain("foo.convex.domains")).toThrow(/reserved/i);
    expect(() => normalizeDomain("127.0.0.1")).toThrow(/valid domain/i);
    expect(() => normalizeDomain("notadomain")).toThrow(/valid domain/i);
  });

  test("parses apex vs subdomain and two-part ccTLDs", () => {
    expect(parseDomainParts("snowglobe3d.app")).toEqual({
      hostname: "snowglobe3d.app",
      apexDomain: "snowglobe3d.app",
      subdomain: "",
      isApex: true,
      tld: "app",
    });
    expect(parseDomainParts("api.v2.snowglobe3d.co.uk")).toEqual({
      hostname: "api.v2.snowglobe3d.co.uk",
      apexDomain: "snowglobe3d.co.uk",
      subdomain: "api.v2",
      isApex: false,
      tld: "co.uk",
    });
  });

  test("builds prioritized search candidates", () => {
    const cands = buildSearchCandidates("SnowGlobe 3D.dev");
    expect(cands[0]).toEqual({ domain: "snowglobe-3d.dev", tld: "dev" });
    expect(cands.length).toBeGreaterThanOrEqual(6);
  });

  test("basicAuthHeader encodes OAuth client credentials per RFC 6749 §2.3.1", () => {
    const header = basicAuthHeader("client+id%1", "sec+ret%2/=: ");
    expect(header.startsWith("Basic ")).toBe(true);
    const decoded = atob(header.slice("Basic ".length));
    expect(decoded).toBe("client%2Bid%251:sec%2Bret%252%2F%3D%3A+");
  });

  test("builds exact deterministic Convex DNS records for apex and subdomain", () => {
    expect(buildConvexDnsRecords("app.chef.com", "vivid-otter-456")).toEqual([
      {
        type: "CNAME",
        name: "app.chef.com",
        host: "app",
        value: CONVEX_CNAME_TARGET,
        verified: false,
      },
      {
        type: "TXT",
        name: `${CONVEX_TXT_PREFIX}.app.chef.com`,
        host: `${CONVEX_TXT_PREFIX}.app`,
        value: "vivid-otter-456",
        verified: false,
      },
    ]);

    expect(buildConvexDnsRecords("chef.com", "vivid-otter-456", true)).toEqual([
      {
        type: "CNAME",
        name: "chef.com",
        host: "@",
        value: CONVEX_CNAME_TARGET,
        verified: true,
      },
      {
        type: "TXT",
        name: `${CONVEX_TXT_PREFIX}.chef.com`,
        host: CONVEX_TXT_PREFIX,
        value: "vivid-otter-456",
        verified: true,
      },
    ]);
  });
});

describe("v2 domains backend workflows", () => {
  const ENV_KEYS = [
    "CONNECTIONS_ENCRYPTION_KEY",
    "CLOUDFLARE_OAUTH_CLIENT_ID",
    "CLOUDFLARE_OAUTH_CLIENT_SECRET",
    "CLOUDFLARE_API_TOKEN",
    "CLOUDFLARE_ACCOUNT_ID",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONNECTIONS_ENCRYPTION_KEY = TEST_ENC_KEY;
    process.env.CLOUDFLARE_OAUTH_CLIENT_ID = "cf-client-id";
    process.env.CLOUDFLARE_OAUTH_CLIENT_SECRET = "cf-client-secret";
    delete process.env.CLOUDFLARE_API_TOKEN;
    delete process.env.CLOUDFLARE_ACCOUNT_ID;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.clearAllTimers();
    vi.restoreAllMocks();
    vi.useRealTimers();
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  test("search uses CLOUDFLARE_API_TOKEN fallback when user has no Cloudflare OAuth and enforces @convex-dev/rate-limiter", async () => {
    process.env.CLOUDFLARE_API_TOKEN = "cf_search_readonly_tok";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc_search_env";

    const t = setupTest();
    const { userId } = await seedUserAndApps(t);

    const seenUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenUrls.push(url);
      if (url === "https://api.cloudflare.com/client/v4/accounts/acc_search_env/registrar/domain-check") {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer cf_search_readonly_tok");
        const body = JSON.parse(String(init?.body ?? "{}")) as { domains?: string[] };
        const domains = (body.domains ?? []).map((name) => {
          if (name === "orbitapp.com") {
            return { name, registrable: false, reason: "domain_unavailable" };
          }
          if (name === "orbitapp.dev") {
            return {
              name,
              registrable: true,
              tier: "standard",
              pricing: { currency: "USD", registration_cost: "12.18", renewal_cost: "12.18" },
            };
          }
          return {
            name,
            registrable: true,
            tier: "standard",
            pricing: { currency: "USD", registration_cost: "14.00", renewal_cost: "14.00" },
          };
        });
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: { domains },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const first = await t.action(internal.v2.domains.internal.search, {
      userId,
      query: "orbitapp",
      tlds: ["com", "app", "dev"],
    });
    expect(first.provider).toBe("cloudflare");
    expect(first.cloudflareConnected).toBe(false);
    expect(first.buyUrl).toBe(CLOUDFLARE_REGISTER_URL);
    expect(first.results.find((r) => r.domain === "orbitapp.com")).toMatchObject({
      available: "taken",
      purchasable: false,
      buyUrl: CLOUDFLARE_REGISTER_URL,
    });
    expect(first.results.find((r) => r.domain === "orbitapp.app")).toMatchObject({
      available: "available",
      priceCents: 1400,
      renewalPriceCents: 1400,
      purchasable: true,
      buyUrl: CLOUDFLARE_REGISTER_URL,
    });
    expect(first.results.find((r) => r.domain === "orbitapp.dev")?.priceCents).toBe(1218);
    expect(seenUrls).toEqual([
      "https://api.cloudflare.com/client/v4/accounts/acc_search_env/registrar/domain-check",
    ]);

    for (let i = 1; i < SEARCH_USER_LIMIT; i++) {
      await t.action(internal.v2.domains.internal.search, {
        userId,
        query: `orbit${i}`,
        tlds: ["app"],
      });
    }

    await expect(
      t.action(internal.v2.domains.internal.search, {
        userId,
        query: "over-limit",
        tlds: ["app"],
      }),
    ).rejects.toThrow(/rate limit reached/i);
  });

  test("search prefers the user's own Cloudflare OAuth connection and rotates expired refresh tokens", async () => {
    process.env.CLOUDFLARE_API_TOKEN = "cf_unused_fallback";
    process.env.CLOUDFLARE_ACCOUNT_ID = "acc_unused_fallback";
    const t = setupTest();
    const { userId } = await seedUserAndApps(t, {
      withCloudflare: {
        accountId: "acc_user_own",
        accountName: "Alice CF",
        accessToken: "cf_alice_expired",
        refreshToken: "cf_alice_refresh_old",
        expiresAt: Date.now() - 10_000,
      },
    });

    let refreshCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://dash.cloudflare.com/oauth2/token") {
        refreshCalls++;
        expect(String(init?.body ?? "")).toContain("grant_type=refresh_token");
        return Response.json({
          access_token: "cf_alice_fresh_tok",
          refresh_token: "cf_alice_refresh_rotated",
          expires_in: 3600,
        });
      }
      if (url === "https://api.cloudflare.com/client/v4/accounts/acc_user_own/registrar/domain-check") {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer cf_alice_fresh_tok");
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: {
            domains: [
              {
                name: "aliceapp.app",
                registrable: true,
                tier: "standard",
                pricing: { currency: "USD", registration_cost: "14.00", renewal_cost: "14.00" },
              },
            ],
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const first = await t.action(internal.v2.domains.internal.search, {
      userId,
      query: "aliceapp",
      tlds: ["app"],
    });
    expect(first.provider).toBe("cloudflare");
    expect(first.cloudflareConnected).toBe(true);
    expect(first.results[0]).toMatchObject({ domain: "aliceapp.app", available: "available", priceCents: 1400 });
    expect(refreshCalls).toBe(1);

    // Second search reuses the persisted rotated token without calling /oauth2/token again
    await t.action(internal.v2.domains.internal.search, {
      userId,
      query: "aliceapp",
      tlds: ["app"],
    });
    expect(refreshCalls).toBe(1);
  });

  test("falls back directly to DoH-first -> RDAP (no Vercel calls) when Cloudflare is unconfigured", async () => {
    const t = setupTest();
    const { userId } = await seedUserAndApps(t);

    const rdapCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("vercel.com")) {
        throw new Error(`Unexpected Vercel call: ${url}`);
      }
      if (url.includes("dns-query") && url.includes("type=NS")) {
        if (url.includes("takenbrand.com")) {
          return Response.json({ Answer: [{ data: "ns1.example.com." }] });
        }
        return Response.json({ Answer: [] });
      }
      if (url.includes("rdap")) {
        rdapCalls.push(url);
        return new Response("Not Found", { status: 404 });
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    const res = await t.action(internal.v2.domains.internal.search, {
      userId,
      query: "takenbrand",
      tlds: ["com", "app"],
    });
    expect(res.provider).toBe("rdap");
    expect(res.results.find((r) => r.domain === "takenbrand.com")?.available).toBe("taken");
    expect(res.results.find((r) => r.domain === "takenbrand.app")).toMatchObject({
      available: "available",
      priceCents: 1400,
    });
    // Flipped DoH-first skips RDAP completely for domains with existing NS records!
    expect(rdapCalls.some((u) => u.includes("takenbrand.com"))).toBe(false);
    expect(rdapCalls.some((u) => u.includes("takenbrand.app"))).toBe(true);
  });

  test("link is idempotent, auto-configures Cloudflare DNS when connected, updates CONVEX_SITE_URL on verification, and locks verified domains", async () => {
    const t = setupTest();
    const { userId, v1AppId, v2AppId } = await seedUserAndApps(t, {
      withConvex: true,
      withCloudflare: {
        accountId: "cf_user_acct",
        accessToken: "cf_user_tok",
        expiresAt: Date.now() + 3_600_000,
      },
    });

    let convexVerified = false;
    let convexCreated = false;
    let createCalls = 0;
    let validateCalls = 0;
    let deleteCalls = 0;
    const cfDnsCreated: Array<Record<string, unknown>> = [];
    const canonicalUpdates: Array<{ auth: string | null; body: unknown }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        createCalls++;
        convexCreated = true;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/validate_custom_domains")) {
        validateCalls++;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        return Response.json({
          domains: convexCreated
            ? [
                {
                  creationTime: 1700000000000,
                  deploymentName: "vivid-otter-456",
                  requestDestination: "convexSite",
                  domain: "app.orbitv2.dev",
                  verificationTime: convexVerified ? 1700000050000 : null,
                },
              ]
            : [],
        });
      }
      if (url === "https://vivid-otter-456.convex.cloud/api/v1/update_canonical_url") {
        canonicalUpdates.push({
          auth: new Headers(init?.headers).get("authorization"),
          body: JSON.parse(String(init?.body ?? "{}")),
        });
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/delete_custom_domain")) {
        deleteCalls++;
        return Response.json({});
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/zones?")) {
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: [{ id: "zone_orbitv2", name: "orbitv2.dev" }],
        });
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/zones/zone_orbitv2/dns_records?")) {
        return Response.json({ success: true, errors: [], messages: [], result: [] });
      }
      if (
        url === "https://api.cloudflare.com/client/v4/zones/zone_orbitv2/dns_records" &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        cfDnsCreated.push(body);
        return Response.json({ success: true, errors: [], messages: [], result: { id: "rec_1", ...body } });
      }
      if (url.includes("dns-query") && url.includes("type=TXT")) {
        return Response.json({ Answer: [{ data: '"vivid-otter-456"' }] });
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // 1. First link call creates on Convex, auto-upserts Cloudflare CNAME (proxied:false) + TXT, returns unverified
    const first = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "https://App.OrbitV2.dev/",
    });
    expect(createCalls).toBe(1);
    expect(validateCalls).toBe(1);
    expect(first.domain).toBe("app.orbitv2.dev");
    expect(first.status).toBe("unverified");
    expect(first.dnsAutoConfigured).toBe(true);
    expect(cfDnsCreated).toEqual([
      { type: "CNAME", name: "app.orbitv2.dev", content: "convex.domains", proxied: false, ttl: 1 },
      { type: "TXT", name: "_convex_domains.app.orbitv2.dev", content: '"vivid-otter-456"', ttl: 1 },
    ]);
    expect(first.records).toEqual([
      {
        type: "CNAME",
        name: "app.orbitv2.dev",
        host: "app",
        value: "convex.domains",
        verified: false,
      },
      {
        type: "TXT",
        name: "_convex_domains.app.orbitv2.dev",
        host: "_convex_domains.app",
        value: "vivid-otter-456",
        verified: true,
      },
    ]);

    // Another app cannot claim the same hostname
    await expect(
      t.action(internal.v2.domains.internal.link, {
        userId,
        appId: v1AppId,
        domain: "app.orbitv2.dev",
      }),
    ).rejects.toThrow(/already linked to another app/i);

    // 2. Second link call checks live status (still unverified, does NOT call create again)
    const second = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "app.orbitv2.dev",
    });
    expect(createCalls).toBe(1);
    expect(validateCalls).toBe(2);
    expect(second.domainId).toBe(first.domainId);
    expect(second.status).toBe("unverified");

    // 3. Convex verifies DNS -> third link call transitions to verified & updates CONVEX_SITE_URL!
    convexVerified = true;
    const third = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "app.orbitv2.dev",
    });
    expect(third.domainId).toBe(first.domainId);
    expect(third.status).toBe("verified");
    expect(third.verifiedAt).toBe(1700000050000);
    expect(third.records.every((r) => r.verified)).toBe(true);
    expect(canonicalUpdates).toEqual([
      {
        auth: "Convex team:acme|secret-token",
        body: { requestDestination: "convexSite", url: "https://app.orbitv2.dev" },
      },
    ]);

    // 4. Verified domain cannot be deleted (and never calls Convex delete_custom_domain)
    await expect(
      t.action(internal.v2.domains.internal.remove, {
        userId,
        appId: v2AppId,
        domain: "app.orbitv2.dev",
      }),
    ).rejects.toThrow(/verified domains cannot be deleted/i);
    expect(deleteCalls).toBe(0);

    // 5. Idempotent link call on already-verified domain returns verified without calling Convex again
    const fourth = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "app.orbitv2.dev",
    });
    expect(fourth.status).toBe("verified");
    expect(validateCalls).toBe(2);

    // 6. v2/connections/getApp reflects the verified custom domain in OAuth callback URLs
    const appConnView = await t.query(internal.v2.connections.internal.getApp, {
      userId,
      appId: v2AppId,
    });
    expect(appConnView?.callbacks.appleDomain).toBe("app.orbitv2.dev");
    expect(appConnView?.callbacks.googleRedirectUri).toBe("https://app.orbitv2.dev/oauth/google/callback");
  });

  test("buy checks Convex Pro eligibility before charging Cloudflare, enforces maxPriceCents, and chains into link + DNS", async () => {
    const t = setupTest();
    const { userId, v2AppId } = await seedUserAndApps(t, {
      withConvex: true,
      withCloudflare: {
        accountId: "cf_buyer_acct",
        accessToken: "cf_buyer_tok",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    const authed = t.withIdentity({ subject: userId });

    let convexPro = false;
    let cfRegisterCalls = 0;
    let convexCreated = false;
    let convexRollbackDeletes = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url === "https://api.cloudflare.com/client/v4/accounts/cf_buyer_acct/registrar/domain-check") {
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: {
            domains: [
              {
                name: "freshbuy.app",
                registrable: true,
                tier: "standard",
                pricing: { currency: "USD", registration_cost: "14.00", renewal_cost: "14.00" },
              },
            ],
          },
        });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        return Response.json({
          domains: convexCreated
            ? [
                {
                  creationTime: 1700000000000,
                  deploymentName: "vivid-otter-456",
                  requestDestination: "convexSite",
                  domain: "freshbuy.app",
                  verificationTime: null,
                },
              ]
            : [],
        });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        if (!convexPro) {
          return Response.json(
            { message: "Custom domains require a Convex Pro plan." },
            { status: 403 },
          );
        }
        convexCreated = true;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/delete_custom_domain")) {
        convexRollbackDeletes++;
        convexCreated = false;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/validate_custom_domains")) {
        return Response.json({});
      }
      if (url === "https://api.cloudflare.com/client/v4/accounts/cf_buyer_acct/registrar/registrations") {
        cfRegisterCalls++;
        const body = JSON.parse(String(init?.body ?? "{}")) as { domain_name?: string; auto_renew?: boolean };
        expect(body).toEqual({ domain_name: "freshbuy.app", auto_renew: false });
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: { completed: true, state: "succeeded", links: { self: "https://api.cloudflare.com/..." } },
        });
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/zones?")) {
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: [{ id: "zone_freshbuy", name: "freshbuy.app" }],
        });
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/zones/zone_freshbuy/dns_records")) {
        if (init?.method === "POST") {
          return Response.json({ success: true, errors: [], messages: [], result: { id: "rec_new" } });
        }
        return Response.json({ success: true, errors: [], messages: [], result: [] });
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // 1. maxPriceCents exceeded rejects BEFORE Convex or Cloudflare registration
    await expect(
      authed.action(api.v2.domains.index.buy, {
        appId: v2AppId,
        domain: "freshbuy.app",
        maxPriceCents: 1000,
      }),
    ).rejects.toThrow(/exceeds maxPriceCents/i);
    expect(cfRegisterCalls).toBe(0);

    // 2. Convex Free plan rejects BEFORE Cloudflare registration (zero charge!)
    await expect(
      authed.action(api.v2.domains.index.buy, {
        appId: v2AppId,
        domain: "freshbuy.app",
        maxPriceCents: 2000,
      }),
    ).rejects.toThrow(/convex pro plan/i);
    expect(cfRegisterCalls).toBe(0);

    // 3. Convex Pro enabled -> purchases on Cloudflare, links to Convex, auto-configures Cloudflare DNS!
    convexPro = true;
    const bought = await authed.action(api.v2.domains.index.buy, {
      appId: v2AppId,
      domain: "freshbuy.app",
      maxPriceCents: 2000,
    });
    expect(cfRegisterCalls).toBe(1);
    expect(convexRollbackDeletes).toBe(0);
    expect(bought).toMatchObject({
      purchased: true,
      domainName: "freshbuy.app",
      priceCents: 1400,
      registrationState: "succeeded",
      completed: true,
      setupPending: false,
    });
    expect(bought.domain.domain).toBe("freshbuy.app");
    expect(bought.domain.dnsAutoConfigured).toBe(true);
    expect(bought.domain.status).toBe("unverified");
  });

  test("unverified domain can be removed, refuses removal if Convex just verified it, and surfaces Convex Pro errors cleanly", async () => {
    const t = setupTest();
    const { userId, v1AppId } = await seedUserAndApps(t, { withConvex: true });
    const authed = t.withIdentity({ subject: userId });

    let proPlan = false;
    let deletedDomains: string[] = [];
    let createdSet = new Set<string>();
    let verifiedSet = new Set<string>();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (!proPlan && url.includes("/create_custom_domain")) {
        return Response.json(
          { message: "Custom domains require a Convex Pro plan. Upgrade to continue." },
          { status: 403 },
        );
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/create_custom_domain")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { domain?: string };
        if (body.domain) createdSet.add(body.domain);
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/validate_custom_domains")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/custom_domains")) {
        return Response.json({
          domains: Array.from(createdSet).map((domain) => ({
            creationTime: 1700000000000,
            deploymentName: "cool-chef-123",
            requestDestination: "convexSite",
            domain,
            verificationTime: verifiedSet.has(domain) ? 1700000095000 : null,
          })),
        });
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/delete_custom_domain")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { domain?: string };
        if (body.domain) {
          deletedDomains.push(body.domain);
          createdSet.delete(body.domain);
        }
        return Response.json({});
      }
      if (url === "https://cool-chef-123.convex.cloud/api/v1/update_canonical_url") {
        return Response.json({});
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // Convex Pro required fails cleanly without leaving a DB row
    await expect(
      authed.action(api.v2.domains.index.link, { appId: v1AppId, domain: "typo.example.com" }),
    ).rejects.toThrow(/convex pro plan/i);
    const listBefore = await authed.query(api.v2.domains.index.list, { appId: v1AppId });
    expect(listBefore?.domains).toEqual([]);

    // Enable Pro -> link typo domain -> delete it cleanly
    proPlan = true;
    const typo = await authed.action(api.v2.domains.index.link, {
      appId: v1AppId,
      domain: "typo.example.com",
    });
    expect(typo.status).toBe("unverified");

    const removed = await authed.action(api.v2.domains.index.remove, {
      appId: v1AppId,
      domain: "typo.example.com",
    });
    expect(removed).toEqual({ removed: true, domain: "typo.example.com" });
    expect(deletedDomains).toEqual(["typo.example.com"]);

    // Link another domain; if Convex verifies it before remove runs, remove refuses and marks verified!
    const racing = await authed.action(api.v2.domains.index.link, {
      appId: v1AppId,
      domain: "justverified.example.com",
    });
    expect(racing.status).toBe("unverified");
    verifiedSet.add("justverified.example.com");

    await expect(
      authed.action(api.v2.domains.index.remove, {
        appId: v1AppId,
        domainId: racing.domainId,
      }),
    ).rejects.toThrow(/verified domains cannot be deleted/i);
    expect(deletedDomains).toEqual(["typo.example.com"]);

    const listAfter = await authed.query(api.v2.domains.index.list, { appId: v1AppId });
    expect(listAfter?.domains).toHaveLength(1);
    expect(listAfter?.domains[0]?.status).toBe("verified");
  });

  test("state machine RECHECK timer automatically verifies unverified domain and updates CONVEX_SITE_URL", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));

    const t = setupTest();
    const { userId, v2AppId } = await seedUserAndApps(t, { withConvex: true });

    let convexVerified = false;
    let canonicalUpdatedTo: string | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/validate_custom_domains")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        return Response.json({
          domains: [
            {
              creationTime: Date.now(),
              deploymentName: "vivid-otter-456",
              requestDestination: "convexSite",
              domain: "auto.orbitv2.dev",
              verificationTime: convexVerified ? Date.now() : null,
            },
          ],
        });
      }
      if (url === "https://vivid-otter-456.convex.cloud/api/v1/update_canonical_url") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { url?: string };
        canonicalUpdatedTo = body.url ?? null;
        return Response.json({});
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    const linked = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "auto.orbitv2.dev",
    });
    expect(linked.status).toBe("unverified");

    // Flip Convex to verified and advance past the first 30s RECHECK timer
    convexVerified = true;
    await advanceTime(t, V2_DOMAIN_RECHECK_DELAYS_MS[0] + 1_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const row = await t.run((ctx) => ctx.db.get("v2Domains", linked.domainId));
    expect(row?.state.kind).toBe("verified");
    expect(canonicalUpdatedTo).toBe("https://auto.orbitv2.dev");
  });

  test("failed canonical URL update stays unverified and retries cleanly, and newest verified domain drives callbacks everywhere", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));

    const t = setupTest();
    const { userId, v1AppId } = await seedUserAndApps(t, { withConvex: true });

    let canonicalOk = false;
    const canonicalUpdates: string[] = [];
    const verifiedMap = new Map<string, number>();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/create_custom_domain")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/validate_custom_domains")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/custom_domains")) {
        return Response.json({
          domains: Array.from(verifiedMap.entries()).map(([domain, verificationTime]) => ({
            creationTime: 1700000000000,
            deploymentName: "cool-chef-123",
            requestDestination: "convexSite",
            domain,
            verificationTime,
          })),
        });
      }
      if (url === "https://cool-chef-123.convex.cloud/api/v1/update_canonical_url") {
        if (!canonicalOk) {
          return Response.json({ message: "Temporary gateway failure" }, { status: 502 });
        }
        const body = JSON.parse(String(init?.body ?? "{}")) as { url?: string };
        if (body.url) canonicalUpdates.push(body.url);
        return Response.json({});
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // 1. a.example.com verifies on Convex, but update_canonical_url returns 502 -> must stay unverified so timer retries!
    verifiedMap.set("a.example.com", 1700000001000);
    await expect(
      t.action(internal.v2.domains.internal.link, {
        userId,
        appId: v1AppId,
        domain: "a.example.com",
      }),
    ).rejects.toThrow(/temporary gateway failure/i);

    const rowsAfterFail = await t.query(internal.v2.domains.internal.list, { userId, appId: v1AppId });
    expect(rowsAfterFail?.domains).toHaveLength(1);
    expect(rowsAfterFail?.domains[0]?.status).toBe("unverified");

    // 2. Canonical URL endpoint recovers -> RECHECK timer retries, updates CONVEX_SITE_URL, and marks verified!
    canonicalOk = true;
    await advanceTime(t, V2_DOMAIN_RECHECK_DELAYS_MS[0] + 1_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const rowsAfterRetry = await t.query(internal.v2.domains.internal.list, { userId, appId: v1AppId });
    expect(rowsAfterRetry?.domains[0]?.status).toBe("verified");
    expect(canonicalUpdates).toEqual(["https://a.example.com"]);

    // 3. Verify z.example.com later -> updates CONVEX_SITE_URL and becomes primary across getApp, apps/settings, and list!
    verifiedMap.set("z.example.com", 1700000002000);
    const zLinked = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v1AppId,
      domain: "z.example.com",
    });
    expect(zLinked.status).toBe("verified");
    expect(canonicalUpdates).toEqual(["https://a.example.com", "https://z.example.com"]);

    const listFinal = await t.query(internal.v2.domains.internal.list, { userId, appId: v1AppId });
    expect(listFinal?.domains[0]?.domain).toBe("z.example.com");

    const connApp = await t.query(internal.v2.connections.internal.getApp, { userId, appId: v1AppId });
    expect(connApp?.callbacks.appleDomain).toBe("z.example.com");
    expect(connApp?.callbacks.googleRedirectUri).toBe("https://z.example.com/oauth/google/callback");

    const authed = t.withIdentity({ subject: userId });
    const publicConnApp = await authed.query(api.v2.connections.index.getApp, { appId: v1AppId });
    expect(publicConnApp?.callbacks.appleDomain).toBe("z.example.com");
    expect(publicConnApp?.callbacks.googleRedirectUri).toBe("https://z.example.com/oauth/google/callback");
  });

  test("remove fails closed on Convex lookup or delete failure and never deletes verified domains", async () => {
    const t = setupTest();
    const { userId, v2AppId } = await seedUserAndApps(t, { withConvex: true });

    let failLookup = false;
    let failDelete = false;
    let deleteCalls = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/validate_custom_domains")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        if (failLookup) {
          return Response.json({ message: "Convex temporary outage" }, { status: 502 });
        }
        return Response.json({
          domains: [
            {
              creationTime: 1700000000000,
              deploymentName: "vivid-otter-456",
              requestDestination: "convexSite",
              domain: "safe.orbitv2.dev",
              verificationTime: null,
            },
          ],
        });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/delete_custom_domain")) {
        deleteCalls++;
        if (failDelete) {
          return Response.json({ message: "Delete unavailable" }, { status: 503 });
        }
        return Response.json({});
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    const linked = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "safe.orbitv2.dev",
    });

    // Transient lookup failure must fail closed without calling delete or purging the local row
    failLookup = true;
    await expect(
      t.action(internal.v2.domains.internal.remove, {
        userId,
        appId: v2AppId,
        domainId: linked.domainId,
      }),
    ).rejects.toThrow(/convex temporary outage/i);
    expect(deleteCalls).toBe(0);
    expect(await t.run((ctx) => ctx.db.get("v2Domains", linked.domainId))).not.toBeNull();

    // Remote delete failure must also fail closed without purging the local row
    failLookup = false;
    failDelete = true;
    await expect(
      t.action(internal.v2.domains.internal.remove, {
        userId,
        appId: v2AppId,
        domainId: linked.domainId,
      }),
    ).rejects.toThrow(/delete unavailable/i);
    expect(deleteCalls).toBe(1);
    expect(await t.run((ctx) => ctx.db.get("v2Domains", linked.domainId))).not.toBeNull();
  });

  test("buy rejects unknown/non-USD prices, skips rollback on ambiguous registration errors, and returns setupPending when post-purchase setup fails", async () => {
    const t = setupTest();
    const { userId, v2AppId } = await seedUserAndApps(t, {
      withConvex: true,
      withCloudflare: {
        accountId: "cf_buyer_acct",
        accessToken: "cf_buyer_tok",
        expiresAt: Date.now() + 3_600_000,
      },
    });
    const authed = t.withIdentity({ subject: userId });

    let pricingMode: "missing" | "eur" | "usd" = "missing";
    let regMode: "action_required" | "definitive_400" | "succeed" = "action_required";
    let failPostPurchaseLink = false;
    let cfRegisterCalls = 0;
    let convexDeletes = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url === "https://api.cloudflare.com/client/v4/accounts/cf_buyer_acct/registrar/domain-check") {
        const pricing =
          pricingMode === "missing"
            ? undefined
            : pricingMode === "eur"
              ? { currency: "EUR", registration_cost: "10.00" }
              : { currency: "USD", registration_cost: "12.00", renewal_cost: "12.00" };
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: {
            domains: [
              {
                name: "guardbuy.app",
                registrable: true,
                tier: "standard",
                ...(pricing ? { pricing } : {}),
              },
            ],
          },
        });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        if (failPostPurchaseLink) {
          return Response.json({ message: "Convex transiently unreachable" }, { status: 502 });
        }
        return Response.json({ domains: [] });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/delete_custom_domain")) {
        convexDeletes++;
        return Response.json({});
      }
      if (url === "https://api.cloudflare.com/client/v4/accounts/cf_buyer_acct/registrar/registrations") {
        cfRegisterCalls++;
        if (regMode === "action_required") {
          return Response.json({
            success: true,
            errors: [],
            messages: [],
            result: { completed: false, state: "action_required", links: { self: "https://api.cloudflare.com/..." } },
          });
        }
        if (regMode === "definitive_400") {
          return Response.json(
            { success: false, errors: [{ code: 1000, message: "Default registrant contact missing" }], messages: [] },
            { status: 400 },
          );
        }
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: { completed: true, state: "succeeded", links: { self: "https://api.cloudflare.com/..." } },
        });
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // 1. Unknown price fails closed before charging
    await expect(
      authed.action(api.v2.domains.index.buy, { appId: v2AppId, domain: "guardbuy.app", maxPriceCents: 2000 }),
    ).rejects.toThrow(/did not return a registration price/i);
    expect(cfRegisterCalls).toBe(0);

    // 2. Non-USD currency fails closed before charging
    pricingMode = "eur";
    await expect(
      authed.action(api.v2.domains.index.buy, { appId: v2AppId, domain: "guardbuy.app", maxPriceCents: 2000 }),
    ).rejects.toThrow(/priced in EUR/i);
    expect(cfRegisterCalls).toBe(0);

    // 3. Ambiguous action_required does NOT roll back Convex custom domain
    pricingMode = "usd";
    regMode = "action_required";
    await expect(
      authed.action(api.v2.domains.index.buy, { appId: v2AppId, domain: "guardbuy.app", maxPriceCents: 2000 }),
    ).rejects.toThrow(/requires account action/i);
    expect(convexDeletes).toBe(0);

    // 4. Definitive 400 error DOES roll back Convex custom domain
    regMode = "definitive_400";
    await expect(
      authed.action(api.v2.domains.index.buy, { appId: v2AppId, domain: "guardbuy.app", maxPriceCents: 2000 }),
    ).rejects.toThrow(/Cloudflare registration failed/i);
    expect(convexDeletes).toBe(1);

    // 5. Purchase succeeds, then linkDomainImpl fails transiently -> returns purchased: true, setupPending: true, and persists row!
    regMode = "succeed";
    failPostPurchaseLink = true;
    const origFetch = globalThis.fetch;
    let customDomainsChecks = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        customDomainsChecks++;
        if (customDomainsChecks === 1) {
          return Response.json({ domains: [] });
        }
        return Response.json({ message: "Post-purchase Convex blip" }, { status: 502 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    const partial = await authed.action(api.v2.domains.index.buy, {
      appId: v2AppId,
      domain: "guardbuy.app",
      maxPriceCents: 2000,
    });
    expect(partial).toMatchObject({
      purchased: true,
      domainName: "guardbuy.app",
      priceCents: 1200,
      setupPending: true,
    });
    expect(partial.setupError).toMatch(/Post-purchase Convex blip/i);
    expect(partial.domain.status).toBe("unverified");
    const saved = await t.run((ctx) => ctx.db.get("v2Domains", partial.domain.domainId));
    expect(saved?.hostname).toBe("guardbuy.app");
  });

  test("updateCloudflareTokens refuses stale refresh overwrite after reconnect", async () => {
    const t = setupTest();
    const { userId } = await seedUserAndApps(t, {
      withCloudflare: {
        accountId: "cf_same_acct",
        accessToken: "new_reconnected_token",
        refreshToken: "new_reconnected_refresh",
      },
    });
    const current = await t.query(internal.v2.connections.internal.getAccountRow, { userId });
    const currentSealed = current!.cloudflare!.accessToken;

    // Stale refresh using an older expectedAccessToken must be rejected
    const staleUpdated = await t.mutation(internal.v2.connections.internal.updateCloudflareTokens, {
      userId,
      accountId: "cf_same_acct",
      expectedAccessToken: "old_pre_reconnect_sealed_token",
      accessToken: "stale_refreshed_sealed_token",
    });
    expect(staleUpdated).toBe(false);

    const afterStale = await t.query(internal.v2.connections.internal.getAccountRow, { userId });
    expect(afterStale?.cloudflare?.accessToken).toBe(currentSealed);

    // Matching expectedAccessToken succeeds
    const validUpdated = await t.mutation(internal.v2.connections.internal.updateCloudflareTokens, {
      userId,
      accountId: "cf_same_acct",
      expectedAccessToken: currentSealed,
      accessToken: "valid_refreshed_sealed_token",
    });
    expect(validUpdated).toBe(true);
    const afterValid = await t.query(internal.v2.connections.internal.getAccountRow, { userId });
    expect(afterValid?.cloudflare?.accessToken).toBe("valid_refreshed_sealed_token");
  });

  test("link skips validate_custom_domains within cooldown or when Convex already verified, and verifyScheduled checks read-only first", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T15:00:00Z"));

    const t = setupTest();
    const { userId, v2AppId } = await seedUserAndApps(t, { withConvex: true });

    let convexVerified = false;
    let validateCalls = 0;
    let canonicalUpdatedTo: string | null = null;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/validate_custom_domains")) {
        validateCalls++;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        return Response.json({
          domains: [
            {
              creationTime: Date.now(),
              deploymentName: "vivid-otter-456",
              requestDestination: "convexSite",
              domain: "cool.orbitv2.dev",
              verificationTime: convexVerified ? Date.now() : null,
            },
          ],
        });
      }
      if (url === "https://vivid-otter-456.convex.cloud/api/v1/update_canonical_url") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { url?: string };
        canonicalUpdatedTo = body.url ?? null;
        return Response.json({});
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // 1. Initial link runs validate_custom_domains once
    const first = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "cool.orbitv2.dev",
    });
    expect(first.status).toBe("unverified");
    expect(validateCalls).toBe(1);

    // 2. Rapid poll 15s later (inside VALIDATE_COOLDOWN_MS) skips validate_custom_domains and preserves lastCheckedAt
    vi.setSystemTime(Date.now() + 15_000);
    const second = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "cool.orbitv2.dev",
    });
    expect(second.status).toBe("unverified");
    expect(second.lastCheckedAt).toBe(first.lastCheckedAt);
    expect(validateCalls).toBe(1);

    // 3. Poll after VALIDATE_COOLDOWN_MS elapses runs validate_custom_domains again
    vi.setSystemTime(first.lastCheckedAt + VALIDATE_COOLDOWN_MS + 1_000);
    const third = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "cool.orbitv2.dev",
    });
    expect(third.status).toBe("unverified");
    expect(third.lastCheckedAt).toBeGreaterThan(first.lastCheckedAt);
    expect(validateCalls).toBe(2);

    // 4. Convex finishes verification asynchronously -> verifyScheduled sees verificationTime on initial list and skips validate_custom_domains!
    convexVerified = true;
    await advanceTime(t, V2_DOMAIN_RECHECK_DELAYS_MS[0] + 1_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(validateCalls).toBe(2);
    expect(canonicalUpdatedTo).toBe("https://cool.orbitv2.dev");
    const row = await t.run((ctx) => ctx.db.get("v2Domains", first.domainId));
    expect(row?.state.kind).toBe("verified");
  });

  test("Cloudflare auto-DNS unchanged records respect cooldown while changed records trigger validation, and verifyScheduled skips missing Convex domains", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T16:00:00Z"));

    const t = setupTest();
    const { userId, v2AppId } = await seedUserAndApps(t, {
      withConvex: true,
      withCloudflare: {
        accountId: "cf_cd_acct",
        accessToken: "cf_cd_tok",
        expiresAt: Date.now() + 3_600_000,
      },
    });

    let validateCalls = 0;
    let domainExistsOnConvex = false;
    let cfRecords: Array<{ id: string; type: string; name: string; content: string; proxied?: boolean }> =
      [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/v1/token_details")) {
        return Response.json({ type: "teamToken", teamId: 77 });
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/create_custom_domain")) {
        domainExistsOnConvex = true;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/validate_custom_domains")) {
        validateCalls++;
        return Response.json({});
      }
      if (url.endsWith("/v1/deployments/vivid-otter-456/custom_domains")) {
        return Response.json({
          domains: domainExistsOnConvex
            ? [
                {
                  creationTime: Date.now(),
                  deploymentName: "vivid-otter-456",
                  requestDestination: "convexSite",
                  domain: "cfcool.orbitv2.dev",
                  verificationTime: null,
                },
              ]
            : [],
        });
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/zones?")) {
        return Response.json({
          success: true,
          errors: [],
          messages: [],
          result: [{ id: "zone_cfcool", name: "orbitv2.dev" }],
        });
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/zones/zone_cfcool/dns_records?")) {
        const parsed = new URL(url);
        const typeFilter = parsed.searchParams.get("type");
        const nameFilter = parsed.searchParams.get("name.exact") ?? parsed.searchParams.get("name");
        const filtered = cfRecords.filter(
          (r) => (!typeFilter || r.type === typeFilter) && (!nameFilter || r.name === nameFilter),
        );
        return Response.json({ success: true, errors: [], messages: [], result: filtered });
      }
      if (
        url === "https://api.cloudflare.com/client/v4/zones/zone_cfcool/dns_records" &&
        init?.method === "POST"
      ) {
        const body = JSON.parse(String(init.body ?? "{}")) as {
          type: string;
          name: string;
          content: string;
          proxied?: boolean;
        };
        const created = { id: `rec_${cfRecords.length + 1}`, ...body };
        cfRecords.push(created);
        return Response.json({ success: true, errors: [], messages: [], result: created });
      }
      if (
        url.startsWith("https://api.cloudflare.com/client/v4/zones/zone_cfcool/dns_records/") &&
        init?.method === "PUT"
      ) {
        const id = url.split("/").pop()!;
        const body = JSON.parse(String(init.body ?? "{}")) as {
          type: string;
          name: string;
          content: string;
          proxied?: boolean;
        };
        cfRecords = cfRecords.map((r) => (r.id === id ? { id, ...body } : r));
        return Response.json({ success: true, errors: [], messages: [], result: { id, ...body } });
      }
      return Response.json({ Answer: [] });
    }) as typeof fetch;

    // 1. First link creates DNS records in Cloudflare and calls validate_custom_domains once
    const first = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "cfcool.orbitv2.dev",
    });
    expect(first.dnsAutoConfigured).toBe(true);
    expect(validateCalls).toBe(1);
    expect(cfRecords).toHaveLength(2);

    // 2. Rapid poll 15s later with matching Cloudflare records (changed: false) skips validation & preserves lastCheckedAt
    vi.setSystemTime(Date.now() + 15_000);
    const second = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "cfcool.orbitv2.dev",
    });
    expect(second.dnsAutoConfigured).toBe(true);
    expect(second.lastCheckedAt).toBe(first.lastCheckedAt);
    expect(validateCalls).toBe(1);

    // 3. If a Cloudflare DNS record drifted (e.g. flipped to proxied: true), upsert updates it (changed: true) and bypasses cooldown!
    cfRecords = cfRecords.map((r) => (r.type === "CNAME" ? { ...r, proxied: true } : r));
    vi.setSystemTime(Date.now() + 10_000);
    const third = await t.action(internal.v2.domains.internal.link, {
      userId,
      appId: v2AppId,
      domain: "cfcool.orbitv2.dev",
    });
    expect(third.dnsAutoConfigured).toBe(true);
    expect(third.lastCheckedAt).toBeGreaterThan(first.lastCheckedAt);
    expect(validateCalls).toBe(2);
    expect(cfRecords.find((r) => r.type === "CNAME")?.proxied).toBe(false);

    // 4. If domain was externally deleted from Convex, verifyScheduled returns early without calling validate_custom_domains
    domainExistsOnConvex = false;
    await advanceTime(t, V2_DOMAIN_RECHECK_DELAYS_MS[0] + 1_000);
    await t.finishInProgressScheduledFunctions();
    expect(validateCalls).toBe(2);
  });
});

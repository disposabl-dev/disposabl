import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import publishingSchema from "../convex/components/publishing/schema";
import { SEARCH_WINDOW_LIMIT } from "../convex/domains/internal";
import { sealSecret } from "../convex/v2/lib/core";
import {
  buildRequiredDnsRecords,
  buildSearchCandidates,
  normalizeDomain,
  parseDomainParts,
} from "../convex/lib/domains";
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
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("files", defineSchema({}), mockFilesModules);
  t.registerComponent("publishing", publishingSchema, publishingModules);
  return t;
}

async function seedUserAndApp(
  t: ReturnType<typeof setupTest>,
  opts: { withConvex?: boolean } = {},
): Promise<{ userId: Id<"users">; appId: Id<"v2Apps"> }> {
  const userId = await t.run(async (ctx) => ctx.db.insert("users", {}));
  const appId = await t.run(async (ctx) =>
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
  if (opts.withConvex) {
    const accessToken = await sealSecret(userId, "convex:77", "team:acme|secret-token");
    await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId,
        convex: { teamId: 77, teamSlug: "acme", accessToken },
      });
    });
  }
  return { userId, appId };
}

describe("domain utilities", () => {
  test("normalizes valid domains and rejects reserved/invalid hosts", () => {
    expect(normalizeDomain("  HTTPS://App.MyBrand.COM/path?x=1 ")).toBe("app.mybrand.com");
    expect(normalizeDomain("snowglobe3d.app.")).toBe("snowglobe3d.app");
    expect(() => normalizeDomain("my-app.disposabl.xyz")).toThrow(/reserved/i);
    expect(() => normalizeDomain("foo.convex.site")).toThrow(/reserved/i);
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

  test("builds distinct DNS records for Convex native vs Free Disposabl Edge", () => {
    const convexRecs = buildRequiredDnsRecords({
      hostname: "app.chef.com",
      apexDomain: "chef.com",
      subdomain: "app",
      isApex: false,
      routingMode: "convex",
      appSlug: "snowglobe-3d",
      convexDeploymentName: "cool-chef-123",
      verificationToken: "tok123",
    });
    expect(convexRecs).toHaveLength(1);
    expect(convexRecs[0]).toMatchObject({
      type: "CNAME",
      host: "app",
      value: "cool-chef-123.convex.site",
    });

    const edgeRecs = buildRequiredDnsRecords({
      hostname: "chef.com",
      apexDomain: "chef.com",
      subdomain: "",
      isApex: true,
      routingMode: "gateway",
      appSlug: "snowglobe-3d",
      verificationToken: "tok123",
    });
    expect(edgeRecs).toHaveLength(2);
    expect(edgeRecs[0]).toMatchObject({
      type: "ALIAS",
      host: "@",
      value: "snowglobe-3d.disposabl.xyz",
    });
    expect(edgeRecs[1]).toMatchObject({
      type: "TXT",
      host: "_disposabl",
      value: "disposabl-verify=tok123",
    });
  });
});

describe("domains backend workflows", () => {
  let prevEncKey: string | undefined;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    prevEncKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    process.env.CONNECTIONS_ENCRYPTION_KEY = TEST_ENC_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    if (prevEncKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
    else process.env.CONNECTIONS_ENCRYPTION_KEY = prevEncKey;
  });

  test("keyless domain search returns live availability + pricing and enforces per-user rate limit", async () => {
    const t = setupTest();
    const { userId } = await seedUserAndApp(t);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/registrar/domains/search")) {
        return new Response(
          JSON.stringify({
            results: [
              { domain: "snowglobe3d.com", available: false },
              { domain: "snowglobe3d.app", available: true, price: 14, renewalPrice: 14, premium: false },
              { domain: "snowglobe3d.dev", available: true, price: 13, renewalPrice: 13, premium: false },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    const first = await t.action(internal.domains.internal.search, {
      userId,
      query: "snowglobe3d",
      tlds: ["com", "app", "dev"],
    });
    expect(first.pricingSource).toBe("live");
    expect(first.availabilitySource).toBe("live");
    expect(first.rateLimit.remaining).toBe(SEARCH_WINDOW_LIMIT - 1);
    expect(first.results.find((r) => r.domain === "snowglobe3d.com")).toMatchObject({
      available: "taken",
      source: "live",
    });
    expect(first.results.find((r) => r.domain === "snowglobe3d.app")).toMatchObject({
      available: "available",
      priceCents: 1400,
      source: "live",
    });

    for (let i = 1; i < SEARCH_WINDOW_LIMIT; i++) {
      await t.action(internal.domains.internal.search, {
        userId,
        query: `chef${i}`,
        tlds: ["app"],
      });
    }

    await expect(
      t.action(internal.domains.internal.search, {
        userId,
        query: "one-too-many",
        tlds: ["app"],
      }),
    ).rejects.toThrow(/rate limit reached/i);
  });

  test("falls back to keyless RDAP + default pricing if live search endpoint is unavailable", async () => {
    const t = setupTest();
    const { userId } = await seedUserAndApp(t);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/registrar/domains/search")) {
        return new Response("Unavailable", { status: 503 });
      }
      if (url.includes("snowglobe3d.com")) return new Response("{}", { status: 200 });
      if (url.includes("rdap")) return new Response("Not Found", { status: 404 });
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    const res = await t.action(internal.domains.internal.search, {
      userId,
      query: "snowglobe3d",
      tlds: ["com", "app"],
    });
    expect(res.pricingSource).toBe("fallback");
    expect(res.availabilitySource).toBe("rdap");
    expect(res.results.find((r) => r.domain === "snowglobe3d.com")?.available).toBe("taken");
    expect(res.results.find((r) => r.domain === "snowglobe3d.app")).toMatchObject({
      available: "available",
      priceCents: 1400,
      source: "rdap",
    });
  });

  test("connects via Convex Custom Domains on Pro and refreshes via validate_custom_domains", async () => {
    const t = setupTest();
    const { userId, appId } = await seedUserAndApp(t, { withConvex: true });

    let convexVerified = false;
    let validatedCount = 0;

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) {
        return new Response(JSON.stringify({ type: "teamToken", teamId: 77 }), { status: 200 });
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/create_custom_domain")) {
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/validate_custom_domains")) {
        validatedCount++;
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/custom_domains")) {
        return new Response(
          JSON.stringify({
            domains: [
              {
                creationTime: 1700000000000,
                deploymentName: "cool-chef-123",
                requestDestination: "convexSite",
                domain: "app.snowglobe3d.io",
                verificationTime: convexVerified ? 1700000050000 : null,
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/deployments/cool-chef-123/delete_custom_domain")) {
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    const connected = await t.action(internal.domains.internal.connect, {
      userId,
      appId,
      domain: "app.snowglobe3d.io",
    });
    expect(connected.routingMode).toBe("convex");
    expect(connected.status).toBe("pending_dns");
    expect(connected.isPrimary).toBe(true);
    expect(connected.dnsRecords[0]?.value).toBe("cool-chef-123.convex.site");

    convexVerified = true;
    const refreshed = await t.action(internal.domains.internal.refresh, {
      userId,
      appId,
      domainId: connected._id,
    });
    expect(validatedCount).toBeGreaterThanOrEqual(2);
    expect(refreshed.convexDomains[0]?.verified).toBe(true);
    expect(refreshed.domains[0]?.status).toBe("active");
    expect(refreshed.domains[0]?.convexSyncStatus).toBe("synced");

    const removed = await t.action(internal.domains.internal.remove, {
      userId,
      appId,
      domainId: connected._id,
    });
    expect(removed).toEqual({ removed: true, hostname: "app.snowglobe3d.io" });
  });

  test("falls back automatically to Free Disposabl Edge when Convex requires Pro and routes via gateway", async () => {
    const t = setupTest();
    const { userId, appId } = await seedUserAndApp(t, { withConvex: true });

    let dnsReady = false;
    let verificationTxt = "";

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) {
        return new Response(JSON.stringify({ type: "teamToken", teamId: 77 }), { status: 200 });
      }
      if (url.includes("/create_custom_domain") || url.includes("/validate_custom_domains") || url.includes("/custom_domains")) {
        return new Response(
          JSON.stringify({ message: "Custom domains require a Convex Pro plan. Upgrade to continue." }),
          { status: 403 },
        );
      }
      if (url.includes("dns-query") && dnsReady) {
        if (url.includes("type=CNAME")) {
          return new Response(JSON.stringify({ Answer: [{ data: "snowglobe-3d.disposabl.xyz." }] }), {
            status: 200,
          });
        }
        if (url.includes("type=TXT")) {
          return new Response(JSON.stringify({ Answer: [{ data: `"${verificationTxt}"` }] }), {
            status: 200,
          });
        }
      }
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    const connected = await t.action(internal.domains.internal.connect, {
      userId,
      appId,
      domain: "menu.myfreeapp.com",
    });
    expect(connected.routingMode).toBe("gateway");
    expect(connected.convexSyncStatus).toBe("pro_plan_required");
    expect(connected.status).toBe("pending_dns");
    expect(connected.dnsRecords).toHaveLength(2);

    const beforeResolve = await t.query(api.v2.gateway.resolve, {
      hostname: "menu.myfreeapp.com",
    });
    expect(beforeResolve).toBeNull();

    verificationTxt = connected.dnsRecords.find((r) => r.type === "TXT")?.value ?? "";
    dnsReady = true;
    const refreshed = await t.action(internal.domains.internal.refresh, {
      userId,
      appId,
      domainId: connected._id,
    });
    expect(refreshed.domains[0]?.status).toBe("active");

    const afterResolve = await t.query(api.v2.gateway.resolve, {
      hostname: "menu.myfreeapp.com",
    });
    expect(afterResolve).toEqual({ origin: "https://cool-chef-123.convex.site" });
  });

  test("reserves an available domain with checkout URL and pre-configured DNS instructions (zero env vars)", async () => {
    const t = setupTest();
    const { userId, appId } = await seedUserAndApp(t);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/v1/registrar/domains/search")) {
        return new Response(
          JSON.stringify({
            results: [{ domain: "mynewchef.app", available: true, price: 14, renewalPrice: 14, premium: false }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    await expect(
      t.action(internal.domains.internal.buy, {
        userId,
        appId,
        domain: "mynewchef.app",
        maxPriceCents: 1000,
      }),
    ).rejects.toThrow(/exceeds maxPriceCents/i);

    const bought = await t.action(internal.domains.internal.buy, {
      userId,
      appId,
      domain: "mynewchef.app",
      maxPriceCents: 2000,
    });
    expect(bought.checkoutRequired).toBe(true);
    expect(bought.checkoutUrl).toContain("mynewchef.app");
    expect(bought.priceCents).toBe(1400);
    expect(bought.domain.hostname).toBe("mynewchef.app");
    expect(bought.domain.source).toBe("purchased");
    expect(bought.domain.status).toBe("pending_dns");
    expect(bought.domain.dnsRecords.some((r) => r.type === "ALIAS" && r.value === "snowglobe-3d.disposabl.xyz")).toBe(true);
    expect(bought.domain.dnsRecords.some((r) => r.type === "TXT" && r.host === "_disposabl")).toBe(true);
  });
});

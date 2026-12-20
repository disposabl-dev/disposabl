import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import publishingSchema from "../convex/components/publishing/schema";
import { SEARCH_WINDOW_LIMIT } from "../convex/domains/internal";
import { sealSecret } from "../convex/lib/core";
import {
  buildRequiredDnsRecords,
  buildSearchCandidates,
  normalizeDomain,
  parseDomainParts,
  parsePorkbunPricingPayload,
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
): Promise<{ userId: Id<"users">; appId: Id<"apps"> }> {
  const userId = await t.run(async (ctx) => ctx.db.insert("users", {}));
  const appId = await t.run(async (ctx) =>
    ctx.db.insert("apps", {
      userId,
      name: "Pocket Chef",
      slug: "pocket-chef",
      platforms: ["web", "ios", "android"],
      githubOwner: "disposabl",
      githubRepoName: "pocket-chef",
      githubRepositoryId: 9001,
      convexProjectId: 4242,
      convexSiteUrl: "https://cool-chef-123.convex.site",
      activePreviewCount: 0,
      latestDeployments: [],
    }),
  );
  if (opts.withConvex) {
    const sealedAccessToken = await sealSecret(userId, "convex:77", "team:acme|secret-token");
    await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        userId,
        convex: { teamId: 77, teamSlug: "acme", sealedAccessToken },
      });
    });
  }
  return { userId, appId };
}

describe("domain utilities", () => {
  test("normalizes valid domains and rejects reserved/invalid hosts", () => {
    expect(normalizeDomain("  HTTPS://App.MyBrand.COM/path?x=1 ")).toBe("app.mybrand.com");
    expect(normalizeDomain("pocketchef.app.")).toBe("pocketchef.app");
    expect(() => normalizeDomain("my-app.disposabl.xyz")).toThrow(/reserved/i);
    expect(() => normalizeDomain("foo.convex.site")).toThrow(/reserved/i);
    expect(() => normalizeDomain("127.0.0.1")).toThrow(/valid domain/i);
    expect(() => normalizeDomain("notadomain")).toThrow(/valid domain/i);
  });

  test("parses apex vs subdomain and two-part ccTLDs", () => {
    expect(parseDomainParts("pocketchef.app")).toEqual({
      hostname: "pocketchef.app",
      apexDomain: "pocketchef.app",
      subdomain: "",
      isApex: true,
      tld: "app",
    });
    expect(parseDomainParts("api.v2.pocketchef.co.uk")).toEqual({
      hostname: "api.v2.pocketchef.co.uk",
      apexDomain: "pocketchef.co.uk",
      subdomain: "api.v2",
      isApex: false,
      tld: "co.uk",
    });
  });

  test("builds prioritized search candidates and parses Porkbun public pricing", () => {
    const cands = buildSearchCandidates("Pocket Chef.dev");
    expect(cands[0]).toEqual({ domain: "pocket-chef.dev", tld: "dev" });
    expect(cands.length).toBeGreaterThanOrEqual(6);

    const prices = parsePorkbunPricingPayload({
      status: "SUCCESS",
      pricing: {
        com: { registration: "11.08", renewal: "11.08" },
        xyz: { registration: "2.08", renewal: "13.08" },
      },
    });
    expect(prices.com).toEqual({ regCents: 1108, renewCents: 1108 });
    expect(prices.xyz).toEqual({ regCents: 208, renewCents: 1308 });
  });

  test("builds distinct DNS records for Convex native vs Free Disposabl Edge", () => {
    const convexRecs = buildRequiredDnsRecords({
      hostname: "app.chef.com",
      apexDomain: "chef.com",
      subdomain: "app",
      isApex: false,
      routingMode: "convex",
      appSlug: "pocket-chef",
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
      appSlug: "pocket-chef",
      verificationToken: "tok123",
    });
    expect(edgeRecs).toHaveLength(2);
    expect(edgeRecs[0]).toMatchObject({
      type: "ALIAS",
      host: "@",
      value: "pocket-chef.disposabl.xyz",
    });
    expect(edgeRecs[1]).toMatchObject({
      type: "TXT",
      host: "_disposabl",
      value: "disposabl-verify=tok123",
    });
  });
});

describe("domains backend workflows", () => {
  const prevEnv: Record<string, string | undefined> = {};
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    for (const key of [
      "CONNECTIONS_ENCRYPTION_KEY",
      "PORKBUN_API_KEY",
      "PORKBUN_SECRET_API_KEY",
      "DOMAIN_REGISTRAR_MODE",
      "CLOUDFLARE_ZONE_ID",
      "CLOUDFLARE_API_TOKEN",
    ]) {
      prevEnv[key] = process.env[key];
      delete process.env[key];
    }
    process.env.CONNECTIONS_ENCRYPTION_KEY = TEST_ENC_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    for (const [key, val] of Object.entries(prevEnv)) {
      if (val === undefined) delete process.env[key];
      else process.env[key] = val;
    }
  });

  test("free domain search returns live pricing + RDAP availability and enforces per-user rate limit", async () => {
    const t = setupTest();
    const { userId } = await seedUserAndApp(t);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.porkbun.com/api/json/v3/pricing/get")) {
        return new Response(
          JSON.stringify({
            status: "SUCCESS",
            pricing: {
              com: { registration: "10.99", renewal: "10.99" },
              app: { registration: "14.00", renewal: "14.00" },
              dev: { registration: "12.00", renewal: "12.00" },
            },
          }),
          { status: 200 },
        );
      }
      if (url.includes("pocketchef.com")) return new Response("{}", { status: 200 });
      if (url.includes("rdap")) return new Response("Not Found", { status: 404 });
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    const first = await t.action(internal.domains.internal.search, {
      userId,
      query: "pocketchef",
      tlds: ["com", "app", "dev"],
    });
    expect(first.pricingSource).toBe("porkbun_live");
    expect(first.availabilitySource).toBe("rdap");
    expect(first.rateLimit.remaining).toBe(SEARCH_WINDOW_LIMIT - 1);
    expect(first.results.find((r) => r.domain === "pocketchef.com")).toMatchObject({
      available: "taken",
      priceCents: 1099,
    });
    expect(first.results.find((r) => r.domain === "pocketchef.app")).toMatchObject({
      available: "available",
      priceCents: 1400,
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
                domain: "app.pocketchef.io",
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
      domain: "app.pocketchef.io",
    });
    expect(connected.routingMode).toBe("convex");
    expect(connected.status).toBe("pending_dns");
    expect(connected.isPrimary).toBe(true);
    expect(connected.dnsRecords[0]?.value).toBe("cool-chef-123.convex.site");

    // Simulate DNS propagation and Convex verification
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
    expect(removed).toEqual({ removed: true, hostname: "app.pocketchef.io" });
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
          return new Response(JSON.stringify({ Answer: [{ data: "pocket-chef.disposabl.xyz." }] }), {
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
    // Zero gating: automatically switched to free gateway mode
    expect(connected.routingMode).toBe("gateway");
    expect(connected.convexSyncStatus).toBe("pro_plan_required");
    expect(connected.status).toBe("pending_dns");
    expect(connected.dnsRecords).toHaveLength(2);

    // Gateway should NOT route unverified pending domain yet
    const beforeResolve = await t.query(api.gateway.index.resolve, {
      hostname: "menu.myfreeapp.com",
    });
    expect(beforeResolve).toBeNull();

    // Point DNS + TXT record and refresh
    verificationTxt = connected.dnsRecords.find((r) => r.type === "TXT")?.value ?? "";
    dnsReady = true;
    const refreshed = await t.action(internal.domains.internal.refresh, {
      userId,
      appId,
      domainId: connected._id,
    });
    expect(refreshed.domains[0]?.status).toBe("active");

    // Gateway now resolves custom domain directly to the app's Convex site origin!
    const afterResolve = await t.query(api.gateway.index.resolve, {
      hostname: "menu.myfreeapp.com",
    });
    expect(afterResolve).toEqual({ origin: "https://cool-chef-123.convex.site" });
  });

  test("buys a domain via Porkbun and automatically configures DNS and connects it to the app", async () => {
    const t = setupTest();
    const { userId, appId } = await seedUserAndApp(t);
    process.env.PORKBUN_API_KEY = "pk1_sb_test";
    process.env.PORKBUN_SECRET_API_KEY = "sk1_sb_test";

    const dnsCreated: Array<{ name: string; type: string; content: string }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/pricing/get")) {
        return new Response(
          JSON.stringify({ status: "SUCCESS", pricing: { app: { registration: "14.08", renewal: "14.08" } } }),
          { status: 200 },
        );
      }
      if (url.includes("/domain/checkDomain/")) {
        return new Response(
          JSON.stringify({
            status: "SUCCESS",
            response: { avail: "yes", price: "14.08", regularPrice: "14.08", premium: "no" },
          }),
          { status: 200 },
        );
      }
      if (url.includes("/domain/create/")) {
        return new Response(JSON.stringify({ status: "SUCCESS" }), { status: 200 });
      }
      if (url.includes("/dns/create/")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          name: string;
          type: string;
          content: string;
        };
        dnsCreated.push(body);
        return new Response(JSON.stringify({ status: "SUCCESS", id: "1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ Answer: [] }), { status: 200 });
    }) as typeof fetch;

    // Guardrail: rejects when maxPriceCents is below actual cost
    await expect(
      t.action(internal.domains.internal.buy, {
        userId,
        appId,
        domain: "mynewchef.app",
        maxPriceCents: 1000,
      }),
    ).rejects.toThrow(/exceeds maxPriceCents/i);

    // Succeeds and auto-configures DNS + connects
    const bought = await t.action(internal.domains.internal.buy, {
      userId,
      appId,
      domain: "mynewchef.app",
      maxPriceCents: 2000,
    });
    expect(bought.purchased).toBe(true);
    expect(bought.dnsAutoConfigured).toBe(true);
    expect(bought.domain.hostname).toBe("mynewchef.app");
    expect(bought.domain.source).toBe("purchased");
    expect(dnsCreated.length).toBe(2);
    expect(dnsCreated.some((r) => r.type === "ALIAS" && r.content === "pocket-chef.disposabl.xyz")).toBe(true);
    expect(dnsCreated.some((r) => r.type === "TXT" && r.name === "_disposabl")).toBe(true);
  });
});

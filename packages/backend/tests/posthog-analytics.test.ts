import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema } from "convex/server";
import { internal } from "../convex/_generated/api";
import { hashState, sealSecret } from "../convex/lib/core";
import {
  removeConvexPostHogIntegrations,
  syncConvexPostHogIntegrations,
} from "../convex/lib/convex";
import {
  classifyPostHogProjectLimit,
  createPkcePair,
  createPostHogProject,
  extractOrgProjectLimit,
  FULL_CAPTURE_PROJECT_SETTINGS,
  POSTHOG_CIMD_PATH,
  POSTHOG_FREE_PROJECT_LIMIT,
  POSTHOG_OAUTH_AUTHORIZE_URL,
  POSTHOG_OAUTH_SCOPES,
  POSTHOG_PAYG_PROJECT_LIMIT,
  posthogClientConfig,
  posthogFlowUrl,
  renderPostHogCimdDocument,
} from "../convex/lib/posthog";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const origFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = origFetch;
});

describe("PostHog OAuth CIMD & PKCE", () => {
  test("renders valid PostHog CIMD metadata document without pre-registration", () => {
    const doc = renderPostHogCimdDocument("https://disposabl.com");
    expect(doc.client_id).toBe(`https://disposabl.com${POSTHOG_CIMD_PATH}`);
    expect(doc.client_name).toBe("Disposabl");
    expect(doc.client_name.toLowerCase()).not.toContain("posthog");
    expect(doc.token_endpoint_auth_method).toBe("none");
    expect(doc.redirect_uris).toEqual(["https://disposabl.com/webhooks/connections/posthog"]);
    expect(doc["com.posthog"].scopes).toEqual([...POSTHOG_OAUTH_SCOPES]);
  });

  test("posthogClientConfig falls back to CIMD URL when no pre-registered OAuth client ID is set", () => {
    const cfg = posthogClientConfig("https://example.convex.site");
    expect(cfg.isCimd).toBe(true);
    expect(cfg.clientId).toBe(`https://example.convex.site${POSTHOG_CIMD_PATH}`);
    expect(cfg.redirectUri).toBe("https://example.convex.site/webhooks/connections/posthog");
  });

  test("generates RFC 7636 PKCE S256 verifier/challenge and region-agnostic authorize URL", async () => {
    const prevKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    process.env.CONNECTIONS_ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    try {
      const { codeVerifier, codeChallenge } = await createPkcePair();
      expect(codeVerifier.length).toBeGreaterThanOrEqual(43);
      expect(codeChallenge).not.toBe(codeVerifier);
      expect(/^[A-Za-z0-9_-]+$/.test(codeChallenge)).toBe(true);

      const { url } = posthogFlowUrl("11111111-2222-3333-4444-555555555555", codeChallenge);
      expect(url.startsWith(POSTHOG_OAUTH_AUTHORIZE_URL)).toBe(true);
      const parsed = new URL(url);
      expect(parsed.searchParams.get("response_type")).toBe("code");
      expect(parsed.searchParams.get("code_challenge")).toBe(codeChallenge);
      expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
      expect(parsed.searchParams.get("scope")).toBe(POSTHOG_OAUTH_SCOPES.join(" "));
      expect(parsed.searchParams.get("state")).toBe("11111111-2222-3333-4444-555555555555");
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
    }
  });
});

describe("PostHog project creation & plan limit classification (only on error)", () => {
  test("creates a PostHog project with full capture settings enabled", async () => {
    let capturedBody: Record<string, unknown> | null = null;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({ id: 42, name: "Focus Tasks", api_token: "phc_live_token_123", is_demo: false }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const res = await createPostHogProject(
      "https://us.posthog.com",
      "pha_test",
      "org-uuid-1",
      "Focus Tasks",
      ["https://focus-tasks.disposabl.xyz"],
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.project).toEqual({
        id: 42,
        name: "Focus Tasks",
        apiToken: "phc_live_token_123",
        isDemo: false,
      });
    }
    expect(capturedBody).toMatchObject({
      name: "Focus Tasks",
      ...FULL_CAPTURE_PROJECT_SETTINGS,
      app_urls: ["https://focus-tasks.disposabl.xyz"],
    });
  });

  test("surfaces 1-project Free plan limit ONLY when project creation fails", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.endsWith("/projects/")) {
        return new Response(
          JSON.stringify({
            detail:
              "You have reached the maximum limit of allowed projects for your current plan. Upgrade your plan to be able to create and manage more projects.",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/organizations/org-free/")) {
        return new Response(
          JSON.stringify({ id: "org-free", name: "Solo", available_product_features: [] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/projects/?limit=100")) {
        return new Response(
          JSON.stringify({
            results: [{ id: 10, name: "Default project", api_token: "phc_existing_1", is_demo: false }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const res = await createPostHogProject(
      "https://us.posthog.com",
      "pha_test",
      "org-free",
      "Second App",
      [],
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errorCode).toBe("posthog_project_limit");
      expect(res.limitTier).toBe("free");
      expect(res.projectLimit).toBe(POSTHOG_FREE_PROJECT_LIMIT);
      expect(res.message).toContain("1 project");
      expect(res.message).toContain("6 projects");
      expect(res.billingUrl).toBe("https://us.posthog.com/organization/billing");
      expect(res.existingProjects?.map((p) => p.id)).toEqual([10]);
    }
  });

  test("surfaces 6-project Pay-as-you-go plan limit when org hits 6 projects", async () => {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.endsWith("/projects/")) {
        return new Response(
          JSON.stringify({
            detail:
              "You have reached the maximum limit of allowed projects for your current plan. Upgrade your plan to be able to create and manage more projects.",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.endsWith("/organizations/org-payg/")) {
        return new Response(
          JSON.stringify({
            id: "org-payg",
            name: "Studio",
            available_product_features: [{ key: "organizations_projects", limit: 6 }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/projects/?limit=100")) {
        return new Response(
          JSON.stringify({
            results: Array.from({ length: 6 }, (_, i) => ({
              id: 100 + i,
              name: `App ${i + 1}`,
              api_token: `phc_app_${i + 1}`,
              is_demo: false,
            })),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const res = await createPostHogProject(
      "https://eu.posthog.com",
      "pha_test",
      "org-payg",
      "Seventh App",
      [],
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errorCode).toBe("posthog_project_limit");
      expect(res.limitTier).toBe("pay_as_you_go");
      expect(res.projectLimit).toBe(POSTHOG_PAYG_PROJECT_LIMIT);
      expect(res.message).toContain("6 projects");
      expect(res.billingUrl).toBe("https://eu.posthog.com/organization/billing");
      expect(res.existingProjects?.length).toBe(6);
    }

    expect(extractOrgProjectLimit({ available_product_features: [{ key: "organizations_projects", limit: 6 }] })).toBe(6);
    expect(
      classifyPostHogProjectLimit({ orgLimit: null, nonDemoProjectCount: 1, apiHost: "https://us.posthog.com" }).limitTier,
    ).toBe("free");
    expect(
      classifyPostHogProjectLimit({ orgLimit: null, nonDemoProjectCount: 6, apiHost: "https://us.posthog.com" }).limitTier,
    ).toBe("pay_as_you_go");
  });
});

describe("Convex Deployment API PostHog integrations automation", () => {
  test("creates both postHogLogs and postHogErrorTracking for paid Convex Pro deployments and deletes cleanly", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (method === "GET" && url.endsWith("/api/v1/integrations")) {
        return new Response(
          JSON.stringify({ integrations: [{ id: "old_logs_id", logStreamType: "postHogLogs" }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (method === "DELETE") {
        return new Response(null, { status: 200 });
      }
      if (method === "POST" && url.endsWith("/api/v1/integrations")) {
        const kind = (body as { logStreamType?: string })?.logStreamType;
        return new Response(
          JSON.stringify({
            id: kind === "postHogLogs" ? "new_logs_1" : "new_err_1",
            logStreamType: kind,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const synced = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
    });

    expect(synced).toEqual({
      status: "active",
      logsIntegrationId: "new_logs_1",
      errorsIntegrationId: "new_err_1",
    });
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/old_logs_id"))).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.method === "POST" &&
          (c.body as { logStreamType?: string })?.logStreamType === "postHogLogs" &&
          (c.body as { serviceName?: string })?.serviceName === "focus-tasks",
      ),
    ).toBe(true);
    expect(
      calls.some(
        (c) =>
          c.method === "POST" &&
          (c.body as { logStreamType?: string })?.logStreamType === "postHogErrorTracking",
      ),
    ).toBe(true);

    calls.length = 0;
    await removeConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      logsIntegrationId: "new_logs_1",
      errorsIntegrationId: "new_err_1",
    });
    expect(calls.map((c) => `${c.method} ${c.url.split("/").at(-1)}`).sort()).toEqual([
      "DELETE new_err_1",
      "DELETE new_logs_1",
    ]);
  });

  test("gracefully reports pro_plan_required on Convex Free plan without throwing", async () => {
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ code: "ProPlanRequired", message: "Log streams require a Convex Pro plan." }),
        { status: 402, headers: { "Content-Type": "application/json" } },
      )) as typeof fetch;

    const synced = await syncConvexPostHogIntegrations("team:slug|tok", "free-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
    });

    expect(synced.status).toBe("pro_plan_required");
    expect(synced.note).toContain("Convex Pro");
  });
});

describe("PostHog OAuth flow state machine, CIMD endpoint & live analytics status", () => {
  test("round-trips PKCE connectionFlow, serves CIMD JSON, and reports disabled status without proactive limit warnings", async () => {
    const prevKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    const prevSite = process.env.CONVEX_SITE_URL;
    process.env.CONNECTIONS_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    try {
      const t = convexTest(schema, modules);
      registerStateMachines(t);
      t.registerComponent("staticHosting", defineSchema({}), { "./_generated/api.js": async () => ({}) });

      // 1. CIMD endpoint serves valid JSON with exact client_id match.
      const cimdRes = await t.fetch(POSTHOG_CIMD_PATH, { method: "GET" });
      expect(cimdRes.status).toBe(200);
      const cimd = (await cimdRes.json()) as {
        client_id: string;
        client_name: string;
        token_endpoint_auth_method: string;
        redirect_uris: string[];
        "com.posthog": { scopes: string[] };
      };
      expect(cimd.client_id).toBe(`https://some.convex.site${POSTHOG_CIMD_PATH}`);
      expect(cimd.client_name).toBe("Disposabl");
      expect(cimd.token_endpoint_auth_method).toBe("none");
      expect(cimd.redirect_uris).toEqual(["https://some.convex.site/webhooks/connections/posthog"]);
      expect(cimd["com.posthog"].scopes).toEqual([...POSTHOG_OAUTH_SCOPES]);

      // 2. PKCE state machine round-trips sealed verifier cleanly and saves PostHog connection.
      const { userId, appId } = await t.run(async (ctx) => {
        const uid = await ctx.db.insert("users", {
          provider: "google",
          verifiedEmail: "dev@example.com",
        });
        const aid = await ctx.db.insert("apps", {
          userId: uid,
          idempotencyKey: "k1",
          name: "Focus Tasks",
          platforms: ["web", "ios"],
          features: ["authentication"],
          visibility: "private",
          state: {
            kind: "ready",
            slug: "focus-tasks",
            github: { owner: "acme", installationId: "1", repoName: "focus-tasks", repositoryId: 1 },
            convex: {
              teamId: 1,
              projectId: 2,
              deploymentName: "focus-tasks-123",
              siteUrl: "https://focus-tasks-123.convex.site",
            },
            readyAt: Date.now(),
          },
        });
        return { userId: uid, appId: aid };
      });

      const state = "11111111-2222-3333-4444-555555555555";
      const stateHash = await hashState(state);
      const sealedVerifier = await sealSecret(userId, "v2:oauth:pkce:posthog", "pkce_verifier_secret");
      await t.mutation(internal.connections.internal.createFlow, {
        userId,
        provider: "posthog",
        stateHash,
        codeVerifier: sealedVerifier,
      });

      const claimed = await t.mutation(internal.connections.internal.claimFlow, {
        provider: "posthog",
        stateHash,
      });
      expect(claimed.userId).toBe(userId);
      expect(claimed.codeVerifier).toBe(sealedVerifier);

      const sealedTok = await sealSecret(userId, "posthog:us:org-1", "pha_secret_token");
      await t.mutation(internal.connections.internal.saveFlow, {
        flowId: claimed.flowId,
        connection: {
          posthog: {
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            organizationId: "org-1",
            organizationName: "Acme Org",
            email: "dev@example.com",
            accessToken: sealedTok,
            scopes: [...POSTHOG_OAUTH_SCOPES],
            connectedAt: Date.now(),
          },
        },
      });

      const acct = await t.query(internal.connections.internal.get, { userId });
      expect(acct.posthog).toMatchObject({
        region: "us",
        organizationId: "org-1",
        organizationName: "Acme Org",
        email: "dev@example.com",
      });
      expect("accessToken" in (acct.posthog ?? {})).toBe(false);

      // 3. Analytics status for an existing live app reports disabled with zero proactive limit warnings.
      const st = await t.query(internal.analytics.internal.status, { userId, appId });
      expect(st).toMatchObject({
        appId,
        status: "disabled",
        enabled: false,
        featureEnabled: false,
        account: {
          posthogConnected: true,
          organizationName: "Acme Org",
          region: "us",
        },
        project: null,
      });
      expect(st?.error).toBeUndefined();
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
    }
  });
});

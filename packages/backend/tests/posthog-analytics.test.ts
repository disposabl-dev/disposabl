import { register as registerAiBudget } from "@convex-dev/ai-budget/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, describe, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import {
  analytics,
  buildAiGenerationProperties,
  detectApiPlatform,
  detectMcpPlatform,
  inferAiProvider,
  isRequestTelemetryOptedOut,
  resolveAnalyticsPublicConfig,
} from "../convex/analytics/runtime";
import { api, internal } from "../convex/_generated/api";
import { budget } from "../convex/billing";
import { hashState, sealSecret } from "../convex/lib/core";
import { SCOPES } from "../convex/lib/crypto";
import {
  removeConvexPostHogIntegrations,
  syncConvexPostHogIntegrations,
} from "../convex/lib/convex";
import {
  classifyPostHogProjectLimit,
  configurePostHogProjectSettings,
  createPkcePair,
  createPostHogProject,
  extractOrgProjectLimit,
  FULL_CAPTURE_PROJECT_SETTINGS,
  getPostHogProject,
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
    const prevSite = process.env.CONVEX_SITE_URL;
    process.env.CONNECTIONS_ENCRYPTION_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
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
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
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
  test("updates existing integrations in place via PATCH without deleting, creates missing ones, and retains failed delete IDs", async () => {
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
      if (method === "PATCH" && url.endsWith("/api/v1/integrations/old_logs_id")) {
        return new Response(
          JSON.stringify({ id: "old_logs_id", logStreamType: "postHogLogs" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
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
      if (method === "DELETE" && url.endsWith("/old_logs_id")) {
        return new Response(null, { status: 200 });
      }
      if (method === "DELETE" && url.endsWith("/new_err_1")) {
        return new Response(JSON.stringify({ message: "Temporary Convex outage" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    // Managed stream ID (`old_logs_id`) is updated in place via PATCH without deleting, while missing error stream is created.
    const synced = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
      existingLogsId: "old_logs_id",
    });

    expect(synced).toEqual({
      status: "active",
      logsIntegrationId: "old_logs_id",
      errorsIntegrationId: "new_err_1",
    });
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
    expect(
      calls.some(
        (c) =>
          c.method === "PATCH" &&
          c.url.endsWith("/api/v1/integrations/old_logs_id") &&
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

    // Pre-existing manual Convex stream (no saved existingLogsId) is NEVER overwritten or taken over!
    calls.length = 0;
    const unmanagedSync = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
    });
    expect(unmanagedSync.status).toBe("active");
    expect(unmanagedSync.logsIntegrationId).toBeUndefined();
    expect(unmanagedSync.errorsIntegrationId).toBe("new_err_1");
    expect(unmanagedSync.note).toContain("left untouched");
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);

    calls.length = 0;
    const removed = await removeConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      logsIntegrationId: "old_logs_id",
      errorsIntegrationId: "new_err_1",
    });
    expect(removed.ok).toBe(false);
    expect(removed.remainingLogsId).toBeUndefined();
    expect(removed.remainingErrorsId).toBe("new_err_1");
    expect(removed.error).toContain("Temporary Convex outage");

    // Timed-out fresh POST create that succeeded server-side is immediately adopted via re-list!
    let listCount = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      if (method === "GET" && url.endsWith("/api/v1/integrations")) {
        listCount += 1;
        return Response.json({
          integrations:
            listCount === 1
              ? []
              : [
                  { id: "timed_out_logs_99", logStreamType: "postHogLogs" },
                  { id: "ok_err_100", logStreamType: "postHogErrorTracking" },
                ],
        });
      }
      if (method === "POST" && url.endsWith("/api/v1/integrations")) {
        const kind = (body as { logStreamType?: string })?.logStreamType;
        if (kind === "postHogLogs") {
          throw new Error("socket timeout after commit");
        }
        return Response.json({ id: "ok_err_100", logStreamType: kind });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;
    const recoveredSync = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
    });
    expect(recoveredSync).toEqual({
      status: "active",
      logsIntegrationId: "timed_out_logs_99",
      errorsIntegrationId: "ok_err_100",
    });

    // Manual stream with same serviceName+host but DIFFERENT apiKey is NEVER overwritten!
    const differentKeyCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      differentKeyCalls.push(`${method} ${url}`);
      if (method === "GET" && url.endsWith("/api/v1/integrations")) {
        return Response.json({
          integrations: [
            {
              id: "manual_other_key",
              logStreamType: "postHogLogs",
              host: "https://us.i.posthog.com",
              serviceName: "focus-tasks",
              apiKey: "phc_someone_elses_project",
            },
          ],
        });
      }
      if (method === "POST" && url.endsWith("/api/v1/integrations")) {
        return Response.json({ id: "err_fresh_1", logStreamType: "postHogErrorTracking" });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;
    const differentKeySync = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
    });
    expect(differentKeySync.logsIntegrationId).toBeUndefined();
    expect(differentKeyCalls.some((c) => c.startsWith("PATCH "))).toBe(false);

    // Full outage (both POST and immediate re-list fail) flags uncertainLogsCreate; next retry with
    // adoptUncertainLogs=true recovers ownership of the created stream!
    let outageStep = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url.endsWith("/api/v1/integrations")) {
        outageStep += 1;
        if (outageStep === 1) return Response.json({ integrations: [] });
        if (outageStep === 2) return new Response("Unavailable", { status: 503 });
        return Response.json({
          integrations: [{ id: "outage_created_logs", logStreamType: "postHogLogs" }],
        });
      }
      if (method === "POST") return new Response("Gateway Timeout", { status: 504 });
      if (method === "PATCH" && url.endsWith("/outage_created_logs")) {
        return Response.json({ id: "outage_created_logs", logStreamType: "postHogLogs" });
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;
    const duringOutage = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
    });
    expect(duringOutage.status).toBe("failed");
    expect(duringOutage.uncertainLogsCreate).toBe(true);
    const afterOutageRetry = await syncConvexPostHogIntegrations("team:slug|tok", "happy-otter-123", {
      projectToken: "phc_live_123",
      host: "https://us.i.posthog.com",
      serviceName: "focus-tasks",
      adoptUncertainLogs: true,
    });
    expect(afterOutageRetry.logsIntegrationId).toBe("outage_created_logs");
  });

  test("org-scoped project lookup validates IDs and never sends partial app_urls when read fails", async () => {
    const invalid = await getPostHogProject("https://us.posthog.com", "pha_tok", "org-1", 0);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.status).toBe(400);

    const calls: Array<{ method: string; url: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ method: init?.method ?? "GET", url: String(input) });
      return new Response(JSON.stringify({ detail: "Timeout" }), {
        status: 503,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const settingsRes = await configurePostHogProjectSettings(
      "https://us.posthog.com",
      "pha_tok",
      "org-1",
      42,
      ["https://app.disposabl.xyz"],
    );
    expect(settingsRes.ok).toBe(false);
    expect(calls).toEqual([
      { method: "GET", url: "https://us.posthog.com/api/organizations/org-1/projects/42/" },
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

      // 4. Public analytics config query reports disabled when POSTHOG_PROJECT_TOKEN is unset.
      const cfg = await t.query(api.analytics.index.config, {});
      expect(cfg).toEqual({
        enabled: false,
        projectToken: null,
        host: "https://us.i.posthog.com",
      });
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
    }
  });

  test("fences stale disable, checkpoints projects before secret sync, preserves queued choices, persists setup limits, and falls back on mismatched Convex team", async () => {
    const prevKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    const prevSite = process.env.CONVEX_SITE_URL;
    process.env.CONNECTIONS_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    try {
      const t = convexTest(schema, modules);
      registerStateMachines(t);
      t.registerComponent("staticHosting", defineSchema({}), { "./_generated/api.js": async () => ({}) });

      const { userId, readyAppId, creatingAppId } = await t.run(async (ctx) => {
        const uid = await ctx.db.insert("users", {
          provider: "google",
          verifiedEmail: "owner@example.com",
        });
        const sealedPostHog = await sealSecret(uid, "posthog:us:org-1", "pha_valid");
        const sealedPostHogRefresh = await sealSecret(uid, "posthog:us:org-1", "phr_1");
        const sealedWrongConvexTeam = await sealSecret(uid, "convex:999", "team:wrong|tok");
        await ctx.db.insert("connections", {
          userId: uid,
          posthog: {
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            organizationId: "org-1",
            organizationName: "Acme",
            accessToken: sealedPostHog,
            refreshToken: sealedPostHogRefresh,
            expiresAt: Date.now() + 3600_000,
            scopes: [...POSTHOG_OAUTH_SCOPES],
            connectedAt: Date.now(),
          },
          convex: {
            teamId: 999,
            teamSlug: "wrong-team",
            accessToken: sealedWrongConvexTeam,
          },
        });
        const readyId = await ctx.db.insert("apps", {
          userId: uid,
          idempotencyKey: "k-ready",
          name: "Ready App",
          platforms: ["web"],
          features: ["authentication"],
          visibility: "private",
          state: {
            kind: "ready",
            slug: "ready-app",
            github: { owner: "acme", installationId: "", repoName: "ready-app", repositoryId: 10 },
            convex: {
              teamId: 1,
              projectId: 2,
              deploymentName: "ready-app-123",
              siteUrl: "https://ready-app-123.convex.site",
            },
            readyAt: Date.now(),
          },
        });
        await ctx.db.insert("appSecrets", {
          appId: readyId,
          name: "CONVEX_DEPLOY_KEY",
          value: await sealSecret(
            uid,
            SCOPES.appSecret(readyId, "CONVEX_DEPLOY_KEY"),
            "prod:ready-app-123|deploy_tok",
          ),
          target: "github",
        });

        const creatingId = await ctx.db.insert("apps", {
          userId: uid,
          idempotencyKey: "k-creating",
          name: "Creating App",
          platforms: ["web"],
          features: [],
          visibility: "private",
          state: {
            kind: "creating_convex",
            slug: "creating-app",
            github: { owner: "acme", installationId: "1", repoName: "creating-app", repositoryId: 11 },
            convexTeamId: 1,
            retryCount: 0,
            opSeq: 1,
            deadlineAt: Date.now() + 60_000,
          },
        });
        return { userId: uid, readyAppId: readyId, creatingAppId: creatingId };
      });

      // 1. Calling enable before app is ready queues projectId & personalApiKey.
      const queuedRes = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: creatingAppId,
        projectId: 77,
        personalApiKey: "phx_queued_key",
      });
      expect(queuedRes.error?.code).toBe("app_not_ready");
      const queuedConn = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", creatingAppId)).unique(),
      );
      expect(queuedConn?.posthogPending?.projectId).toBe(77);
      expect(typeof queuedConn?.posthogPending?.personalApiKey).toBe("string");

      // 2. Retry after secret sync failure reuses the checkpointed project instead of creating twice,
      // and Convex Pro stream sync ignores the wrong Convex team (999) and uses CONVEX_DEPLOY_KEY.
      let projectCreateCount = 0;
      let envSyncAttempts = 0;
      let integrationsAuthHeader = "";
      let deleteStreamAttempts = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const auth = new Headers(init?.headers).get("Authorization") ?? "";
        if (method === "POST" && url === "https://us.posthog.com/api/organizations/org-1/projects/") {
          projectCreateCount++;
          return new Response(
            JSON.stringify({ id: 55, name: "Ready App", api_token: "phc_created_55", is_demo: false }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://us.posthog.com/api/organizations/org-1/projects/55/") {
          if (method === "GET") {
            return new Response(
              JSON.stringify({
                id: 55,
                name: "Ready App",
                api_token: "phc_created_55",
                is_demo: false,
                app_urls: ["https://other.example.com"],
              }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ id: 55 }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url.endsWith("/api/v1/update_environment_variables")) {
          envSyncAttempts++;
          if (envSyncAttempts === 1) {
            return new Response(JSON.stringify({ message: "Convex busy" }), { status: 503 });
          }
          return new Response(null, { status: 200 });
        }
        if (url === "https://ready-app-123.convex.cloud/api/v1/integrations") {
          integrationsAuthHeader = auth;
          if (method === "GET") {
            return new Response(JSON.stringify({ integrations: [] }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            });
          }
          const body = JSON.parse(String(init?.body ?? "{}")) as { logStreamType?: string };
          return new Response(
            JSON.stringify({
              id: body.logStreamType === "postHogLogs" ? "logs_55" : "errs_55",
              logStreamType: body.logStreamType,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (method === "DELETE" && url.includes("/api/v1/integrations/")) {
          deleteStreamAttempts++;
          if (deleteStreamAttempts <= 2) {
            return new Response(JSON.stringify({ message: "Transient delete fail" }), {
              status: 503,
            });
          }
          return new Response(null, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const firstAttempt = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: readyAppId,
      });
      expect(projectCreateCount).toBe(1);
      expect(firstAttempt.enabled).toBe(false);
      expect(firstAttempt.status).toBe("needs_attention");
      expect(firstAttempt.error?.code).toBe("posthog_error");

      // Status persists the error and listPendingApps still includes the inactive app.
      const pendingBeforeRetry = await t.query(internal.analytics.internal.listPendingApps, {
        userId,
      });
      expect(pendingBeforeRetry.map((p) => p.appId)).toEqual([readyAppId]);

      const secondAttempt = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: readyAppId,
      });
      expect(projectCreateCount).toBe(1); // Reused checkpointed project!
      expect(secondAttempt.enabled).toBe(true);
      expect(secondAttempt.status).toBe("enabled");
      expect(secondAttempt.error).toBeUndefined();
      expect(secondAttempt.convexIntegrations).toEqual({
        status: "active",
        logsActive: true,
        errorTrackingActive: true,
      });
      expect(integrationsAuthHeader).toBe("Convex prod:ready-app-123|deploy_tok");

      // 3. Stale disableScheduled cannot revert an enabled app whose analyticsConfigSeq moved on.
      await t.action(internal.analytics.internal.disableScheduled, {
        userId,
        appId: readyAppId,
        expectedConfigSeq: 0,
      });
      const stillEnabled = await t.query(internal.analytics.internal.status, {
        userId,
        appId: readyAppId,
      });
      expect(stillEnabled?.enabled).toBe(true);

      // 4. Failed stream deletion on disable retains stream IDs and records cleanup_failed with action=retry_cleanup; retry clears them.
      const failedDisable = await t.action(internal.analytics.internal.disable, {
        userId,
        appId: readyAppId,
      });
      expect(failedDisable.enabled).toBe(false);
      expect(failedDisable.status).toBe("disabled");
      expect(failedDisable.error?.code).toBe("cleanup_failed");
      expect(failedDisable.error?.action).toBe("retry_cleanup");
      const connAfterFailedDisable = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", readyAppId)).unique(),
      );
      expect(connAfterFailedDisable?.posthog?.active).toBe(false);
      expect(connAfterFailedDisable?.posthog?.convexLogsIntegrationId).toBe("logs_55");
      expect(connAfterFailedDisable?.posthog?.convexErrorsIntegrationId).toBe("errs_55");

      const retryDisable = await t.action(internal.analytics.internal.disable, {
        userId,
        appId: readyAppId,
      });
      expect(retryDisable.enabled).toBe(false);
      expect(retryDisable.error).toBeUndefined();
      const connAfterCleanDisable = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", readyAppId)).unique(),
      );
      expect(connAfterCleanDisable?.posthog?.convexLogsIntegrationId).toBeUndefined();
      expect(connAfterCleanDisable?.posthog?.convexErrorsIntegrationId).toBeUndefined();

      // 4b. Explicit enable({ projectId, personalApiKey }) on a ready app persists posthogPending even if
      // PostHog OAuth is revoked, and claimPendingApps atomically bumps analyticsConfigSeq so overlapping
      // automatic workers cannot share the same configSeq.
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ detail: "Token revoked" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch;

      const revokedRes = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: readyAppId,
        projectId: 88,
        personalApiKey: "phx_preserve_me",
      });
      expect(revokedRes.error?.code).toBe("posthog_auth_revoked");
      const afterRevokedConn = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", readyAppId)).unique(),
      );
      expect(afterRevokedConn?.posthogPending?.projectId).toBe(88);
      expect(typeof afterRevokedConn?.posthogPending?.personalApiKey).toBe("string");

      const seqBeforeClaim = await t.run(async (ctx) => (await ctx.db.get("apps", readyAppId))?.analyticsConfigSeq ?? 0);
      const claimed = await t.mutation(internal.analytics.internal.claimPendingApps, { userId });
      const claimedReady = claimed.find((c) => c.appId === readyAppId);
      expect(claimedReady?.configSeq).toBe(seqBeforeClaim + 1);
      // Stale automatic run holding seqBeforeClaim is immediately fenced out.
      const staleStillCurrent = await t.query(internal.analytics.internal.checkCurrentSeq, {
        userId,
        appId: readyAppId,
        expectedConfigSeq: seqBeforeClaim,
        requireEnabled: true,
      });
      expect(staleStillCurrent).toBe(false);

      // 5. Background configureGeneratedApp hitting project limit persists the limit details onto status,
      // and rotating PostHog refresh tokens updates in-memory phConn across consecutive 401 retries.
      const limitAppId = await t.run(async (ctx) =>
        ctx.db.insert("apps", {
          userId,
          idempotencyKey: "k-limit",
          name: "Second App",
          platforms: ["web"],
          features: ["analytics"],
          visibility: "private",
          analyticsConfigSeq: 3,
          state: {
            kind: "ready",
            slug: "second-app",
            github: { owner: "acme", installationId: "", repoName: "second-app", repositoryId: 12 },
            convex: {
              teamId: 1,
              projectId: 3,
              deploymentName: "second-app-123",
              siteUrl: "https://second-app-123.convex.site",
            },
            readyAt: Date.now(),
          },
        }),
      );

      let refreshCalls = 0;
      const seenRefreshTokens: string[] = [];
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const auth = new Headers(init?.headers).get("Authorization") ?? "";
        if (url === "https://us.posthog.com/oauth/token/") {
          refreshCalls++;
          const params = new URLSearchParams(String(init?.body ?? ""));
          seenRefreshTokens.push(params.get("refresh_token") ?? "");
          return new Response(
            JSON.stringify({
              access_token: `pha_rotated_${refreshCalls}`,
              refresh_token: `phr_rotated_${refreshCalls}`,
              expires_in: 3600,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (method === "POST" && url === "https://us.posthog.com/api/organizations/org-1/projects/") {
          if (auth === "Bearer pha_valid") {
            return new Response(JSON.stringify({ detail: "Token expired" }), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            });
          }
          return new Response(
            JSON.stringify({
              detail:
                "You have reached the maximum limit of allowed projects for your current plan. Upgrade your plan to be able to create and manage more projects.",
            }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://us.posthog.com/api/organizations/org-1/") {
          return new Response(
            JSON.stringify({ id: "org-1", name: "Acme", available_product_features: [] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/organizations/org-1/projects/?limit=100")) {
          return new Response(
            JSON.stringify({
              results: [{ id: 55, name: "Ready App", api_token: "phc_created_55", is_demo: false }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      await t.action(internal.analytics.internal.configureGeneratedApp, {
        userId,
        appId: limitAppId,
        configSeq: 3,
      });
      expect(refreshCalls).toBe(1);
      expect(seenRefreshTokens).toEqual(["phr_1"]);

      const limitStatus = await t.query(internal.analytics.internal.status, {
        userId,
        appId: limitAppId,
      });
      expect(limitStatus?.enabled).toBe(false);
      expect(limitStatus?.featureEnabled).toBe(false);
      expect(limitStatus?.status).toBe("disabled");
      expect(limitStatus?.error?.code).toBe("posthog_project_limit");
      expect(limitStatus?.error?.limitTier).toBe("free");
      expect(limitStatus?.error?.projectLimit).toBe(1);
      expect(limitStatus?.error?.billingUrl).toBe("https://us.posthog.com/organization/billing");
      expect(limitStatus?.error?.existingProjects).toEqual([{ id: 55, name: "Ready App" }]);
      const limitAppRow = await t.run((ctx) => ctx.db.get("apps", limitAppId));
      expect(limitAppRow?.features).not.toContain("analytics");
      const pendingAfterLimit = await t.query(internal.analytics.internal.listPendingApps, {
        userId,
      });
      expect(pendingAfterLimit.some((p) => p.appId === limitAppId)).toBe(false);
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
    }
  });

  test("serializes project creation, reconciles older enable(55) vs newer enable(88), preserves rollback stream IDs across overlapping disable, and reconciles stale runAppSync", async () => {
    const prevKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    const prevSite = process.env.CONVEX_SITE_URL;
    process.env.CONNECTIONS_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    try {
      const t = convexTest(schema, modules);
      registerStateMachines(t);
      t.registerComponent("staticHosting", defineSchema({}), { "./_generated/api.js": async () => ({}) });

      const { userId, appId, createRaceAppId } = await t.run(async (ctx) => {
        const uid = await ctx.db.insert("users", {
          provider: "google",
          verifiedEmail: "race@example.com",
        });
        await ctx.db.insert("connections", {
          userId: uid,
          posthog: {
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            organizationId: "org-1",
            organizationName: "Acme",
            accessToken: await sealSecret(uid, "posthog:us:org-1", "pha_valid"),
            expiresAt: Date.now() + 3600_000,
            scopes: [...POSTHOG_OAUTH_SCOPES],
            connectedAt: Date.now(),
          },
        });
        const makeApp = async (slug: string, features: ("analytics")[]) => {
          const id = await ctx.db.insert("apps", {
            userId: uid,
            idempotencyKey: `k-${slug}`,
            name: slug,
            platforms: ["web"],
            features,
            visibility: "private",
            analyticsConfigSeq: 1,
            state: {
              kind: "ready",
              slug,
              github: { owner: "acme", installationId: "", repoName: slug, repositoryId: 100 },
              convex: {
                teamId: 1,
                projectId: 2,
                deploymentName: `${slug}-123`,
                siteUrl: `https://${slug}-123.convex.site`,
              },
              readyAt: Date.now(),
            },
          });
          await ctx.db.insert("appSecrets", {
            appId: id,
            name: "CONVEX_DEPLOY_KEY",
            value: await sealSecret(
              uid,
              SCOPES.appSecret(id, "CONVEX_DEPLOY_KEY"),
              `prod:${slug}-123|deploy_tok`,
            ),
            target: "github",
          });
          return id;
        };
        return {
          userId: uid,
          appId: await makeApp("race-app", []),
          createRaceAppId: await makeApp("create-race", ["analytics"]),
        };
      });

      // A. Overlapping configureGeneratedApp + resumePendingApps creates at most ONE PostHog project.
      let createCount = 0;
      let releaseCreate!: () => void;
      const createGate = new Promise<void>((r) => {
        releaseCreate = r;
      });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url === "https://us.posthog.com/api/organizations/org-1/projects/") {
          createCount++;
          await createGate;
          return new Response(
            JSON.stringify({ id: 201, name: "create-race", api_token: "phc_201", is_demo: false }),
            { status: 201, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://us.posthog.com/api/organizations/org-1/projects/201/") {
          if (method === "GET") {
            return new Response(
              JSON.stringify({ id: 201, name: "create-race", api_token: "phc_201", is_demo: false, app_urls: [] }),
              { status: 200, headers: { "Content-Type": "application/json" } },
            );
          }
          return new Response(JSON.stringify({ id: 201 }), { status: 200 });
        }
        if (url.endsWith("/api/v1/update_environment_variables")) {
          return new Response(null, { status: 200 });
        }
        if (url.endsWith("/api/v1/integrations")) {
          return new Response(JSON.stringify({ code: "ProPlanRequired", message: "Pro plan required" }), {
            status: 402,
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const pConfig = t.action(internal.analytics.internal.configureGeneratedApp, {
        userId,
        appId: createRaceAppId,
        configSeq: 1,
      });
      await new Promise((r) => setTimeout(r, 20));
      const pResume = t.action(internal.analytics.internal.resumePendingApps, { userId });
      await pResume;
      releaseCreate();
      await pConfig;
      expect(createCount).toBe(1);

      // B. Older enable(55) paused on Convex write while newer enable(88) finishes -> Convex ends with 88's token!
      let lastConvexToken: string | null = null;
      let release55!: () => void;
      let paused55 = false;
      const gate55 = new Promise<void>((r) => {
        release55 = r;
      });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "https://us.posthog.com/api/organizations/org-1/projects/55/") {
          if (method === "GET") {
            return new Response(
              JSON.stringify({ id: 55, name: "P55", api_token: "phc_55", is_demo: false, app_urls: [] }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ id: 55 }), { status: 200 });
        }
        if (url === "https://us.posthog.com/api/organizations/org-1/projects/88/") {
          if (method === "GET") {
            return new Response(
              JSON.stringify({ id: 88, name: "P88", api_token: "phc_88", is_demo: false, app_urls: [] }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ id: 88 }), { status: 200 });
        }
        if (url.endsWith("/api/v1/update_environment_variables")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            changes?: Array<{ name: string; value: string | null }>;
          };
          const tokChange = body.changes?.find((c) => c.name === "POSTHOG_PROJECT_TOKEN");
          if (tokChange?.value === "phc_55" && !paused55) {
            paused55 = true;
            await gate55;
          }
          if (tokChange) lastConvexToken = tokChange.value;
          return new Response(null, { status: 200 });
        }
        if (url.endsWith("/api/v1/integrations")) {
          return new Response(JSON.stringify({ code: "ProPlanRequired", message: "Pro plan required" }), {
            status: 402,
          });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const p55 = t.action(internal.analytics.internal.enable, { userId, appId, projectId: 55 });
      await new Promise((r) => setTimeout(r, 25));
      const res88 = await t.action(internal.analytics.internal.enable, {
        userId,
        appId,
        projectId: 88,
      });
      expect(res88.enabled).toBe(true);
      expect(res88.project?.projectId).toBe(88);
      release55();
      await p55;
      expect(lastConvexToken).toBe("phc_88");

      // C. Stale runAppSync completing after disable reconciles and clears the leaked Convex token.
      let releaseSync!: () => void;
      let pausedSync = false;
      const syncGate = new Promise<void>((r) => {
        releaseSync = r;
      });
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v1/update_environment_variables")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            changes?: Array<{ name: string; value: string | null }>;
          };
          const tokChange = body.changes?.find((c) => c.name === "POSTHOG_PROJECT_TOKEN");
          if (tokChange?.value === "phc_88" && !pausedSync) {
            pausedSync = true;
            await syncGate;
          }
          if (tokChange) lastConvexToken = tokChange.value;
          return new Response(null, { status: 200 });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      const pSync = t.action(internal.connections.internal.syncApp, { userId, appId });
      await new Promise((r) => setTimeout(r, 25));
      const disabledRes = await t.action(internal.analytics.internal.disable, { userId, appId });
      expect(disabledRes.enabled).toBe(false);
      releaseSync();
      // Partial failure (GitHub leg fails while Convex leg succeeds) still reconciles & clears Convex!
      await pSync.catch(() => {});
      expect(lastConvexToken).toBeNull();

      // D. Overlapping disable never erases a failed rollback's stream IDs or retry_cleanup action.
      const seqAfterDisable = await t.run(
        async (ctx) => (await ctx.db.get("apps", appId))?.analyticsConfigSeq ?? 0,
      );
      await t.mutation(internal.analytics.internal.mergeDisableCleanup, {
        userId,
        appId,
        expectedConfigSeq: seqAfterDisable,
        failedLogsId: "stranded_logs_1",
        failedErrorsId: "stranded_errs_1",
        cleanupNote: "Convex Pro stream removal failed: outage",
        cleanupError: {
          code: "cleanup_failed",
          title: "Analytics disabled, but remote cleanup needs retry",
          message: "Convex Pro stream removal failed: outage",
          action: "retry_cleanup",
        },
      });
      // A concurrent disable worker finishing on the same seq without deleting those streams keeps both IDs & error.
      await t.mutation(internal.analytics.internal.mergeDisableCleanup, {
        userId,
        appId,
        expectedConfigSeq: seqAfterDisable,
      });
      const preservedConn = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(preservedConn?.posthog?.convexLogsIntegrationId).toBe("stranded_logs_1");
      expect(preservedConn?.posthog?.convexErrorsIntegrationId).toBe("stranded_errs_1");
      expect(preservedConn?.posthogError?.code).toBe("cleanup_failed");
      expect(preservedConn?.posthogError?.action).toBe("retry_cleanup");
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
    }
  });

  test("handles Round 4 concurrency edges: old disable restores re-enable, /v1/token_details 503 falls back cleanly, org-switch checkpoint preserves new project, and reconcileAfterAppSync restores mid-flight enable with personalApiKey", async () => {
    const prevKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    const prevSite = process.env.CONVEX_SITE_URL;
    process.env.CONNECTIONS_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    try {
      const t = convexTest(schema, modules);
      registerStateMachines(t);
      t.registerComponent("staticHosting", defineSchema({}), { "./_generated/api.js": async () => ({}) });

      const { userId, appId } = await t.run(async (ctx) => {
        const uid = await ctx.db.insert("users", { verifiedEmail: "r4@example.com" });
        const phAccess = await sealSecret(uid, "posthog:us:org-r4-new", "pha_r4");
        const cxAccess = await sealSecret(uid, "convex:77", "cx_oauth_r4");
        await ctx.db.insert("connections", {
          userId: uid,
          convex: { teamId: 77, teamSlug: "team-r4", accessToken: cxAccess },
          posthog: {
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            organizationId: "org-r4-new",
            organizationName: "Org New",
            accessToken: phAccess,
            expiresAt: Date.now() + 3_600_000,
            scopes: ["project:write"],
            connectedAt: Date.now(),
          },
        });
        const aid = await ctx.db.insert("apps", {
          userId: uid,
          idempotencyKey: "r4-app",
          name: "R4 App",
          platforms: ["web"],
          features: ["analytics"],
          visibility: "private",
          analyticsConfigSeq: 1,
          state: {
            kind: "ready",
            slug: "r4-app",
            github: { owner: "o", repoName: "r4", repositoryId: 404, installationId: "" },
            convex: {
              projectId: 404,
              teamId: 77,
              deploymentName: "r4-dep-1",
              siteUrl: "https://r4-dep-1.convex.site",
            },
            readyAt: Date.now(),
          },
        });
        const dk = await sealSecret(uid, SCOPES.appSecret(aid, "CONVEX_DEPLOY_KEY"), "prod:r4-dep-1|dk");
        await ctx.db.insert("appSecrets", { appId: aid, name: "CONVEX_DEPLOY_KEY", value: dk, target: "github" });
        const oldTok = await sealSecret(uid, SCOPES.appPostHogToken(aid), "phc_old_org");
        await ctx.db.insert("appConnections", {
          appId: aid,
          posthog: {
            active: false,
            projectId: 11,
            projectName: "Old Org Project",
            organizationId: "org-r4-old",
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            projectToken: oldTok,
            provisionedAt: Date.now() - 10_000,
          },
        });
        return { userId: uid, appId: aid };
      });

      // 1. Org-switch checkpoint persists newly created project even when stale inactive prevPh exists
      const leaseRes = await t.mutation(internal.analytics.internal.acquireProjectCreateLease, {
        userId,
        appId,
        expectedConfigSeq: 1,
        organizationId: "org-r4-new",
        region: "us",
        ttlMs: 90_000,
      });
      expect(leaseRes).toBe("acquired");
      // Explicit enable(88) bumps seq to 2 and commits active: true without acquiring lease -> lease release must NOT stomp active app
      const newTok = await sealSecret(userId, SCOPES.appPostHogToken(appId), "phc_new_org_99");
      const cpOrgSwitch = await t.mutation(internal.analytics.internal.checkpointPostHogProject, {
        userId,
        appId,
        expectedConfigSeq: 1,
        createdNewProject: true,
        projectId: 99,
        projectName: "New Org Project",
        organizationId: "org-r4-new",
        region: "us",
        apiHost: "https://us.posthog.com",
        ingestHost: "https://us.i.posthog.com",
        projectToken: newTok,
        provisionedAt: Date.now(),
      });
      expect(cpOrgSwitch.stillCurrent).toBe(true);
      const afterCp = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterCp?.posthog?.projectId).toBe(99);
      expect(afterCp?.posthog?.organizationId).toBe("org-r4-new");

      // 2. Old disable paused during remote clear/stream-delete while enable(88) wins -> old disable restores project 88 secrets + recreates Pro streams
      let convexToken: string | null = "phc_88";
      let convexPersonalKey: string | null = null;
      const liveStreams = new Map<string, { id: string; logStreamType: string; apiKey: string }>();
      let streamSeq = 1;
      let pauseDisableClear = false;
      let releaseDisableClear!: () => void;
      let disableClearStarted!: () => void;
      const disableClearStartedPromise = new Promise<void>((r) => {
        disableClearStarted = r;
      });
      let failTokenDetails = false;

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        const body = init?.body ? JSON.parse(String(init.body)) : undefined;

        if (url.includes("/v1/token_details")) {
          if (failTokenDetails) return new Response("Service Unavailable", { status: 503 });
          return Response.json({ teamId: 77, type: "teamToken" });
        }
        if (url.includes("/api/organizations/org-r4-new/projects/88/")) {
          return Response.json({ id: 88, name: "Project 88", api_token: "phc_88", app_urls: [] });
        }
        if (url.includes("/api/v1/update_environment_variables")) {
          const changes = (body?.changes ?? []) as Array<{ name: string; value: string | null }>;
          const tokChange = changes.find((c) => c.name === "POSTHOG_PROJECT_TOKEN");
          const persChange = changes.find((c) => c.name === "POSTHOG_PERSONAL_API_KEY");
          if (tokChange?.value === null && pauseDisableClear) {
            pauseDisableClear = false;
            disableClearStarted();
            await new Promise<void>((r) => {
              releaseDisableClear = r;
            });
          }
          if (tokChange) convexToken = tokChange.value;
          if (persChange) convexPersonalKey = persChange.value;
          return Response.json({ ok: true });
        }
        if (url.endsWith("/api/v1/integrations") && method === "GET") {
          return Response.json({ integrations: [...liveStreams.values()] });
        }
        if (url.endsWith("/api/v1/integrations") && method === "POST") {
          const id = `stream_${streamSeq++}`;
          const rec = {
            id,
            logStreamType: String(body?.logStreamType),
            apiKey: String(body?.apiKey),
          };
          liveStreams.set(id, rec);
          return Response.json(rec);
        }
        if (url.includes("/api/v1/integrations/") && method === "PATCH") {
          const id = url.split("/").pop()!;
          const rec = {
            id,
            logStreamType: String(body?.logStreamType),
            apiKey: String(body?.apiKey),
          };
          liveStreams.set(id, rec);
          return Response.json(rec);
        }
        if (url.includes("/api/v1/integrations/") && method === "DELETE") {
          const id = url.split("/").pop()!;
          liveStreams.delete(id);
          return new Response(null, { status: 200 });
        }
        return Response.json({});
      }) as typeof fetch;

      // Enable project 88 first so streams exist
      const enabled88 = await t.action(internal.analytics.internal.enable, {
        userId,
        appId,
        projectId: 88,
      });
      expect(enabled88.enabled).toBe(true);
      expect(liveStreams.size).toBe(2);

      // Start disable (paused during secret clear), then re-enable project 88 while disable is paused
      pauseDisableClear = true;
      const oldDisablePromise = t.action(internal.analytics.internal.disable, { userId, appId });
      await disableClearStartedPromise;
      const reEnable = await t.action(internal.analytics.internal.enable, {
        userId,
        appId,
        projectId: 88,
      });
      expect(reEnable.enabled).toBe(true);
      releaseDisableClear();
      await oldDisablePromise;

      // Old disable must have reconciled project 88's token & streams back onto Convex!
      expect(convexToken).toBe("phc_88");
      expect(liveStreams.size).toBe(2);
      expect([...liveStreams.values()].every((s) => s.apiKey === "phc_88")).toBe(true);

      // 3. /v1/token_details 503 falls back cleanly to deploy key during disable (no uncaught throw)
      failTokenDetails = true;
      const disabledViaDeployKey = await t.action(internal.analytics.internal.disable, {
        userId,
        appId,
      });
      expect(disabledViaDeployKey.enabled).toBe(false);
      expect(disabledViaDeployKey.error).toBeUndefined();
      expect(liveStreams.size).toBe(0);

      // 4. reconcileAfterAppSync restores committed active enable(88, personalApiKey: "phx_mid") AND defers cleanly when enable is actively provisioning!
      failTokenDetails = false;
      const sealed88Tok = await sealSecret(userId, SCOPES.appPostHogToken(appId), "phc_88");
      const sealed88Pers = await sealSecret(userId, SCOPES.appPostHogPersonalKey(appId), "phx_mid");
      await t.run(async (ctx) => {
        await ctx.db.patch("apps", appId, { features: ["analytics"], analyticsConfigSeq: 50 });
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", appId))
          .unique();
        await ctx.db.patch("appConnections", row!._id, {
          posthog: {
            active: true,
            projectId: 88,
            projectName: "Project 88",
            organizationId: "org-r4-new",
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            projectToken: sealed88Tok,
            personalApiKey: sealed88Pers,
            provisionedAt: Date.now(),
          },
          posthogPending: undefined,
          posthogProvisioning: undefined,
        });
      });
      convexToken = "phc_stale_55";
      convexPersonalKey = "phx_stale";
      await t.action(internal.analytics.internal.reconcileAfterAppSync, {
        userId,
        appId,
        expectedConfigSeq: 49,
        pushedProjectId: 55,
      });
      expect(convexToken).toBe("phc_88");
      expect(convexPersonalKey).toBe("phx_mid");

      // 5. While enable(88) is still fetching project 88 (posthogProvisioning active, inactive prevPh=55),
      // stale disable defers without pushing stale phc_55; if enable(88) fails 403, Convex stays null.
      const sealed55Tok = await sealSecret(userId, SCOPES.appPostHogToken(appId), "phc_55");
      await t.run(async (ctx) => {
        await ctx.db.patch("apps", appId, { features: ["analytics"], analyticsConfigSeq: 60 });
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", appId))
          .unique();
        await ctx.db.patch("appConnections", row!._id, {
          posthog: {
            active: false,
            projectId: 55,
            projectName: "Old 55",
            organizationId: "org-r4-new",
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            projectToken: sealed55Tok,
            provisionedAt: Date.now(),
          },
          posthogPending: { projectId: 88, requestedAt: Date.now() },
          posthogProvisioning: { configSeq: 60, expiresAt: Date.now() + 120_000 },
        });
      });
      convexToken = null;
      await t.action(internal.analytics.internal.reconcileAfterAppSync, {
        userId,
        appId,
        expectedConfigSeq: 59,
        pushedProjectId: 55,
      });
      // Deferred to in-flight enable(88): must NOT leak old phc_55!
      expect(convexToken).toBeNull();
      const afterDefer = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterDefer?.posthogRemoteDirtyCount).toBeGreaterThanOrEqual(1);

      // 6. Active org switch: prevPh.active === true on org-old still checkpoints createdNewProject for org-r4-new!
      await t.run(async (ctx) => {
        await ctx.db.patch("apps", appId, { features: ["analytics"], analyticsConfigSeq: 70 });
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", appId))
          .unique();
        await ctx.db.patch("appConnections", row!._id, {
          posthog: {
            active: true,
            projectId: 11,
            projectName: "Active Old Org",
            organizationId: "org-r4-old",
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            projectToken: sealed55Tok,
            provisionedAt: Date.now(),
          },
          posthogCreatingLease: { configSeq: 69, expiresAt: Date.now() + 90_000, waitingConfigSeq: 70 },
          posthogPending: undefined,
          posthogProvisioning: undefined,
        });
      });
      const switchedTok = await sealSecret(userId, SCOPES.appPostHogToken(appId), "phc_org_new_777");
      const switchedCp = await t.mutation(internal.analytics.internal.checkpointPostHogProject, {
        userId,
        appId,
        expectedConfigSeq: 69,
        createdNewProject: true,
        projectId: 777,
        projectName: "Switched Org Project",
        organizationId: "org-r4-new",
        region: "us",
        apiHost: "https://us.posthog.com",
        ingestHost: "https://us.i.posthog.com",
        projectToken: switchedTok,
        provisionedAt: Date.now(),
      });
      expect(switchedCp.stillCurrent).toBe(false);
      const afterSwitchCp = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterSwitchCp?.posthog?.projectId).toBe(777);
      expect(afterSwitchCp?.posthog?.organizationId).toBe("org-r4-new");

      // 7. Stale org-old checkpoint NEVER overwrites a newer committed active project in org-r4-new!
      await t.run(async (ctx) => {
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", appId))
          .unique();
        await ctx.db.patch("appConnections", row!._id, {
          posthog: {
            active: true,
            projectId: 777,
            projectName: "Committed New Org",
            organizationId: "org-r4-new",
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            projectToken: switchedTok,
            provisionedAt: Date.now(),
          },
        });
      });
      const staleOrgACp = await t.mutation(internal.analytics.internal.checkpointPostHogProject, {
        userId,
        appId,
        expectedConfigSeq: 68,
        createdNewProject: true,
        projectId: 111,
        projectName: "Stale Org A Project",
        organizationId: "org-r4-old",
        region: "us",
        apiHost: "https://us.posthog.com",
        ingestHost: "https://us.i.posthog.com",
        projectToken: sealed55Tok,
        provisionedAt: Date.now(),
      });
      expect(staleOrgACp.stillCurrent).toBe(false);
      const afterStaleOrgA = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterStaleOrgA?.posthog?.active).toBe(true);
      expect(afterStaleOrgA?.posthog?.projectId).toBe(777);
      expect(afterStaleOrgA?.posthog?.organizationId).toBe("org-r4-new");

      // 8. dirty_retry persists newly created stream IDs before returning so later disable never orphans them!
      const dirtyCommit = await t.mutation(internal.analytics.internal.commitPostHogProvision, {
        userId,
        appId,
        expectedConfigSeq: 70,
        expectedDirtyCount: 0,
        posthog: {
          active: true,
          projectId: 777,
          projectName: "Committed New Org",
          organizationId: "org-r4-new",
          region: "us",
          apiHost: "https://us.posthog.com",
          ingestHost: "https://us.i.posthog.com",
          projectToken: switchedTok,
          convexLogsIntegrationId: "fresh_dirty_logs",
          convexErrorsIntegrationId: "fresh_dirty_errs",
          convexIntegrationsStatus: "active",
          provisionedAt: Date.now(),
        },
      });
      expect(dirtyCommit).toBe("dirty_retry");
      const afterDirty = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterDirty?.posthog?.convexLogsIntegrationId).toBe("fresh_dirty_logs");
      expect(afterDirty?.posthog?.convexErrorsIntegrationId).toBe("fresh_dirty_errs");

      // 9. Stale org-A checkpoint NEVER clobbers active org-B/777 after disconnecting PostHog OR
      // reconnecting back to org-A without a waiting worker on the lease.
      await t.run(async (ctx) => {
        const conn = await ctx.db
          .query("connections")
          .withIndex("by_userId", (q) => q.eq("userId", userId))
          .unique();
        await ctx.db.patch("connections", conn!._id, { posthog: undefined });
      });
      await t.mutation(internal.analytics.internal.checkpointPostHogProject, {
        userId,
        appId,
        expectedConfigSeq: 68,
        createdNewProject: true,
        projectId: 111,
        projectName: "Stale Disconnected Org A",
        organizationId: "org-r4-old",
        region: "us",
        apiHost: "https://us.posthog.com",
        ingestHost: "https://us.i.posthog.com",
        projectToken: sealed55Tok,
        provisionedAt: Date.now(),
      });
      const afterDisconnectCp = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterDisconnectCp?.posthog?.active).toBe(true);
      expect(afterDisconnectCp?.posthog?.projectId).toBe(777);
      expect(afterDisconnectCp?.posthog?.organizationId).toBe("org-r4-new");

      await t.run(async (ctx) => {
        const conn = await ctx.db
          .query("connections")
          .withIndex("by_userId", (q) => q.eq("userId", userId))
          .unique();
        await ctx.db.patch("connections", conn!._id, {
          posthog: {
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            organizationId: "org-r4-old",
            organizationName: "Org Old",
            accessToken: await sealSecret(userId, "posthog:us:org-r4-old", "pha_old_back"),
            expiresAt: Date.now() + 3600_000,
            scopes: [...POSTHOG_OAUTH_SCOPES],
            connectedAt: Date.now(),
          },
        });
      });
      await t.mutation(internal.analytics.internal.checkpointPostHogProject, {
        userId,
        appId,
        expectedConfigSeq: 68,
        createdNewProject: true,
        projectId: 111,
        projectName: "Stale Reconnected Org A",
        organizationId: "org-r4-old",
        region: "us",
        apiHost: "https://us.posthog.com",
        ingestHost: "https://us.i.posthog.com",
        projectToken: sealed55Tok,
        provisionedAt: Date.now(),
      });
      const afterReconnectCp = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      );
      expect(afterReconnectCp?.posthog?.active).toBe(true);
      expect(afterReconnectCp?.posthog?.projectId).toBe(777);
      expect(afterReconnectCp?.posthog?.organizationId).toBe("org-r4-new");

      // 10. patchApp preserves appConnections rows that hold posthogProvisioning / dirty / uncertain markers.
      const markerAppId = await t.run(async (ctx) => {
        const id = await ctx.db.insert("apps", {
          userId,
          idempotencyKey: "k-marker-slot",
          name: "Marker Slot App",
          platforms: ["web"],
          features: ["analytics"],
          visibility: "private",
          analyticsConfigSeq: 1,
          state: {
            kind: "ready",
            slug: "marker-slot",
            github: { owner: "acme", installationId: "", repoName: "marker-slot", repositoryId: 501 },
            convex: {
              teamId: 1,
              projectId: 2,
              deploymentName: "marker-slot-123",
              siteUrl: "https://marker-slot-123.convex.site",
            },
            readyAt: Date.now(),
          },
        });
        await ctx.db.insert("appConnections", {
          appId: id,
          appleAuthDisabled: true,
          posthogProvisioning: { configSeq: 1, expiresAt: Date.now() + 60_000 },
          posthogRemoteDirtyCount: 1,
          posthogUncertainStreams: { logs: true },
        });
        return id;
      });
      await t.mutation(internal.connections.internal.patchApp, {
        userId,
        appId: markerAppId,
        appleAuthDisabled: null,
      });
      const afterClearNonAnalytics = await t.run(async (ctx) =>
        ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", markerAppId))
          .unique(),
      );
      expect(afterClearNonAnalytics?.posthogProvisioning?.configSeq).toBe(1);
      expect(afterClearNonAnalytics?.posthogRemoteDirtyCount).toBe(1);
      expect(afterClearNonAnalytics?.posthogUncertainStreams?.logs).toBe(true);

      // 11. Full-outage uncertain streams: project-switch A -> B adopts project A's stream via sealed
      // token, and Disable lists & deletes uncertain streams (keeping cleanup_failed if Convex stays down).
      const outageAppId = await t.run(async (ctx) => {
        const id = await ctx.db.insert("apps", {
          userId,
          idempotencyKey: "k-outage",
          name: "Outage App",
          platforms: ["web"],
          features: ["analytics"],
          visibility: "private",
          analyticsConfigSeq: 1,
          state: {
            kind: "ready",
            slug: "outage-app",
            github: { owner: "acme", installationId: "", repoName: "outage-app", repositoryId: 502 },
            convex: {
              teamId: 1,
              projectId: 2,
              deploymentName: "outage-app-123",
              siteUrl: "https://outage-app-123.convex.site",
            },
            readyAt: Date.now(),
          },
        });
        await ctx.db.insert("appSecrets", {
          appId: id,
          name: "CONVEX_DEPLOY_KEY",
          value: await sealSecret(
            userId,
            SCOPES.appSecret(id, "CONVEX_DEPLOY_KEY"),
            "prod:outage-app-123|deploy_outage",
          ),
          target: "github",
        });
        return id;
      });

      const sealedTokA = await sealSecret(userId, SCOPES.appPostHogToken(outageAppId), "phc_outage_A");
      // Even with a stale configSeq, recordUncertainStreams persists uncertain flags + sealed token!
      await t.mutation(internal.analytics.internal.recordUncertainStreams, {
        userId,
        appId: outageAppId,
        expectedConfigSeq: 999,
        logs: true,
        errors: true,
        projectToken: sealedTokA,
      });
      const outageStreams = new Map<
        string,
        { id: string; logStreamType: string; apiKey: string; host: string }
      >([
        [
          "outage_logs_A",
          {
            id: "outage_logs_A",
            logStreamType: "postHogLogs",
            apiKey: "phc_outage_A",
            host: "https://us.i.posthog.com",
          },
        ],
        [
          "outage_errs_A",
          {
            id: "outage_errs_A",
            logStreamType: "postHogErrorTracking",
            apiKey: "phc_outage_A",
            host: "https://us.i.posthog.com",
          },
        ],
      ]);
      const patchedIds: string[] = [];
      let convexDown = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (url === "https://us.posthog.com/api/organizations/org-r4-old/projects/902/") {
          if (method === "GET") {
            return new Response(
              JSON.stringify({
                id: 902,
                name: "Project B",
                api_token: "phc_outage_B",
                is_demo: false,
                app_urls: [],
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ id: 902 }), { status: 200 });
        }
        if (url.endsWith("/api/v1/update_environment_variables")) {
          return new Response(null, { status: 200 });
        }
        if (url.includes("/api/v1/integrations")) {
          if (convexDown) return new Response("Convex down", { status: 503 });
          const suffix = url.split("/api/v1/integrations")[1] ?? "";
          if (method === "GET" && !suffix) {
            return new Response(JSON.stringify([...outageStreams.values()]), { status: 200 });
          }
          if (method === "PATCH" && suffix.startsWith("/")) {
            const id = decodeURIComponent(suffix.slice(1));
            const body = JSON.parse(String(init?.body ?? "{}")) as {
              logStreamType: string;
              apiKey: string;
              host: string;
            };
            patchedIds.push(id);
            outageStreams.set(id, { id, ...body });
            return new Response(JSON.stringify({ id, ...body }), { status: 200 });
          }
          if (method === "DELETE" && suffix.startsWith("/")) {
            const id = decodeURIComponent(suffix.slice(1));
            outageStreams.delete(id);
            return new Response(null, { status: 204 });
          }
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      // Switch directly to Project B -> adopts outage_logs_A and outage_errs_A via sealedTokA and PATCHes them!
      const switchedToB = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: outageAppId,
        projectId: 902,
      });
      expect(switchedToB.enabled).toBe(true);
      expect(switchedToB.convexIntegrations.status).toBe("active");
      expect(switchedToB.convexIntegrations.logsActive).toBe(true);
      expect(switchedToB.convexIntegrations.errorTrackingActive).toBe(true);
      expect(patchedIds.sort()).toEqual(["outage_errs_A", "outage_logs_A"]);
      expect(outageStreams.get("outage_logs_A")?.apiKey).toBe("phc_outage_B");
      const afterAdoptRow = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", outageAppId)).unique(),
      );
      expect(afterAdoptRow?.posthogUncertainStreams).toBeUndefined();

      // Now simulate another outage state with no saved stream IDs + uncertain markers and run Disable:
      // first while Convex is down (must preserve uncertain markers + cleanup_failed/retry_cleanup),
      // then retry once Convex recovers (must list, delete both outage streams, and clear markers!).
      const sealedTokB = await sealSecret(userId, SCOPES.appPostHogToken(outageAppId), "phc_outage_B");
      await t.run(async (ctx) => {
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", outageAppId))
          .unique();
        await ctx.db.patch("appConnections", row!._id, {
          posthog: {
            ...row!.posthog!,
            convexLogsIntegrationId: undefined,
            convexErrorsIntegrationId: undefined,
          },
          posthogUncertainStreams: {
            logs: true,
            errors: true,
            logsTokens: [sealedTokB],
            errorsTokens: [sealedTokB],
          },
        });
      });

      convexDown = true;
      const failedDisable = await t.action(internal.analytics.internal.disable, {
        userId,
        appId: outageAppId,
      });
      expect(failedDisable.enabled).toBe(false);
      expect(failedDisable.error?.code).toBe("cleanup_failed");
      expect(failedDisable.error?.action).toBe("retry_cleanup");
      expect(failedDisable.convexIntegrations.status).toBe("failed");
      expect(outageStreams.size).toBe(2);
      const afterFailedDisable = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", outageAppId)).unique(),
      );
      expect(afterFailedDisable?.posthogUncertainStreams?.logs).toBe(true);
      expect(afterFailedDisable?.posthogUncertainStreams?.errors).toBe(true);

      // 12. Concurrent recordUncertainStreams with a newer logsRev is NOT wiped by an older
      // mergeDisableCleanup carrying a stale clearUncertainLogsRev!
      await t.mutation(internal.analytics.internal.recordUncertainStreams, {
        userId,
        appId: outageAppId,
        expectedConfigSeq: 999,
        logs: true,
        projectToken: sealedTokB,
      });
      const currentOutageSeq = await t.run(
        async (ctx) => (await ctx.db.get("apps", outageAppId))?.analyticsConfigSeq ?? 0,
      );
      const revBeforeConcurrent = await t.run(async (ctx) => {
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", outageAppId))
          .unique();
        return row?.posthogUncertainStreams?.logsRev;
      });
      expect(typeof revBeforeConcurrent).toBe("string");
      await t.mutation(internal.analytics.internal.recordUncertainStreams, {
        userId,
        appId: outageAppId,
        expectedConfigSeq: 999,
        logs: true,
        projectToken: sealedTokA,
      });
      await t.mutation(internal.analytics.internal.mergeDisableCleanup, {
        userId,
        appId: outageAppId,
        expectedConfigSeq: currentOutageSeq,
        clearUncertainLogsRev: revBeforeConcurrent,
      });
      const afterStaleClear = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", outageAppId)).unique(),
      );
      expect(afterStaleClear?.posthogUncertainStreams?.logs).toBe(true);
      expect(afterStaleClear?.posthogUncertainStreams?.logsRev).not.toBe(revBeforeConcurrent);

      // 13. Stale saved convexLogsIntegrationId coexisting with uncertain logs cleans the discovered
      // stream AND clears the stale saved ID cleanly without false cleanup_failed!
      await t.run(async (ctx) => {
        const row = await ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", outageAppId))
          .unique();
        await ctx.db.patch("appConnections", row!._id, {
          posthog: {
            ...row!.posthog!,
            convexLogsIntegrationId: "stale_gone_logs_id",
            convexErrorsIntegrationId: "stale_gone_errs_id",
          },
        });
      });

      convexDown = false;
      const retryDisable = await t.action(internal.analytics.internal.disable, {
        userId,
        appId: outageAppId,
      });
      expect(retryDisable.enabled).toBe(false);
      expect(retryDisable.error).toBeUndefined();
      expect(retryDisable.convexIntegrations.status).toBe("skipped");
      expect(outageStreams.size).toBe(0);
      const afterRetryDisable = await t.run(async (ctx) =>
        ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", outageAppId)).unique(),
      );
      expect(afterRetryDisable?.posthogUncertainStreams).toBeUndefined();
      expect(afterRetryDisable?.posthog?.convexLogsIntegrationId).toBeUndefined();
      expect(afterRetryDisable?.posthog?.convexErrorsIntegrationId).toBeUndefined();
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
    }
  });

  test("PostHog LLM Analytics properties & all-platform detectors work accurately", () => {
    expect(resolveAnalyticsPublicConfig({})).toEqual({
      enabled: false,
      projectToken: null,
      host: "https://us.i.posthog.com",
    });
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: "phc_live_token",
        POSTHOG_HOST: "https://eu.i.posthog.com/",
      }),
    ).toEqual({
      enabled: true,
      projectToken: "phc_live_token",
      host: "https://eu.i.posthog.com",
    });
    expect(
      resolveAnalyticsPublicConfig({
        POSTHOG_PROJECT_TOKEN: "phc_proxy_token",
        POSTHOG_HOST: "https://example.com/ingest/",
      }),
    ).toEqual({
      enabled: true,
      projectToken: "phc_proxy_token",
      host: "https://example.com/ingest",
    });

    expect(inferAiProvider("anthropic/claude-sonnet-4")).toBe("anthropic");
    expect(inferAiProvider("openai/gpt-5")).toBe("openai");
    expect(inferAiProvider("gemini-2.5-pro")).toBe("google");

    expect(
      buildAiGenerationProperties({
        traceId: "thread_9",
        spanId: "req_9",
        spanName: "agent",
        model: "anthropic/claude-sonnet-4",
        inputTokens: 800,
        outputTokens: 200,
        cachedInputTokens: 300,
        latencySeconds: 1.25,
        totalCostUsd: 0.008,
        isError: false,
        properties: { app_id: "app_1" },
      }),
    ).toEqual({
      $ai_trace_id: "thread_9",
      $ai_span_id: "req_9",
      $ai_span_name: "agent",
      $ai_model: "anthropic/claude-sonnet-4",
      $ai_provider: "anthropic",
      $ai_input_tokens: 800,
      $ai_output_tokens: 200,
      $ai_cache_read_input_tokens: 300,
      $ai_latency: 1.25,
      $ai_total_cost_usd: 0.008,
      $ai_is_error: false,
      app_id: "app_1",
    });

    expect(detectApiPlatform(new Request("https://www.disposabl.dev/api/apps/list"))).toBe("api");
    expect(
      detectApiPlatform(
        new Request("https://www.disposabl.dev/api/apps/list", {
          headers: { "X-Disposabl-Platform": "cli" },
        }),
      ),
    ).toBe("cli");
    expect(
      detectApiPlatform(
        new Request("https://www.disposabl.dev/api/apps/list", {
          headers: { "User-Agent": "disposabl-sdk/1.0.0" },
        }),
      ),
    ).toBe("sdk");
    expect(detectMcpPlatform("https://claude.ai/client")).toBe("claude-plugin");
    expect(detectMcpPlatform("codex-mcp")).toBe("codex-plugin");
    expect(detectMcpPlatform("cursor")).toBe("mcp");
    expect(
      isRequestTelemetryOptedOut(
        new Request("https://www.disposabl.dev/api/apps/list", {
          headers: { "X-Disposabl-Telemetry": "off" },
        }),
      ),
    ).toBe(true);
  });

  test("account analyticsOptOut preference persists across Convex and stops backend $ai_generation reporting", async () => {
    const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
    process.env.POSTHOG_PROJECT_TOKEN = "phc_optout_test";
    const captured: Array<{ distinctId?: string; traceId: string; model: string }> = [];
    const origCaptureAi = analytics.captureAiGeneration.bind(analytics);
    analytics.captureAiGeneration = (async (_ctx, event) => {
      captured.push({ distinctId: event.distinctId, traceId: event.traceId, model: event.model });
    }) as typeof analytics.captureAiGeneration;
    try {
      const t = convexTest(schema, modules);
      registerAiBudget(t, "aiBudget");
      registerStateMachines(t);
      t.registerComponent("staticHosting", defineSchema({}), {
        "./_generated/api.js": async () => ({}),
      });
      t.registerComponent("auth", defineSchema({}), {
        "./_generated/api.js": async () => ({}),
        "./public.ts": async () => ({
          getSession: queryGeneric({
            args: { sessionId: v.string() },
            handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
          }),
        }),
      });

      const userId = await t.run((ctx) =>
        ctx.db.insert("users", { verifiedEmail: "optout@example.com" }),
      );
      const authed = t.withIdentity({ subject: userId });

      expect(await t.query(api.analytics.index.preference, {})).toBeNull();
      expect(await authed.query(api.analytics.index.preference, {})).toEqual({ optedOut: null });

      // Default (opted in): billing.settle emits $ai_generation
      const req1 = await t.run((ctx) =>
        budget.begin(ctx, {
          userId: String(userId),
          provider: "openrouter",
          model: "anthropic/claude-sonnet-4",
          idempotencyKey: "optin-req-1",
          tags: [
            { dimension: "thread", value: "thread_optin" },
            { dimension: "purpose", value: "chat" },
          ],
        }),
      );
      await t.mutation(internal.billing.settle, {
        userId,
        requestId: req1.requestId,
        latencyMs: 500,
        costNanos: 0,
        promptTokens: 100,
        completionTokens: 50,
      });
      expect(captured).toHaveLength(1);
      expect(captured[0]).toMatchObject({
        distinctId: String(userId),
        traceId: "thread_optin",
        model: "anthropic/claude-sonnet-4",
      });

      // Opt out via account preference mutation -> billing.settle must NOT emit $ai_generation
      expect(await authed.mutation(api.analytics.index.setPreference, { optedOut: true })).toEqual({
        optedOut: true,
      });
      expect(await authed.query(api.analytics.index.preference, {})).toEqual({ optedOut: true });

      const req2 = await t.run((ctx) =>
        budget.begin(ctx, {
          userId: String(userId),
          provider: "openrouter",
          model: "anthropic/claude-sonnet-4",
          idempotencyKey: "optout-req-2",
          tags: [
            { dimension: "thread", value: "thread_optout" },
            { dimension: "purpose", value: "chat" },
          ],
        }),
      );
      await t.mutation(internal.billing.settle, {
        userId,
        requestId: req2.requestId,
        latencyMs: 400,
        costNanos: 0,
        promptTokens: 120,
        completionTokens: 60,
      });
      expect(captured).toHaveLength(1);

      // Re-enable -> billing.settle resumes emitting $ai_generation
      expect(await authed.mutation(api.analytics.index.setPreference, { optedOut: false })).toEqual(
        { optedOut: false },
      );
      expect(await authed.query(api.analytics.index.preference, {})).toEqual({ optedOut: false });

      const req3 = await t.run((ctx) =>
        budget.begin(ctx, {
          userId: String(userId),
          provider: "openrouter",
          model: "openai/gpt-5",
          idempotencyKey: "reoptin-req-3",
          tags: [
            { dimension: "thread", value: "thread_reoptin" },
            { dimension: "purpose", value: "chat" },
          ],
        }),
      );
      await t.mutation(internal.billing.settle, {
        userId,
        requestId: req3.requestId,
        latencyMs: 300,
        costNanos: 0,
        promptTokens: 80,
        completionTokens: 40,
      });
      expect(captured).toHaveLength(2);
      expect(captured[1]).toMatchObject({ traceId: "thread_reoptin", model: "openai/gpt-5" });
    } finally {
      analytics.captureAiGeneration = origCaptureAi;
      if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
      else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
    }
  });

  test("auto-disables analytics on 6-project PAYG limit, cleans up remote secrets/streams on org-switch limit, and runs seamlessly without PostHog env vars", async () => {
    const prevKey = process.env.CONNECTIONS_ENCRYPTION_KEY;
    const prevSite = process.env.CONVEX_SITE_URL;
    const prevToken = process.env.POSTHOG_PROJECT_TOKEN;
    process.env.CONNECTIONS_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");
    process.env.CONVEX_SITE_URL = "https://some.convex.site";
    delete process.env.POSTHOG_PROJECT_TOKEN;
    try {
      const t = convexTest(schema, modules);
      registerStateMachines(t);
      t.registerComponent("staticHosting", defineSchema({}), { "./_generated/api.js": async () => ({}) });

      // Without POSTHOG_PROJECT_TOKEN, public config cleanly reports disabled.
      expect(await t.query(api.analytics.index.config, {})).toMatchObject({
        enabled: false,
        projectToken: null,
      });

      const { userId, paygAppId, activeOrgSwitchAppId } = await t.run(async (ctx) => {
        const uid = await ctx.db.insert("users", {
          provider: "google",
          verifiedEmail: "payg@example.com",
        });
        await ctx.db.insert("connections", {
          userId: uid,
          posthog: {
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            organizationId: "org-payg",
            organizationName: "Payg Org",
            accessToken: await sealSecret(uid, "posthog:us:org-payg", "pha_payg"),
            expiresAt: Date.now() + 3600_000,
            scopes: [...POSTHOG_OAUTH_SCOPES],
            connectedAt: Date.now(),
          },
        });
        const makeReadyApp = async (slug: string, features: ("analytics")[]) => {
          const id = await ctx.db.insert("apps", {
            userId: uid,
            idempotencyKey: `k-${slug}`,
            name: slug,
            platforms: ["web"],
            features,
            visibility: "private",
            analyticsConfigSeq: 1,
            state: {
              kind: "ready",
              slug,
              github: { owner: "acme", installationId: "", repoName: slug, repositoryId: 700 },
              convex: {
                teamId: 1,
                projectId: 2,
                deploymentName: `${slug}-123`,
                siteUrl: `https://${slug}-123.convex.site`,
              },
              readyAt: Date.now(),
            },
          });
          await ctx.db.insert("appSecrets", {
            appId: id,
            name: "CONVEX_DEPLOY_KEY",
            value: await sealSecret(
              uid,
              SCOPES.appSecret(id, "CONVEX_DEPLOY_KEY"),
              `prod:${slug}-123|deploy_payg`,
            ),
            target: "github",
          });
          return id;
        };
        const paygId = await makeReadyApp("payg-limit-app", ["analytics"]);
        const switchId = await makeReadyApp("switch-limit-app", ["analytics"]);
        await ctx.db.insert("appConnections", {
          appId: switchId,
          posthog: {
            active: true,
            projectId: 44,
            projectName: "Old Org Project",
            organizationId: "org-old",
            region: "us",
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            projectToken: await sealSecret(uid, SCOPES.appPostHogToken(switchId), "phc_old_44"),
            convexLogsIntegrationId: "old_logs_44",
            convexErrorsIntegrationId: "old_errs_44",
            convexIntegrationsStatus: "active",
            provisionedAt: Date.now(),
          },
        });
        return { userId: uid, paygAppId: paygId, activeOrgSwitchAppId: switchId };
      });

      const deletedStreamIds: string[] = [];
      let clearedTokenOnSwitch = false;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        if (method === "POST" && url === "https://us.posthog.com/api/organizations/org-payg/projects/") {
          return new Response(
            JSON.stringify({
              code: "payment_required",
              detail: "You have reached the maximum number of projects for your plan.",
            }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://us.posthog.com/api/organizations/org-payg/") {
          return new Response(
            JSON.stringify({
              id: "org-payg",
              name: "Payg Org",
              available_product_features: [{ key: "organizations_projects", limit: 6 }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/organizations/org-payg/projects/?limit=100")) {
          return new Response(
            JSON.stringify({
              results: Array.from({ length: 6 }, (_, i) => ({
                id: 300 + i,
                name: `Proj ${i + 1}`,
                api_token: `phc_${300 + i}`,
                is_demo: false,
              })),
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.endsWith("/api/v1/update_environment_variables")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            changes?: Array<{ name: string; value: string | null }>;
          };
          if (body.changes?.some((c) => c.name === "POSTHOG_PROJECT_TOKEN" && c.value === null)) {
            clearedTokenOnSwitch = true;
          }
          return new Response(null, { status: 200 });
        }
        if (method === "DELETE" && url.includes("/api/v1/integrations/")) {
          const id = decodeURIComponent(url.split("/api/v1/integrations/")[1] ?? "");
          deletedStreamIds.push(id);
          return new Response(null, { status: 204 });
        }
        return new Response("Not Found", { status: 404 });
      }) as typeof fetch;

      // 1. Fresh app hitting 6-project PAYG limit -> automatically disabled (feature removed!).
      const paygRes = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: paygAppId,
      });
      expect(paygRes.enabled).toBe(false);
      expect(paygRes.featureEnabled).toBe(false);
      expect(paygRes.status).toBe("disabled");
      expect(paygRes.error?.code).toBe("posthog_project_limit");
      expect(paygRes.error?.limitTier).toBe("pay_as_you_go");
      expect(paygRes.error?.projectLimit).toBe(6);
      expect(paygRes.error?.existingProjects).toHaveLength(6);
      const paygRow = await t.run((ctx) => ctx.db.get("apps", paygAppId));
      expect(paygRow?.features).not.toContain("analytics");

      // 2. Previously active app switching to org at 6-project limit -> disabled AND remote secrets/streams cleared!
      const switchRes = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: activeOrgSwitchAppId,
      });
      expect(switchRes.enabled).toBe(false);
      expect(switchRes.featureEnabled).toBe(false);
      expect(switchRes.status).toBe("disabled");
      expect(switchRes.error?.code).toBe("posthog_project_limit");
      expect(clearedTokenOnSwitch).toBe(true);
      expect(deletedStreamIds.sort()).toEqual(["old_errs_44", "old_logs_44"]);
      const switchRow = await t.run((ctx) => ctx.db.get("apps", activeOrgSwitchAppId));
      expect(switchRow?.features).not.toContain("analytics");

      // 3. Inactive checkpointed project (no stream IDs, e.g. prior Convex secret write before GitHub failure)
      //    hitting project limit on another org -> still runs remote cleanup and clears old Convex token!
      let clearedTokenOnInactive = false;
      const inactivePartialAppId = await t.run(async (ctx) => {
        const id = await ctx.db.insert("apps", {
          userId,
          idempotencyKey: "k-inactive-partial",
          name: "Inactive Partial App",
          platforms: ["web"],
          features: ["analytics"],
          visibility: "private",
          analyticsConfigSeq: 2,
          state: {
            kind: "ready",
            slug: "inactive-partial",
            github: { owner: "acme", installationId: "", repoName: "inactive-partial", repositoryId: 503 },
            convex: {
              teamId: 1,
              projectId: 2,
              deploymentName: "inactive-partial-123",
              siteUrl: "https://inactive-partial-123.convex.site",
            },
            readyAt: Date.now(),
          },
        });
        await ctx.db.insert("appSecrets", {
          appId: id,
          name: "CONVEX_DEPLOY_KEY",
          value: await sealSecret(
            userId,
            SCOPES.appSecret(id, "CONVEX_DEPLOY_KEY"),
            "prod:inactive-partial-123|deploy_tok",
          ),
          target: "github",
        });
        await ctx.db.insert("appConnections", {
          appId: id,
          posthog: {
            active: false,
            region: "us",
            organizationId: "org-old",
            projectId: 77,
            projectName: "Partial Old Project",
            projectToken: await sealSecret(userId, SCOPES.appPostHogToken(id), "phc_old_partial_77"),
            apiHost: "https://us.posthog.com",
            ingestHost: "https://us.i.posthog.com",
            provisionedAt: Date.now() - 10_000,
            convexIntegrationsStatus: "skipped",
          },
        });
        return id;
      });

      const prevFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/v1/update_environment_variables") && url.includes("inactive-partial-123")) {
          const body = JSON.parse(String(init?.body ?? "{}")) as {
            changes?: Array<{ name: string; value: string | null }>;
          };
          if (body.changes?.some((c) => c.name === "POSTHOG_PROJECT_TOKEN" && c.value === null)) {
            clearedTokenOnInactive = true;
          }
          return new Response(null, { status: 200 });
        }
        return prevFetch(input, init);
      }) as typeof fetch;

      const inactiveRes = await t.action(internal.analytics.internal.enable, {
        userId,
        appId: inactivePartialAppId,
      });
      expect(inactiveRes.enabled).toBe(false);
      expect(inactiveRes.featureEnabled).toBe(false);
      expect(inactiveRes.status).toBe("disabled");
      expect(inactiveRes.error?.code).toBe("posthog_project_limit");
      expect(clearedTokenOnInactive).toBe(true);

      // 4. Account-level preference query (for CLI / API) accurately reflects connections.analyticsOptOut and userId
      expect(await t.query(internal.analytics.internal.preference, { userId })).toEqual({
        optedOut: null,
        userId,
      });
      await t.run(async (ctx) => {
        const conn = await ctx.db
          .query("connections")
          .withIndex("by_userId", (q) => q.eq("userId", userId))
          .unique();
        if (conn) await ctx.db.patch("connections", conn._id, { analyticsOptOut: true });
      });
      expect(await t.query(internal.analytics.internal.preference, { userId })).toEqual({
        optedOut: true,
        userId,
      });

      // 5. Production-only guard: even with POSTHOG_PROJECT_TOKEN set, non-production env disables public config
      process.env.POSTHOG_PROJECT_TOKEN = "phc_prod_only_guard";
      const prevPreview = process.env.CONVEX_PREVIEW_NAME;
      const prevPhDisabled = process.env.POSTHOG_DISABLED;
      const prevDisposablEnv = process.env.DISPOSABL_ENV;
      try {
        process.env.CONVEX_PREVIEW_NAME = "pr-238";
        expect((await t.query(api.analytics.index.config, {})).enabled).toBe(false);
        delete process.env.CONVEX_PREVIEW_NAME;

        process.env.DISPOSABL_ENV = "development";
        expect((await t.query(api.analytics.index.config, {})).enabled).toBe(false);
        delete process.env.DISPOSABL_ENV;

        process.env.POSTHOG_DISABLED = "1";
        expect((await t.query(api.analytics.index.config, {})).enabled).toBe(false);
        delete process.env.POSTHOG_DISABLED;

        expect((await t.query(api.analytics.index.config, {})).enabled).toBe(true);
      } finally {
        if (prevPreview === undefined) delete process.env.CONVEX_PREVIEW_NAME;
        else process.env.CONVEX_PREVIEW_NAME = prevPreview;
        if (prevPhDisabled === undefined) delete process.env.POSTHOG_DISABLED;
        else process.env.POSTHOG_DISABLED = prevPhDisabled;
        if (prevDisposablEnv === undefined) delete process.env.DISPOSABL_ENV;
        else process.env.DISPOSABL_ENV = prevDisposablEnv;
      }
    } finally {
      if (prevKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
      else process.env.CONNECTIONS_ENCRYPTION_KEY = prevKey;
      if (prevSite === undefined) delete process.env.CONVEX_SITE_URL;
      else process.env.CONVEX_SITE_URL = prevSite;
      if (prevToken === undefined) delete process.env.POSTHOG_PROJECT_TOKEN;
      else process.env.POSTHOG_PROJECT_TOKEN = prevToken;
    }
  });
});

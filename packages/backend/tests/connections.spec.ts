import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { GITHUB_APP_NAME } from "../convex/constants";
import { callbackPath, HttpError, unsealSecret } from "../convex/lib/core";
import {
  REQUIRED_GOOGLE_CLOUD_SCOPE,
  resolveGoogleCloudAccessToken,
} from "../convex/lib/googleCloud";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
    listSessions: queryGeneric({
      args: { userId: v.id("users") },
      handler: async () => [],
    }),
    revokeSessions: mutationGeneric({
      args: { sessionIds: v.array(v.string()) },
      handler: async () => [],
    }),
  }),
};

const mockStaticHostingModules = {
  "./_generated/api.js": async () => ({}),
};

const mockMcpModules = {
  "./_generated/api.js": async () => ({}),
  "./grants.ts": async () => ({
    list: queryGeneric({
      args: { userId: v.id("users") },
      handler: async () => [],
    }),
    revoke: mutationGeneric({
      args: { userId: v.id("users"), grantId: v.string() },
      handler: async () => false,
    }),
  }),
};

const mockPurgeComponents = {
  authEmail: {
    "./_generated/api.js": async () => ({}),
    "./verifiedEmails.ts": async () => ({
      getPrimaryEmail: queryGeneric({
        args: { userId: v.id("users") },
        handler: async () => null,
      }),
      deleteUser: mutationGeneric({
        args: { userId: v.id("users") },
        handler: async () => null,
      }),
    }),
  },
  authGoogle: {
    "./_generated/api.js": async () => ({}),
    "./provider.ts": async () => ({
      deleteUser: mutationGeneric({
        args: { userId: v.id("users") },
        handler: async () => null,
      }),
    }),
  },
  authApple: {
    "./_generated/api.js": async () => ({}),
    "./provider.ts": async () => ({
      deleteUser: mutationGeneric({
        args: { userId: v.id("users") },
        handler: async () => null,
      }),
    }),
  },
  authUsername: {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      deleteUsername: mutationGeneric({
        args: { userId: v.id("users") },
        handler: async () => null,
      }),
    }),
  },
  files: {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      deleteUserFiles: mutationGeneric({
        args: { userId: v.id("users") },
        handler: async () => 0,
      }),
    }),
  },
  agent: {
    "./_generated/api.js": async () => ({}),
    "./messages.ts": async () => ({
      purgeUser: mutationGeneric({
        args: { userId: v.id("users") },
        handler: async () => null,
      }),
    }),
  },
};

const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  rateLimiterTest.register(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockStaticHostingModules);
  t.registerComponent("mcp", defineSchema({}), mockMcpModules);
  for (const [name, compModules] of Object.entries(mockPurgeComponents)) {
    t.registerComponent(name, defineSchema({}), compModules);
  }
  return t;
}

function jsonResponse(body: unknown, url = "https://api.github.com/", status = 200) {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

describe("GitHub and Convex OAuth connection flows", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONVEX_OAUTH_CLIENT_ID: "cx-client-id",
      CONVEX_OAUTH_CLIENT_SECRET: "cx-client-secret",
      GITHUB_CLIENT_ID: "gh-client-id",
      GITHUB_CLIENT_SECRET: "gh-client-secret",
      CLOUDFLARE_OAUTH_CLIENT_ID: "cf-client-id",
      CLOUDFLARE_OAUTH_CLIENT_SECRET: "cf-client-secret",
      GOOGLE_CLOUD_OAUTH_CLIENT_ID: "gc-client-id",
      GOOGLE_CLOUD_OAUTH_CLIENT_SECRET: "gc-client-secret",
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      BOAT_API_KEY: "",
      CUBICLE_API_KEY: "",
    })) {
      savedEnv[key] = process.env[key];
      process.env[key] = value;
    }
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    vi.restoreAllMocks();
  });

  test("callback paths match registered /webhooks/connections/:provider routes", () => {
    expect(callbackPath("convex")).toBe("/webhooks/connections/convex");
    expect(callbackPath("github")).toBe("/webhooks/connections/github");
    expect(callbackPath("cloudflare")).toBe("/webhooks/connections/cloudflare");
    expect(callbackPath("googleCloud")).toBe("/webhooks/connections/googleCloud");
  });

  test("Google Cloud startFlow + callback exchange tokens, redact secrets in connections/get, and disconnect cleanly", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const authUrl = new URL(flow.url);
    expect(authUrl.origin + authUrl.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authUrl.searchParams.get("client_id")).toBe("gc-client-id");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/googleCloud`);
    expect(authUrl.searchParams.get("response_type")).toBe("code");
    expect(authUrl.searchParams.get("access_type")).toBe("offline");
    expect(authUrl.searchParams.get("prompt")).toBe("consent");
    expect(authUrl.searchParams.get("include_granted_scopes")).toBe("true");
    const requestedScopes = (authUrl.searchParams.get("scope") ?? "").split(/\s+/);
    expect(requestedScopes).toEqual(
      expect.arrayContaining(["openid", "email", REQUIRED_GOOGLE_CLOUD_SCOPE]),
    );
    const state = authUrl.searchParams.get("state")!;
    expect(state).toMatch(/^[\da-f-]{36}$/);

    // Google authorization codes can exceed 512 chars (up to 2048).
    const longCode = `4/0A${"x".repeat(800)}`;

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        expect(init?.redirect).toBe("error");
        const body = new URLSearchParams(String(init?.body ?? ""));
        expect(body.get("grant_type")).toBe("authorization_code");
        expect(body.get("code")).toBe(longCode);
        expect(body.get("client_id")).toBe("gc-client-id");
        expect(body.get("client_secret")).toBe("gc-client-secret");
        expect(body.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/googleCloud`);
        return jsonResponse({
          access_token: "ya29.gc_access_1",
          refresh_token: "1//gc_refresh_1",
          expires_in: 3600,
          scope: `openid email ${REQUIRED_GOOGLE_CLOUD_SCOPE}`,
          token_type: "Bearer",
        });
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        expect(init?.redirect).toBe("error");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer ya29.gc_access_1");
        return jsonResponse({
          sub: "109876543210987654321",
          email: "builder@example.com",
          email_verified: true,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const res = await t.fetch(
      `/webhooks/connections/googleCloud?code=${encodeURIComponent(longCode)}&state=${state}&scope=${encodeURIComponent(`openid email ${REQUIRED_GOOGLE_CLOUD_SCOPE}`)}&authuser=0&prompt=consent`,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Google Cloud connected");

    const view = await authed.query(api.connections.index.get, {});
    expect(view.googleCloud).toMatchObject({
      email: "builder@example.com",
      scopes: ["openid", "email", REQUIRED_GOOGLE_CLOUD_SCOPE],
    });
    expect(typeof view.googleCloud?.connectedAt).toBe("number");
    // Ensure sensitive tokens and internal subject are never exposed by connections/get.
    expect(Object.keys(view.googleCloud!).sort()).toEqual(["connectedAt", "email", "scopes"]);

    const saved = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(saved?.googleCloud?.email).toBe("builder@example.com");
    expect(saved?.googleCloud?.subject).toBe("109876543210987654321");
    expect(saved?.googleCloud?.accessToken).not.toBe("ya29.gc_access_1");
    expect(saved?.googleCloud?.refreshToken).not.toBe("1//gc_refresh_1");
    expect(
      await unsealSecret(userId, "googleCloud:109876543210987654321", saved!.googleCloud!.accessToken),
    ).toBe("ya29.gc_access_1");
    expect(
      await unsealSecret(userId, "googleCloud:109876543210987654321", saved!.googleCloud!.refreshToken!),
    ).toBe("1//gc_refresh_1");

    // Start a pending reconnect flow and ensure disconnect clears both the connection and active flow.
    const pendingFlow = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const pendingState = new URL(pendingFlow.url).searchParams.get("state")!;

    await authed.mutation(api.connections.index.disconnect, { slot: "googleCloud" });
    const afterDisconnect = await authed.query(api.connections.index.get, {});
    expect(afterDisconnect.googleCloud).toBeNull();

    const staleRes = await t.fetch(`/webhooks/connections/googleCloud?code=late-code&state=${pendingState}`);
    expect(staleRes.status).toBe(403);
    expect(await staleRes.text()).toContain("expired");
  });

  test("Google Cloud callback rejects missing cloud-platform scope or missing refresh_token", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // 1. Missing cloud-platform scope
    const flow1 = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const state1 = new URL(flow1.url).searchParams.get("state")!;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({
          access_token: "ya29.limited",
          refresh_token: "1//refresh_limited",
          expires_in: 3600,
          scope: "openid email",
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const missingScopeRes = await t.fetch(`/webhooks/connections/googleCloud?code=gc-no-scope&state=${state1}`);
    expect(missingScopeRes.status).toBe(403);
    expect(await missingScopeRes.text()).toMatch(/google cloud/i);
    expect((await authed.query(api.connections.index.get, {})).googleCloud).toBeNull();

    // 2. Missing refresh_token
    const flow2 = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const state2 = new URL(flow2.url).searchParams.get("state")!;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({
          access_token: "ya29.no_refresh",
          expires_in: 3600,
          scope: `openid email ${REQUIRED_GOOGLE_CLOUD_SCOPE}`,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const missingRefreshRes = await t.fetch(
      `/webhooks/connections/googleCloud?code=gc-no-refresh&state=${state2}`,
    );
    expect(missingRefreshRes.status).toBe(403);
    expect(await missingRefreshRes.text()).toMatch(/refresh token|consent/i);
    expect((await authed.query(api.connections.index.get, {})).googleCloud).toBeNull();
  });

  test("resolveGoogleCloudAccessToken refreshes expiring tokens with CAS updateGoogleCloudTokens and distinguishes revoked vs transient errors", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const state = new URL(flow.url).searchParams.get("state")!;

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({
          access_token: "ya29.initial",
          refresh_token: "1//refresh_initial",
          expires_in: 30, // Within 60s refresh skew -> triggers refresh
          scope: `openid email ${REQUIRED_GOOGLE_CLOUD_SCOPE}`,
        });
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        return jsonResponse({ sub: "sub-cas-1", email: "cas@example.com", email_verified: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const cbRes = await t.fetch(`/webhooks/connections/googleCloud?code=gc-cas-code&state=${state}`);
    expect(cbRes.status).toBe(200);

    const initialRow = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    const initialConn = initialRow!.googleCloud!;

    // 1. Expiring token refreshes and updates via CAS mutation
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        const body = new URLSearchParams(String(init?.body ?? ""));
        expect(body.get("grant_type")).toBe("refresh_token");
        expect(body.get("refresh_token")).toBe("1//refresh_initial");
        expect(body.get("client_id")).toBe("gc-client-id");
        expect(body.get("client_secret")).toBe("gc-client-secret");
        return jsonResponse({
          access_token: "ya29.refreshed_2",
          expires_in: 3600,
          scope: `openid email ${REQUIRED_GOOGLE_CLOUD_SCOPE}`,
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    let casUpdated = false;
    const resolved = await resolveGoogleCloudAccessToken(userId, initialConn, async (update) => {
      casUpdated = await t.mutation(internal.connections.internal.updateGoogleCloudTokens, {
        userId,
        subject: initialConn.subject,
        expectedAccessToken: initialConn.accessToken,
        ...update,
      });
    });
    expect(resolved).toBe("ya29.refreshed_2");
    expect(casUpdated).toBe(true);

    const updatedRow = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    const updatedConn = updatedRow!.googleCloud!;
    expect(updatedConn.accessToken).not.toBe(initialConn.accessToken);
    expect(await unsealSecret(userId, "googleCloud:sub-cas-1", updatedConn.accessToken)).toBe(
      "ya29.refreshed_2",
    );
    // Preserves existing refresh token when Google does not rotate it
    expect(await unsealSecret(userId, "googleCloud:sub-cas-1", updatedConn.refreshToken!)).toBe(
      "1//refresh_initial",
    );

    // 2. Fresh token returns cached unsealed access token without calling fetch
    const noFetchSpy = vi.fn();
    globalThis.fetch = noFetchSpy as unknown as typeof fetch;
    const cached = await resolveGoogleCloudAccessToken(userId, updatedConn, async () => {
      throw new Error("Should not refresh fresh token");
    });
    expect(cached).toBe("ya29.refreshed_2");
    expect(noFetchSpy).not.toHaveBeenCalled();

    // 3. Stale CAS expectedAccessToken returns false without clobbering newer token
    const staleCas = await t.mutation(internal.connections.internal.updateGoogleCloudTokens, {
      userId,
      subject: initialConn.subject,
      expectedAccessToken: initialConn.accessToken,
      accessToken: "stale-sealed-value",
    });
    expect(staleCas).toBe(false);
    const afterStaleCas = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(afterStaleCas?.googleCloud?.accessToken).toBe(updatedConn.accessToken);

    // 4. 400/401/403 revoked returns null
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: "invalid_grant" }, "https://oauth2.googleapis.com/token", 400),
    ) as typeof fetch;
    const revoked = await resolveGoogleCloudAccessToken(
      userId,
      updatedConn,
      async () => {},
      { forceRefresh: true },
    );
    expect(revoked).toBeNull();

    // 5. 5xx transient throws HttpError(502)
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: "backend_error" }, "https://oauth2.googleapis.com/token", 503),
    ) as typeof fetch;
    await expect(
      resolveGoogleCloudAccessToken(userId, updatedConn, async () => {}, { forceRefresh: true }),
    ).rejects.toMatchObject({ status: 502 });
    await expect(
      resolveGoogleCloudAccessToken(userId, updatedConn, async () => {}, { forceRefresh: true }),
    ).rejects.toBeInstanceOf(HttpError);
  });

  test("purgeAccount deletes Google Cloud connection and purges in-flight Google Cloud OAuth flows", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // Complete one flow to populate connections.googleCloud, then start a second pending flow.
    const flow1 = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const state1 = new URL(flow1.url).searchParams.get("state")!;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({
          access_token: "ya29.purge_me",
          refresh_token: "1//purge_refresh",
          expires_in: 3600,
          scope: `openid email ${REQUIRED_GOOGLE_CLOUD_SCOPE}`,
        });
      }
      if (url === "https://openidconnect.googleapis.com/v1/userinfo") {
        return jsonResponse({ sub: "sub-purge-1", email: "purge@example.com", email_verified: true });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const doneRes = await t.fetch(`/webhooks/connections/googleCloud?code=gc-purge&state=${state1}`);
    expect(doneRes.status).toBe(200);

    const flow2 = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const state2 = new URL(flow2.url).searchParams.get("state")!;

    await t.mutation(internal.users.purgeAccount, { userId });

    const remainingConns = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    );
    expect(remainingConns).toEqual([]);

    const remainingFlows = await t.run((ctx) =>
      ctx.db
        .query("connectionFlows")
        .withIndex("by_userId_and_provider_and_state", (q) =>
          q.eq("userId", userId).eq("provider", "googleCloud"),
        )
        .collect(),
    );
    expect(remainingFlows).toEqual([]);

    // In-flight callback after account deletion must fail and must not recreate credentials.
    const lateRes = await t.fetch(`/webhooks/connections/googleCloud?code=gc-late&state=${state2}`);
    expect(lateRes.status).toBe(403);
    expect(await lateRes.text()).toContain("expired");
  });

  test("Cloudflare startFlow + callback use /webhooks/connections/cloudflare, save account connection, and disconnect cleanly", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "cloudflare" });
    const authUrl = new URL(flow.url);
    expect(authUrl.origin + authUrl.pathname).toBe("https://dash.cloudflare.com/oauth2/auth");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/cloudflare`);
    expect(authUrl.searchParams.get("client_id")).toBe("cf-client-id");
    expect(authUrl.searchParams.get("scope")).toContain("registrar-domains.read");
    expect(authUrl.searchParams.get("scope")).toContain("dns.write");
    expect(authUrl.searchParams.get("scope")).toContain("offline_access");
    const state = authUrl.searchParams.get("state")!;
    expect(state).toMatch(/^[\da-f-]{36}$/);

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://dash.cloudflare.com/oauth2/token") {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe(`Basic ${btoa("cf-client-id:cf-client-secret")}`);
        return jsonResponse({
          access_token: "cf_access_1",
          refresh_token: "cf_refresh_1",
          expires_in: 3600,
        });
      }
      if (url.startsWith("https://api.cloudflare.com/client/v4/accounts")) {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer cf_access_1");
        return jsonResponse({
          success: true,
          errors: [],
          messages: [],
          result: [{ id: "cf-acct-999", name: "Acme Cloudflare" }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const res = await t.fetch(`/webhooks/connections/cloudflare?code=cf-code-1&state=${state}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Cloudflare connected");

    const view = await authed.query(api.connections.index.get, {});
    expect(view.cloudflare).toEqual({ accountId: "cf-acct-999", accountName: "Acme Cloudflare" });

    const saved = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(saved?.cloudflare?.accountId).toBe("cf-acct-999");
    expect(saved?.cloudflare?.refreshToken).toBeTruthy();

    await authed.mutation(api.connections.index.disconnect, { slot: "cloudflare" });
    const afterDisconnect = await authed.query(api.connections.index.get, {});
    expect(afterDisconnect.cloudflare).toBeNull();
  });

  test("Convex startFlow + callback use /webhooks/connections/convex and save team connection", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "convex" });
    const authUrl = new URL(flow.url);
    expect(authUrl.origin + authUrl.pathname).toBe("https://dashboard.convex.dev/oauth/authorize/team");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/convex`);
    expect(authUrl.searchParams.get("client_id")).toBe("cx-client-id");
    const state = authUrl.searchParams.get("state")!;
    expect(state).toMatch(/^[\da-f-]{36}$/);

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/oauth/token") {
        return jsonResponse({ access_token: "team:acme-team|secret-token" });
      }
      if (url === "https://api.convex.dev/v1/token_details") {
        return jsonResponse({ type: "teamToken", teamId: 42 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const res = await t.fetch(`/webhooks/connections/convex?code=cx-code-1&state=${state}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Convex connected");

    const saved = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(saved?.convex?.teamId).toBe(42);
    expect(saved?.convex?.teamSlug).toBe("acme-team");
  });

  test("GitHub OAuth-first flow redirects to install when user has zero eligible installations", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "github" });
    const authUrl = new URL(flow.url);
    expect(authUrl.origin + authUrl.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(authUrl.searchParams.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/github`);
    const state = authUrl.searchParams.get("state")!;
    expect(flow.fallbackUrl).toBe(`https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`);

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://github.com/login/oauth/access_token") {
        return jsonResponse({ access_token: "ghu_fresh", token_type: "bearer", scope: "" });
      }
      if (url.startsWith("https://api.github.com/user/installations")) {
        return jsonResponse({ total_count: 0, installations: [] });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const res = await t.fetch(`/webhooks/connections/github?code=gh-code-0&state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`,
    );

    // Flow must remain pending so the subsequent install callback can complete it
    const pendingRow = await t.run((ctx) => ctx.db.query("connectionFlows").unique());
    expect(pendingRow?.state.kind).toBe("pending");
  });

  test("GitHub OAuth-first flow renders picker for already-installed accounts and completes chosen org", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "github" });
    const state = new URL(flow.url).searchParams.get("state")!;

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://github.com/login/oauth/access_token") {
        return jsonResponse({ access_token: "ghu_existing", token_type: "bearer", scope: "" });
      }
      if (url.startsWith("https://api.github.com/user/installations")) {
        return jsonResponse({
          total_count: 4,
          installations: [
            { id: 101, app_slug: GITHUB_APP_NAME, suspended_at: null, account: { id: 7, login: "vivek-yast", type: "User" } },
            { id: 102, app_slug: GITHUB_APP_NAME, suspended_at: null, account: { id: 8, login: "disposabl-dev", type: "Organization" } },
            { id: 103, app_slug: GITHUB_APP_NAME, suspended_at: null, account: { id: 9, login: "member-only", type: "Organization" } },
            { id: 104, app_slug: GITHUB_APP_NAME, suspended_at: "2026-01-01T00:00:00Z", account: { id: 10, login: "suspended-org", type: "Organization" } },
          ],
        });
      }
      if (url === "https://api.github.com/user") {
        return jsonResponse({ id: 7, login: "vivek-yast" });
      }
      if (url === "https://api.github.com/user/memberships/orgs/disposabl-dev") {
        return jsonResponse({ state: "active", role: "admin", user: { id: 7, login: "vivek-yast" } });
      }
      if (url === "https://api.github.com/user/memberships/orgs/member-only") {
        return jsonResponse({ state: "active", role: "member", user: { id: 7, login: "vivek-yast" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    // 1. Initial OAuth return renders picker without claiming flow
    const pickerRes = await t.fetch(`/webhooks/connections/github?code=gh-code-1&state=${state}`);
    expect(pickerRes.status).toBe(200);
    expect(pickerRes.headers.get("content-type")).toContain("text/html");
    const html = await pickerRes.text();
    expect(html).toContain("vivek-yast");
    expect(html).toContain("disposabl-dev");
    expect(html).not.toContain("member-only");
    expect(html).not.toContain("suspended-org");
    expect(html).toContain(`state=${state}.101`);
    expect(html).toContain(`state=${state}.102`);
    expect(html).toContain(`https://github.com/apps/${GITHUB_APP_NAME}/installations/new?state=${state}`);

    // 2. Selecting disposabl-dev (id=102) completes the flow
    const doneRes = await t.fetch(`/webhooks/connections/github?code=gh-code-2&state=${state}.102`);
    expect(doneRes.status).toBe(200);
    expect(await doneRes.text()).toContain("GitHub connected");

    const saved = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(saved?.github).toEqual({
      owner: "disposabl-dev",
      installationId: "102",
      member: { id: 7, login: "vivek-yast" },
    });
  });

  test("GitHub setup_action=install without code bounces to OAuth with selected installation_id", async () => {
    const t = setupTest();
    const state = "11111111-2222-3333-4444-555555555555";
    const res = await t.fetch(
      `/webhooks/connections/github?installation_id=555&setup_action=install&state=${state}`,
    );
    expect(res.status).toBe(302);
    const location = new URL(res.headers.get("location")!);
    expect(location.origin + location.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(location.searchParams.get("state")).toBe(`${state}.555`);
    expect(location.searchParams.get("redirect_uri")).toBe(`${TEST_SITE_URL}/webhooks/connections/github`);
  });

  test("GitHub picker step rejects unknown or expired state without calling GitHub", async () => {
    const t = setupTest();
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const res = await t.fetch(
      `/webhooks/connections/github?code=gh-code&state=11111111-2222-3333-4444-555555555555`,
    );
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("expired");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { GITHUB_APP_NAME } from "../convex/constants";
import { callbackPath } from "../convex/v2/lib/core";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const mockAuthModules = {
  "./_generated/api.js": async () => ({}),
  "./public.ts": async () => ({
    getSession: queryGeneric({
      args: { sessionId: v.string() },
      handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
    }),
  }),
};

const mockStaticHostingModules = {
  "./_generated/api.js": async () => ({}),
};

const mockMcpModules = {
  "./_generated/api.js": async () => ({}),
};

const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockStaticHostingModules);
  t.registerComponent("mcp", defineSchema({}), mockMcpModules);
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
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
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
  });

  test("Cloudflare startFlow + callback use /webhooks/connections/cloudflare, save account connection, and disconnect cleanly", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.v2.connections.index.startFlow, { provider: "cloudflare" });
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

    const view = await authed.query(api.v2.connections.index.get, {});
    expect(view.cloudflare).toEqual({ accountId: "cf-acct-999", accountName: "Acme Cloudflare" });

    const saved = await t.run((ctx) =>
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(saved?.cloudflare?.accountId).toBe("cf-acct-999");
    expect(saved?.cloudflare?.refreshToken).toBeTruthy();

    await authed.mutation(api.v2.connections.index.disconnect, { slot: "cloudflare" });
    const afterDisconnect = await authed.query(api.v2.connections.index.get, {});
    expect(afterDisconnect.cloudflare).toBeNull();
  });

  test("Convex startFlow + callback use /webhooks/connections/convex and save team connection", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.v2.connections.index.startFlow, { provider: "convex" });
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
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(saved?.convex?.teamId).toBe(42);
    expect(saved?.convex?.teamSlug).toBe("acme-team");
  });

  test("GitHub OAuth-first flow redirects to install when user has zero eligible installations", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.v2.connections.index.startFlow, { provider: "github" });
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
    const pendingRow = await t.run((ctx) => ctx.db.query("v2ConnectionFlows").unique());
    expect(pendingRow?.state.kind).toBe("pending");
  });

  test("GitHub OAuth-first flow renders picker for already-installed accounts and completes chosen org", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.v2.connections.index.startFlow, { provider: "github" });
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
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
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

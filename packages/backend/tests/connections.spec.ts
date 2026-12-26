import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { decodeProtectedHeader, jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { GITHUB_APP_NAME } from "../convex/constants";
import { signApnsJwt, signAscJwt, verifyAppleStoreAccess } from "../convex/lib/apple";
import { callbackPath, sealSecret } from "../convex/lib/core";
import { SCOPES } from "../convex/lib/crypto";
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

async function generateEcPkcs8KeyPair(namedCurve: "P-256" | "P-384" = "P-256") {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const b64 = Buffer.from(pkcs8).toString("base64").replace(/(.{64})/g, "$1\n").trim();
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
  return { pem, publicKey: pair.publicKey };
}

describe("Apple Push Notifications (APNs) and App Store Connect helpers", () => {
  const originalFetch = globalThis.fetch;
  const savedKey = process.env.CONNECTIONS_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.CONNECTIONS_ENCRYPTION_KEY = TEST_ENCRYPTION_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (savedKey === undefined) delete process.env.CONNECTIONS_ENCRYPTION_KEY;
    else process.env.CONNECTIONS_ENCRYPTION_KEY = savedKey;
    vi.restoreAllMocks();
  });

  test("saves APNs shorthand (both, production, sandbox) and explicit keys with AuthKey_*.p8 extraction and never leaks private keys", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const key1 = await generateEcPkcs8KeyPair("P-256");
    const key2 = await generateEcPkcs8KeyPair("P-256");

    // 1. Shorthand with omitted environment configures BOTH production and sandbox, extracting keyId from filename
    const bothView = await authed.action(api.connections.index.save, {
      apns: {
        teamId: "xp9jvya69j",
        fileName: "/Users/dev/Downloads/AuthKey_ab12cd34ef.p8",
        privateKey: key1.pem,
      },
    });
    expect(bothView.apns).toEqual({
      teamId: "XP9JVYA69J",
      production: { keyId: "AB12CD34EF" },
      sandbox: { keyId: "AB12CD34EF" },
    });
    expect(JSON.stringify(bothView)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(bothView)).not.toContain("privateKey");

    // 2. connections/get returns the same redacted view with no private keys
    const fetched = await authed.query(api.connections.index.get, {});
    expect(fetched.apns).toEqual(bothView.apns);
    expect(JSON.stringify(fetched)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(fetched)).not.toContain("privateKey");

    // Verify stored ciphertext differs between production and sandbox scopes
    const row1 = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(row1?.apns?.production?.privateKey).toBeTruthy();
    expect(row1?.apns?.sandbox?.privateKey).toBeTruthy();
    expect(row1?.apns?.production?.privateKey).not.toBe(key1.pem);
    expect(row1?.apns?.production?.privateKey).not.toBe(row1?.apns?.sandbox?.privateKey);

    // 3. Updating only sandbox via shorthand preserves existing production key
    const updatedSandbox = await authed.action(api.connections.index.save, {
      apns: {
        environment: "sandbox",
        keyId: "SAND999999",
        privateKey: key2.pem,
      },
    });
    expect(updatedSandbox.apns).toEqual({
      teamId: "XP9JVYA69J",
      production: { keyId: "AB12CD34EF" },
      sandbox: { keyId: "SAND999999" },
    });

    // 4. Explicit production/sandbox override shorthand cleanly
    const explicitView = await authed.action(api.connections.index.save, {
      apns: {
        teamId: "XP9JVYA69J",
        production: { fileName: "AuthKey_PROD111111.p8", privateKey: key1.pem },
        sandbox: { keyId: "SAND222222", privateKey: key2.pem },
      },
    });
    expect(explicitView.apns).toEqual({
      teamId: "XP9JVYA69J",
      production: { keyId: "PROD111111" },
      sandbox: { keyId: "SAND222222" },
    });

    // 5. Shorthand production-only on a fresh user sets only production
    const user2 = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed2 = t.withIdentity({ subject: user2 });
    const prodOnly = await authed2.action(api.connections.index.save, {
      apns: {
        teamId: "TEAM000001",
        environment: "production",
        keyId: "PROD000001",
        privateKey: key1.pem,
      },
    });
    expect(prodOnly.apns).toEqual({
      teamId: "TEAM000001",
      production: { keyId: "PROD000001" },
    });
  });

  test("rejects invalid Team ID, invalid Key ID, invalid PEM, and non-ES256 PKCS#8 keys", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const validKey = await generateEcPkcs8KeyPair("P-256");
    const wrongCurveKey = await generateEcPkcs8KeyPair("P-384");

    await expect(
      authed.action(api.connections.index.save, {
        apns: { teamId: "BAD", keyId: "AB12CD34EF", privateKey: validKey.pem },
      }),
    ).rejects.toThrow(/Apple Team ID/);

    await expect(
      authed.action(api.connections.index.save, {
        apns: { teamId: "XP9JVYA69J", keyId: "TOO-SHORT", privateKey: validKey.pem },
      }),
    ).rejects.toThrow(/APNs Key ID/);

    await expect(
      authed.action(api.connections.index.save, {
        apns: {
          teamId: "XP9JVYA69J",
          keyId: "AB12CD34EF",
          privateKey: "-----BEGIN PRIVATE KEY-----\nnot-valid-pkcs8-key-material-at-all-000000000000\n-----END PRIVATE KEY-----",
        },
      }),
    ).rejects.toThrow(/ES256/);

    await expect(
      authed.action(api.connections.index.save, {
        apns: {
          teamId: "XP9JVYA69J",
          keyId: "AB12CD34EF",
          privateKey: wrongCurveKey.pem,
        },
      }),
    ).rejects.toThrow(/ES256/);
  });

  test("enforces merge invariants on teamId change and keyId change without new privateKey", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const key1 = await generateEcPkcs8KeyPair("P-256");
    const key2 = await generateEcPkcs8KeyPair("P-256");

    await authed.action(api.connections.index.save, {
      apns: {
        teamId: "TEAM111111",
        keyId: "KEY1111111",
        privateKey: key1.pem,
        environment: "both",
      },
    });

    // Changing keyId without providing a new privateKey must fail
    await expect(
      authed.action(api.connections.index.save, {
        apns: {
          teamId: "TEAM111111",
          environment: "production",
          keyId: "KEY2222222",
        },
      }),
    ).rejects.toThrow(/Key ID and \.p8 private key/);

    // Changing teamId without new private keys must fail (never keep old team's keys)
    await expect(
      authed.action(api.connections.index.save, {
        apns: { teamId: "TEAM222222" },
      }),
    ).rejects.toThrow(/Apple Team ID and at least one APNs key/);

    // Changing teamId while providing only a new sandbox key drops old team's production key
    const switchedTeam = await authed.action(api.connections.index.save, {
      apns: {
        teamId: "TEAM222222",
        environment: "sandbox",
        keyId: "KEY3333333",
        privateKey: key2.pem,
      },
    });
    expect(switchedTeam.apns).toEqual({
      teamId: "TEAM222222",
      sandbox: { keyId: "KEY3333333" },
    });
  });

  test("disconnects apnsSandbox, apnsProduction (clearing apns when last removed), and apns cleanly", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const key = await generateEcPkcs8KeyPair("P-256");

    await authed.action(api.connections.index.save, {
      apns: {
        teamId: "TEAM111111",
        keyId: "KEY1111111",
        privateKey: key.pem,
        environment: "both",
      },
    });

    await authed.mutation(api.connections.index.disconnect, { slot: "apnsSandbox" });
    const afterSandbox = await authed.query(api.connections.index.get, {});
    expect(afterSandbox.apns).toEqual({
      teamId: "TEAM111111",
      production: { keyId: "KEY1111111" },
    });

    // Removing the last remaining environment clears apns entirely
    await authed.mutation(api.connections.index.disconnect, { slot: "apnsProduction" });
    const afterLast = await authed.query(api.connections.index.get, {});
    expect(afterLast.apns).toBeNull();
    const clearedRow = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(clearedRow?.apns).toBeUndefined();

    // Save again and clear via "apns" slot directly
    await authed.action(api.connections.index.save, {
      apns: {
        teamId: "TEAM111111",
        keyId: "KEY1111111",
        privateKey: key.pem,
        environment: "both",
      },
    });
    await authed.mutation(api.connections.index.disconnect, { slot: "apns" });
    expect((await authed.query(api.connections.index.get, {})).apns).toBeNull();
  });

  test("signApnsJwt produces a valid verifiable ES256 JWT with kid, iss, and iat", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const prodKey = await generateEcPkcs8KeyPair("P-256");
    const sandKey = await generateEcPkcs8KeyPair("P-256");

    await authed.action(api.connections.index.save, {
      apns: {
        teamId: "XP9JVYA69J",
        production: { keyId: "PRODKEY123", privateKey: prodKey.pem },
        sandbox: { keyId: "SANDKEY456", privateKey: sandKey.pem },
      },
    });

    const row = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(row?.apns).toBeTruthy();

    const prodToken = await signApnsJwt(userId, row!.apns!, "production");
    const prodHeader = decodeProtectedHeader(prodToken);
    expect(prodHeader.alg).toBe("ES256");
    expect(prodHeader.kid).toBe("PRODKEY123");
    const prodVerified = await jwtVerify(prodToken, prodKey.publicKey, {
      algorithms: ["ES256"],
      issuer: "XP9JVYA69J",
    });
    expect(prodVerified.payload.iss).toBe("XP9JVYA69J");
    expect(typeof prodVerified.payload.iat).toBe("number");

    const sandToken = await signApnsJwt(userId, row!.apns!, "sandbox");
    const sandHeader = decodeProtectedHeader(sandToken);
    expect(sandHeader.alg).toBe("ES256");
    expect(sandHeader.kid).toBe("SANDKEY456");
    const sandVerified = await jwtVerify(sandToken, sandKey.publicKey, {
      algorithms: ["ES256"],
      issuer: "XP9JVYA69J",
    });
    expect(sandVerified.payload.iss).toBe("XP9JVYA69J");
  });

  test("signAscJwt and verifyAppleStoreAccess handle 200, 401, 403, and 500 properly", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const ascKey = await generateEcPkcs8KeyPair("P-256");
    const sealedApiKey = await sealSecret(userId, SCOPES.appleApiKey, ascKey.pem);
    const appleConn = {
      issuerId: "11111111-2222-3333-4444-555555555555",
      keyId: "ASCKEY1234",
      apiKey: sealedApiKey,
    };

    const jwt = await signAscJwt(userId, appleConn);
    const header = decodeProtectedHeader(jwt);
    expect(header.alg).toBe("ES256");
    expect(header.kid).toBe("ASCKEY1234");
    const verified = await jwtVerify(jwt, ascKey.publicKey, {
      algorithms: ["ES256"],
      issuer: appleConn.issuerId,
      audience: "appstoreconnect-v1",
    });
    expect((verified.payload.exp ?? 0) - (verified.payload.iat ?? 0)).toBe(600);

    let seenUrl = "";
    let seenRedirect: RequestRedirect | undefined;
    let seenAuth = "";
    globalThis.fetch = vi.fn(async (input, init) => {
      seenUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenRedirect = init?.redirect;
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return jsonResponse({ data: [] }, seenUrl, 200);
    }) as typeof fetch;

    const okRes = await verifyAppleStoreAccess(userId, appleConn);
    expect(okRes).toEqual({ ok: true });
    expect(seenUrl).toBe("https://api.appstoreconnect.apple.com/v1/bundleIds?limit=1");
    expect(seenRedirect).toBe("error");
    expect(seenAuth.startsWith("Bearer ")).toBe(true);
    await jwtVerify(seenAuth.slice(7), ascKey.publicKey, {
      algorithms: ["ES256"],
      issuer: appleConn.issuerId,
      audience: "appstoreconnect-v1",
    });

    globalThis.fetch = vi.fn(async () => new Response("Unauthorized", { status: 401 })) as typeof fetch;
    const res401 = await verifyAppleStoreAccess(userId, appleConn);
    expect(res401.ok).toBe(false);
    if (!res401.ok) expect(res401.code).toBe("invalid_credentials");

    globalThis.fetch = vi.fn(async () => new Response("Forbidden", { status: 403 })) as typeof fetch;
    const res403 = await verifyAppleStoreAccess(userId, appleConn);
    expect(res403.ok).toBe(false);
    if (!res403.ok) expect(res403.code).toBe("insufficient_permissions");

    globalThis.fetch = vi.fn(async () => new Response("Internal Server Error", { status: 500 })) as typeof fetch;
    const res500 = await verifyAppleStoreAccess(userId, appleConn);
    expect(res500.ok).toBe(false);
    if (!res500.ok) expect(res500.code).toBe("transient");
  });
});

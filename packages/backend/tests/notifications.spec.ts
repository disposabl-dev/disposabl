import { generateKeyPairSync } from "node:crypto";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { jwtVerify } from "jose";
import sodium from "libsodium-wrappers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { GITHUB_APP_NAME } from "../convex/constants";
import { signApnsJwt, verifyAppleStoreAccess } from "../convex/lib/apple";
import { callbackPath, sealSecret } from "../convex/lib/core";
import { SCOPES } from "../convex/lib/crypto";
import { collectGoogleSecrets } from "../convex/lib/google";
import { resolveGoogleCloudAccessToken } from "../convex/lib/googleCloud";
import { PUSH_RETRY_DELAYS_MS } from "../convex/notifications/machine";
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
const mockEmpty = { "./_generated/api.js": async () => ({}) };

const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockEmpty);
  t.registerComponent("mcp", defineSchema({}), mockEmpty);
  return t;
}

function jsonRes(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeTestRsaKeyBase64(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return privateKey.export({ type: "pkcs8", format: "pem" }).toString().replace(/-----[^-]+-----|\s+/g, "");
}

async function generateEcP256KeyPair() {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const b64 = btoa(String.fromCharCode(...der));
  const pem = `-----BEGIN PRIVATE KEY-----\n${b64.match(/.{1,64}/g)!.join("\n")}\n-----END PRIVATE KEY-----`;
  return { pem, publicKey: pair.publicKey };
}

async function seedApp(
  t: ReturnType<typeof setupTest>,
  userId: Id<"users">,
  platforms: Array<"web" | "android" | "ios" | "macos">,
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: crypto.randomUUID(),
      name: "Pulse App",
      platforms,
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug: "pulse-app",
        github: { owner: "acme", installationId: "123", repoName: "pulse-app", repositoryId: 99 },
        convex: { teamId: 1, projectId: 2, deploymentName: "pulse-prod", siteUrl: "https://pulse-prod.convex.site" },
        readyAt: Date.now(),
      },
    }),
  );
}

describe("notifications, Google Cloud OAuth, APNs, and state-machine push provisioning", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};
  let ghPublicKeyBase64 = "";

  beforeEach(async () => {
    await sodium.ready;
    ghPublicKeyBase64 = sodium.to_base64(sodium.crypto_box_keypair().publicKey, sodium.base64_variants.ORIGINAL);
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      GOOGLE_CLOUD_OAUTH_CLIENT_ID: "gcp-client-id",
      GOOGLE_CLOUD_OAUTH_CLIENT_SECRET: "gcp-client-secret",
      GITHUB_CLIENT_ID: "123456",
      GITHUB_APP_PRIVATE_KEY: makeTestRsaKeyBase64(),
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

  test("Google Cloud OAuth startFlow, callback, scope/refresh checks, CAS token refresh, and disconnect", async () => {
    expect(callbackPath("googleCloud")).toBe("/webhooks/connections/googleCloud");
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const flow = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const url = new URL(flow.url);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("prompt")).toBe("consent");
    expect(url.searchParams.get("scope")).toContain("https://www.googleapis.com/auth/cloud-platform");
    const state = url.searchParams.get("state")!;

    // Reject missing cloud-platform scope.
    globalThis.fetch = vi.fn(async () =>
      jsonRes({ access_token: "ya29.low", refresh_token: "1//r", expires_in: 3600, scope: "openid email" }),
    ) as typeof fetch;
    const denied = await t.fetch(`/webhooks/connections/googleCloud?code=bad-scope&state=${state}`);
    expect(denied.status).toBe(403);
    expect(await denied.text()).toContain("Cloud Platform");

    // Start fresh flow and complete successfully.
    const flow2 = await authed.action(api.connections.index.startFlow, { provider: "googleCloud" });
    const state2 = new URL(flow2.url).searchParams.get("state")!;
    globalThis.fetch = vi.fn(async (input) => {
      const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (target === "https://oauth2.googleapis.com/token") {
        return jsonRes({
          access_token: "ya29.access1",
          refresh_token: "1//refresh1",
          expires_in: 3600,
          scope: "openid email https://www.googleapis.com/auth/cloud-platform",
        });
      }
      if (target === "https://openidconnect.googleapis.com/v1/userinfo") {
        return jsonRes({ sub: "sub-42", email: "builder@acme.dev" });
      }
      throw new Error(`Unexpected fetch: ${target}`);
    }) as typeof fetch;

    const ok = await t.fetch(`/webhooks/connections/googleCloud?code=good-code&state=${state2}`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("Google Cloud connected");

    const view = await authed.query(api.connections.index.get, {});
    expect(view.googleCloud?.email).toBe("builder@acme.dev");
    expect("accessToken" in (view.googleCloud ?? {})).toBe(false);

    // Force-refresh token + verify CAS updateGoogleCloudTokens.
    const saved = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    globalThis.fetch = vi.fn(async () =>
      jsonRes({ access_token: "ya29.access2", expires_in: 3600, scope: "https://www.googleapis.com/auth/cloud-platform" }),
    ) as typeof fetch;
    let casOk = false;
    const nextToken = await resolveGoogleCloudAccessToken(
      userId,
      saved!.googleCloud!,
      async (upd) => {
        casOk = await t.mutation(internal.connections.internal.updateGoogleCloudTokens, {
          userId,
          subject: saved!.googleCloud!.subject,
          expectedAccessToken: saved!.googleCloud!.accessToken,
          ...upd,
        });
      },
      { forceRefresh: true },
    );
    expect(nextToken).toBe("ya29.access2");
    expect(casOk).toBe(true);

    await authed.mutation(api.connections.index.disconnect, { slot: "googleCloud" });
    expect((await authed.query(api.connections.index.get, {})).googleCloud).toBeNull();
  });

  test("APNs save, strict Key ID validation, partial env updates, JWT signing, ASC check, and disconnect", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const key1 = await generateEcP256KeyPair();
    const key2 = await generateEcP256KeyPair();

    // Reject PEM without resolvable Key ID (prevents pairing new PEM with stale Key ID).
    await expect(
      authed.action(api.connections.index.save, {
        apns: { teamId: "TEAM123456", privateKey: key1.pem, environment: "both" },
      }),
    ).rejects.toThrow(/Key ID/i);

    // Save both environments with filename-extracted Key ID.
    const savedView = await authed.action(api.connections.index.save, {
      apns: { teamId: "TEAM123456", privateKey: key1.pem, fileName: "AuthKey_PROD123456.p8", environment: "both" },
    });
    expect(savedView.apns).toEqual({
      teamId: "TEAM123456",
      production: { keyId: "PROD123456" },
      sandbox: { keyId: "PROD123456" },
    });

    // Update sandbox only; production must remain intact.
    const updatedView = await authed.action(api.connections.index.save, {
      apns: { keyId: "SAND987654", privateKey: key2.pem, environment: "sandbox" },
    });
    expect(updatedView.apns).toEqual({
      teamId: "TEAM123456",
      production: { keyId: "PROD123456" },
      sandbox: { keyId: "SAND987654" },
    });

    // Sign and cryptographically verify APNs ES256 JWT.
    const row = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    const jwt = await signApnsJwt(userId, row!.apns!, "production");
    const verified = await jwtVerify(jwt, key1.publicKey, { algorithms: ["ES256"] });
    expect(verified.protectedHeader.kid).toBe("PROD123456");
    expect(verified.payload.iss).toBe("TEAM123456");

    // Verify verifyAppleStoreAccess handles 200 and 403.
    const ascSealed = await sealSecret(userId, SCOPES.appleApiKey, key1.pem);
    const appleConn = { issuerId: "11111111-1111-1111-1111-111111111111", keyId: "ASCKEY1234", apiKey: ascSealed };
    globalThis.fetch = vi.fn(async () => jsonRes({ data: [] }, 200)) as typeof fetch;
    expect((await verifyAppleStoreAccess(userId, appleConn)).ok).toBe(true);
    globalThis.fetch = vi.fn(async () => jsonRes({ errors: [{ detail: "Forbidden" }] }, 403)) as typeof fetch;
    expect(await verifyAppleStoreAccess(userId, appleConn)).toMatchObject({ ok: false, code: "insufficient_permissions" });

    // Disconnect sandbox keeps production; disconnecting production clears apns.
    await authed.mutation(api.connections.index.disconnect, { slot: "apnsSandbox" });
    expect((await authed.query(api.connections.index.get, {})).apns).toEqual({
      teamId: "TEAM123456",
      production: { keyId: "PROD123456" },
    });
    await authed.mutation(api.connections.index.disconnect, { slot: "apnsProduction" });
    expect((await authed.query(api.connections.index.get, {})).apns).toBeNull();
  });

  test("the notifications app feature schedules both providers and a delayed job respects opt-out", async () => {
    vi.useFakeTimers();
    globalThis.fetch = vi.fn(async () => jsonRes({}, 404)) as typeof fetch;
    const t = setupTest();
    const userId = await t.run(ctx => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android", "ios"]);
    await t.mutation(internal.apps.internal.applyUpdate, { userId, appId, features: ["notifications"] });
    try { await t.finishAllScheduledFunctions(vi.runAllTimers); } finally { vi.useRealTimers(); }
    const status = () => t.query(internal.notifications.internal.status, { userId, appId });
    expect((await status())!.errors.map(e => e.code)).toEqual(["google_cloud_not_connected", "apns_not_connected"]);
    await t.mutation(internal.apps.internal.applyUpdate, { userId, appId, features: [] });
    await t.action(internal.notifications.internal.configureGeneratedApp, { userId, appId });
    expect((await status())!.providers.androidPush.state).toBe("disabled");
    expect((await status())!.providers.applePush.state).toBe("disabled");
    expect((await t.run(ctx => ctx.db.get("apps", appId)))?.features).toEqual([]);
  });

  test("automatic re-enable does not pull an already-ready provider back to provisioning", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android", "ios"]);
    const gcToken = await sealSecret(userId, "googleCloud:sub-auto", "gc-access");
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", appId, { features: ["notifications"] });
      await ctx.db.insert("connections", {
        userId,
        googleCloud: { email: "a@b.com", subject: "sub-auto", accessToken: gcToken, scopes: [], connectedAt: Date.now() },
      });
    });
    const [job] = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android", "ios"],
      webOnly: false,
      waiting: [{ provider: "applePush", targetId: "dev.pulse", errorCode: "apns_not_connected", errorMessage: "Missing APNs" }],
      start: [{ provider: "androidPush", targetId: "dev.pulse" }],
    });
    await t.mutation(internal.notifications.internal.finishProvision, {
      providerId: job.providerId,
      opSeq: job.opSeq,
      result: {
        ok: true,
        targetId: "dev.pulse",
        syncedGithub: true,
        androidPush: { projectId: "p1", projectNumber: "1", androidAppId: "a1", packageName: "dev.pulse" },
      },
    });
    const beforeSwitch = await t.query(internal.notifications.internal.status, { userId, appId });
    expect(beforeSwitch!.enabled).toBe(false);
    expect(beforeSwitch!.providers.web.state).toBe("disabled");
    expect(beforeSwitch!.providers.androidPush.state).toBe("ready");
    expect(beforeSwitch!.providers.applePush.state).toBe("awaiting_connection");

    const autoJobs = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android", "ios"],
      automatic: true,
      webOnly: false,
      waiting: [{ provider: "applePush", targetId: "dev.pulse", errorCode: "apns_not_connected", errorMessage: "Missing APNs" }],
      start: [{ provider: "androidPush", targetId: "dev.pulse" }],
    });
    expect(autoJobs).toEqual([]);
    const st = await t.query(internal.notifications.internal.status, { userId, appId });
    expect(st!.providers.androidPush.state).toBe("ready");
    expect(st!.providers.applePush.state).toBe("awaiting_connection");

    // Removing iOS so only the already-ready Android provider remains must mark web ready (app becomes enabled).
    const androidOnlyJobs = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android"],
      automatic: true,
      webOnly: false,
      waiting: [],
      start: [{ provider: "androidPush", targetId: "dev.pulse" }],
    });
    expect(androidOnlyJobs).toEqual([]);
    const readyStatus = await t.query(internal.notifications.internal.status, { userId, appId });
    expect(readyStatus!.enabled).toBe(true);
    expect(readyStatus!.providers.web.state).toBe("ready");
    expect(readyStatus!.providers.applePush.state).toBe("disabled");
  });

  test("stale automatic jobs cannot restore removed platforms, downgrade newly connected credentials, or throw on deleted apps", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android", "ios"]);
    await t.run((ctx) => ctx.db.patch("apps", appId, { features: ["notifications"] }));
    const gcToken = await sealSecret(userId, "googleCloud:sub-live", "gc-access");
    await t.run((ctx) =>
      ctx.db.insert("connections", {
        userId,
        googleCloud: { email: "a@b.com", subject: "sub-live", accessToken: gcToken, scopes: [], connectedAt: Date.now() },
      }),
    );

    // 1. Stale waiting entry must NOT downgrade a provider once Google Cloud is live in the DB.
    const [job] = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android"],
      webOnly: false,
      waiting: [],
      start: [{ provider: "androidPush", targetId: "dev.pulse" }],
    });
    await t.mutation(internal.notifications.internal.finishProvision, {
      providerId: job.providerId,
      opSeq: job.opSeq,
      result: {
        ok: true,
        targetId: "dev.pulse",
        syncedGithub: true,
        androidPush: { projectId: "p1", projectNumber: "1", androidAppId: "a1", packageName: "dev.pulse" },
      },
    });
    await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android"],
      automatic: true,
      webOnly: false,
      waiting: [{ provider: "androidPush", targetId: "dev.pulse", errorCode: "google_cloud_not_connected", errorMessage: "stale" }],
      start: [],
    });
    expect((await t.query(internal.notifications.internal.status, { userId, appId }))!.providers.androidPush.state).toBe("ready");

    // 2. Older configSeq must be ignored after a newer platform update, and clearing appConnections via patchApp must not drop the counter.
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", appId, { notificationConfigSeq: 5 });
      const conn = await ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique();
      await ctx.db.patch("appConnections", conn!._id, { notificationPlatforms: ["web", "android"] });
    });
    const staleJobs = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android", "ios"],
      automatic: true,
      expectedConfigSeq: 4,
      webOnly: false,
      waiting: [{ provider: "applePush", targetId: "dev.pulse", errorCode: "apns_not_connected", errorMessage: "stale ios" }],
      start: [],
    });
    expect(staleJobs).toEqual([]);
    const afterStale = await t.query(internal.notifications.internal.status, { userId, appId });
    expect(afterStale!.platforms).toEqual(["web", "android"]);
    expect(afterStale!.providers.applePush.state).toBe("disabled");

    // 3. Deleted app returns null cleanly from configureGeneratedApp without throwing or fetching GitHub.
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    await t.run((ctx) => ctx.db.delete("apps", appId));
    expect(await t.action(internal.notifications.internal.configureGeneratedApp, { userId, appId })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("web-only enables immediately; missing mobile prerequisites stay disabled and report both errors simultaneously", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const webAppId = await seedApp(t, userId, ["web"]);
    const mobileAppId = await seedApp(t, userId, ["web", "android", "ios"]);
    const authed = t.withIdentity({ subject: userId });

    // Web-only happy path.
    const webOn = await authed.action(api.notifications.index.enable, { appId: webAppId });
    expect(webOn.status).toBe("enabled");
    expect(webOn.providers.web.state).toBe("ready");
    const webOff = await authed.mutation(api.notifications.index.disable, { appId: webAppId });
    expect(webOff.status).toBe("disabled");

    // Android + iOS missing both -> both errors returned with live OAuth connectUrl + APNs requiredFields.
    const blocked = await authed.action(api.notifications.index.enable, { appId: mobileAppId });
    expect(blocked.status).toBe("disabled");
    expect(blocked.enabled).toBe(false);
    expect(blocked.providers.androidPush.state).toBe("awaiting_connection");
    expect(blocked.providers.applePush.state).toBe("awaiting_connection");
    expect(blocked.errors.map((e) => e.code)).toEqual(["google_cloud_not_connected", "apns_not_connected"]);
    expect(blocked.errors[0]!.connectUrl).toContain("accounts.google.com");
    expect(blocked.errors[1]!.requiredFields).toEqual(["teamId", "keyId", "privateKey"]);
  });

  test("positive flow provisions androidPush (with numeric projectNumber) & applePush, checkpoints across Firebase terms retry, verifies Apple 409, and isolates errors", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android", "ios"]);
    const authed = t.withIdentity({ subject: userId });
    const key = await generateEcP256KeyPair();

    await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        userId,
        googleCloud: {
          email: "dev@acme.dev",
          subject: "gc-sub-1",
          accessToken: await sealSecret(userId, "googleCloud:gc-sub-1", "ya29.valid"),
          refreshToken: await sealSecret(userId, "googleCloud:gc-sub-1", "1//ref"),
          expiresAt: Date.now() + 3600_000,
          scopes: ["openid", "email", "https://www.googleapis.com/auth/cloud-platform"],
          connectedAt: Date.now(),
        },
        apns: {
          teamId: "TEAM123456",
          production: { keyId: "APNS123456", privateKey: await sealSecret(userId, SCOPES.apnsProduction, key.pem) },
        },
        apple: {
          issuerId: "11111111-1111-1111-1111-111111111111",
          keyId: "ASCKEY1234",
          apiKey: await sealSecret(userId, SCOPES.appleApiKey, key.pem),
        },
      });
    });

    let gcpCreateCount = 0;
    let termsAccepted = false;
    let applePushEnabled = false;
    let sawNumericBatchEnable = false;
    let failGithubSync = true;
    const pushedSecrets: string[] = [];
    const gServicesRaw = JSON.stringify({ project_info: { project_number: "987654321" } });

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      // GitHub App endpoints (manifest read + secret sync)
      if (url.endsWith("/app/installations/123") && method === "GET") {
        return jsonRes({ id: 123, app_slug: GITHUB_APP_NAME, suspended_at: null, account: { login: "acme", type: "Organization" } });
      }
      if (url.includes("/app/installations/123/access_tokens") && method === "POST") {
        return jsonRes({ token: "ghs_test_token" }, 201);
      }
      if (url.includes("/contents/disposabl.json")) {
        return new Response(null, { status: 404 });
      }
      if (url.includes("/actions/secrets/public-key")) {
        return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 });
      }
      if (url.includes("/actions/secrets/GOOGLE_SERVICES_JSON") && method === "PUT") {
        if (failGithubSync) return jsonRes({ message: "GitHub 502" }, 502);
        pushedSecrets.push("GOOGLE_SERVICES_JSON");
        return new Response(null, { status: 204 });
      }

      // GCP Resource Manager
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && method === "POST") {
        gcpCreateCount++;
        return jsonRes({ name: "operations/cp.1", done: true, response: { name: "projects/987654321" } });
      }
      // Service Usage MUST use numeric projectNumber (Greptile PR #161 fix)
      if (url === "https://serviceusage.googleapis.com/v1/projects/987654321/services:batchEnable" && method === "POST") {
        sawNumericBatchEnable = true;
        return jsonRes({ name: "operations/su.1", done: true, response: {} });
      }
      // Firebase addFirebase fails first with Terms of Service error, then succeeds on retry.
      if (url.endsWith(":addFirebase") && method === "POST") {
        if (!termsAccepted) {
          return jsonRes({ error: { code: 403, status: "PERMISSION_DENIED", message: "Please accept Firebase Terms of Service." } }, 403);
        }
        return jsonRes({ name: "operations/fb.1", done: true, response: { projectNumber: "987654321" } });
      }
      if (url.endsWith("/androidApps") && method === "POST") {
        return jsonRes({ name: "operations/aa.1", done: true, response: { appId: "1:987654321:android:abc" } });
      }
      if (url.endsWith("/androidApps/1%3A987654321%3Aandroid%3Aabc/config") && method === "GET") {
        return jsonRes({ configFileContents: btoa(gServicesRaw) });
      }
      // Apple App Store Connect
      if (url.startsWith("https://api.appstoreconnect.apple.com/v1/bundleIds?filter")) {
        return jsonRes({ data: [] });
      }
      if (url === "https://api.appstoreconnect.apple.com/v1/bundleIds" && method === "POST") {
        return jsonRes({ data: { id: "BUNDLE_RES_1" } }, 201);
      }
      if (url.includes("/v1/bundleIds/BUNDLE_RES_1/bundleIdCapabilities?limit=50")) {
        return jsonRes({
          data: applePushEnabled ? [{ attributes: { capabilityType: "PUSH_NOTIFICATIONS" } }] : [],
        });
      }
      if (url === "https://api.appstoreconnect.apple.com/v1/bundleIdCapabilities" && method === "POST") {
        // Simulate 409 conflict where capability was actually enabled concurrently.
        applePushEnabled = true;
        return jsonRes({ errors: [{ code: "ENTITY_ERROR", detail: "Already enabled" }] }, 409);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    // Run 1: Android fails on Firebase Terms AFTER creating GCP project; Apple succeeds and persists!
    const run1 = await authed.action(api.notifications.index.enable, { appId });
    expect(run1.status).toBe("disabled");
    expect(sawNumericBatchEnable).toBe(true);
    expect(gcpCreateCount).toBe(1);
    expect(run1.providers.androidPush.state).toBe("needs_attention");
    expect(run1.providers.androidPush.errorCode).toBe("android_push_firebase_terms_required");
    expect(run1.providers.applePush.state).toBe("ready");
    expect(run1.applePush).toEqual({
      bundleId: "com.acme.pulseapp",
      teamId: "TEAM123456",
      bundleResourceId: "BUNDLE_RES_1",
    });

    // Run 2: Firebase Terms accepted, but GitHub secret sync fails (502) -> MUST NOT falsely mark ready!
    termsAccepted = true;
    const run2SyncFail = await authed.action(api.notifications.index.enable, { appId });
    expect(gcpCreateCount).toBe(1);
    expect(run2SyncFail.status).toBe("disabled");
    expect(run2SyncFail.providers.androidPush.state).toBe("retry_wait");
    expect(run2SyncFail.androidPush).toBeNull();

    // Run 3: GitHub sync succeeds -> reuses checkpointed project & androidAppId, pushes GOOGLE_SERVICES_JSON, marks ready!
    failGithubSync = false;
    const run2 = await authed.action(api.notifications.index.enable, { appId });
    expect(gcpCreateCount).toBe(1);
    expect(pushedSecrets).toEqual(["GOOGLE_SERVICES_JSON"]);
    expect(run2.status).toBe("enabled");
    expect(run2.enabled).toBe(true);
    expect(run2.providers.androidPush.state).toBe("ready");
    expect(run2.providers.applePush.state).toBe("ready");
    expect(run2.androidPush).toMatchObject({
      projectNumber: "987654321",
      androidAppId: "1:987654321:android:abc",
      packageName: "com.acme.pulseapp",
      hasGoogleServicesJson: true,
    });

    // Verify connections/getApp exposes redacted androidPush + applePush, and collectGoogleSecrets emits GOOGLE_SERVICES_JSON
    // even when apps.platforms does NOT include "android" (manifest-driven Android enable).
    const appConnView = await authed.query(api.connections.index.getApp, { appId });
    expect(appConnView?.androidPush?.hasGoogleServicesJson).toBe(true);
    expect(appConnView?.applePush?.bundleResourceId).toBe("BUNDLE_RES_1");

    const ctxData = await t.query(internal.connections.internal.getAppContext, { userId, appId });
    const gSecrets = await collectGoogleSecrets(
      userId,
      { ...ctxData!.app, platforms: ["web"] },
      ctxData!.account,
      ctxData!.appConn,
      { iap: false, clearUnconfiguredAuth: false, clearRemovedKeystore: false },
    );
    expect(gSecrets.gh).toContainEqual(["GOOGLE_SERVICES_JSON", gServicesRaw]);

    // Verify stale GOOGLE_SERVICES_JSON cleanup when googleServicesJson is absent on androidPush.
    const staleSecrets = await collectGoogleSecrets(
      userId,
      ctxData!.app,
      ctxData!.account,
      { ...ctxData!.appConn!, androidPush: { ...ctxData!.appConn!.androidPush!, googleServicesJson: undefined } },
      { iap: false, clearUnconfiguredAuth: false, clearRemovedKeystore: false },
    );
    expect(staleSecrets.gh).toContainEqual(["GOOGLE_SERVICES_JSON", null]);

    // Removing the last APNs key immediately moves applePush out of ready -> awaiting_connection and flips enabled -> false!
    await authed.mutation(api.connections.index.disconnect, { slot: "apnsProduction" });
    const afterRemoveApns = await authed.query(api.notifications.index.status, { appId });
    expect(afterRemoveApns?.enabled).toBe(false);
    expect(afterRemoveApns?.status).toBe("disabled");
    expect(afterRemoveApns?.providers.applePush.state).toBe("awaiting_connection");
    expect(afterRemoveApns?.errors.map((e) => e.code)).toContain("apns_not_connected");

    // Disconnecting Google Cloud immediately moves androidPush out of ready -> awaiting_connection too!
    await authed.mutation(api.connections.index.disconnect, { slot: "googleCloud" });
    const afterRemoveGc = await authed.query(api.notifications.index.status, { appId });
    expect(afterRemoveGc?.providers.androidPush.state).toBe("awaiting_connection");
    expect(afterRemoveGc?.errors.map((e) => e.code)).toEqual(["google_cloud_not_connected", "apns_not_connected"]);
  });

  test("per-platform identifier validation isolates failures and Apple 409 rejects false conflicts", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "ios"]);
    const authed = t.withIdentity({ subject: userId });
    const key = await generateEcP256KeyPair();

    await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        userId,
        apns: {
          teamId: "TEAM123456",
          production: { keyId: "APNS123456", privateKey: await sealSecret(userId, SCOPES.apnsProduction, key.pem) },
        },
        apple: {
          issuerId: "11111111-1111-1111-1111-111111111111",
          keyId: "ASCKEY1234",
          apiKey: await sealSecret(userId, SCOPES.appleApiKey, key.pem),
        },
      });
    });

    // Invalid bundleId produces clean needs_attention error instead of throwing.
    const badId = await authed.action(api.notifications.index.enable, { appId, bundleId: "bad" });
    expect(badId.status).toBe("disabled");
    expect(badId.providers.applePush.state).toBe("needs_attention");
    expect(badId.providers.applePush.errorCode).toBe("invalid_identifier");

    // 409 on capability create when capability is NOT actually enabled must NOT mark ready!
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/v1/bundleIds?filter")) return jsonRes({ data: [{ id: "BID_2", attributes: { identifier: "com.acme.pulseapp" } }] });
      if (url.includes("/bundleIdCapabilities?limit=50")) return jsonRes({ data: [] });
      if (url.endsWith("/v1/bundleIdCapabilities") && init?.method === "POST") {
        return jsonRes({ errors: [{ code: "ENTITY_ERROR", detail: "Invalid entity state" }] }, 409);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const fake409 = await authed.action(api.notifications.index.enable, { appId, bundleId: "com.acme.pulseapp" });
    expect(fake409.status).toBe("disabled");
    expect(fake409.providers.applePush.state).toBe("needs_attention");
    expect(fake409.applePush).toBeNull();
  });

  test("pollGoogleOperation maps canonical gRPC status codes, clears 403 pre-create probes, and defaults Android packageName to manifest id", async () => {
    const { parseDisposablManifest, provisionAndroidPush } = await import("../convex/lib/pushProvisioning");
    const { pollGoogleOperation } = await import("../convex/lib/googleCloud");
    expect(parseDisposablManifest(JSON.stringify({ id: "com.acme.shared", platforms: ["web", "android"] }))).toEqual({
      platforms: ["web", "android"],
      bundleId: "com.acme.shared",
      packageName: "com.acme.shared",
    });
    expect(await pollGoogleOperation("https://example.com", { done: true, error: { code: 6, message: "already exists" } }, "tok")).toMatchObject({ ok: false, status: 409 });
    expect(await pollGoogleOperation("https://example.com", { done: true, error: { code: 8, message: "quota" } }, "tok")).toMatchObject({ ok: false, status: 429, code: "RESOURCE_EXHAUSTED" });
    expect(await pollGoogleOperation("https://example.com", { done: true, error: { code: 16, message: "unauth" } }, "tok")).toMatchObject({ ok: false, status: 401 });

    // Unconfirmed checkpointed projectId returning 403 from CRM v3 must clear and fall through to POST /v3/projects.
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android"]);
    const gcConn = {
      email: "dev@acme.dev",
      subject: "sub-probe",
      accessToken: await sealSecret(userId, "googleCloud:sub-probe", "ya29.probe"),
      refreshToken: await sealSecret(userId, "googleCloud:sub-probe", "1//probe"),
      expiresAt: Date.now() + 3600_000,
      scopes: ["openid", "email", "https://www.googleapis.com/auth/cloud-platform"],
      connectedAt: Date.now(),
    };
    let createdDisplayName = "";
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/v3/projects/disposabl-stale-000")) return jsonRes({ error: { message: "Forbidden" } }, 403);
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && init?.method === "POST") {
        createdDisplayName = JSON.parse(String(init.body)).displayName;
        return jsonRes({ done: true, error: { code: 8, message: "quota reached" } });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const res = await provisionAndroidPush({
      userId,
      appId,
      appName: "Hi!", // <4 chars & symbol -> sanitized to "Disposabl App"
      slug: "hi",
      packageName: "com.acme.hi",
      googleCloud: gcConn,
      checkpoint: { accountKey: "sub-probe", projectId: "disposabl-stale-000" },
      onRefreshTokens: async () => {},
      onCheckpoint: async () => {},
    });
    expect(createdDisplayName).toBe("Disposabl App");
    expect(res).toMatchObject({ ok: false, code: "android_push_quota_exceeded" });

    // Switching Google Cloud account resets an old account's checkpoint instead of wedging on 403.
    let createdNewProj = false;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && init?.method === "POST") {
        createdNewProj = true;
        return jsonRes({ done: true, error: { code: 8, message: "quota reached" } });
      }
      throw new Error(`Unexpected fetch (should not reuse old account's projectNumber): ${url}`);
    }) as typeof fetch;
    await provisionAndroidPush({
      userId,
      appId,
      appName: "Pulse",
      slug: "pulse",
      packageName: "com.acme.pulse",
      googleCloud: gcConn,
      checkpoint: { accountKey: "other-user-sub", projectId: "old-proj", projectNumber: "999" },
      onRefreshTokens: async () => {},
      onCheckpoint: async () => {},
    });
    expect(createdNewProj).toBe(true);

    // Deleted Apple bundleResourceId (404 on bundleIdCapabilities) clears stale checkpoint and re-registers cleanly.
    const { provisionApplePush } = await import("../convex/lib/pushProvisioning");
    const key = await generateEcP256KeyPair();
    const apnsConn = { teamId: "TEAM123456", production: { keyId: "APNS123456", privateKey: await sealSecret(userId, SCOPES.apnsProduction, key.pem) } };
    const ascConn = { issuerId: "11111111-1111-1111-1111-111111111111", keyId: "ASCKEY1234", apiKey: await sealSecret(userId, SCOPES.appleApiKey, key.pem) };
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("/v1/bundleIds/DELETED_BID/bundleIdCapabilities")) return jsonRes({ errors: [{ detail: "Not found" }] }, 404);
      if (url.includes("/v1/bundleIds?filter")) return jsonRes({ data: [] });
      if (url.endsWith("/v1/bundleIds") && init?.method === "POST") return jsonRes({ data: { id: "FRESH_BID" } }, 201);
      if (url.includes("/v1/bundleIds/FRESH_BID/bundleIdCapabilities")) return jsonRes({ data: [{ attributes: { capabilityType: "PUSH_NOTIFICATIONS" } }] });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;
    const recoveredApple = await provisionApplePush({
      userId,
      appName: "Pulse",
      bundleId: "com.acme.pulse",
      apns: apnsConn,
      apple: ascConn,
      checkpoint: { accountKey: ascConn.issuerId, bundleResourceId: "DELETED_BID" },
      onCheckpoint: async () => {},
    });
    expect(recoveredApple).toEqual({
      ok: true,
      applePush: { bundleId: "com.acme.pulse", teamId: "TEAM123456", bundleResourceId: "FRESH_BID" },
    });
  });

  test("state machine enforces opSeq fencing, fires AUTO_RETRY timer, transitions missing ASC to awaiting_connection, and auto-resumes on connect", async () => {
    vi.useFakeTimers();
    try {
      const t = setupTest();
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const appId = await seedApp(t, userId, ["web", "android", "ios"]);
      const authed = t.withIdentity({ subject: userId });
      const key = await generateEcP256KeyPair();
      const flush = async (ms = 50) => {
        vi.advanceTimersByTime(ms);
        await t.finishInProgressScheduledFunctions();
        vi.advanceTimersByTime(50);
        await t.finishInProgressScheduledFunctions();
      };

      // Start blocked on both Android and iOS -> both rows enter awaiting_connection.
      const blocked = await authed.action(api.notifications.index.enable, { appId });
      expect(blocked.providers.androidPush.state).toBe("awaiting_connection");
      expect(blocked.providers.applePush.state).toBe("awaiting_connection");

      // 1. Verify stale opSeq callback rejection & retry_wait + AUTO_RETRY timer on transient failure.
      const started = await t.mutation(internal.notifications.internal.prepareEnable, {
        userId,
        appId,
        platforms: ["web", "android", "ios"],
        webOnly: false,
        waiting: [],
        start: [{ provider: "androidPush", targetId: "com.acme.pulseapp" }],
      });
      const androidJob = started[0]!;
      // Re-running prepareEnable for the same targetId while already provisioning must NOT crash or start a duplicate job!
      const dupStart = await t.mutation(internal.notifications.internal.prepareEnable, {
        userId,
        appId,
        platforms: ["web", "android", "ios"],
        webOnly: false,
        waiting: [],
        start: [{ provider: "androidPush", targetId: "com.acme.pulseapp" }],
      });
      expect(dupStart).toEqual([]);
      // Checkpoint androidAppId on job 1, disable, then re-enable with a DIFFERENT targetId:
      // opSeq must remain strictly monotonic (> job1.opSeq) and androidAppId must be discarded while projectId is kept!
      expect(
        await t.mutation(internal.notifications.internal.checkpointProvision, {
          providerId: androidJob.providerId,
          opSeq: androidJob.opSeq,
          checkpoint: { projectId: "disposabl-keep-1", projectNumber: "42", androidAppId: "1:42:android:OLD" },
        }),
      ).toBe(true);
      await authed.mutation(api.notifications.index.disable, { appId });
      const restarted = await t.mutation(internal.notifications.internal.prepareEnable, {
        userId,
        appId,
        platforms: ["web", "android", "ios"],
        webOnly: false,
        waiting: [],
        start: [{ provider: "androidPush", targetId: "com.acme.renamed" }],
      });
      const job2 = restarted[0]!;
      expect(job2.opSeq).toBeGreaterThan(androidJob.opSeq);
      expect(job2.checkpoint).toEqual({ projectId: "disposabl-keep-1", projectNumber: "42" });

      // Stale opSeq from job1 must NOT succeed or overwrite appConnections.androidPush,
      // AND when syncedGithub=true, it must mark job2 staleWrite so job2 is forced to resync before marking ready!
      expect(
        await t.mutation(internal.notifications.internal.finishProvision, {
          providerId: job2.providerId,
          opSeq: androidJob.opSeq,
          result: {
            ok: true,
            targetId: "com.acme.pulseapp",
            syncedGithub: true,
            androidPush: { projectId: "stale", projectNumber: "1", androidAppId: "stale", packageName: "com.acme.pulseapp" },
          },
        }),
      ).toBe("stale");
      expect((await authed.query(api.notifications.index.status, { appId }))?.androidPush).toBeNull();
      // First job2 completion returns "resync" so executeProvision re-writes authoritative GOOGLE_SERVICES_JSON!
      expect(
        await t.mutation(internal.notifications.internal.finishProvision, {
          providerId: job2.providerId,
          opSeq: job2.opSeq,
          result: {
            ok: true,
            targetId: "com.acme.renamed",
            syncedGithub: true,
            androidPush: { projectId: "disposabl-keep-1", projectNumber: "42", androidAppId: "1:42:android:NEW", packageName: "com.acme.renamed" },
          },
        }),
      ).toBe("resync");

      expect(
        await t.mutation(internal.notifications.internal.finishProvision, {
          providerId: job2.providerId,
          opSeq: job2.opSeq,
          result: { ok: false, retryable: true, errorCode: "android_push_transient", errorMessage: "503 upstream" },
        }),
      ).toBe("done");
      const retrying = await authed.query(api.notifications.index.status, { appId });
      expect(retrying?.providers.androidPush.state).toBe("retry_wait");
      expect(typeof retrying?.providers.androidPush.nextRetryAt).toBe("number");

      // Advance past first backoff delay -> AUTO_RETRY timer runs runProvisionJob -> detects missing googleCloud -> returns to awaiting_connection.
      await flush(PUSH_RETRY_DELAYS_MS[0] + 1_000);
      const afterRetry = await authed.query(api.notifications.index.status, { appId });
      expect(afterRetry?.providers.androidPush.state).toBe("awaiting_connection");
      expect(afterRetry?.providers.androidPush.errorCode).toBe("google_cloud_not_connected");

      // 2. Saving APNs without App Store Connect auto-resumes applePush via resumeAwaiting,
      // runs provisionApplePush -> apple_push_asc_required -> transitions cleanly to awaiting_connection.
      // (Re-put applePush in awaiting_connection first since disable paused it above.)
      await authed.action(api.notifications.index.enable, { appId, manifestPlatforms: ["web", "android", "ios"] });
      await authed.action(api.connections.index.save, {
        apns: { teamId: "TEAM123456", keyId: "APNS123456", privateKey: key.pem, environment: "production" },
      });
      await flush();
      const afterApns = await authed.query(api.notifications.index.status, { appId });
      expect(afterApns?.providers.applePush.state).toBe("awaiting_connection");
      expect(afterApns?.providers.applePush.errorCode).toBe("apple_push_asc_required");

      // 3. Connecting App Store Connect auto-resumes applePush and completes provisioning automatically!
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url.includes("/v1/bundleIds?filter")) return jsonRes({ data: [{ id: "BID_AUTO", attributes: { identifier: "com.acme.pulseapp" } }] });
        if (url.includes("/bundleIdCapabilities?limit=50")) return jsonRes({ data: [{ attributes: { capabilityType: "PUSH_NOTIFICATIONS" } }] });
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await authed.action(api.connections.index.save, {
        apple: { issuerId: "11111111-1111-1111-1111-111111111111", keyId: "ASCKEY1234", apiKey: key.pem },
      });
      await flush();
      const afterAsc = await authed.query(api.notifications.index.status, { appId });
      expect(afterAsc?.providers.applePush.state).toBe("ready");
      expect(afterAsc?.applePush).toEqual({
        bundleId: "com.acme.pulseapp",
        teamId: "TEAM123456",
        bundleResourceId: "BID_AUTO",
      });

      // 4. Switching manifest to web-only persists notificationPlatforms separately from apps.platforms so status stays enabled!
      const webOnly = await authed.action(api.notifications.index.enable, { appId, manifestPlatforms: ["web"] });
      expect(webOnly.status).toBe("enabled");
      const persistedStatus = await authed.query(api.notifications.index.status, { appId });
      expect(persistedStatus?.status).toBe("enabled");
      expect(persistedStatus?.platforms).toEqual(["web"]);
      expect(persistedStatus?.errors).toEqual([]);

      // 5. Late stale Android finish AFTER a newer Android attempt already reached ready schedules reconcileAndroidSecret
      // and restores the authoritative GOOGLE_SERVICES_JSON to GitHub!
      const sealedAuth = await sealSecret(userId, SCOPES.appAndroidPush(appId), JSON.stringify({ authoritative: true }));
      const readyJob = (
        await t.mutation(internal.notifications.internal.prepareEnable, {
          userId,
          appId,
          platforms: ["web", "android"],
          webOnly: false,
          waiting: [],
          start: [{ provider: "androidPush", targetId: "com.acme.final" }],
        })
      )[0]!;
      expect(
        await t.mutation(internal.notifications.internal.finishProvision, {
          providerId: readyJob.providerId,
          opSeq: readyJob.opSeq,
          result: {
            ok: true,
            targetId: "com.acme.final",
            syncedGithub: true,
            androidPush: {
              projectId: "disposabl-final",
              projectNumber: "77",
              androidAppId: "1:77:android:final",
              packageName: "com.acme.final",
              googleServicesJson: sealedAuth,
            },
          },
        }),
      ).toBe("done");

      let reconciledSecret = false;
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.endsWith("/app/installations/123") && method === "GET") {
          return jsonRes({ id: 123, app_slug: GITHUB_APP_NAME, suspended_at: null, account: { login: "acme", type: "Organization" } });
        }
        if (url.includes("/app/installations/123/access_tokens") && method === "POST") return jsonRes({ token: "ghs_rec" }, 201);
        if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_rec", key: ghPublicKeyBase64 });
        if (url.includes("/actions/secrets/GOOGLE_SERVICES_JSON") && method === "PUT") {
          reconciledSecret = true;
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      }) as typeof fetch;

      expect(
        await t.mutation(internal.notifications.internal.finishProvision, {
          providerId: readyJob.providerId,
          opSeq: readyJob.opSeq - 1,
          result: { ok: true, targetId: "com.acme.stale", syncedGithub: true },
        }),
      ).toBe("stale");
      await flush();
      expect(reconciledSecret).toBe(true);

      // 6. Custom GOOGLE_SERVICES_JSON in appSecrets takes priority over generated config in reconcileAndroidSecret.
      await t.run(async (ctx) => {
        await ctx.db.insert("appSecrets", {
          appId,
          name: "GOOGLE_SERVICES_JSON",
          value: await sealSecret(userId, SCOPES.appSecret(appId, "GOOGLE_SERVICES_JSON"), JSON.stringify({ custom: true })),
          target: "github",
        });
      });
      let customOverwritten = false;
      globalThis.fetch = vi.fn(async () => {
        customOverwritten = true;
        throw new Error("Should not call GitHub when custom GOOGLE_SERVICES_JSON exists");
      }) as typeof fetch;
      await t.action(internal.notifications.internal.reconcileAndroidSecret, { providerId: readyJob.providerId, opSeq: readyJob.opSeq });
      expect(customOverwritten).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

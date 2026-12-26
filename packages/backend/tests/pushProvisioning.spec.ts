import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { jwtVerify } from "jose";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { sealSecret, unsealSecret } from "../convex/lib/core";
import { SCOPES } from "../convex/lib/crypto";
import { collectGoogleSecrets } from "../convex/lib/google";
import {
  generateGcpProjectId,
  googleCloudScope,
  provisionAndroidPush,
} from "../convex/lib/pushProvisioning";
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

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

async function generateEcP256KeyPair() {
  const keyPair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", keyPair.privateKey));
  const b64 = toBase64(pkcs8);
  const lines = b64.match(/.{1,64}/g)?.join("\n") ?? b64;
  const privatePem = `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----`;
  return { privatePem, publicKey: keyPair.publicKey };
}

async function seedAppAndAccount(
  t: ReturnType<typeof setupTest>,
  opts: {
    platforms?: Array<"web" | "android" | "ios" | "macos">;
    slug?: string;
    name?: string;
    githubOwner?: string;
    googleCloud?: {
      accessToken: string;
      refreshToken?: string;
      expiresAt?: number;
      subject?: string;
      email?: string;
    } | null;
    apns?: { teamId: string; keyId?: string } | null;
    apple?: { issuerId: string; keyId: string; privatePem: string } | null;
  } = {},
) {
  const userId = await t.run((ctx) => ctx.db.insert("users", {}));
  const slug = opts.slug ?? "rocket-chat";
  const githubOwner = opts.githubOwner ?? "Acme-Co";
  const appId = await t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: `idem-${slug}`,
      name: opts.name ?? "Rocket Chat",
      platforms: opts.platforms ?? ["android", "ios"],
      features: [],
      state: {
        kind: "ready",
        slug,
        github: {
          owner: githubOwner,
          installationId: "1001",
          repoName: slug,
          repositoryId: 5001,
        },
        convex: {
          teamId: 42,
          projectId: 9001,
          deploymentName: "rocket-chat-prod",
          siteUrl: "https://rocket-chat-prod.convex.site",
        },
        readyAt: Date.now(),
      },
    }),
  );

  const gc = opts.googleCloud;
  const apns = opts.apns;
  const apple = opts.apple;

  const googleCloudRow = gc
    ? {
        email: gc.email ?? "dev@acme.dev",
        subject: gc.subject ?? "gc-sub-123",
        accessToken: await sealSecret(userId, googleCloudScope(gc.subject ?? "gc-sub-123"), gc.accessToken),
        ...(gc.refreshToken
          ? {
              refreshToken: await sealSecret(
                userId,
                googleCloudScope(gc.subject ?? "gc-sub-123"),
                gc.refreshToken,
              ),
            }
          : {}),
        ...(gc.expiresAt !== undefined ? { expiresAt: gc.expiresAt } : {}),
        scopes: ["https://www.googleapis.com/auth/cloud-platform"],
        connectedAt: Date.now(),
      }
    : undefined;

  const apnsRow = apns
    ? {
        teamId: apns.teamId,
        production: {
          keyId: apns.keyId ?? "APNSKEY123",
          privateKey: await sealSecret(userId, "v2:apns:production", "mock-apns-key"),
        },
      }
    : undefined;

  const appleRow = apple
    ? {
        issuerId: apple.issuerId,
        keyId: apple.keyId,
        apiKey: await sealSecret(userId, SCOPES.appleApiKey, apple.privatePem),
      }
    : undefined;

  if (googleCloudRow || apnsRow || appleRow) {
    await t.run((ctx) =>
      ctx.db.insert("connections", {
        userId,
        ...(googleCloudRow ? { googleCloud: googleCloudRow } : {}),
        ...(apnsRow ? { apns: apnsRow } : {}),
        ...(appleRow ? { apple: appleRow } : {}),
      }),
    );
  }

  return { userId, appId, authed: t.withIdentity({ subject: userId }) };
}

describe("push notification provisioning", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      GOOGLE_CLOUD_OAUTH_CLIENT_ID: "gc-oauth-client-id",
      GOOGLE_CLOUD_OAUTH_CLIENT_SECRET: "gc-oauth-client-secret",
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

  test("generateGcpProjectId always produces valid 6-30 char GCP project IDs", () => {
    for (const slug of ["my-app", "a", "123-very-long-application-slug-with-extra-words", "___"]) {
      const id = generateGcpProjectId(slug);
      expect(id.length).toBeGreaterThanOrEqual(6);
      expect(id.length).toBeLessThanOrEqual(30);
      expect(id).toMatch(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
    }
  });

  test("full positive flow provisions androidPush & applePush, redacts secrets in getApp, collects GOOGLE_SERVICES_JSON, and is idempotent on re-run", async () => {
    const t = setupTest();
    const { privatePem, publicKey } = await generateEcP256KeyPair();
    const { userId, appId, authed } = await seedAppAndAccount(t, {
      googleCloud: {
        accessToken: "gc-access-token-1",
        refreshToken: "gc-refresh-token-1",
        expiresAt: Date.now() + 3600_000,
      },
      apns: { teamId: "TEAM123456" },
      apple: {
        issuerId: "11111111-2222-3333-4444-555555555555",
        keyId: "ASCKEY1234",
        privatePem,
      },
    });

    const sampleGoogleServicesJson = JSON.stringify({
      project_info: { project_number: "987654321012", project_id: "placeholder" },
      client: [{ client_info: { mobilesdk_app_id: "1:987654321012:android:abcdef123456" } }],
    });

    let createdProjectId = "";
    let crmPollCount = 0;
    const seenAscJwts: string[] = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const headers = new Headers(init?.headers);
      const auth = headers.get("authorization") ?? "";

      // Google Cloud Resource Manager v3
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && method === "POST") {
        expect(auth).toBe("Bearer gc-access-token-1");
        const body = JSON.parse(String(init?.body)) as { projectId: string; displayName: string };
        createdProjectId = body.projectId;
        expect(createdProjectId).toMatch(/^disposabl-rocket-chat-[a-z0-9]{6}$/);
        expect(body.displayName).toBe("Rocket Chat");
        return jsonResponse({ name: "operations/cp.100", done: false });
      }
      if (url === "https://cloudresourcemanager.googleapis.com/v3/operations/cp.100" && method === "GET") {
        crmPollCount++;
        return jsonResponse({
          name: "operations/cp.100",
          done: true,
          response: { projectId: createdProjectId, name: "projects/987654321012" },
        });
      }

      // Service Usage v1
      if (
        url === `https://serviceusage.googleapis.com/v1/projects/${createdProjectId}/services:batchEnable` &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init?.body)) as { serviceIds: string[] };
        expect(body.serviceIds).toEqual(["firebase.googleapis.com", "fcm.googleapis.com"]);
        return jsonResponse({ name: "operations/su.200", done: true, response: {} });
      }

      // Firebase v1beta1 addFirebase
      if (
        url === `https://firebase.googleapis.com/v1beta1/projects/${createdProjectId}:addFirebase` &&
        method === "POST"
      ) {
        return jsonResponse({
          name: "operations/fb.300",
          done: true,
          response: { projectId: createdProjectId, projectNumber: "987654321012" },
        });
      }

      // Firebase v1beta1 androidApps create
      if (
        url === `https://firebase.googleapis.com/v1beta1/projects/${createdProjectId}/androidApps` &&
        method === "POST"
      ) {
        const body = JSON.parse(String(init?.body)) as { displayName: string; packageName: string };
        expect(body.packageName).toBe("com.acmeco.rocketchat");
        return jsonResponse({
          name: "operations/aa.400",
          done: true,
          response: { appId: "1:987654321012:android:abcdef123456" },
        });
      }

      // Firebase v1beta1 config
      if (
        url ===
          `https://firebase.googleapis.com/v1beta1/projects/${createdProjectId}/androidApps/1:987654321012:android:abcdef123456/config` &&
        method === "GET"
      ) {
        return jsonResponse({
          configFilename: "google-services.json",
          configFileContents: btoa(sampleGoogleServicesJson),
        });
      }

      // App Store Connect
      if (url.startsWith("https://api.appstoreconnect.apple.com/")) {
        expect(auth.startsWith("Bearer ")).toBe(true);
        const token = auth.slice("Bearer ".length);
        seenAscJwts.push(token);

        if (
          url ===
            "https://api.appstoreconnect.apple.com/v1/bundleIds?filter[identifier]=com.acmeco.rocketchat&limit=10" &&
          method === "GET"
        ) {
          return jsonResponse({ data: [] });
        }
        if (url === "https://api.appstoreconnect.apple.com/v1/bundleIds" && method === "POST") {
          const body = JSON.parse(String(init?.body)) as {
            data: { type: string; attributes: { identifier: string; name: string; platform: string } };
          };
          expect(body.data.attributes).toEqual({
            identifier: "com.acmeco.rocketchat",
            name: "Rocket Chat",
            platform: "IOS",
          });
          return jsonResponse({ data: { id: "BUNDLE_RES_999", type: "bundleIds" } }, 201);
        }
        if (
          url === "https://api.appstoreconnect.apple.com/v1/bundleIds/BUNDLE_RES_999/bundleIdCapabilities?limit=50" &&
          method === "GET"
        ) {
          return jsonResponse({ data: [] });
        }
        if (url === "https://api.appstoreconnect.apple.com/v1/bundleIdCapabilities" && method === "POST") {
          const body = JSON.parse(String(init?.body)) as {
            data: {
              attributes: { capabilityType: string };
              relationships: { bundleId: { data: { id: string } } };
            };
          };
          expect(body.data.attributes.capabilityType).toBe("PUSH_NOTIFICATIONS");
          expect(body.data.relationships.bundleId.data.id).toBe("BUNDLE_RES_999");
          return jsonResponse({ data: { id: "CAP_1", type: "bundleIdCapabilities" } }, 201);
        }
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const result = await authed.action(api.connections.index.provisionPush, { appId });

    expect(crmPollCount).toBe(1);
    expect(result.ok).toBe(true);
    expect(result.androidPush).toEqual({
      status: "ready",
      config: {
        projectId: createdProjectId,
        projectNumber: "987654321012",
        androidAppId: "1:987654321012:android:abcdef123456",
        packageName: "com.acmeco.rocketchat",
        hasGoogleServicesJson: true,
      },
    });
    expect(result.applePush).toEqual({
      status: "ready",
      config: {
        bundleId: "com.acmeco.rocketchat",
        teamId: "TEAM123456",
        bundleResourceId: "BUNDLE_RES_999",
      },
    });

    // Verify ASC JWT signature and claims with the generated EC P-256 public key
    expect(seenAscJwts.length).toBe(4);
    const verified = await jwtVerify(seenAscJwts[0]!, publicKey, {
      algorithms: ["ES256"],
      issuer: "11111111-2222-3333-4444-555555555555",
      audience: "appstoreconnect-v1",
    });
    expect(verified.protectedHeader.kid).toBe("ASCKEY1234");
    expect(verified.protectedHeader.alg).toBe("ES256");

    // Verify DB persistence (sealed googleServicesJson)
    const appConn = await t.run((ctx) =>
      ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    );
    expect(appConn?.androidPush?.projectId).toBe(createdProjectId);
    expect(appConn?.androidPush?.googleServicesJson).toBeTruthy();
    expect(appConn?.androidPush?.googleServicesJson).not.toContain("987654321012");
    expect(
      await unsealSecret(userId, SCOPES.appAndroidPush(appId), appConn!.androidPush!.googleServicesJson!),
    ).toBe(sampleGoogleServicesJson);
    expect(appConn?.applePush).toEqual({
      bundleId: "com.acmeco.rocketchat",
      teamId: "TEAM123456",
      bundleResourceId: "BUNDLE_RES_999",
    });

    // Verify connections/getApp returns redacted androidPush & applePush
    const appView = await authed.query(api.connections.index.getApp, { appId });
    expect(appView?.androidPush).toEqual({
      projectId: createdProjectId,
      projectNumber: "987654321012",
      androidAppId: "1:987654321012:android:abcdef123456",
      packageName: "com.acmeco.rocketchat",
      hasGoogleServicesJson: true,
    });
    expect("googleServicesJson" in (appView?.androidPush ?? {})).toBe(false);
    expect(appView?.applePush).toEqual({
      bundleId: "com.acmeco.rocketchat",
      teamId: "TEAM123456",
      bundleResourceId: "BUNDLE_RES_999",
    });

    // Verify collectGoogleSecrets includes GOOGLE_SERVICES_JSON for Android apps
    const appCtx = await t.query(internal.connections.internal.getAppContext, { userId, appId });
    const collected = await collectGoogleSecrets(userId, appCtx!.app, appCtx!.account, appCtx!.appConn, {
      iap: false,
      clearUnconfiguredAuth: false,
      clearRemovedKeystore: false,
    });
    expect(collected.gh).toContainEqual(["GOOGLE_SERVICES_JSON", sampleGoogleServicesJson]);

    // Verify non-Android apps do not collect GOOGLE_SERVICES_JSON
    const iosOnlyCollected = await collectGoogleSecrets(
      userId,
      { ...appCtx!.app, platforms: ["ios"] },
      appCtx!.account,
      appCtx!.appConn,
      { iap: false, clearUnconfiguredAuth: false, clearRemovedKeystore: false },
    );
    expect(iosOnlyCollected.gh.some(([name]) => name === "GOOGLE_SERVICES_JSON")).toBe(false);

    // Idempotent re-run makes zero remote API calls
    const noCallFetch = vi.fn(() => {
      throw new Error("Should not call remote APIs on idempotent re-run");
    });
    globalThis.fetch = noCallFetch as unknown as typeof fetch;

    const second = await authed.action(api.connections.index.provisionPush, { appId });
    expect(noCallFetch).not.toHaveBeenCalled();
    expect(second).toEqual(result);
  });

  test("partial failure persists androidPush immediately when applePush lacks App Store Connect key, and retry reuses androidPush", async () => {
    const t = setupTest();
    const { privatePem } = await generateEcP256KeyPair();
    const { userId, appId, authed } = await seedAppAndAccount(t, {
      googleCloud: { accessToken: "gc-token", expiresAt: Date.now() + 3600_000 },
      apns: { teamId: "TEAM999999" },
      apple: null,
    });

    let gcpCalls = 0;
    let projectId = "";
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();

      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && method === "POST") {
        gcpCalls++;
        projectId = (JSON.parse(String(init?.body)) as { projectId: string }).projectId;
        return jsonResponse({ name: "operations/cp.1", done: true, response: { projectId } });
      }
      if (url.includes("serviceusage.googleapis.com")) {
        gcpCalls++;
        return jsonResponse({ name: "operations/su.1", done: true, response: {} });
      }
      if (url.endsWith(":addFirebase")) {
        gcpCalls++;
        return jsonResponse({
          name: "operations/fb.1",
          done: true,
          response: { projectId, projectNumber: "555111222" },
        });
      }
      if (url.endsWith("/androidApps") && method === "POST") {
        gcpCalls++;
        return jsonResponse({
          name: "operations/aa.1",
          done: true,
          response: { appId: "1:555111222:android:aabbcc" },
        });
      }
      if (url.endsWith("/config")) {
        gcpCalls++;
        return jsonResponse({ configFileContents: btoa(JSON.stringify({ ok: true })) });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const first = await authed.action(api.connections.index.provisionPush, { appId });
    expect(first.ok).toBe(false);
    expect(first.androidPush.status).toBe("ready");
    expect(first.androidPush.config?.projectId).toBe(projectId);
    expect(first.applePush).toEqual({
      status: "error",
      error: {
        code: "apple_push_asc_required",
        retryable: false,
        message:
          "Connect an App Store Connect Team API key in Connections so Disposabl can register your iOS Bundle ID and enable Push Notifications automatically.",
      },
    });
    expect(gcpCalls).toBe(5);

    // androidPush must already be persisted in DB!
    const savedMid = await t.run((ctx) =>
      ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    );
    expect(savedMid?.androidPush?.projectId).toBe(projectId);
    expect(savedMid?.applePush).toBeUndefined();

    // Now connect App Store Connect key and retry -> zero GCP calls, only ASC calls!
    const sealedApiKey = await sealSecret(userId, SCOPES.appleApiKey, privatePem);
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      await ctx.db.patch("connections", conn!._id, {
        apple: {
          issuerId: "11111111-2222-3333-4444-555555555555",
          keyId: "ASCKEY9999",
          apiKey: sealedApiKey,
        },
      });
    });

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (!url.startsWith("https://api.appstoreconnect.apple.com/")) {
        throw new Error(`Should not call Google API on retry: ${method} ${url}`);
      }
      if (url.includes("/v1/bundleIds?") && method === "GET") return jsonResponse({ data: [] });
      if (url.endsWith("/v1/bundleIds") && method === "POST") {
        return jsonResponse({ data: { id: "BUNDLE_RETRY_1" } }, 201);
      }
      if (url.includes("/bundleIdCapabilities") && method === "GET") return jsonResponse({ data: [] });
      if (url.endsWith("/v1/bundleIdCapabilities") && method === "POST") {
        return jsonResponse({ data: { id: "CAP_RETRY_1" } }, 201);
      }
      throw new Error(`Unexpected ASC fetch: ${method} ${url}`);
    }) as typeof fetch;

    const second = await authed.action(api.connections.index.provisionPush, { appId });
    expect(second.ok).toBe(true);
    expect(second.androidPush.status).toBe("ready");
    expect(second.androidPush.config?.projectId).toBe(projectId);
    expect(second.applePush).toEqual({
      status: "ready",
      config: {
        bundleId: "com.acmeco.rocketchat",
        teamId: "TEAM999999",
        bundleResourceId: "BUNDLE_RETRY_1",
      },
    });
  });

  test("Android 409 projectId collision retries with fresh suffix, and 401 refreshes token with CAS persistence", async () => {
    const t = setupTest();
    const { userId, appId, authed } = await seedAppAndAccount(t, {
      platforms: ["android"],
      googleCloud: {
        accessToken: "stale-access-token",
        refreshToken: "valid-refresh-token",
        expiresAt: Date.now() + 3600_000,
      },
    });

    const attemptedProjectIds: string[] = [];
    let tokenRefreshed = false;

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const auth = new Headers(init?.headers).get("authorization") ?? "";

      if (url === "https://oauth2.googleapis.com/token" && method === "POST") {
        const body = new URLSearchParams(String(init?.body));
        expect(body.get("grant_type")).toBe("refresh_token");
        expect(body.get("refresh_token")).toBe("valid-refresh-token");
        expect(body.get("client_id")).toBe("gc-oauth-client-id");
        expect(body.get("client_secret")).toBe("gc-oauth-client-secret");
        tokenRefreshed = true;
        return jsonResponse({
          access_token: "refreshed-access-token",
          refresh_token: "rotated-refresh-token",
          expires_in: 7200,
        });
      }

      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && method === "POST") {
        if (auth === "Bearer stale-access-token") {
          return jsonResponse({ error: { code: 401, status: "UNAUTHENTICATED", message: "Invalid Credentials" } }, 401);
        }
        expect(auth).toBe("Bearer refreshed-access-token");
        const body = JSON.parse(String(init?.body)) as { projectId: string };
        attemptedProjectIds.push(body.projectId);
        if (attemptedProjectIds.length === 1) {
          return jsonResponse({ error: { code: 409, status: "ALREADY_EXISTS", message: "Project ID already exists" } }, 409);
        }
        return jsonResponse({ name: "operations/cp.ok", done: true, response: { projectId: body.projectId } });
      }

      const finalProjectId = attemptedProjectIds[1];
      if (url === `https://serviceusage.googleapis.com/v1/projects/${finalProjectId}/services:batchEnable`) {
        expect(auth).toBe("Bearer refreshed-access-token");
        return jsonResponse({ name: "operations/su.ok", done: true, response: {} });
      }
      if (url === `https://firebase.googleapis.com/v1beta1/projects/${finalProjectId}:addFirebase`) {
        // Test 409 idempotent lookup on addFirebase
        return jsonResponse({ error: { code: 409, status: "ALREADY_EXISTS", message: "Already added" } }, 409);
      }
      if (url === `https://firebase.googleapis.com/v1beta1/projects/${finalProjectId}` && method === "GET") {
        return jsonResponse({ projectId: finalProjectId, projectNumber: "777888999" });
      }
      if (url === `https://firebase.googleapis.com/v1beta1/projects/${finalProjectId}/androidApps` && method === "POST") {
        // Test 409 idempotent lookup on androidApps
        return jsonResponse({ error: { code: 409, status: "ALREADY_EXISTS", message: "App exists" } }, 409);
      }
      if (url.startsWith(`https://firebase.googleapis.com/v1beta1/projects/${finalProjectId}/androidApps?pageSize=100`)) {
        return jsonResponse({
          apps: [{ packageName: "com.acmeco.rocketchat", appId: "1:777888999:android:existing1" }],
        });
      }
      if (
        url ===
        `https://firebase.googleapis.com/v1beta1/projects/${finalProjectId}/androidApps/1:777888999:android:existing1/config`
      ) {
        return jsonResponse({ configFileContents: btoa(JSON.stringify({ project_number: "777888999" })) });
      }

      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const result = await authed.action(api.connections.index.provisionPush, { appId });

    expect(tokenRefreshed).toBe(true);
    expect(attemptedProjectIds.length).toBe(2);
    expect(attemptedProjectIds[0]).not.toBe(attemptedProjectIds[1]);
    expect(result.ok).toBe(true);
    expect(result.applePush.status).toBe("skipped");
    expect(result.androidPush).toEqual({
      status: "ready",
      config: {
        projectId: attemptedProjectIds[1]!,
        projectNumber: "777888999",
        androidAppId: "1:777888999:android:existing1",
        packageName: "com.acmeco.rocketchat",
        hasGoogleServicesJson: true,
      },
    });

    // Verify CAS persisted the refreshed tokens on connections.googleCloud
    const conn = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(
      await unsealSecret(userId, googleCloudScope("gc-sub-123"), conn!.googleCloud!.accessToken),
    ).toBe("refreshed-access-token");
    expect(
      await unsealSecret(userId, googleCloudScope("gc-sub-123"), conn!.googleCloud!.refreshToken!),
    ).toBe("rotated-refresh-token");
  });

  test("Android graceful errors map quota exceeded, Firebase Terms required, permission denied, auth revoked, and LRO timeout", async () => {
    const t = setupTest();
    const { userId, appId, authed } = await seedAppAndAccount(t, {
      platforms: ["android"],
      googleCloud: {
        accessToken: "gc-token",
        refreshToken: "gc-refresh",
        expiresAt: Date.now() + 3600_000,
      },
    });

    // 1. 429 / RESOURCE_EXHAUSTED -> android_push_quota_exceeded
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        {
          error: {
            code: 429,
            status: "RESOURCE_EXHAUSTED",
            message: "You have exceeded your project creation quota.",
          },
        },
        429,
      ),
    ) as unknown as typeof fetch;

    const quotaRes = await authed.action(api.connections.index.provisionPush, { appId });
    expect(quotaRes.ok).toBe(false);
    expect(quotaRes.androidPush.status).toBe("error");
    expect(quotaRes.androidPush.error?.code).toBe("android_push_quota_exceeded");
    expect(quotaRes.androidPush.error?.retryable).toBe(false);

    // 2. Firebase Terms of Service error on Step C -> android_push_firebase_terms_required with projectId
    let createdProject = "";
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects") {
        createdProject = (JSON.parse(String(init?.body)) as { projectId: string }).projectId;
        return jsonResponse({ name: "operations/cp.1", done: true, response: { projectId: createdProject } });
      }
      if (url.includes("serviceusage.googleapis.com")) {
        return jsonResponse({ name: "operations/su.1", done: true, response: {} });
      }
      if (url.endsWith(":addFirebase")) {
        return jsonResponse(
          {
            error: {
              code: 403,
              status: "PERMISSION_DENIED",
              message: "Caller has not accepted the Firebase Terms of Service (ToS).",
            },
          },
          403,
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const tosRes = await authed.action(api.connections.index.provisionPush, { appId });
    expect(tosRes.ok).toBe(false);
    expect(tosRes.androidPush.error?.code).toBe("android_push_firebase_terms_required");
    expect(tosRes.androidPush.error?.retryable).toBe(false);
    expect(tosRes.androidPush.error?.message).toContain("https://console.firebase.google.com/");
    expect(tosRes.androidPush.error?.projectId).toBe(createdProject);

    // 3. 403 permission denied -> android_push_permission_denied
    globalThis.fetch = vi.fn(async () =>
      jsonResponse(
        { error: { code: 403, status: "PERMISSION_DENIED", message: "resourcemanager.projects.create denied" } },
        403,
      ),
    ) as unknown as typeof fetch;

    const permRes = await authed.action(api.connections.index.provisionPush, { appId });
    expect(permRes.androidPush.error?.code).toBe("android_push_permission_denied");
    expect(permRes.androidPush.error?.retryable).toBe(false);

    // 4. 401 + refresh failure -> android_push_auth_revoked
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        return jsonResponse({ error: "invalid_grant" }, 400);
      }
      return jsonResponse({ error: { code: 401, status: "UNAUTHENTICATED", message: "Expired" } }, 401);
    }) as typeof fetch;

    const authRes = await authed.action(api.connections.index.provisionPush, { appId });
    expect(authRes.androidPush.error?.code).toBe("android_push_auth_revoked");
    expect(authRes.androidPush.error?.retryable).toBe(false);

    // 5. LRO timeout -> android_push_transient (retryable: true)
    const conn = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ name: "operations/cp.stuck", done: false }),
    ) as unknown as typeof fetch;

    const timeoutRes = await provisionAndroidPush({
      userId,
      appId,
      appName: "Rocket Chat",
      appSlug: "rocket-chat",
      packageName: "com.acmeco.rocketchat",
      googleCloud: conn!.googleCloud!,
      existing: null,
      onRefreshTokens: async () => {},
      options: { maxPollAttempts: 2, sleep: async () => {} },
    });
    expect(timeoutRes.ok).toBe(false);
    if (!timeoutRes.ok) {
      expect(timeoutRes.code).toBe("android_push_transient");
      expect(timeoutRes.retryable).toBe(true);
    }
  });

  test("Android Step E transient config fetch failure preserves identifiers and backfills on retry", async () => {
    const t = setupTest();
    const { appId, authed } = await seedAppAndAccount(t, {
      platforms: ["android"],
      googleCloud: { accessToken: "gc-token", expiresAt: Date.now() + 3600_000 },
    });

    let projectId = "";
    let configCalls = 0;
    let createProjectCalls = 0;

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && method === "POST") {
        createProjectCalls++;
        projectId = (JSON.parse(String(init?.body)) as { projectId: string }).projectId;
        return jsonResponse({ name: "operations/cp.1", done: true, response: { projectId } });
      }
      if (url.includes("serviceusage.googleapis.com")) {
        return jsonResponse({ name: "operations/su.1", done: true, response: {} });
      }
      if (url.endsWith(":addFirebase")) {
        return jsonResponse({ name: "operations/fb.1", done: true, response: { projectNumber: "444333222" } });
      }
      if (url.endsWith("/androidApps") && method === "POST") {
        return jsonResponse({ name: "operations/aa.1", done: true, response: { appId: "1:444333222:android:112233" } });
      }
      if (url.endsWith("/config")) {
        configCalls++;
        if (configCalls === 1) {
          return jsonResponse({ error: { code: 503, status: "UNAVAILABLE", message: "Backend down" } }, 503);
        }
        return jsonResponse({
          configFileContents: btoa(JSON.stringify({ project_info: { project_number: "444333222" } })),
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const first = await authed.action(api.connections.index.provisionPush, { appId });
    expect(first.ok).toBe(true);
    expect(first.androidPush.config).toEqual({
      projectId,
      projectNumber: "444333222",
      androidAppId: "1:444333222:android:112233",
      packageName: "com.acmeco.rocketchat",
      hasGoogleServicesJson: false,
    });
    expect(createProjectCalls).toBe(1);

    // Retry backfills only google-services.json without creating another GCP project
    const second = await authed.action(api.connections.index.provisionPush, { appId });
    expect(createProjectCalls).toBe(1);
    expect(configCalls).toBe(2);
    expect(second.ok).toBe(true);
    expect(second.androidPush.config?.hasGoogleServicesJson).toBe(true);
  });

  test("Apple graceful errors (401, 403, 409 taken) and idempotency (existing bundle ID & PUSH_NOTIFICATIONS)", async () => {
    const t = setupTest();
    const { privatePem } = await generateEcP256KeyPair();
    const { appId, authed } = await seedAppAndAccount(t, {
      platforms: ["ios"],
      apns: { teamId: "TEAMAPPLE1" },
      apple: {
        issuerId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
        keyId: "ASCKEY4321",
        privatePem,
      },
    });

    // 1. 401 -> apple_push_auth_revoked
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ errors: [{ status: "401", code: "NOT_AUTHORIZED", detail: "Invalid JWT" }] }, 401),
    ) as unknown as typeof fetch;

    const unauth = await authed.action(api.connections.index.provisionPush, { appId });
    expect(unauth.ok).toBe(false);
    expect(unauth.androidPush.status).toBe("skipped");
    expect(unauth.applePush.error?.code).toBe("apple_push_auth_revoked");
    expect(unauth.applePush.error?.retryable).toBe(false);

    // 2. 403 -> apple_push_permission_denied
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ errors: [{ status: "403", code: "FORBIDDEN_ERROR", detail: "Insufficient role" }] }, 403),
    ) as unknown as typeof fetch;

    const forbidden = await authed.action(api.connections.index.provisionPush, { appId });
    expect(forbidden.applePush.error?.code).toBe("apple_push_permission_denied");
    expect(forbidden.applePush.error?.retryable).toBe(false);
    expect(forbidden.applePush.error?.message).toMatch(/Team API key/i);
    expect(forbidden.applePush.error?.message).toMatch(/Admin or App Manager/i);

    // 3. 409 on bundle creation -> apple_push_bundle_id_taken
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/v1/bundleIds?") && method === "GET") return jsonResponse({ data: [] });
      if (url.endsWith("/v1/bundleIds") && method === "POST") {
        return jsonResponse(
          {
            errors: [
              {
                status: "409",
                code: "ENTITY_ERROR.ATTRIBUTE.INVALID.DUPLICATE",
                detail: "An App ID with Identifier 'com.acmeco.rocketchat' is not available.",
              },
            ],
          },
          409,
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const taken = await authed.action(api.connections.index.provisionPush, { appId });
    expect(taken.applePush.error?.code).toBe("apple_push_bundle_id_taken");
    expect(taken.applePush.error?.retryable).toBe(false);
    expect(taken.applePush.error?.message).toContain("disposabl.json");

    // 4. Existing bundle ID (exact match among prefix matches) + already-enabled PUSH_NOTIFICATIONS
    const ascRequests: string[] = [];
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      ascRequests.push(`${method} ${url}`);
      if (url.includes("/v1/bundleIds?") && method === "GET") {
        return jsonResponse({
          data: [
            { id: "BUNDLE_PREFIX", attributes: { identifier: "com.acmeco.rocketchat.ext" } },
            { id: "BUNDLE_EXACT", attributes: { identifier: "com.acmeco.rocketchat" } },
          ],
        });
      }
      if (
        url === "https://api.appstoreconnect.apple.com/v1/bundleIds/BUNDLE_EXACT/bundleIdCapabilities?limit=50" &&
        method === "GET"
      ) {
        return jsonResponse({
          data: [{ id: "CAP_EXIST", attributes: { capabilityType: "PUSH_NOTIFICATIONS" } }],
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const existingOk = await authed.action(api.connections.index.provisionPush, { appId });
    expect(existingOk.ok).toBe(true);
    expect(existingOk.applePush).toEqual({
      status: "ready",
      config: {
        bundleId: "com.acmeco.rocketchat",
        teamId: "TEAMAPPLE1",
        bundleResourceId: "BUNDLE_EXACT",
      },
    });
    expect(ascRequests).toHaveLength(2);

    // 5. 409 on POST /v1/bundleIdCapabilities treated idempotently as success
    const customBundle = "com.acmeco.custombundle";
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/v1/bundleIds?") && method === "GET") {
        return jsonResponse({
          data: [{ id: "BUNDLE_CUSTOM", attributes: { identifier: customBundle } }],
        });
      }
      if (url.includes("/bundleIdCapabilities") && method === "GET") {
        return jsonResponse({ data: [] });
      }
      if (url.endsWith("/v1/bundleIdCapabilities") && method === "POST") {
        return jsonResponse({ errors: [{ status: "409", detail: "Capability already enabled" }] }, 409);
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const capConflictOk = await authed.action(api.connections.index.provisionPush, {
      appId,
      bundleId: customBundle,
    });
    expect(capConflictOk.ok).toBe(true);
    expect(capConflictOk.applePush.config).toEqual({
      bundleId: customBundle,
      teamId: "TEAMAPPLE1",
      bundleResourceId: "BUNDLE_CUSTOM",
    });
  });

  test("web-only app skips both Android and Apple push provisioning cleanly", async () => {
    const t = setupTest();
    const { appId, authed } = await seedAppAndAccount(t, { platforms: ["web"] });

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;

    const res = await authed.action(api.connections.index.provisionPush, { appId });
    expect(res).toEqual({
      appId: appId as Id<"apps">,
      ok: true,
      androidPush: { status: "skipped" },
      applePush: { status: "skipped" },
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("partial failure persists androidPush when applePush hits 409 bundle ID taken, and proactive token refresh honors CAS", async () => {
    const t = setupTest();
    const { privatePem } = await generateEcP256KeyPair();
    const { userId, appId, authed } = await seedAppAndAccount(t, {
      platforms: ["android", "ios"],
      googleCloud: {
        accessToken: "expiring-soon-token",
        refreshToken: "proactive-refresh-token",
        expiresAt: Date.now() + 30_000, // inside 60s refresh skew -> triggers proactive refresh
      },
      apns: { teamId: "TEAMCAS123" },
      apple: {
        issuerId: "11111111-2222-3333-4444-555555555555",
        keyId: "ASCKEY5555",
        privatePem,
      },
    });

    let projectId = "";
    let proactiveRefreshed = false;

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const auth = new Headers(init?.headers).get("authorization") ?? "";

      if (url === "https://oauth2.googleapis.com/token" && method === "POST") {
        proactiveRefreshed = true;
        return jsonResponse({ access_token: "fresh-proactive-token", expires_in: 3600 });
      }
      if (url === "https://cloudresourcemanager.googleapis.com/v3/projects" && method === "POST") {
        expect(auth).toBe("Bearer fresh-proactive-token");
        projectId = (JSON.parse(String(init?.body)) as { projectId: string }).projectId;
        return jsonResponse({ name: "operations/cp.1", done: true, response: { projectId } });
      }
      if (url.includes("serviceusage.googleapis.com")) {
        return jsonResponse({ name: "operations/su.1", done: true, response: {} });
      }
      if (url.endsWith(":addFirebase")) {
        return jsonResponse({ name: "operations/fb.1", done: true, response: { projectNumber: "222333444" } });
      }
      if (url.endsWith("/androidApps") && method === "POST") {
        return jsonResponse({ name: "operations/aa.1", done: true, response: { appId: "1:222333444:android:fedcba" } });
      }
      if (url.endsWith("/config")) {
        return jsonResponse({ configFileContents: btoa(JSON.stringify({ project_number: "222333444" })) });
      }
      if (url.includes("/v1/bundleIds?") && method === "GET") return jsonResponse({ data: [] });
      if (url.endsWith("/v1/bundleIds") && method === "POST") {
        return jsonResponse(
          { errors: [{ status: "409", detail: "Bundle ID already belongs to another team." }] },
          409,
        );
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    const res = await authed.action(api.connections.index.provisionPush, { appId });
    expect(proactiveRefreshed).toBe(true);
    expect(res.ok).toBe(false);
    expect(res.androidPush.status).toBe("ready");
    expect(res.androidPush.config?.projectId).toBe(projectId);
    expect(res.applePush.status).toBe("error");
    expect(res.applePush.error?.code).toBe("apple_push_bundle_id_taken");

    // Verify androidPush is saved and survives clearing another slot via patchApp
    await t.mutation(internal.connections.internal.patchApp, {
      userId,
      appId,
      appleAuth: null,
    });
    const appConn = await t.run((ctx) =>
      ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    );
    expect(appConn?.androidPush?.projectId).toBe(projectId);

    // Verify updateGoogleCloudTokens CAS rejects stale expectedAccessToken without overwriting
    const staleCas = await t.mutation(internal.connections.internal.updateGoogleCloudTokens, {
      userId,
      subject: "gc-sub-123",
      expectedAccessToken: "wrong-stale-sealed-token",
      accessToken: "should-not-overwrite",
    });
    expect(staleCas).toBe(false);
    const conn = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(
      await unsealSecret(userId, googleCloudScope("gc-sub-123"), conn!.googleCloud!.accessToken),
    ).toBe("fresh-proactive-token");
  });

  test("transient network/5xx errors map to retryable transient codes on both platforms", async () => {
    const t = setupTest();
    const { privatePem } = await generateEcP256KeyPair();
    const { appId, authed } = await seedAppAndAccount(t, {
      platforms: ["android", "ios"],
      googleCloud: { accessToken: "gc-token", expiresAt: Date.now() + 3600_000 },
      apns: { teamId: "TEAMRETRY1" },
      apple: {
        issuerId: "11111111-2222-3333-4444-555555555555",
        keyId: "ASCKEY7777",
        privatePem,
      },
    });

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("googleapis.com")) {
        return jsonResponse({ error: { code: 503, status: "UNAVAILABLE", message: "Service unavailable" } }, 503);
      }
      return jsonResponse({ errors: [{ status: "429", detail: "Rate limit exceeded" }] }, 429);
    }) as typeof fetch;

    const res = await authed.action(api.connections.index.provisionPush, { appId });
    expect(res.ok).toBe(false);
    expect(res.androidPush.error?.code).toBe("android_push_transient");
    expect(res.androidPush.error?.retryable).toBe(true);
    expect(res.applePush.error?.code).toBe("apple_push_transient");
    expect(res.applePush.error?.retryable).toBe(true);
  });
});

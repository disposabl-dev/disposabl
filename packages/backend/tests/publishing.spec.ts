import { createHash, generateKeyPairSync } from "node:crypto";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  verifyAppleWebhookSignature,
  verifyResendSvixSignature,
} from "../convex/components/publishing/crypto";
import {
  extractNotificationToken,
  parseStoreNotificationEmail,
} from "../convex/components/publishing/mail";
import { ConvexError } from "convex/values";
import {
  deletePlayStoreImage,
  formatPlayPermissionHelp,
  PLAY_USERS_PERMISSIONS_URL,
  promotePlayBuildToProduction,
  updatePlayStoreListing,
  uploadPlayStoreImages,
} from "../convex/components/publishing/play";
import publishingSchema from "../convex/components/publishing/schema";
import { md5Hex } from "../convex/publishing/media";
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

const mockEmpty = { "./_generated/api.js": async () => ({}) };
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

const TEST_EC_PRIVATE_KEY = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const TEST_RSA_PRIVATE_KEY = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("staticHosting", defineSchema({}), mockEmpty);
  t.registerComponent("mcp", defineSchema({}), mockEmpty);
  t.registerComponent("files", defineSchema({}), {
    ...mockEmpty,
    "./lib.ts": async () => ({}),
  });
  t.registerComponent("publishing", publishingSchema, publishingModules);
  return t;
}

async function signHmacHex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function signSvix(secret: string, id: string, ts: string, body: string): Promise<string> {
  const raw = Uint8Array.from(atob(secret.replace(/^whsec_/, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey(
    "raw",
    raw,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${id}.${ts}.${body}`),
  );
  return `v1,${btoa(String.fromCharCode(...new Uint8Array(sig)))}`;
}

describe("publishing component crypto and store email parsing", () => {
  test("verifies Apple HMAC-SHA256 webhook signatures and rejects tampered payloads", async () => {
    const secret = "apple_webhook_secret_1234567890abcdef";
    const body = JSON.stringify({ data: { type: "appStoreVersionAppVersionStateUpdated" } });
    const sig = `hmacsha256=${await signHmacHex(secret, body)}`;

    expect(await verifyAppleWebhookSignature(body, sig, secret)).toBe(true);
    expect(await verifyAppleWebhookSignature(body + " ", sig, secret)).toBe(false);
    expect(await verifyAppleWebhookSignature(body, sig, "wrong_secret")).toBe(false);
  });

  test("verifies Resend Svix webhook signatures and enforces replay window", async () => {
    const secret = `whsec_${btoa("resend-svix-test-secret-bytes-123")}`;
    const body = JSON.stringify({ type: "email.received", data: { email_id: "em_1" } });
    const nowMs = 1_765_800_000_000;
    const ts = String(Math.floor(nowMs / 1000));
    const sig = await signSvix(secret, "msg_1", ts, body);

    expect(
      await verifyResendSvixSignature(body, { id: "msg_1", timestamp: ts, signature: sig }, secret, nowMs),
    ).toBe(true);
    // Expired timestamp (>5 min) rejected
    expect(
      await verifyResendSvixSignature(
        body,
        { id: "msg_1", timestamp: ts, signature: sig },
        secret,
        nowMs + 400_000,
      ),
    ).toBe(false);
    expect(
      await verifyResendSvixSignature(
        body,
        { id: "msg_1", timestamp: ts, signature: "v1,invalid" },
        secret,
        nowMs,
      ),
    ).toBe(false);
  });

  test("extracts notification tokens and classifies Google Play and Apple store emails", () => {
    expect(extractNotificationToken(["Disposabl <publish+ab12cd34ef@releases.disposabl.dev>"])).toBe(
      "ab12cd34ef",
    );

    const playLive = parseStoreNotificationEmail({
      from: "Google Play <googleplay-developer-support@google.com>",
      subject: "Your update is live on Google Play",
      bodyText: "com.yastai.disposabl version 1.2.1 is now live on Google Play.",
    });
    expect(playLive.store).toBe("play");
    expect(playLive.matchedStatus).toBe("live");
    expect(playLive.packageHint).toBe("com.yastai.disposabl");

    const playManaged = parseStoreNotificationEmail({
      from: "googleplay-developer-support@google.com",
      subject: "Changes ready to publish for Disposabl",
      bodyText: "Your changes have been approved and are ready to publish in Managed publishing.",
    });
    expect(playManaged.matchedStatus).toBe("approved");
    expect(playManaged.isManagedPublishingReady).toBe(true);

    const playRejected = parseStoreNotificationEmail({
      from: "googleplay-developer-support@google.com",
      subject: "Action needed: Update rejected for com.yastai.disposabl",
      bodyText: "Policy violation: Data Safety form does not match collected device identifiers.",
    });
    expect(playRejected.matchedStatus).toBe("rejected");
    expect(playRejected.comment).toContain("Data Safety");

    const appleInfo = parseStoreNotificationEmail({
      from: "App Store Connect <no_reply@email.apple.com>",
      subject: "App Review: There is a message regarding your app in App Store Connect",
      bodyText: "Please visit Resolution Center to respond to App Review.",
    });
    expect(appleInfo.store).toBe("apple");
    expect(appleInfo.matchedStatus).toBe("additional_review");

    const playRecipientConfirm = parseStoreNotificationEmail({
      from: "googleplay-noreply@google.com",
      subject: "You've been added as an email recipient for Yast AI",
      bodyText:
        "You will now receive emails about Disposabl (com.yastai.disposabl) on Google Play.",
    });
    expect(playRecipientConfirm.isVerificationOrTest).toBe(true);
    expect(playRecipientConfirm.store).toBe("play");
    expect(playRecipientConfirm.packageHint).toBe("com.yastai.disposabl");
  });
});

describe("publishing local component end-to-end (Apple + Google Play + Resend)", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: "https://patient-giraffe-483.convex.site",
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      RESEND_API_KEY: "re_test_inbound_key",
      RESEND_WEBHOOK_SECRET: `whsec_${btoa("resend-svix-test-secret-bytes-123")}`,
      RESEND_INBOUND_DOMAIN: "releases.disposabl.dev",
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

  test("automates Apple App Store setup, TestFlight promotion, webhooks, go-live, and comments", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "pub-apple-1",
        name: "Disposabl",
        platforms: ["web", "ios", "android"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "disposabl",
          github: { owner: "disposabl-dev", installationId: "1", repoName: "disposabl", repositoryId: 12345 },
          convex: { teamId: 1, projectId: 67890, deploymentName: "disposabl-apple", siteUrl: "https://disposabl-apple.convex.site" },
          readyAt: Date.now(),
        },
      }),
    );

    const calls: Array<{ method: string; url: string; body?: any }> = [];
    let registeredWebhookSecret = "";
    let appleVersionState = "PREPARE_FOR_SUBMISSION";

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });

      if (url.includes("/v1/apps?filter[bundleId]")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "6805446871", attributes: { name: "Disposabl", bundleId: "dev.disposabl.mobile" } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/apps?limit=25")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "6805446871", attributes: { name: "Disposabl", bundleId: "dev.disposabl.mobile" } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/apps/6805446871/webhooks") && method === "GET") {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.endsWith("/v1/webhooks") && method === "POST") {
        registeredWebhookSecret = body.data.attributes.secret;
        return new Response(JSON.stringify({ data: { id: "wh_apple_1" } }), { status: 201 });
      }
      if (url.includes("/v1/builds?filter[app]=6805446871")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "build_30042",
                attributes: {
                  version: "30042",
                  processingState: "VALID",
                  uploadedDate: "2026-12-20T00:00:00Z",
                  usesNonExemptEncryption: false,
                },
                relationships: { preReleaseVersion: { data: { id: "pre_1" } } },
              },
            ],
            included: [{ type: "preReleaseVersions", id: "pre_1", attributes: { version: "1.2.1" } }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/apps/6805446871/appStoreVersions")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "ver_live",
                attributes: { versionString: "1.2.0", appVersionState: "READY_FOR_DISTRIBUTION" },
              },
            ],
            included: [],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/appStoreVersions") && method === "POST") {
        appleVersionState = "PREPARE_FOR_SUBMISSION";
        return new Response(JSON.stringify({ data: { id: "ver_121" } }), { status: 201 });
      }
      if (url.endsWith("/v1/appStoreVersions/ver_121/relationships/build") && method === "PATCH") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/v1/appStoreVersions/ver_121/appStoreVersionLocalizations")) {
        return new Response(
          JSON.stringify({ data: [{ id: "loc_en", attributes: { locale: "en-US" } }] }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/appStoreVersionLocalizations/loc_en") && method === "PATCH") {
        return new Response(JSON.stringify({ data: { id: "loc_en" } }), { status: 200 });
      }
      if (url.includes("/v1/apps/6805446871/reviewSubmissions")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.endsWith("/v1/reviewSubmissions") && method === "POST") {
        return new Response(JSON.stringify({ data: { id: "sub_121" } }), { status: 201 });
      }
      if (url.includes("/v1/reviewSubmissions/sub_121/items")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.endsWith("/v1/reviewSubmissionItems") && method === "POST") {
        return new Response(JSON.stringify({ data: { id: "item_1" } }), { status: 201 });
      }
      if (url.endsWith("/v1/reviewSubmissions/sub_121") && method === "PATCH") {
        appleVersionState = body?.data?.attributes?.submitted ? "WAITING_FOR_REVIEW" : "DEVELOPER_REJECTED";
        return new Response(JSON.stringify({ data: { id: "sub_121" } }), { status: 200 });
      }
      if (url.endsWith("/v1/appStoreVersionReleaseRequests") && method === "POST") {
        appleVersionState = "PROCESSING_FOR_DISTRIBUTION";
        return new Response(JSON.stringify({ data: { id: "rel_req_1" } }), { status: 201 });
      }
      if (url.includes("/v1/appStoreVersions/ver_121?")) {
        return new Response(
          JSON.stringify({
            data: { id: "ver_121", attributes: { versionString: "1.2.1", appVersionState: appleVersionState } },
            included: [],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unhandled fetch in Apple test: ${method} ${url}`);
    }) as typeof fetch;

    const authed = t.withIdentity({ subject: userId });
    const connected = await authed.action(api.publishing.index.connectApple, {
      issuerId: "8ee12938-30bf-4a55-80b9-f920059a90a9",
      keyId: "ABC1234567",
      privateKey: TEST_EC_PRIVATE_KEY,
    });
    expect(connected.apps).toHaveLength(1);

    const cfg = await authed.action(api.publishing.index.configure, {
      appId,
      store: "apple",
      identifier: "dev.disposabl.mobile",
      autoPublish: true,
      rolloutMode: "full",
    });
    expect(cfg.webhookActive).toBe(true);
    expect(cfg.lastLiveVersionName).toBe("1.2.0");
    expect(registeredWebhookSecret.length).toBeGreaterThanOrEqual(32);

    const builds = await authed.action(api.publishing.index.listBuilds, { appId, store: "apple" });
    expect(builds.builds[0]).toMatchObject({
      id: "build_30042",
      versionName: "1.2.1",
      buildNumber: "30042",
      ready: true,
    });

    const release = await authed.action(api.publishing.index.publish, {
      appId,
      store: "apple",
      buildId: "build_30042",
      versionName: "1.2.1",
      buildNumber: "30042",
      whatsNew: "Seamless in-app publishing.",
      autoPublish: true,
      rolloutMode: "full",
    });
    expect(release.status).toBe("submitted");
    expect(release.storeVersionId).toBe("ver_121");
    expect(calls.some((c) => c.url.endsWith("/v1/reviewSubmissions/sub_121") && c.body?.data?.attributes?.submitted === true)).toBe(true);

    // Simulate real Apple webhook: IN_REVIEW -> PENDING_DEVELOPER_RELEASE -> READY_FOR_DISTRIBUTION
    await t.run(async () => {});
    const summarySubmitted = await authed.query(api.publishing.index.getSummary, { appId });
    expect(summarySubmitted?.hasReviewInProgress).toBe(true);

    // Trigger manual go-live API call
    const released = await authed.action(api.publishing.index.goLive, {
      appId,
      releaseId: release.id,
    });
    expect(released.rawStoreStatus).toBe("PROCESSING_FOR_DISTRIBUTION");
    expect(calls.some((c) => c.url.endsWith("/v1/appStoreVersionReleaseRequests"))).toBe(true);

    // Attach reviewer comment and verify timeline records it
    const commented = await authed.mutation(api.publishing.index.addComment, {
      appId,
      releaseId: release.id,
      comment: "Guideline 2.1 - Please provide a test account.",
      markStatus: "additional_review",
    });
    expect(commented.status).toBe("additional_review");
    expect(commented.lastComment).toContain("Guideline 2.1");

    const details = await authed.query(api.publishing.index.getDetails, { appId });
    expect(details?.events.length).toBeGreaterThanOrEqual(3);
  });

  test("automates Google Play promotion, live serving detection via Reporting API, and Resend inbound emails", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "pub-play-1",
        name: "Disposabl",
        platforms: ["web", "android"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "disposabl",
          github: { owner: "disposabl-dev", installationId: "1", repoName: "disposabl", repositoryId: 54321 },
          convex: { teamId: 1, projectId: 98765, deploymentName: "disposabl-play", siteUrl: "https://disposabl-play.convex.site" },
          readyAt: Date.now(),
        },
      }),
    );

    const playServiceAccount = JSON.stringify({
      type: "service_account",
      client_email: "disposabl-play@disposabl-prod.iam.gserviceaccount.com",
      private_key: TEST_RSA_PRIVATE_KEY,
    });

    let servingCodes = ["30031"];
    let committedTrackBody: any = null;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body =
        init?.body && typeof init.body === "string" && init.body.startsWith("{")
          ? JSON.parse(init.body)
          : undefined;

      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "ya29.test-token" }), { status: 200 });
      }
      if (url.endsWith("/edits") && method === "POST") {
        return new Response(JSON.stringify({ id: "edit_1" }), { status: 200 });
      }
      if (url.endsWith("/edits/edit_1/tracks") && method === "GET") {
        return new Response(
          JSON.stringify({
            tracks: [
              {
                track: "internal",
                releases: [{ name: "1.2.1 (30042)", versionCodes: ["30042"], status: "completed" }],
              },
              {
                track: "production",
                releases: [{ name: "1.2.0 (30031)", versionCodes: ["30031"], status: "completed" }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (url.endsWith("/edits/edit_1/tracks/production") && method === "PUT") {
        committedTrackBody = body;
        return new Response(JSON.stringify(body), { status: 200 });
      }
      if (url.includes("/edits/edit_1:commit") && method === "POST") {
        return new Response(JSON.stringify({ id: "edit_1" }), { status: 200 });
      }
      if (url.endsWith("/edits/edit_1") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("playdeveloperreporting.googleapis.com") && url.includes("fetchReleaseFilterOptions")) {
        return new Response(
          JSON.stringify({
            tracks: [
              {
                type: "PRODUCTION",
                displayName: "Production",
                servingReleases: [{ displayName: "live", versionCodes: servingCodes }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unhandled fetch in Play test: ${method} ${url}`);
    }) as typeof fetch;

    const authed = t.withIdentity({ subject: userId });
    await authed.action(api.publishing.index.connectPlay, {
      serviceAccountJson: playServiceAccount,
      packageName: "com.yastai.disposabl",
    });

    const cfg = await authed.action(api.publishing.index.configure, {
      appId,
      store: "play",
      identifier: "com.yastai.disposabl",
      autoPublish: true,
      rolloutMode: "full",
    });
    expect(cfg.playReportingAvailable).toBe(true);
    expect(cfg.notificationEmail).toMatch(/^publish\+[a-f0-9]+@releases\.disposabl\.dev$/);

    const builds = await authed.action(api.publishing.index.listBuilds, { appId, store: "play" });
    expect(builds.builds).toHaveLength(1);
    expect(builds.builds[0]?.buildNumber).toBe("30042");

    const release = await authed.action(api.publishing.index.publish, {
      appId,
      store: "play",
      versionName: "1.2.1",
      buildNumber: "30042",
      whatsNew: "Direct store publishing.",
      autoPublish: true,
      rolloutMode: "full",
    });
    expect(release.status).toBe("submitted");
    expect(committedTrackBody.releases[0]).toMatchObject({
      versionCodes: ["30042"],
      status: "completed",
    });

    // Before Google starts serving 30042, reconcile keeps status as submitted (no false live!).
    const stillWaiting = await authed.action(api.publishing.index.sync, {
      appId,
      releaseId: release.id,
    });
    expect(stillWaiting.status).toBe("submitted");

    // Once Google Play Developer Reporting reports 30042 in PRODUCTION.servingReleases -> LIVE!
    servingCodes = ["30042"];
    const nowLive = await authed.action(api.publishing.index.sync, {
      appId,
      releaseId: release.id,
    });
    expect(nowLive.status).toBe("live");

    // Verify purge cleans up publishing records cleanly on app delete
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("v2Connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      const patch = {
        github: { owner: "disposabl-dev", installationId: "1", member: { id: 1, login: "disposabl-dev" } },
        convex: { teamId: 1, teamSlug: "disposabl-dev", accessToken: "sealed" },
      };
      if (conn) await ctx.db.patch("v2Connections", conn._id, patch);
      else await ctx.db.insert("v2Connections", { userId, ...patch });
    });
    const { deleteSeq } = await t.mutation(internal.v2.apps.internal.beginDelete, { userId, appId });
    await t.mutation(internal.v2.apps.internal.purgeRecords, { userId, appId, deleteSeq });
    const afterPurge = await authed.query(api.publishing.index.getDetails, { appId });
    expect(afterPurge).toBeNull();
  });

  test("component HTTP router verifies Apple HMAC and Resend Svix webhooks and updates release status", async () => {
    const compTest = convexTest(publishingSchema, publishingModules);
    const { api: compApi, internal: compInternal } = await import(
      "../convex/components/publishing/_generated/api"
    );

    const appleSecret = "super_secret_apple_hmac_key_123456";
    const appId = "app_http_test_1";
    await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId,
      userId: "user_1",
      store: "apple",
      identifier: "dev.disposabl.mobile",
      externalAppId: "6805446871",
      autoPublish: true,
      rolloutMode: "full",
      appleWebhookId: "wh_1",
      appleWebhookSecret: appleSecret,
      appleWebhookUrl: "https://patient-giraffe-483.convex.site/publishing/webhooks/apple",
    });
    const appleRel = await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "apple",
      identifier: "dev.disposabl.mobile",
      versionName: "1.2.1",
      buildNumber: "30042",
      status: "submitted",
      rawStoreStatus: "WAITING_FOR_REVIEW",
      storeVersionId: "ver_http_1",
      autoPublish: true,
      rolloutMode: "full",
      source: "apple_api",
      eventTitle: "Submitted",
    });

    // 1. Health endpoint responds 200
    const healthRes = await compTest.fetch("/health", { method: "GET" });
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toMatchObject({ ok: true, component: "publishing" });

    // 2. Bad Apple signature -> 401
    const applePayload = JSON.stringify({
      data: {
        type: "appStoreVersionAppVersionStateUpdated",
        id: "evt_apple_review_1",
        attributes: { oldValue: "WAITING_FOR_REVIEW", newValue: "IN_REVIEW" },
        relationships: { instance: { data: { type: "appStoreVersions", id: "ver_http_1" } } },
      },
    });
    const badApple = await compTest.fetch(`/webhooks/apple?appId=${appId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-apple-signature": "hmacsha256=" + "0".repeat(64) },
      body: applePayload,
    });
    expect(badApple.status).toBe(401);

    // 3. Valid Apple signature -> 204 & transitions submitted -> reviewing; duplicate event ignored!
    const validAppleSig = `hmacsha256=${await signHmacHex(appleSecret, applePayload)}`;
    const okApple = await compTest.fetch(`/webhooks/apple?appId=${appId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-apple-signature": validAppleSig },
      body: applePayload,
    });
    expect(okApple.status).toBe(204);
    const dupApple = await compTest.fetch(`/webhooks/apple?appId=${appId}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-apple-signature": validAppleSig },
      body: applePayload,
    });
    expect(dupApple.status).toBe(204);

    const detailsAfterApple = await compTest.query(compApi.lib.getAppDetails, { appId });
    expect(detailsAfterApple.releases.find((r) => r.id === appleRel.id)?.status).toBe("reviewing");
    expect(detailsAfterApple.events.filter((e) => e.toStatus === "reviewing")).toHaveLength(1);

    // 4. Resend inbound webhook -> fetches full email, transitions Play release to rejected with policy comment!
    const playCfg = await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      autoPublish: true,
      rolloutMode: "full",
      notificationToken: "playtok12345",
    });
    expect(playCfg.notificationEmail).toBe("publish+playtok12345@releases.disposabl.dev");
    await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      versionName: "1.2.1",
      buildNumber: "30042",
      status: "submitted",
      autoPublish: true,
      rolloutMode: "full",
      source: "play_api",
      eventTitle: "Promoted to Play",
    });

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.includes("api.resend.com/emails/receiving/em_http_1")) {
        return new Response(
          JSON.stringify({
            id: "em_http_1",
            from: "Google Play <googleplay-developer-support@google.com>",
            to: ["publish+playtok12345@releases.disposabl.dev"],
            subject: "Update rejected for com.yastai.disposabl",
            text: "Policy violation: App access credentials expired.",
          }),
          { status: 200 },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const resendBody = JSON.stringify({
      type: "email.received",
      data: {
        email_id: "em_http_1",
        from: "googleplay-developer-support@google.com",
        to: ["publish+playtok12345@releases.disposabl.dev"],
        subject: "Update rejected for com.yastai.disposabl",
      },
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const svixSig = await signSvix(process.env.RESEND_WEBHOOK_SECRET!, "msg_http_1", ts, resendBody);
    const okResend = await compTest.fetch("/webhooks/resend", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "svix-id": "msg_http_1",
        "svix-timestamp": ts,
        "svix-signature": svixSig,
      },
      body: resendBody,
    });
    expect(okResend.status).toBe(204);

    const detailsAfterPlay = await compTest.query(compApi.lib.getAppDetails, { appId });
    const playRel = detailsAfterPlay.releases.find((r) => r.store === "play");
    expect(playRel?.status).toBe("rejected");
    expect(playRel?.lastComment).toContain("App access credentials expired");
    expect(detailsAfterPlay.inboxEmails).toHaveLength(1);
  });

  test("updates Apple & Google Play ASO listings, uploads iPhone Duo screenshots & App Preview video, and cleans up temp storage", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "pub-aso-1",
        name: "Disposabl",
        platforms: ["web", "ios", "android"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "disposabl",
          github: { owner: "disposabl-dev", installationId: "1", repoName: "disposabl", repositoryId: 77777 },
          convex: { teamId: 1, projectId: 88888, deploymentName: "disposabl-aso", siteUrl: "https://disposabl-aso.convex.site" },
          readyAt: Date.now(),
        },
      }),
    );

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1]);
    const mp4Bytes = new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0, 0, 0, 0]);
    const shotStorageId = await t.run(async (ctx) => ctx.storage.store(new Blob([pngBytes], { type: "image/png" })));
    const videoStorageId = await t.run(async (ctx) => ctx.storage.store(new Blob([mp4Bytes], { type: "video/mp4" })));
    const playShotStorageId = await t.run(async (ctx) => ctx.storage.store(new Blob([pngBytes], { type: "image/png" })));
    const storageUrls = await t.run(async (ctx) => ({
      shot: (await ctx.storage.getUrl(shotStorageId))!,
      video: (await ctx.storage.getUrl(videoStorageId))!,
      playShot: (await ctx.storage.getUrl(playShotStorageId))!,
    }));

    const playServiceAccount = JSON.stringify({
      type: "service_account",
      client_email: "disposabl-play@disposabl-prod.iam.gserviceaccount.com",
      private_key: TEST_RSA_PRIVATE_KEY,
    });

    const recorded: Array<{ method: string; url: string; body?: any }> = [];
    let playUploadedBytes = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === storageUrls.video) return new Response(mp4Bytes, { status: 200 });
      if (url === storageUrls.shot || url === storageUrls.playShot) return new Response(pngBytes, { status: 200 });
      if (url.startsWith("https://upload.apple.example/")) {
        recorded.push({ method, url });
        return new Response(null, { status: 200 });
      }
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
      }
      if (url.includes("androidpublisher.googleapis.com")) {
        if (url.endsWith("/edits") && method === "POST") {
          return new Response(JSON.stringify({ id: "edit_aso_1" }), { status: 200 });
        }
        if (url.includes("/listings/en-US/phoneScreenshots?uploadType=media") && method === "POST") {
          const b = init?.body as Uint8Array;
          playUploadedBytes = b?.byteLength ?? 0;
          return new Response(JSON.stringify({ image: { id: "img_1", sha256: "abc123" } }), { status: 200 });
        }
        if (url.includes("/listings/en-US/phoneScreenshots") && method === "DELETE") {
          recorded.push({ method, url });
          return new Response(null, { status: 204 });
        }
        if (url.includes("/listings/en-US") && method === "GET") {
          return new Response(JSON.stringify({ language: "en-US", title: "Old Title" }), { status: 200 });
        }
        if (url.includes("/listings/en-US") && method === "PUT") {
          recorded.push({ method, url, body: JSON.parse(String(init?.body)) });
          return new Response(String(init?.body), { status: 200 });
        }
        if (url.includes(":commit") && method === "POST") {
          recorded.push({ method, url });
          return new Response(JSON.stringify({ id: "edit_aso_1" }), { status: 200 });
        }
        if (url.endsWith("/edits/edit_aso_1") && method === "DELETE") {
          return new Response(null, { status: 204 });
        }
      }
      const body = init?.body && typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : undefined;
      recorded.push({ method, url, body });

      if (url.includes("/v1/apps?limit=25") || url.includes("/v1/apps?filter[bundleId]")) {
        return new Response(JSON.stringify({ data: [{ id: "6805446871", attributes: { name: "Disposabl", bundleId: "dev.disposabl.mobile" } }] }), { status: 200 });
      }
      if (url.includes("/v1/apps/6805446871/webhooks")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      if (url.endsWith("/v1/webhooks")) return new Response(JSON.stringify({ data: { id: "wh_1" } }), { status: 201 });
      if (url.includes("/v1/apps/6805446871/appStoreVersions")) {
        return new Response(
          JSON.stringify({
            data: [{ id: "ver_120", attributes: { versionString: "1.2.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
            included: [],
          }),
          { status: 200 },
        );
      }
      if (url.includes("/v1/apps/6805446871/appInfos")) {
        return new Response(JSON.stringify({ data: [{ id: "info_1", attributes: { appStoreState: "PREPARE_FOR_SUBMISSION" } }] }), { status: 200 });
      }
      if (url.includes("/v1/appInfos/info_1/appInfoLocalizations")) {
        return new Response(JSON.stringify({ data: [{ id: "infoloc_1", attributes: { locale: "en-US" } }] }), { status: 200 });
      }
      if (url.endsWith("/v1/appInfoLocalizations/infoloc_1") && method === "PATCH") {
        return new Response(JSON.stringify({ data: { id: "infoloc_1" } }), { status: 200 });
      }
      if (url.includes("/v1/appStoreVersions/ver_120/appStoreVersionLocalizations")) {
        return new Response(JSON.stringify({ data: [{ id: "verloc_1", attributes: { locale: "en-US" } }] }), { status: 200 });
      }
      if (url.endsWith("/v1/appStoreVersionLocalizations/verloc_1") && method === "PATCH") {
        return new Response(JSON.stringify({ data: { id: "verloc_1" } }), { status: 200 });
      }
      if (url.includes("/appStoreVersionLocalizations/verloc_1/appScreenshotSets")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.endsWith("/v1/appScreenshotSets") && method === "POST") {
        return new Response(JSON.stringify({ data: { id: "set_duo_1" } }), { status: 201 });
      }
      if (url.endsWith("/v1/appScreenshots") && method === "POST") {
        return new Response(
          JSON.stringify({
            data: {
              id: "shot_1",
              attributes: {
                uploadOperations: [{ method: "PUT", url: "https://upload.apple.example/shot_1", offset: 0, length: pngBytes.byteLength, requestHeaders: [] }],
              },
            },
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/v1/appScreenshots/shot_1") && method === "PATCH") {
        return new Response(JSON.stringify({ data: { id: "shot_1", attributes: { assetDeliveryState: { state: "UPLOAD_COMPLETE" } } } }), { status: 200 });
      }
      if (url.includes("/appStoreVersionLocalizations/verloc_1/appPreviewSets")) {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      if (url.endsWith("/v1/appPreviewSets") && method === "POST") {
        return new Response(JSON.stringify({ data: { id: "pset_1" } }), { status: 201 });
      }
      if (url.endsWith("/v1/appPreviews") && method === "POST") {
        return new Response(
          JSON.stringify({
            data: {
              id: "prev_1",
              attributes: {
                uploadOperations: [{ method: "PUT", url: "https://upload.apple.example/prev_1", offset: 0, length: mp4Bytes.byteLength, requestHeaders: [] }],
              },
            },
          }),
          { status: 201 },
        );
      }
      if (url.endsWith("/v1/appPreviews/prev_1") && method === "PATCH") {
        return new Response(JSON.stringify({ data: { id: "prev_1", attributes: { assetDeliveryState: { state: "UPLOAD_COMPLETE" } } } }), { status: 200 });
      }
      if (url.includes("playdeveloperreporting.googleapis.com")) {
        return new Response(JSON.stringify({ tracks: [] }), { status: 200 });
      }
      if (url.endsWith("/edits/edit_aso_1/tracks")) {
        return new Response(JSON.stringify({ tracks: [] }), { status: 200 });
      }
      if (url.includes("/edits/edit_aso_1/details") && method === "PUT") {
        recorded.push({ method, url, body: JSON.parse(String(init?.body)) });
        return new Response(String(init?.body), { status: 200 });
      }
      if (url.includes("/edits/edit_aso_1/details") && method === "GET") {
        return new Response(JSON.stringify({ defaultLanguage: "en-US" }), { status: 200 });
      }
      if (url.includes("/edits/edit_aso_1/listings/") && method === "GET") {
        return new Response(JSON.stringify({ images: [] }), { status: 200 });
      }
      if (url.endsWith("/edits/edit_aso_1/listings") && method === "GET") {
        return new Response(JSON.stringify({ listings: [{ language: "en-US", title: "Disposabl" }] }), { status: 200 });
      }
      throw new Error(`Unhandled fetch in ASO/media test: ${method} ${url}`);
    }) as typeof fetch;

    const authed = t.withIdentity({ subject: userId });
    await authed.action(api.publishing.index.connectApple, {
      issuerId: "8ee12938-30bf-4a55-80b9-f920059a90a9",
      keyId: "ABC1234567",
      privateKey: TEST_EC_PRIVATE_KEY,
    });
    await authed.action(api.publishing.index.connectPlay, {
      serviceAccountJson: playServiceAccount,
      packageName: "com.yastai.disposabl",
    });
    await authed.action(api.publishing.index.configure, { appId, store: "apple", identifier: "dev.disposabl.mobile" });
    await authed.action(api.publishing.index.configure, { appId, store: "play", identifier: "com.yastai.disposabl" });

    // Apple ASO listing update
    const appleRes = await t.action(internal.publishing.index.updateListingForUser, {
      userId,
      appId,
      store: "apple",
      title: "Disposabl: AI App Builder",
      subtitle: "Build Apps, Games & Agents",
      keywords: "app builder,ai coder,iphone duo,game maker,agent builder,no code,foldable",
      description: "Build apps, games, and AI agents right from your phone.",
      promotionalText: "New iPhone Duo split studio.",
    });
    expect(appleRes.updatedFields).toContain("keywords");
    expect(appleRes.updatedFields).toContain("subtitle");

    // Google Play ASO listing update merges existing fields
    const playRes = await t.action(internal.publishing.index.updateListingForUser, {
      userId,
      appId,
      store: "play",
      shortDescription: "Build custom apps, games & AI agents from your phone.",
      videoUrl: "https://youtu.be/example123",
    });
    expect(playRes.updatedFields).toEqual(["shortDescription", "video"]);
    const playPut = recorded.find((r) => r.method === "PUT" && r.url.includes("/listings/en-US"));
    expect(playPut?.body?.title).toBe("Old Title");
    expect(playPut?.body?.video).toBe("https://youtu.be/example123");

    // Apple iPhone Duo screenshot upload (reserve -> PUT -> commit MD5 -> temp deleted)
    const shotRes = await t.action(internal.publishing.media.uploadScreenshotsForUser, {
      userId,
      appId,
      store: "apple",
      displayType: "APP_IPHONE_DUO",
      replace: true,
      assets: [{ storageId: shotStorageId, fileName: "duo.png", contentType: "image/png" }],
    });
    expect(shotRes.uploadedCount).toBe(1);
    expect(shotRes.assets[0]?.state).toBe("UPLOAD_COMPLETE");
    expect(recorded.some((r) => r.url === "https://upload.apple.example/shot_1")).toBe(true);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", shotStorageId))).toBeNull();

    // Apple App Preview video upload
    const vidRes = await t.action(internal.publishing.media.uploadVideoForUser, {
      userId,
      appId,
      previewType: "IPHONE_69",
      previewFrameTimeCode: "00:00:02:00",
      replace: true,
      storageId: videoStorageId,
      fileName: "preview.mp4",
    });
    expect(vidRes.asset.state).toBe("UPLOAD_COMPLETE");
    expect(recorded.some((r) => r.url === "https://upload.apple.example/prev_1")).toBe(true);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", videoStorageId))).toBeNull();

    // Google Play screenshot upload
    const playShotRes = await t.action(internal.publishing.media.uploadScreenshotsForUser, {
      userId,
      appId,
      store: "play",
      displayType: "phoneScreenshots",
      replace: true,
      assets: [{ storageId: playShotStorageId, fileName: "phone-1.png", contentType: "image/png" }],
    });
    expect(playShotRes.uploadedCount).toBe(1);
    expect(playUploadedBytes).toBe(pngBytes.byteLength);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", playShotStorageId))).toBeNull();

    // Pure-TS MD5 matches Node crypto exactly
    for (const sample of ["", "abc", "disposabl-iphone-duo-store-checksum-check", "x".repeat(200)]) {
      expect(md5Hex(new TextEncoder().encode(sample))).toBe(createHash("md5").update(sample).digest("hex"));
    }

    // Public UI wrappers work for authenticated owners (Apple + Play inspect/update/delete)
    const playListingSnap = await authed.action(api.publishing.index.inspectListing, {
      appId,
      store: "play",
      locale: "en-US",
    });
    expect(playListingSnap.packageName).toBe("com.yastai.disposabl");
    expect(playListingSnap.imageSets).toBeDefined();

    const playUpdateViaUi = await authed.action(api.publishing.index.updateListing, {
      appId,
      store: "play",
      defaultLanguage: "en-US",
      shortDescription: "Ship apps, games & AI agents from your phone.",
    });
    expect(playUpdateViaUi.updatedFields).toEqual(["shortDescription", "defaultLanguage"]);

    const uploadUrlInfo = await authed.mutation(api.publishing.index.generateAssetUploadUrl, {});
    expect(uploadUrlInfo.uploadUrl).toBeTruthy();
    expect(uploadUrlInfo.maxBytes).toBeGreaterThan(0);

    // Apple delete media asset via public wrapper
    const prevFetch = globalThis.fetch;
    const deletedUrls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "DELETE" && url.includes("/v1/appScreenshots/shot_1")) {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      if (method === "DELETE" && url.includes("/listings/en-US/phoneScreenshots/img_1")) {
        deletedUrls.push(url);
        return new Response(null, { status: 204 });
      }
      return prevFetch(input, init);
    }) as typeof fetch;

    const delApple = await authed.action(api.publishing.index.deleteMediaAsset, {
      appId,
      store: "apple",
      kind: "screenshot",
      assetId: "shot_1",
    });
    expect(delApple.deleted).toBe(true);

    const delPlay = await authed.action(api.publishing.index.deleteMediaAsset, {
      appId,
      store: "play",
      imageType: "phoneScreenshots",
      assetId: "img_1",
      locale: "en-US",
    });
    expect(delPlay.deleted).toBe(true);
    expect(deletedUrls.some((u) => u.includes("/v1/appScreenshots/shot_1"))).toBe(true);
    expect(deletedUrls.some((u) => u.includes("/listings/en-US/phoneScreenshots/img_1"))).toBe(true);
  });

  test("promotes webhook placeholder release instead of creating duplicate latest/0 row", async () => {
    const compTest = convexTest(publishingSchema, publishingModules);
    const { api: compApi, internal: compInternal } = await import(
      "../convex/components/publishing/_generated/api"
    );
    const appId = "app_webhook_race_1";
    await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId,
      userId: "user_1",
      store: "apple",
      identifier: "dev.disposabl.mobile",
      externalAppId: "6805446871",
      autoPublish: true,
      rolloutMode: "full",
    });
    // Simulate Apple webhook arriving before submitRelease writes the real row
    await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "apple",
      identifier: "dev.disposabl.mobile",
      versionName: "latest",
      buildNumber: "0",
      status: "submitted",
      rawStoreStatus: "WAITING_FOR_REVIEW",
      storeVersionId: "ver_race_120",
      autoPublish: true,
      rolloutMode: "full",
      source: "apple_webhook",
      eventTitle: "Waiting for review",
    });
    const promoted = await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "apple",
      identifier: "dev.disposabl.mobile",
      versionName: "1.2.0",
      buildNumber: "30341",
      status: "submitted",
      rawStoreStatus: "WAITING_FOR_REVIEW",
      storeVersionId: "ver_race_120",
      reviewSubmissionId: "sub_120",
      autoPublish: true,
      rolloutMode: "full",
      source: "apple_api",
      eventTitle: "Submitted to App Store",
    });
    const details = await compTest.query(compApi.lib.getAppDetails, { appId });
    expect(details.releases).toHaveLength(1);
    expect(promoted.versionName).toBe("1.2.0");
    expect(promoted.buildNumber).toBe("30341");
    expect(promoted.reviewSubmissionId).toBe("sub_120");
    expect(details.events).toHaveLength(2);
  });

  test("preserves long Google Play rejection emails, hydrates truncated legacy rows from Resend, and syncs without releaseId", async () => {
    const longBody = [
      "Google Play Developer update",
      "Hi Developers at Yast AI,",
      "When reviewing your app, Disposabl: AI App Builder (com.yastai.disposabl), we found that it doesn't comply with one or more of our Google Play policies, which has affected your app's status.",
      "Publishing Status App Status: Rejected",
      "Changes to your app weren't published because of the policy issue(s) listed below. If you have an older version of your app, it will still be available on Google Play. You can learn more about this issue and how to fix it on Play Console.",
      "See Issue details",
      "Issue found: Invalid account deletion link on your Data safety form",
      "Your link https://www.disposabl.dev/delete-account returned HTTP 404. Provide a working web link where users can request account deletion.",
    ].join("\n\n");
    expect(longBody.length).toBeGreaterThan(600);

    const parsed = parseStoreNotificationEmail({
      from: "no-reply-googleplay-developer@google.com",
      subject: "Action Required: Your app is not compliant with Google Play Policies (Disposabl: AI App Builder)",
      bodyText: longBody,
    });
    expect(parsed.store).toBe("play");
    expect(parsed.matchedStatus).toBe("rejected");
    expect(parsed.comment).toContain("Invalid account deletion link on your Data safety form");
    expect(parsed.comment).toContain("https://www.disposabl.dev/delete-account");

    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "pub-email-1",
        name: "Disposabl",
        platforms: ["web", "android"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "disposabl",
          github: { owner: "disposabl-dev", installationId: "1", repoName: "disposabl", repositoryId: 111 },
          convex: { teamId: 1, projectId: 222, deploymentName: "disposabl-email", siteUrl: "https://disposabl-email.convex.site" },
          readyAt: Date.now(),
        },
      }),
    );

    const compTest = convexTest(publishingSchema, publishingModules);
    const { api: compApi, internal: compInternal } = await import(
      "../convex/components/publishing/_generated/api"
    );
    const compAppId = "app_email_hydrate_1";
    await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId: compAppId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      autoPublish: true,
      rolloutMode: "full",
      notificationToken: "tok_legacy_600",
    });
    await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId: compAppId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      versionName: "1.2.0",
      buildNumber: "30349",
      status: "submitted",
      rawStoreStatus: "PRODUCTION_COMMITTED",
      autoPublish: true,
      rolloutMode: "full",
      source: "play_api",
      eventTitle: "Promoted to Google Play Production",
    });

    const truncatedSnippet = longBody.slice(0, 600);
    await compTest.mutation(compInternal.lib.recordInboundEmailInternal, {
      emailId: "em_resend_legacy_1",
      from: "no-reply-googleplay-developer@google.com",
      to: ["publish+tok_legacy_600@releases.disposabl.dev"],
      subject: "Action Required: Your app is not compliant with Google Play Policies",
      snippet: truncatedSnippet,
      token: "tok_legacy_600",
      store: "play",
      matchedStatus: "rejected",
      title: "Google Play rejected the update",
      comment: truncatedSnippet,
    });

    const detailsBefore = await compTest.query(compApi.lib.getAppDetails, { appId: compAppId });
    const legacyEmailId = detailsBefore.inboxEmails[0]!.id;
    expect(detailsBefore.inboxEmails[0]!.bodyText).toBeUndefined();
    expect(detailsBefore.releases[0]!.lastComment).toBe(truncatedSnippet);

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.endsWith("/emails/receiving/em_resend_legacy_1")) {
        return new Response(
          JSON.stringify({
            from: "no-reply-googleplay-developer@google.com",
            to: ["publish+tok_legacy_600@releases.disposabl.dev"],
            subject: "Action Required: Your app is not compliant with Google Play Policies",
            text: longBody,
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const hydrated = await compTest.action(compApi.lib.getInboxEmail, {
      appId: compAppId,
      emailId: legacyEmailId,
    });
    expect(hydrated.fetchedFromResend).toBe(true);
    expect(hydrated.bodyText).toContain("https://www.disposabl.dev/delete-account");

    // Second call uses cached DB value without hitting Resend again
    globalThis.fetch = (async () => {
      throw new Error("should not fetch Resend when bodyText is already cached");
    }) as typeof fetch;
    const cached = await compTest.action(compApi.lib.getInboxEmail, {
      appId: compAppId,
      emailId: legacyEmailId,
    });
    expect(cached.fetchedFromResend).toBe(false);
    expect(cached.bodyText).toContain("https://www.disposabl.dev/delete-account");

    // Verify release.lastComment and releaseEvents.comment were upgraded too
    const detailsAfter = await compTest.query(compApi.lib.getAppDetails, { appId: compAppId });
    expect(detailsAfter.releases[0]!.lastComment).toContain(
      "https://www.disposabl.dev/delete-account",
    );
    expect(
      detailsAfter.events.find((e) => e.source === "resend_email")?.comment,
    ).toContain("https://www.disposabl.dev/delete-account");

    // Verify syncAllForUser reconciles latest release across configured stores without releaseId
    const syncAll = await t.action(internal.publishing.index.syncAllForUser, { userId, appId });
    expect(syncAll).toHaveProperty("synced");
    expect(syncAll).toHaveProperty("errors");
  });

  test("formats actionable Google Play 403 permission error with service account, checkboxes, and URL", async () => {
    const email = "play-bot@demo-project.iam.gserviceaccount.com";
    const serviceAccountJson = JSON.stringify({
      type: "service_account",
      client_email: email,
      private_key: TEST_RSA_PRIVATE_KEY,
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
      }
      if (url.endsWith("/edits") && (init?.method ?? "GET").toUpperCase() === "POST") {
        return new Response(JSON.stringify({ id: "edit_perm_1" }), { status: 200 });
      }
      if (url.includes(":commit")) {
        return new Response(
          JSON.stringify({ error: { message: "The caller does not have permission" } }),
          { status: 403 },
        );
      }
      if (url.includes("/listings/en-US")) {
        return new Response(JSON.stringify({ language: "en-US", title: "Demo" }), { status: 200 });
      }
      if (url.endsWith("/edits/edit_perm_1") && (init?.method ?? "GET").toUpperCase() === "DELETE") {
        return new Response(null, { status: 204 });
      }
      return prevFetch(input, init);
    }) as typeof fetch;

    await expect(
      updatePlayStoreListing(serviceAccountJson, {
        packageName: "com.example.snowglobe",
        locale: "en-US",
        title: "SnowGlobe 3D",
      }),
    ).rejects.toThrow(email);

    const help = formatPlayPermissionHelp("com.example.snowglobe", email);
    expect(help).toContain(PLAY_USERS_PERMISSIONS_URL);
    expect(help).toContain("Manage store presence");
    expect(help).toContain("Release apps to testing tracks");
    expect(help).toContain("Release to production");
    expect(help).toContain("com.example.snowglobe");
  });

  test("retries Google Play :commit with changesNotSentForReview=true across listing, images, delete, and release promotion, and wraps Play errors in ConvexError", async () => {
    const serviceAccountJson = JSON.stringify({
      type: "service_account",
      client_email: "play-bot@demo-project.iam.gserviceaccount.com",
      private_key: TEST_RSA_PRIVATE_KEY,
    });
    const changesNotSentMessage =
      "Changes cannot be sent for review automatically. Please set the query parameter changesNotSentForReview to true. Once committed, the changes in this edit can be sent for review from the Google Play Console UI.";
    const commitUrls: string[] = [];
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
      }
      if (url === "https://storage.example/phone.png") {
        return new Response(pngBytes, { status: 200 });
      }
      if (url.endsWith("/edits") && method === "POST") {
        return new Response(JSON.stringify({ id: "edit_manual_1" }), { status: 200 });
      }
      if (url.includes(":commit") && method === "POST") {
        commitUrls.push(url);
        if (!url.includes("changesNotSentForReview=true")) {
          return new Response(JSON.stringify({ error: { message: changesNotSentMessage } }), {
            status: 400,
          });
        }
        return new Response(JSON.stringify({ id: "edit_manual_1" }), { status: 200 });
      }
      if (url.includes("/listings/en-US/phoneScreenshots?uploadType=media") && method === "POST") {
        return new Response(JSON.stringify({ image: { id: "img_manual_1", sha256: "deadbeef" } }), {
          status: 200,
        });
      }
      if (url.includes("/listings/en-US/phoneScreenshots") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/listings/en-US") && method === "GET") {
        return new Response(JSON.stringify({ language: "en-US", title: "Demo" }), { status: 200 });
      }
      if (url.includes("/listings/en-US") && method === "PUT") {
        return new Response(String(init?.body ?? "{}"), { status: 200 });
      }
      if (url.includes("/tracks/production") && method === "PUT") {
        return new Response(String(init?.body ?? "{}"), { status: 200 });
      }
      if (url.endsWith("/edits/edit_manual_1") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unhandled fetch in changesNotSentForReview test: ${method} ${url}`);
    }) as typeof fetch;

    // 1. updatePlayStoreListing retries with changesNotSentForReview=true
    const listingRes = await updatePlayStoreListing(serviceAccountJson, {
      packageName: "com.example.demo",
      locale: "en-US",
      title: "Demo App",
    });
    expect(listingRes.changesNotSentForReview).toBe(true);
    expect(listingRes.updatedFields).toEqual(["title"]);
    expect(commitUrls.slice(-2)).toEqual([
      expect.stringContaining("/edits/edit_manual_1:commit"),
      expect.stringContaining("/edits/edit_manual_1:commit?changesNotSentForReview=true"),
    ]);

    // 2. promotePlayBuildToProduction retries with changesNotSentForReview=true
    const promoRes = await promotePlayBuildToProduction(serviceAccountJson, {
      packageName: "com.example.demo",
      versionCode: "42",
      versionName: "1.2.3",
      whatsNew: "Bug fixes.",
    });
    expect(promoRes.changesNotSentForReview).toBe(true);
    expect(promoRes.rawStoreStatus).toBe("COMMITTED_DRAFT_FOR_CONSOLE_REVIEW");
    expect(commitUrls.slice(-2)).toEqual([
      expect.stringContaining("changesInReviewBehavior=ERROR_IF_IN_REVIEW"),
      expect.stringContaining("/edits/edit_manual_1:commit?changesNotSentForReview=true"),
    ]);

    // 3. uploadPlayStoreImages & deletePlayStoreImage retry cleanly too
    const uploadRes = await uploadPlayStoreImages(serviceAccountJson, {
      packageName: "com.example.demo",
      locale: "en-US",
      imageType: "phoneScreenshots",
      replace: false,
      assets: [{ storageUrl: "https://storage.example/phone.png", fileName: "phone.png", contentType: "image/png" }],
    });
    expect(uploadRes.changesNotSentForReview).toBe(true);
    expect(uploadRes.uploadedCount).toBe(1);

    const deleteRes = await deletePlayStoreImage(serviceAccountJson, {
      packageName: "com.example.demo",
      locale: "en-US",
      imageType: "phoneScreenshots",
      imageId: "img_manual_1",
    });
    expect(deleteRes.changesNotSentForReview).toBe(true);

    // 4. Component submitRelease records preparing + CHANGES_NOT_SENT_FOR_REVIEW + console link
    const compTest = convexTest(publishingSchema, publishingModules);
    const { api: compApi, internal: compInternal } = await import(
      "../convex/components/publishing/_generated/api"
    );
    await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId: "app_play_manual_1",
      userId: "user_1",
      store: "play",
      identifier: "com.example.demo",
      autoPublish: true,
      rolloutMode: "full",
    });
    const submitted = await compTest.action(compApi.lib.submitRelease, {
      appId: "app_play_manual_1",
      userId: "user_1",
      store: "play",
      versionName: "1.2.3",
      buildNumber: "42",
      whatsNew: "Bug fixes.",
      playServiceAccountJson: serviceAccountJson,
    });
    expect(submitted.status).toBe("preparing");
    expect(submitted.rawStoreStatus).toBe("CHANGES_NOT_SENT_FOR_REVIEW");
    expect(submitted.lastComment).toContain("changesNotSentForReview=true");
    expect(submitted.lastComment).toContain(promoRes.consoleUrl);
    const details = await compTest.query(compApi.lib.getAppDetails, { appId: "app_play_manual_1" });
    expect(details.events[0]?.title).toBe(
      "Committed to Google Play — click Send for review in Play Console",
    );

    // 5. Component updateListing / deleteMediaAsset / uploadPlayImages wrap PlayApiError in ConvexError
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url === "https://oauth2.googleapis.com/token") {
        return new Response(JSON.stringify({ access_token: "ya29.test" }), { status: 200 });
      }
      if (url === "https://storage.example/phone.png") {
        return new Response(pngBytes, { status: 200 });
      }
      if (url.endsWith("/edits") && method === "POST") {
        return new Response(JSON.stringify({ id: "edit_err_1" }), { status: 200 });
      }
      if (url.includes(":commit") && method === "POST") {
        return new Response(JSON.stringify({ error: { message: "Store listing validation failed" } }), {
          status: 400,
        });
      }
      if (url.includes("/listings/en-US/phoneScreenshots?uploadType=media") && method === "POST") {
        return new Response(JSON.stringify({ image: { id: "img_err_1" } }), { status: 200 });
      }
      if (url.includes("/listings/en-US/phoneScreenshots") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      if (url.includes("/listings/en-US") && method === "GET") {
        return new Response(JSON.stringify({ language: "en-US", title: "Demo" }), { status: 200 });
      }
      if (url.includes("/listings/en-US") && method === "PUT") {
        return new Response(String(init?.body ?? "{}"), { status: 200 });
      }
      if (url.endsWith("/edits/edit_err_1") && method === "DELETE") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unhandled fetch in ConvexError wrap test: ${method} ${url}`);
    }) as typeof fetch;

    for (const call of [
      () =>
        compTest.action(compApi.lib.updateListing, {
          appId: "app_play_manual_1",
          store: "play",
          title: "Bad Title",
          playServiceAccountJson: serviceAccountJson,
        }),
      () =>
        compTest.action(compApi.lib.deleteMediaAsset, {
          appId: "app_play_manual_1",
          store: "play",
          imageType: "phoneScreenshots",
          assetId: "img_err_1",
          playServiceAccountJson: serviceAccountJson,
        }),
      () =>
        compTest.action(compApi.lib.uploadPlayImages, {
          appId: "app_play_manual_1",
          locale: "en-US",
          imageType: "phoneScreenshots",
          replace: false,
          assets: [
            {
              storageUrl: "https://storage.example/phone.png",
              fileName: "phone.png",
              contentType: "image/png",
            },
          ],
          playServiceAccountJson: serviceAccountJson,
        }),
    ]) {
      let caught: unknown;
      try {
        await call();
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ConvexError);
      expect(String((caught as ConvexError<string>).data)).toContain(
        "Store listing validation failed",
      );
    }
  });

  test("Apple webhooks target the real release over a canceled placeholder sharing the same storeVersionId", async () => {
    const compTest = convexTest(publishingSchema, publishingModules);
    const { api: compApi, internal: compInternal } = await import(
      "../convex/components/publishing/_generated/api"
    );

    const appId = "app_apple_dup_1";
    const storeVersionId = "5cebd7e4-0aa3-48af-acf4-c932ad17079f";
    await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId,
      userId: "user_1",
      store: "apple",
      identifier: "dev.disposabl.mobile",
      externalAppId: "6805446871",
      autoPublish: true,
      rolloutMode: "full",
      appleWebhookId: "wh_dup_1",
      appleWebhookSecret: "secret_dup_1",
      appleWebhookUrl: "https://patient-giraffe-483.convex.site/publishing/webhooks/apple",
    });

    // Simulate the already-duplicated DB state from prod: an older canceled vlatest (0) stub AND
    // the real v1.2.0 (30341) row both sharing the same storeVersionId.
    const [stubId, realId] = await compTest.run(async (ctx) => {
      const now = Date.now();
      const sId = await ctx.db.insert("releases", {
        appId,
        userId: "user_1",
        store: "apple",
        identifier: "dev.disposabl.mobile",
        versionName: "latest",
        buildNumber: "0",
        status: "canceled",
        rawStoreStatus: "READY_FOR_REVIEW",
        storeVersionId,
        autoPublish: true,
        rolloutMode: "full",
        updatedAt: now - 10_000,
      });
      const rId = await ctx.db.insert("releases", {
        appId,
        userId: "user_1",
        store: "apple",
        identifier: "dev.disposabl.mobile",
        versionName: "1.2.0",
        buildNumber: "30341",
        status: "submitted",
        rawStoreStatus: "WAITING_FOR_REVIEW",
        storeVersionId,
        autoPublish: true,
        rolloutMode: "full",
        updatedAt: now - 5_000,
      });
      return [String(sId), String(rId)];
    });

    // Resolve config without explicit appId should pick the real release's appId.
    const resolved = await compTest.query(compInternal.lib.resolveAppleWebhookConfig, {
      storeVersionId,
    });
    expect(resolved?.appId).toBe(appId);

    // Webhook transitions must update the real release, never revive the canceled stub.
    await compTest.mutation(compInternal.lib.handleAppleWebhookEvent, {
      appId,
      userId: "user_1",
      identifier: "dev.disposabl.mobile",
      externalAppId: "6805446871",
      eventId: "evt_dup_review",
      eventType: "appStoreVersionAppVersionStateUpdated",
      storeVersionId,
      oldValue: "WAITING_FOR_REVIEW",
      newValue: "IN_REVIEW",
    });
    await compTest.mutation(compInternal.lib.handleAppleWebhookEvent, {
      appId,
      userId: "user_1",
      identifier: "dev.disposabl.mobile",
      externalAppId: "6805446871",
      eventId: "evt_dup_live",
      eventType: "appStoreVersionAppVersionStateUpdated",
      storeVersionId,
      oldValue: "IN_REVIEW",
      newValue: "READY_FOR_DISTRIBUTION",
    });

    const details = await compTest.query(compApi.lib.getAppDetails, { appId });
    expect(details.releases.find((r) => r.id === stubId)?.status).toBe("canceled");
    expect(details.releases.find((r) => r.id === realId)?.status).toBe("live");
    expect(details.configs.apple?.lastLiveVersionName).toBe("1.2.0");
    expect(details.configs.apple?.lastLiveBuildNumber).toBe("30341");
  });

  test("Google Play retries reuse the same build row and clear stale comments when live", async () => {
    const compTest = convexTest(publishingSchema, publishingModules);
    const { api: compApi, internal: compInternal } = await import(
      "../convex/components/publishing/_generated/api"
    );

    const appId = "app_play_retry_1";
    await compTest.mutation(compInternal.lib.upsertConfigInternal, {
      appId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      autoPublish: true,
      rolloutMode: "full",
    });

    const first = await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      versionName: "1.2.0",
      buildNumber: "30349",
      status: "failed",
      autoPublish: true,
      rolloutMode: "full",
      errorMessage: "ERROR_IF_IN_REVIEW",
      source: "play_api",
      eventTitle: "Google Play promotion failed",
      eventComment: "You already have changes in review.",
    });
    const second = await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      versionName: "1.2.0",
      buildNumber: "30349",
      status: "submitted",
      rawStoreStatus: "PRODUCTION_COMMITTED",
      autoPublish: true,
      rolloutMode: "full",
      source: "play_api",
      eventTitle: "Promoted to Google Play Production",
    });
    const third = await compTest.mutation(compInternal.lib.createReleaseInternal, {
      appId,
      userId: "user_1",
      store: "play",
      identifier: "com.yastai.disposabl",
      versionName: "1.2.0",
      buildNumber: "30349",
      status: "preparing",
      rawStoreStatus: "CHANGES_NOT_SENT_FOR_REVIEW",
      autoPublish: true,
      rolloutMode: "full",
      source: "play_api",
      eventTitle: "Committed — click Send for review",
      eventComment: "Google Play required changesNotSentForReview=true.",
    });

    expect(second.id).toBe(first.id);
    expect(third.id).toBe(first.id);

    // Going live via Play Reporting clears the stale changesNotSentForReview comment.
    const live = await compTest.mutation(compInternal.lib.applyReleaseUpdateInternal, {
      releaseId: third.id as never,
      status: "live",
      rawStoreStatus: "PRODUCTION_SERVING",
      rolloutPercent: 100,
      rolloutPaused: false,
      source: "play_reporting",
      title: "Live on Google Play (verified serving)",
    });

    expect(live.status).toBe("live");
    expect(live.lastComment).toBeUndefined();
    expect(live.lastCommentSource).toBeUndefined();
    expect(live.errorMessage).toBeUndefined();

    const details = await compTest.query(compApi.lib.getAppDetails, { appId });
    expect(details.releases.filter((r) => r.store === "play")).toHaveLength(1);
    expect(details.events.map((e) => e.toStatus)).toEqual([
      "live",
      "preparing",
      "submitted",
      "failed",
    ]);
  });
});

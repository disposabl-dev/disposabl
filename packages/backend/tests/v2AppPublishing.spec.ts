import { listHistoryOf, register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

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
    deleteFiles: mutationGeneric({
      args: { userId: v.string(), fileIds: v.array(v.string()) },
      handler: async (_ctx, { fileIds }) => fileIds.length,
    }),
  }),
};

const mockPublishingModules = {
  "./_generated/api.js": async () => ({}),
  "./lib.ts": async () => ({
    purgeApp: mutationGeneric({
      args: { appId: v.string() },
      handler: async () => null,
    }),
  }),
};

function setupTest() {
  const t = convexTest(schema, modules);
  const stateMachines = registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), mockAuthModules);
  t.registerComponent("files", defineSchema({}), mockFilesModules);
  t.registerComponent("publishing", defineSchema({}), mockPublishingModules);
  return { t, stateMachines };
}

async function seedApp(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  platforms: Array<"web" | "ios" | "android" | "macos">,
  slug = "demo-app",
) {
  return t.run((ctx) =>
    ctx.db.insert("v2Apps", {
      userId,
      idempotencyKey: `key-${slug}`,
      name: "Demo App",
      platforms,
      features: [],
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme", installationId: "1", repoName: slug, repositoryId: 101 },
        convex: {
          teamId: 1,
          projectId: 2,
          deploymentName: `prod:${slug}`,
          siteUrl: `https://${slug}.convex.site`,
        },
        readyAt: Date.now(),
      },
    }),
  );
}

describe("v2/appPublishing state machine and credential readiness", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("gates unauthenticated and non-owner callers", async () => {
    const { t } = setupTest();
    const ownerId = await t.run((ctx) => ctx.db.insert("users", {}));
    const otherId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, ownerId, ["web", "ios"]);

    expect(await t.query(api.v2.appPublishing.index.get, { appId })).toBeNull();
    await expect(t.action(api.v2.appPublishing.index.publish, { appId })).rejects.toThrow();

    const other = t.withIdentity({ subject: otherId });
    expect(await other.query(api.v2.appPublishing.index.get, { appId })).toBeNull();
    await expect(other.action(api.v2.appPublishing.index.publish, { appId })).rejects.toThrow(/App not found/);
  });

  test("web-only app has no mobile stores and blocks publish", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web"]);
    const authed = t.withIdentity({ subject: userId });

    const status = await authed.query(api.v2.appPublishing.index.get, { appId });
    expect(status).toEqual({
      appId,
      ready: false,
      missingStores: [],
      message: "Add iOS or Android to this app to publish to the App Store or Google Play.",
      stores: [],
    });

    await expect(authed.action(api.v2.appPublishing.index.publish, { appId })).rejects.toThrow(
      /Add iOS or Android/,
    );
  });

  test("iOS-only app checks ASC API key and valid iOS Distribution cert (TestFlight)", async () => {
    const { t, stateMachines } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "ios"]);
    const authed = t.withIdentity({ subject: userId });

    // Before first publish: machineState is null, live check flags missing Apple credentials
    const initial = await authed.query(api.v2.appPublishing.index.get, { appId });
    expect(initial?.ready).toBe(false);
    expect(initial?.missingStores).toEqual(["apple"]);
    expect(initial?.stores).toHaveLength(1);
    expect(initial?.stores[0]).toMatchObject({
      store: "apple",
      label: "App Store",
      publishId: null,
      machineState: null,
      ready: false,
      storeCredentialsReady: false,
      testingReady: false,
      certExpiresAt: null,
      missing: ["apple_api_key", "apple_ios_cert"],
    });

    // Rejects Android store on an iOS-only app
    await expect(
      authed.action(api.v2.appPublishing.index.publish, { appId, store: "play" }),
    ).rejects.toThrow(/does not have Android enabled/);

    // 1. Click publish with no credentials -> creates machine in missing_credentials
    const step1 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step1.ready).toBe(false);
    expect(step1.missingStores).toEqual(["apple"]);
    expect(step1.stores[0].machineState).toBe("missing_credentials");
    expect(step1.stores[0].missing).toEqual(["apple_api_key", "apple_ios_cert"]);
    const publishId = step1.stores[0].publishId!;
    expect(publishId).toBeTruthy();

    // 2. Connect ASC API key only (no TestFlight iOS Distribution cert yet)
    const connId = await t.run((ctx) =>
      ctx.db.insert("v2Connections", {
        userId,
        apple: { issuerId: "issuer-1", keyId: "KEY1234567", apiKey: "sealed-key" },
      }),
    );
    const step2 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step2.ready).toBe(false);
    expect(step2.stores[0]).toMatchObject({
      publishId,
      machineState: "missing_credentials",
      storeCredentialsReady: true,
      testingReady: false,
      missing: ["apple_ios_cert"],
    });
    expect(step2.message).toMatch(/iOS Distribution certificate/i);

    // 3. Expired iOS cert -> still blocked with apple_ios_cert_expired
    await t.run((ctx) =>
      ctx.db.patch("v2Connections", connId, {
        apple: {
          issuerId: "issuer-1",
          keyId: "KEY1234567",
          apiKey: "sealed-key",
          iosCert: { sha1: "deadbeef", expiresAt: Date.now() - 1_000, p12: "sealed-p12" },
        },
      }),
    );
    const step3 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step3.ready).toBe(false);
    expect(step3.stores[0]).toMatchObject({
      machineState: "missing_credentials",
      storeCredentialsReady: true,
      testingReady: false,
      missing: ["apple_ios_cert_expired"],
    });
    expect(step3.message).toMatch(/expired/i);

    // 4. Valid iOS cert -> transitions missing_credentials -> ready
    const validExpiresAt = Date.now() + 86_400_000;
    await t.run((ctx) =>
      ctx.db.patch("v2Connections", connId, {
        apple: {
          issuerId: "issuer-1",
          keyId: "KEY1234567",
          apiKey: "sealed-key",
          iosCert: { sha1: "cafebabe", expiresAt: validExpiresAt, p12: "sealed-p12" },
        },
      }),
    );
    const step4 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step4.ready).toBe(true);
    expect(step4.missingStores).toEqual([]);
    expect(step4.stores[0]).toMatchObject({
      publishId,
      machineState: "ready",
      ready: true,
      storeCredentialsReady: true,
      testingReady: true,
      certExpiresAt: validExpiresAt,
      missing: [],
    });

    // 5. Disconnect Apple later -> transitions ready -> missing_credentials
    await t.run((ctx) => ctx.db.patch("v2Connections", connId, { apple: undefined }));
    const step5 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step5.ready).toBe(false);
    expect(step5.stores[0].machineState).toBe("missing_credentials");
    expect(step5.stores[0].missing).toEqual(["apple_api_key", "apple_ios_cert"]);

    const history = await listHistoryOf(t, stateMachines, "v2AppPublish", publishId);
    expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->missing_credentials:BLOCK_MISSING_CREDENTIALS",
      "missing_credentials->missing_credentials:BLOCK_MISSING_CREDENTIALS",
      "missing_credentials->missing_credentials:BLOCK_MISSING_CREDENTIALS",
      "missing_credentials->ready:MARK_READY",
      "ready->missing_credentials:BLOCK_MISSING_CREDENTIALS",
    ]);
  });

  test("Android-only app checks Google Play service account and Android upload keystore (Play Testing)", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "android"]);
    const authed = t.withIdentity({ subject: userId });

    // Rejects Apple store on Android-only app
    await expect(
      authed.action(api.v2.appPublishing.index.publish, { appId, store: "apple" }),
    ).rejects.toThrow(/does not have iOS enabled/);

    // Missing both service account and upload keystore
    const step1 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step1.ready).toBe(false);
    expect(step1.missingStores).toEqual(["play"]);
    expect(step1.stores[0]).toMatchObject({
      store: "play",
      label: "Google Play",
      machineState: "missing_credentials",
      storeCredentialsReady: false,
      testingReady: false,
      missing: ["play_service_account", "android_keystore"],
    });

    // Service account connected, keystore still missing (Play Testing not enabled)
    await t.run((ctx) =>
      ctx.db.insert("v2Connections", {
        userId,
        play: { clientEmail: "bot@play.iam.gserviceaccount.com", serviceAccount: "sealed-sa" },
      }),
    );
    const step2 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step2.ready).toBe(false);
    expect(step2.stores[0]).toMatchObject({
      machineState: "missing_credentials",
      storeCredentialsReady: true,
      testingReady: false,
      missing: ["android_keystore"],
    });
    expect(step2.message).toMatch(/Android upload keystore/i);

    // Add Android upload keystore in v2AppConnections -> ready
    await t.run((ctx) =>
      ctx.db.insert("v2AppConnections", {
        appId,
        androidKeystore: { alias: "upload", keystore: "sealed-ks" },
      }),
    );
    const step3 = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(step3.ready).toBe(true);
    expect(step3.missingStores).toEqual([]);
    expect(step3.stores[0]).toMatchObject({
      machineState: "ready",
      ready: true,
      storeCredentialsReady: true,
      testingReady: true,
      missing: [],
    });
  });

  test("dual-platform app (iOS + Android) reports both stores and handles partial/full readiness", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "ios", "android"]);
    const authed = t.withIdentity({ subject: userId });

    // Neither connected -> prompts to connect both Apple App Store and Google Play
    const noneReady = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(noneReady.ready).toBe(false);
    expect(noneReady.missingStores).toEqual(["apple", "play"]);
    expect(noneReady.message).toMatch(/Apple App Store and Google Play/);
    expect(noneReady.stores.map((s) => ({ store: s.store, state: s.machineState }))).toEqual([
      { store: "apple", state: "missing_credentials" },
      { store: "play", state: "missing_credentials" },
    ]);

    // Connect Apple only -> full publish still flags Play, targeted apple publish is ready
    await t.run((ctx) =>
      ctx.db.insert("v2Connections", {
        userId,
        apple: {
          issuerId: "issuer-1",
          keyId: "KEY1234567",
          apiKey: "sealed-key",
          iosCert: { sha1: "cafebabe", expiresAt: Date.now() + 86_400_000, p12: "sealed-p12" },
        },
      }),
    );

    const appleOnly = await authed.action(api.v2.appPublishing.index.publish, {
      appId,
      store: "apple",
    });
    expect(appleOnly.ready).toBe(true);
    expect(appleOnly.missingStores).toEqual([]);
    expect(appleOnly.stores.map((s) => ({ store: s.store, state: s.machineState }))).toEqual([
      { store: "apple", state: "ready" },
    ]);

    const bothChecked = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(bothChecked.ready).toBe(false);
    expect(bothChecked.missingStores).toEqual(["play"]);
    expect(bothChecked.stores.map((s) => ({ store: s.store, state: s.machineState }))).toEqual([
      { store: "apple", state: "ready" },
      { store: "play", state: "missing_credentials" },
    ]);

    // Connect Play + keystore -> platform internal API confirms both ready
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("v2Connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      await ctx.db.patch("v2Connections", conn!._id, {
        play: { clientEmail: "bot@play.iam.gserviceaccount.com", serviceAccount: "sealed-sa" },
      });
      await ctx.db.insert("v2AppConnections", {
        appId,
        androidKeystore: { alias: "upload", keystore: "sealed-ks" },
      });
    });

    const allReady = await t.action(internal.v2.appPublishing.internal.publish, { userId, appId });
    expect(allReady.ready).toBe(true);
    expect(allReady.missingStores).toEqual([]);
    expect(allReady.stores.every((s) => s.machineState === "ready" && s.ready)).toBe(true);

    const queried = await t.query(internal.v2.appPublishing.internal.get, { userId, appId });
    expect(queried?.ready).toBe(true);
    expect(queried?.stores).toHaveLength(2);
  });

  test("deleting an app purges its v2AppPublishes rows", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "ios", "android"]);
    const authed = t.withIdentity({ subject: userId });

    await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(
      await t.run((ctx) =>
        ctx.db.query("v2AppPublishes").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
      ),
    ).toHaveLength(2);

    await t.run((ctx) =>
      ctx.db.patch("v2Apps", appId, {
        state: {
          kind: "deleting",
          slug: "demo-app",
          githubOwner: "acme",
          githubDeleted: true,
          deleteSeq: 1,
          deletingAt: Date.now(),
        },
      }),
    );

    const purged = await t.mutation(internal.v2.apps.internal.purgeRecords, {
      userId,
      appId,
      deleteSeq: 1,
    });
    expect(purged.done).toBe(true);
    expect(
      await t.run((ctx) =>
        ctx.db.query("v2AppPublishes").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
      ),
    ).toEqual([]);
  });

  test("rejects publish while app provisioning is still in progress", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "key-provisioning",
        name: "Provisioning App",
        platforms: ["web", "ios", "android"],
        features: [],
        state: {
          kind: "syncing_secrets",
          slug: "provisioning-app",
          github: { owner: "acme", installationId: "1", repoName: "provisioning-app", repositoryId: 202 },
          convex: {
            teamId: 1,
            projectId: 2,
            deploymentName: "prod:provisioning-app",
            siteUrl: "https://provisioning-app.convex.site",
          },
          retryCount: 0,
          opSeq: 1,
          deadlineAt: Date.now() + 60_000,
        },
      }),
    );
    const authed = t.withIdentity({ subject: userId });

    await expect(authed.action(api.v2.appPublishing.index.publish, { appId })).rejects.toThrow(
      /Wait for app provisioning to finish/,
    );
  });

  test("disconnecting store credentials or clearing androidKeystore transitions ready rows to missing_credentials", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedApp(t, userId, ["web", "ios", "android"]);
    const authed = t.withIdentity({ subject: userId });

    await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId,
        apple: {
          issuerId: "issuer-1",
          keyId: "KEY1234567",
          apiKey: "sealed-key",
          iosCert: { sha1: "cafebabe", expiresAt: Date.now() + 86_400_000, p12: "sealed-p12" },
        },
        play: { clientEmail: "bot@play.iam.gserviceaccount.com", serviceAccount: "sealed-sa" },
      });
      await ctx.db.insert("v2AppConnections", {
        appId,
        androidKeystore: { alias: "upload", keystore: "sealed-ks" },
      });
    });

    const readyRes = await authed.action(api.v2.appPublishing.index.publish, { appId });
    expect(readyRes.ready).toBe(true);
    expect(readyRes.stores.every((s) => s.machineState === "ready")).toBe(true);

    // Removing the iOS Distribution cert immediately transitions apple -> missing_credentials
    await authed.mutation(api.v2.connections.index.disconnect, { slot: "appleIosCert" });
    const afterIosCert = await authed.query(api.v2.appPublishing.index.get, { appId });
    expect(afterIosCert?.stores.find((s) => s.store === "apple")).toMatchObject({
      machineState: "missing_credentials",
      ready: false,
      storeCredentialsReady: true,
      testingReady: false,
      missing: ["apple_ios_cert"],
    });
    expect(afterIosCert?.stores.find((s) => s.store === "play")?.machineState).toBe("ready");

    // Clearing androidKeystore via setApp immediately transitions play -> missing_credentials
    await authed.action(api.v2.connections.index.setApp, {
      appId,
      androidKeystore: null,
      sync: false,
    });
    const afterKeystore = await authed.query(api.v2.appPublishing.index.get, { appId });
    expect(afterKeystore?.stores.find((s) => s.store === "play")).toMatchObject({
      machineState: "missing_credentials",
      ready: false,
      storeCredentialsReady: true,
      testingReady: false,
      missing: ["android_keystore"],
    });

    // Disconnecting play updates the missing list to include play_service_account too
    await authed.mutation(api.v2.connections.index.disconnect, { slot: "play" });
    const afterPlay = await authed.query(api.v2.appPublishing.index.get, { appId });
    expect(afterPlay?.stores.find((s) => s.store === "play")).toMatchObject({
      machineState: "missing_credentials",
      ready: false,
      storeCredentialsReady: false,
      testingReady: false,
      missing: ["play_service_account", "android_keystore"],
    });
  });
});

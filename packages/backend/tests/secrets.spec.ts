import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { appSecretScope, unsealSecret } from "../convex/lib/core";
import publishingSchema from "../convex/components/publishing/schema";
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

describe("Account store connections and encrypted appSecrets", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: "https://some.convex.site",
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

  test("seals common Apple and Google Play store connections at rest and exposes safe metadata only", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    const applePrivateKey = "-----BEGIN PRIVATE KEY-----\nTEST_APPLE_KEY\n-----END PRIVATE KEY-----";
    const appleP12 = btoa("fake-apple-distribution-p12-certificate-payload-bytes");
    const applePass = "super-secret-p12-pass";

    const appleRes = await authed.action(api.connections.stores.saveApple, {
      issuerId: "11111111-2222-3333-4444-555555555555",
      keyId: "ABC1234567",
      privateKey: applePrivateKey,
      p12: appleP12,
      password: applePass,
      certificateId: "CERT12345",
      macos: {
        p12: btoa("fake-macos-developer-id-p12-certificate-payload-bytes"),
        password: "macos-secret-password",
        identity: "DEADBEEF1234567890",
        expiresAt: Date.now() + 86_400_000,
      },
    });
    expect(appleRes).toEqual({ issuerId: "11111111-2222-3333-4444-555555555555", hasMacos: true });

    const playJson = JSON.stringify({
      type: "service_account",
      project_id: "disposabl-production",
      client_email: "disposabl-play-submission@disposabl-production.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\nTEST_PLAY_KEY\n-----END PRIVATE KEY-----\n",
    });
    const playRes = await authed.action(api.connections.stores.savePlay, {
      serviceAccountJson: playJson,
    });
    expect(playRes).toEqual({
      clientEmail: "disposabl-play-submission@disposabl-production.iam.gserviceaccount.com",
    });

    const status = await authed.query(api.connections.index.status, {});
    expect(status.apple).toBe(true);
    expect(status.play).toBe(true);

    const details = await authed.query(api.connections.index.storeDetails, {});
    expect(details.apple?.issuerId).toBe("11111111-2222-3333-4444-555555555555");
    expect(details.apple?.hasMacos).toBe(true);
    expect(details.play?.clientEmail).toBe(
      "disposabl-play-submission@disposabl-production.iam.gserviceaccount.com",
    );

    // Raw DB row must store ciphertext only, never plaintext keys or passwords.
    const rawConn = await t.run((ctx) =>
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique(),
    );
    expect(rawConn?.apple?.sealedCredentials).toBeTruthy();
    expect(rawConn?.apple?.sealedCredentials).not.toContain("TEST_APPLE_KEY");
    expect(rawConn?.apple?.sealedCredentials).not.toContain(applePass);
    expect(rawConn?.play?.sealedCredentials).not.toContain("TEST_PLAY_KEY");

    // Disconnecting clears only the chosen store.
    await authed.mutation(api.connections.stores.disconnect, { store: "play" });
    const afterDisconnect = await authed.query(api.connections.index.status, {});
    expect(afterDisconnect.apple).toBe(true);
    expect(afterDisconnect.play).toBe(false);
  });

  test("stores app-specific secrets encrypted with per-app AAD, syncs Convex envs, and purges with app", async () => {
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const otherUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Disposabl",
        slug: "disposabl",
        platforms: ["web", "ios", "android", "macos"],
        githubOwner: "disposabl-dev",
        githubInstallationId: "175452259",
        githubRepoName: "disposabl",
        githubRepositoryId: 1489697568,
        convexProjectId: 3611114,
      }),
    );
    const otherAppId = await t.run((ctx) =>
      ctx.db.insert("apps", {
        userId,
        name: "Other App",
        slug: "other-app",
        platforms: ["web"],
        githubOwner: "disposabl-dev",
        githubRepoName: "other-app",
        githubRepositoryId: 9999,
        convexProjectId: 9999,
      }),
    );

    const convexUpdates: Array<{ url: string; auth: string | null; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const headers = new Headers(init?.headers);
      convexUpdates.push({
        url,
        auth: headers.get("Authorization"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;

    const authed = t.withIdentity({ subject: userId });
    const otherAuthed = t.withIdentity({ subject: otherUserId });

    // Seed per-app secrets without remote sync first, then set a live Convex secret with sync=true.
    await t.action(internal.apps.secrets.setManyForUser, {
      userId,
      appId,
      sync: false,
      entries: [
        { name: "CONVEX_DEPLOY_KEY", value: "prod:patient-giraffe-483|deploy_tok_123", target: "github" },
        { name: "ANDROID_KEYSTORE_BASE64", value: "QU5EUk9JRF9LRVlTVE9SRQ==", target: "github" },
        { name: "ANDROID_KEY_ALIAS", value: "disposabl-production", target: "github" },
      ],
    });

    const autumnRes = await authed.action(api.apps.secrets.set, {
      appId,
      name: "AUTUMN_SECRET_KEY",
      value: "am_sk_live_test_value_123",
      target: "convex",
      sync: true,
    });
    expect(autumnRes.syncedConvex).toBe(true);
    expect(autumnRes.syncedGithub).toBe(false);
    expect(convexUpdates).toHaveLength(1);
    expect(convexUpdates[0]?.url).toBe(
      "https://patient-giraffe-483.convex.cloud/api/v1/update_environment_variables",
    );
    expect(convexUpdates[0]?.auth).toBe("Convex prod:patient-giraffe-483|deploy_tok_123");
    expect(convexUpdates[0]?.body).toEqual({
      changes: [{ name: "AUTUMN_SECRET_KEY", value: "am_sk_live_test_value_123" }],
    });

    // Public list returns safe metadata only; another user sees nothing.
    const listed = await authed.query(api.apps.secrets.list, { appId });
    expect(listed.map((s) => s.name)).toEqual([
      "ANDROID_KEY_ALIAS",
      "ANDROID_KEYSTORE_BASE64",
      "AUTUMN_SECRET_KEY",
      "CONVEX_DEPLOY_KEY",
    ]);
    expect("sealedValue" in listed[0]!).toBe(false);
    expect(await otherAuthed.query(api.apps.secrets.list, { appId })).toEqual([]);

    // Verify per-app AAD isolation: ciphertext for appId cannot decrypt under otherAppId.
    const raw = await t.query(internal.apps.secrets.getRaw, {
      userId,
      appId,
      name: "AUTUMN_SECRET_KEY",
    });
    expect(raw?.sealedValue).toBeTruthy();
    expect(await unsealSecret(userId, appSecretScope(appId, "AUTUMN_SECRET_KEY"), raw!.sealedValue)).toBe(
      "am_sk_live_test_value_123",
    );
    expect(
      await unsealSecret(userId, appSecretScope(otherAppId, "AUTUMN_SECRET_KEY"), raw!.sealedValue),
    ).toBeNull();

    // Integrity check verifies every app secret decrypts and matches its fingerprint.
    const integrity = await t.action(internal.apps.secrets.verifyIntegrity, { userId, appId });
    expect(integrity).toEqual({
      ok: true,
      appSecretsChecked: 4,
      storeSecretsAvailable: [],
      mismatched: [],
    });

    // Purging the app removes its appSecrets rows cleanly.
    await t.mutation(internal.apps.internal.purgeRecords, { userId, appId });
    const remaining = await t.run((ctx) =>
      ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    );
    expect(remaining).toHaveLength(0);
  });
});

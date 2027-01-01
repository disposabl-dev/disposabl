import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import sodium from "libsodium-wrappers";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx } from "../convex/_generated/server";
import { resolveLinkedStores } from "../convex/apps/access";
import { runAppSync } from "../convex/connections/internal";
import { GITHUB_APP_NAME } from "../convex/constants";
import { HttpError, sealSecret } from "../convex/lib/core";
import { SCOPES } from "../convex/lib/crypto";
import { primaryVerifiedDomain } from "../convex/lib/domains";
import schema from "../convex/schema";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);
const ENC_KEY = btoa("0123456789abcdef0123456789abcdef");

function setupTest() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  rateLimiterTest.register(t);
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      deleteFiles: mutationGeneric({
        args: { fileIds: v.array(v.string()), userId: v.string() },
        handler: async (_ctx, { fileIds }) => fileIds.length,
      }),
    }),
  });
  return t;
}

async function makePkcs8Base64() {
  const { privateKey } = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign", "verify"],
  );
  return btoa(
    String.fromCharCode(...new Uint8Array(await crypto.subtle.exportKey("pkcs8", privateKey))),
  );
}

async function seedReadyApp(
  t: ReturnType<typeof setupTest>,
  userId: Id<"users">,
  slug: string,
  repoId: number,
  platforms: Array<"web" | "ios" | "android" | "macos"> = ["web", "android"],
) {
  return t.run((ctx) =>
    ctx.db.insert("apps", {
      userId,
      idempotencyKey: `key-${slug}`,
      name: slug,
      platforms,
      features: [],
      visibility: "private",
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme", repoName: slug, repositoryId: repoId, installationId: "101" },
        convex: {
          teamId: 42,
          projectId: repoId + 100,
          deploymentName: `prod-${slug}`,
          siteUrl: `https://prod-${slug}.convex.site`,
        },
        readyAt: 1000,
      },
    }),
  );
}

async function seedAccount(t: ReturnType<typeof setupTest>, userId: Id<"users">) {
  const accessToken = await sealSecret(userId, "convex:42", "team:acme|tok");
  await t.run((ctx) =>
    ctx.db.insert("connections", {
      userId,
      github: { owner: "acme", installationId: "101", member: { id: 1, login: "alice" } },
      convex: { teamId: 42, teamSlug: "acme", accessToken },
    }),
  );
}

describe("production invariants", () => {
  const originalFetch = globalThis.fetch;
  const ENV_KEYS = [
    "CONVEX_SITE_URL",
    "CONNECTIONS_ENCRYPTION_KEY",
    "GITHUB_CLIENT_ID",
    "GITHUB_APP_PRIVATE_KEY",
  ] as const;
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    process.env.CONVEX_SITE_URL = "https://example.convex.site";
    process.env.CONNECTIONS_ENCRYPTION_KEY = ENC_KEY;
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
  });

  test("app delete aborts to ready before remote mutation and stays deleting with githubDeleted after GitHub delete", async () => {
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makePkcs8Base64();
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    await seedAccount(t, userId);
    const appId = await seedReadyApp(t, userId, "orbit", 777);

    let mode: "pre_fail" | "post_gh_fail" = "pre_fail";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/app/installations/101")
        return Response.json({
          id: 101,
          app_slug: GITHUB_APP_NAME,
          suspended_at: null,
          repository_selection: "all",
          account: { type: "Organization", login: "acme" },
        });
      if (url === "https://api.github.com/app/installations/101/access_tokens")
        return Response.json({ token: "ghs_tok" });
      if (url === "https://api.github.com/orgs/acme/memberships/alice")
        return Response.json({ state: "active", role: "admin", user: { id: 1, login: "alice" } });
      if (url === "https://api.github.com/repositories/777") {
        if (mode === "pre_fail") return Response.json({ message: "unavailable" }, { status: 500 });
        return Response.json({ id: 777, name: "orbit", owner: { login: "acme" } });
      }
      if (url === "https://api.github.com/repos/acme/orbit" && method === "DELETE")
        return new Response(null, { status: 204 });
      if (url === "https://api.convex.dev/v1/token_details")
        return Response.json({ type: "teamToken", teamId: 42 });
      if (url === "https://api.convex.dev/v1/projects/877/delete" && method === "POST")
        return Response.json({ message: "convex error" }, { status: 500 });
      return Response.json({ message: "unexpected" }, { status: 404 });
    }) as typeof fetch;

    await expect(t.action(internal.apps.internal.delete, { userId, appId })).rejects.toThrow();
    const afterPreFail = await t.run((ctx) => ctx.db.get("apps", appId));
    expect(afterPreFail?.state.kind).toBe("ready");

    mode = "post_gh_fail";
    await expect(t.action(internal.apps.internal.delete, { userId, appId })).rejects.toThrow();
    const afterPostFail = await t.run((ctx) => ctx.db.get("apps", appId));
    expect(afterPostFail?.state.kind).toBe("deleting");
    if (afterPostFail?.state.kind === "deleting") {
      expect(afterPostFail.state.githubDeleted).toBe(true);
      expect(afterPostFail.state.github).toBeUndefined();
      expect(afterPostFail.state.convexProjectId).toBe(877);
    }
  });

  test("domain cross-app conflict, verified purge of stale unverified rows, and canonical ordering", async () => {
    vi.useFakeTimers();
    const t = setupTest();
    const userA = await t.run((ctx) => ctx.db.insert("users", {}));
    const userB = await t.run((ctx) => ctx.db.insert("users", {}));
    const appA1 = await seedReadyApp(t, userA, "alpha", 101);
    const appA2 = await seedReadyApp(t, userA, "beta", 102);
    const appB1 = await seedReadyApp(t, userB, "gamma", 201);

    const a1Row = await t.mutation(internal.domains.internal.upsertLinkState, {
      userId: userA,
      appId: appA1,
      hostname: "example.com",
      apexDomain: "example.com",
      isApex: true,
      deploymentName: "prod-alpha",
    });

    await expect(
      t.mutation(internal.domains.internal.upsertLinkState, {
        userId: userA,
        appId: appA2,
        hostname: "example.com",
        apexDomain: "example.com",
        isApex: true,
        deploymentName: "prod-beta",
      }),
    ).rejects.toThrow(/already linked to another app/);

    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId: userB,
      appId: appB1,
      hostname: "example.com",
      apexDomain: "example.com",
      isApex: true,
      deploymentName: "prod-gamma",
      verifiedAt: 1000,
    });
    expect(await t.run((ctx) => ctx.db.get("domains", a1Row._id))).toBeNull();

    await expect(
      t.mutation(internal.domains.internal.upsertLinkState, {
        userId: userA,
        appId: appA1,
        hostname: "example.com",
        apexDomain: "example.com",
        isApex: true,
        deploymentName: "prod-alpha",
      }),
    ).rejects.toThrow(/already linked to another app/);

    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId: userB,
      appId: appB1,
      hostname: "pending.example.com",
      apexDomain: "example.com",
      isApex: false,
      deploymentName: "prod-gamma",
    });
    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId: userB,
      appId: appB1,
      hostname: "old.example.com",
      apexDomain: "example.com",
      isApex: false,
      deploymentName: "prod-gamma",
      verifiedAt: 500,
    });
    await t.mutation(internal.domains.internal.upsertLinkState, {
      userId: userB,
      appId: appB1,
      hostname: "new.example.com",
      apexDomain: "example.com",
      isApex: false,
      deploymentName: "prod-gamma",
      verifiedAt: 2000,
    });

    const view = await t.query(internal.domains.internal.list, { userId: userB, appId: appB1 });
    expect(view?.domains.map((d) => d.domain)).toEqual([
      "new.example.com",
      "example.com",
      "old.example.com",
      "pending.example.com",
    ]);
    const rows = await t.run((ctx) =>
      ctx.db
        .query("domains")
        .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appB1))
        .collect(),
    );
    expect(primaryVerifiedDomain(rows)?.hostname).toBe("new.example.com");
  });

  test("push notification staleWrite resync, disconnect pause, and reconnect resume", async () => {
    vi.useFakeTimers();
    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const appId = await seedReadyApp(t, userId, "orbit", 777, ["web", "android"]);

    const [job1] = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android"],
      webOnly: false,
      waiting: [],
      start: [{ provider: "androidPush", targetId: "com.acme.orbit" }],
    });
    expect(job1?.opSeq).toBe(1);
    const providerId = job1!.providerId;

    const [job2] = await t.mutation(internal.notifications.internal.prepareEnable, {
      userId,
      appId,
      platforms: ["web", "android"],
      webOnly: false,
      waiting: [],
      start: [{ provider: "androidPush", targetId: "com.acme.orbit2" }],
    });
    expect(job2?.opSeq).toBe(2);

    expect(
      await t.mutation(internal.notifications.internal.finishProvision, {
        providerId,
        opSeq: 1,
        result: { ok: true, targetId: "com.acme.orbit", syncedGithub: true },
      }),
    ).toBe("stale");

    const afterStale = await t.run((ctx) => ctx.db.get("notificationProviders", providerId));
    expect(afterStale?.state.kind).toBe("provisioning");
    if (afterStale?.state.kind === "provisioning") expect(afterStale.state.staleWrite).toBe(true);

    expect(
      await t.mutation(internal.notifications.internal.finishProvision, {
        providerId,
        opSeq: 2,
        result: { ok: true, targetId: "com.acme.orbit2", syncedGithub: true },
      }),
    ).toBe("resync");

    const afterResync = await t.run((ctx) => ctx.db.get("notificationProviders", providerId));
    expect(afterResync?.state.kind).toBe("provisioning");
    if (afterResync?.state.kind === "provisioning")
      expect(afterResync.state.staleWrite).toBeUndefined();

    expect(
      await t.mutation(internal.notifications.internal.finishProvision, {
        providerId,
        opSeq: 2,
        result: { ok: true, targetId: "com.acme.orbit2", syncedGithub: true },
      }),
    ).toBe("done");
    expect(
      (await t.run((ctx) => ctx.db.get("notificationProviders", providerId)))?.state.kind,
    ).toBe("ready");

    await t.mutation(internal.notifications.internal.pauseMissingCredentials, {
      userId,
      provider: "androidPush",
    });
    const paused = await t.run((ctx) => ctx.db.get("notificationProviders", providerId));
    expect(paused?.state.kind).toBe("awaiting_connection");
    if (paused?.state.kind === "awaiting_connection")
      expect(paused.state.errorCode).toBe("google_cloud_not_connected");

    expect(
      await t.mutation(internal.notifications.internal.resumeAwaiting, {
        userId,
        provider: "androidPush",
      }),
    ).toBe(1);
    const resumed = await t.run((ctx) => ctx.db.get("notificationProviders", providerId));
    expect(resumed?.state.kind).toBe("provisioning");
    if (resumed?.state.kind === "provisioning") {
      expect(resumed.state.opSeq).toBe(3);
      expect(resumed.state.targetId).toBe("com.acme.orbit2");
    }
  });

  test("runAppSync reports partial failures with exact HttpError vs ConvexError classification", async () => {
    await sodium.ready;
    const pubKey = sodium.to_base64(
      sodium.crypto_box_keypair().publicKey,
      sodium.base64_variants.ORIGINAL,
    );
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makePkcs8Base64();

    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    await seedAccount(t, userId);
    const appId = await seedReadyApp(t, userId, "orbit", 777, ["web"]);
    const sealedDeployKey = await sealSecret(
      userId,
      SCOPES.appSecret(appId, "CONVEX_DEPLOY_KEY"),
      "prod:prod-orbit|secret123",
    );
    const sealedApiToken = await sealSecret(
      userId,
      SCOPES.appSecret(appId, "API_TOKEN"),
      "tok_value",
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("appSecrets", {
        appId,
        name: "CONVEX_DEPLOY_KEY",
        value: sealedDeployKey,
        target: "github",
      });
      await ctx.db.insert("appSecrets", {
        appId,
        name: "API_TOKEN",
        value: sealedApiToken,
        target: "convex",
      });
    });

    const actionCtx = {
      runQuery: (fn: unknown, args: unknown) => t.query(fn as never, args as never),
      runMutation: (fn: unknown, args: unknown) => t.mutation(fn as never, args as never),
      runAction: (fn: unknown, args: unknown) => t.action(fn as never, args as never),
    } as unknown as ActionCtx;

    let scenario: "convex_500" | "github_403" = "convex_500";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/app/installations/101")
        return Response.json({
          id: 101,
          app_slug: GITHUB_APP_NAME,
          suspended_at: null,
          repository_selection: "all",
          account: { type: "Organization", login: "acme" },
        });
      if (url === "https://api.github.com/app/installations/101/access_tokens")
        return Response.json({ token: "ghs_tok" });
      if (url === "https://api.github.com/repos/acme/orbit/actions/secrets/public-key") {
        if (scenario === "github_403")
          return Response.json({ message: "Forbidden" }, { status: 403 });
        return Response.json({ key_id: "kid_1", key: pubKey });
      }
      if (
        url === "https://api.github.com/repos/acme/orbit/actions/secrets/CONVEX_DEPLOY_KEY" &&
        method === "PUT"
      )
        return new Response(null, { status: 204 });
      if (url === "https://prod-orbit.convex.cloud/api/v1/update_environment_variables") {
        if (scenario === "convex_500")
          return Response.json({ message: "internal failure" }, { status: 500 });
        return Response.json({});
      }
      return Response.json({ message: "unexpected" }, { status: 404 });
    }) as typeof fetch;

    let errA: unknown;
    try {
      await runAppSync(actionCtx, userId, appId);
    } catch (err) {
      errA = err;
    }
    expect(errA).toBeInstanceOf(HttpError);
    expect((errA as HttpError).status).toBe(502);
    expect((errA as HttpError).data).toContain("(Succeeded: GitHub (1).)");

    scenario = "github_403";
    let errB: unknown;
    try {
      await runAppSync(actionCtx, userId, appId);
    } catch (err) {
      errB = err;
    }
    expect(errB).toBeInstanceOf(ConvexError);
    expect(errB).not.toBeInstanceOf(HttpError);
    expect((errB as ConvexError<string>).data).toContain("(Succeeded: Convex (1).)");
  });

  test("gates TestFlight and Play GitHub secrets on linked stores and syncs them once connected", async () => {
    // 1. Pure resolveLinkedStores invariants
    expect(resolveLinkedStores(null, [])).toEqual({ apple: false, play: false });
    expect(
      resolveLinkedStores(
        {
          appleStore: { bundleId: "com.acme.offx", emailToken: "tok_a" },
          playStore: { packageName: "com.acme.offx", emailToken: "tok_p" },
        },
        [
          { store: "apple", state: { kind: "unlinked", identifier: "com.acme.offx" } },
          { store: "play", state: { kind: "unlinked", identifier: "com.acme.offx" } },
        ],
      ),
    ).toEqual({ apple: false, play: false });
    expect(
      resolveLinkedStores(
        {
          appleStore: { bundleId: "com.acme.offx", externalId: "673999" },
          playStore: { packageName: "com.acme.offx" },
        },
        [
          {
            store: "apple",
            state: {
              kind: "error",
              identifier: "com.acme.offx",
              externalId: "673999",
              errorMessage: "transient 503",
              failedAt: 1000,
            },
          },
          {
            store: "play",
            state: {
              kind: "error",
              identifier: "com.acme.offx",
              externalId: "com.acme.offx",
              errorMessage: "transient 503",
              failedAt: 1000,
            },
          },
        ],
      ),
    ).toEqual({ apple: true, play: true });
    // Mismatched externalId fails closed
    expect(
      resolveLinkedStores(
        {
          appleStore: { bundleId: "com.acme.offx", externalId: "673999" },
          playStore: { packageName: "com.acme.other" },
        },
        [
          {
            store: "apple",
            state: {
              kind: "connected",
              identifier: "com.acme.offx",
              externalId: "999999",
              snapshotJson: "{}",
              syncedAt: 1000,
            },
          },
          {
            store: "play",
            state: {
              kind: "connected",
              identifier: "com.acme.offx",
              externalId: "com.acme.offx",
              snapshotJson: "{}",
              syncedAt: 1000,
            },
          },
        ],
      ),
    ).toEqual({ apple: false, play: false });

    // 2. End-to-end runAppSync + syncStoreGithubSecrets with mocked GitHub Secrets API
    await sodium.ready;
    const pubKey = sodium.to_base64(
      sodium.crypto_box_keypair().publicKey,
      sodium.base64_variants.ORIGINAL,
    );
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makePkcs8Base64();

    const t = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    await seedAccount(t, userId);

    const sealedApiKey = await sealSecret(
      userId,
      SCOPES.appleApiKey,
      "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----",
    );
    const sealedIosCert = await sealSecret(
      userId,
      SCOPES.appleIosCert,
      JSON.stringify({ p12: "aW9zLXAxMg==", password: "ios-pw" }),
    );
    const sealedMacCert = await sealSecret(
      userId,
      SCOPES.appleMacosCert,
      JSON.stringify({ p12: "bWFjLXAxMg==", password: "mac-pw" }),
    );
    const sealedPlaySa = await sealSecret(
      userId,
      SCOPES.play,
      JSON.stringify({
        type: "service_account",
        client_email: "ci@acme.iam.gserviceaccount.com",
        private_key: "-----BEGIN PRIVATE KEY-----\nplay\n-----END PRIVATE KEY-----",
      }),
    );
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      await ctx.db.patch("connections", conn!._id, {
        apple: {
          issuerId: "11111111-1111-1111-1111-111111111111",
          keyId: "ABCDE12345",
          apiKey: sealedApiKey,
          iosCert: { sha1: "a".repeat(40), expiresAt: Date.now() + 86_400_000, p12: sealedIosCert },
        },
        play: { clientEmail: "ci@acme.iam.gserviceaccount.com", serviceAccount: sealedPlaySa },
      });
    });

    const appId = await seedReadyApp(t, userId, "offx", 888, ["web", "ios", "android"]);
    const sealedKeystore = await sealSecret(
      userId,
      SCOPES.appKeystore(appId),
      JSON.stringify({ base64: "a3M=", password: "ks-pw" }),
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("appConnections", {
        appId,
        androidKeystore: { alias: "upload", keystore: sealedKeystore },
        // Unlinked placeholders must NOT trigger GitHub store secret sync
        appleStore: { bundleId: "com.acme.offx", emailToken: "tok_a" },
        playStore: { packageName: "com.acme.offx", emailToken: "tok_p" },
      });
    });

    const putSecrets: string[] = [];
    const deletedSecrets: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/app/installations/101")
        return Response.json({
          id: 101,
          app_slug: GITHUB_APP_NAME,
          suspended_at: null,
          repository_selection: "all",
          account: { type: "Organization", login: "acme" },
        });
      if (url === "https://api.github.com/app/installations/101/access_tokens")
        return Response.json({ token: "ghs_tok" });
      if (url === "https://api.github.com/repos/acme/offx/actions/secrets/public-key")
        return Response.json({ key_id: "kid_1", key: pubKey });
      const secretMatch =
        /^https:\/\/api\.github\.com\/repos\/acme\/offx\/actions\/secrets\/([^/]+)$/.exec(url);
      if (secretMatch) {
        if (method === "PUT") putSecrets.push(secretMatch[1]!);
        if (method === "DELETE") deletedSecrets.push(secretMatch[1]!);
        return new Response(null, { status: 204 });
      }
      return Response.json({ message: `unexpected ${method} ${url}` }, { status: 404 });
    }) as typeof fetch;

    const actionCtx = {
      runQuery: (fn: unknown, args: unknown) => t.query(fn as never, args as never),
      runMutation: (fn: unknown, args: unknown) => t.mutation(fn as never, args as never),
      runAction: (fn: unknown, args: unknown) => t.action(fn as never, args as never),
    } as unknown as ActionCtx;

    // Unlinked app: only Android upload keystore is synced; zero Apple/Play store delivery secrets
    const initialSync = await runAppSync(actionCtx, userId, appId);
    expect(initialSync.githubSynced.sort()).toEqual([
      "ANDROID_KEYSTORE_BASE64",
      "ANDROID_KEYSTORE_PASSWORD",
      "ANDROID_KEY_ALIAS",
    ]);
    expect(deletedSecrets).toEqual([]);

    // syncStoreGithubSecrets fails closed while unlinked
    const unlinkedApple = await t.action(internal.connections.internal.syncStoreGithubSecrets, {
      userId,
      appId,
      store: "apple",
    });
    expect(unlinkedApple).toEqual({ synced: [], skippedReason: "store_not_linked" });
    const unlinkedPlay = await t.action(internal.connections.internal.syncStoreGithubSecrets, {
      userId,
      appId,
      store: "play",
    });
    expect(unlinkedPlay).toEqual({ synced: [], skippedReason: "store_not_linked" });

    // Link Apple store + verify syncStoreGithubSecrets pushes all 5 TestFlight secrets (respecting custom overrides)
    const customOverride = await sealSecret(
      userId,
      SCOPES.appSecret(appId, "APP_STORE_CONNECT_KEY_ID"),
      "CUSTOMKEY1",
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("appSecrets", {
        appId,
        name: "APP_STORE_CONNECT_KEY_ID",
        value: customOverride,
        target: "github",
      });
    });
    const applePersisted = await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "apple",
      identifier: "com.acme.offx",
      status: "connected",
      externalId: "673999",
      snapshotJson: "{}",
      appleStoreConn: { bundleId: "com.acme.offx", externalId: "673999", emailToken: "tok_a" },
      source: "api",
    });
    expect(applePersisted).toBe(true);

    // Seed corrupt unrelated secrets (macosCert, appleAuth, googleAuth, androidPush) to verify
    // scoped store sync never decrypts unrelated settings.
    await t.run(async (ctx) => {
      const account = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      await ctx.db.patch("connections", account!._id, {
        apple: {
          ...account!.apple!,
          macosCert: {
            identity: "Developer ID Application: Broken",
            expiresAt: Date.now() + 86_400_000,
            p12: "corrupt-macos-cert",
          },
        },
      });
      const conn = await ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique();
      await ctx.db.patch("appConnections", conn!._id, {
        appleAuth: {
          servicesId: "com.acme.offx.signin",
          teamId: "TEAM123456",
          keyId: "AUTHKEY123",
          privateKey: "corrupt-apple-auth",
        },
        googleAuth: {
          clientId: "google-client-id",
          clientSecret: "corrupt-google-auth",
        },
        androidPush: {
          projectId: "proj-1",
          projectNumber: "123",
          androidAppId: "1:123:android:abc",
          packageName: "com.acme.offx",
          googleServicesJson: "corrupt-google-services",
        },
      });
    });

    putSecrets.length = 0;
    const syncedApple = await t.action(internal.connections.internal.syncStoreGithubSecrets, {
      userId,
      appId,
      store: "apple",
    });
    expect(syncedApple.synced.sort()).toEqual([
      "APPLE_APP_ID",
      "APP_STORE_CONNECT_ISSUER_ID",
      "APP_STORE_CONNECT_PRIVATE_KEY",
      "IOS_DISTRIBUTION_P12_BASE64",
      "IOS_DISTRIBUTION_P12_PASSWORD",
    ]);

    // Link Play store + verify syncStoreGithubSecrets pushes GOOGLE_PLAY_SERVICE_ACCOUNT & keystore
    // without touching GOOGLE_SERVICES_JSON or corrupt googleAuth
    const playPersisted = await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId,
      store: "play",
      identifier: "com.acme.offx",
      status: "connected",
      externalId: "com.acme.offx",
      snapshotJson: "{}",
      playStoreConn: { packageName: "com.acme.offx", emailToken: "tok_p" },
      source: "api",
    });
    expect(playPersisted).toBe(true);

    putSecrets.length = 0;
    const syncedPlay = await t.action(internal.connections.internal.syncStoreGithubSecrets, {
      userId,
      appId,
      store: "play",
    });
    expect(syncedPlay.synced.sort()).toEqual([
      "ANDROID_KEYSTORE_BASE64",
      "ANDROID_KEYSTORE_PASSWORD",
      "ANDROID_KEY_ALIAS",
      "GOOGLE_PLAY_SERVICE_ACCOUNT",
    ]);
    expect(deletedSecrets).toEqual([]);

    // macOS notarization still syncs on an unlinked iOS+macOS app without syncing IOS_DISTRIBUTION_P12_*
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", userId))
        .unique();
      await ctx.db.patch("connections", conn!._id, {
        apple: {
          ...conn!.apple!,
          macosCert: {
            identity: "Developer ID Application: Acme",
            expiresAt: Date.now() + 86_400_000,
            p12: sealedMacCert,
          },
        },
      });
    });
    const macAppId = await seedReadyApp(t, userId, "offx-mac", 889, ["web", "ios", "macos"]);
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/app/installations/101")
        return Response.json({
          id: 101,
          app_slug: GITHUB_APP_NAME,
          suspended_at: null,
          repository_selection: "all",
          account: { type: "Organization", login: "acme" },
        });
      if (url === "https://api.github.com/app/installations/101/access_tokens")
        return Response.json({ token: "ghs_tok" });
      if (url === "https://api.github.com/repos/acme/offx-mac/actions/secrets/public-key")
        return Response.json({ key_id: "kid_1", key: pubKey });
      if (
        /^https:\/\/api\.github\.com\/repos\/acme\/offx-mac\/actions\/secrets\/[^/]+$/.test(url) &&
        method === "PUT"
      )
        return new Response(null, { status: 204 });
      return Response.json({ message: `unexpected ${method} ${url}` }, { status: 404 });
    }) as typeof fetch;

    const macSync = await runAppSync(actionCtx, userId, macAppId);
    expect(macSync.githubSynced.sort()).toEqual([
      "APP_STORE_CONNECT_ISSUER_ID",
      "APP_STORE_CONNECT_KEY_ID",
      "APP_STORE_CONNECT_PRIVATE_KEY",
      "MACOS_DEVELOPER_ID_P12_BASE64",
      "MACOS_DEVELOPER_ID_P12_PASSWORD",
      "MACOS_SIGNING_IDENTITY",
    ]);

    // Linked iOS app also syncs APPLE_APP_ID on runAppSync (while unlinked macOS app above did not)
    const linkedIosAppId = await seedReadyApp(t, userId, "offx-ios", 890, ["web", "ios"]);
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: linkedIosAppId,
      store: "apple",
      identifier: "com.acme.offxios",
      status: "connected",
      externalId: "6805446871",
      snapshotJson: "{}",
      appleStoreConn: {
        bundleId: "com.acme.offxios",
        externalId: "6805446871",
        emailToken: "tok_i",
      },
      source: "api",
    });
    const linkedIosDeleted: string[] = [];
    const linkedIosPut: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/repos/acme/offx-ios/actions/secrets/public-key")
        return Response.json({ key_id: "kid_1", key: pubKey });
      const iosSecret =
        /^https:\/\/api\.github\.com\/repos\/acme\/offx-ios\/actions\/secrets\/([^/]+)$/.exec(url);
      if (iosSecret) {
        if (method === "PUT") linkedIosPut.push(iosSecret[1]!);
        if (method === "DELETE") linkedIosDeleted.push(iosSecret[1]!);
        return new Response(null, { status: 204 });
      }
      return prevFetch(input, init);
    }) as typeof fetch;
    const linkedIosSync = await runAppSync(actionCtx, userId, linkedIosAppId);
    expect(linkedIosSync.githubSynced).toContain("APPLE_APP_ID");
    expect(linkedIosSync.derivedSynced).toContain("APPLE_APP_ID");
    expect(linkedIosDeleted).toEqual([]);

    // Linked macOS-only app (never synced APPLE_APP_ID by Disposabl) must NEVER delete an unmanaged GitHub APPLE_APP_ID
    const linkedMacOnlyId = await seedReadyApp(t, userId, "offx-mac-only", 891, ["web", "macos"]);
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: linkedMacOnlyId,
      store: "apple",
      identifier: "com.acme.offxmaconly",
      status: "connected",
      externalId: "6805446872",
      snapshotJson: "{}",
      appleStoreConn: {
        bundleId: "com.acme.offxmaconly",
        externalId: "6805446872",
        emailToken: "tok_m",
      },
      source: "api",
    });
    const macOnlyDeleted: string[] = [];
    const beforeMacOnlyFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/repos/acme/offx-mac-only/actions/secrets/public-key")
        return Response.json({ key_id: "kid_1", key: pubKey });
      const m =
        /^https:\/\/api\.github\.com\/repos\/acme\/offx-mac-only\/actions\/secrets\/([^/]+)$/.exec(
          url,
        );
      if (m) {
        if (method === "DELETE") macOnlyDeleted.push(m[1]!);
        return new Response(null, { status: 204 });
      }
      return beforeMacOnlyFetch(input, init);
    }) as typeof fetch;
    const macOnlySync = await runAppSync(actionCtx, userId, linkedMacOnlyId);
    expect(macOnlySync.githubSynced).not.toContain("APPLE_APP_ID");
    expect(macOnlyDeleted).toEqual([]);

    // Dropping "ios" from an app where Disposabl synced APPLE_APP_ID reconciles stale APPLE_APP_ID via GitHub DELETE once
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", linkedIosAppId, { platforms: ["web"] });
    });
    linkedIosPut.length = 0;
    linkedIosDeleted.length = 0;
    const droppedIosSync = await runAppSync(actionCtx, userId, linkedIosAppId);
    expect(droppedIosSync.githubSynced).toContain("APPLE_APP_ID");
    expect(linkedIosDeleted).toEqual(["APPLE_APP_ID"]);

    // Subsequent runAppSync does not repeatedly DELETE once appleAppIdSynced is cleared
    linkedIosDeleted.length = 0;
    const droppedIosRepeat = await runAppSync(actionCtx, userId, linkedIosAppId);
    expect(droppedIosRepeat.githubSynced).not.toContain("APPLE_APP_ID");
    expect(linkedIosDeleted).toEqual([]);

    // Convex-only custom APPLE_APP_ID must NOT block tracking derived GitHub APPLE_APP_ID lifecycle
    const convexOnlyAppleAppId = await seedReadyApp(t, userId, "offx-cx-apple", 892, [
      "web",
      "ios",
    ]);
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: convexOnlyAppleAppId,
      store: "apple",
      identifier: "com.acme.offxcx",
      status: "connected",
      externalId: "6805446873",
      snapshotJson: "{}",
      appleStoreConn: {
        bundleId: "com.acme.offxcx",
        externalId: "6805446873",
        emailToken: "tok_c",
      },
      source: "api",
    });
    const sealedConvexOnly = await sealSecret(
      userId,
      SCOPES.appSecret(convexOnlyAppleAppId, "APPLE_APP_ID"),
      "convex-only-val",
    );
    const sealedCxDeployKey = await sealSecret(
      userId,
      SCOPES.appSecret(convexOnlyAppleAppId, "CONVEX_DEPLOY_KEY"),
      "prod:offx-cx-apple|tok",
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("appSecrets", {
        appId: convexOnlyAppleAppId,
        name: "APPLE_APP_ID",
        value: sealedConvexOnly,
        target: "convex",
      });
      await ctx.db.insert("appSecrets", {
        appId: convexOnlyAppleAppId,
        name: "CONVEX_DEPLOY_KEY",
        value: sealedCxDeployKey,
        target: "github",
      });
    });
    const cxOnlyDeleted: string[] = [];
    const beforeCxOnlyFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (url === "https://api.github.com/repos/acme/offx-cx-apple/actions/secrets/public-key")
        return Response.json({ key_id: "kid_1", key: pubKey });
      const m =
        /^https:\/\/api\.github\.com\/repos\/acme\/offx-cx-apple\/actions\/secrets\/([^/]+)$/.exec(
          url,
        );
      if (m) {
        if (method === "DELETE") cxOnlyDeleted.push(m[1]!);
        return new Response(null, { status: 204 });
      }
      if (url.includes("/create_deploy_key"))
        return Response.json({ deployKey: "prod:offx-cx-apple|tok" });
      if (url.includes("/api/v1/update_environment_variables"))
        return new Response(null, { status: 200 });
      return beforeCxOnlyFetch(input, init);
    }) as typeof fetch;
    await runAppSync(actionCtx, userId, convexOnlyAppleAppId);
    const cxConnAfterPut = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", convexOnlyAppleAppId))
        .unique(),
    );
    expect(cxConnAfterPut?.appleStore?.appleAppIdSynced).toBe(true);

    // Dropping "ios" deletes GitHub APPLE_APP_ID and clears appleAppIdSynced even with Convex-only secret
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", convexOnlyAppleAppId, { platforms: ["web"] });
    });
    await runAppSync(actionCtx, userId, convexOnlyAppleAppId);
    expect(cxOnlyDeleted).toEqual(["APPLE_APP_ID"]);
    const cxConnAfterDel = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", convexOnlyAppleAppId))
        .unique(),
    );
    expect(cxConnAfterDel?.appleStore?.appleAppIdSynced).toBeUndefined();

    // Custom GitHub APPLE_APP_ID override is preserved even when appleAppIdSynced was previously true
    await t.mutation(internal.connections.internal.setAppleAppIdSynced, {
      appId: linkedIosAppId,
      synced: true,
    });
    const customAppleIdOverride = await sealSecret(
      userId,
      SCOPES.appSecret(linkedIosAppId, "APPLE_APP_ID"),
      "9999999999",
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("appSecrets", {
        appId: linkedIosAppId,
        name: "APPLE_APP_ID",
        value: customAppleIdOverride,
        target: "github",
      });
    });
    linkedIosPut.length = 0;
    linkedIosDeleted.length = 0;
    const customOverrideSync = await runAppSync(actionCtx, userId, linkedIosAppId);
    expect(customOverrideSync.customSynced).toContain("APPLE_APP_ID");
    expect(linkedIosPut).toContain("APPLE_APP_ID");
    expect(linkedIosDeleted).toEqual([]);
  });

  test("connectStoreNode auto-syncs GitHub secrets, degrades GitHub errors to warnings, and syncStoreNode skips GitHub writes for collaborators", async () => {
    await sodium.ready;
    const kp = sodium.crypto_box_keypair();
    const pubKey = sodium.to_base64(kp.publicKey, sodium.base64_variants.ORIGINAL);
    process.env.GITHUB_CLIENT_ID = "123456";
    process.env.GITHUB_APP_PRIVATE_KEY = await makePkcs8Base64();

    const { privateKey: appleEcKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const applePem = appleEcKey.export({ type: "pkcs8", format: "pem" }).toString();

    const t = setupTest();
    const ownerId = await t.run((ctx) => ctx.db.insert("users", {}));
    const collabId = await t.run((ctx) =>
      ctx.db.insert("users", { provider: "google", verifiedEmail: "collab@acme.dev" }),
    );
    await seedAccount(t, ownerId);

    const sealedApiKey = await sealSecret(ownerId, SCOPES.appleApiKey, applePem);
    const sealedIosCert = await sealSecret(
      ownerId,
      SCOPES.appleIosCert,
      JSON.stringify({ p12: "aW9zLXAxMg==", password: "ios-pw" }),
    );
    await t.run(async (ctx) => {
      const conn = await ctx.db
        .query("connections")
        .withIndex("by_userId", (q) => q.eq("userId", ownerId))
        .unique();
      await ctx.db.patch("connections", conn!._id, {
        apple: {
          issuerId: "11111111-1111-1111-1111-111111111111",
          keyId: "APPLEKEY1",
          apiKey: sealedApiKey,
          iosCert: { sha1: "aabb", expiresAt: Date.now() + 86_400_000, p12: sealedIosCert },
        },
      });
    });

    const appOkId = await seedReadyApp(t, ownerId, "orbit-ok", 901, ["web", "ios"]);
    const appWarnId = await seedReadyApp(t, ownerId, "orbit-warn", 902, ["web", "ios"]);
    const appCollabId = await seedReadyApp(t, ownerId, "orbit-collab", 903, ["web", "ios"]);
    const appOwnerSyncId = await seedReadyApp(t, ownerId, "orbit-owner-sync", 904, ["web", "ios"]);

    await t.run(async (ctx) => {
      await ctx.db.insert("appMembers", {
        appId: appCollabId,
        email: "collab@acme.dev",
        role: "write",
        invitedBy: ownerId,
        invitedAt: Date.now(),
      });
    });
    for (const [linkedAppId, bundleId, externalId] of [
      [appCollabId, "com.acme.orbitcollab", "6740000003"],
      [appOwnerSyncId, "com.acme.orbitowner", "6740000004"],
    ] as const) {
      await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
        appId: linkedAppId,
        store: "apple",
        identifier: bundleId,
        status: "connected",
        externalId,
        snapshotJson: "{}",
        appleStoreConn: {
          bundleId,
          externalId,
          emailToken: `tok_${externalId}`,
          appleAppIdSynced: true,
        },
        source: "api",
      });
    }

    const appsByBundle: Record<string, { id: string; name: string; bundleId: string }> = {
      "com.acme.orbitok": { id: "6740000001", name: "Orbit OK", bundleId: "com.acme.orbitok" },
      "com.acme.orbitwarn": {
        id: "6740000002",
        name: "Orbit Warn",
        bundleId: "com.acme.orbitwarn",
      },
      "com.acme.orbitcollab": {
        id: "6740000003",
        name: "Orbit Collab",
        bundleId: "com.acme.orbitcollab",
      },
      "com.acme.orbitowner": {
        id: "6740000004",
        name: "Orbit Owner",
        bundleId: "com.acme.orbitowner",
      },
    };
    const appsById = Object.fromEntries(Object.values(appsByBundle).map((a) => [a.id, a]));

    let failGithubPut = false;
    const putSecrets: Array<{ repo: string; name: string }> = [];
    const deletedSecrets: Array<{ repo: string; name: string }> = [];
    const githubRequests: string[] = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(urlStr);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();

      if (url.hostname === "api.appstoreconnect.apple.com") {
        if (url.pathname === "/v1/apps" && method === "GET") {
          const bundleId = url.searchParams.get("filter[bundleId]") ?? "";
          const app = appsByBundle[bundleId];
          return Response.json({
            data: app
              ? [
                  {
                    type: "apps",
                    id: app.id,
                    attributes: {
                      name: app.name,
                      bundleId: app.bundleId,
                      sku: app.id,
                      primaryLocale: "en-US",
                    },
                  },
                ]
              : [],
          });
        }
        const appDetail = /^\/v1\/apps\/([^/]+)$/.exec(url.pathname);
        if (appDetail && method === "GET") {
          const app = appsById[appDetail[1]!];
          return Response.json({
            data: {
              type: "apps",
              id: app!.id,
              attributes: {
                name: app!.name,
                bundleId: app!.bundleId,
                sku: app!.id,
                primaryLocale: "en-US",
              },
            },
          });
        }
        if (url.pathname === "/v1/webhooks" && method === "POST") {
          return Response.json({ data: { type: "webhooks", id: "wh-1" } }, { status: 201 });
        }
        return Response.json({ data: [] });
      }

      if (url.hostname === "api.github.com") {
        githubRequests.push(`${method} ${url.pathname}`);
        if (url.pathname === "/app/installations/101")
          return Response.json({
            id: 101,
            app_slug: GITHUB_APP_NAME,
            suspended_at: null,
            repository_selection: "all",
            account: { type: "Organization", login: "acme" },
          });
        if (url.pathname === "/app/installations/101/access_tokens")
          return Response.json({ token: "ghs_tok" });
        if (/^\/repos\/acme\/[^/]+\/actions\/secrets\/public-key$/.test(url.pathname))
          return Response.json({ key_id: "kid_1", key: pubKey });
        const secretMatch = /^\/repos\/acme\/([^/]+)\/actions\/secrets\/([^/]+)$/.exec(
          url.pathname,
        );
        if (secretMatch && (method === "PUT" || method === "DELETE")) {
          if (failGithubPut) {
            return Response.json({ message: "GitHub actions unavailable" }, { status: 500 });
          }
          if (method === "PUT") putSecrets.push({ repo: secretMatch[1]!, name: secretMatch[2]! });
          if (method === "DELETE")
            deletedSecrets.push({ repo: secretMatch[1]!, name: secretMatch[2]! });
          return new Response(null, { status: 204 });
        }
      }

      return Response.json({ message: `unexpected ${method} ${urlStr}` }, { status: 404 });
    }) as typeof fetch;

    // 1. connectStoreNode auto-syncs all 6 Apple secrets (TestFlight + APPLE_APP_ID Smart App Banner) on connect
    const connectOk = await t.action(internal.publish.actions.connectStoreNode, {
      userId: ownerId,
      appId: appOkId,
      store: "apple",
      identifier: "com.acme.orbitok",
    });
    expect(connectOk.ok).toBe(true);
    expect(connectOk.status).toBe("connected");
    expect(connectOk.externalId).toBe("6740000001");
    expect(connectOk.githubSyncWarning).toBeUndefined();
    expect(connectOk.githubSynced?.sort()).toEqual([
      "APPLE_APP_ID",
      "APP_STORE_CONNECT_ISSUER_ID",
      "APP_STORE_CONNECT_KEY_ID",
      "APP_STORE_CONNECT_PRIVATE_KEY",
      "IOS_DISTRIBUTION_P12_BASE64",
      "IOS_DISTRIBUTION_P12_PASSWORD",
    ]);
    expect(
      putSecrets
        .filter((p) => p.repo === "orbit-ok")
        .map((p) => p.name)
        .sort(),
    ).toEqual([
      "APPLE_APP_ID",
      "APP_STORE_CONNECT_ISSUER_ID",
      "APP_STORE_CONNECT_KEY_ID",
      "APP_STORE_CONNECT_PRIVATE_KEY",
      "IOS_DISTRIBUTION_P12_BASE64",
      "IOS_DISTRIBUTION_P12_PASSWORD",
    ]);

    // 2. connectStoreNode preserves connected store link & returns warning if GitHub secret sync fails
    failGithubPut = true;
    const connectWarn = await t.action(internal.publish.actions.connectStoreNode, {
      userId: ownerId,
      appId: appWarnId,
      store: "apple",
      identifier: "com.acme.orbitwarn",
    });
    expect(connectWarn.ok).toBe(true);
    expect(connectWarn.status).toBe("connected");
    expect(connectWarn.externalId).toBe("6740000002");
    expect(connectWarn.githubSynced).toBeUndefined();
    expect(connectWarn.githubSyncWarning).toBeTruthy();
    const warnStore = await t.run((ctx) =>
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", appWarnId).eq("store", "apple"))
        .unique(),
    );
    expect(warnStore?.state.kind).toBe("connected");
    const warnEvents = await t.run((ctx) =>
      ctx.db
        .query("publishEvents")
        .withIndex("by_app_time", (q) => q.eq("appId", appWarnId))
        .collect(),
    );
    expect(
      warnEvents.some(
        (e) => e.kind === "error" && e.title.includes("GitHub Actions secret sync failed"),
      ),
    ).toBe(true);

    // 3. Collaborator syncStoreNode refreshes linked store with ZERO GitHub API writes
    failGithubPut = false;
    putSecrets.length = 0;
    githubRequests.length = 0;
    const collabSync = await t.action(internal.publish.actions.syncStoreNode, {
      userId: collabId,
      appId: appCollabId,
      store: "apple",
    });
    expect(collabSync.ok).toBe(true);
    expect(collabSync.syncedStores).toEqual(["apple"]);
    expect(collabSync.errors).toEqual([]);
    expect(putSecrets).toEqual([]);
    expect(githubRequests).toEqual([]);

    // 4. Owner syncStoreNode attempts GitHub sync and surfaces GitHub failure in errors
    failGithubPut = true;
    const ownerSyncWarn = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appOwnerSyncId,
      store: "apple",
    });
    expect(ownerSyncWarn.ok).toBe(false);
    expect(ownerSyncWarn.syncedStores).toEqual(["apple"]);
    expect(ownerSyncWarn.errors).toHaveLength(1);
    expect(ownerSyncWarn.errors[0]).toContain("apple:");

    // 5. Stale unlink cleanup exits cleanly without pushing secrets if store was concurrently re-linked
    failGithubPut = false;
    putSecrets.length = 0;
    deletedSecrets.length = 0;
    githubRequests.length = 0;
    const relinkGuard = await t.action(internal.connections.internal.syncStoreGithubSecrets, {
      userId: ownerId,
      appId: appOkId,
      store: "apple",
      clearUnlinkedAppleAppId: true,
    });
    expect(relinkGuard).toEqual({ synced: [], skippedReason: "store_relinked" });
    expect(githubRequests).toEqual([]);

    // 6. Losing a previously verified Apple app on refresh deletes stale APPLE_APP_ID on GitHub,
    // even if "ios" was already dropped from platforms before unlink
    await t.run(async (ctx) => {
      await ctx.db.patch("apps", appOkId, { platforms: ["web"] });
    });
    putSecrets.length = 0;
    deletedSecrets.length = 0;
    delete appsByBundle["com.acme.orbitok"];
    const unlinkedOwner = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appOkId,
      store: "apple",
    });
    expect(unlinkedOwner.ok).toBe(true);
    expect(deletedSecrets).toEqual([{ repo: "orbit-ok", name: "APPLE_APP_ID" }]);

    // Custom APPLE_APP_ID override is preserved when a previously verified Apple app unlinks
    const customOverrideVal = await sealSecret(
      ownerId,
      SCOPES.appSecret(appOwnerSyncId, "APPLE_APP_ID"),
      "8888888888",
    );
    await t.run(async (ctx) => {
      await ctx.db.insert("appSecrets", {
        appId: appOwnerSyncId,
        name: "APPLE_APP_ID",
        value: customOverrideVal,
        target: "github",
      });
    });
    deletedSecrets.length = 0;
    delete appsByBundle["com.acme.orbitowner"];
    const unlinkedCustom = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appOwnerSyncId,
      store: "apple",
    });
    expect(unlinkedCustom.ok).toBe(true);
    expect(deletedSecrets).toEqual([]);

    // Collaborator sync when verified Apple app disappears does NOT touch GitHub,
    // and persists cleanup pending so the next owner sync reconciles stale APPLE_APP_ID
    githubRequests.length = 0;
    deletedSecrets.length = 0;
    delete appsByBundle["com.acme.orbitcollab"];
    const unlinkedCollab = await t.action(internal.publish.actions.syncStoreNode, {
      userId: collabId,
      appId: appCollabId,
      store: "apple",
    });
    expect(unlinkedCollab.ok).toBe(true);
    expect(githubRequests).toEqual([]);
    expect(deletedSecrets).toEqual([]);

    // Next owner syncStoreNode cleans up the pending APPLE_APP_ID and clears the flag
    const ownerReconcile = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appCollabId,
      store: "apple",
    });
    expect(ownerReconcile.ok).toBe(true);
    expect(deletedSecrets).toEqual([{ repo: "orbit-collab", name: "APPLE_APP_ID" }]);

    // Subsequent owner syncStoreNode does NOT re-delete once cleanup flag is cleared
    deletedSecrets.length = 0;
    const ownerRepeat = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appCollabId,
      store: "apple",
    });
    expect(ownerRepeat.ok).toBe(true);
    expect(deletedSecrets).toEqual([]);
    // 7. Partial batch failure where APPLE_APP_ID PUT succeeds while another secret fails still records
    // appleAppIdSynced so subsequent unlink cleans up the saved APPLE_APP_ID
    const appPartialId = await seedReadyApp(t, ownerId, "orbit-partial", 905, ["web", "ios"]);
    appsByBundle["com.acme.orbitpartial"] = {
      id: "6740000005",
      name: "Orbit Partial",
      bundleId: "com.acme.orbitpartial",
    };
    appsById["6740000005"] = appsByBundle["com.acme.orbitpartial"]!;
    const prevBatchFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const urlStr =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(urlStr);
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      if (
        url.hostname === "api.github.com" &&
        url.pathname ===
          "/repos/acme/orbit-partial/actions/secrets/APP_STORE_CONNECT_PRIVATE_KEY" &&
        method === "PUT"
      ) {
        return Response.json({ message: "transient failure" }, { status: 500 });
      }
      return prevBatchFetch(input, init);
    }) as typeof fetch;
    const partialConnect = await t.action(internal.publish.actions.connectStoreNode, {
      userId: ownerId,
      appId: appPartialId,
      store: "apple",
      identifier: "com.acme.orbitpartial",
    });
    expect(partialConnect.ok).toBe(true);
    expect(partialConnect.githubSyncWarning).toBeTruthy();
    const partialConn = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appPartialId))
        .unique(),
    );
    expect(partialConn?.appleStore?.appleAppIdSynced).toBe(true);

    // Unlinking orbit-partial now cleans up the partially-synced APPLE_APP_ID
    deletedSecrets.length = 0;
    delete appsByBundle["com.acme.orbitpartial"];
    const partialUnlink = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appPartialId,
      store: "apple",
    });
    expect(partialUnlink.ok).toBe(true);
    expect(deletedSecrets).toEqual([{ repo: "orbit-partial", name: "APPLE_APP_ID" }]);

    // 8. setSecret writing a GitHub APPLE_APP_ID override clears appleAppIdSynced so removing it locally
    // (syncRemote: false) does not let a later unlink delete the user's GitHub-only secret
    const appOverrideId = await seedReadyApp(t, ownerId, "orbit-override", 906, ["web", "ios"]);
    await t.mutation(internal.publish.internal.upsertStoreStateInternal, {
      appId: appOverrideId,
      store: "apple",
      identifier: "com.acme.orbitoverride",
      status: "connected",
      externalId: "6740000006",
      snapshotJson: "{}",
      appleStoreConn: {
        bundleId: "com.acme.orbitoverride",
        externalId: "6740000006",
        emailToken: "tok_6",
        appleAppIdSynced: true,
      },
      source: "api",
    });
    await t.action(internal.connections.internal.setSecret, {
      userId: ownerId,
      appId: appOverrideId,
      name: "APPLE_APP_ID",
      value: "7777777777",
      target: "github",
      sync: true,
    });
    const overrideConn = await t.run((ctx) =>
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appOverrideId))
        .unique(),
    );
    expect(overrideConn?.appleStore?.appleAppIdSynced).toBeUndefined();
    await t.action(internal.connections.internal.removeSecret, {
      userId: ownerId,
      appId: appOverrideId,
      name: "APPLE_APP_ID",
      syncRemote: false,
    });
    deletedSecrets.length = 0;
    const unlinkAfterOverride = await t.action(internal.publish.actions.syncStoreNode, {
      userId: ownerId,
      appId: appOverrideId,
      store: "apple",
    });
    expect(unlinkAfterOverride.ok).toBe(true);
    expect(deletedSecrets).toEqual([]);
  });
});

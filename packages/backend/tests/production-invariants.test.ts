import rateLimiterTest from "@convex-dev/rate-limiter/test";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { afterEach, beforeEach, describe, expect, test, vi } from "bun:test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric } from "convex/server";
import { ConvexError, v } from "convex/values";
import sodium from "libsodium-wrappers";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import type { ActionCtx } from "../convex/_generated/server";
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
});

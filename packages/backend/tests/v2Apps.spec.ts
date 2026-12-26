import { generateKeyPairSync } from "node:crypto";
import { advanceTime, listHistoryOf, register as registerStateMachines } from "@convex-dev/state-machines/test";
import workpoolTest from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { defineSchema, queryGeneric } from "convex/server";
import { v } from "convex/values";
import sodium from "libsodium-wrappers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { sealSecret } from "../convex/lib/core";
import schema from "../convex/schema";
import { V2_APP_RETRY_DELAYS_MS } from "../convex/v2/apps/machine";
import { SCOPES } from "../convex/v2/lib/crypto";
import { githubRepoMarker } from "../convex/v2/lib/github";

const modules = import.meta.glob(["../convex/**/*.{ts,js}", "!../convex/components/**"]);

const TEST_SITE_URL = "https://some.convex.site";
const TEST_ENCRYPTION_KEY = btoa("0123456789abcdef0123456789abcdef");

function makeTestRsaKeyBase64(): string {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return pem.replace(/-----[^-]+-----|\s+/g, "");
}

function jsonRes(body: unknown, status = 200, url = "https://api.github.com/") {
  const res = new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
  Object.defineProperty(res, "url", { value: url });
  return res;
}

function setupTest() {
  const t = convexTest(schema, modules);
  const stateMachines = registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  return { t, stateMachines };
}

async function seedConnections(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  opts?: { github?: boolean; convex?: boolean; googleAuth?: boolean },
) {
  const withGh = opts?.github ?? true;
  const withCx = opts?.convex ?? true;
  const cxToken = await sealSecret(userId, "convex:42", "team:acme-team|secret-token");
  const googleSecret = opts?.googleAuth ? await sealSecret(userId, SCOPES.googleAuth, "google-secret-1234") : undefined;
  await t.run(async (ctx) => {
    await ctx.db.insert("v2Connections", {
      userId,
      ...(withGh ? { github: { owner: "acme-org", installationId: "101", member: { id: 7, login: "alice" } } } : {}),
      ...(withCx ? { convex: { teamId: 42, teamSlug: "acme-team", accessToken: cxToken } } : {}),
      ...(googleSecret ? { googleAuth: { clientId: "google-client-1234", clientSecret: googleSecret } } : {}),
    });
  });
}

async function drainUntil(
  t: ReturnType<typeof setupTest>["t"],
  check: () => Promise<boolean>,
  maxMs = 30_000,
  stepMs = 500,
) {
  for (let elapsed = 0; elapsed < maxMs; elapsed += stepMs) {
    if (await check()) return;
    vi.advanceTimersByTime(stepMs);
    await t.finishInProgressScheduledFunctions();
  }
}

describe("v2/apps resumable creation state machine", () => {
  const originalFetch = globalThis.fetch;
  const savedEnv: Record<string, string | undefined> = {};
  let ghPublicKeyBase64 = "";

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T12:00:00Z"));
    await sodium.ready;
    ghPublicKeyBase64 = sodium.to_base64(sodium.crypto_box_keypair().publicKey, sodium.base64_variants.ORIGINAL);
    for (const [key, value] of Object.entries({
      CONVEX_SITE_URL: TEST_SITE_URL,
      CONNECTIONS_ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
      GITHUB_CLIENT_ID: "123456",
      GITHUB_CLIENT_SECRET: "gh-secret",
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
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test("fails fast with v2/connections/startFlow guidance when GitHub or Convex is missing", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    await expect(authed.mutation(api.v2.apps.index.startCreate, { name: "Orbit App" })).rejects.toThrow(
      /v2\/connections\/startFlow.*github/i,
    );

    await seedConnections(t, userId, { github: true, convex: false });
    await expect(authed.mutation(api.v2.apps.index.startCreate, { name: "Orbit App" })).rejects.toThrow(
      /v2\/connections\/startFlow.*convex/i,
    );
  });

  test("happy path: GitHub 422 slug collision auto-bumps slug & packageName, writes keys ahead, and skips Android keystore for web-only", async () => {
    const { t, stateMachines } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId, { googleAuth: true });

    const createdRepos: string[] = [];
    const pushedGithubSecrets: string[] = [];
    const pushedConvexEnv: string[] = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") {
        return jsonRes({ token: "ghs_install_token" }, 201, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { name: string };
        createdRepos.push(body.name);
        if (body.name === "orbit") {
          return jsonRes({ message: "Repository creation failed.", errors: [{ field: "name", code: "already_exists" }] }, 422, url);
        }
        return jsonRes({ id: 9001, name: body.name, private: true, owner: { login: "acme-org" } }, 201, url);
      }
      if (url === "https://api.github.com/repos/acme-org/orbit") {
        // Unrelated empty private repo created by a teammate (even right now!) without Disposabl's appId marker -> must NOT be adopted
        return jsonRes(
          { id: 8888, name: "orbit", private: true, size: 0, description: null, created_at: new Date().toISOString(), owner: { login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.convex.dev/v1/teams/42/projects") return jsonRes([], 200, url);
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        return jsonRes({ projectId: 5001, deploymentName: "happy-orbit-123" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/happy-orbit-123/create_deploy_key") {
        return jsonRes({ deployKey: "prod:happy-orbit-123|deploy-secret" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5001/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:orbit-2|preview-secret" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) {
        return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      }
      if (url.includes("/actions/secrets/")) {
        pushedGithubSecrets.push(url.split("/").pop()!);
        return new Response(null, { status: 204 });
      }
      if (url === "https://happy-orbit-123.convex.cloud/api/v1/update_environment_variables") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { changes: Array<{ name: string }> };
        pushedConvexEnv.push(...body.changes.map((c) => c.name));
        return jsonRes({}, 200, url);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    // 1. Android + auth app -> creates keystore, OTA key, deploy keys, syncs Google OAuth
    const started = await authed.mutation(api.v2.apps.index.startCreate, {
      name: "Orbit",
      platforms: ["android"],
      features: ["authentication"],
      idempotencyKey: "req-orbit-1",
    });
    expect(started.status).toBe("creating_github");
    expect(started.slug).toBe("orbit");

    // Idempotent duplicate call returns the exact same app row
    const deduped = await authed.mutation(api.v2.apps.index.startCreate, {
      name: "Orbit",
      platforms: ["android"],
      features: ["authentication"],
      idempotencyKey: "req-orbit-1",
    });
    expect(deduped.appId).toBe(started.appId);

    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "ready");
    const ready = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(ready?.status).toBe("ready");
    expect(ready?.slug).toBe("orbit-2");
    expect(ready?.packageName).toBe("com.acmeorg.orbit2");
    expect(ready?.github).toEqual({ owner: "acme-org", installationId: "101", repoName: "orbit-2", repositoryId: 9001 });
    expect(ready?.convex).toEqual({
      teamId: 42,
      projectId: 5001,
      deploymentName: "happy-orbit-123",
      siteUrl: "https://happy-orbit-123.convex.site",
    });
    expect(ready?.url).toBe("https://orbit-2.disposabl.xyz");
    expect(createdRepos).toEqual(["orbit", "orbit-2"]);
    expect(await t.query(api.gateway.index.resolve, { hostname: "orbit-2.disposabl.xyz" })).toEqual({
      origin: "https://happy-orbit-123.convex.site",
    });

    // Verify write-ahead secrets + Android keystore
    const appConn = await t.run((ctx) =>
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", started.appId)).unique(),
    );
    expect(appConn?.androidKeystore?.alias).toBe("upload");
    expect(pushedGithubSecrets.sort()).toEqual([
      "ANDROID_KEYSTORE_BASE64",
      "ANDROID_KEYSTORE_PASSWORD",
      "ANDROID_KEY_ALIAS",
      "CONVEX_DEPLOY_KEY",
      "CONVEX_DEPLOY_KEY_PREVIEW",
      "OTA_SIGNING_KEY_PEM",
    ]);
    expect(pushedConvexEnv.sort()).toEqual(["AUTH_GOOGLE_CLIENT_ID", "AUTH_GOOGLE_CLIENT_SECRET"]);

    const history = await listHistoryOf(t, stateMachines, "v2App", started.appId);
    expect(history.map((h) => `${h.from}->${h.to}:${h.event}`)).toEqual([
      "start->creating_github:START",
      "creating_github->creating_github:GITHUB_SLUG_TAKEN",
      "creating_github->creating_convex:GITHUB_CREATED",
      "creating_convex->creating_convex:MARK_CONVEX_PROGRESS",
      "creating_convex->syncing_secrets:CONVEX_CREATED",
      "syncing_secrets->ready:SECRETS_SYNCED",
    ]);

    // 2. Web-only app must NOT generate an Android keystore
    const webApp = await authed.mutation(api.v2.apps.index.startCreate, { name: "Web Only" });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: webApp.appId }))?.status === "ready");
    const webConn = await t.run((ctx) =>
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", webApp.appId)).unique(),
    );
    expect(webConn).toBeNull();
  });

  test("maps Convex 40-project limit 1:1 to convex_project_limit and resumes without recreating GitHub", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId);

    let githubCreates = 0;
    let convexLimitHit = true;

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        githubCreates++;
        return jsonRes({ id: 9002, name: "limit-app", private: true, owner: { login: "acme-org" } }, 201, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/projects") {
        // Even if a teammate creates a project named "limit-app" while paused in needs_attention, recovery must NOT adopt it!
        return jsonRes([{ id: 9999, name: "limit-app", createTime: Date.now() }], 200, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        if (convexLimitHit) {
          return jsonRes({ code: "ProjectLimitReached", message: "Free teams are limited to 40 projects." }, 403, url);
        }
        return jsonRes({ projectId: 5002, deploymentName: "limit-app-42" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/limit-app-42/create_deploy_key") {
        return jsonRes({ deployKey: "prod:limit-app-42|key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5002/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:limit-app|pkey" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const started = await authed.mutation(api.v2.apps.index.startCreate, { name: "Limit App" });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "needs_attention");

    const paused = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(paused?.status).toBe("needs_attention");
    expect(paused?.error?.stage).toBe("creating_convex");
    expect(paused?.error?.code).toBe("convex_project_limit");
    expect(paused?.error?.message).toContain("40 projects");
    expect(paused?.error?.message).toContain("Delete an unused Convex project");
    expect(paused?.github?.repositoryId).toBe(9002);
    expect(githubCreates).toBe(1);

    // User deletes a Convex project and resumes -> picks up straight at creating_convex!
    convexLimitHit = false;
    await authed.mutation(api.v2.apps.index.retryCreate, { appId: started.appId });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "ready");

    const finished = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(finished?.status).toBe("ready");
    expect(finished?.convex?.projectId).toBe(5002);
    expect(githubCreates).toBe(1); // NEVER recreated GitHub repo!
  });

  test("auto-resumes transient failures via retry_wait timer and auto-wakes paused apps on v2ConnectionFlow completion", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId);

    let githubCreates = 0;
    let convexCreates = 0;
    let deployKeyMints = 0;
    let tokenExpired = true;
    let failSecretSync = true;

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") {
        if (tokenExpired) return jsonRes({ message: "Invalid token" }, 401, url);
        return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        githubCreates++;
        return jsonRes({ id: 9003, name: "resilient-app", private: true, owner: { login: "acme-org" } }, 201, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/projects") return jsonRes([], 200, url);
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        convexCreates++;
        return jsonRes({ projectId: 5003, deploymentName: "resilient-42" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/resilient-42/create_deploy_key") {
        deployKeyMints++;
        return jsonRes({ deployKey: "prod:resilient-42|key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5003/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:resilient-app|pkey" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) {
        if (failSecretSync) return jsonRes({ message: "Service Unavailable" }, 503, url);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    // 1. Fails pre-repo with revoked Convex token -> needs_attention
    const started = await authed.mutation(api.v2.apps.index.startCreate, { name: "Resilient App" });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "needs_attention");
    const afterAuthFail = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(afterAuthFail?.status).toBe("needs_attention");
    expect(afterAuthFail?.error?.code).toBe("convex_auth_revoked");
    expect(githubCreates).toBe(0);

    // 2. Completing a v2ConnectionFlow for Convex automatically wakes the paused app!
    tokenExpired = false;
    const flowId = await t.mutation(internal.v2.connections.internal.createFlow, {
      userId,
      provider: "convex",
      stateHash: "hash-resume",
      expected: (await t.run((ctx) => ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique()))!.convex!.accessToken,
    });
    await t.mutation(internal.v2.connections.internal.claimFlow, { provider: "convex", stateHash: "hash-resume" });
    const freshToken = await sealSecret(userId, "convex:42", "team:acme-team|fresh-token");
    await t.mutation(internal.v2.connections.internal.saveFlow, {
      flowId,
      connection: { convex: { teamId: 42, teamSlug: "acme-team", accessToken: freshToken } },
    });

    // Wait for Workpool's 3 fast retries on 503 during syncing_secrets to land in retry_wait
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "retry_wait");
    const waiting = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(waiting?.status).toBe("retry_wait");
    expect(waiting?.error?.stage).toBe("syncing_secrets");
    expect(githubCreates).toBe(1);
    expect(convexCreates).toBe(1);
    expect(deployKeyMints).toBe(1); // Write-ahead keys were NOT re-minted across retries!

    // 3. GitHub recovers -> AUTO_RETRY timer fires automatically at nextRetryAt and finishes!
    failSecretSync = false;
    await advanceTime(t, V2_APP_RETRY_DELAYS_MS[0] + 2_000);
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "ready");

    const done = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(done?.status).toBe("ready");
    expect(githubCreates).toBe(1);
    expect(convexCreates).toBe(1);
    expect(deployKeyMints).toBe(1);
  });

  test("recovers lost GitHub/Convex create responses on retryCount=0, retries preview-key 503, and enforces opSeq key fencing", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId);

    let ghCreateAttempts = 0;
    let ghCreateDescription = "";
    let cxCreateAttempts = 0;
    let cxProjectListCalls = 0;
    let cxDepLookups = 0;
    let previewKeyAttempts = 0;
    const pushedGithubSecrets: string[] = [];

    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { description?: string };
        ghCreateDescription = body.description ?? "";
        ghCreateAttempts++;
        if (ghCreateAttempts === 1) {
          // Simulates repo created on GitHub with this appId's description marker, then response dropped (504)
          return jsonRes({ message: "Gateway Timeout" }, 504, url);
        }
        return jsonRes({ message: "Repository creation failed.", errors: [{ field: "name", code: "already_exists" }] }, 422, url);
      }
      if (url === "https://api.github.com/repos/acme-org/recover-me") {
        // Repo carries this exact appId's marker from attempt 1 -> adopted instead of bumping slug
        return jsonRes(
          { id: 9100, name: "recover-me", private: true, size: 0, description: ghCreateDescription, created_at: new Date().toISOString(), owner: { login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.convex.dev/v1/teams/42/projects") {
        cxProjectListCalls++;
        return jsonRes([], 200, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        cxCreateAttempts++;
        // Project created on Convex, but returns without deploymentName so deployment lookup fails transiently
        return jsonRes({ projectId: 5100 }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5100/deployment?defaultProd=true") {
        cxDepLookups++;
        if (cxDepLookups === 1) {
          // First lookup fails with 503; Workpool retries while retryCount is STILL 0 and resolves pendingProjectId directly
          return jsonRes({ message: "Temporarily unavailable" }, 503, url);
        }
        return jsonRes({ name: "recovered-5100" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/recovered-5100/create_deploy_key") {
        return jsonRes({ deployKey: "prod:recovered-5100|prod-key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5100/create_preview_deploy_key") {
        previewKeyAttempts++;
        if (previewKeyAttempts === 1) return jsonRes({ message: "Rate limited" }, 429, url);
        return jsonRes({ previewDeployKey: "preview:acme-team:recover-me|prev-key" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) {
        pushedGithubSecrets.push(url.split("/").pop()!);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const started = await authed.mutation(api.v2.apps.index.startCreate, { name: "Recover Me" });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "ready");

    const done = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(done?.status).toBe("ready");
    expect(done?.slug).toBe("recover-me"); // Adopted existing repo via appId marker, did NOT bump to recover-me-2
    expect(ghCreateDescription).toBe(githubRepoMarker(started.appId));
    expect(done?.github?.repositoryId).toBe(9100);
    expect(done?.convex?.projectId).toBe(5100);
    expect(cxCreateAttempts).toBe(1); // Never called create_project a second time
    expect(cxProjectListCalls).toBe(0); // Resolved exact convexPendingProjectId directly without name-matching
    expect(previewKeyAttempts).toBe(2); // Retried 429 instead of silently dropping preview key
    expect(pushedGithubSecrets).toContain("CONVEX_DEPLOY_KEY_PREVIEW");

    // Stale opSeq write must be rejected without overwriting saved keys
    const staleWrite = await t.mutation(internal.v2.apps.internal.saveGeneratedKeys, {
      appId: started.appId,
      opSeq: 1,
      secrets: [{ name: "OTA_SIGNING_KEY_PEM", value: "stale-overwrite", target: "github" }],
    });
    expect(staleWrite).toBe(false);
  });

  test("clears stale convexPendingProjectId when a partially created Convex project was deleted while paused", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId);

    let cxCreates = 0;
    let project5300Deleted = false;

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        return jsonRes({ id: 9300, name: "deleted-proj", private: true, owner: { login: "acme-org" } }, 201, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        cxCreates++;
        if (cxCreates === 1) return jsonRes({ projectId: 5300 }, 200, url); // no deploymentName -> saves pendingProjectId=5300
        return jsonRes({ projectId: 5301, deploymentName: "fresh-5301" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5300/deployment?defaultProd=true") {
        if (!project5300Deleted) return jsonRes({ message: "Forbidden" }, 403, url); // pauses in needs_attention with pendingProjectId=5300
        return jsonRes({ message: "Project not found" }, 404, url); // user deleted 5300 while paused
      }
      if (url === "https://api.convex.dev/v1/deployments/fresh-5301/create_deploy_key") {
        return jsonRes({ deployKey: "prod:fresh-5301|key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5301/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:deleted-proj|pkey" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const started = await authed.mutation(api.v2.apps.index.startCreate, { name: "Deleted Proj" });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "needs_attention");
    expect(cxCreates).toBe(1);

    // User deletes project 5300 on Convex and retries -> clears stale pendingProjectId and creates 5301 cleanly!
    project5300Deleted = true;
    await authed.mutation(api.v2.apps.index.retryCreate, { appId: started.appId });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "ready");
    const done = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(done?.status).toBe("ready");
    expect(done?.convex?.projectId).toBe(5301);
    expect(cxCreates).toBe(2);
  });

  test("shares slug namespace with legacy apps, retries personal GitHub 503, and cleans up unused iconSvg on idempotent replay", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // Seed personal GitHub account + Convex
    const userToken = await sealSecret(userId, "github:7", "ghu_personal_tok");
    const cxToken = await sealSecret(userId, "convex:42", "team:acme-team|secret-token");
    await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId,
        github: { owner: "alice", installationId: "101", member: { id: 7, login: "alice" }, userToken },
        convex: { teamId: 42, teamSlug: "acme-team", accessToken: cxToken },
      });
      // Legacy v1 app already claims "shared-slug"
      await ctx.db.insert("apps", {
        userId,
        name: "Shared Slug",
        slug: "shared-slug",
        platforms: ["web"],
        githubOwner: "alice",
        githubRepoName: "shared-slug",
        githubRepositoryId: 7001,
        convexProjectId: 7002,
      });
    });

    let userCheckAttempts = 0;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "User", id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/user") {
        userCheckAttempts++;
        if (userCheckAttempts === 1) return jsonRes({ message: "Service Unavailable" }, 503, url);
        return jsonRes({ id: 7, login: "alice" }, 200, url);
      }
      if (url === "https://api.github.com/user/repos") {
        return jsonRes({ id: 9200, name: "shared-slug-2", private: true, owner: { login: "alice" } }, 201, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/projects") return jsonRes([], 200, url);
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        return jsonRes({ projectId: 5200, deploymentName: "shared-slug-2" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/shared-slug-2/create_deploy_key") {
        return jsonRes({ deployKey: "prod:shared-slug-2|key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5200/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:shared-slug-2|pkey" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
    const first = await authed.action(api.v2.apps.index.create, {
      name: "Shared Slug",
      iconSvg: svg,
      idempotencyKey: "dup-icon-key",
      wait: false,
    });
    expect(first.slug).toBe("shared-slug-2"); // Avoided collision with legacy apps table

    // Legacy allocator also sees v2Apps slugs
    const legacyNext = await t.query(internal.apps.internal.nextSlug, {
      userId,
      name: "Shared Slug",
      github: { owner: "alice", installationId: "101", member: { id: 7, login: "alice" }, userToken },
      teamId: 42,
      from: 1,
    });
    expect(legacyNext.slug).toBe("shared-slug-3");

    // Duplicate create with iconSvg must NOT leak an extra _storage blob
    const replay = await authed.action(api.v2.apps.index.create, {
      name: "Shared Slug",
      iconSvg: svg,
      idempotencyKey: "dup-icon-key",
      wait: false,
    });
    expect(replay.appId).toBe(first.appId);
    const storedFiles = await t.run((ctx) => ctx.db.system.query("_storage").collect());
    expect(storedFiles).toHaveLength(1);

    // Personal GitHub 503 on users.getAuthenticated retries automatically instead of pausing as github_auth_revoked
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: first.appId }))?.status === "ready");
    const ready = await authed.query(api.v2.apps.index.get, { appId: first.appId });
    expect(ready?.status).toBe("ready");
    expect(userCheckAttempts).toBe(2);
  });

  test("v2/apps/preflight validates input, GitHub, and Convex in parallel, previews slug/packageName, and warns on repo collision or >=40 Convex projects", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // 1. Disconnected + invalid input -> returns ALL errors together with zero side effects
    const allBad = await authed.action(api.v2.apps.index.preflight, {
      name: "ab",
      iconSvg: "<script>alert(1)</script>",
    });
    expect(allBad.ok).toBe(false);
    expect(allBad.preview).toBeUndefined();
    expect(allBad.checks.input.ok).toBe(false);
    expect(allBad.checks.input.message).toMatch(/3–100 characters/i);
    expect(allBad.checks.input.message).toMatch(/svg/i);
    expect(allBad.checks.github).toMatchObject({ ok: false, errorCode: "github_not_connected" });
    expect(allBad.checks.convex).toMatchObject({ ok: false, errorCode: "convex_not_connected" });
    expect(await t.run((ctx) => ctx.db.query("v2Apps").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.system.query("_storage").collect())).toEqual([]);

    // 2. Connected -> previews slug/packageName/URL, detects GitHub repo collision & 40-project Convex free limit warning
    await seedConnections(t, userId);
    let repoSelection: "all" | "selected" = "all";
    let repoExists = true;
    let convexRevoked = false;
    let ghOutage = false;

    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") {
        return convexRevoked
          ? jsonRes({ message: "Token expired" }, 401, url)
          : jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/projects?limit=100") {
        const items = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, name: `p-${i}`, slug: `p-${i}`, teamId: 42 }));
        return jsonRes({ items, pagination: { hasMore: false, nextCursor: null } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101") {
        if (ghOutage) return jsonRes({ message: "Bad Gateway" }, 502, url);
        return jsonRes(
          { id: 101, app_slug: "disposabl-dev", suspended_at: null, repository_selection: repoSelection, account: { type: "Organization", login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/repos/acme-org/pulse") {
        return repoExists
          ? jsonRes({ id: 700, name: "pulse", private: true, owner: { login: "acme-org" } }, 200, url)
          : jsonRes({ message: "Not Found" }, 404, url);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const readyCheck = await authed.action(api.v2.apps.index.preflight, {
      name: "Pulse",
      platforms: ["android"],
      features: ["payments"],
    });
    expect(readyCheck.ok).toBe(true);
    expect(readyCheck.preview).toEqual({
      name: "Pulse",
      slug: "pulse",
      packageName: "com.acmeorg.pulse",
      url: "https://pulse.disposabl.xyz",
      githubOwner: "acme-org",
      platforms: ["web", "android"],
      features: ["payments", "authentication"],
      slugTakenOnGithub: true,
    });
    expect(readyCheck.checks.convex).toMatchObject({ ok: true, teamId: 42, teamSlug: "acme-team", projectCount: 40, projectCountHasMore: false });
    expect(readyCheck.warnings).toHaveLength(2);
    expect(readyCheck.warnings[0]).toMatch(/acme-org\/pulse already exists/i);
    expect(readyCheck.warnings[1]).toMatch(/40 projects/i);

    // 3. Under selected-repo scope (both org AND personal GitHub App user tokens), a 404 on repos.get must NOT falsely report slugTakenOnGithub: false
    repoSelection = "selected";
    repoExists = false;
    const selectedCheck = await authed.action(api.v2.apps.index.preflight, { name: "Pulse" });
    expect(selectedCheck.ok).toBe(true);
    expect(selectedCheck.preview?.slugTakenOnGithub).toBeUndefined();

    // Verify personal selected-repo installation also keeps slugTakenOnGithub undefined on 404
    const personalUserId = await t.run((ctx) => ctx.db.insert("users", {}));
    const personalAuthed = t.withIdentity({ subject: personalUserId });
    const personalGhTok = await sealSecret(personalUserId, "github:7", "ghu_personal_tok");
    const personalCxTok = await sealSecret(personalUserId, "convex:42", "team:acme-team|secret-token");
    await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId: personalUserId,
        github: { owner: "alice", installationId: "102", member: { id: 7, login: "alice" }, userToken: personalGhTok },
        convex: { teamId: 42, teamSlug: "acme-team", accessToken: personalCxTok },
      });
    });
    const prevFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/app/installations/102") {
        return jsonRes(
          { id: 102, app_slug: "disposabl-dev", suspended_at: null, repository_selection: "selected", account: { type: "User", id: 7, login: "alice" } },
          200,
          url,
        );
      }
      if (url === "https://api.github.com/app/installations/102/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/user") return jsonRes({ id: 7, login: "alice" }, 200, url);
      if (url === "https://api.github.com/repos/alice/pulse") return jsonRes({ message: "Not Found" }, 404, url);
      return prevFetch(input);
    }) as typeof fetch;
    const personalSelected = await personalAuthed.action(api.v2.apps.index.preflight, { name: "Pulse" });
    expect(personalSelected.ok).toBe(true);
    expect(personalSelected.preview?.slugTakenOnGithub).toBeUndefined();
    globalThis.fetch = prevFetch;

    // 4. Connection-only preflight (no name) + transient GitHub 502 alongside revoked Convex 401 -> both reported cleanly
    ghOutage = true;
    convexRevoked = true;
    const partialFail = await authed.action(api.v2.apps.index.preflight, {});
    expect(partialFail.ok).toBe(false);
    expect(partialFail.preview).toBeUndefined();
    expect(partialFail.checks.input.ok).toBe(true);
    expect(partialFail.checks.github).toMatchObject({ ok: false, errorCode: "github_unavailable" });
    expect(partialFail.checks.convex).toMatchObject({ ok: false, errorCode: "convex_auth_revoked" });
  });

  test("v2/apps/create pre-create gate blocks definitive auth/input errors without creating orphan apps or storage blobs, while allowing idempotent replay", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId);

    let ghRevoked = true;
    let cxRevoked = true;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") {
        return cxRevoked ? jsonRes({ message: "Unauthorized" }, 401, url) : jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101") {
        return ghRevoked
          ? jsonRes({ message: "Not Found" }, 404, url)
          : jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        return jsonRes({ id: 9400, name: "gated-app", private: true, owner: { login: "acme-org" } }, 201, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        return jsonRes({ projectId: 5400, deploymentName: "gated-5400" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/gated-5400/create_deploy_key") {
        return jsonRes({ deployKey: "prod:gated-5400|key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5400/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:gated-app|pkey" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';

    // 1. Both GitHub & Convex revoked -> fails immediately with BOTH error codes and creates ZERO apps or icon blobs!
    await expect(
      authed.action(api.v2.apps.index.create, { name: "Gated App", iconSvg: svg, idempotencyKey: "gate-1", wait: false }),
    ).rejects.toThrow(/\[github_auth_revoked\].*\[convex_auth_revoked\]/i);
    expect(await t.run((ctx) => ctx.db.query("v2Apps").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.system.query("_storage").collect())).toEqual([]);

    // 2. Fix both -> create succeeds cleanly
    ghRevoked = false;
    cxRevoked = false;
    const created = await authed.action(api.v2.apps.index.create, {
      name: "Gated App",
      iconSvg: svg,
      idempotencyKey: "gate-1",
      wait: false,
    });
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: created.appId }))?.status === "ready");

    // 3. Idempotent replay MUST still return the existing ready app even if credentials are later revoked!
    ghRevoked = true;
    cxRevoked = true;
    const replayed = await authed.action(api.v2.apps.index.create, {
      name: "Gated App",
      iconSvg: svg,
      idempotencyKey: "gate-1",
      wait: true,
    });
    expect(replayed.appId).toBe(created.appId);
    expect(replayed.status).toBe("ready");
    expect(await t.run((ctx) => ctx.db.system.query("_storage").collect())).toHaveLength(1);
  });

  test("treats GitHub 403 rate limits on org membership checks as transient in preflight and create", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    await seedConnections(t, userId);

    let membershipCalls = 0;
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === "https://api.convex.dev/v1/teams/42/projects?limit=100") return jsonRes({ items: [], pagination: { hasMore: false } }, 200, url);
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        membershipCalls++;
        if (membershipCalls <= 2) {
          const res = new Response(JSON.stringify({ message: "API rate limit exceeded" }), {
            status: 403,
            headers: { "Content-Type": "application/json", "x-ratelimit-remaining": "0", "retry-after": "60" },
          });
          Object.defineProperty(res, "url", { value: url });
          return res;
        }
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/orgs/acme-org/repos") {
        return jsonRes({ id: 9500, name: "rate-limited", private: true, owner: { login: "acme-org" } }, 201, url);
      }
      if (url === "https://api.convex.dev/v1/teams/42/create_project") {
        return jsonRes({ projectId: 5500, deploymentName: "rate-5500" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/deployments/rate-5500/create_deploy_key") {
        return jsonRes({ deployKey: "prod:rate-5500|key" }, 200, url);
      }
      if (url === "https://api.convex.dev/v1/projects/5500/create_preview_deploy_key") {
        return jsonRes({ previewDeployKey: "preview:acme-team:rate-limited|pkey" }, 200, url);
      }
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) return new Response(null, { status: 204 });
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    // 1. Preflight reports github_unavailable (NOT github_permission_denied)
    const pre = await authed.action(api.v2.apps.index.preflight, { name: "Rate Limited" });
    expect(pre.ok).toBe(false);
    expect(pre.checks.github).toMatchObject({ ok: false, errorCode: "github_unavailable" });

    // 2. Create lets transient rate limit through to startCreate so Workpool/state machine retries automatically
    const started = await authed.action(api.v2.apps.index.create, { name: "Rate Limited", wait: false });
    expect(started.status).toBe("creating_github");
    await drainUntil(t, async () => (await authed.query(api.v2.apps.index.get, { appId: started.appId }))?.status === "ready");
    const ready = await authed.query(api.v2.apps.index.get, { appId: started.appId });
    expect(ready?.status).toBe("ready");
    expect(membershipCalls).toBe(3);
  });
});

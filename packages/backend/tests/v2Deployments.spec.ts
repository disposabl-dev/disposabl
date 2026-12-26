import { generateKeyPairSync } from "node:crypto";
import { sign } from "@octokit/webhooks-methods";
import { advanceTime, register as registerStateMachines } from "@convex-dev/state-machines/test";
import workpoolTest from "@convex-dev/workpool/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import sodium from "libsodium-wrappers";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import publishingSchema from "../convex/components/publishing/schema";
import { GITHUB_ACTIONS_ISSUER } from "../convex/constants";
import { sealSecret } from "../convex/v2/lib/core";
import schema from "../convex/schema";
import { V2_DEPLOYMENT_STALE_TIMEOUT_MS } from "../convex/v2/deployments/machine";
import { V2_PREVIEW_ARCHIVE_MS, V2_PREVIEW_PAUSE_RETRY_DELAYS_MS } from "../convex/v2/previews/machine";
import { V2_PREVIEW_DELETE_VERIFY_RETRY_DELAYS_MS } from "../convex/v2/previews/internal";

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
  registerStateMachines(t);
  workpoolTest.register(t, "appProvisioning");
  let fileSeq = 0;
  const deletedFiles: string[] = [];
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      generateUploadUrl: mutationGeneric({
        args: { userId: v.string(), disposition: v.string(), contentType: v.string() },
        handler: async (_ctx, { contentType }) => {
          const fileId = `b2_file_${++fileSeq}`;
          return { method: "PUT", fileId, contentType, url: `https://s3.us-west-004.backblazeb2.com/bucket/${fileId}` };
        },
      }),
      deleteFiles: mutationGeneric({
        args: { fileIds: v.array(v.string()), userId: v.string() },
        handler: async (_ctx, { fileIds }) => {
          deletedFiles.push(...fileIds);
          return fileIds.length;
        },
      }),
    }),
  });
  t.registerComponent("publishing", publishingSchema, {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      purgeApp: mutationGeneric({
        args: { appId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  return { t, deletedFiles };
}

async function seedReadyV2App(
  t: ReturnType<typeof setupTest>["t"],
  userId: Id<"users">,
  opts?: { slug?: string; platforms?: Array<"web" | "ios" | "android" | "macos">; repoId?: number; projectId?: number; siteUrl?: string },
) {
  const slug = opts?.slug ?? "nova";
  const repoId = opts?.repoId ?? 9001;
  const projectId = opts?.projectId ?? 5001;
  const siteUrl = opts?.siteUrl ?? `https://${slug}-prod.convex.site`;
  const cxToken = await sealSecret(userId, "convex:42", "team:acme-team|secret-token");
  const appId = await t.run(async (ctx) => {
    const existingConn = await ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    if (!existingConn) {
      await ctx.db.insert("v2Connections", {
        userId,
        github: { owner: "acme-org", installationId: "101", member: { id: 7, login: "alice" } },
        convex: { teamId: 42, teamSlug: "acme-team", accessToken: cxToken },
      });
    }
    return ctx.db.insert("v2Apps", {
      userId,
      idempotencyKey: `seed-${slug}`,
      name: "Nova",
      platforms: opts?.platforms ?? ["web", "ios"],
      features: [],
      state: {
        kind: "ready",
        slug,
        github: { owner: "acme-org", installationId: "101", repoName: slug, repositoryId: repoId },
        convex: { teamId: 42, projectId, deploymentName: `${slug}-prod`, siteUrl },
        readyAt: Date.now(),
      },
    });
  });
  return { appId, slug, repoId, projectId, siteUrl };
}

describe("v2 apps CRUD, previews, and deployments", () => {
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

  test("v2/deployments + v2/previews: tracks workflow_job webhooks, OIDC uploads, OTA fallback, gateway, feedback, and timeout recovery", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const { appId, repoId } = await seedReadyV2App(t, userId, { slug: "nova", platforms: ["web", "ios", "android"] });

    // 1. Production web job: pending -> building -> success
    const base = { repositoryId: repoId, installationId: "101", commitSha: "aaa111", runId: 100, createdAt: 1_000 };
    expect(
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: { ...base, updatedAt: 1_000, platforms: ["web"], type: "native", status: "pending" },
      }),
    ).toBe(true);
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { ...base, updatedAt: 2_000, platforms: ["web"], type: "native", status: "building" },
    });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { ...base, updatedAt: 3_000, platforms: ["web"], type: "native", status: "success", url: "https://nova-prod.convex.site" },
    });

    // 2. Native iOS build + OIDC artifact upload (via legacy deployments.index.generateUploadUrls fallback!)
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { ...base, updatedAt: 2_000, platforms: ["ios"], type: "native", status: "building" },
    });
    const ghActions = t.withIdentity({
      issuer: GITHUB_ACTIONS_ISSUER,
      event_name: "push",
      ref: "refs/heads/main",
      repository: "acme-org/nova",
      repository_id: String(repoId),
      run_id: "100",
      workflow_ref: "acme-org/nova/.github/workflows/pipeline.yml@refs/heads/main",
      sha: "aaa111",
    });
    const uploads = await ghActions.mutation(api.v2.deployments.index.generateUploadUrls, { platform: "ios", includeSimulator: true });
    expect(uploads.map((u) => u.extension)).toEqual(["ipa", "sim.zip"]);

    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { ...base, updatedAt: 4_000, platforms: ["ios"], type: "native", status: "success" },
    });

    // 3. Subsequent OTA-only iOS release inherits latest native .ipa download URL
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "bbb222", runId: 101, createdAt: 5_000, updatedAt: 6_000, platforms: ["ios"], type: "ota", status: "success" },
    });

    const summary = await authed.query(api.v2.apps.index.getBySlug, { slug: "nova" });
    expect(summary?.app.appId).toBe(appId);
    const webDep = summary?.deployments.find((d) => d.platform === "web");
    const iosDep = summary?.deployments.find((d) => d.platform === "ios");
    expect(webDep?.url).toBe("https://nova.disposabl.xyz");
    expect(iosDep?.type).toBe("ota");
    expect(iosDep?.url).toBe(`${TEST_SITE_URL}/download?file=b2_file_1&app=${appId}`);
    expect(iosDep?.artifacts).toHaveLength(2);

    // 4. Preview job creates v2Preview lazily, publishes on web success, and resolves via gateway + feedback relay
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: repoId,
        installationId: "101",
        commitSha: "ccc333",
        runId: 102,
        createdAt: 7_000,
        updatedAt: 7_000,
        preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
        platforms: ["web"],
        type: "native",
        status: "building",
      },
    });
    expect(await t.query(api.v2.gateway.resolve, { hostname: "nova--feat-cards-42.disposabl.xyz" })).toBeNull();

    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: repoId,
        installationId: "101",
        commitSha: "ccc333",
        runId: 102,
        createdAt: 7_000,
        updatedAt: 8_000,
        preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
        platforms: ["web"],
        type: "native",
        status: "success",
        url: "https://preview-42.convex.site",
      },
    });

    const previews = await authed.query(api.v2.previews.index.list, { appId });
    expect(previews).toHaveLength(1);
    expect(previews[0].preview.status).toBe("published");
    expect(previews[0].preview.siteUrl).toBe("https://preview-42.convex.site");
    expect(previews[0].deployments[0].url).toBe("https://nova--feat-cards-42.disposabl.xyz");

    // Gateway resolves both full hostname and --pr-42 shorthand
    expect(await t.query(api.v2.gateway.resolve, { hostname: "nova--feat-cards-42.disposabl.xyz" })).toEqual({
      origin: "https://preview-42.convex.site",
    });
    expect(await t.query(api.v2.gateway.resolve, { hostname: "nova--pr-42.disposabl.xyz" })).toEqual({
      origin: "https://preview-42.convex.site",
    });

    // Feedback relay resolves both production v2App and preview v2Preview
    const prodFeedback = await t.query(internal.v2.feedbackRelay.resolveTarget, { issuer: "https://nova-prod.convex.cloud" });
    expect(prodFeedback?.githubRepositoryId).toBe(repoId);
    const prevFeedback = await t.query(internal.v2.feedbackRelay.resolveTarget, { issuer: "https://preview-42.convex.cloud" });
    expect(prevFeedback?.githubRepositoryId).toBe(repoId);

    // 5. Stale timeout -> error, followed by late completion webhook -> recovers to success!
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "ddd444", runId: 103, createdAt: 9_000, updatedAt: 9_000, platforms: ["android"], type: "native", status: "building" },
    });
    await advanceTime(t, V2_DEPLOYMENT_STALE_TIMEOUT_MS + 1_000);
    const afterTimeout = (await authed.query(api.v2.deployments.index.list, { appId })).find((d) => d.platform === "android");
    expect(afterTimeout?.status).toBe("error");
    expect(afterTimeout?.errorMessage).toMatch(/timed out/i);

    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "ddd444", runId: 103, createdAt: 9_000, updatedAt: 10_000, platforms: ["android"], type: "native", status: "success" },
    });
    const recovered = (await authed.query(api.v2.deployments.index.list, { appId })).find((d) => d.platform === "android");
    expect(recovered?.status).toBe("success");
  });

  test("v2/apps update lazily generates permanent Android keystore, syncs secrets, and replaces/clears icons", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const { appId } = await seedReadyV2App(t, userId, { slug: "pulse", platforms: ["web"] });

    const pushedGithubSecrets: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) {
        pushedGithubSecrets.push(url.split("/").pop()!);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const svg1 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>';
    const svg2 = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect width="12" height="12"/></svg>';

    // 1. Add Android + icon -> generates Android keystore & syncs secrets
    const updated1 = await authed.action(api.v2.apps.index.update, {
      appId,
      name: "Pulse Mobile",
      platforms: ["android"],
      iconSvg: svg1,
    });
    expect(updated1.name).toBe("Pulse Mobile");
    expect(updated1.platforms).toEqual(["web", "android"]);
    expect(updated1.iconUrl).toBeTruthy();

    const connAfterAdd = await t.run((ctx) =>
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    );
    expect(connAfterAdd?.androidKeystore?.alias).toBe("upload");
    const savedKeystoreCipher = connAfterAdd?.androidKeystore?.keystore;
    expect(pushedGithubSecrets.sort()).toEqual(["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"]);

    // 2. Replace icon & remove Android -> old icon deleted, Android keystore MUST remain permanently!
    const updated2 = await authed.action(api.v2.apps.index.update, {
      appId,
      platforms: ["web"],
      iconSvg: svg2,
    });
    expect(updated2.platforms).toEqual(["web"]);
    expect((await t.run((ctx) => ctx.db.system.query("_storage").collect()))).toHaveLength(1);

    const connAfterRemove = await t.run((ctx) =>
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    );
    expect(connAfterRemove?.androidKeystore?.keystore).toBe(savedKeystoreCipher);

    // 3. Re-adding Android reuses the exact same keystore (never regenerates) & clearIcon removes the last blob
    await authed.action(api.v2.apps.index.update, { appId, platforms: ["android"], clearIcon: true });
    const connAfterReadd = await t.run((ctx) =>
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    );
    expect(connAfterReadd?.androidKeystore?.keystore).toBe(savedKeystoreCipher);
    expect((await t.run((ctx) => ctx.db.system.query("_storage").collect()))).toHaveLength(0);
  });

  test("v2/apps delete removes GitHub repo, Convex project, previews, deployments, B2 files, secrets, and icons", async () => {
    const { t, deletedFiles } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const { appId, repoId, projectId } = await seedReadyV2App(t, userId, { slug: "cleanup", platforms: ["web", "ios"] });

    // Add deployment with B2 artifact + preview + secret + connection
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "aaa111", runId: 200, createdAt: 1_000, updatedAt: 1_000, platforms: ["ios"], type: "native", status: "building" },
    });
    const ghActions = t.withIdentity({
      issuer: GITHUB_ACTIONS_ISSUER,
      event_name: "push",
      ref: "refs/heads/main",
      repository: "acme-org/cleanup",
      repository_id: String(repoId),
      run_id: "200",
      workflow_ref: "acme-org/cleanup/.github/workflows/pipeline.yml@refs/heads/main",
      sha: "aaa111",
    });
    await ghActions.mutation(api.v2.deployments.index.generateUploadUrls, { platform: "ios" });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: repoId,
        installationId: "101",
        commitSha: "bbb222",
        runId: 201,
        createdAt: 2_000,
        updatedAt: 2_000,
        preview: { branch: "refs/heads/feat", slug: "feat" },
        platforms: ["web"],
        type: "native",
        status: "success",
        url: "https://prev-cleanup.convex.site",
      },
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("v2AppSecrets", { appId, name: "MY_KEY", value: "sealed", target: "github" });
      await ctx.db.insert("v2AppConnections", { appId, androidKeystore: { alias: "upload", keystore: "sealed" } });
      await ctx.db.insert("v2PreviewClosures", { appId, branch: "refs/heads/old", closedAt: 1_500 });
    });

    let deletedGhRepo = false;
    let deletedCxProj = false;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === `https://api.convex.dev/v1/projects/${projectId}/delete` && init?.method === "POST") {
        deletedCxProj = true;
        return jsonRes({}, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes({ id: 101, app_slug: "disposabl-dev", suspended_at: null, account: { type: "Organization", login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === `https://api.github.com/repositories/${repoId}`) {
        return jsonRes({ id: repoId, name: "cleanup", owner: { login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/repos/acme-org/cleanup" && init?.method === "DELETE") {
        deletedGhRepo = true;
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }) as typeof fetch;

    const result = await authed.action(api.v2.apps.index.delete, { appId });
    expect(result).toEqual({
      appId,
      deletedGithubRepo: true,
      deletedConvexProject: true,
      deletedPreviews: 1,
      deletedDeployments: 2,
      deletedFiles: 1,
    });
    expect(deletedGhRepo).toBe(true);
    expect(deletedCxProj).toBe(true);
    expect(deletedFiles).toEqual(["b2_file_1"]);
    expect(await authed.query(api.v2.apps.index.list, {})).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("v2AppSecrets").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("v2AppConnections").collect())).toEqual([]);
    expect(await t.run((ctx) => ctx.db.query("v2PreviewClosures").collect())).toEqual([]);
  });

  test("handles retryable update sync, OTA fallback past artifact-less builds, removed-platform completion, reinstalled feedback ID, and selected-repo 404", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const { appId, repoId } = await seedReadyV2App(t, userId, { slug: "edge", platforms: ["web", "ios"] });

    // 1. Update with transient GitHub 503 on first sync -> retrying identical update STILL pushes Android secrets!
    let failFirstSync = true;
    const pushedSecrets: string[] = [];
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes(
          { id: 101, app_slug: "disposabl-dev", suspended_at: null, repository_selection: "selected", account: { type: "Organization", login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === `https://api.github.com/repositories/${repoId}`) return jsonRes({ message: "Not Found" }, 404, url);
      if (url.includes("/actions/secrets/public-key")) return jsonRes({ key_id: "pk_1", key: ghPublicKeyBase64 }, 200, url);
      if (url.includes("/actions/secrets/")) {
        if (failFirstSync) return jsonRes({ message: "Unavailable" }, 503, url);
        pushedSecrets.push(url.split("/").pop()!);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await expect(authed.action(api.v2.apps.index.update, { appId, platforms: ["ios", "android"] })).rejects.toThrow();
    failFirstSync = false;
    await authed.action(api.v2.apps.index.update, { appId, platforms: ["ios", "android"] });
    expect(pushedSecrets.sort()).toEqual(["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"]);

    // 2. Native iOS build #1 has artifact, build #2 succeeds without artifact -> OTA #3 must look past #2 to #1!
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c1", runId: 300, createdAt: 1_000, updatedAt: 1_000, platforms: ["ios"], type: "native", status: "building" },
    });
    const ghActions = t.withIdentity({
      issuer: GITHUB_ACTIONS_ISSUER,
      event_name: "push",
      ref: "refs/heads/main",
      repository: "acme-org/edge",
      repository_id: String(repoId),
      run_id: "300",
      workflow_ref: "acme-org/edge/.github/workflows/pipeline.yml@refs/heads/main",
      sha: "c1",
    });
    await ghActions.mutation(api.v2.deployments.index.generateUploadUrls, { platform: "ios" });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c1", runId: 300, createdAt: 1_000, updatedAt: 2_000, platforms: ["ios"], type: "native", status: "success" },
    });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c2", runId: 301, createdAt: 3_000, updatedAt: 3_000, platforms: ["ios"], type: "native", status: "success" },
    });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c3", runId: 302, createdAt: 4_000, updatedAt: 4_000, platforms: ["ios"], type: "ota", status: "success" },
    });
    const iosDep = (await authed.query(api.v2.deployments.index.list, { appId })).find((d) => d.platform === "ios");
    expect(iosDep?.type).toBe("ota");
    expect(iosDep?.url).toBe(`${TEST_SITE_URL}/download?file=b2_file_1&app=${appId}`);

    // 2b. OTA-only push where skipped native finishes AFTER OTA (and vice versa): skipped native must NEVER shadow OTA!
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c3-ota-first", runId: 3021, createdAt: 4_100, updatedAt: 4_100, platforms: ["ios"], type: "ota", status: "success" },
    });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c3-ota-first", runId: 3021, createdAt: 4_100, updatedAt: 4_200, platforms: ["ios"], type: "native", status: "skipped" },
    });
    const iosAfterSkippedNative = (await authed.query(api.v2.deployments.index.list, { appId })).find((d) => d.platform === "ios");
    expect(iosAfterSkippedNative?.commitSha).toBe("c3-ota-first");
    expect(iosAfterSkippedNative?.type).toBe("ota");
    expect(iosAfterSkippedNative?.status).toBe("success");
    expect(iosAfterSkippedNative?.url).toBe(`${TEST_SITE_URL}/download?file=b2_file_1&app=${appId}`);

    // Same-run skipped native arriving BEFORE building OTA: building OTA wins and preserves native IPA link
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c3-skip-first", runId: 3022, createdAt: 4_300, updatedAt: 4_300, platforms: ["ios"], type: "native", status: "skipped" },
    });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c3-skip-first", runId: 3022, createdAt: 4_300, updatedAt: 4_400, platforms: ["ios"], type: "ota", status: "building" },
    });
    const iosMidOta = (await authed.query(api.v2.deployments.index.list, { appId })).find((d) => d.platform === "ios");
    expect(iosMidOta?.commitSha).toBe("c3-skip-first");
    expect(iosMidOta?.type).toBe("ota");
    expect(iosMidOta?.status).toBe("building");
    expect(iosMidOta?.url).toBe(`${TEST_SITE_URL}/download?file=b2_file_1&app=${appId}`);

    // 3. Removing Android mid-build must STILL complete the already-in-flight build row
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c4", runId: 303, createdAt: 5_000, updatedAt: 5_000, platforms: ["android"], type: "native", status: "building" },
    });
    await authed.action(api.v2.apps.index.update, { appId, platforms: ["ios"] });
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: { repositoryId: repoId, installationId: "101", commitSha: "c4", runId: 303, createdAt: 5_000, updatedAt: 6_000, platforms: ["android"], type: "native", status: "success" },
    });
    const androidRow = await t.run((ctx) =>
      ctx.db
        .query("v2Deployments")
        .withIndex("by_commit", (q) => q.eq("appId", appId).eq("previewId", undefined).eq("commitSha", "c4").eq("platform", "android").eq("type", "native"))
        .unique(),
    );
    expect(androidRow?.state.kind).toBe("success");

    // 4. Delete under selected-repositories scope must NOT treat installation 404 as repo deleted (and must NOT call Convex delete)!
    await expect(authed.action(api.v2.apps.index.delete, { appId })).rejects.toThrow(/selected-repositories scope/i);
    expect(await authed.query(api.v2.apps.index.get, { appId })).not.toBeNull();

    // 5. Reinstalling GitHub App updates installationId in v2Connections -> feedback relay uses the NEW installation ID!
    await t.run(async (ctx) => {
      const conn = await ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
      await ctx.db.patch("v2Connections", conn!._id, {
        github: { ...conn!.github!, installationId: "999" },
      });
    });
    const target = await t.query(internal.v2.feedbackRelay.resolveTarget, { issuer: "https://edge-prod.convex.cloud" });
    expect(target?.installationId).toBe("999");
  });

  test("v2/apps delete checkpoints GitHub deletion before Convex so selected-repo orgs recover from transient Convex 502", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const { appId, repoId, projectId } = await seedReadyV2App(t, userId, { slug: "chkpt", platforms: ["web"] });

    let ghDeleted = false;
    let ghLookups = 0;
    let cxDeleteAttempts = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes(
          { id: 101, app_slug: "disposabl-dev", suspended_at: null, repository_selection: "selected", account: { type: "Organization", login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === `https://api.github.com/repositories/${repoId}`) {
        ghLookups++;
        if (ghDeleted) return jsonRes({ message: "Not Found" }, 404, url);
        return jsonRes({ id: repoId, name: "chkpt", owner: { login: "acme-org" } }, 200, url);
      }
      if (url === "https://api.github.com/repos/acme-org/chkpt" && init?.method === "DELETE") {
        ghDeleted = true;
        return new Response(null, { status: 204 });
      }
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === `https://api.convex.dev/v1/projects/${projectId}/delete` && init?.method === "POST") {
        cxDeleteAttempts++;
        if (cxDeleteAttempts === 1) return jsonRes({ message: "Upstream 502" }, 502, url);
        return jsonRes({}, 200, url);
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }) as typeof fetch;

    // 1. First attempt deletes GitHub repo, checkpoints deleting{githubDeleted:true}, then hits transient Convex 502
    await expect(authed.action(api.v2.apps.index.delete, { appId })).rejects.toThrow(/502/);
    expect(ghDeleted).toBe(true);
    expect(ghLookups).toBe(1);
    expect((await authed.query(api.v2.apps.index.get, { appId }))?.status).toBe("deleting");

    // 2. Retry skips GitHub (does NOT hit selected-repo 404), deletes Convex, and purges local records!
    const res = await authed.action(api.v2.apps.index.delete, { appId });
    expect(res).toMatchObject({ appId, deletedGithubRepo: false, deletedConvexProject: true });
    expect(ghLookups).toBe(1);
    expect(cxDeleteAttempts).toBe(2);
    expect(await authed.query(api.v2.apps.index.get, { appId })).toBeNull();
  });

  test("v2/previews auto-archives after 14 days, retries transient pause 5xx, verifies project ownership, and resumes via Convex unpause", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const { appId, repoId, projectId } = await seedReadyV2App(t, userId, { slug: "arch", platforms: ["web"] });

    let pauseCalls = 0;
    let unpauseCalls = 0;
    let unauthorizedPauseCalls = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.convex.dev/v1/token_details") return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
      if (url === `https://api.convex.dev/v1/projects/${projectId}/list_deployments?deploymentType=preview`) {
        return jsonRes(
          [
            {
              id: 1,
              name: "prev-arch",
              projectId,
              deploymentType: "preview",
              kind: "cloud",
              deploymentUrl: "https://prev-arch.convex.cloud",
            },
            {
              id: 2,
              name: "arch-prod",
              projectId,
              deploymentType: "prod",
              kind: "cloud",
              deploymentUrl: "https://arch-prod.convex.cloud",
            },
            {
              id: 3,
              name: "other-app-prev",
              projectId: projectId + 999,
              deploymentType: "preview",
              kind: "cloud",
              deploymentUrl: "https://other-app-prev.convex.cloud",
            },
          ],
          200,
          url,
        );
      }
      if (url === "https://prev-arch.convex.cloud/api/v1/pause_deployment" && init?.method === "POST") {
        pauseCalls++;
        // First pause attempt hits transient 503 -> must retry via PAUSE_RETRY_DUE
        if (pauseCalls === 1) return jsonRes({ message: "Temporary outage" }, 503, url);
        return jsonRes({}, 200, url);
      }
      if (url === "https://prev-arch.convex.cloud/api/v1/unpause_deployment" && init?.method === "POST") {
        unpauseCalls++;
        return jsonRes({}, 200, url);
      }
      if (url.includes("/pause_deployment") || url.includes("/unpause_deployment")) {
        unauthorizedPauseCalls++;
        return jsonRes({}, 200, url);
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }) as typeof fetch;

    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: repoId,
        installationId: "101",
        commitSha: "aaa111",
        runId: 400,
        createdAt: 1_000,
        updatedAt: 2_000,
        preview: { branch: "refs/pull/99/merge", slug: "feat-99" },
        platforms: ["web"],
        type: "native",
        status: "success",
        url: "https://prev-arch.convex.site",
      },
    });

    const [live] = await authed.query(api.v2.previews.index.list, { appId });
    expect(live.preview.status).toBe("published");
    expect(live.preview.archiveAt).toBeDefined();

    // Advance 14 days -> ARCHIVE_DUE transitions to archiving, first pause hits 503 and schedules PAUSE_RETRY_DUE
    await advanceTime(t, V2_PREVIEW_ARCHIVE_MS + 1_000);
    await t.finishInProgressScheduledFunctions();
    expect(pauseCalls).toBe(1);
    const pendingRetry = await t.run((ctx) => ctx.db.get("v2Previews", live.preview.previewId));
    expect(pendingRetry?.state.kind).toBe("archiving");
    if (pendingRetry?.state.kind === "archiving") {
      expect(pendingRetry.state.pauseRetryAt).toBeGreaterThan(Date.now());
    }

    // Advance past first retry backoff -> PAUSE_RETRY_DUE retries pause, succeeds, and transitions to archived
    await advanceTime(t, V2_PREVIEW_PAUSE_RETRY_DELAYS_MS[0] + 1_000);
    await t.finishInProgressScheduledFunctions();
    expect(pauseCalls).toBe(2);
    const pausedRow = await t.run((ctx) => ctx.db.get("v2Previews", live.preview.previewId));
    expect(pausedRow?.state.kind).toBe("archived");

    expect(await t.query(api.v2.gateway.resolve, { hostname: "arch--feat-99.disposabl.xyz" })).toBeNull();
    expect(await t.query(internal.v2.feedbackRelay.resolveTarget, { issuer: "https://prev-arch.convex.cloud" })).toBeNull();

    // Calling resume verifies project ownership, unpauses Convex, and restores published with a fresh 14-day window
    const resumed = await authed.action(api.v2.previews.index.resume, { previewId: live.preview.previewId });
    expect(unpauseCalls).toBe(1);
    expect(resumed.preview.status).toBe("published");
    expect(resumed.preview.archiveAt).toBeGreaterThan(Date.now());
    expect(await t.query(api.v2.gateway.resolve, { hostname: "arch--feat-99.disposabl.xyz" })).toEqual({
      origin: "https://prev-arch.convex.site",
    });

    // Foreign or prod deployment URLs reported by a workflow MUST NEVER be paused or unpaused!
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: repoId,
        installationId: "101",
        commitSha: "bbb222",
        runId: 401,
        createdAt: 3_000,
        updatedAt: 4_000,
        preview: { branch: "refs/pull/100/merge", slug: "spoof-100" },
        platforms: ["web"],
        type: "native",
        status: "success",
        url: "https://other-app-prev.convex.site",
      },
    });
    const spoofPreview = (await authed.query(api.v2.previews.index.list, { appId })).find((p) => p.preview.slug === "spoof-100")!;
    await advanceTime(t, V2_PREVIEW_ARCHIVE_MS + 1_000);
    await t.finishInProgressScheduledFunctions();
    expect(unauthorizedPauseCalls).toBe(0);
    await expect(authed.action(api.v2.previews.index.resume, { previewId: spoofPreview.preview.previewId })).rejects.toThrow(
      /not found in this app's project/i,
    );
    expect(unauthorizedPauseCalls).toBe(0);
  });

  test("v2/apps delete fences atomic claim, restores retry_wait checkpoint on pre-delete failure, and keeps deleting once remote delete is sent", async () => {
    const { t } = setupTest();
    const userId = await t.run((ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });
    const cxToken = await sealSecret(userId, "convex:42", "team:acme-team|secret-token");

    const retryAppId = await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId,
        github: { owner: "acme-org", installationId: "101", member: { id: 7, login: "alice" } },
        convex: { teamId: 42, teamSlug: "acme-team", accessToken: cxToken },
      });
      return ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "retry-del-1",
        name: "Retryable",
        platforms: ["web"],
        features: [],
        state: {
          kind: "retry_wait",
          slug: "retryable",
          slugAttempt: 1,
          githubOwner: "acme-org",
          githubInstallationId: "101",
          convexTeamId: 42,
          resumeStage: "creating_convex",
          github: { owner: "acme-org", installationId: "101", repoName: "retryable", repositoryId: 7777 },
          retryCount: 1,
          opSeq: 2,
          errorCode: "convex_error",
          errorMessage: "Convex busy",
          nextRetryAt: Date.now() + 60_000,
        },
      });
    });

    let repoAccessible = false;
    let deleteMode: "403" | "502" | "ok" = "403";
    let deleteCalls = 0;
    globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes(
          { id: 101, app_slug: "disposabl-dev", suspended_at: null, repository_selection: "selected", account: { type: "Organization", login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === "https://api.github.com/repositories/7777") {
        return repoAccessible
          ? jsonRes({ id: 7777, name: "retryable", owner: { login: "acme-org" } }, 200, url)
          : jsonRes({ message: "Not Found" }, 404, url);
      }
      if (url === "https://api.github.com/repos/acme-org/retryable" && init?.method === "DELETE") {
        deleteCalls++;
        if (deleteMode === "403") return jsonRes({ message: "Must have admin rights to Repository." }, 403, url);
        if (deleteMode === "502") return jsonRes({ message: "Bad Gateway" }, 502, url);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${init?.method ?? "GET"} ${url}`);
    }) as typeof fetch;

    // 1. Pre-delete rejection (selected-repo 404) MUST restore retry_wait so setup/resume stays recoverable!
    await expect(authed.action(api.v2.apps.index.delete, { appId: retryAppId })).rejects.toThrow(/selected-repositories scope/i);
    const restored = await authed.query(api.v2.apps.index.get, { appId: retryAppId });
    expect(restored?.status).toBe("retry_wait");
    expect(restored?.github?.repositoryId).toBe(7777);
    expect(deleteCalls).toBe(0);

    // 2. Definitive GitHub 403 on DELETE /repos/... (e.g. org policy forbids repo deletion) MUST ALSO restore the app!
    repoAccessible = true;
    await expect(authed.action(api.v2.apps.index.delete, { appId: retryAppId })).rejects.toThrow(/github_permission_denied/i);
    expect(deleteCalls).toBe(1);
    const restoredAfter403 = await authed.query(api.v2.apps.index.get, { appId: retryAppId });
    expect(restoredAfter403?.status).toBe("retry_wait");
    expect(restoredAfter403?.github?.repositoryId).toBe(7777);

    // 3. Active provisioning state cannot be claimed or purged
    const activeAppId = await t.run((ctx) =>
      ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "active-del-1",
        name: "Active",
        platforms: ["web"],
        features: [],
        state: {
          kind: "creating_convex",
          slug: "active-app",
          github: { owner: "acme-org", installationId: "101", repoName: "active-app", repositoryId: 8888 },
          convexTeamId: 42,
          retryCount: 0,
          opSeq: 2,
          deadlineAt: Date.now() + 60_000,
        },
      }),
    );
    await expect(authed.action(api.v2.apps.index.delete, { appId: activeAppId })).rejects.toThrow(/currently in progress/i);
    await expect(
      t.mutation(internal.v2.apps.internal.purgeRecords, { userId, appId: activeAppId, deleteSeq: 1 }),
    ).rejects.toThrow(/deletion state changed/i);

    // 4. Ambiguous 502 on DELETE /repos/... (may have committed remotely) keeps deleting checkpoint with restore cleared!
    deleteMode = "502";
    await expect(authed.action(api.v2.apps.index.delete, { appId: retryAppId })).rejects.toThrow(/retryable|502|deleting repository/i);
    expect(deleteCalls).toBe(2);
    const stuckDeleting = await t.run((ctx) => ctx.db.get("v2Apps", retryAppId));
    expect(stuckDeleting?.state.kind).toBe("deleting");
    if (stuckDeleting?.state.kind === "deleting") {
      expect(stuckDeleting.state.restore).toBeUndefined();
      expect(stuckDeleting.state.githubDeleted).toBe(false);
    }

    // 5. Retrying delete succeeds and purges the app
    deleteMode = "ok";
    const deleted = await authed.action(api.v2.apps.index.delete, { appId: retryAppId });
    expect(deleted).toMatchObject({ appId: retryAppId, deletedGithubRepo: true, deletedConvexProject: false });
    expect(await authed.query(api.v2.apps.index.get, { appId: retryAppId })).toBeNull();

    // 6. Overlapping delete retry while an earlier delete is in-flight clears restore so a 404 cannot roll back a removed repo
    const { appId: overlapAppId, repoId: overlapRepoId } = await seedReadyV2App(t, userId, {
      slug: "overlap",
      repoId: 9123,
      projectId: 5123,
    });
    const claimA = await t.mutation(internal.v2.apps.internal.beginDelete, { userId, appId: overlapAppId });
    expect(claimA.deleteSeq).toBe(1);
    // Request A is mid-DELETE on GitHub (repo gone on GitHub); Request B overlaps and gets selected-repo 404
    globalThis.fetch = vi.fn(async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === "https://api.github.com/app/installations/101") {
        return jsonRes(
          { id: 101, app_slug: "disposabl-dev", suspended_at: null, repository_selection: "selected", account: { type: "Organization", login: "acme-org" } },
          200,
          url,
        );
      }
      if (url === "https://api.github.com/app/installations/101/access_tokens") return jsonRes({ token: "ghs_tok" }, 201, url);
      if (url === "https://api.github.com/orgs/acme-org/memberships/alice") {
        return jsonRes({ state: "active", role: "admin", user: { id: 7, login: "alice" } }, 200, url);
      }
      if (url === `https://api.github.com/repositories/${overlapRepoId}`) return jsonRes({ message: "Not Found" }, 404, url);
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    await expect(authed.action(api.v2.apps.index.delete, { appId: overlapAppId })).rejects.toThrow(/selected-repositories scope/i);
    // App MUST remain in deleting (NOT restored to ready), so Request A's delayed markGithubDeleted succeeds!
    const afterOverlap = await t.run((ctx) => ctx.db.get("v2Apps", overlapAppId));
    expect(afterOverlap?.state.kind).toBe("deleting");
    if (afterOverlap?.state.kind === "deleting") {
      expect(afterOverlap.state.restore).toBeUndefined();
      expect(afterOverlap.state.deleteSeq).toBe(2);
    }
    expect(await t.mutation(internal.v2.apps.internal.markGithubDeleted, { userId, appId: overlapAppId })).toBe(true);
    const afterDelayedA = await t.run((ctx) => ctx.db.get("v2Apps", overlapAppId));
    expect(afterDelayedA?.state.kind).toBe("deleting");
    if (afterDelayedA?.state.kind === "deleting") {
      expect(afterDelayedA.state.githubDeleted).toBe(true);
    }
  });

  test("GitHub /webhooks/github archives previews on pull_request closed and branch delete without polling", async () => {
    const { t } = setupTest();
    const prevSecret = process.env.GITHUB_WEBHOOK_SECRET;
    process.env.GITHUB_WEBHOOK_SECRET = "whsec_preview_test";
    try {
      const userId = await t.run((ctx) => ctx.db.insert("users", {}));
      const authed = t.withIdentity({ subject: userId });
      const { appId, repoId } = await seedReadyV2App(t, userId, { slug: "prism", repoId: 7711, projectId: 8811 });

      const pausedDeployments: string[] = [];
      let branchCheckMode: "exists" | "generic_404" | "transient_429_then_deleted" | "deleted" = "deleted";
      let branchCheckAttempts = 0;
      const branchDeleteCheckedAt = "Sat, 26 Dec 2026 12:05:00 GMT";
      globalThis.fetch = vi.fn(async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        if (url === "https://api.github.com/app/installations/101/access_tokens") {
          return jsonRes({ token: "ghs_tok" }, 201, url);
        }
        if (url === "https://api.github.com/repos/acme-org/prism/branches/feat%2Fcards") {
          branchCheckAttempts++;
          if (branchCheckMode === "exists") {
            return jsonRes({ name: "feat/cards" }, 200, url);
          }
          if (branchCheckMode === "generic_404") {
            return jsonRes({ message: "Not Found" }, 404, url);
          }
          if (branchCheckMode === "transient_429_then_deleted" && branchCheckAttempts === 1) {
            return jsonRes({ message: "API rate limit exceeded" }, 429, url);
          }
          const res = new Response(JSON.stringify({ message: "Branch not found" }), {
            status: 404,
            headers: { "Content-Type": "application/json", Date: branchDeleteCheckedAt },
          });
          Object.defineProperty(res, "url", { value: url });
          return res;
        }
        if (url === "https://api.convex.dev/v1/token_details") {
          return jsonRes({ type: "teamToken", teamId: 42 }, 200, url);
        }
        if (url === "https://api.convex.dev/v1/projects/8811/list_deployments?deploymentType=preview") {
          return jsonRes(
            [
              {
                id: 1,
                name: "preview-pr-42",
                projectId: 8811,
                deploymentType: "preview",
                kind: "cloud",
                deploymentUrl: "https://preview-pr-42.convex.cloud",
              },
              {
                id: 2,
                name: "preview-branch-feat",
                projectId: 8811,
                deploymentType: "preview",
                kind: "cloud",
                deploymentUrl: "https://preview-branch-feat.convex.cloud",
              },
              {
                id: 3,
                name: "preview-pr-55",
                projectId: 8811,
                deploymentType: "preview",
                kind: "cloud",
                deploymentUrl: "https://preview-pr-55.convex.cloud",
              },
              {
                id: 4,
                name: "preview-pr-66",
                projectId: 8811,
                deploymentType: "preview",
                kind: "cloud",
                deploymentUrl: "https://preview-pr-66.convex.cloud",
              },
            ],
            200,
            url,
          );
        }
        if (url.endsWith("/api/v1/pause_deployment")) {
          pausedDeployments.push(url);
          return jsonRes({}, 200, url);
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      const sendWebhook = async (event: string, payload: unknown, signatureOverride?: string) => {
        const raw = JSON.stringify(payload);
        const signature = signatureOverride ?? (await sign("whsec_preview_test", raw));
        return t.fetch("/webhooks/github", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-GitHub-Event": event,
            "X-Hub-Signature-256": signature,
          },
          body: raw,
        });
      };

      // Publish both a PR preview (refs/pull/42/merge) and a branch preview (refs/heads/feat/cards).
      for (const item of [
        { branch: "refs/pull/42/merge", slug: "feat-cards-42", url: "https://preview-pr-42.convex.site", sha: "pr42sha", runId: 201 },
        { branch: "refs/heads/feat/cards", slug: "feat-cards", url: "https://preview-branch-feat.convex.site", sha: "brsha", runId: 202 },
      ]) {
        await t.mutation(internal.v2.deployments.internal.reportJob, {
          event: {
            repositoryId: repoId,
            installationId: "101",
            commitSha: item.sha,
            runId: item.runId,
            createdAt: 1_000,
            updatedAt: 2_000,
            preview: { branch: item.branch, slug: item.slug },
            platforms: ["web"],
            type: "native",
            status: "success",
            url: item.url,
          },
        });
      }

      // Invalid signature is rejected with 401.
      const badSig = await sendWebhook(
        "pull_request",
        { installation: { id: 101 }, repository: { id: repoId }, action: "closed", pull_request: { number: 42 } },
        "sha256=" + "0".repeat(64),
      );
      expect(badSig.status).toBe(401);

      // Non-closed PR action & wrong installation ID do not archive anything.
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 101 },
            repository: { id: repoId },
            action: "opened",
            pull_request: { number: 42 },
          })
        ).status,
      ).toBe(204);
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 999 },
            repository: { id: repoId },
            action: "closed",
            pull_request: { number: 42 },
          })
        ).status,
      ).toBe(204);
      const stillPublished = await authed.query(api.v2.previews.index.list, { appId });
      expect(stillPublished.every((p) => p.preview.status === "published")).toBe(true);

      // Closing PR #42 archives ONLY refs/pull/42/merge and pauses its Convex preview deployment.
      const pr42ClosedAt = new Date("2026-12-26T12:00:00Z").getTime();
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 101 },
            repository: { id: repoId },
            action: "closed",
            pull_request: { number: 42, closed_at: "2026-12-26T12:00:00Z" },
          })
        ).status,
      ).toBe(204);
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      const afterPrClose = await authed.query(api.v2.previews.index.list, { appId });
      const prPreview = afterPrClose.find((p) => p.preview.branch === "refs/pull/42/merge");
      expect(prPreview?.preview.status).toBe("archived");
      expect((await t.run((ctx) => ctx.db.get("v2Previews", prPreview!.preview.previewId)))?.state.kind).toBe("archived");
      expect(afterPrClose.find((p) => p.preview.branch === "refs/heads/feat/cards")?.preview.status).toBe("published");
      expect(pausedDeployments).toEqual(["https://preview-pr-42.convex.cloud/api/v1/pause_deployment"]);

      // Reopening PR #42 starts a new build (queued/building) — this keeps the closedAt watermark intact
      // so a still-in-flight pre-close build finishing BEFORE the reopened build finishes MUST NOT revive the preview!
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr42reopened",
          runId: 204,
          createdAt: pr42ClosedAt + 10_000,
          updatedAt: pr42ClosedAt + 10_000,
          preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
          platforms: ["web"],
          type: "native",
          status: "building",
        },
      });
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr42stale",
          runId: 203,
          createdAt: pr42ClosedAt - 5_000,
          updatedAt: pr42ClosedAt + 11_000,
          preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
          platforms: ["web"],
          type: "native",
          status: "success",
          url: "https://preview-pr-42.convex.site",
        },
      });
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      expect((await t.run((ctx) => ctx.db.get("v2Previews", prPreview!.preview.previewId)))?.state.kind).toBe("archived");
      expect(pausedDeployments).toEqual(["https://preview-pr-42.convex.cloud/api/v1/pause_deployment"]);

      // Once the reopened post-close build (createdAt > closedAt) succeeds, PR #42 republishes cleanly.
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr42reopened",
          runId: 204,
          createdAt: pr42ClosedAt + 10_000,
          updatedAt: pr42ClosedAt + 12_000,
          preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
          platforms: ["web"],
          type: "native",
          status: "success",
          url: "https://preview-pr-42.convex.site",
        },
      });
      expect((await t.run((ctx) => ctx.db.get("v2Previews", prPreview!.preview.previewId)))?.state.kind).toBe("published");

      // A duplicate/redelivered pull_request closed webhook from the earlier close (closedAt <= reopenedAt)
      // MUST NOT re-archive the reopened preview or clear reopenedAt.
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 101 },
            repository: { id: repoId },
            action: "closed",
            pull_request: { number: 42, closed_at: "2026-12-26T12:00:00Z" },
          })
        ).status,
      ).toBe(204);
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      expect((await t.run((ctx) => ctx.db.get("v2Previews", prPreview!.preview.previewId)))?.state.kind).toBe("published");
      const pr42ClosureAfterDup = await t.run((ctx) =>
        ctx.db
          .query("v2PreviewClosures")
          .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", "refs/pull/42/merge"))
          .unique(),
      );
      expect(pr42ClosureAfterDup?.reopenedAt).toBe(pr42ClosedAt + 10_000);

      // A second close happening in the exact same second as a newly started reopened build (closedAt === reopenedAt)
      // MUST archive the preview and keep the inclusive cutoff so that same-second build cannot publish later.
      const pr42SecondBuildAt = pr42ClosedAt + 15_000;
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr42sameSec",
          runId: 2041,
          createdAt: pr42SecondBuildAt,
          updatedAt: pr42SecondBuildAt,
          preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
          platforms: ["web"],
          type: "native",
          status: "building",
        },
      });
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 101 },
            repository: { id: repoId },
            action: "closed",
            pull_request: { number: 42, closed_at: new Date(pr42SecondBuildAt).toISOString() },
          })
        ).status,
      ).toBe(204);
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      expect((await t.run((ctx) => ctx.db.get("v2Previews", prPreview!.preview.previewId)))?.state.kind).toBe("archived");
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr42sameSec",
          runId: 2041,
          createdAt: pr42SecondBuildAt,
          updatedAt: pr42SecondBuildAt + 2_000,
          preview: { branch: "refs/pull/42/merge", slug: "feat-cards-42" },
          platforms: ["web"],
          type: "native",
          status: "success",
          url: "https://preview-pr-42.convex.site",
        },
      });
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      expect((await t.run((ctx) => ctx.db.get("v2Previews", prPreview!.preview.previewId)))?.state.kind).toBe("archived");

      // Race 1: PR #55 closes WHILE its first build is still in progress (pending).
      // The closed pending row is hidden from list/previewCount, and when the pre-close build finishes it pauses immediately.
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr55sha",
          runId: 205,
          createdAt: pr42ClosedAt + 20_000,
          updatedAt: pr42ClosedAt + 20_000,
          preview: { branch: "refs/pull/55/merge", slug: "pending-55" },
          platforms: ["web"],
          type: "native",
          status: "building",
        },
      });
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 101 },
            repository: { id: repoId },
            action: "closed",
            pull_request: { number: 55, closed_at: new Date(pr42ClosedAt + 25_000).toISOString() },
          })
        ).status,
      ).toBe(204);
      const listWhileClosedPending = await authed.query(api.v2.previews.index.list, { appId });
      expect(listWhileClosedPending.some((p) => p.preview.branch === "refs/pull/55/merge")).toBe(false);
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr55sha",
          runId: 205,
          createdAt: pr42ClosedAt + 20_000,
          updatedAt: pr42ClosedAt + 30_000,
          preview: { branch: "refs/pull/55/merge", slug: "pending-55" },
          platforms: ["web"],
          type: "native",
          status: "success",
          url: "https://preview-pr-55.convex.site",
        },
      });
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      const pr55Row = (await authed.query(api.v2.previews.index.list, { appId })).find(
        (p) => p.preview.branch === "refs/pull/55/merge",
      );
      expect(pr55Row?.preview.status).toBe("archived");
      expect(pausedDeployments).toContain("https://preview-pr-55.convex.cloud/api/v1/pause_deployment");

      // Race 2: PR #66 closes BEFORE any workflow_job creates a preview row.
      // No ghost preview row is created on close or pre-close building, and a late pre-close success pauses immediately.
      expect(
        (
          await sendWebhook("pull_request", {
            installation: { id: 101 },
            repository: { id: repoId },
            action: "closed",
            pull_request: { number: 66, closed_at: new Date(pr42ClosedAt + 40_000).toISOString() },
          })
        ).status,
      ).toBe(204);
      expect(
        await t.run((ctx) =>
          ctx.db
            .query("v2Previews")
            .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", "refs/pull/66/merge"))
            .collect(),
        ),
      ).toHaveLength(0);
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr66sha",
          runId: 206,
          createdAt: pr42ClosedAt + 35_000,
          updatedAt: pr42ClosedAt + 36_000,
          preview: { branch: "refs/pull/66/merge", slug: "early-close-66" },
          platforms: ["web"],
          type: "native",
          status: "building",
        },
      });
      expect(
        await t.run((ctx) =>
          ctx.db
            .query("v2Previews")
            .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", "refs/pull/66/merge"))
            .collect(),
        ),
      ).toHaveLength(0);
      await t.mutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repoId,
          installationId: "101",
          commitSha: "pr66sha",
          runId: 206,
          createdAt: pr42ClosedAt + 35_000,
          updatedAt: pr42ClosedAt + 45_000,
          preview: { branch: "refs/pull/66/merge", slug: "early-close-66" },
          platforms: ["web"],
          type: "native",
          status: "success",
          url: "https://preview-pr-66.convex.site",
        },
      });
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      const pr66Row = (await authed.query(api.v2.previews.index.list, { appId })).find(
        (p) => p.preview.branch === "refs/pull/66/merge",
      );
      expect(pr66Row?.preview.status).toBe("archived");
      expect(pausedDeployments).toContain("https://preview-pr-66.convex.cloud/api/v1/pause_deployment");

      // Tag delete and default-branch delete are ignored cleanly.
      const pausedBeforeDeleteChecks = pausedDeployments.length;
      expect(
        (
          await sendWebhook("delete", {
            installation: { id: 101 },
            repository: { id: repoId, default_branch: "main" },
            ref_type: "tag",
            ref: "v1.0.0",
          })
        ).status,
      ).toBe(204);
      expect(
        (
          await sendWebhook("delete", {
            installation: { id: 101 },
            repository: { id: repoId, default_branch: "main" },
            ref_type: "branch",
            ref: "main",
          })
        ).status,
      ).toBe(204);
      expect(pausedDeployments).toHaveLength(pausedBeforeDeleteChecks);

      // If a delayed delete webhook arrives AFTER the branch was already recreated on GitHub (200),
      // or GitHub returns a generic access-revoked 404 ("Not Found"), ignore it so the live preview is untouched.
      for (const mode of ["exists", "generic_404"] as const) {
        branchCheckMode = mode;
        expect(
          (
            await sendWebhook("delete", {
              installation: { id: 101 },
              repository: { id: repoId, default_branch: "main", name: "prism", owner: { login: "acme-org" } },
              ref_type: "branch",
              ref: "feat/cards",
            })
          ).status,
        ).toBe(204);
        await advanceTime(t, 1_000);
        await t.finishInProgressScheduledFunctions();
        expect(
          (await authed.query(api.v2.previews.index.list, { appId })).find(
            (p) => p.preview.branch === "refs/heads/feat/cards",
          )?.preview.status,
        ).toBe("published");
        expect(
          await t.run((ctx) =>
            ctx.db
              .query("v2PreviewClosures")
              .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", "refs/heads/feat/cards"))
              .unique(),
          ),
        ).toBeNull();
      }

      // Deleting branch feat/cards with a transient GitHub 429 on the first verification attempt durably
      // retries in the background, confirms "Branch not found" 404, records GitHub's Date watermark, and pauses Convex.
      branchCheckMode = "transient_429_then_deleted";
      branchCheckAttempts = 0;
      expect(
        (
          await sendWebhook("delete", {
            installation: { id: 101 },
            repository: { id: repoId, default_branch: "main", name: "prism", owner: { login: "acme-org" } },
            ref_type: "branch",
            ref: "feat/cards",
          })
        ).status,
      ).toBe(204);
      // First attempt hits 429 and schedules backoff retry; advance past the first retry delay.
      await advanceTime(t, 1_000);
      await t.finishInProgressScheduledFunctions();
      expect(branchCheckAttempts).toBe(1);
      await advanceTime(t, V2_PREVIEW_DELETE_VERIFY_RETRY_DELAYS_MS[0] + 1_000);
      await t.finishInProgressScheduledFunctions();
      expect(branchCheckAttempts).toBe(2);
      const afterBranchDelete = await authed.query(api.v2.previews.index.list, { appId });
      const branchPreview = afterBranchDelete.find((p) => p.preview.branch === "refs/heads/feat/cards");
      expect(branchPreview?.preview.status).toBe("archived");
      expect((await t.run((ctx) => ctx.db.get("v2Previews", branchPreview!.preview.previewId)))?.state.kind).toBe("archived");
      const branchClosure = await t.run((ctx) =>
        ctx.db
          .query("v2PreviewClosures")
          .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId).eq("branch", "refs/heads/feat/cards"))
          .unique(),
      );
      expect(branchClosure?.closedAt).toBe(Date.parse(branchDeleteCheckedAt));
      expect(pausedDeployments).toEqual([
        "https://preview-pr-42.convex.cloud/api/v1/pause_deployment",
        "https://preview-pr-42.convex.cloud/api/v1/pause_deployment",
        "https://preview-pr-55.convex.cloud/api/v1/pause_deployment",
        "https://preview-pr-66.convex.cloud/api/v1/pause_deployment",
        "https://preview-branch-feat.convex.cloud/api/v1/pause_deployment",
      ]);
    } finally {
      if (prevSecret === undefined) delete process.env.GITHUB_WEBHOOK_SECRET;
      else process.env.GITHUB_WEBHOOK_SECRET = prevSecret;
    }
  });
});

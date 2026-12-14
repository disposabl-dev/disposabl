import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createHmac, generateKeyPairSync } from "node:crypto";
import { defineTestApp } from "convex-test";
import { httpRouter, queryGeneric } from "convex/server";
import * as appsActions from "../convex/apps/actions";
import * as apps from "../convex/apps/index";
import * as appInternal from "../convex/apps/internal";
import * as connections from "../convex/connections/internal";
import * as flows from "../convex/connections/flows";
import * as uploads from "../convex/deployments/index";
import * as deployments from "../convex/deployments/internal";
import { workflowEvent } from "../convex/deployments/github";
import { sealSecret } from "../convex/lib/crypto";
import * as previews from "../convex/previews/index";
import * as previewInternal from "../convex/previews/internal";
import schema from "../convex/schema";
import * as files from "../../disposabl-kit/server/files/lib";
import fileSchema from "../../disposabl-kit/server/files/schema";

const router = httpRouter();
router.route({ path: "/webhooks/github", method: "POST", handler: workflowEvent });

const { api, internal, createTest } = defineTestApp({ schema }).defineModules({
  "apps/actions": appsActions,
  "apps/index": apps,
  "apps/internal": appInternal,
  "connections/flows": flows,
  "connections/internal": connections,
  "deployments/index": uploads,
  "deployments/internal": deployments,
  "previews/index": previews,
  "previews/internal": previewInternal,
  http: { default: router },
});

const webhookSecret = crypto.randomUUID();
const environment = {
  CONVEX_SITE_URL: "https://local.convex.site",
  GITHUB_WEBHOOK_SECRET: webhookSecret,
  GITHUB_CLIENT_ID: "Iv1.test",
  GITHUB_CLIENT_SECRET: "test-secret",
  GITHUB_APP_PRIVATE_KEY: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64"),
  CONVEX_OAUTH_CLIENT_ID: "test-convex",
  CONVEX_OAUTH_CLIENT_SECRET: "test-convex-secret",
  CONNECTIONS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
  R2_BUCKET: "",
  B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  B2_BUCKET: "test-bucket",
  B2_ACCESS_KEY_ID: "test-b2-id",
  B2_SECRET_ACCESS_KEY: "test-b2-secret",
};

const savedEnv = { ...process.env };
const originalFetch = globalThis.fetch;

beforeEach(() => {
  Object.assign(process.env, environment);
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const key of Object.keys(environment)) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

async function setup() {
  const t = createTest({ transactionLimits: true });
  t.registerComponent("files", fileSchema, {
    "_generated/server.js": () => ({}),
    "lib.ts": () => files,
  });
  t.registerComponent("auth", null, {
    "_generated/server.js": () => ({}),
    "public.ts": () => ({
      getSession: queryGeneric({ handler: (_, { sessionId }) => ({ userId: sessionId }) }),
    }),
  });

  const userId = await t.run(({ db }) => db.insert("users", {}));
  const otherUserId = await t.run(({ db }) => db.insert("users", {}));
  const sealedAccessToken = await sealSecret(userId, "convex:42", "team:test-team|secret-token");

  await t.run(async ({ db }) => {
    await db.insert("connections", {
      userId,
      github: {
        owner: "acme",
        installationId: "111",
        member: { login: "alice", id: 11 },
      },
      convex: {
        teamId: 42,
        teamSlug: "test-team",
        sealedAccessToken,
      },
    });
  });

  const insertApp = (ownerId, slug, repoId, projectId) =>
    t.run(({ db }) =>
      db.insert("apps", {
        userId: ownerId,
        name: slug,
        slug,
        platforms: ["web", "ios", "android", "macos"],
        githubOwner: "acme",
        githubInstallationId: "111",
        githubRepoName: slug,
        githubRepositoryId: repoId,
        convexProjectId: projectId,
      }),
    );

  const appId = await insertApp(userId, "target-app", 123, 500);
  const keptAppId = await insertApp(userId, "kept-app", 124, 501);
  const otherAppId = await insertApp(otherUserId, "other-app", 125, 502);

  async function deliver(repositoryId, event, payload) {
    const body = JSON.stringify({ installation: { id: 111 }, repository: { id: repositoryId }, ...payload });
    const signature = "sha256=" + createHmac("sha256", webhookSecret).update(body).digest("hex");
    const response = await t.fetch("/webhooks/github", {
      method: "POST",
      body,
      headers: { "X-GitHub-Event": event, "X-Hub-Signature-256": signature },
    });
    expect(response.status).toBe(204);
  }

  return { t, userId, otherUserId, appId, keptAppId, otherAppId, deliver };
}

test("delete app purges B2 artifact versions, preview proofs, batched deployments, and leaves other apps intact", async () => {
  jest.useFakeTimers();
  try {
    const { t, userId, appId, keptAppId, otherAppId, deliver } = await setup();

    const uploadNativeArtifacts = async (repositoryId, repoName, sha, runId) => {
      await deliver(repositoryId, "workflow_run", {
        action: "requested",
        workflow_run: {
          id: runId,
          head_sha: sha,
          head_repository: { id: repositoryId },
          path: ".github/workflows/pipeline.yml",
          event: "push",
          head_branch: "main",
          created_at: "2026-12-10T12:01:00Z",
          updated_at: "2026-12-10T12:06:00Z",
        },
      });
      await deliver(repositoryId, "workflow_job", {
        action: "in_progress",
        workflow_job: {
          run_id: runId,
          head_branch: "main",
          workflow_name: "Pipeline",
          head_sha: sha,
          name: "native-android",
          status: "in_progress",
          created_at: "2026-12-10T12:02:00Z",
          started_at: "2026-12-10T12:03:00Z",
        },
      });
      const runner = t.withIdentity({
        issuer: "https://token.actions.githubusercontent.com",
        repository: `acme/${repoName}`,
        repository_id: String(repositoryId),
        workflow_ref: `acme/${repoName}/.github/workflows/pipeline.yml@refs/heads/main`,
        ref: "refs/heads/main",
        event_name: "push",
        sha,
        run_id: String(runId),
      });
      const uploadsList = await runner.mutation(api.deployments.index.generateUploadUrls, {
        platform: "android",
        includeBundle: false,
      });
      await deliver(repositoryId, "workflow_job", {
        action: "completed",
        workflow_job: {
          run_id: runId,
          head_branch: "main",
          workflow_name: "Pipeline",
          head_sha: sha,
          name: "native-android",
          status: "completed",
          conclusion: "success",
          created_at: "2026-12-10T12:02:00Z",
          started_at: "2026-12-10T12:03:00Z",
          completed_at: "2026-12-10T12:05:00Z",
        },
      });
      return uploadsList.map((u) => new URL(u.url).pathname.split("/").pop());
    };

    const targetFileIds = await uploadNativeArtifacts(123, "target-app", "a".repeat(40), 701);
    const keptFileIds = await uploadNativeArtifacts(124, "kept-app", "b".repeat(40), 702);
    expect(targetFileIds).toHaveLength(1);
    expect(keptFileIds).toHaveLength(1);

    // Add 30 extra historical deployments + 2 previews with _storage proofs to verify batching and proof cleanup.
    const proofStorageId = await t.run(async ({ db, storage }) => {
      const storageId = await storage.store(new Blob(["proof-screenshot"], { type: "image/png" }));
      const p1 = await db.insert("previews", {
        appId,
        previewSlug: "pr-1",
        status: "published",
        proofs: [{ storageId }],
      });
      await db.insert("previews", {
        appId,
        previewSlug: "pr-2",
        status: "pending",
      });
      await db.insert("previews", {
        appId: keptAppId,
        previewSlug: "kept-pr",
        status: "published",
      });
      for (let i = 0; i < 30; i++) {
        await db.insert("deployments", {
          appId,
          previewId: i % 2 === 0 ? p1 : undefined,
          environment: i % 2 === 0 ? "preview" : "production",
          platform: "web",
          commitSha: String(i).padStart(40, "0"),
          type: "native",
          status: "success",
          updatedAt: 1000 + i,
        });
      }
      return storageId;
    });

    // Track B2 objects with multiple versions and provider API calls.
    const b2Versions = new Map(
      [...targetFileIds, ...keptFileIds].map((id) => [
        `/test-bucket/files/${userId}/${id}`,
        ["v2", "v1"],
      ]),
    );
    const providerCalls = [];
    const b2Deletes = [];

    globalThis.fetch = async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      const key = `${request.method} ${url.host}${url.pathname}`;

      if (url.host === "s3.us-west-004.backblazeb2.com") {
        const versions = b2Versions.get(url.pathname) ?? [];
        if (request.method === "HEAD") {
          if (versions.length === 0) return new Response(null, { status: 404 });
          return new Response(null, { status: 200, headers: { "x-amz-version-id": versions[0] } });
        }
        if (request.method === "DELETE") {
          const versionId = url.searchParams.get("versionId");
          b2Deletes.push({ path: url.pathname, versionId });
          const idx = versions.indexOf(versionId);
          if (idx >= 0) versions.splice(idx, 1);
          return new Response(null, { status: 204 });
        }
      }

      providerCalls.push(key);
      if (key === "GET api.convex.dev/v1/token_details") {
        return Response.json({ type: "teamToken", teamId: 42 });
      }
      if (key === "POST api.convex.dev/v1/projects/500/delete") {
        return new Response(null, { status: 200 });
      }
      if (key === "GET api.github.com/app/installations/111") {
        return Response.json({
          id: 111,
          app_slug: "disposabl-dev",
          account: { type: "Organization", login: "acme" },
        });
      }
      if (key === "POST api.github.com/app/installations/111/access_tokens") {
        return Response.json({ token: "ghs_test" }, { status: 201 });
      }
      if (key === "GET api.github.com/orgs/acme/memberships/alice") {
        return Response.json({ state: "active", role: "admin", user: { id: 11, login: "alice" } });
      }
      if (key === "GET api.github.com/repositories/123") {
        return Response.json({ id: 123, name: "target-app", owner: { login: "acme" } });
      }
      if (key === "DELETE api.github.com/repos/acme/target-app") {
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected fetch: ${key}`);
    };

    const result = await t.action(internal.apps.internal.delete, { userId, appId });
    expect(result).toEqual({
      appId,
      deletedGithubRepo: true,
      deletedConvexProject: true,
      deletedPreviews: 2,
      deletedDeployments: 34, // 4 from workflow_run (web/ios/android/macos) + 30 historical
      deletedFiles: 2, // 1 B2 APK artifact + 1 preview _storage proof
    });

    // Run scheduled B2 reconcile actions.
    await t.finishAllScheduledFunctions(() => jest.runAllTimers());

    // Every version of target app's B2 files was deleted, while kept app's B2 files remain untouched.
    for (const fileId of targetFileIds) {
      const path = `/test-bucket/files/${userId}/${fileId}`;
      expect(b2Versions.get(path)).toEqual([]);
      expect(b2Deletes.filter((d) => d.path === path).map((d) => d.versionId)).toEqual(["v2", "v1"]);
    }
    for (const fileId of keptFileIds) {
      const path = `/test-bucket/files/${userId}/${fileId}`;
      expect(b2Versions.get(path)).toEqual(["v2", "v1"]);
    }

    // Preview _storage proof blob was deleted.
    expect(await t.run(({ db }) => db.system.get("_storage", proofStorageId))).toBeNull();

    // Target app rows are completely gone; kept app and other user's app remain intact.
    expect(await t.run(({ db }) => db.get("apps", appId))).toBeNull();
    expect(await t.run(({ db }) => db.get("apps", keptAppId))).not.toBeNull();
    expect(await t.run(({ db }) => db.get("apps", otherAppId))).not.toBeNull();
    const remainingPreviews = await t.run(({ db }) => db.query("previews").collect());
    expect(remainingPreviews.map((p) => p.appId)).toEqual([keptAppId]);
    const remainingDeployments = await t.run(({ db }) => db.query("deployments").collect());
    expect(remainingDeployments.every((d) => d.appId === keptAppId)).toBe(true);
    expect(remainingDeployments.length).toBeGreaterThan(0);

    // Convex project delete ran before GitHub repo delete.
    expect(providerCalls.indexOf("POST api.convex.dev/v1/projects/500/delete")).toBeLessThan(
      providerCalls.indexOf("DELETE api.github.com/repos/acme/target-app"),
    );
  } finally {
    jest.useRealTimers();
  }
});

test("delete app stops before deleting GitHub repo when Convex denies project deletion", async () => {
  const { t, userId, appId } = await setup();
  const providerCalls = [];

  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const key = `${request.method} ${url.host}${url.pathname}`;
    providerCalls.push(key);
    if (key === "GET api.convex.dev/v1/token_details") {
      return Response.json({ type: "teamToken", teamId: 42 });
    }
    if (key === "POST api.convex.dev/v1/projects/500/delete") {
      return Response.json({ message: "Forbidden" }, { status: 403 });
    }
    if (key === "GET api.github.com/app/installations/111") {
      return Response.json({
        id: 111,
        app_slug: "disposabl-dev",
        account: { type: "Organization", login: "acme" },
      });
    }
    if (key === "POST api.github.com/app/installations/111/access_tokens") {
      return Response.json({ token: "ghs_test" }, { status: 201 });
    }
    if (key === "GET api.github.com/orgs/acme/memberships/alice") {
      return Response.json({ state: "active", role: "admin", user: { id: 11, login: "alice" } });
    }
    throw new Error(`Unexpected fetch: ${key}`);
  };

  await expect(t.action(internal.apps.internal.delete, { userId, appId })).rejects.toThrow(
    /Convex denied deleting this project/,
  );
  expect(providerCalls).not.toContain("DELETE api.github.com/repos/acme/target-app");
  expect(await t.run(({ db }) => db.get("apps", appId))).not.toBeNull();
});

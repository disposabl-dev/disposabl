import assert from "node:assert/strict";
import { test as base, expect } from "e2e";
import { defineTestApp } from "convex-test";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { Octokit } from "octokit";
import { defineSchema, queryGeneric } from "convex/server";
import type config from "../e2e.config";
import * as apps from "../convex/apps/index";
import * as appInternal from "../convex/apps/internal";
import * as connections from "../convex/connections/internal";
import * as flows from "../convex/connections/flows";
import * as deployments from "../convex/deployments/internal";
import * as gateway from "../convex/gateway/index";
import * as secretsNode from "../convex/lib/secretsNode";
import * as previews from "../convex/previews/index";
import * as previewInternal from "../convex/previews/internal";
import http from "../convex/http";
import schema from "../convex/schema";

const test = base.extend<{}, {}, typeof config>({});
const { api, createTest } = defineTestApp({ schema }).defineModules({
  "apps/index": apps,
  "apps/internal": appInternal,
  "connections/internal": connections,
  "connections/flows": flows,
  "deployments/internal": deployments,
  "gateway/index": gateway,
  "lib/secretsNode": secretsNode,
  "previews/index": previews,
  "previews/internal": previewInternal,
  http: { default: http },
});
const originalFetch = globalThis.fetch;
const originalEnv = { ...process.env };
let variables: string[] = [];
const unexpected: string[] = [];
test.beforeEach(async ({ services }) => {
  unexpected.length = 0;
  const env = await services.providers.reset();
  variables = Object.keys(env);
  Object.assign(process.env, env);
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init);
    const { url, method, headers } = request;
    const result = await services.providers
      .dispatch(url, method, Object.fromEntries(headers), request.body ? await request.text() : undefined)
      .catch((error) => {
        // The app masks provider exceptions. Surface failed contract assertions even
        // when a test expects the action itself to reject.
        unexpected.push(method + " " + new URL(url).pathname + " " + String(error));
        throw error;
      });
    const response = new Response(result.body || null, result);
    return Object.defineProperty(response, "url", { value: url });
  };
});
test.afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const name of variables) {
    if (originalEnv[name] === undefined) delete process.env[name];
    else process.env[name] = originalEnv[name];
  }
  expect(unexpected).toEqual([]);
});

async function account() {
  const t = createTest({ transactionLimits: true });
  t.registerComponent("auth", defineSchema({}), {
    "_generated/server.js": async () => ({}),
    "public.ts": async () => ({
      getSession: queryGeneric({ handler: (_, { sessionId }) => ({ userId: sessionId }) }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const owner = t.withIdentity({ subject: userId });
  const create = (name = "Offline Demo") =>
    owner.action(api.apps.index.create, { name, platforms: ["android", "web", "android"], features: [] });
  async function link(prefix: string) {
    try {
      await create();
    } catch (error) {
      const url = String(error)
        .split(/\s+/)
        .find((word) => word.startsWith(prefix));
      if (url) return new URL(url);
      throw error;
    }
    throw new Error("Expected a connection link");
  }
  async function confirm(response: Response, provider: string) {
    expect(response.status).toBe(302);
    const url = new URL(response.headers.get("location")!);
    expect(url.origin).toBe("https://some.convex.site");
    const callback = await t.fetch(url.pathname + url.search);
    expect(callback.status).toBe(200);
    expect(await callback.text()).toBe(provider + " connected. You may close this window.");
  }
  async function connect(org: boolean) {
    let url = await link("https://github.com/login/oauth/authorize");
    if (org) {
      const fromInstall = await t.fetch(
        "/webhooks/connections/github?setup_action=update&installation_id=101&state=" +
          url.searchParams.get("state"),
      );
      expect(fromInstall.status).toBe(302);
      url = new URL(fromInstall.headers.get("location")!);
    }
    expect((await fetch(url)).status).toBe(200);
    url.searchParams.set("login", "qa-owner");
    await confirm(
      await fetch("https://github.com/login/oauth/callback", {
        method: "POST",
        body: url.searchParams,
      }),
      "GitHub",
    );
    await confirm(await fetch(await link("https://dashboard.convex.dev/")), "Convex");
  }
  return {
    t,
    owner,
    create,
    connect,
    git: new Octokit({ auth: "offline-developer", retry: { enabled: false }, throttle: { enabled: false } })
      .rest,
  };
}

for (const org of [false, true]) {
  test(
    "private repository and production project for " + (org ? "organization" : "personal account"),
    async ({ services }) => {
      const { t, owner, create, connect, git } = await account();
      await connect(org);
      const appId = await create();
      const result = await owner.query(api.apps.index.get, { appId });
      expect(result?.app).toMatchObject({
        githubOwner: org ? "qa-studio" : "qa-owner",
        githubRepoName: "offline-demo",
        githubInstallationId: org ? "101" : "102",
        convexProjectId: 1000,
        convexSiteUrl: "https://qa-1000.convex.site",
        url: "https://offline-demo.disposabl.xyz",
        platforms: ["web", "android"],
      });
      expect(
        await t.query(api.gateway.index.resolve, { hostname: "offline-demo.disposabl.xyz" }),
      ).toEqual({ origin: "https://qa-1000.convex.site" });
      const { data: repo } = await git.repos.get({
        owner: org ? "qa-studio" : "qa-owner",
        repo: "offline-demo",
      });
      expect(repo.private).toBe(true);
      expect(result?.app.githubRepositoryId).toBe(Number(repo.id));
      expect(await services.providers.projects()).toEqual([{ id: 1000, name: "offline-demo" }]);
      const repoSecrets = await services.providers.secrets(
        `${org ? "qa-studio" : "qa-owner"}/offline-demo`,
      );
      expect(repoSecrets.CONVEX_DEPLOY_KEY).toBe("prod:qa-1000|offline-prod-key");
      expect(repoSecrets.CONVEX_DEPLOY_KEY_PREVIEW).toBe(
        "preview:disposabl-qa:offline-demo|offline-preview-key",
      );
      expect(repoSecrets.OTA_SIGNING_KEY_PEM).toContain("BEGIN PRIVATE KEY");
      expect(repoSecrets.ANDROID_KEYSTORE_BASE64.length).toBeGreaterThan(100);
      expect(repoSecrets.ANDROID_KEYSTORE_PASSWORD.length).toBeGreaterThan(16);
    },
  );
}

test("an interrupted provisioning attempt never adopts or deletes the existing repository", async ({
  services,
}) => {
  const { t, git, create, connect, owner } = await account();
  await connect(true);
  await services.providers.failNextProject();
  await assert.rejects(create(), /Created GitHub repository qa-studio\/offline-demo.*Check Convex/);
  expect(await t.run(({ db }) => db.query("apps").first())).toBeNull();
  const existing = await git.repos.get({ owner: "qa-studio", repo: "offline-demo" });
  const second = await owner.query(api.apps.index.get, { appId: await create() });
  const third = await owner.query(api.apps.index.get, { appId: await create() });
  expect(second?.app.slug).toBe("offline-demo-2");
  expect(third?.app.slug).toBe("offline-demo-3");
  expect(second?.app.githubRepositoryId).not.toBe(Number(existing.data.id));
  expect((await git.repos.get({ owner: "qa-studio", repo: "offline-demo" })).data.id).toBe(existing.data.id);
  expect((await services.providers.projects()).map((project) => project.name)).toEqual([
    "offline-demo-2",
    "offline-demo-3",
  ]);
});

test("invalid names and anonymous requests do not start OAuth or provision anything", async ({
  services,
}) => {
  const { create, t } = await account();
  await assert.rejects(t.action(api.apps.index.create, { name: "Private" }), /Sign in required/);
  for (const name of ["  ab  ", "!!!", "a\nb", "a".repeat(101)]) {
    await assert.rejects(create(name), /Use a name/);
  }
  expect(await t.run(({ db }) => db.query("connectionFlows").first())).toBeNull();
  expect(await services.providers.projects()).toEqual([]);
});

// Emulate manages repositories, commits and PRs, but does not run Actions.
// Replay signed workflow deliveries against the actual registered HTTP route.
function pipeline(t: ReturnType<typeof createTest>, repositoryId: number, installationId = 101) {
  let time = Date.UTC(2026, 0, 1);
  const tick = () => new Date((time += 1000)).toISOString();
  const repository = { id: repositoryId };
  async function send(event: string, payload: object) {
    const body = JSON.stringify({ installation: { id: installationId }, repository, ...payload });
    const signature = createHmac("sha256", "offline-webhook").update(body).digest("hex");
    const response = await t.fetch("/webhooks/github", {
      method: "POST",
      body,
      headers: { "X-GitHub-Event": event, "X-Hub-Signature-256": "sha256=" + signature },
    });
    expect(response.status).toBe(204);
  }
  return async (
    sha: string,
    pr?: { branch: string; number: number },
    siteOverride?: string,
  ) => {
    const head = { head_sha: sha, head_branch: pr?.branch ?? "main" };
    const run = {
      ...head,
      id: time,
      event: pr ? "pull_request" : "push",
      path: ".github/workflows/pipeline.yml",
      created_at: tick(),
      head_repository: repository,
      pull_requests: pr ? [{ number: pr.number, head: { ref: pr.branch, repo: repository } }] : [],
    };
    await send("workflow_run", { action: "requested", workflow_run: run });
    const jobs = pr ? ["web (PR " + pr.number + ")"] : ["web", "native-android", "ota (android)"];
    for (const name of jobs) {
      const job = {
        ...head,
        name,
        run_id: run.id,
        workflow_name: "Pipeline",
        created_at: tick(),
        started_at: tick(),
      };
      await send("workflow_job", { action: "in_progress", workflow_job: { ...job, status: "in_progress" } });
      const site = siteOverride ?? (pr ? "https://preview.invalid" : "https://production.invalid");
      await send("workflow_job", {
        action: "completed",
        workflow_job: {
          ...job,
          status: "completed",
          conclusion: "success",
          completed_at: tick(),
          steps: name.startsWith("web") ? [{ name: "Published web at " + site, conclusion: "success" }] : [],
        },
      });
    }
    await send("workflow_run", { action: "completed", workflow_run: { ...run, updated_at: tick() } });
  };
}

test("branch, PR, follow-up commit, merge and direct push isolate the preview from production", async () => {
  const { t, owner, git, create, connect } = await account();
  await connect(true);
  const appId = await create();
  const production = async () => (await owner.query(api.apps.index.get, { appId }))!;
  const { app } = await production();
  const repo = { owner: app.githubOwner, repo: app.githubRepoName };
  const publish = pipeline(t, app.githubRepositoryId);
  const commit = async (path: string, branch: string, text: string) => {
    const { data } = await git.repos.createOrUpdateFileContents({
      ...repo,
      branch,
      path,
      message: "Add " + path,
      content: Buffer.from(text).toString("base64"),
    });
    return data.commit.sha!;
  };
  const workflow = ".github/workflows/pipeline.yml";
  const initial = await commit(
    workflow,
    "main",
    readFileSync(new URL("../../../" + workflow, import.meta.url), "utf8"),
  );
  const branch = "Feat/Android-Update";
  await git.git.createRef({ ...repo, ref: "refs/heads/" + branch, sha: initial });
  const first = await commit("first.txt", branch, "initial version");
  const { data: pr } = await git.pulls.create({
    ...repo,
    head: branch,
    base: "main",
    title: "Check Android",
  });
  expect(pr.head.sha).toBe(first);
  const target = { branch, number: pr.number };
  await publish(first, target);
  const preview = await t.run(({ db }) => db.query("previews").unique());
  expect(preview).toMatchObject({
    appId,
    previewSlug: "feat-android-update-" + pr.number,
    status: "published",
  });
  const followup = await commit("next.txt", branch, "second version");
  expect((await git.pulls.get({ ...repo, pull_number: pr.number })).data.head.sha).toBe(followup);
  await publish(followup, target);
  const result = await owner.query(api.previews.index.get, { previewId: preview!._id });
  expect(result?.deployments).toMatchObject([
    { commitSha: followup, status: "success", url: "https://preview.invalid" },
  ]);
  expect(await t.run(({ db }) => db.query("previews").unique())).toEqual(preview);
  expect((await production()).deployments).toEqual([]);

  const { data: merge } = await git.pulls.merge({ ...repo, pull_number: pr.number, sha: followup });
  expect(merge.merged).toBe(true);
  expect((await git.git.getRef({ ...repo, ref: "heads/main" })).data.object.sha).toBe(merge.sha);
  await publish(merge.sha);
  expect((await production()).deployments).toMatchObject([
    { platform: "web", commitSha: merge.sha, status: "success", url: "https://production.invalid" },
    { platform: "android", commitSha: merge.sha, status: "success", type: "native" },
  ]);
  const direct = await commit("direct.txt", "main", "third version");
  await publish(direct);
  expect((await production()).deployments.map((d) => d.commitSha)).toEqual([direct, direct]);
  expect(await owner.query(api.previews.index.get, { previewId: preview!._id })).toEqual(result);
});

test("switching the GitHub connection keeps the original repository bound to its installation", async () => {
  const { t, owner, create, connect } = await account();
  await connect(true);
  const appId = await create();
  const app = (await owner.query(api.apps.index.get, { appId }))!.app;
  await t.run(async ({ db }) => {
    const saved = await db.query("connections").unique();
    const member = saved!.github!.member;
    await db.patch("connections", saved!._id, {
      github: { owner: member.login, member, installationId: "102" },
    });
  });
  await pipeline(t, app.githubRepositoryId, 102)("a".repeat(40));
  expect((await owner.query(api.apps.index.get, { appId }))?.deployments).toEqual([]);
  await pipeline(t, app.githubRepositoryId)("b".repeat(40));
  expect((await owner.query(api.apps.index.get, { appId }))?.deployments).toMatchObject([
    { platform: "web", status: "success" },
    { platform: "android", type: "native", status: "success" },
  ]);
});

test("concurrent requests for the same name keep distinct repositories and matching projects", async ({
  services,
}) => {
  const { create, connect, t } = await account();
  await connect(false);
  const ids = await Promise.all([create("   My   Demo  "), create("My Demo")]);
  expect(new Set(ids).size).toBe(2);
  const rows = await t.run(({ db }) => db.query("apps").collect());
  expect(rows.map((app) => app.slug).sort()).toEqual(["my-demo", "my-demo-2"]);
  expect(new Set(rows.map((app) => app.githubRepositoryId)).size).toBe(2);
  const projects = await services.providers.projects();
  expect(projects).toHaveLength(2);
  for (const app of rows) {
    expect(projects.find((project) => project.id === app.convexProjectId)?.name).toBe(app.githubRepoName);
  }
});

for (const org of [false, true]) {
  test(
    "delete app removes the GitHub repository, Convex project, previews and deployments for " +
      (org ? "organization" : "personal account"),
    async ({ services }) => {
      const { t, owner, create, connect, git } = await account();
      await connect(org);
      const appId = await create();
      const { app } = (await owner.query(api.apps.index.get, { appId }))!;
      const publish = pipeline(t, app.githubRepositoryId, org ? 101 : 102);
      await publish("a".repeat(40), { branch: "feat/demo", number: 7 });
      await publish("b".repeat(40));

      expect(await t.run(({ db }) => db.query("previews").collect())).toHaveLength(1);
      expect((await t.run(({ db }) => db.query("deployments").collect())).length).toBeGreaterThan(1);

      const deleted = await owner.action(api.apps.index.delete, { appId });
      expect(deleted).toMatchObject({
        appId,
        deletedGithubRepo: true,
        deletedConvexProject: true,
        deletedPreviews: 1,
        deletedFiles: 0,
      });
      expect(deleted.deletedDeployments).toBeGreaterThan(1);

      expect(await owner.query(api.apps.index.get, { appId })).toBeNull();
      expect(await t.run(({ db }) => db.query("apps").collect())).toEqual([]);
      expect(await t.run(({ db }) => db.query("previews").collect())).toEqual([]);
      expect(await t.run(({ db }) => db.query("deployments").collect())).toEqual([]);
      expect(await services.providers.projects()).toEqual([]);
      await assert.rejects(
        git.repos.get({ owner: app.githubOwner, repo: app.githubRepoName }),
        (error: { status?: number }) => error.status === 404,
      );
    },
  );
}

test("delete app finds renamed repos by ID, retries idempotently after partial failure, and enforces ownership", async ({
  services,
}) => {
  const { t, owner, create, connect, git } = await account();
  await connect(true);
  const appId = await create();
  const { app } = (await owner.query(api.apps.index.get, { appId }))!;

  // Anonymous and non-owners cannot delete the app.
  await assert.rejects(t.action(api.apps.index.delete, { appId }), /Sign in required/);
  const strangerId = await t.run(({ db }) => db.insert("users", {}));
  await assert.rejects(
    t.withIdentity({ subject: strangerId }).action(api.apps.index.delete, { appId }),
    /App not found/,
  );

  // Rename the GitHub repo after creation; deletion still locates it by githubRepositoryId.
  await git.repos.update({ owner: app.githubOwner, repo: app.githubRepoName, name: "renamed-demo" });

  // If GitHub fails after Convex deletes the project, the app stays in DB and retry completes cleanly.
  await services.providers.failNextRepoDelete();
  await assert.rejects(owner.action(api.apps.index.delete, { appId }), /Could not delete GitHub repository/);
  expect(await owner.query(api.apps.index.get, { appId })).not.toBeNull();
  expect(await services.providers.projects()).toEqual([]);

  const retry = await owner.action(api.apps.index.delete, { appId });
  expect(retry).toEqual({
    appId,
    deletedGithubRepo: true,
    deletedConvexProject: false,
    deletedPreviews: 0,
    deletedDeployments: 0,
    deletedFiles: 0,
  });
  expect(await owner.query(api.apps.index.get, { appId })).toBeNull();
  await assert.rejects(
    git.repos.get({ owner: app.githubOwner, repo: "renamed-demo" }),
    (error: { status?: number }) => error.status === 404,
  );
});

test("delete app blocks when connected GitHub account does not match the app owner", async () => {
  const { t, owner, create, connect } = await account();
  await connect(true);
  const appId = await create();
  await t.run(async ({ db }) => {
    const saved = await db.query("connections").unique();
    await db.delete("connections", saved!._id);
  });
  await connect(false);
  await assert.rejects(owner.action(api.apps.index.delete, { appId }), /Connect GitHub account qa-studio/);
  expect(await owner.query(api.apps.index.get, { appId })).not.toBeNull();
});

test("provisioned apps and previews brand .convex.site URLs to .disposabl.xyz and clear gateway routes on deletion", async () => {
  const { t, owner, create, connect } = await account();
  await connect(true);
  const appId = await create();
  const { app } = (await owner.query(api.apps.index.get, { appId }))!;
  const publish = pipeline(t, app.githubRepositoryId);

  await publish("a".repeat(40), { branch: "feat/xyz-domain", number: 9 }, "https://qa-1000-pr-9.convex.site");
  const preview = (await t.run(({ db }) => db.query("previews").unique()))!;
  expect(preview.hostname).toBe("offline-demo--feat-xyz-domain-9.disposabl.xyz");
  const previewView = await owner.query(api.previews.index.get, { previewId: preview._id });
  expect(previewView?.deployments[0].url).toBe("https://offline-demo--feat-xyz-domain-9.disposabl.xyz");
  expect(
    await t.query(api.gateway.index.resolve, { hostname: "offline-demo--feat-xyz-domain-9.disposabl.xyz" }),
  ).toEqual({ origin: "https://qa-1000-pr-9.convex.site" });

  await publish("b".repeat(40), undefined, "https://qa-1000.convex.site");
  const prodView = await owner.query(api.apps.index.get, { appId });
  expect(prodView?.app.url).toBe("https://offline-demo.disposabl.xyz");
  expect(prodView?.deployments.find((d) => d.platform === "web")?.url).toBe(
    "https://offline-demo.disposabl.xyz",
  );
  expect(
    await t.query(api.gateway.index.resolve, { hostname: "offline-demo.disposabl.xyz" }),
  ).toEqual({ origin: "https://qa-1000.convex.site" });

  await owner.action(api.apps.index.delete, { appId });
  expect(await t.query(api.gateway.index.resolve, { hostname: "offline-demo.disposabl.xyz" })).toBeNull();
  expect(
    await t.query(api.gateway.index.resolve, { hostname: "offline-demo--feat-xyz-domain-9.disposabl.xyz" }),
  ).toBeNull();
});

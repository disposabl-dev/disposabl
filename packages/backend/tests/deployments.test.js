import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createHmac } from "node:crypto";
import { defineTestApp } from "convex-test";
import { httpRouter, queryGeneric } from "convex/server";
import * as apps from "../convex/apps/index";
import * as files from "../../disposabl-kit/server/files/lib";
import fileSchema from "../../disposabl-kit/server/files/schema";
import * as uploads from "../convex/deployments/index";
import * as deployments from "../convex/deployments/internal";
import { workflowEvent } from "../convex/deployments/github";
import * as previews from "../convex/previews/index";
import * as previewInternal from "../convex/previews/internal";
import schema from "../convex/schema";

const router = httpRouter();
router.route({ path: "/webhooks/github", method: "POST", handler: workflowEvent });
const { api, internal, createTest } = defineTestApp({ schema }).defineModules({
  "apps/index": apps,
  "deployments/internal": deployments,
  "deployments/index": uploads,
  "previews/index": previews,
  "previews/internal": previewInternal,
  http: { default: router },
});
const secret = crypto.randomUUID();
const environment = {
  CONVEX_SITE_URL: "https://local.convex.site",
  GITHUB_WEBHOOK_SECRET: secret,
  R2_BUCKET: "", // Do not inherit a developer's fallback bucket.
  B2_ENDPOINT: "https://s3.us-west-004.backblazeb2.com",
  B2_BUCKET: "test-bucket",
  B2_ACCESS_KEY_ID: "test-id",
  B2_SECRET_ACCESS_KEY: crypto.randomUUID(),
};
const saved = { ...process.env };
beforeEach(() => {
  Object.assign(process.env, environment);
});
afterEach(() => {
  for (const key of Object.keys(environment)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

const source = { installation: { id: 111 }, repository: { id: 123 } };
const requested = "2026-12-10T12:01:00Z";
const queued = "2026-12-10T12:02:00Z";
const started = "2026-12-10T12:04:00Z";
const finished = "2026-12-10T12:06:00Z";
const main = {
  id: 789,
  run_attempt: 1,
  head_sha: "a".repeat(40),
  head_repository: source.repository,
  name: "Pipeline",
  path: ".github/workflows/pipeline.yml",
  event: "push",
  head_branch: "main",
  created_at: requested,
  run_started_at: queued,
  updated_at: finished,
};
const pr = {
  ...main,
  event: "pull_request",
  head_branch: "Feat/Search",
  pull_requests: [{ number: 42, head: { repo: source.repository, ref: "Feat/Search" } }],
};

async function setup() {
  const t = createTest({ transactionLimits: true });
  t.registerComponent("files", fileSchema, {
    "_generated/server.js": () => ({}),
    "lib.ts": () => files,
  });
  // In these tests the session subject is the user ID.
  t.registerComponent("auth", null, {
    "_generated/server.js": () => ({}),
    "public.ts": () => ({
      getSession: queryGeneric({ handler: (_, { sessionId }) => ({ userId: sessionId }) }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const appId = await t.run(async ({ db }) => {
    await db.insert("connections", {
      userId,
      github: {
        owner: "test",
        installationId: "111",
        member: { login: "test", id: 11 },
      },
    });
    return db.insert("apps", {
      userId,
      name: "Search",
      slug: "search",
      platforms: ["web", "ios", "android", "macos"],
      githubOwner: "test",
      githubRepoName: "search",
      githubRepositoryId: 123,
      convexProjectId: 1,
    });
  });
  const owner = t.withIdentity({ subject: userId });
  const history = async () => (await owner.query(api.apps.index.get, { appId })).deployments;
  async function deliver(event, payload, key = secret) {
    const body = JSON.stringify({ ...source, ...payload });
    const signature = "sha256=" + createHmac("sha256", key).update(body).digest("hex");
    const response = await t.fetch("/webhooks/github", {
      method: "POST",
      body,
      headers: { "X-GitHub-Event": event, "X-Hub-Signature-256": signature },
    });
    return response.status;
  }
  const run = (workflow_run, action = "requested") => deliver("workflow_run", { action, workflow_run });
  const job = (id, name, status, extra = {}) =>
    deliver("workflow_job", {
      action: status,
      workflow_job: {
        id,
        name,
        status,
        workflow_name: main.name,
        run_id: main.id,
        run_attempt: 1,
        head_sha: main.head_sha,
        head_branch: "main",
        created_at: queued,
        started_at: started,
        steps: [],
        ...(status === "completed" && { conclusion: "success", completed_at: finished }),
        ...extra,
      },
    });
  return { t, userId, appId, owner, history, deliver, run, job };
}

test("signed PR events reuse one preview and do not expose preview history to other users", async () => {
  const { t, appId, owner, history, run, job } = await setup();
  expect(await run(pr)).toBe(204);
  await run(pr, "in_progress");
  await job(1, "web (PR 42)", "completed", {
    head_branch: pr.head_branch,
    steps: [{ name: "Published web at https://preview.example.org", conclusion: "success" }],
  });

  const preview = await t.run(({ db }) => db.query("previews").unique());
  expect(preview).toMatchObject({
    appId,
    branchId: "refs/pull/42/merge",
    previewSlug: "feat-search-42",
    status: "published",
  });
  const args = { previewId: preview._id };
  const result = await owner.query(api.previews.index.get, args);
  expect(result.preview.status).toBe("published");
  expect(result.deployments).toHaveLength(1);
  expect(result.deployments[0]).toMatchObject({
    url: "https://preview.example.org",
    status: "success",
  });
  await run({ ...pr, id: 790, created_at: "2026-12-10T12:08:00Z", head_sha: "b".repeat(40) });
  const next = await owner.query(api.previews.index.get, args);
  expect(next.deployments).toHaveLength(1);
  expect(next.deployments[0]).toMatchObject({
    status: "pending",
    environment: "preview",
    type: "native",
    commitSha: "b".repeat(40),
  });
  expect(next.preview).toEqual({ ...preview, status: "pending" });
  expect(await t.run(({ db }) => db.query("previews").unique())).toEqual(next.preview);
  expect(await history()).toEqual([]);
  const stranger = t.withIdentity({ subject: await t.run(({ db }) => db.insert("users", {})) });
  for (const visitor of [stranger, t]) {
    expect(await visitor.query(api.previews.index.get, args)).toBeNull();
    expect(await visitor.query(api.apps.index.get, { appId })).toBeNull();
  }
});

test("preview publication follows the latest web deployment across late events and retries", async () => {
  const { t, run, job, owner } = await setup();
  const head_sha = "b".repeat(40);
  const created_at = "2026-12-10T12:08:00Z";
  const published = [{ name: "Published web at https://preview.example.org", conclusion: "success" }];
  await run(pr);
  await run({ ...pr, id: 790, head_sha, created_at });
  const previewId = (await t.run(({ db }) => db.query("previews").unique()))._id;
  const status = async () => {
    const result = await owner.query(api.previews.index.get, { previewId });
    expect(result.deployments[0].commitSha).toBe(head_sha);
    expect(result.preview.status).toBe((await t.run(({ db }) => db.get("previews", previewId))).status);
    return result.preview.status;
  };
  const head_branch = pr.head_branch;
  await job(1, "web (PR 42)", "completed", { head_branch, steps: published });
  expect(await status()).toBe("pending");
  const current = { run_id: 790, head_branch, head_sha, created_at, completed_at: "2026-12-10T12:09:00Z" };
  await job(2, "web (PR 42)", "completed", { ...current, steps: published });
  expect(await status()).toBe("published");
  const retry = { run_id: 790, head_branch, head_sha, created_at: "2026-12-10T12:10:00Z" };
  await job(3, "web (PR 42)", "queued", retry);
  await job(2, "web (PR 42)", "completed", { ...current, steps: published });
  expect(await status()).toBe("pending");
  await job(3, "web (PR 42)", "completed", {
    ...retry,
    completed_at: "2026-12-10T12:11:00Z",
    conclusion: "failure",
  });
  expect(await status()).toBe("pending");
  await t.run(({ db }) => db.patch("previews", previewId, { status: "archived" }));
  await job(4, "web (PR 42)", "completed", {
    ...current,
    created_at: "2026-12-10T12:12:00Z",
    completed_at: "2026-12-10T12:13:00Z",
    steps: published,
  });
  expect(await status()).toBe("archived");
});

test("older previews report their published status without another webhook", async () => {
  const { t, run, job, owner } = await setup();
  await run(pr);
  await job(1, "web (PR 42)", "completed", {
    head_branch: pr.head_branch,
    steps: [{ name: "Deploy web preview", conclusion: "success" }],
  });
  const previewId = (await t.run(({ db }) => db.query("previews").unique()))._id;
  await t.run(({ db }) => db.patch("previews", previewId, { status: "pending" }));
  const result = await owner.query(api.previews.index.get, { previewId });
  expect(result.preview.status).toBe("published");
});

test("one commit can be on main and two PRs without mixing deployments", async () => {
  const { t, appId, owner, run, job, history } = await setup();
  await run(main);
  await run(pr);
  await run({ ...pr, pull_requests: [{ ...pr.pull_requests[0], number: 43 }] });
  await job(1, "web (PR 42)", "completed", {
    head_branch: pr.head_branch,
    steps: [{ name: "Deploy web preview", conclusion: "success" }],
  });
  const previewStatus = async (number) => {
    const previewId = await t.mutation(internal.previews.internal.create, {
      appId,
      previewSlug: `feat-search-${number}`,
    });
    return (await owner.query(api.previews.index.get, { previewId })).deployments[0].status;
  };
  expect(await previewStatus(42)).toBe("success");
  expect(await previewStatus(43)).toBe("pending");
  expect((await history()).every((row) => row.status === "pending")).toBe(true);
});

test("the same preview slug is independent for each app", async () => {
  const { t, userId, appId, run } = await setup();
  await run(pr);
  const otherId = await t.run(({ db }) =>
    db.insert("apps", {
      userId,
      name: "Maps",
      slug: "maps",
      platforms: ["web"],
      githubOwner: "test",
      githubRepoName: "maps",
      githubRepositoryId: 456,
      convexProjectId: 2,
    }),
  );
  const { create, get } = internal.previews.internal;
  const previewSlug = "feat-search-42";
  const previewId = await t.mutation(create, { appId, previewSlug });
  const other = await t.mutation(create, { appId: otherId, previewSlug });
  expect(other).not.toBe(previewId);
  expect((await t.query(get, { userId, previewId })).deployments).toHaveLength(1);
  expect((await t.query(get, { userId, previewId: other })).deployments).toEqual([]);
});

test("web gates native jobs, queue time includes provisioning and job events never regress", async () => {
  const { history, run, job } = await setup();
  await run(main);
  expect((await history()).map((d) => d.status)).toEqual(Array(4).fill("pending"));
  await job(1, "web", "completed", {
    steps: [{ name: "Deploy production web", conclusion: "success" }],
  });
  await job(2, "native-ios", "waiting");
  await job(2, "native-ios", "queued");
  const ios = async () => (await history()).find((d) => d.platform === "ios");
  expect(await ios()).toMatchObject({
    status: "pending",
    updatedAt: Date.parse(queued),
  });
  await job(2, "native-ios", "in_progress");
  await job(2, "native-ios", "queued");
  expect(await ios()).toMatchObject({ status: "building", updatedAt: Date.parse(started) });
  await job(2, "native-ios", "completed");
  await job(2, "native-ios", "completed");
  await job(2, "native-ios", "in_progress");
  expect(await ios()).toMatchObject({
    status: "success",
    updatedAt: Date.parse(finished),
  });
  expect(await history()).toHaveLength(4);
});

test("a partial rerun updates the same deployment and ignores an earlier result", async () => {
  const { t, run, job, history } = await setup();
  await run(main);
  await job(1, "native-ios", "completed", { conclusion: "failure" });
  const before = await history();
  const created_at = "2026-12-10T12:09:00Z";
  await job(2, "native-ios", "in_progress", { created_at, started_at: "2026-12-10T12:10:00Z" });
  await job(1, "native-ios", "completed", { conclusion: "failure" });
  const after = await history();
  expect(after.find((d) => d.platform === "ios")).toMatchObject({
    _id: before.find((d) => d.platform === "ios")._id,
    status: "building",
  });
  expect(after.filter((d) => d.platform !== "ios")).toEqual(before.filter((d) => d.platform !== "ios"));
  expect(await t.run(({ db }) => db.query("deployments").take(5))).toHaveLength(4);
});

test("web errors and build-only jobs leave blocked native targets skipped", async () => {
  for (const [conclusion, step, expected] of [
    ["failure", "Deploy production web", "error"],
    ["success", "Build web without deployment", "skipped"],
    ["cancelled", "Build", "skipped"],
  ]) {
    const { run, job, history } = await setup();
    await run(main);
    await job(1, "web", "completed", { conclusion, steps: [{ name: step, conclusion }] });
    expect((await history()).every((row) => row.status !== "pending")).toBe(true);
    await run(main, "completed");
    await run(main);
    const results = await history();
    const web = results.find((d) => d.platform === "web");
    expect(web.status).toBe(expected);
    if (expected === "error") expect(web.errorMessage).toContain(step);
    const blocked = results.filter((d) => d.platform !== "web");
    expect(blocked.map((d) => d.status)).toEqual(["skipped", "skipped", "skipped"]);
    expect(blocked.every((d) => d.updatedAt === Date.parse(finished))).toBe(true);
  }
});

test("an atomic OTA release updates only its listed targets and leaves native history intact", async () => {
  const { t, run, job, history } = await setup();
  await run(main);
  const runner = t.withIdentity(claims);
  for (const [id, platform] of [
    [2, "android"],
    [3, "ios"],
  ]) {
    await job(id, "native-" + platform, "in_progress");
    await runner.mutation(prepare, { platform, includeBundle: false });
    await job(id, "native-" + platform, "completed");
  }
  const native = await history();
  const otaRun = {
    ...main,
    id: 790,
    head_sha: "b".repeat(40),
    created_at: "2026-12-10T12:07:00Z",
    updated_at: "2026-12-10T12:10:00Z",
  };
  await run(otaRun);
  const ota = {
    run_id: otaRun.id,
    head_sha: otaRun.head_sha,
    created_at: "2026-12-10T12:07:10Z",
    started_at: "2026-12-10T12:08:00Z",
  };
  await job(4, "ota (ios android)", "in_progress", ota);
  await run(otaRun, "completed");
  expect((await history()).filter((d) => d.status === "building")).toHaveLength(2);
  await job(4, "ota (ios android)", "completed", { ...ota, completed_at: "2026-12-10T12:09:00Z" });
  const rows = await history();
  expect(
    rows
      .filter((d) => d.type === "ota")
      .map((d) => d.platform)
      .sort(),
  ).toEqual(["android", "ios"]);
  expect(rows.filter((d) => d.type === "ota" && d.status === "success")).toHaveLength(2);
  for (const row of rows.filter((d) => d.type === "ota")) {
    expect(row.url).toBeDefined();
    expect(row.url).toBe(native.find((build) => build.platform === row.platform).url);
  }
  await run({ ...otaRun, run_attempt: 2 }, "in_progress");
  await job(5, "ota (ios)", "completed", {
    run_id: otaRun.id,
    head_sha: otaRun.head_sha,
    created_at: "2026-12-10T12:11:00Z",
    completed_at: "2026-12-10T12:12:00Z",
  });
  expect(await history()).toHaveLength(4);
  expect((await history()).find((d) => d.platform === "ios" && d.type === "ota")).toMatchObject({
    updatedAt: Date.parse("2026-12-10T12:12:00Z"),
    url: native.find((build) => build.platform === "ios").url,
  });
});

test("branch pushes without a PR create and update a branch preview independently of main and PRs", async () => {
  const { t, appId, owner, history, run, job } = await setup();
  const branchRun = { ...main, id: 792, head_branch: "Feat/Direct-Branch", pull_requests: [] };
  expect(await run(branchRun)).toBe(204);
  await job(1, "web", "completed", {
    run_id: branchRun.id,
    head_branch: branchRun.head_branch,
    steps: [{ name: "Published web at https://branch-preview.example.org", conclusion: "success" }],
  });
  const preview = await t.run(({ db }) => db.query("previews").unique());
  expect(preview).toMatchObject({
    appId,
    branchId: "refs/heads/Feat/Direct-Branch",
    previewSlug: "feat-direct-branch",
    status: "published",
  });
  const result = await owner.query(api.previews.index.get, { previewId: preview._id });
  expect(result.preview.status).toBe("published");
  expect(result.deployments).toMatchObject([
    { platform: "web", environment: "preview", status: "success", url: "https://branch-preview.example.org" },
  ]);
  expect(await history()).toEqual([]);
});

test("invalid signatures, unrelated runs, forks and another installation cannot write", async () => {
  const { t, deliver, run, history } = await setup();
  const payload = { action: "requested", workflow_run: main };
  expect(await deliver("workflow_run", payload, "wrong")).toBe(401);
  await deliver("workflow_run", { ...payload, installation: { id: 555 } });
  await deliver("workflow_run", { ...payload, repository: { id: 456 } });
  await run({ ...pr, head_repository: { id: 456 } });
  await run({ ...main, path: ".github/workflows/other.yml" });
  expect(await history()).toEqual([]);
  expect(await t.run(({ db }) => db.query("previews").first())).toBeNull();
  delete process.env.GITHUB_WEBHOOK_SECRET;
  expect(await deliver("workflow_run", payload)).toBe(503);
});

test("a late older run cannot replace the latest deployment for any platform", async () => {
  const { run, history } = await setup();
  await run(main);
  await run({ ...main, id: 788, head_sha: "b".repeat(40), created_at: "2026-12-09T12:01:00Z" });
  const rows = await history();
  expect(rows).toHaveLength(4);
  expect(rows.every((row) => row.commitSha === main.head_sha)).toBe(true);
});

const claims = {
  issuer: "https://token.actions.githubusercontent.com",
  repository: "test/search",
  repository_id: String(source.repository.id),
  workflow_ref: "test/search/.github/workflows/pipeline.yml@refs/heads/main",
  ref: "refs/heads/main",
  event_name: "push",
  sha: main.head_sha,
  run_id: String(main.id),
  run_attempt: "1",
};
const prepare = api.deployments.index.generateUploadUrls;

test("a registered repository can publish private builds without a current OAuth connection", async () => {
  const { t, appId, userId, run, job, history } = await setup();
  await t.run(async ({ db }) => {
    await db.delete("connections", (await db.query("connections").unique())._id);
    await db.patch("apps", appId, { githubInstallationId: String(source.installation.id) });
  });
  await run(main);
  await job(2, "native-android", "in_progress");
  const runner = t.withIdentity(claims);
  const [apk] = await runner.mutation(prepare, { platform: "android", includeBundle: false });
  expect(new URL(apk.url).pathname).toStartWith(`/test-bucket/files/${userId}/`);
  await job(2, "native-android", "completed");
  const build = (await history()).find((row) => row.platform === "android");
  expect(build.artifacts[0].name).toBe("search.apk");
  expect(build.status).toBe("success");
});

test("native uploads use the owner's B2 bucket and appear only after the job succeeds", async () => {
  const { t, run, job, history, userId } = await setup();
  await run(main);
  const runner = t.withIdentity(claims);
  for (const [id, platform, extensions] of [
    [2, "android", ["apk"]],
    [3, "ios", ["ipa"]],
    [4, "macos", ["dmg"]],
  ]) {
    await job(id, "native-" + platform, "in_progress");
    const args = { platform, includeBundle: false };
    const uploads = await runner.mutation(prepare, args);
    expect(uploads.map((u) => u.extension)).toEqual(extensions);
    for (const upload of uploads) {
      const url = new URL(upload.url);
      expect(url.origin).toBe(environment.B2_ENDPOINT);
      expect(url.pathname).toStartWith(`/test-bucket/files/${userId}/`);
      expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-type");
      expect(url.searchParams.get("X-Amz-SignedHeaders")).toContain("content-disposition");
      expect(upload.disposition).toBe(`attachment; filename="search.${upload.extension}"`);
    }
    const build = async () => (await history()).find((row) => row.platform === platform);
    expect((await build()).artifacts).toBeUndefined();
    await expect(runner.mutation(prepare, args)).rejects.toThrow(/already issued/);
    await job(id, "native-" + platform, "completed");
    const { artifacts, url } = await build();
    expect(url).toBe(artifacts[0].url);
    for (const artifact of artifacts) {
      expect(artifact.url).toBe(`${environment.CONVEX_SITE_URL}/download?file=${artifact.fileId}`);
    }
    expect(artifacts.map((a) => a.name)).toEqual(extensions.map((ext) => "search." + ext));
    expect(artifacts.map((a) => a.fileId)).toEqual(
      uploads.map((u) => new URL(u.url).pathname.split("/").pop()),
    );
    expect(JSON.stringify(artifacts)).not.toContain("Signature");
  }
});

test("upload authorization rejects unrelated identities, inactive builds and non-B2 storage", async () => {
  const { t, owner, run, job, history } = await setup();
  await run(main);
  const args = { platform: "android", includeBundle: false };
  const runner = t.withIdentity(claims);
  await expect(runner.mutation(prepare, args)).rejects.toThrow(/active native job/);
  await job(2, "native-android", "in_progress");
  for (const client of [
    t,
    owner,
    ...[
      { issuer: "https://example.org" },
      { ref: "refs/heads/other" },
      { event_name: "pull_request" },
      { workflow_ref: "test/search/.github/workflows/test.yml@refs/heads/main" },
      { repository_id: "456" },
      { workflow_ref: "test/search/.github/workflows/pipeline.yml@refs/heads/dev" },
      { sha: "b".repeat(40) },
      { run_id: "999" },
    ].map((overrides) => t.withIdentity({ ...claims, ...overrides })),
  ]) {
    await expect(client.mutation(prepare, args)).rejects.toThrow();
  }
  delete process.env.B2_BUCKET;
  await expect(runner.mutation(prepare, args)).rejects.toThrow(/Backblaze/);
  process.env.B2_BUCKET = environment.B2_BUCKET;
  expect(await runner.mutation(prepare, args)).toHaveLength(1);
  await job(2, "native-android", "completed", { conclusion: "failure" });
  const build = (await history()).find((row) => row.platform === "android");
  expect(build.status).toBe("error");
  expect(build.artifacts).toBeUndefined();
  await expect(runner.mutation(prepare, args)).rejects.toThrow(/active native job/);
});

test("mobile fallback stays in the exact preview and ignores failed or newer unrelated builds", async () => {
  const { t, owner, appId, history } = await setup();
  const first = await t.mutation(internal.previews.internal.create, { appId, previewSlug: "first-1" });
  const other = await t.mutation(internal.previews.internal.create, { appId, previewSlug: "other-2" });
  await t.run(async ({ db }) => {
    const insert = (previewId, platform, updatedAt, type, status, url) =>
      db.insert("deployments", {
        appId,
        previewId,
        environment: previewId ? "preview" : "production",
        platform,
        commitSha: main.head_sha,
        type,
        status,
        url,
        updatedAt,
      });
    await insert(first, "ios", 1, "native", "success", "first-old.ipa");
    await insert(first, "ios", 2, "native", "success", "first.ipa");
    await insert(first, "ios", 3, "native", "error");
    await insert(first, "ios", 4, "ota", "success");
    await insert(first, "android", 4, "ota", "success");
    await insert(other, "ios", 5, "native", "success", "other.ipa");
    await insert(other, "android", 5, "native", "success", "other.apk");
    await insert(undefined, "ios", 6, "native", "success", "main.ipa");
    await insert(undefined, "ios", 7, "ota", "success");
    await insert(undefined, "macos", 7, "native", "success", "main.dmg");
  });
  const preview = await owner.query(api.previews.index.get, { previewId: first });
  expect(preview.deployments).toHaveLength(2);
  expect(preview.deployments.find((d) => d.platform === "ios")).toMatchObject({
    type: "ota",
    url: "first.ipa",
  });
  expect(preview.deployments.find((d) => d.platform === "android").url).toBeUndefined();
  const rows = await history();
  expect(rows.find((d) => d.platform === "ios")).toMatchObject({ type: "ota", url: "main.ipa" });
  expect(rows.find((d) => d.platform === "macos")).toMatchObject({ type: "native", url: "main.dmg" });
});

test("a superseded run finishing late cannot publish over the next PR commit", async () => {
  const { t, run, job, owner } = await setup();
  await run(pr);
  const head_branch = pr.head_branch;
  await job(1, "web (PR 42)", "in_progress", { head_branch });
  const next = { ...pr, id: 790, created_at: "2026-12-10T12:05:00Z", head_sha: "b".repeat(40) };
  await run(next);
  await job(1, "web (PR 42)", "completed", {
    head_branch,
    steps: [{ name: "Published web at https://old.example.org", conclusion: "success" }],
  });
  await run(pr, "completed");
  const preview = await t.run(({ db }) => db.query("previews").unique());
  expect(preview.status).toBe("pending");
  const result = await owner.query(api.previews.index.get, { previewId: preview._id });
  expect(result.deployments).toMatchObject([{ commitSha: next.head_sha, status: "pending" }]);
});

test("a completed run delivered first uses its creation time to order distinct main commits", async () => {
  const { run, job, history } = await setup();
  const next = { ...main, id: 790, created_at: "2026-12-10T12:05:00Z", head_sha: "b".repeat(40) };
  await run(next);
  await run(main, "completed");
  await job(2, "native-android", "completed");
  expect((await history()).map((row) => row.commitSha)).toEqual(Array(4).fill(next.head_sha));
});

test("force-pushing a previous PR head reopens that commit and rejects stale jobs", async () => {
  const { t, run, job, owner } = await setup();
  await run(pr);
  const previewId = (await t.run(({ db }) => db.query("previews").unique()))._id;
  const latest = async () => (await owner.query(api.previews.index.get, { previewId })).deployments[0];
  const head_branch = pr.head_branch;
  const steps = [{ name: "Published web at https://preview.example.org", conclusion: "success" }];
  await job(1, "web (PR 42)", "completed", { head_branch, steps });
  const original = await latest();
  const created_at = "2026-12-10T12:08:00Z";
  await run({ ...pr, id: 790, head_sha: "b".repeat(40), created_at });
  await run({ ...pr, id: 791, created_at });
  expect(await latest()).toMatchObject({ _id: original._id, runId: 791, status: "pending" });
  expect((await latest()).url).toBeUndefined();
  const late = { head_branch, steps, created_at, completed_at: "2026-12-10T12:09:00Z" };
  await job(1, "web (PR 42)", "completed", late);
  await run({ ...pr, updated_at: late.completed_at }, "completed");
  expect((await latest()).status).toBe("pending");
  await job(2, "web (PR 42)", "completed", { ...late, run_id: 791 });
  expect(await latest()).toMatchObject({ commitSha: pr.head_sha, status: "success", runId: 791 });
  expect(await t.run(({ db }) => db.query("deployments").collect())).toHaveLength(2);
});

test("a job delivered before the run is retried without creating unverified previews", async () => {
  jest.useFakeTimers();
  try {
    const { t, run, job, owner } = await setup();
    await job(1, "web (PR 42)", "completed", {
      head_branch: pr.head_branch,
      steps: [{ name: "Published web at https://preview.example.org", conclusion: "success" }],
    });
    expect(await t.run(({ db }) => db.query("previews").first())).toBeNull();
    await run(pr);
    await t.finishAllScheduledFunctions(() => jest.runAllTimers());
    const preview = await t.run(({ db }) => db.query("previews").unique());
    expect(preview.status).toBe("published");
    const result = await owner.query(api.previews.index.get, { previewId: preview._id });
    expect(result.deployments).toMatchObject([{ status: "success", url: "https://preview.example.org" }]);
  } finally {
    jest.useRealTimers();
  }
});

test("an OTA-only main run surfaces the successful OTA deployment even after workflow completion skips unused native rows", async () => {
  const { t, run, job, history } = await setup();
  // First run: native builds succeed and produce downloadable artifacts.
  await run(main);
  const runner = t.withIdentity(claims);
  for (const [id, platform] of [
    [2, "android"],
    [3, "ios"],
  ]) {
    await job(id, "native-" + platform, "in_progress");
    await runner.mutation(prepare, { platform, includeBundle: false });
    await job(id, "native-" + platform, "completed");
  }
  const initialNative = await history();

  // Second run: OTA-only push on main (native-android & native-ios never run).
  const otaRun = {
    ...main,
    id: 800,
    head_sha: "b".repeat(40),
    created_at: "2026-12-10T13:00:00Z",
    updated_at: "2026-12-10T13:05:00Z",
  };
  await run(otaRun);
  await job(10, "web", "completed", {
    run_id: otaRun.id,
    head_sha: otaRun.head_sha,
    created_at: "2026-12-10T13:00:10Z",
    completed_at: "2026-12-10T13:01:00Z",
    steps: [{ name: "Published web at https://prod.example.org", conclusion: "success" }],
  });
  await job(11, "ota (android ios)", "completed", {
    run_id: otaRun.id,
    head_sha: otaRun.head_sha,
    created_at: "2026-12-10T13:01:10Z",
    completed_at: "2026-12-10T13:02:00Z",
  });
  await run(otaRun, "completed");

  const latest = await history();
  for (const platform of ["android", "ios"]) {
    const row = latest.find((d) => d.platform === platform);
    expect(row).toMatchObject({
      type: "ota",
      status: "success",
      commitSha: otaRun.head_sha,
      url: initialNative.find((d) => d.platform === platform).url,
    });
  }
});

test("workflow_dispatch on main tracks production deployments and authorizes native B2 uploads", async () => {
  const { t, run, job, history } = await setup();
  const dispatchRun = {
    ...main,
    id: 801,
    event: "workflow_dispatch",
    head_sha: "c".repeat(40),
    created_at: "2026-12-10T14:00:00Z",
  };
  await run(dispatchRun);
  await job(20, "native-android", "in_progress", {
    run_id: dispatchRun.id,
    head_sha: dispatchRun.head_sha,
    created_at: "2026-12-10T14:00:10Z",
    started_at: "2026-12-10T14:00:20Z",
  });
  const runner = t.withIdentity({
    ...claims,
    event_name: "workflow_dispatch",
    sha: dispatchRun.head_sha,
    run_id: String(dispatchRun.id),
  });
  const [apk] = await runner.mutation(prepare, { platform: "android", includeBundle: false });
  expect(apk.extension).toBe("apk");
  await job(20, "native-android", "completed", {
    run_id: dispatchRun.id,
    head_sha: dispatchRun.head_sha,
    created_at: "2026-12-10T14:00:10Z",
    started_at: "2026-12-10T14:00:20Z",
    completed_at: "2026-12-10T14:01:00Z",
  });
  const build = (await history()).find((d) => d.platform === "android");
  expect(build).toMatchObject({ type: "native", status: "success", commitSha: dispatchRun.head_sha });
  expect(build.artifacts[0].name).toBe("search.apk");
});

test("a post-native OTA manifest job on the same run does not override the native deployment", async () => {
  const { t, run, job, history } = await setup();
  const nativeRun = {
    ...main,
    id: 802,
    head_sha: "d".repeat(40),
    created_at: "2026-12-10T15:00:00Z",
    updated_at: "2026-12-10T15:06:00Z",
  };
  await run(nativeRun);
  const runner = t.withIdentity({
    ...claims,
    sha: nativeRun.head_sha,
    run_id: String(nativeRun.id),
  });
  for (const [id, platform] of [
    [30, "android"],
    [31, "ios"],
  ]) {
    await job(id, "native-" + platform, "in_progress", {
      run_id: nativeRun.id,
      head_sha: nativeRun.head_sha,
      created_at: "2026-12-10T15:00:30Z",
      started_at: "2026-12-10T15:00:40Z",
    });
    await runner.mutation(prepare, { platform, includeBundle: false });
    await job(id, "native-" + platform, "completed", {
      run_id: nativeRun.id,
      head_sha: nativeRun.head_sha,
      created_at: "2026-12-10T15:00:30Z",
      started_at: "2026-12-10T15:00:40Z",
      completed_at: "2026-12-10T15:03:00Z",
    });
  }

  // Post-native OTA job runs after native succeeds, both while in progress and after completion.
  await job(32, "ota (android ios)", "in_progress", {
    run_id: nativeRun.id,
    head_sha: nativeRun.head_sha,
    created_at: "2026-12-10T15:03:10Z",
    started_at: "2026-12-10T15:03:15Z",
  });
  for (const platform of ["android", "ios"]) {
    const row = (await history()).find((d) => d.platform === platform);
    expect(row).toMatchObject({ type: "native", status: "success", commitSha: nativeRun.head_sha });
  }

  await job(32, "ota (android ios)", "completed", {
    run_id: nativeRun.id,
    head_sha: nativeRun.head_sha,
    created_at: "2026-12-10T15:03:10Z",
    started_at: "2026-12-10T15:03:15Z",
    completed_at: "2026-12-10T15:04:00Z",
  });
  await run(nativeRun, "completed");

  const latest = await history();
  for (const platform of ["android", "ios"]) {
    const row = latest.find((d) => d.platform === platform);
    expect(row).toMatchObject({ type: "native", status: "success", commitSha: nativeRun.head_sha });
    expect(row.artifacts?.length).toBeGreaterThan(0);
  }
});

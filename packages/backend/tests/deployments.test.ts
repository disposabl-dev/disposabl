import { afterAll, beforeAll, expect, test } from "bun:test";
import { convexTest } from "convex-test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { reportWorkflow } from "create-disposabl-app/deploy.mjs";
import { internal } from "../convex/_generated/api";
import schema from "../convex/schema";

const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://test.convex.site";
const repository = "test/app";
const branch = "feature/Alpha@2";
const pr = { job_workflow_ref: reportWorkflow, event_name: "pull_request", ref: "refs/pull/43/merge", head_ref: branch };
const success = { platform: "web", status: "success", url: "https://app.convex.site" };
const { publicKey, privateKey } = await generateKeyPair("RS256");
const previousSite = process.env.CONVEX_SITE_URL;
const jwks = await exportJWK(publicKey);
const originalFetch = globalThis.fetch;

beforeAll(() => {
  process.env.CONVEX_SITE_URL = audience;
  globalThis.fetch = async (url) => {
    expect(String(url)).toBe(issuer + "/.well-known/jwks");
    return Response.json({ keys: [jwks] });
  };
});

afterAll(() => {
  globalThis.fetch = originalFetch;
  if (previousSite === undefined) delete process.env.CONVEX_SITE_URL;
  else process.env.CONVEX_SITE_URL = previousSite;
});

async function fixture() {
  const t = convexTest(schema, {
    "./_generated/api.ts": () => import("../convex/_generated/api"),
    "./deployments/internal.ts": () => import("../convex/deployments/internal"),
    "./previews/internal.ts": () => import("../convex/previews/internal"),
    "./http.ts": () => import("../convex/http"),
  });
  const identity = await t.run(async ({ db }) => {
    const userId = await db.insert("users", {});
    const appId = await db.insert("apps", { userId, githubRepositoryId: 123, slug: "app", name: "App" });
    return { userId, appId };
  });
  const args = { ...identity, paginationOpts: { cursor: null, numItems: 10 } };
  const previews = async () => (await t.query(internal.previews.internal.list, args)).page;
  const deployments = async () => (await t.query(internal.deployments.internal.list, args)).page;

  async function report(claims: Record<string, string> = {}, body: object = success) {
    const ref = claims.ref ?? "refs/heads/" + branch;
    const token = await new SignJWT({
      iss: issuer, aud: audience, sub: "repo:" + repository, repository, ref,
      workflow_ref: repository + "/.github/workflows/deploy.yml@" + ref,
      sha: "a".repeat(40), repository_id: "123", run_number: "1", run_attempt: "1",
      event_name: "push", ...claims,
    }).setProtectedHeader({ alg: "RS256" }).setIssuedAt().setNotBefore(0)
      .setExpirationTime("5m").sign(privateKey);
    return t.fetch("/github/deployment-report", {
      method: "POST", headers: { Authorization: "Bearer " + token }, body: JSON.stringify(body),
    });
  }
  return { t, args, previews, deployments, report };
}

test("signed branch push, PR, retry and later push share a single published preview", async () => {
  const { previews, deployments, report } = await fixture();
  const first = await report();
  expect(first.status).toBe(200);
  const ids = await first.json();
  expect(ids.previewId).toBeTruthy();
  expect(await previews()).toMatchObject([{ _id: ids.previewId, previewSlug: branch, status: "published" }]);
  expect((await previews())[0].prNumber).toBeUndefined();
  expect(await (await report({ ...pr, run_number: "2" })).json()).toEqual(ids);
  expect(await (await report({ ...pr, run_number: "2" })).json()).toEqual(ids);
  const sha = "b".repeat(40);
  expect(await (await report({ run_number: "3", sha })).json()).toEqual(ids);
  expect(await previews()).toMatchObject([{ _id: ids.previewId, prNumber: 43 }]);
  expect(await deployments()).toMatchObject([{
    _id: ids.deploymentId, previewId: ids.previewId, environment: "preview", commitSha: sha,
  }]);
});

test("PR first, out-of-order runs and attempts cannot roll back a newer deployment", async () => {
  const { report, previews, deployments } = await fixture();
  const ids = await (await report(pr)).json();
  const latest = { run_number: "3", run_attempt: "2", sha: "c".repeat(40) };
  await report(latest, { ...success, status: "building" });
  await report(latest);
  await report(latest, { ...success, status: "building" });
  await report({ run_number: "3" }, { ...success, status: "failed" });
  await report({ ...pr, run_number: "2", run_attempt: "9" });
  expect(await previews()).toMatchObject([{ _id: ids.previewId, prNumber: 43 }]);
  expect(await deployments()).toMatchObject([{ _id: ids.deploymentId, commitSha: latest.sha, status: "success" }]);
});

test("an older PR report can link an existing branch without overwriting the latest commit", async () => {
  const { report, previews, deployments } = await fixture();
  await report({ run_number: "4" });
  await report({ ...pr, sha: "d".repeat(40) });
  expect(await previews()).toMatchObject([{ prNumber: 43 }]);
  expect(await deployments()).toMatchObject([{ commitSha: "a".repeat(40) }]);
});

test("an existing PR preview is reused by number and keeps a separate deployment per platform", async () => {
  const { t, args, report, previews, deployments } = await fixture();
  const previewId = await t.run(({ db }) => db.insert("previews", {
    appId: args.appId, previewSlug: "pr-43", prNumber: 43, status: "pending",
  }));
  expect((await (await report(pr)).json()).previewId).toBe(previewId);
  expect((await (await report({}, { ...success, platform: "android", type: "native" })).json()).previewId).toBe(previewId);
  expect(await previews()).toMatchObject([{ _id: previewId, previewSlug: branch, status: "published" }]);
  expect(await deployments()).toMatchObject([{ previewId }, { previewId }]);
});

for (const pushFirst of [true, false]) {
  test(`an old PR slug maps to the branch when the ${pushFirst ? "push" : "link"} arrives first`, async () => {
    const { t, args, report, previews, deployments } = await fixture();
    await t.run(({ db }) => db.insert("previews", {
      appId: args.appId, previewSlug: "pr-43", prNumber: 43, status: "published",
    }));
    if (pushFirst) await report();
    const link = await report(pr, { link: true });
    expect(link.status).toBe(200);
    const { previewId } = await link.json();
    expect((await (await report()).json()).previewId).toBe(previewId);
    expect(await (await report(pr, { link: true })).json()).toEqual({ previewId });
    expect((await previews()).filter(p => p.status !== "archived")).toMatchObject([
      { _id: previewId, previewSlug: branch, prNumber: 43 },
    ]);
    expect(await deployments()).toMatchObject([{ previewId }]);
  });
}

test("PR synchronization repairs a missed association without replacing the branch deployment", async () => {
  const { report, previews, deployments } = await fixture();
  const ids = await (await report()).json();
  const before = await deployments();
  const response = await report({ ...pr, run_number: "9", sha: "d".repeat(40) }, { link: true });
  expect(await response.json()).toEqual({ previewId: ids.previewId });
  expect(await previews()).toMatchObject([{ _id: ids.previewId, prNumber: 43, status: "published" }]);
  expect(await deployments()).toEqual(before);
  await report({ run_number: "8", sha: "f".repeat(40) });
  expect(await deployments()).toMatchObject([{ _id: ids.deploymentId, commitSha: "f".repeat(40) }]);
});

test("a PR linking before a push creates one pending preview and no synthetic deployment", async () => {
  const { report, previews, deployments } = await fixture();
  const { previewId } = await (await report(pr, { link: true })).json();
  expect(await deployments()).toEqual([]);
  expect(await previews()).toMatchObject([{ _id: previewId, prNumber: 43, status: "pending" }]);
  await report({ ...pr, ref: "refs/pull/42/merge" }, { link: true });
  expect((await (await report()).json()).previewId).toBe(previewId);
  expect(await previews()).toMatchObject([{ _id: previewId, prNumber: 43, status: "published" }]);
});

test("failure clears the previous URL, stale reports stay ignored, and retry restores publication", async () => {
  const { report, previews, deployments } = await fixture();
  const ids = await (await report()).json();
  const next = { ...pr, run_number: "3", sha: "b".repeat(40) };
  expect(await (await report(next, { platform: "web", status: "failed" })).json()).toEqual(ids);
  await report({ run_number: "2", run_attempt: "9" });
  await report(next);
  expect(await deployments()).toMatchObject([{ _id: ids.deploymentId, status: "failed", commitSha: next.sha }]);
  expect((await deployments())[0].url).toBeUndefined();
  expect(await previews()).toMatchObject([{ _id: ids.previewId, prNumber: 43, status: "pending" }]);
  await report({ ...next, run_attempt: "2" });
  expect(await deployments()).toMatchObject([{ _id: ids.deploymentId, status: "success", url: success.url }]);
  expect(await previews()).toMatchObject([{ _id: ids.previewId, status: "published" }]);
});

test("main is production and has no preview, even after a merge", async () => {
  const { report, previews, deployments } = await fixture();
  const main = { ref: "refs/heads/main" };
  const ids = await (await report(main)).json();
  expect(ids.previewId).toBeUndefined();
  expect(await (await report({ ...main, run_number: "2" })).json()).toEqual(ids);
  expect(await previews()).toEqual([]);
  expect(await deployments()).toMatchObject([{ environment: "production", _id: ids.deploymentId }]);
});

test("invalid identities, unsupported refs and payload overrides never create records", async () => {
  const { report, previews, deployments } = await fixture();
  expect((await report({ iss: "https://elsewhere.test" })).status).toBe(401);
  expect((await report({ aud: "https://elsewhere.test" })).status).toBe(401);
  expect((await report({ workflow_ref: repository + "/.github/workflows/other.yml@refs/heads/main" })).status).toBe(401);
  expect((await report({ repository_id: "456" })).status).toBe(404);
  expect((await report({ ref: "refs/tags/main" })).status).toBe(403);
  expect((await report({}, { link: true })).status).toBe(403);
  expect((await report({ ref: "refs/heads/main" }, { link: true })).status).toBe(403);
  expect((await report(pr, { link: true, prNumber: 99 })).status).toBe(400);
  expect((await report({ ...pr, job_workflow_ref: "other/workflow" }, { link: true })).status).toBe(403);
  expect((await report({ ...pr, head_ref: "" })).status).toBe(403);
  expect((await report({ ...pr, job_workflow_ref: "other/workflow" })).status).toBe(403);
  expect((await report({ event_name: "pull_request_target", ref: "refs/heads/main" })).status).toBe(403);
  for (const field of ["environment", "commitSha", "prNumber", "previewSlug"]) {
    expect((await report({}, { ...success, [field]: "production" })).status).toBe(400);
  }
  expect(await previews()).toEqual([]);
  expect(await deployments()).toEqual([]);
});

test("list endpoints check app ownership and page size", async () => {
  const { t, args, report } = await fixture();
  await report();
  const userId = await t.run(({ db }) => db.insert("users", {}));
  for (const list of [internal.previews.internal.list, internal.deployments.internal.list]) {
    await expect(t.query(list, { ...args, userId })).rejects.toThrow("App not found");
    await expect(t.query(list, { ...args, paginationOpts: { cursor: null, numItems: 101 } })).rejects.toThrow("page size");
  }
});

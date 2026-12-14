import { expect, test } from "bun:test";
import { defineTestApp } from "convex-test";
import { queryGeneric } from "convex/server";
import * as apps from "../convex/apps/index";
import * as deployments from "../convex/deployments";
import * as previews from "../convex/previews";
import schema from "../convex/schema";

const { api, createTest } = defineTestApp({ schema }).defineModules({
  "apps/index": apps,
  deployments,
  previews,
});
const run = {
  issuer: "https://token.actions.githubusercontent.com",
  repository_id: "123",
  ref: "refs/pull/42/merge",
  event_name: "pull_request",
  head_ref: "feat/search",
  sha: "a".repeat(40),
  run_id: "789",
  run_attempt: "1",
};
const preview = { githubRepoId: 123, branchId: run.ref, branchName: "feat-search-42", platform: "web" };
const main = { ...preview, branchId: "refs/heads/main", branchName: "main" };

async function setup() {
  const t = createTest({ transactionLimits: true });
  // In these tests the session subject is the user ID.
  t.registerComponent("auth", null, {
    "_generated/server.js": () => ({}),
    "public.ts": () => ({
      getSession: queryGeneric({ handler: (_, { sessionId }) => ({ userId: sessionId }) }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const appId = await t.run(({ db }) =>
    db.insert("apps", {
      userId,
      name: "Search",
      slug: "search",
      platforms: ["web", "ios"],
      githubOwner: "test",
      githubRepoName: "search",
      githubRepositoryId: 123,
      convexProjectId: 1,
    }),
  );
  return { t, appId, owner: t.withIdentity({ subject: userId }), github: t.withIdentity(run) };
}

test("each build gets its own pending deployment on one preview, across platforms and commits", async () => {
  const { t, appId, owner, github } = await setup();
  const first = await github.mutation(api.deployments.create, preview);
  const nextRun = t.withIdentity({ ...run, sha: "b".repeat(40), run_id: "790" });
  const second = await nextRun.mutation(api.deployments.create, { ...preview, platform: "ios" });
  const { previewId } = await t.run(({ db }) => db.get("deployments", first));
  const result = await owner.query(api.previews.get, { previewId });
  expect(result.preview).toMatchObject({
    appId,
    branchId: run.ref,
    previewSlug: preview.branchName,
    status: "pending",
  });
  expect(result.deployments.map((d) => d._id)).toEqual([second, first]);
  expect(result.deployments[1]).toMatchObject({
    appId,
    previewId,
    platform: "web",
    environment: "preview",
    type: "native",
    status: "pending",
    commitSha: run.sha,
  });
  expect(result.nextCursor).toBeNull();
});

test("identical preview slugs in different repositories stay separate", async () => {
  const { t, github, appId } = await setup();
  const otherId = await t.run(async ({ db }) => {
    const { _id, _creationTime, ...app } = await db.get("apps", appId);
    return db.insert("apps", { ...app, slug: "other", githubRepositoryId: 456 });
  });
  const first = await github.mutation(api.deployments.create, preview);
  const other = t.withIdentity({ ...run, repository_id: "456" });
  const next = await other.mutation(api.deployments.create, { ...preview, githubRepoId: 456 });
  const one = await t.run(({ db }) => db.get("deployments", first));
  const two = await t.run(({ db }) => db.get("deployments", next));
  expect(two.appId).toBe(otherId);
  expect(two.previewId).not.toBe(one.previewId);
});

test("only main builds appear in the app history, and only the owner can read either history", async () => {
  const { t, appId, owner, github } = await setup();
  const id = await github.mutation(api.deployments.create, preview);
  const { previewId } = await t.run(({ db }) => db.get("deployments", id));
  const push = t.withIdentity({ ...run, event_name: "push", ref: main.branchId, run_id: "791" });
  const production = await push.mutation(api.deployments.create, main);
  const result = await owner.query(api.apps.index.get, { appId });
  expect(result.app._id).toBe(appId);
  expect(result.deployments).toHaveLength(1);
  expect(result.deployments[0]).toMatchObject({ _id: production, environment: "production" });
  expect(result.deployments[0].previewId).toBeUndefined();
  expect((await owner.query(api.previews.get, { previewId })).deployments).toHaveLength(1);
  const stranger = t.withIdentity({ subject: await t.run(({ db }) => db.insert("users", {})) });
  expect(await t.query(api.apps.index.get, { appId })).toBeNull();
  expect(await t.query(api.previews.get, { previewId })).toBeNull();
  expect(await stranger.query(api.apps.index.get, { appId })).toBeNull();
  expect(await stranger.query(api.previews.get, { previewId })).toBeNull();
});

test("updates preserve type and clear previous failures on success", async () => {
  const { t, github } = await setup();
  const deploymentId = await github.mutation(api.deployments.create, preview);
  const read = () => t.run(({ db }) => db.get("deployments", deploymentId));
  await expect(
    github.mutation(api.deployments.update, { deploymentId, status: "success", url: "https://" }),
  ).rejects.toThrow("HTTPS");
  await github.mutation(api.deployments.update, { deploymentId, status: "error" });
  expect((await read()).errorMessage).toBeUndefined();
  await github.mutation(api.deployments.update, {
    deploymentId,
    status: "error",
    errorMessage: "Build failed",
    type: "ota",
  });
  expect(await read()).toMatchObject({ status: "error", errorMessage: "Build failed", type: "ota" });
  await github.mutation(api.deployments.update, {
    deploymentId,
    status: "success",
    url: "https://example.com",
  });
  const done = await read();
  expect(done).toMatchObject({ status: "success", type: "ota", url: "https://example.com" });
  expect(done.errorMessage).toBeUndefined();
});

test("reports cannot impersonate a repository, PR, main push or another run attempt", async () => {
  const { t, github } = await setup();
  const create = api.deployments.create;
  await expect(t.mutation(create, preview)).rejects.toThrow("GitHub Actions");
  await expect(
    t.withIdentity({ ...run, issuer: "https://example.com" }).mutation(create, preview),
  ).rejects.toThrow("GitHub Actions");
  await expect(github.mutation(create, { ...preview, githubRepoId: 456 })).rejects.toThrow("Repository");
  await expect(github.mutation(create, main)).rejects.toThrow("ref");
  const prTarget = t.withIdentity({ ...run, ref: main.branchId, event_name: "pull_request_target" });
  await expect(prTarget.mutation(create, main)).rejects.toThrow("push to main");
  await expect(github.mutation(create, { ...preview, branchName: "feat-search-3" })).rejects.toThrow();
  await expect(github.mutation(create, { ...preview, branchName: "other-42" })).rejects.toThrow();
  const unknown = t.withIdentity({ ...run, repository_id: "456" });
  await expect(unknown.mutation(create, { ...preview, githubRepoId: 456 })).rejects.toThrow("No app");
  const deploymentId = await github.mutation(create, preview);
  const update = { deploymentId, status: "success" };
  for (const claims of [{ repository_id: "456" }, { run_id: "1000" }, { run_attempt: "2" }]) {
    await expect(
      t.withIdentity({ ...run, ...claims }).mutation(api.deployments.update, update),
    ).rejects.toThrow();
  }
});

test("writes stay bounded and the owner can page through every build", async () => {
  const { t, owner, github } = await setup();
  const ids = [];
  for (let i = 0; i < 51; i++) {
    const id = await github.run((ctx) =>
      ctx.runMutation(api.deployments.create, preview, {
        transactionLimits: { documentsRead: 2, documentsWritten: 2 },
      }),
    );
    ids.push(id);
  }
  await github.run((ctx) =>
    ctx.runMutation(
      api.deployments.update,
      { deploymentId: ids[0], status: "success" },
      {
        transactionLimits: { documentsRead: 2, documentsWritten: 1 },
      },
    ),
  );
  const { previewId } = await t.run(({ db }) => db.get("deployments", ids[0]));
  const first = await owner.query(api.previews.get, { previewId });
  expect(first.deployments).toHaveLength(50);
  const last = await owner.query(api.previews.get, { previewId, cursor: first.nextCursor });
  expect(last.nextCursor).toBeNull();
  expect([...first.deployments, ...last.deployments].map((d) => d._id)).toEqual(ids.reverse());
});

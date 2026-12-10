/// <reference types="vite/client" />
import { convexTest, type TestConvex } from "convex-test";
import { generateKeyPair, SignJWT, type KeyLike } from "jose";
import { beforeAll, expect, test, vi } from "vitest";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import schema from "./schema";

const key = vi.hoisted(() => ({ publicKey: undefined as KeyLike | undefined }));
vi.mock("jose", async (importOriginal) => ({
  ...await importOriginal<typeof import("jose")>(),
  createRemoteJWKSet: (url: URL) => {
    expect(url.href).toBe("https://token.actions.githubusercontent.com/.well-known/jwks");
    return () => key.publicKey;
  },
}));

const modules = import.meta.glob("./**/*.ts");
const issuer = "https://token.actions.githubusercontent.com";
const audience = "https://some-deployment.convex.site";
const repo = { repositoryId: 4242, owner: "acme", repo: "demo" };
const production = { environment: "production", platform: "web", commitSha: "abc", status: "success" };
const preview = { ...production, environment: "preview", previewSlug: "pr-7", prNumber: 7 };
const link = internal.apps.linkGitHubRepository;
const route = "/github/deployment-report";
let privateKey: KeyLike;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  key.publicKey = pair.publicKey;
});

async function token({
  run = 1, attempt = 1, repositoryId = String(repo.repositoryId), aud = audience,
  iss = issuer, issuedAt = Math.floor(Date.now() / 1000), expires = "5m",
} = {}) {
  return new SignJWT({
    repository_id: repositoryId,
    workflow_ref: "acme/demo/.github/workflows/deploy.yml@refs/heads/main",
    run_number: String(run),
    run_attempt: String(attempt),
  })
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(iss)
    .setAudience(aud)
    .setSubject("repo:acme/demo:ref:refs/heads/main")
    .setIssuedAt(issuedAt)
    .setNotBefore(issuedAt - 30)
    .setExpirationTime(expires)
    .sign(privateKey);
}

function post(t: TestConvex<typeof schema>, jwt: string, body: string) {
  return t.fetch(route, {
    method: "POST", headers: { authorization: `Bearer ${jwt}` }, body,
  });
}

function send(t: TestConvex<typeof schema>, jwt: string, body: object) {
  return post(t, jwt, JSON.stringify(body));
}

async function addApp(t: TestConvex<typeof schema>, slug = "demo") {
  return t.run(async ({ db }) => {
    const userId = await db.insert("users", {});
    return db.insert("apps", { userId, slug, name: slug });
  });
}

async function setup() {
  const t = convexTest(schema, modules);
  const appId = await addApp(t);
  await t.mutation(link, { appId, ...repo });
  return { t, appId };
}

function deployments(t: TestConvex<typeof schema>) {
  return t.run(({ db }) => db.query("deployments").collect());
}

test("repository linking is unique, repeatable, and supports renames", async () => {
  const { t, appId } = await setup();
  const otherApp = await addApp(t, "other");
  await expect(t.mutation(link, { appId: otherApp, ...repo })).rejects.toThrow("another app");
  await expect(t.mutation(link, { appId, ...repo, repositoryId: 1 })).rejects.toThrow("different GitHub");
  await t.mutation(link, { appId, ...repo, repo: "renamed" });
  const response = await send(t, await token(), production);
  expect(response.status).toBe(200);
  expect(await t.run(({ db }) => db.get("apps", appId))).toMatchObject({
    githubRepositoryId: repo.repositoryId, githubRepoName: "renamed",
  });
});

test("an unknown repository and conflicting repository rows fail without writing", async () => {
  const t = convexTest(schema, modules);
  const appId = await addApp(t);
  const jwt = await token();
  expect((await send(t, jwt, production)).status).toBe(404);
  expect((await send(t, jwt, preview)).status).toBe(404);
  const otherApp = await addApp(t, "other");
  await t.mutation(link, { appId, ...repo });
  await t.run(({ db }) => db.patch("apps", otherApp, { githubRepositoryId: repo.repositoryId }));
  expect((await send(t, jwt, preview)).status).toBe(500);
  expect(await deployments(t)).toEqual([]);
  expect(await t.run(({ db }) => db.query("previews").collect())).toEqual([]);
});

test("the HTTP action checks signature, issuer, expiration, audience, and repository ID", async () => {
  const { t } = await setup();
  const signed = await token();
  const badSignature = signed.replace(/(?<=\.)[^.]+$/, "invalid");
  const invalid = [
    badSignature,
    await token({ iss: "https://other.example" }),
    await token({ expires: "1 hour ago" }),
    await token({ aud: "wrong-deployment" }),
    await token({ repositoryId: "9007199254740993" }),
  ];
  for (const jwt of invalid) {
    expect((await send(t, jwt, production)).status).toBe(401);
  }
  expect((await t.fetch(route, { method: "POST" })).status).toBe(401);
  expect(await deployments(t)).toEqual([]);
});

test("the HTTP action validates the payload and enforces the body cap without Content-Length", async () => {
  const { t } = await setup();
  const jwt = await token();
  for (const body of [
    { ...production, url: "http://example.org" },
    { ...production, url: "https://" },
    { ...production, type: "native" },
    { ...production, repositoryId: 123 },
    { ...preview, prNumber: 0 },
  ]) {
    expect((await send(t, jwt, body)).status).toBe(400);
  }
  expect((await post(t, jwt, "{")).status).toBe(400);
  expect((await post(t, jwt, " ".repeat(32_769))).status).toBe(413);
  expect(await deployments(t)).toEqual([]);
});

test("reports upsert a single row and keep preview, app, and platform identities separate", async () => {
  const { t, appId } = await setup();
  const jwt = await token();
  const [first, retry] = await Promise.all([send(t, jwt, preview), send(t, jwt, preview)]);
  expect(first.status).toBe(200);
  const result = await first.json() as { previewId: Doc<"previews">["_id"] };
  expect(await retry.json()).toEqual(result);
  expect(await t.run(({ db }) => db.get("previews", result.previewId))).toMatchObject({
    appId, prNumber: 7, status: "pending",
  });
  expect((await send(t, jwt, { ...preview, prNumber: 8 })).status).toBe(409);
  expect((await send(t, jwt, production)).status).toBe(200);
  expect((await send(t, jwt, { ...preview, platform: "ios", type: "ota" })).status).toBe(200);

  const otherApp = await addApp(t, "other");
  await t.mutation(link, { appId: otherApp, ...repo, repositoryId: 4444 });
  expect((await send(t, await token({ repositoryId: "4444" }), preview)).status).toBe(200);
  expect(await deployments(t)).toHaveLength(4);
  expect(await t.run(({ db }) => db.query("previews").collect())).toHaveLength(2);
});

test.each(["archived", "published"] as const)("reports preserve the %s preview state", async (status) => {
  const { t } = await setup();
  const response = await send(t, await token(), preview);
  expect(response.status).toBe(200);
  const { previewId } = await response.json() as { previewId: Doc<"previews">["_id"] };
  await t.run(({ db }) => db.patch("previews", previewId, { status }));
  expect((await send(t, await token({ run: 2 }), preview)).status).toBe(200);
  expect(await t.run(({ db }) => db.get("previews", previewId))).toMatchObject({ status });
});

test("new runs and attempts win, while a current run can finish with the same token", async () => {
  const { t } = await setup();
  const ios = { ...preview, platform: "ios" };
  const jwt = await token({ run: 2 });
  const start = await send(t, jwt, { ...ios, status: "building" });
  expect(start.status).toBe(200);
  const complete = await send(t, jwt, { ...ios, type: "ota", url: "https://example.org" });
  expect(await complete.json()).toEqual(await start.json());
  await send(t, jwt, { ...ios, status: "building" });
  await send(t, await token({ run: 1, attempt: 3 }), { ...ios, commitSha: "stale" });
  expect(await deployments(t)).toMatchObject([
    { commitSha: "abc", status: "success", type: "ota", url: "https://example.org" },
  ]);

  const next = await token({ run: 2, attempt: 2 });
  await send(t, next, { ...ios, status: "building" });
  await send(t, next, { ...ios, status: "failed" });
  await send(t, jwt, ios);
  const [deployment] = await deployments(t);
  expect(deployment.status).toBe("failed");
  expect(deployment.url).toBeUndefined();
  expect(deployment.type).toBeUndefined();
});

/// <reference types="vite/client" />
import { registerCore, sessionIdentity } from "@convex-dev/auth/test";
import { convexTest, type TestConvex } from "convex-test";
import { expect, test } from "vitest";
import { api, components } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");

function setup() {
  const t = convexTest(schema, modules);
  registerCore(t);
  return t;
}

async function signIn(t: TestConvex<typeof schema>, userId: Id<"users">) {
  // Exercise real session lookup with a seeded account, independent of password WASM.
  const tokens = await t.mutation(components.auth.public._internal_dangerous_signIn, {
    userId,
    componentPath: "authPassword",
    claims: { method: "usernamePassword", profile: {} },
    accessTokenTtlSeconds: 60,
    refreshInactivityTimeoutSeconds: 600,
    sessionMaxLifetimeSeconds: 600,
  });
  return { client: t.withIdentity(sessionIdentity(tokens)), tokens };
}

test("app creation and all three getters require the app owner's active session", async () => {
  const t = setup();
  const [ownerId, otherId] = await t.run(async ({ db }) => [
    await db.insert("users", {}),
    await db.insert("users", {}),
  ]);
  const { client: owner, tokens } = await signIn(t, ownerId);
  const { client: other } = await signIn(t, otherId);

  await expect(t.mutation(api.apps.create, { name: "Demo" })).rejects.toThrow("Unauthenticated");
  const appId = await owner.mutation(api.apps.create, { name: " Demo " });
  const [previewId, deploymentId] = await t.run(async ({ db }) => {
    const previewId = await db.insert("previews", {
      appId, previewSlug: "pr-1", prNumber: 1, status: "pending",
    });
    const deploymentId = await db.insert("deployments", {
      appId, previewId, environment: "preview", platform: "web",
      commitSha: "abc", status: "success", updatedAt: 1,
    });
    return [previewId, deploymentId];
  });

  expect(await owner.query(api.apps.get, { appId })).toMatchObject({
    userId: ownerId, name: "Demo", slug: "demo",
  });
  expect(await owner.query(api.previews.get, { previewId })).toMatchObject({ appId });
  expect(await owner.query(api.deployments.get, { deploymentId })).toMatchObject({ appId, previewId });
  for (const client of [t, other]) {
    expect(await client.query(api.apps.get, { appId })).toBeNull();
    expect(await client.query(api.previews.get, { previewId })).toBeNull();
    expect(await client.query(api.deployments.get, { deploymentId })).toBeNull();
  }

  await owner.mutation(api.auth.signOut, { refreshToken: tokens.refreshToken });
  expect(await owner.query(api.apps.get, { appId })).toBeNull();
});

test("app creation copies the existing GitHub owner and allocates distinct slugs", async () => {
  const t = setup();
  const userId = await t.run(async ({ db }) => {
    const id = await db.insert("users", {});
    await db.insert("connections", {
      userId: id, github: { owner: "acme", installationId: "1" },
    });
    return id;
  });
  const { client } = await signIn(t, userId);
  const ids = await Promise.all(
    Array.from({ length: 2 }, () => client.mutation(api.apps.create, { name: "Café" })),
  );
  const apps = await Promise.all(ids.map((appId) => client.query(api.apps.get, { appId })));
  expect(apps.map((app) => app?.slug).sort()).toEqual(["cafe", "cafe-2"]);
  expect(apps.map((app) => app?.githubOwner)).toEqual(["acme", "acme"]);

  const localName = await client.mutation(api.apps.create, { name: "ภาษาไทย" });
  expect(await client.query(api.apps.get, { appId: localName })).toMatchObject({
    name: "ภาษาไทย", slug: "app",
  });
  await expect(client.mutation(api.apps.create, { name: "!!!" })).rejects.toThrow("letter or number");
});

test("app names require at least three characters after trimming", async () => {
  const t = setup();
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const { client } = await signIn(t, userId);

  for (const name of ["", " A ", " AB ", "猫🐈"]) {
    await expect(client.mutation(api.apps.create, { name }))
      .rejects.toThrow("name must be at least 3 characters");
  }

  const appId = await client.mutation(api.apps.create, { name: "  Æon  " });
  expect(await client.query(api.apps.get, { appId })).toMatchObject({
    name: "Æon", slug: "aeon",
  });
});

test("the final slug suffix is available and fits the length limit", async () => {
  const t = setup();
  const base = "a".repeat(61);
  const name = base + "abc";
  const userId = await t.run(async ({ db }) => {
    const id = await db.insert("users", {});
    for (let suffix = 1; suffix < 99; suffix++) {
      const slug = suffix === 1 ? name : base + (suffix < 10 ? "a" : "") + "-" + suffix;
      await db.insert("apps", { userId: id, slug, name });
    }
    return id;
  });
  const { client } = await signIn(t, userId);
  const appId = await client.mutation(api.apps.create, { name });
  expect(await client.query(api.apps.get, { appId })).toMatchObject({ slug: base + "-99" });
  await expect(client.mutation(api.apps.create, { name })).rejects.toThrow("unique slug");
});

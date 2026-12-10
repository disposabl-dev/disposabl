/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { api } from "./_generated/api.js";
import { deriveSlugAndName } from "./apps.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

const appArgs = { slug: "demo", name: "Demo" };

// Owner-path coverage via real sessions needs the auth components
// registered; their password WASM glue doesn't resolve under
// convex-test (see vitest.config.mts history), so these tests pin
// the signed-out contract only.
describe("signed-out access", () => {
  test("getters return null instead of throwing", async () => {
    const t = convexTest(schema, modules);
    const ids = await t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      const appId = await ctx.db.insert("apps", { ...appArgs, userId });
      const previewId = await ctx.db.insert("previews", {
        appId,
        previewSlug: "pr-1",
        prNumber: 1,
        status: "pending",
      });
      const deploymentId = await ctx.db.insert("deployments", {
        appId,
        environment: "production",
        platform: "web",
        commitSha: "abc",
        status: "success",
        updatedAt: 1,
      });
      return { appId, previewId, deploymentId };
    });
    await expect(t.query(api.apps.get, { appId: ids.appId })).resolves.toBeNull();
    await expect(
      t.query(api.previews.get, { previewId: ids.previewId }),
    ).resolves.toBeNull();
    await expect(
      t.query(api.deployments.get, { deploymentId: ids.deploymentId }),
    ).resolves.toBeNull();
  });

  test("apps.create while signed out throws Unauthenticated", async () => {
    const t = convexTest(schema, modules);
    await expect(t.mutation(api.apps.create, appArgs)).rejects.toThrow(
      "Unauthenticated",
    );
  });
});

describe("deriveSlugAndName", () => {
  test("derives slug from name and name from slug", () => {
    expect(deriveSlugAndName({ name: "My Cool App" })).toEqual({
      slug: "my-cool-app",
      name: "My Cool App",
    });
    expect(deriveSlugAndName({ slug: "demo-app" })).toEqual({
      slug: "demo-app",
      name: "Demo App",
    });
    expect(deriveSlugAndName({ slug: "demo", name: "Demo" })).toEqual({
      slug: "demo",
      name: "Demo",
    });
    // Long names slugify-truncate to the 64-char slug limit.
    expect(
      deriveSlugAndName({ name: "word ".repeat(30) }).slug.length,
    ).toBeLessThanOrEqual(64);
  });

  test("requires one of slug/name and a valid slug", () => {
    expect(() => deriveSlugAndName({})).toThrow("slug or name is required");
    expect(() => deriveSlugAndName({ slug: "Bad Slug" })).toThrow(
      "Invalid slug",
    );
  });
});

import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "../convex/_generated/api.js";
import schema from "../convex/schema.js";

const modules = import.meta.glob("../convex/**/*.ts");

async function seedApp(t: ReturnType<typeof convexTest>) {
  return t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const appId = await ctx.db.insert("apps", {
      userId,
      slug: "demo",
      name: "Demo",
      githubOwner: "acme",
      githubRepoName: "demo",
      githubRepositoryId: 4242,
      convexProjectId: 1,
    });
    return { userId, appId };
  });
}

describe("deployments.reportFromOidc", () => {
  test("unknown repository resolves to no app and writes nothing", async () => {
    const t = convexTest(schema, modules);
    const result = await t.mutation(
      internal.deployments.reportFromOidc,
      {
        githubRepositoryId: 9999,
        environment: "production",
        platform: "web",
        commitSha: "abc",
        status: "success",
      },
    );
    expect(result).toEqual({ ok: false });
    const deployments = await t.run(async (ctx) =>
      ctx.db.query("deployments").collect(),
    );
    expect(deployments).toHaveLength(0);
  });

  test("preview report creates pending preview and upserts deployment in place", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);

    const first = await t.mutation(internal.deployments.reportFromOidc, {
      githubRepositoryId: 4242,
      environment: "preview",
      platform: "web",
      commitSha: "aaa",
      status: "building",
      previewSlug: "pr-7",
      prNumber: 7,
    });
    if (!first.ok) throw new Error("expected ok");
    expect(first.previewId).toBeDefined();

    const previews = await t.run(async (ctx) =>
      ctx.db.query("previews").collect(),
    );
    expect(previews).toHaveLength(1);
    expect(previews[0].status).toBe("pending");

    // Mark published out of band: later reports must not reset it.
    await t.run(async (ctx) => {
      await ctx.db.patch("previews", first.previewId!, {
        status: "published",
      });
    });

    const second = await t.mutation(internal.deployments.reportFromOidc, {
      githubRepositoryId: 4242,
      environment: "preview",
      platform: "web",
      commitSha: "bbb",
      status: "success",
      url: "https://preview.example.com",
      previewSlug: "pr-7",
      prNumber: 7,
    });
    if (!second.ok) throw new Error("expected ok");
    expect(second.previewId).toEqual(first.previewId);
    expect(second.deploymentId).toEqual(first.deploymentId);

    // A report without url clears the previous one (current-result rows).
    await t.mutation(internal.deployments.reportFromOidc, {
      githubRepositoryId: 4242,
      environment: "preview",
      platform: "web",
      commitSha: "ccc",
      status: "success",
      previewSlug: "pr-7",
      prNumber: 7,
    });

    const deployments = await t.run(async (ctx) =>
      ctx.db.query("deployments").collect(),
    );
    expect(deployments).toHaveLength(1);
    expect(deployments[0].commitSha).toBe("ccc");
    expect(deployments[0].url).toBeUndefined();
    expect(deployments[0].updatedAt).toBeGreaterThan(0);

    const previewsAfter = await t.run(async (ctx) =>
      ctx.db.query("previews").collect(),
    );
    expect(previewsAfter).toHaveLength(1);
    expect(previewsAfter[0].status).toBe("published");
  });

  test("production and other-platform preview reports get their own rows", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);
    const base = {
      githubRepositoryId: 4242,
      commitSha: "abc",
      status: "success" as const,
    };
    const prod = await t.mutation(internal.deployments.reportFromOidc, {
      ...base,
      environment: "production",
      platform: "web",
    });
    const iosPreview = await t.mutation(internal.deployments.reportFromOidc, {
      ...base,
      environment: "preview",
      platform: "ios",
      type: "ota",
      previewSlug: "pr-9",
      prNumber: 9,
    });
    if (!prod.ok || !iosPreview.ok) throw new Error("expected ok");
    expect(iosPreview.deploymentId).not.toEqual(prod.deploymentId);

    const again = await t.mutation(internal.deployments.reportFromOidc, {
      ...base,
      commitSha: "def",
      environment: "production",
      platform: "web",
    });
    if (!again.ok) throw new Error("expected ok");
    expect(again.deploymentId).toEqual(prod.deploymentId);

    const deployments = await t.run(async (ctx) =>
      ctx.db.query("deployments").collect(),
    );
    expect(deployments).toHaveLength(2);
    const prodRow = deployments.find((d) => d._id === prod.deploymentId);
    expect(prodRow?.commitSha).toBe("def");
  });
});

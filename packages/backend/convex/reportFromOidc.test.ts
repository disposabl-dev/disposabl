/// <reference types="vite/client" />
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import { internal } from "./_generated/api.js";
import schema from "./schema.js";

const modules = import.meta.glob("./**/*.ts");

type Test = ReturnType<typeof convexTest>;

async function seedApp(
  t: Test,
  githubRepositoryId = 4242,
  slug = "demo",
) {
  return t.run(async (ctx) => {
    const userId = await ctx.db.insert("users", {});
    const appId = await ctx.db.insert("apps", {
      userId,
      slug,
      name: "Demo",
      githubOwner: "acme",
      githubRepoName: slug,
      githubRepositoryId,
      convexProjectId: 1,
    });
    return { userId, appId };
  });
}

const report = internal.deployments.reportFromOidc;

describe("deployments.reportFromOidc", () => {
  test("unknown repository writes neither deployments nor previews", async () => {
    const t = convexTest(schema, modules);
    for (const args of [
      {
        environment: "production" as const,
        platform: "web" as const,
      },
      {
        environment: "preview" as const,
        platform: "web" as const,
        previewSlug: "pr-1",
        prNumber: 1,
      },
    ]) {
      const result = await t.mutation(report, {
        githubRepositoryId: 9999,
        commitSha: "abc",
        status: "success",
        ...args,
      });
      expect(result).toEqual({ ok: false });
    }
    expect(await t.run(async (ctx) => ctx.db.query("deployments").collect()))
      .toHaveLength(0);
    expect(await t.run(async (ctx) => ctx.db.query("previews").collect()))
      .toHaveLength(0);
  });

  test("preview report creates pending preview and upserts deployment in place", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);

    const first = await t.mutation(report, {
      githubRepositoryId: 4242,
      environment: "preview",
      platform: "web",
      commitSha: "aaa",
      status: "building",
      previewSlug: "pr-7",
      prNumber: 7,
    });
    if (!first.ok || !first.previewId) throw new Error("expected ok");
    const previewId = first.previewId;

    const previews = await t.run(async (ctx) =>
      ctx.db.query("previews").collect(),
    );
    expect(previews).toHaveLength(1);
    expect(previews[0].status).toBe("pending");

    // Mark published out of band: later reports must not reset it.
    await t.run(async (ctx) => {
      await ctx.db.patch("previews", previewId, {
        status: "published",
      });
    });

    const second = await t.mutation(report, {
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
    await t.mutation(report, {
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
    const prod = await t.mutation(report, {
      ...base,
      environment: "production",
      platform: "web",
    });
    const iosPreview = await t.mutation(report, {
      ...base,
      environment: "preview",
      platform: "ios",
      type: "ota",
      previewSlug: "pr-9",
      prNumber: 9,
    });
    if (!prod.ok || !iosPreview.ok) throw new Error("expected ok");
    expect(iosPreview.deploymentId).not.toEqual(prod.deploymentId);

    // Omitting `type` on the next ios report clears it.
    await t.mutation(report, {
      ...base,
      environment: "preview",
      platform: "ios",
      previewSlug: "pr-9",
      prNumber: 9,
    });

    const again = await t.mutation(report, {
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
    expect(deployments.find((d) => d._id === prod.deploymentId)?.commitSha)
      .toBe("def");
    expect(deployments.find((d) => d._id === iosPreview.deploymentId)?.type)
      .toBeUndefined();
  });

  test("same slug on a different app creates a separate preview", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t, 4242, "demo");
    await seedApp(t, 5555, "other");
    const args = {
      environment: "preview" as const,
      platform: "web" as const,
      commitSha: "abc",
      status: "success" as const,
      previewSlug: "pr-1",
      prNumber: 1,
    };
    const a = await t.mutation(report, { ...args, githubRepositoryId: 4242 });
    const b = await t.mutation(report, { ...args, githubRepositoryId: 5555 });
    if (!a.ok || !b.ok) throw new Error("expected ok");
    expect(b.previewId).not.toEqual(a.previewId);
    expect(await t.run(async (ctx) => ctx.db.query("previews").collect()))
      .toHaveLength(2);
  });

  test("slug bound to a different PR, and missing preview fields, are rejected", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);
    const base = {
      githubRepositoryId: 4242,
      environment: "preview" as const,
      platform: "web" as const,
      commitSha: "abc",
      status: "success" as const,
    };
    await t.mutation(report, { ...base, previewSlug: "pr-7", prNumber: 7 });
    const mismatch = await t.mutation(report, {
      ...base,
      previewSlug: "pr-7",
      prNumber: 8,
    });
    expect(mismatch).toEqual({ ok: false, reason: "preview_pr_mismatch" });
    await expect(
      t.mutation(report, { ...base, prNumber: 7 }),
    ).rejects.toThrow("require previewSlug");
    await expect(
      t.mutation(report, { ...base, previewSlug: "pr-8", prNumber: 0 }),
    ).rejects.toThrow("require previewSlug");
    expect(await t.run(async (ctx) => ctx.db.query("previews").collect()))
      .toHaveLength(1);
    expect(await t.run(async (ctx) => ctx.db.query("deployments").collect()))
      .toHaveLength(1);
  });

  test("archived preview re-enters pending when its slug is reused", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);
    const args = {
      githubRepositoryId: 4242,
      environment: "preview" as const,
      platform: "web" as const,
      commitSha: "abc",
      status: "success" as const,
      previewSlug: "pr-3",
      prNumber: 3,
    };
    const first = await t.mutation(report, args);
    if (!first.ok || !first.previewId) throw new Error("expected ok");
    const previewId = first.previewId;
    await t.run(async (ctx) => {
      await ctx.db.patch("previews", previewId, { status: "archived" });
    });
    await t.mutation(report, args);
    const previews = await t.run(async (ctx) =>
      ctx.db.query("previews").collect(),
    );
    expect(previews).toHaveLength(1);
    expect(previews[0].status).toBe("pending");

    // A stale report must not flip it back: archive again, then send
    // a report older than the deployment row.
    await t.run(async (ctx) => {
      await ctx.db.patch("previews", previewId, { status: "archived" });
    });
    await t.mutation(report, { ...args, commitSha: "stale", reportedAt: 1 });
    const afterStale = await t.run(async (ctx) =>
      ctx.db.query("previews").collect(),
    );
    expect(afterStale[0].status).toBe("archived");
    const deployments = await t.run(async (ctx) =>
      ctx.db.query("deployments").collect(),
    );
    expect(deployments[0].commitSha).toBe("abc");
  });

  test("stale report is ignored; newer report applies", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);
    const base = {
      githubRepositoryId: 4242,
      environment: "production" as const,
      platform: "web" as const,
      status: "success" as const,
    };
    const first = await t.mutation(report, {
      ...base,
      commitSha: "new",
      reportedAt: Date.now(),
    });
    if (!first.ok) throw new Error("expected ok");
    const stale = await t.mutation(report, {
      ...base,
      commitSha: "stale",
      status: "building",
      reportedAt: 1,
    });
    if (!stale.ok) throw new Error("expected ok");
    expect(stale.deploymentId).toEqual(first.deploymentId);
    await t.mutation(report, {
      ...base,
      commitSha: "newer",
      reportedAt: Date.now() + 60_000,
    });
    const deployments = await t.run(async (ctx) =>
      ctx.db.query("deployments").collect(),
    );
    expect(deployments).toHaveLength(1);
    expect(deployments[0].commitSha).toBe("newer");
  });

  test("concurrent identical reports collapse to one preview and deployment", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t);
    const args = {
      githubRepositoryId: 4242,
      environment: "preview" as const,
      platform: "web" as const,
      commitSha: "abc",
      status: "success" as const,
      previewSlug: "pr-5",
      prNumber: 5,
    };
    const [a, b] = await Promise.all([
      t.mutation(report, args),
      t.mutation(report, args),
    ]);
    if (!a.ok || !b.ok) throw new Error("expected ok");
    expect(b.deploymentId).toEqual(a.deploymentId);
    expect(await t.run(async (ctx) => ctx.db.query("previews").collect()))
      .toHaveLength(1);
    expect(await t.run(async (ctx) => ctx.db.query("deployments").collect()))
      .toHaveLength(1);
  });

  test("duplicate app rows for one repository fail closed", async () => {
    const t = convexTest(schema, modules);
    await seedApp(t, 4242, "demo");
    await seedApp(t, 4242, "demo-clone");
    await expect(
      t.mutation(report, {
        githubRepositoryId: 4242,
        environment: "production",
        platform: "web",
        commitSha: "abc",
        status: "success",
      }),
    ).rejects.toThrow();
    expect(await t.run(async (ctx) => ctx.db.query("deployments").collect()))
      .toHaveLength(0);
  });
});

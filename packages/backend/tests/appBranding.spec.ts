import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { createSkillsAdapter } from "libfx/skills";
import { describe, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import {
  BASE_INSTRUCTIONS,
  DEFAULT_SKILLS,
  ROLE_PROMPTS,
  STARTER_APP_ICON_SHA256,
} from "../convex/agent/config";
import { GITHUB_ACTIONS_ISSUER } from "../convex/constants";
import {
  artifactFilename,
  contentDispositionAttachment,
  defaultPackageName,
  normalizePackageName,
  sanitizeArtifactBaseName,
  sanitizeSvgIcon,
} from "../convex/lib/core";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

function createTestEnv() {
  const t = convexTest(schema, modules);
  registerStateMachines(t);
  t.registerComponent("auth", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./public.ts": async () => ({
      getSession: queryGeneric({
        args: { sessionId: v.string() },
        handler: async (_ctx, { sessionId }) => ({ userId: sessionId }),
      }),
    }),
  });
  t.registerComponent("files", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      generateUploadUrl: mutationGeneric({
        args: { userId: v.string(), disposition: v.string(), contentType: v.string() },
        handler: async (_ctx, { disposition, contentType }) => ({
          method: "PUT",
          fileId: "file_apk_1",
          contentType,
          disposition,
          url: "https://s3.us-west-004.backblazeb2.com/test-bucket/files/u/file_apk_1",
        }),
      }),
      deleteFiles: mutationGeneric({
        args: { userId: v.string(), fileIds: v.array(v.string()) },
        handler: async (_ctx, { fileIds }) => fileIds.length,
      }),
    }),
  });
  t.registerComponent("publishing", defineSchema({}), {
    "./_generated/api.js": async () => ({}),
    "./lib.ts": async () => ({
      purgeApp: mutationGeneric({
        args: { appId: v.string() },
        handler: async () => null,
      }),
    }),
  });
  return t;
}

describe("app branding, package names, and artifact filenames", () => {
  test("defaultPackageName and normalizePackageName enforce cross-platform reverse-DNS IDs", () => {
    expect(defaultPackageName("Acme-Co", "snowglobe-3d")).toBe("com.acmeco.snowglobe3d");
    expect(defaultPackageName("123Labs", "99-balloons")).toBe("com.a123labs.a99balloons");
    expect(normalizePackageName("  Dev.Disposabl.SnowGlobe3D  ")).toBe("dev.disposabl.snowglobe3d");
    expect(() => normalizePackageName("invalid")).toThrow(/reverse-domain package name/i);
    expect(() => normalizePackageName("com.my-app.test")).toThrow(/reverse-domain package name/i);
    expect(() => normalizePackageName("com.123.app")).toThrow(/reverse-domain package name/i);
  });

  test("artifactFilename and contentDispositionAttachment preserve spaces and real app names", () => {
    expect(sanitizeArtifactBaseName("SnowGlobe 3D", "snowglobe-3d")).toBe("SnowGlobe 3D");
    expect(sanitizeArtifactBaseName("GTA 6: Lat Krabang / Neon", "gta-6")).toBe(
      "GTA 6 Lat Krabang Neon",
    );
    expect(artifactFilename("SnowGlobe 3D", "snowglobe-3d", "apk")).toBe("SnowGlobe 3D.apk");
    expect(artifactFilename("Most Wanted 3D", "most-wanted-3d", "ipa")).toBe("Most Wanted 3D.ipa");
    expect(artifactFilename("SnowGlobe 3D", "snowglobe-3d", "sim.zip")).toBe(
      "SnowGlobe 3D iOS Simulator.zip",
    );
    expect(contentDispositionAttachment("SnowGlobe 3D.apk")).toBe(
      'attachment; filename="SnowGlobe 3D.apk"; filename*=UTF-8\'\'SnowGlobe%203D.apk',
    );
    expect(contentDispositionAttachment("Café Notes.apk")).toBe(
      'attachment; filename="Caf_ Notes.apk"; filename*=UTF-8\'\'Caf%C3%A9%20Notes.apk',
    );
  });

  test("sanitizeSvgIcon accepts clean SVG icons and blocks unsafe markup", () => {
    const clean =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#FF6B57"/></svg>';
    expect(sanitizeSvgIcon(`  ${clean}  `)).toBe(clean);
    expect(() => sanitizeSvgIcon("<div>not svg</div>")).toThrow(/valid <svg>/i);
    expect(() =>
      sanitizeSvgIcon('<svg viewBox="0 0 64 64"><script>alert(1)</script></svg>'),
    ).toThrow(/cannot contain scripts/i);
    expect(() =>
      sanitizeSvgIcon('<svg viewBox="0 0 64 64" onload="alert(1)"></svg>'),
    ).toThrow(/cannot contain scripts/i);
    expect(() =>
      sanitizeSvgIcon('<svg viewBox="0 0 64 64"><image href="https://evil.test/x.png"/></svg>'),
    ).toThrow(/cannot contain scripts/i);
  });

  test("apps persist packageName & logo icons, serve real spaced APK filenames, and purge icon storage", async () => {
    const t = createTestEnv();
    const userId = await t.run(async (ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    await t.run(async (ctx) => {
      await ctx.db.insert("connections", {
        userId,
        github: { owner: "acme", installationId: "123", member: { id: 1, login: "acme" } },
        convex: { teamId: 42, teamSlug: "acme", sealedAccessToken: "sealed" },
      });
    });

    const iconStorageId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob(["<svg viewBox='0 0 64 64'></svg>"], { type: "image/svg+xml" })),
    );

    const appId = await t.mutation(internal.apps.internal.create, {
      target: {
        userId,
        name: "SnowGlobe 3D",
        github: { owner: "acme", installationId: "123", member: { id: 1, login: "acme" } },
        teamId: 42,
        from: 1,
      },
      packageName: "com.acme.snowglobe3d",
      iconStorageId,
      githubRepoName: "snowglobe-3d",
      githubRepositoryId: 901,
      convexProjectId: 99,
      platforms: ["web", "android", "ios"],
    });

    const initial = await authed.query(api.apps.index.get, { appId });
    expect(initial?.app.packageName).toBe("com.acme.snowglobe3d");
    expect(initial?.app.iconUrl).toBeTruthy();

    // Update branding (new packageName + replacement icon)
    const nextIconId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" })),
    );
    const updated = await t.mutation(internal.apps.internal.updateBranding, {
      userId,
      appId,
      packageName: "dev.acme.snowglobe3d",
      iconStorageId: nextIconId,
    });
    expect(updated.packageName).toBe("dev.acme.snowglobe3d");
    expect(updated.iconUrl).toBeTruthy();
    // Old icon blob should have been cleaned up
    const oldBlob = await t.run(async (ctx) => ctx.db.system.get("_storage", iconStorageId));
    expect(oldBlob).toBeNull();

    // Android native build upload URL uses real app name with spaces: "SnowGlobe 3D.apk"
    const now = Date.now();
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 901,
        installationId: "123",
        commitSha: "sha-apk-1",
        runCreatedAt: now,
        runId: 55,
        updatedAt: now,
        finished: false,
      },
    });
    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 901,
        installationId: "123",
        commitSha: "sha-apk-1",
        runId: 55,
        updatedAt: now + 500,
        finished: false,
        job: { platforms: ["android"], createdAt: now + 100, type: "native", status: "building" },
      },
    });

    const oidc = t.withIdentity({
      issuer: GITHUB_ACTIONS_ISSUER,
      event_name: "push",
      ref: "refs/heads/main",
      repository: "acme/snowglobe-3d",
      repository_id: "901",
      run_id: "55",
      workflow_ref: "acme/snowglobe-3d/.github/workflows/pipeline.yml@refs/heads/main",
      sha: "sha-apk-1",
    } as never);

    const uploads = await oidc.mutation(api.deployments.index.generateUploadUrls, {
      platform: "android",
    });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.extension).toBe("apk");
    expect(uploads[0]!.disposition).toBe(
      'attachment; filename="SnowGlobe 3D.apk"; filename*=UTF-8\'\'SnowGlobe%203D.apk',
    );

    await t.mutation(internal.deployments.internal.report, {
      event: {
        repositoryId: 901,
        installationId: "123",
        commitSha: "sha-apk-1",
        runId: 55,
        updatedAt: now + 1000,
        finished: false,
        job: { platforms: ["android"], createdAt: now + 100, type: "native", status: "success" },
      },
    });

    const withBuild = await authed.query(api.apps.index.get, { appId });
    const androidDep = withBuild?.deployments.find((d) => d.platform === "android");
    expect(androidDep?.artifacts?.[0]?.name).toBe("SnowGlobe 3D.apk");

    // Purge cleans up the current icon storage file as well
    const purged = await t.mutation(internal.apps.internal.purgeRecords, { userId, appId });
    expect(purged.done).toBe(true);
    expect(purged.deletedFiles).toBeGreaterThanOrEqual(2);
    const remainingIcon = await t.run(async (ctx) => ctx.db.system.get("_storage", nextIconId));
    expect(remainingIcon).toBeNull();
  });

  test("workflow docs routing and agent prompts enforce installed kit docs and a bespoke app icon", () => {
    const starterIconBytes = readFileSync(
      resolve(import.meta.dirname, "../../../apps/app/public/app-icon.png"),
    );
    const starterIconSha = createHash("sha256").update(starterIconBytes).digest("hex");
    expect(STARTER_APP_ICON_SHA256).toBe(starterIconSha);

    const adapted = createSkillsAdapter(DEFAULT_SKILLS);
    const docsSkill = DEFAULT_SKILLS.find((skill) => skill.name === "disposabl-docs");
    expect(docsSkill).toBeDefined();
    expect(adapted.instructions).toContain("node_modules/@disposabl/kit/docs/what-to-use-when.md");
    expect(adapted.instructions).toContain(STARTER_APP_ICON_SHA256);
    expect(docsSkill!.instructions).toContain("create-icon-upload-url");
    expect(docsSkill!.instructions).toContain("update-branding");
    expect(docsSkill!.instructions).toContain(".app.iconUrl");
    expect(BASE_INSTRUCTIONS).toContain(STARTER_APP_ICON_SHA256);
    expect(ROLE_PROMPTS.design).toContain(STARTER_APP_ICON_SHA256);
    expect(ROLE_PROMPTS.cto).toContain(STARTER_APP_ICON_SHA256);
    expect(ROLE_PROMPTS.cto).toContain(".app.iconUrl");

    const v2RunnerSource = readFileSync(
      resolve(import.meta.dirname, "../convex/v2/agent/runner.ts"),
      "utf8",
    );
    expect(v2RunnerSource).toContain("node_modules/@disposabl/kit/docs/what-to-use-when.md");
    expect(v2RunnerSource).toContain("disposabl apps update-branding");
  });
});

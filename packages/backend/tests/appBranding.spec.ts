import { register as registerStateMachines } from "@convex-dev/state-machines/test";
import { convexTest } from "convex-test";
import { defineSchema, mutationGeneric, queryGeneric } from "convex/server";
import { v } from "convex/values";
import { describe, expect, test } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { GITHUB_ACTIONS_ISSUER } from "../convex/constants";
import { BASE_INSTRUCTIONS } from "../convex/v2/components/agent/constants";
import {
  artifactFilename,
  contentDispositionAttachment,
  defaultPackageName,
  parseIconDataUrl,
  sanitizeArtifactBaseName,
  sanitizeSvgIcon,
} from "../convex/v2/lib/core";
import schema from "../convex/schema";

const modules = import.meta.glob("../convex/**/*.{ts,js}");

const PNG_1X1_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function toDataUrl(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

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

describe("app branding, icons, package names, and artifact filenames", () => {
  test("defaultPackageName enforces cross-platform reverse-DNS IDs", () => {
    expect(defaultPackageName("Acme-Co", "snowglobe-3d")).toBe("com.acmeco.snowglobe3d");
    expect(defaultPackageName("123Labs", "99-balloons")).toBe("com.a123labs.a99balloons");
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

  test("sanitizeSvgIcon and parseIconDataUrl accept PNG/JPEG/WebP/SVG and reject invalid or unsafe payloads", () => {
    const cleanSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#FF6B57"/></svg>';
    expect(sanitizeSvgIcon(`  ${cleanSvg}  `)).toBe(cleanSvg);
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

    expect(parseIconDataUrl(toDataUrl("image/png", PNG_1X1_BYTES)).contentType).toBe("image/png");
    expect(parseIconDataUrl(toDataUrl("image/jpeg", JPEG_BYTES)).contentType).toBe("image/jpeg");
    expect(parseIconDataUrl(toDataUrl("image/webp", WEBP_BYTES)).contentType).toBe("image/webp");
    const svgDataUrl = toDataUrl("image/svg+xml", new TextEncoder().encode(cleanSvg));
    expect(parseIconDataUrl(svgDataUrl).contentType).toBe("image/svg+xml");

    expect(() => parseIconDataUrl("not-a-data-url")).toThrow(/data URL/i);
    expect(() => parseIconDataUrl(toDataUrl("image/gif", PNG_1X1_BYTES))).toThrow(/PNG, JPEG, WebP, or SVG/i);
    expect(parseIconDataUrl(toDataUrl("image/png", JPEG_BYTES)).contentType).toBe("image/jpeg");
    expect(() => parseIconDataUrl(toDataUrl("image/png", new Uint8Array([1, 2, 3, 4])))).toThrow(
      /valid PNG, JPEG, WebP, or SVG/i,
    );
    expect(() =>
      parseIconDataUrl(
        toDataUrl(
          "image/svg+xml",
          new TextEncoder().encode('<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>'),
        ),
      ),
    ).toThrow(/cannot contain scripts/i);
  });

  test("v2 apps support icon upload URL, iconDataUrl (PNG/WebP/JPEG/SVG), blob cleanup, spaced APK names, and purge", async () => {
    const t = createTestEnv();
    const userId = await t.run(async (ctx) => ctx.db.insert("users", {}));
    const authed = t.withIdentity({ subject: userId });

    // 1. createIconUploadUrl exposes a storage upload URL + 5 MB cap
    const upload = await authed.mutation(api.v2.apps.index.createIconUploadUrl, {});
    expect(upload.uploadUrl).toBeTruthy();
    expect(upload.maxBytes).toBe(5 * 1024 * 1024);
    const platformUpload = await t.mutation(internal.v2.apps.internal.createIconUploadUrl, { userId });
    expect(platformUpload.uploadUrl).toBeTruthy();

    const initialIconId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob(["<svg viewBox='0 0 64 64'></svg>"], { type: "image/svg+xml" })),
    );
    const appId = await t.run(async (ctx) => {
      await ctx.db.insert("v2Connections", {
        userId,
        github: { owner: "acme", installationId: "123", member: { id: 1, login: "acme" } },
        convex: { teamId: 42, teamSlug: "acme", accessToken: "sealed" },
      });
      const id = await ctx.db.insert("v2Apps", {
        userId,
        idempotencyKey: "branding-test-1",
        name: "SnowGlobe 3D",
        iconStorageId: initialIconId,
        platforms: ["web", "android", "ios"],
        features: [],
        visibility: "private",
        state: {
          kind: "ready",
          slug: "snowglobe-3d",
          github: { owner: "acme", installationId: "123", repoName: "snowglobe-3d", repositoryId: 901 },
          convex: { teamId: 42, projectId: 99, deploymentName: "snowglobe-prod", siteUrl: "https://snowglobe-prod.convex.site" },
          readyAt: Date.now(),
        },
      });
      await ctx.db.insert("v2AppConnections", {
        appId: id,
        androidKeystore: { alias: "upload", keystore: "sealed" },
      });
      return id;
    });

    const initial = await authed.query(api.v2.apps.index.get, { appId });
    expect(initial?.packageName).toBe("com.acme.snowglobe3d");
    expect(initial?.iconUrl).toBeTruthy();

    // 2. Update icon via single-call PNG iconDataUrl -> replaces & deletes old icon blob
    const afterPng = await authed.action(api.v2.apps.index.update, {
      appId,
      iconDataUrl: toDataUrl("image/png", PNG_1X1_BYTES),
    });
    expect(afterPng.iconUrl).toBeTruthy();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", initialIconId))).toBeNull();
    const pngIconId = (await t.run((ctx) => ctx.db.get("v2Apps", appId)))!.iconStorageId!;
    expect(pngIconId).toBeTruthy();

    // 3. Update icon via WebP iconDataUrl -> replaces & deletes PNG blob
    const afterWebp = await authed.action(api.v2.apps.index.update, {
      appId,
      iconDataUrl: toDataUrl("image/webp", WEBP_BYTES),
    });
    expect(afterWebp.iconUrl).toBeTruthy();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", pngIconId))).toBeNull();

    // 4. Update icon via uploaded iconStorageId clones into an isolated app-owned blob and NEVER deletes caller-supplied blobs
    const cleanSvgId = await t.run(async (ctx) =>
      ctx.storage.store(
        new Blob(['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>'], {
          type: "image/svg+xml",
        }),
      ),
    );
    await authed.action(api.v2.apps.index.update, { appId, iconStorageId: cleanSvgId });
    const liveSvgId = (await t.run((ctx) => ctx.db.get("v2Apps", appId)))!.iconStorageId!;
    expect(liveSvgId).not.toBe(cleanSvgId);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", cleanSvgId))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", liveSvgId))).not.toBeNull();
    // Resubmitting current live SVG icon with an invalid name must NOT delete the live icon
    await expect(
      authed.action(api.v2.apps.index.update, { appId, name: "   ", iconStorageId: liveSvgId }),
    ).rejects.toThrow();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", liveSvgId))).not.toBeNull();

    const uploadedIconId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob([JPEG_BYTES], { type: "image/jpeg" })),
    );
    const afterUpload = await authed.action(api.v2.apps.index.update, {
      appId,
      iconStorageId: uploadedIconId,
    });
    expect(afterUpload.iconUrl).toBeTruthy();
    const clonedJpegId = (await t.run((ctx) => ctx.db.get("v2Apps", appId)))!.iconStorageId!;
    expect(clonedJpegId).not.toBe(uploadedIconId);
    // Previous app-owned SVG blob was cleaned up, while caller-supplied JPEG blob remains untouched
    expect(await t.run((ctx) => ctx.db.system.get("_storage", liveSvgId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", uploadedIconId))).not.toBeNull();

    // Rejected caller-supplied blobs (e.g. another user's attachment) must NEVER be deleted
    const unsafeSvgId = await t.run(async (ctx) =>
      ctx.storage.store(
        new Blob(['<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>'], { type: "image/svg+xml" }),
      ),
    );
    await expect(
      authed.action(api.v2.apps.index.update, { appId, iconStorageId: unsafeSvgId }),
    ).rejects.toThrow(/cannot contain scripts/i);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", unsafeSvgId))).not.toBeNull();

    const otherUsersFileId = await t.run(async (ctx) =>
      ctx.storage.store(new Blob([new Uint8Array([1, 2, 3, 4])], { type: "image/png" })),
    );
    await expect(
      authed.action(api.v2.apps.index.update, { appId, iconStorageId: otherUsersFileId }),
    ).rejects.toThrow(/valid PNG, JPEG, WebP, or SVG/i);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", otherUsersFileId))).not.toBeNull();

    // Gateway alias keeps gateway/index:resolve working alongside v2/gateway:resolve
    expect(await t.query(api.gateway.index.resolve, { hostname: "snowglobe-3d.disposabl.xyz" })).toEqual({
      origin: "https://snowglobe-prod.convex.site",
    });

    // 5. Android native build upload URL uses real app name with spaces: "SnowGlobe 3D.apk"
    const now = Date.now();
    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: 901,
        installationId: "123",
        commitSha: "sha-apk-1",
        runId: 55,
        createdAt: now,
        updatedAt: now,
        platforms: ["android"],
        type: "native",
        status: "building",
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

    const uploads = await oidc.mutation(api.v2.deployments.index.generateUploadUrls, {
      platform: "android",
    });
    expect(uploads).toHaveLength(1);
    expect(uploads[0]!.extension).toBe("apk");
    expect(uploads[0]!.disposition).toBe(
      'attachment; filename="SnowGlobe 3D.apk"; filename*=UTF-8\'\'SnowGlobe%203D.apk',
    );

    await t.mutation(internal.v2.deployments.internal.reportJob, {
      event: {
        repositoryId: 901,
        installationId: "123",
        commitSha: "sha-apk-1",
        runId: 55,
        createdAt: now,
        updatedAt: now + 1000,
        platforms: ["android"],
        type: "native",
        status: "success",
      },
    });

    const withBuild = await authed.query(api.v2.apps.index.getBySlug, { slug: "snowglobe-3d" });
    const androidDep = withBuild?.deployments.find((d) => d.platform === "android");
    expect(androidDep?.artifacts?.[0]?.name).toBe("SnowGlobe 3D.apk");

    // 6. Purge cleans up the app's own cloned icon blob without touching the original caller-supplied blob
    const { deleteSeq } = await t.mutation(internal.v2.apps.internal.beginDelete, { userId, appId });
    const purged = await t.mutation(internal.v2.apps.internal.purgeRecords, { userId, appId, deleteSeq });
    expect(purged.done).toBe(true);
    expect(purged.deletedFiles).toBe(1);
    expect(await t.run((ctx) => ctx.db.system.get("_storage", clonedJpegId))).toBeNull();
    expect(await t.run((ctx) => ctx.db.system.get("_storage", uploadedIconId))).not.toBeNull();
  });

  test("shared agent instructions enforce installed kit docs, view_image, and bespoke app branding", () => {
    expect(BASE_INSTRUCTIONS).toContain("view_image");
    expect(BASE_INSTRUCTIONS).toContain("generate_image");
    expect(BASE_INSTRUCTIONS).toContain("node_modules/@disposabl/kit/docs/what-to-use-when.md");
    expect(BASE_INSTRUCTIONS).toContain("apps/app/.one/docs/README.md");
    expect(BASE_INSTRUCTIONS).toContain("packages/backend/node_modules/convex/docs/what-to-use-when.md");
    expect(BASE_INSTRUCTIONS).toContain("disposabl v2 apps update");
    expect(BASE_INSTRUCTIONS).toContain("icon-data-url");
  });
});

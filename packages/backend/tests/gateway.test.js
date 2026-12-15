import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { defineTestApp } from "convex-test";
import { httpRouter, queryGeneric } from "convex/server";
import * as apps from "../convex/apps/index";
import * as appInternal from "../convex/apps/internal";
import * as deployments from "../convex/deployments/internal";
import { workflowEvent } from "../convex/deployments/github";
import * as gateway from "../convex/gateway/index";
import {
  appHostname,
  appOrigin,
  brandDeployment,
  brandedUrl,
  convexSiteOrigin,
  hostnameLabel,
  MAX_DNS_LABEL,
  previewHostname,
  previewLabel,
  previewOrigin,
} from "../convex/lib/domains";
import * as previews from "../convex/previews/index";
import * as previewInternal from "../convex/previews/internal";
import schema from "../convex/schema";

const router = httpRouter();
router.route({ path: "/webhooks/github", method: "POST", handler: workflowEvent });

const { api, internal, createTest } = defineTestApp({ schema }).defineModules({
  "apps/index": apps,
  "apps/internal": appInternal,
  "deployments/internal": deployments,
  "gateway/index": gateway,
  "previews/index": previews,
  "previews/internal": previewInternal,
  http: { default: router },
});

const secret = crypto.randomUUID();
const environment = {
  CONVEX_SITE_URL: "https://local.convex.site",
  GITHUB_WEBHOOK_SECRET: secret,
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

async function setup() {
  const t = createTest({ transactionLimits: true });
  t.registerComponent("auth", null, {
    "_generated/server.js": () => ({}),
    "public.ts": () => ({
      getSession: queryGeneric({ handler: (_, { sessionId }) => ({ userId: sessionId }) }),
    }),
  });
  const userId = await t.run(({ db }) => db.insert("users", {}));
  const owner = t.withIdentity({ subject: userId });

  async function insertApp(overrides = {}) {
    return t.run(({ db }) =>
      db.insert("apps", {
        userId,
        name: "Trail Notes",
        slug: "trail-notes",
        platforms: ["web", "android"],
        githubOwner: "acme",
        githubInstallationId: "111",
        githubRepoName: "trail-notes",
        githubRepositoryId: 123,
        convexProjectId: 1001,
        convexSiteUrl: "https://happy-otter-101.convex.site",
        ...overrides,
      }),
    );
  }

  async function deliver(repositoryId, event, payload) {
    const body = JSON.stringify({
      installation: { id: 111 },
      repository: { id: repositoryId },
      ...payload,
    });
    const signature = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
    const response = await t.fetch("/webhooks/github", {
      method: "POST",
      body,
      headers: { "X-GitHub-Event": event, "X-Hub-Signature-256": signature },
    });
    expect(response.status).toBe(204);
  }

  return { t, userId, owner, insertApp, deliver };
}

test("domain helpers normalize labels, truncate long previews deterministically, and brand only app web/api/mcp URLs", () => {
  expect(appHostname("trail-notes")).toBe("trail-notes.disposabl.xyz");
  expect(appOrigin("trail-notes")).toBe("https://trail-notes.disposabl.xyz");
  expect(previewHostname("trail-notes", "feat-dark-mode-17")).toBe(
    "trail-notes--feat-dark-mode-17.disposabl.xyz",
  );
  expect(previewOrigin("trail-notes", "feat-dark-mode-17")).toBe(
    "https://trail-notes--feat-dark-mode-17.disposabl.xyz",
  );

  // Long combined labels are capped to 63 DNS chars with deterministic disambiguating hashes.
  const longA = previewLabel("super-long-application-slug-name", `feature-${"a".repeat(80)}-42`);
  const longB = previewLabel("super-long-application-slug-name", `feature-${"a".repeat(80)}-43`);
  expect(longA.length).toBeLessThanOrEqual(MAX_DNS_LABEL);
  expect(longB.length).toBeLessThanOrEqual(MAX_DNS_LABEL);
  expect(longA).not.toBe(longB);
  expect(longA).toContain("--");
  expect(hostnameLabel(`${longA}.disposabl.xyz`)).toBe(longA);
  expect(hostnameLabel(`${longB}.disposabl.xyz`)).toBe(longB);

  // Hostname label validation.
  expect(hostnameLabel("Trail-Notes.Disposabl.XYZ.")).toBe("trail-notes");
  expect(hostnameLabel("trail-notes--feat-12.disposabl.xyz")).toBe("trail-notes--feat-12");
  for (const invalid of [
    "",
    "disposabl.xyz",
    "a.b.disposabl.xyz",
    "-leading.disposabl.xyz",
    "trailing-.disposabl.xyz",
    `${"a".repeat(64)}.disposabl.xyz`,
    "trail-notes.convex.site",
    "https://trail-notes.disposabl.xyz",
  ]) {
    expect(hostnameLabel(invalid)).toBeUndefined();
  }

  // Convex site origin extraction & URL branding (including regional Convex deployments).
  expect(convexSiteOrigin("https://happy-otter-101.convex.site/")).toBe(
    "https://happy-otter-101.convex.site",
  );
  expect(convexSiteOrigin("https://happy-otter-101.eu-west-1.convex.site/")).toBe(
    "https://happy-otter-101.eu-west-1.convex.site",
  );
  expect(convexSiteOrigin("https://evil.example/")).toBeUndefined();
  expect(convexSiteOrigin("http://happy-otter-101.convex.site")).toBeUndefined();

  expect(brandedUrl("https://happy-otter-101.convex.site", "https://trail-notes.disposabl.xyz")).toBe(
    "https://trail-notes.disposabl.xyz",
  );
  expect(brandedUrl("https://happy-otter-101.convex.site/", "https://trail-notes.disposabl.xyz")).toBe(
    "https://trail-notes.disposabl.xyz/",
  );
  expect(
    brandedUrl("https://happy-otter-101.convex.site/openapi.json", "https://trail-notes.disposabl.xyz"),
  ).toBe("https://trail-notes.disposabl.xyz/openapi.json");
  expect(brandedUrl("https://custom.example.com/app", "https://trail-notes.disposabl.xyz")).toBe(
    "https://custom.example.com/app",
  );

  // Native artifact downloads hosted on Disposabl's own .convex.site must never be branded.
  const androidBuild = {
    platform: "android",
    url: "https://local.convex.site/download?file=abc",
  };
  expect(brandDeployment(androidBuild, "https://trail-notes.disposabl.xyz")).toEqual(androidBuild);
  expect(
    brandDeployment(
      { platform: "web", url: "https://happy-otter-101.convex.site" },
      "https://trail-notes.disposabl.xyz",
    ).url,
  ).toBe("https://trail-notes.disposabl.xyz");
  expect(
    brandDeployment(
      { platform: "mcp", url: "https://happy-otter-101.convex.site/mcp" },
      "https://trail-notes.disposabl.xyz",
    ).url,
  ).toBe("https://trail-notes.disposabl.xyz/mcp");
});

test("gateway resolves production apps, backfills legacy apps, and rejects non-convex origins", async () => {
  const { t, userId, owner, insertApp, deliver } = await setup();
  const appId = await insertApp();

  // Production app resolves immediately from convexSiteUrl.
  expect(await t.query(api.gateway.index.resolve, { hostname: "trail-notes.disposabl.xyz" })).toEqual({
    origin: "https://happy-otter-101.convex.site",
  });
  expect(await t.query(api.gateway.index.resolve, { hostname: "Trail-Notes.Disposabl.XYZ." })).toEqual({
    origin: "https://happy-otter-101.convex.site",
  });
  expect(await t.query(api.gateway.index.resolve, { hostname: "unknown.disposabl.xyz" })).toBeNull();
  expect(await t.query(api.gateway.index.resolve, { hostname: "evil.example" })).toBeNull();

  // Apps API exposes the branded .disposabl.xyz origin across get, list, and getBySlug.
  const fetched = await owner.query(api.apps.index.get, { appId });
  expect(fetched.app.url).toBe("https://trail-notes.disposabl.xyz");
  const publicList = await owner.query(api.apps.index.list, {});
  expect(publicList[0].app.url).toBe("https://trail-notes.disposabl.xyz");
  const bySlug = await owner.query(api.apps.index.getBySlug, { slug: "trail-notes" });
  expect(bySlug.app.url).toBe("https://trail-notes.disposabl.xyz");
  const listed = await t.query(internal.apps.internal.list, { userId });
  expect(listed[0].url).toBe("https://trail-notes.disposabl.xyz");

  // Legacy app without convexSiteUrl resolves after a production web deploy and backfills convexSiteUrl.
  const legacyId = await insertApp({
    name: "Legacy App",
    slug: "legacy-app",
    githubRepoName: "legacy-app",
    githubRepositoryId: 456,
    convexProjectId: 1002,
    convexSiteUrl: undefined,
  });
  expect(await t.query(api.gateway.index.resolve, { hostname: "legacy-app.disposabl.xyz" })).toBeNull();
  expect((await owner.query(api.apps.index.get, { appId: legacyId })).app.url).toBeUndefined();

  const sha = "a".repeat(40);
  await deliver(456, "workflow_run", {
    action: "requested",
    workflow_run: {
      id: 700,
      path: ".github/workflows/pipeline.yml",
      event: "push",
      head_repository: { id: 456 },
      head_sha: sha,
      head_branch: "main",
      created_at: "2026-12-10T12:00:00Z",
    },
  });
  await deliver(456, "workflow_job", {
    action: "completed",
    workflow_job: {
      run_id: 700,
      head_branch: "main",
      workflow_name: "Pipeline",
      head_sha: sha,
      name: "web",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-10T12:00:10Z",
      completed_at: "2026-12-10T12:01:00Z",
      steps: [{ name: "Published web at https://legacy-prod-456.convex.site", conclusion: "success" }],
    },
  });

  expect(await t.query(api.gateway.index.resolve, { hostname: "legacy-app.disposabl.xyz" })).toEqual({
    origin: "https://legacy-prod-456.convex.site",
  });
  const legacyDoc = await t.run(({ db }) => db.get("apps", legacyId));
  expect(legacyDoc.convexSiteUrl).toBe("https://legacy-prod-456.convex.site");
  const legacyPresented = await owner.query(api.apps.index.get, { appId: legacyId });
  expect(legacyPresented.app.url).toBe("https://legacy-app.disposabl.xyz");
  expect(legacyPresented.deployments.find((d) => d.platform === "web").url).toBe(
    "https://legacy-app.disposabl.xyz",
  );
  const legacyBySlug = await owner.query(api.apps.index.getBySlug, { slug: "legacy-app" });
  expect(legacyBySlug.app.url).toBe("https://legacy-app.disposabl.xyz");
  expect(legacyBySlug.deployments.find((d) => d.platform === "web").url).toBe(
    "https://legacy-app.disposabl.xyz",
  );

  // SSRF guard: non-.convex.site origins are never returned by gateway:resolve.
  await insertApp({
    name: "Untrusted",
    slug: "untrusted",
    githubRepoName: "untrusted",
    githubRepositoryId: 789,
    convexProjectId: 1003,
    convexSiteUrl: "https://169.254.169.254",
  });
  expect(await t.query(api.gateway.index.resolve, { hostname: "untrusted.disposabl.xyz" })).toBeNull();
});

test("gateway resolves PR, branch, long-slug, rebuilding, and legacy previews while branding preview deployments", async () => {
  const { t, userId, owner, insertApp, deliver } = await setup();
  const appId = await insertApp();
  const otherAppId = await insertApp({
    name: "Maps",
    slug: "maps",
    githubRepoName: "maps",
    githubRepositoryId: 999,
    convexProjectId: 2002,
    convexSiteUrl: "https://maps-prod-999.convex.site",
  });

  // 1. PR preview for trail-notes.
  const prRun = {
    id: 801,
    path: ".github/workflows/pipeline.yml",
    event: "pull_request",
    head_repository: { id: 123 },
    head_sha: "a".repeat(40),
    head_branch: "Feat/Search",
    pull_requests: [{ number: 42, head: { repo: { id: 123 }, ref: "Feat/Search" } }],
    created_at: "2026-12-10T12:00:00Z",
  };
  await deliver(123, "workflow_run", { action: "requested", workflow_run: prRun });
  await deliver(123, "workflow_job", {
    action: "completed",
    workflow_job: {
      run_id: 801,
      head_branch: "Feat/Search",
      workflow_name: "Pipeline",
      head_sha: prRun.head_sha,
      name: "web (PR 42)",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-10T12:00:10Z",
      completed_at: "2026-12-10T12:01:00Z",
      steps: [{ name: "Published web at https://preview-pr-42.convex.site", conclusion: "success" }],
    },
  });

  const prPreview = await t.run(({ db }) =>
    db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId).eq("previewSlug", "feat-search-42"))
      .unique(),
  );
  expect(prPreview.hostname).toBe("trail-notes--feat-search-42.disposabl.xyz");
  expect(
    await t.query(api.gateway.index.resolve, { hostname: "trail-notes--feat-search-42.disposabl.xyz" }),
  ).toEqual({ origin: "https://preview-pr-42.convex.site" });

  // Preview read APIs brand .convex.site to the preview's .disposabl.xyz origin.
  const previewResult = await owner.query(api.previews.index.get, { previewId: prPreview._id });
  expect(previewResult.deployments[0].url).toBe("https://trail-notes--feat-search-42.disposabl.xyz");
  const publicPreviewList = await owner.query(api.previews.index.list, { appId });
  expect(publicPreviewList[0].deployments[0].url).toBe("https://trail-notes--feat-search-42.disposabl.xyz");
  const previewList = await t.query(internal.previews.internal.list, { userId, appId });
  expect(previewList[0].deployments[0].url).toBe("https://trail-notes--feat-search-42.disposabl.xyz");

  // While a follow-up commit is pending, gateway keeps resolving to the last successful preview deployment.
  await deliver(123, "workflow_run", {
    action: "requested",
    workflow_run: { ...prRun, id: 802, head_sha: "b".repeat(40), created_at: "2026-12-10T12:05:00Z" },
  });
  expect(
    await t.query(api.gateway.index.resolve, { hostname: "trail-notes--feat-search-42.disposabl.xyz" }),
  ).toEqual({ origin: "https://preview-pr-42.convex.site" });

  // 2. Direct branch preview with a very long branch name (> 63 chars combined).
  const longBranch = `feat/${"very-long-branch-segment-".repeat(4)}end`;
  const branchRun = {
    id: 803,
    path: ".github/workflows/pipeline.yml",
    event: "push",
    head_repository: { id: 123 },
    head_sha: "c".repeat(40),
    head_branch: longBranch,
    pull_requests: [],
    created_at: "2026-12-10T12:10:00Z",
  };
  await deliver(123, "workflow_run", { action: "requested", workflow_run: branchRun });
  await deliver(123, "workflow_job", {
    action: "completed",
    workflow_job: {
      run_id: 803,
      head_branch: longBranch,
      workflow_name: "Pipeline",
      head_sha: branchRun.head_sha,
      name: "web",
      status: "completed",
      conclusion: "success",
      created_at: "2026-12-10T12:10:10Z",
      completed_at: "2026-12-10T12:11:00Z",
      steps: [{ name: "Published web at https://long-branch-preview.convex.site", conclusion: "success" }],
    },
  });
  const allTrailPreviews = await t.run(({ db }) =>
    db
      .query("previews")
      .withIndex("by_appId_and_previewSlug", (q) => q.eq("appId", appId))
      .collect(),
  );
  const longPreview = allTrailPreviews.find((p) => p._id !== prPreview._id);
  expect(longPreview.hostname.endsWith(".disposabl.xyz")).toBe(true);
  expect(hostnameLabel(longPreview.hostname).length).toBeLessThanOrEqual(MAX_DNS_LABEL);
  expect(await t.query(api.gateway.index.resolve, { hostname: longPreview.hostname })).toEqual({
    origin: "https://long-branch-preview.convex.site",
  });

  // 3. Another app with the same previewSlug resolves independently, including legacy rows without `hostname`.
  const legacyPreviewId = await t.run(async ({ db }) => {
    const id = await db.insert("previews", {
      appId: otherAppId,
      branchId: "refs/pull/42/merge",
      previewSlug: "feat-search-42",
      status: "published",
    });
    await db.insert("deployments", {
      appId: otherAppId,
      previewId: id,
      environment: "preview",
      platform: "web",
      commitSha: "d".repeat(40),
      type: "native",
      status: "success",
      url: "https://maps-pr-42.convex.site",
      updatedAt: 1000,
    });
    return id;
  });
  expect(
    await t.query(api.gateway.index.resolve, { hostname: "maps--feat-search-42.disposabl.xyz" }),
  ).toEqual({ origin: "https://maps-pr-42.convex.site" });
  expect(await t.query(api.gateway.index.resolve, { hostname: "maps--pr-42.disposabl.xyz" })).toEqual({
    origin: "https://maps-pr-42.convex.site",
  });
  const legacyPreviewResult = await owner.query(api.previews.index.get, { previewId: legacyPreviewId });
  expect(legacyPreviewResult.deployments[0].url).toBe("https://maps--feat-search-42.disposabl.xyz");
});

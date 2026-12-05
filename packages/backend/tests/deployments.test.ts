import { expect, test } from "bun:test";
import { branchPreviewOrigin, hostnameLabel, previewOrigin } from "../../disposabl-kit/server/domains";
import { createDeployKeys, deleteProject } from "../convex/apps/actions/convex";
import { deleteRepository } from "../convex/apps/actions/github";
import { prepareAppleStoreApp } from "../convex/connections/apple/appleApi";
import { acceptsRelease, deploymentIdentity, parseReport, prPreviewNames } from "../convex/deployments/validation";

const ref = "refs/heads/main";
const claims = {
  event_name: "push", repository: "customer/example", repository_id: "42", ref,
  workflow_ref: `customer/example/.github/workflows/deploy.yml@${ref}`,
  job_workflow_ref: `disposabl-dev/create-disposabl-app/.github/workflows/deploy.yml@${ref}`,
  sha: "f".repeat(40), run_id: "101", run_number: "10", run_attempt: "2",
};

test("only the trusted caller workflow identifies a production run or preview", () => {
  expect(deploymentIdentity(claims)).toEqual({
    repositoryId: 42, githubOwner: "customer", commitSha: claims.sha, run: { id: 101, number: 10, attempt: 2 }, pullRequest: undefined,
  });
  expect(deploymentIdentity({ ...claims, event_name: "pull_request", ref: "refs/pull/17/merge", head_ref: "preview/Mode_Toggle",
    workflow_ref: "customer/example/.github/workflows/deploy.yml@refs/pull/17/merge" }))
    .toMatchObject({ pullRequest: 17, headBranch: "preview/Mode_Toggle" });
  expect(deploymentIdentity({ ...claims, head_ref: "unrelated" })).not.toHaveProperty("headBranch");
  expect(deploymentIdentity({ ...claims, event_name: "pull_request_target" })).toBeNull();
  expect(deploymentIdentity({ ...claims, job_workflow_ref: claims.workflow_ref })).toBeNull();
  expect(deploymentIdentity({ ...claims, workflow_ref: claims.workflow_ref.replace("deploy.yml", "other.yml") })).toBeNull();
  expect(deploymentIdentity({ ...claims, repository_id: "12345678901234567890" })).toBeNull();
});

test("PR preview slugs use a normalized branch and the PR number", () => {
  expect(prPreviewNames("demo", 17, "preview/Mode_Toggle")).toEqual({
    previewSlug: "demo-preview-mode-toggle-17", previewName: "preview/Mode_Toggle (PR #17)",
  });
  expect(prPreviewNames("demo", 18, "preview/mode-toggle").previewSlug).toBe("demo-preview-mode-toggle-18");
  expect(prPreviewNames("demo", 19, "✨").previewSlug).toBe("demo-branch-19");
  expect(prPreviewNames("demo", 20, `feature/${"a".repeat(200)}`).previewSlug)
    .toMatch(/^demo-feature-a{112}-20$/);
  expect(prPreviewNames("demo-preview", 17, "mode-toggle", 42).previewSlug)
    .toBe("demo-preview-mode-toggle---repo-42-17");
  expect(prPreviewNames("demo", 17)).toEqual({ previewName: "pr-17", previewSlug: "demo--pr-17" });
});

test("branch preview hostnames preserve the slug when it fits DNS", () => {
  expect(branchPreviewOrigin("disposabl-preview-prompt-file-e2e-33", 1477432304, 33))
    .toBe("https://disposabl-preview-prompt-file-e2e-33.disposabl.xyz");
  const slug = `demo-preview-${"a".repeat(100)}-33`;
  const label = hostnameLabel(new URL(branchPreviewOrigin(slug, 1477432304, 33)).hostname);
  expect(label).toBe(`demo-preview-${"a".repeat(34)}--1477432304--33`);
  expect(previewOrigin("disposabl", 1477432304, 33)).toBe("https://disposabl--pr-33.disposabl.xyz");
});

test("a preview origin accompanies a successful report with the Convex target", () => {
  const payload = { platform: "web", status: "done", url: "https://example.convex.site/",
    publicOrigin: "https://demo-preview-feature-33.disposabl.xyz" };
  expect(parseReport(payload)).toEqual(payload);
  expect(parseReport({ ...payload, url: payload.publicOrigin })).toBeNull();
  expect(parseReport({ ...payload, status: "building" })).toBeNull();
  expect(parseReport({ ...payload, publicOrigin: payload.publicOrigin + "/path" })).toBeNull();
  expect(parseReport({ ...payload, publicOrigin: "https://other.example" })).toBeNull();
});

test("only successful reports can attach the platform's expected URL", () => {
  expect(parseReport({ platform: "android", status: "done", url: "https://www.appdrop.app/d/aB12" })?.url)
    .toBe("https://www.appdrop.app/d/aB12");
  expect(parseReport({ platform: "api", status: "done", url: "https://example.convex.site/openapi.json" })?.url)
    .toBe("https://example.convex.site/openapi.json");
  expect(parseReport({ platform: "ios", status: "done" })).toEqual({ platform: "ios", status: "done" });
  expect(parseReport({ platform: "web", status: "building", url: "https://example.convex.site/" })).toBeNull();
  expect(parseReport({ platform: "web", status: "done", url: "https://example.convex.site.other.example/" })).toBeNull();
  expect(parseReport({ platform: "android", status: "done", url: "https://appdrop.app/d/abc?token=abc" })).toBeNull();
  expect(parseReport({ platform: "claude-plugin", status: "done", url: "https://github.com/example/demo/tree/plugins/plugins/claude-code/demo" })?.url)
    .toBe("https://github.com/example/demo/tree/plugins/plugins/claude-code/demo");
  expect(parseReport({ platform: "codex-plugin", status: "done", url: "https://github.com/example/demo/tree/plugins/plugins/codex/demo" })?.url)
    .toBe("https://github.com/example/demo/tree/plugins/plugins/codex/demo");
  expect(parseReport({ platform: "claude-plugin", status: "done", url: "https://evil.example/tree/plugins/demo" })).toBeNull();
  expect(parseReport({ platform: "linux", status: "done", url: "https://github.com/example/demo/releases/download/exact-linux-pr-2/app-linux-x64.tar.gz" })?.url)
    .toBe("https://github.com/example/demo/releases/download/exact-linux-pr-2/app-linux-x64.tar.gz");
  expect(parseReport({ platform: "windows", status: "done", url: "https://github.com/example/demo/releases/download/exact-windows-pr-2/app-windows-x64.zip" })?.url)
    .toBe("https://github.com/example/demo/releases/download/exact-windows-pr-2/app-windows-x64.zip");
  expect(parseReport({ platform: "windows", status: "done", url: "https://evil.example/app-windows-x64.zip" })).toBeNull();
});

test("Disposabl can report its own pull request previews without granting relay access", () => {
  const repository = "disposabl-dev/disposabl";
  const prRef = "refs/pull/17/merge";
  const workflow = `${repository}/.github/workflows/deploy.yml@${prRef}`;
  const direct = { ...claims, repository, repository_id: "1477432304", event_name: "pull_request",
    ref: prRef, workflow_ref: workflow, job_workflow_ref: workflow };
  expect(deploymentIdentity(direct, true)?.pullRequest).toBe(17);
  expect(deploymentIdentity({ ...direct, job_workflow_ref: undefined }, true)?.pullRequest).toBe(17);
  expect(deploymentIdentity(direct)).toBeNull();
  expect(deploymentIdentity({ ...direct, repository_id: "42" }, true)).toBeNull();
  expect(deploymentIdentity({ ...direct, workflow_ref: workflow.replace("deploy.yml", "other.yml") }, true)).toBeNull();
});

test("an OTA can complete in the same run and stale reports cannot replace it", () => {
  const run = { id: 101, number: 10, attempt: 1 };
  expect(parseReport({ platform: "android", status: "updating" })?.status).toBe("updating");
  expect(acceptsRelease({ status: "updating", run }, run)).toBe(true);
  expect(acceptsRelease({ status: "done", run }, run)).toBe(false);
  expect(acceptsRelease({ status: "done", run }, { ...run, number: 9 })).toBe(false);
  expect(acceptsRelease({ status: "error", run }, { ...run, attempt: 2 })).toBe(true);
});

test("createDeployKeys mints production and preview keys and tolerates partial failure", async () => {
  const originalFetch = globalThis.fetch;
  const project = { id: 77, name: "demo", slug: "demo", teamId: 9, teamSlug: "acme" };
  try {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/deployments/happy-otter-1/create_deploy_key")) {
        return new Response(JSON.stringify({ deployKey: "prod:happy-otter-1|secret-prod" }), { status: 200 });
      }
      if (url.endsWith("/projects/77/create_preview_deploy_key")) {
        return new Response(JSON.stringify({ previewDeployKey: "preview:acme:demo|secret-preview" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const both = await createDeployKeys("team-token", project, "happy-otter-1");
    expect(both.get("CONVEX_DEPLOY_KEY")).toBe("prod:happy-otter-1|secret-prod");
    expect(both.get("CONVEX_DEPLOY_KEY_PREVIEW")).toBe("preview:acme:demo|secret-preview");

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/deployments/happy-otter-1/create_deploy_key")) {
        return new Response(JSON.stringify({ deployKey: "prod:happy-otter-1|secret-prod" }), { status: 200 });
      }
      return new Response("forbidden", { status: 403 });
    }) as typeof fetch;

    const partial = await createDeployKeys("team-token", project, "happy-otter-1");
    expect(partial.get("CONVEX_DEPLOY_KEY")).toBe("prod:happy-otter-1|secret-prod");
    expect(partial.has("CONVEX_DEPLOY_KEY_PREVIEW")).toBe(false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("deleteProject and deleteRepository delete owned resources and ignore 404s", async () => {
  const originalFetch = globalThis.fetch;
  const deleted: string[] = [];
  try {
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/projects/77") && method === "GET") {
        return new Response(JSON.stringify({ id: 77, name: "demo", slug: "demo", teamId: 9, teamSlug: "acme" }), { status: 200 });
      }
      if (url.endsWith("/projects/77/delete") && method === "POST") {
        deleted.push("convex:77");
        return new Response("", { status: 200 });
      }
      if (url.endsWith("/projects/99") && method === "GET") {
        return new Response("not found", { status: 404 });
      }
      if (url.endsWith("/app/installations/123")) {
        return new Response(JSON.stringify({ id: 123, account: { login: "acme", type: "Organization" }, suspended_at: null }), { status: 200 });
      }
      if (url.endsWith("/app/installations/123/access_tokens")) {
        return new Response(JSON.stringify({ token: "ghs_test", expires_at: "2030-01-01T00:00:00Z" }), { status: 200 });
      }
      if (url.endsWith("/repos/acme/demo-abc") && method === "GET") {
        return new Response(JSON.stringify({ id: 555, name: "demo-abc", owner: { login: "acme" }, description: "Disposabl app demo-abc" }), { status: 200 });
      }
      if (url.endsWith("/repos/acme/demo-abc") && method === "DELETE") {
        deleted.push("github:acme/demo-abc");
        return new Response("", { status: 204 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    await deleteProject("team-token", 77, 9);
    await deleteProject("team-token", 99, 9);
    await deleteRepository("app-jwt", "acme", "123", "demo-abc", 555);
    expect(deleted).toEqual(["convex:77", "github:acme/demo-abc"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("TestFlight uses the exact iOS-capable bundle ID from Apple's prefix matches", async () => {
  const bundle = "dev.example.mobile";
  const responses = {
    "/v1/apps": [{ id: "app", attributes: { bundleId: bundle } }],
    "/v1/apps/app/betaGroups": [{ id: "internal", attributes: { isInternalGroup: true } }],
    "/v1/bundleIds": [
      { id: "extension", attributes: { identifier: `${bundle}.widget`, platform: "UNIVERSAL" } },
      { id: "mac", attributes: { identifier: bundle, platform: "MAC_OS" } },
      { id: "mobile", attributes: { identifier: bundle, platform: "UNIVERSAL" } },
    ],
    "/v1/bundleIds/mobile/profiles": [],
  };
  let assignedBundle: string | undefined;
  const prepared = await prepareAppleStoreApp(async <T>(route: string, body?: object): Promise<T> => {
    const { pathname } = new URL(route, "https://api.appstoreconnect.apple.com");
    if (pathname === "/v1/profiles" && body) {
      assignedBundle = (body as { data: { relationships: { bundleId: { data: { id: string } } } } })
        .data.relationships.bundleId.data.id;
      return { data: { attributes: { profileContent: "profile-content" } } } as T;
    }
    if (!(pathname in responses)) throw new Error(`Unexpected Apple endpoint ${pathname}`);
    return { data: responses[pathname as keyof typeof responses] } as T;
  }, bundle, "distribution-identity");

  expect(assignedBundle).toBe("mobile");
  expect(prepared).toEqual({ profile: "profile-content", internalGroupId: "internal" });
});

import { describe, expect, test } from "bun:test";
import {
  cancelAndWaitForPrRuns,
  cleanupPreviewDeployment,
  computePreviewName,
  CONVEX_API_ORIGIN,
  findMatchingPreviewDeployments,
  parsePreviewDeployKey,
  validateConvexCloudOrigin,
} from "../.github/scripts/cleanup-convex-preview.mjs";

function pipelineShellPreviewNames(cases: Array<[string, number | string | undefined]>): string[] {
  const args = cases.flatMap(([branch, prNumber]) => [branch, prNumber !== undefined ? String(prNumber) : ""]);
  const proc = Bun.spawnSync(
    [
      "bash",
      "--noprofile",
      "--norc",
      "-c",
      `while (( $# >= 2 )); do
        PREVIEW_BRANCH="$1"
        PR_NUMBER="$2"
        shift 2
        branch=$(printf '%s' "$PREVIEW_BRANCH" | LC_ALL=C tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-|-$//g')
        printf '%s\\0' "\${branch:-preview}\${PR_NUMBER:+-$PR_NUMBER}"
      done`,
      "_",
      ...args,
    ],
    {
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  if (proc.exitCode !== 0) {
    throw new Error(`bash failed: ${proc.stderr.toString()}`);
  }
  const out = proc.stdout.toString().split("\0");
  out.pop();
  return out;
}

describe("cleanup-convex-preview helpers", () => {
  test("computePreviewName matches pipeline.yml bash normalization exactly", () => {
    const cases: Array<[string, number | string | undefined, string]> = [
      ["feat/my-branch", 171, "feat-my-branch-171"],
      ["Fix/Issue_42--Test!", 42, "fix-issue-42-test-42"],
      ["---___---", 9, "preview-9"],
      ["", 9, "preview-9"],
      ["Feat/Éclair", 7, "feat-clair-7"],
      ["disposabl/infra-preview-cleanup-b2-retention", 180, "disposabl-infra-preview-cleanup-b2-retention-180"],
      ["main", undefined, "main"],
      ["---", "", "preview"],
    ];

    const shellOutputs = pipelineShellPreviewNames(cases.map(([branch, prNumber]) => [branch, prNumber]));
    expect(shellOutputs).toHaveLength(cases.length);
    for (let i = 0; i < cases.length; i++) {
      const [branch, prNumber, expected] = cases[i];
      expect(computePreviewName(branch, prNumber)).toBe(expected);
      expect(computePreviewName(branch, prNumber)).toBe(shellOutputs[i]);
    }
  });

  test("parsePreviewDeployKey parses valid preview keys without leaking secret and rejects invalid values", () => {
    expect(parsePreviewDeployKey("preview:disposabl-dev:disposabl|eyJ_super_secret")).toEqual({
      teamSlug: "disposabl-dev",
      projectSlug: "disposabl",
    });
    expect(parsePreviewDeployKey("  preview:team_1:proj.2|tok  ")).toEqual({
      teamSlug: "team_1",
      projectSlug: "proj.2",
    });
    expect(parsePreviewDeployKey("prod:patient-giraffe-483|secret")).toBeNull();
    expect(parsePreviewDeployKey("dev:happy-otter-42|secret")).toBeNull();
    expect(parsePreviewDeployKey("preview:only-team|secret")).toBeNull();
    expect(parsePreviewDeployKey("preview:team:proj")).toBeNull();
    expect(parsePreviewDeployKey("preview:..:proj|secret")).toBeNull();
    expect(parsePreviewDeployKey("preview:team:proj|has space")).toBeNull();
    expect(parsePreviewDeployKey("")).toBeNull();
  });

  test("validateConvexCloudOrigin strictly validates https://<slug>.convex.cloud origins", () => {
    expect(validateConvexCloudOrigin("https://happy-otter-42.convex.cloud")).toBe(
      "https://happy-otter-42.convex.cloud",
    );
    expect(validateConvexCloudOrigin("https://HAPPY-OTTER-42.convex.cloud/")).toBe(
      "https://happy-otter-42.convex.cloud",
    );
    expect(validateConvexCloudOrigin("https://happy-otter-42.eu-west-1.convex.cloud")).toBe(
      "https://happy-otter-42.eu-west-1.convex.cloud",
    );
    expect(validateConvexCloudOrigin("http://happy-otter-42.convex.cloud")).toBeNull();
    expect(validateConvexCloudOrigin("https://happy-otter-42.convex.cloud:8443")).toBeNull();
    expect(validateConvexCloudOrigin("https://happy-otter-42.convex.cloud/api")).toBeNull();
    expect(validateConvexCloudOrigin("https://happy-otter-42.convex.cloud.evil.test")).toBeNull();
    expect(validateConvexCloudOrigin("https://user:pass@happy-otter-42.convex.cloud")).toBeNull();
  });

  test("findMatchingPreviewDeployments matches closed PR previews and skips prod/dev/open/non-PR previews", () => {
    const deployments = [
      { name: "patient-giraffe-483", deploymentType: "prod", projectId: 900, previewIdentifier: "feat-a-10" },
      { name: "dev-otter-1", deploymentType: "dev", projectId: 900, previewIdentifier: "feat-a-10" },
      { name: "prev-closed-10", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-a-10" },
      { name: "prev-open-11", deploymentType: "preview", projectId: 900, previewIdentifier: { branch: "feat-b-11" } },
      { name: "prev-closed-12", deploymentType: "preview", projectId: 900, reference: "preview/fix-c-12" },
      { name: "prev-manual", deploymentType: "preview", projectId: 900, previewIdentifier: "manual-staging" },
      { name: "prev-other-project", deploymentType: "preview", projectId: 999, previewIdentifier: "feat-a-10" },
      { name: "bad/name", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-a-10" },
    ];

    expect(
      findMatchingPreviewDeployments(deployments, { projectId: 900, previewName: "feat-a-10" }).map((d) => d.name),
    ).toEqual(["prev-closed-10"]);

    expect(
      findMatchingPreviewDeployments(deployments, { projectId: 900, openPrNumbers: new Set([11]) }).map((d) => d.name),
    ).toEqual(["prev-closed-10", "prev-closed-12"]);
  });
});

describe("cleanupPreviewDeployment flows", () => {
  test("Path A: permanently deletes matching closed PR preview via Management API", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; redirect?: RequestRedirect }> = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({ url, method: init?.method ?? "GET", auth: headers.get("authorization"), redirect: init?.redirect });

      if (url === `${CONVEX_API_ORIGIN}/v1/token_details`) {
        return Response.json({ type: "teamToken", teamId: 42 });
      }
      if (url === `${CONVEX_API_ORIGIN}/v1/teams/42/projects?limit=100`) {
        return Response.json([
          { id: 100, slug: "other-app", name: "other-app" },
          { id: 900, slug: "disposabl", name: "Disposabl" },
        ]);
      }
      if (url === `${CONVEX_API_ORIGIN}/v1/projects/900/list_deployments?deploymentType=preview`) {
        return Response.json([
          { name: "happy-otter-42", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-cleanup-171" },
          { name: "busy-beaver-7", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-other-172" },
        ]);
      }
      if (url === `${CONVEX_API_ORIGIN}/v1/deployments/happy-otter-42/delete`) {
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const logs: string[] = [];
    const result = await cleanupPreviewDeployment({
      teamToken: "team:disposabl-dev|team_secret",
      previewDeployKey: "preview:disposabl-dev:disposabl|preview_secret",
      branch: "feat/cleanup",
      prNumber: 171,
      fetchImpl: fetchMock,
      log: (m) => logs.push(m),
      notice: () => {},
    });

    expect(result).toEqual({
      mode: "delete",
      skipped: false,
      deleted: ["happy-otter-42"],
      paused: [],
      alreadyMissing: [],
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${CONVEX_API_ORIGIN}/v1/token_details`,
      `GET ${CONVEX_API_ORIGIN}/v1/teams/42/projects?limit=100`,
      `GET ${CONVEX_API_ORIGIN}/v1/projects/900/list_deployments?deploymentType=preview`,
      `POST ${CONVEX_API_ORIGIN}/v1/deployments/happy-otter-42/delete`,
    ]);
    for (const c of calls) {
      expect(c.auth).toBe("Bearer team:disposabl-dev|team_secret");
      expect(c.redirect).toBe("error");
    }
    expect(logs.join("\n")).not.toContain("team_secret");
    expect(logs.join("\n")).not.toContain("preview_secret");
  });

  test("Path A: treats 404 on delete and missing preview in list_deployments as idempotent success", async () => {
    const delete404Fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects")) return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          { name: "gone-otter-1", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-gone-88" },
        ]);
      }
      if (url.endsWith("/v1/deployments/gone-otter-1/delete")) {
        return Response.json({ code: "DeploymentNotFound", message: "Not found" }, { status: 404 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    expect(
      await cleanupPreviewDeployment({
        teamToken: "team:acme|secret",
        projectSlug: "disposabl",
        branch: "feat/gone",
        prNumber: 88,
        fetchImpl: delete404Fetch,
        log: () => {},
        notice: () => {},
      }),
    ).toEqual({
      mode: "delete",
      skipped: false,
      deleted: [],
      paused: [],
      alreadyMissing: ["gone-otter-1"],
    });

    expect(
      await cleanupPreviewDeployment({
        teamToken: "team:acme|secret",
        projectSlug: "disposabl",
        branch: "feat/never-deployed",
        prNumber: 99,
        fetchImpl: delete404Fetch,
        log: () => {},
        notice: () => {},
      }),
    ).toEqual({
      mode: "delete",
      skipped: true,
      reason: "not_found",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    });
  });

  test("Path A (prune_closed_prs): queries GitHub open PRs and deletes only closed-PR previews, failing closed on GitHub errors", async () => {
    const deletedNames: string[] = [];
    const pruneFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects")) return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          { name: "closed-pr-10", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-old-10" },
          { name: "open-pr-177", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-ci-177" },
          { name: "closed-pr-15", projectId: 900, deploymentType: "preview", previewIdentifier: "fix-bug-15" },
          { name: "manual-prev", projectId: 900, deploymentType: "preview", previewIdentifier: "staging" },
        ]);
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls?state=open&per_page=100&page=1") {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ghs_test_token");
        return Response.json([{ number: 177 }, { number: 179 }]);
      }
      const delMatch = /\/v1\/deployments\/([^/]+)\/delete$/.exec(url);
      if (delMatch) {
        deletedNames.push(delMatch[1]);
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const result = await cleanupPreviewDeployment({
      teamToken: "team:disposabl-dev|tok",
      previewDeployKey: "preview:disposabl-dev:disposabl|key",
      pruneClosedPrs: true,
      githubToken: "ghs_test_token",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: pruneFetch,
      log: () => {},
      notice: () => {},
    });

    expect(result.mode).toBe("delete");
    expect(result.deleted.sort()).toEqual(["closed-pr-10", "closed-pr-15"]);
    expect(deletedNames.sort()).toEqual(["closed-pr-10", "closed-pr-15"]);

    const failingGithubFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects")) return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          { name: "open-pr-177", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-ci-177" },
        ]);
      }
      if (url.includes("api.github.com")) {
        return Response.json({ message: "Bad credentials" }, { status: 500 });
      }
      throw new Error(`Should never call delete when GitHub fails: ${url}`);
    }) as typeof fetch;

    await expect(
      cleanupPreviewDeployment({
        teamToken: "team:disposabl-dev|tok",
        projectSlug: "disposabl",
        pruneClosedPrs: true,
        githubToken: "ghs_test_token",
        githubRepository: "disposabl-dev/disposabl",
        fetchImpl: failingGithubFetch,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/GitHub API failed listing open PRs/);
  });

  test("Path B: authorizes existing preview without creating one, pauses it, emits upgrade notice, and handles 404/invalid origins", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null; body?: unknown }> = [];
    const notices: string[] = [];

    const pauseFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
        body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });

      if (url === `${CONVEX_API_ORIGIN}/api/deployment/authorize_preview`) {
        return Response.json({
          deploymentName: "calm-koala-77",
          deploymentType: "preview",
          url: "https://calm-koala-77.convex.cloud",
          adminKey: "preview_admin_secret_123",
        });
      }
      if (url === "https://calm-koala-77.convex.cloud/api/v1/pause_deployment") {
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const paused = await cleanupPreviewDeployment({
      previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
      branch: "feat/pause-fallback",
      prNumber: 205,
      fetchImpl: pauseFetch,
      log: () => {},
      notice: (m) => notices.push(m),
    });

    expect(paused).toEqual({
      mode: "pause",
      skipped: false,
      deleted: [],
      paused: ["calm-koala-77"],
      alreadyMissing: [],
    });
    expect(calls).toEqual([
      {
        url: `${CONVEX_API_ORIGIN}/api/deployment/authorize_preview`,
        method: "POST",
        auth: "Bearer preview:disposabl-dev:disposabl|preview_key_secret",
        body: {
          previewName: "feat-pause-fallback-205",
          projectSelection: {
            kind: "teamAndProjectSlugs",
            teamSlug: "disposabl-dev",
            projectSlug: "disposabl",
          },
        },
      },
      {
        url: "https://calm-koala-77.convex.cloud/api/v1/pause_deployment",
        method: "POST",
        auth: "Convex preview_admin_secret_123",
        body: undefined,
      },
    ]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("CONVEX_TEAM_TOKEN");
    expect(notices[0]).toContain("DeploymentQuotaReached");

    // Missing preview returns clean no-op without throwing
    const notFoundFetch = (async () =>
      Response.json({ code: "DeploymentNotFound", message: "Preview deployment not found" }, { status: 404 })) as typeof fetch;
    expect(
      await cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
        branch: "docs/only",
        prNumber: 206,
        fetchImpl: notFoundFetch,
        log: () => {},
        notice: () => {},
      }),
    ).toEqual({
      mode: "pause",
      skipped: true,
      reason: "not_found",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    });

    // Rejects spoofed/non-convex URLs and redacts echoed secrets
    const evilUrlFetch = (async () =>
      Response.json({
        deploymentName: "calm-koala-77",
        deploymentType: "preview",
        url: "https://evil.example.com",
        adminKey: "preview_admin_secret_123",
      })) as typeof fetch;
    await expect(
      cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
        branch: "feat/evil",
        prNumber: 207,
        fetchImpl: evilUrlFetch,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/invalid deployment URL/i);

    const echoingErrorFetch = (async () =>
      Response.json(
        { message: "Rejected key preview:disposabl-dev:disposabl|preview_key_secret" },
        { status: 401 },
      )) as typeof fetch;
    await expect(
      cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
        branch: "feat/redact",
        prNumber: 208,
        fetchImpl: echoingErrorFetch,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/\[REDACTED\]/);

    // Secret crossing byte 240 in plain-text or JSON-fallback error bodies must be redacted BEFORE slicing (zero prefix leak).
    const longSecret = "preview:disposabl-dev:disposabl|BOUNDARY_SECRET_TOKEN_XYZ_987654321";
    const plainBodyCrossing240 = `${"x".repeat(230)}${longSecret}${"y".repeat(40)}`;
    const jsonFallbackCrossing240 = JSON.stringify({ detail: `${"z".repeat(218)}${longSecret}` });
    for (const body of [plainBodyCrossing240, jsonFallbackCrossing240]) {
      const boundaryFetch = (async () => new Response(body, { status: 500 })) as typeof fetch;
      let thrown = "";
      try {
        await cleanupPreviewDeployment({
          previewDeployKey: longSecret,
          branch: "feat/redact-boundary",
          prNumber: 209,
          fetchImpl: boundaryFetch,
          log: () => {},
          notice: () => {},
        });
      } catch (err) {
        thrown = err instanceof Error ? err.message : String(err);
      }
      expect(thrown).toContain("[REDACTED]");
      expect(thrown).not.toContain("BOUNDARY_SECRET");
      expect(thrown).not.toContain("preview:disposabl-dev");
    }
  });

  test("skips cleanly when neither CONVEX_TEAM_TOKEN nor CONVEX_DEPLOY_KEY_PREVIEW is set", async () => {
    const notices: string[] = [];
    const res = await cleanupPreviewDeployment({
      branch: "feat/no-secrets",
      prNumber: 1,
      log: () => {},
      notice: (m) => notices.push(m),
    });
    expect(res).toEqual({
      mode: "skipped",
      reason: "missing_credentials",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    });
    expect(notices).toHaveLength(1);
  });

  test("cancelAndWaitForPrRuns cancels matching active Pipeline runs, skips completed/unrelated runs, and awaits completion before cleanup", async () => {
    const events: string[] = [];
    let pollCount = 0;

    const raceFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.startsWith("https://api.github.com/repos/disposabl-dev/disposabl/actions/runs?")) {
        events.push(`list_runs:${new URL(url).searchParams.get("branch")}`);
        return Response.json({
          workflow_runs: [
            // Active Pipeline run matching PR #171
            { id: 5001, path: ".github/workflows/pipeline.yml", status: "in_progress", head_sha: "oldsha", pull_requests: [{ number: 171 }] },
            // Active Pipeline run with empty pull_requests matching PR_HEAD_SHA
            { id: 5002, path: ".github/workflows/pipeline.yml", status: "queued", head_sha: "abc123def", pull_requests: [] },
            // Already completed run -> skip
            { id: 5003, path: ".github/workflows/pipeline.yml", status: "completed", head_sha: "abc123def", pull_requests: [{ number: 171 }] },
            // Cleanup workflow itself -> skip
            { id: 5004, path: ".github/workflows/cleanup-preview.yml", status: "in_progress", head_sha: "abc123def", pull_requests: [{ number: 171 }] },
            // Different PR #999 sharing same head_sha -> must NOT cancel
            { id: 5005, path: ".github/workflows/pipeline.yml", status: "in_progress", head_sha: "abc123def", pull_requests: [{ number: 999 }] },
          ],
        });
      }
      const cancelMatch = /\/actions\/runs\/(\d+)\/cancel$/.exec(url);
      if (cancelMatch && method === "POST") {
        events.push(`cancel:${cancelMatch[1]}`);
        return new Response(null, { status: 202 });
      }
      const statusMatch = /\/actions\/runs\/(\d+)$/.exec(url);
      if (statusMatch && method === "GET") {
        const id = Number(statusMatch[1]);
        pollCount++;
        const done = id === 5002 || pollCount >= 3;
        events.push(`poll:${id}:${done ? "completed" : "in_progress"}`);
        return Response.json({ id, status: done ? "completed" : "in_progress" });
      }
      if (url === `${CONVEX_API_ORIGIN}/v1/token_details`) {
        events.push("convex:token_details");
        return Response.json({ type: "teamToken", teamId: 42 });
      }
      if (url.includes("/v1/teams/42/projects")) {
        return Response.json([{ id: 900, slug: "disposabl" }]);
      }
      if (url.includes("/list_deployments")) {
        events.push("convex:list_deployments");
        return Response.json([
          { name: "happy-otter-42", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-race-171" },
        ]);
      }
      if (url === `${CONVEX_API_ORIGIN}/v1/deployments/happy-otter-42/delete`) {
        events.push("convex:delete");
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    }) as typeof fetch;

    let fakeNow = 1000;
    const result = await cleanupPreviewDeployment({
      teamToken: "team:disposabl-dev|tok",
      previewDeployKey: "preview:disposabl-dev:disposabl|key",
      branch: "feat/race",
      prHeadBranch: "feat/race",
      prHeadSha: "abc123def",
      prNumber: 171,
      githubToken: "ghs_actions_tok",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: raceFetch,
      sleepFn: async (ms) => {
        fakeNow += ms;
      },
      nowFn: () => fakeNow,
      cancelWaitTimeoutMs: 10_000,
      cancelPollIntervalMs: 100,
      log: () => {},
      notice: () => {},
    });

    expect(result.deleted).toEqual(["happy-otter-42"]);
    // Active runs 5001 & 5002 must be cancelled and observed completed BEFORE Convex API calls begin.
    expect(events).toContain("cancel:5001");
    expect(events).toContain("cancel:5002");
    expect(events).not.toContain("cancel:5003");
    expect(events).not.toContain("cancel:5004");
    expect(events).not.toContain("cancel:5005");
    const lastCompletedIdx = Math.max(events.indexOf("poll:5001:completed"), events.indexOf("poll:5002:completed"));
    const firstConvexIdx = events.indexOf("convex:token_details");
    expect(lastCompletedIdx).toBeGreaterThan(-1);
    expect(firstConvexIdx).toBeGreaterThan(lastCompletedIdx);
  });

  test("cancelAndWaitForPrRuns handles 409 already-finished runs and bounded timeout gracefully", async () => {
    const notices: string[] = [];
    const timeoutFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/actions/runs?")) {
        return Response.json({
          workflow_runs: [
            { id: 6001, name: "Pipeline", status: "in_progress", pull_requests: [{ number: 172 }] },
            { id: 6002, name: "Pipeline", status: "in_progress", pull_requests: [{ number: 172 }] },
          ],
        });
      }
      if (url.endsWith("/6001/cancel") && init?.method === "POST") {
        return Response.json({ message: "Cannot cancel a workflow run that is completed." }, { status: 409 });
      }
      if (url.endsWith("/6002/cancel") && init?.method === "POST") {
        return new Response(null, { status: 202 });
      }
      if (url.endsWith("/runs/6001")) {
        return Response.json({ id: 6001, status: "completed" });
      }
      if (url.endsWith("/runs/6002")) {
        return Response.json({ id: 6002, status: "in_progress" });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    let fakeNow = 0;
    const res = await cancelAndWaitForPrRuns({
      githubToken: "ghs_tok",
      githubRepository: "disposabl-dev/disposabl",
      prNumber: 172,
      branch: "feat/stuck",
      fetchImpl: timeoutFetch,
      sleepFn: async (ms) => {
        fakeNow += ms;
      },
      nowFn: () => fakeNow,
      timeoutMs: 500,
      pollIntervalMs: 250,
      log: () => {},
      notice: (m) => notices.push(m),
    });

    expect(res).toEqual({
      skipped: false,
      cancelled: [6002],
      completed: [6001],
      timedOut: [6002],
    });
    expect(notices.some((n) => n.includes("6002"))).toBe(true);
  });

  test("Path B also cancels and awaits active Pipeline runs before authorize_preview and pause_deployment", async () => {
    const events: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/actions/runs?")) {
        events.push("github:list_runs");
        return Response.json({
          workflow_runs: [{ id: 7001, path: ".github/workflows/pipeline.yml", status: "in_progress", pull_requests: [{ number: 182 }] }],
        });
      }
      if (url.endsWith("/7001/cancel") && init?.method === "POST") {
        events.push("github:cancel:7001");
        return new Response(null, { status: 202 });
      }
      if (url.endsWith("/runs/7001")) {
        events.push("github:completed:7001");
        return Response.json({ id: 7001, status: "completed" });
      }
      if (url === `${CONVEX_API_ORIGIN}/api/deployment/authorize_preview`) {
        events.push("convex:authorize_preview");
        return Response.json({
          deploymentName: "calm-koala-182",
          deploymentType: "preview",
          url: "https://calm-koala-182.convex.cloud",
          adminKey: "preview_admin_key",
        });
      }
      if (url === "https://calm-koala-182.convex.cloud/api/v1/pause_deployment") {
        events.push("convex:pause_deployment");
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    const result = await cleanupPreviewDeployment({
      previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
      branch: "feat/pause-race",
      prHeadBranch: "feat/pause-race",
      prNumber: 182,
      githubToken: "ghs_tok",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: fetchMock,
      sleepFn: async () => {},
      log: () => {},
      notice: () => {},
    });

    expect(result.paused).toEqual(["calm-koala-182"]);
    expect(events).toEqual([
      "github:list_runs",
      "github:cancel:7001",
      "github:completed:7001",
      "convex:authorize_preview",
      "convex:pause_deployment",
    ]);
  });
});

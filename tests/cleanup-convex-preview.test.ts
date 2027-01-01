import { describe, expect, test } from "bun:test";
import {
  cancelAndWaitForPrRuns,
  cleanupPreviewDeployment,
  computePreviewName,
  CONVEX_API_ORIGIN,
  extractDeploymentCreatedAtMs,
  fetchActivePipelineRunTargets,
  findMatchingPreviewDeployments,
  isPreviewProtectedByActiveRuns,
  parseMaxAgeDays,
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

  test("parseMaxAgeDays parses positive/zero/empty values and rejects invalid inputs fail-closed", () => {
    expect(parseMaxAgeDays(undefined)).toBeNull();
    expect(parseMaxAgeDays(null)).toBeNull();
    expect(parseMaxAgeDays("")).toBeNull();
    expect(parseMaxAgeDays("   ")).toBeNull();
    expect(parseMaxAgeDays(0)).toBeNull();
    expect(parseMaxAgeDays("0")).toBeNull();
    expect(parseMaxAgeDays("0.0")).toBeNull();
    expect(parseMaxAgeDays(7)).toBe(7);
    expect(parseMaxAgeDays(" 7 ")).toBe(7);
    expect(parseMaxAgeDays("1.5")).toBe(1.5);

    for (const bad of [-1, "-7", "abc", "1e500", Number.NaN, Number.POSITIVE_INFINITY, true, {}]) {
      expect(() => parseMaxAgeDays(bad as never)).toThrow(/Invalid/i);
    }
  });

  test("extractDeploymentCreatedAtMs handles Unix ms, Unix seconds, ISO strings, and rejects missing/invalid timestamps", () => {
    const ms = Date.UTC(2026, 11, 20, 0, 0, 0);
    const sec = Math.floor(ms / 1000);

    expect(extractDeploymentCreatedAtMs({ createTime: ms })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createTime: sec })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createTime: sec + 0.25 })).toBe(ms + 250);
    expect(extractDeploymentCreatedAtMs({ createdAt: ms })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createdAt: sec })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createTime: null, createdAt: sec })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createdAt: String(ms) })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createdAt: String(sec) })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createdAt: "2026-12-20T00:00:00Z" })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createdAt: "2026-12-20T02:00:00+02:00" })).toBe(ms);
    expect(extractDeploymentCreatedAtMs({ createdAt: "2024-02-29T00:00:00Z" })).toBe(
      Date.UTC(2024, 1, 29, 0, 0, 0),
    );
    expect(extractDeploymentCreatedAtMs({ createdAt: "2026-02-28T23:30:00-05:00" })).toBe(
      Date.UTC(2026, 2, 1, 4, 30, 0),
    );

    // Fail-closed on missing, zero, negative, microsecond, impossible calendar dates, non-ISO, or corrupt timestamps
    for (const dep of [
      null,
      {},
      { createTime: undefined },
      { createTime: null },
      { createTime: 0 },
      { createTime: -sec },
      { createTime: 42 },
      { createTime: ms * 1000 },
      { createTime: Number.NaN },
      { createTime: Number.POSITIVE_INFINITY },
      { createTime: "not-a-date" },
      { createTime: "2026-12-20" },
      { createTime: "1" },
      { createTime: "2026-02-30T00:00:00Z" },
      { createTime: "2026-02-29T00:00:00Z" },
      { createTime: "2026-04-31T00:00:00Z" },
      { createTime: "2026-12-20T24:00:00Z" },
      { createTime: "2026-12-20T00:00:00+25:00" },
      { createTime: "invalid", createdAt: ms },
      { createdAt: true },
    ]) {
      expect(extractDeploymentCreatedAtMs(dep as never)).toBeNull();
    }
  });

  test("findMatchingPreviewDeployments enforces 7-day expiry safely across ms/sec timestamps, fail-closed invalid dates, and never matches prod/dev", () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);
    const eightDaysAgoMs = nowMs - 8 * DAY_MS;
    const eightDaysAgoSec = Math.floor(eightDaysAgoMs / 1000);
    const exactSevenDaysAgoMs = nowMs - 7 * DAY_MS;
    const threeDaysAgoMs = nowMs - 3 * DAY_MS;

    const deployments = [
      // Never touch prod/dev/local/other-project regardless of age
      { name: "prod-ancient", deploymentType: "prod", projectId: 900, previewIdentifier: "prod-1", createTime: eightDaysAgoMs },
      { name: "dev-ancient", deploymentType: "dev", projectId: 900, previewIdentifier: "dev-1", createTime: eightDaysAgoMs },
      { name: "local-ancient", deploymentType: "preview", kind: "local", projectId: 900, previewIdentifier: "local-1", createTime: eightDaysAgoMs },
      { name: "other-proj-ancient", deploymentType: "preview", projectId: 999, previewIdentifier: "feat-other-1", createTime: eightDaysAgoMs },
      // Stale (>7d) open PR preview (Unix ms) -> deleted
      { name: "open-stale-ms", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-open-11", createTime: eightDaysAgoMs },
      // Stale (>7d) non-PR-suffixed preview (Unix seconds via createdAt) -> deleted
      { name: "manual-stale-sec", deploymentType: "preview", projectId: 900, previewIdentifier: "manual-staging", createdAt: eightDaysAgoSec },
      // Stale (>7d) closed PR preview -> deleted once with both reasons
      { name: "closed-stale", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-closed-10", createTime: eightDaysAgoMs },
      // Fresh (<7d) closed PR preview -> deleted only when openPrNumbers is supplied
      { name: "closed-fresh", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-closed-12", createTime: threeDaysAgoMs },
      // Fresh (<7d) open PR preview -> kept
      { name: "open-fresh", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-open-13", createTime: threeDaysAgoMs },
      // Exact 7d boundary -> kept (must be strictly older than 7 days)
      { name: "open-exact-7d", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-boundary-14", createTime: exactSevenDaysAgoMs },
      // Fresh non-PR preview -> kept
      { name: "manual-fresh", deploymentType: "preview", projectId: 900, previewIdentifier: "staging-fresh", createTime: threeDaysAgoMs },
      // Missing/invalid/zero timestamps on open or non-PR previews -> kept (fail-closed)
      { name: "open-missing-ts", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-no-ts-15" },
      { name: "open-zero-ts", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-zero-16", createTime: 0 },
      { name: "manual-bad-ts", deploymentType: "preview", projectId: 900, previewIdentifier: "manual-bad", createTime: "corrupt" },
      // Closed PR preview with missing timestamp -> still deleted because PR is closed
      { name: "closed-missing-ts", deploymentType: "preview", projectId: 900, previewIdentifier: "feat-closed-17" },
    ];

    // Combined schedule sweep: closed PRs + >7d expiry
    const combined = findMatchingPreviewDeployments(deployments, {
      projectId: 900,
      openPrNumbers: new Set([11, 13, 14, 15, 16]),
      maxAgeDays: 7,
      nowMs,
    });
    expect(combined.map((d) => d.name)).toEqual([
      "open-stale-ms",
      "manual-stale-sec",
      "closed-stale",
      "closed-fresh",
      "closed-missing-ts",
    ]);
    expect(combined.find((d) => d.name === "closed-stale")?.matchReasons).toEqual([
      "closed PR #10",
      "older than 7d (8.0d)",
    ]);

    // Age-only sweep (no openPrNumbers): deletes only >7d previews
    const ageOnly = findMatchingPreviewDeployments(deployments, {
      projectId: 900,
      maxAgeDays: 7,
      nowMs,
    });
    expect(ageOnly.map((d) => d.name)).toEqual([
      "open-stale-ms",
      "manual-stale-sec",
      "closed-stale",
    ]);

    // Active Pipeline run protection skips matching PRs and normalized branches without false positives
    expect(
      isPreviewProtectedByActiveRuns("feat-open-11", {
        activePrNumbers: new Set([11]),
        activeBranchPrefixes: new Set(),
        hasUnidentifiedActiveRun: false,
      }),
    ).toBe(true);
    expect(
      isPreviewProtectedByActiveRuns("feat-open-11", {
        activePrNumbers: new Set(),
        activeBranchPrefixes: new Set(["feat-open"]),
        hasUnidentifiedActiveRun: false,
      }),
    ).toBe(true);
    expect(
      isPreviewProtectedByActiveRuns("feat-open-extra-11", {
        activePrNumbers: new Set(),
        activeBranchPrefixes: new Set(["feat-open"]),
        hasUnidentifiedActiveRun: false,
      }),
    ).toBe(false);
    expect(
      isPreviewProtectedByActiveRuns("manual-staging", {
        activePrNumbers: new Set(),
        activeBranchPrefixes: new Set(),
        hasUnidentifiedActiveRun: true,
      }),
    ).toBe(true);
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
      if (url.startsWith("https://api.github.com/repos/disposabl-dev/disposabl/actions/runs?")) {
        return Response.json({ workflow_runs: [] });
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

  test("Path A (schedule / maxAgeDays sweep): deletes closed-PR previews and >7d previews, skips previews with active Pipeline runs, keeps fresh open previews, and skips prod/dev", async () => {
    const DAY_MS = 24 * 60 * 60 * 1000;
    const fixedNow = Date.UTC(2027, 0, 1, 4, 17, 0);
    const deletedNames: string[] = [];
    const githubPullCalls: string[] = [];
    const githubRunCalls: string[] = [];
    const logs: string[] = [];
    const notices: string[] = [];
    let activeRunsPayload: Array<Record<string, unknown>> = [];

    const sweepFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details")) return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects")) return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          { name: "prod-main", projectId: 900, deploymentType: "prod", previewIdentifier: "prod", createTime: fixedNow - 30 * DAY_MS },
          { name: "dev-main", projectId: 900, deploymentType: "dev", previewIdentifier: "dev", createTime: fixedNow - 30 * DAY_MS },
          { name: "open-expired-ms", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-long-177", createTime: fixedNow - 8 * DAY_MS },
          { name: "open-building-ms", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-building-178", createTime: fixedNow - 8 * DAY_MS },
          { name: "manual-expired-sec", projectId: 900, deploymentType: "preview", previewIdentifier: "manual-demo", createdAt: Math.floor((fixedNow - 9 * DAY_MS) / 1000) },
          { name: "closed-fresh", projectId: 900, deploymentType: "preview", previewIdentifier: "fix-done-12", createTime: fixedNow - 2 * DAY_MS },
          { name: "open-fresh", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-active-179", createTime: fixedNow - 2 * DAY_MS },
          { name: "open-no-ts", projectId: 900, deploymentType: "preview", previewIdentifier: "feat-no-ts-180" },
        ]);
      }
      if (url.startsWith("https://api.github.com/repos/disposabl-dev/disposabl/pulls?")) {
        githubPullCalls.push(url);
        return Response.json([{ number: 177 }, { number: 178 }, { number: 179 }, { number: 180 }]);
      }
      if (url.startsWith("https://api.github.com/repos/disposabl-dev/disposabl/actions/runs?")) {
        githubRunCalls.push(url);
        const status = new URL(url).searchParams.get("status");
        return Response.json({
          workflow_runs: status === "in_progress" ? activeRunsPayload : [],
        });
      }
      const delMatch = /\/v1\/deployments\/([^/]+)\/delete$/.exec(url);
      if (delMatch) {
        deletedNames.push(delMatch[1]);
        return new Response(null, { status: 200 });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }) as typeof fetch;

    // PR #178 has an active Pipeline run (matched via head_branch even when pull_requests is empty)
    activeRunsPayload = [
      {
        id: 8001,
        path: ".github/workflows/pipeline.yml",
        status: "in_progress",
        head_branch: "feat/building",
        pull_requests: [],
      },
      {
        id: 8002,
        path: ".github/workflows/cleanup-preview.yml",
        status: "in_progress",
        head_branch: "feat/long",
        pull_requests: [{ number: 177 }],
      },
    ];

    const combinedResult = await cleanupPreviewDeployment({
      teamToken: "team:disposabl-dev|tok",
      previewDeployKey: "preview:disposabl-dev:disposabl|key",
      pruneClosedPrs: true,
      maxAgeDays: "7",
      isScheduled: true,
      githubToken: "ghs_test_token",
      githubRepository: "disposabl-dev/disposabl",
      nowFn: () => fixedNow,
      fetchImpl: sweepFetch,
      log: (m) => logs.push(m),
      notice: (m) => notices.push(m),
    });

    expect(combinedResult.mode).toBe("delete");
    expect(combinedResult.deleted.sort()).toEqual(["closed-fresh", "manual-expired-sec", "open-expired-ms"]);
    expect(deletedNames.sort()).toEqual(["closed-fresh", "manual-expired-sec", "open-expired-ms"]);
    expect(githubPullCalls).toHaveLength(1);
    expect(githubRunCalls).toHaveLength(5);
    expect(logs.some((l) => l.includes("older than 7d"))).toBe(true);
    expect(notices.some((n) => n.includes("open-building-ms"))).toBe(true);

    // Age-only sweep without GitHub context does not call GitHub API
    deletedNames.length = 0;
    githubPullCalls.length = 0;
    githubRunCalls.length = 0;
    const ageOnlyResult = await cleanupPreviewDeployment({
      teamToken: "team:disposabl-dev|tok",
      projectSlug: "disposabl",
      pruneClosedPrs: false,
      maxAgeDays: 7,
      nowFn: () => fixedNow,
      fetchImpl: sweepFetch,
      log: () => {},
      notice: () => {},
    });
    expect(ageOnlyResult.deleted.sort()).toEqual(["manual-expired-sec", "open-building-ms", "open-expired-ms"]);
    expect(githubPullCalls).toHaveLength(0);
    expect(githubRunCalls).toHaveLength(0);

    // Active run check fails closed when GitHub actions/runs API errors
    const failingRunsFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/actions/runs?")) return Response.json({ message: "Server error" }, { status: 500 });
      return sweepFetch(input);
    }) as typeof fetch;
    await expect(
      cleanupPreviewDeployment({
        teamToken: "team:disposabl-dev|tok",
        projectSlug: "disposabl",
        pruneClosedPrs: false,
        maxAgeDays: 7,
        githubToken: "ghs_test_token",
        githubRepository: "disposabl-dev/disposabl",
        nowFn: () => fixedNow,
        fetchImpl: failingRunsFetch,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/GitHub API failed listing active Pipeline runs/);

    // Scheduled sweep skips cleanly with notice when only CONVEX_DEPLOY_KEY_PREVIEW is configured
    const schedNotices: string[] = [];
    expect(
      await cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|key",
        pruneClosedPrs: true,
        maxAgeDays: "7",
        isScheduled: true,
        fetchImpl: sweepFetch,
        log: () => {},
        notice: (m) => schedNotices.push(m),
      }),
    ).toEqual({
      mode: "skipped",
      reason: "missing_team_token",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    });
    expect(schedNotices).toHaveLength(1);
    expect(schedNotices[0]).toContain("CONVEX_TEAM_TOKEN");

    // Manual workflow_dispatch sweep without CONVEX_TEAM_TOKEN still fails loudly
    await expect(
      cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|key",
        maxAgeDays: "7",
        isScheduled: false,
        fetchImpl: sweepFetch,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/CONVEX_TEAM_TOKEN/);

    // Direct helper check: unidentified active Pipeline run fails closed
    const unidentifiedTargets = await fetchActivePipelineRunTargets({
      githubToken: "ghs_test_token",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: (async (input: RequestInfo | URL) => {
        const status = new URL(String(input)).searchParams.get("status");
        return Response.json({
          workflow_runs:
            status === "queued"
              ? [{ id: 9001, path: ".github/workflows/pipeline.yml", status: "queued", pull_requests: [] }]
              : [],
        });
      }) as typeof fetch,
    });
    expect(unidentifiedTargets.hasUnidentifiedActiveRun).toBe(true);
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
            { id: 5001, path: ".github/workflows/pipeline.yml", status: "in_progress", head_sha: "oldsha", pull_requests: [{ number: 171 }] },
            { id: 5002, path: ".github/workflows/pipeline.yml", status: "queued", head_sha: "abc123def", pull_requests: [] },
            { id: 5003, path: ".github/workflows/pipeline.yml", status: "completed", head_sha: "abc123def", pull_requests: [{ number: 171 }] },
            { id: 5004, path: ".github/workflows/cleanup-preview.yml", status: "in_progress", head_sha: "abc123def", pull_requests: [{ number: 171 }] },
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

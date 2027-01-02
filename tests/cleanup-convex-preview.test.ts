import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  cancelAndWaitForPrRuns,
  cleanupPreviewDeployment,
  computePreviewName,
  CONVEX_API_ORIGIN,
  extractDeploymentCreatedAtMs,
  fetchActivePipelineRunTargets,
  fetchClosedPrPreviewNames,
  findMatchingPreviewDeployments,
  isPreviewProtectedByActiveRuns,
  parseDeploymentTimestampMs,
  parseMaxAgeDays,
  parsePreviewDeployKey,
  validateConvexCloudOrigin,
} from "@disposabl/kit/scripts/cleanup-convex-preview";

const repoRoot = resolve(import.meta.dir, "..");
const cleanupScriptPath = join(repoRoot, "node_modules/@disposabl/kit/scripts/cleanup-convex-preview.mjs");
const cleanupWorkflowPath = join(repoRoot, ".github/workflows/cleanup-preview.yml");

function pipelineShellPreviewNames(cases: Array<[string, number | string | undefined]>): string[] {
  const args = cases.flatMap(([branch, prNumber]) => [
    branch,
    prNumber !== undefined ? String(prNumber) : "",
  ]);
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
      ["disposabl/sync-starter-cleanup-preview", 180, "disposabl-sync-starter-cleanup-preview-180"],
      ["main", undefined, "main"],
      ["---", "", "preview"],
    ];

    const shellOutputs = pipelineShellPreviewNames(
      cases.map(([branch, prNumber]) => [branch, prNumber]),
    );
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

  test("findMatchingPreviewDeployments matches verified closed PR previews and skips prod/dev/open/manual previews", () => {
    const deployments = [
      {
        name: "patient-giraffe-483",
        deploymentType: "prod",
        projectId: 900,
        previewIdentifier: "feat-a-10",
      },
      {
        name: "dev-otter-1",
        deploymentType: "dev",
        projectId: 900,
        previewIdentifier: "feat-a-10",
      },
      {
        name: "prev-closed-10",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-a-10",
      },
      {
        name: "prev-open-11",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: { branch: "feat-b-11" },
      },
      {
        name: "prev-closed-12",
        deploymentType: "preview",
        projectId: 900,
        reference: "preview/fix-c-12",
      },
      {
        name: "prev-manual-year",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "release-2027",
      },
      {
        name: "prev-manual",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "manual-staging",
      },
      {
        name: "prev-other-project",
        deploymentType: "preview",
        projectId: 999,
        previewIdentifier: "feat-a-10",
      },
      {
        name: "bad/name",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-a-10",
      },
    ];

    expect(
      findMatchingPreviewDeployments(deployments, { projectId: 900, previewName: "feat-a-10" }).map(
        (d) => d.name,
      ),
    ).toEqual(["prev-closed-10"]);

    expect(
      findMatchingPreviewDeployments(deployments, {
        projectId: 900,
        closedPrPreviewNames: new Set(["feat-a-10", "fix-c-12"]),
      }).map((d) => d.name),
    ).toEqual(["prev-closed-10", "prev-closed-12"]);
  });

  test("parseDeploymentTimestampMs, parseMaxAgeDays, strict ISO validation, and 7-day expiry protect non-preview deployments", () => {
    const DAY_MS = 86_400_000;
    const nowMs = Date.parse("2027-01-10T04:17:00.000Z");
    const validSec = Math.floor(nowMs / 1000);

    // Valid timestamps: ms, seconds, float seconds, numeric strings, ISO strings, leap day, tz offsets
    expect(parseDeploymentTimestampMs(nowMs)).toBe(nowMs);
    expect(parseDeploymentTimestampMs(validSec)).toBe(validSec * 1000);
    expect(parseDeploymentTimestampMs(validSec + 0.25)).toBe(validSec * 1000 + 250);
    expect(parseDeploymentTimestampMs(String(validSec))).toBe(validSec * 1000);
    expect(parseDeploymentTimestampMs("2027-01-01T00:00:00.000Z")).toBe(
      Date.parse("2027-01-01T00:00:00.000Z"),
    );
    expect(parseDeploymentTimestampMs("2024-02-29T00:00:00Z")).toBe(Date.UTC(2024, 1, 29, 0, 0, 0));
    expect(parseDeploymentTimestampMs("2026-02-28T23:30:00-05:00")).toBe(
      Date.UTC(2026, 2, 1, 4, 30, 0),
    );
    expect(
      extractDeploymentCreatedAtMs({ createTime: null, createdAt: "2027-01-01T00:00:00Z" }),
    ).toBe(Date.parse("2027-01-01T00:00:00Z"));

    // Fail-closed on rollover ISO calendar dates, invalid ranges, microseconds, and corrupt createTime
    for (const bad of [
      0,
      -5000,
      42,
      nowMs * 1000,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "not-a-timestamp",
      "2026-12-20",
      "2026-02-30T00:00:00Z",
      "2026-02-29T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-12-20T24:00:00Z",
      "2026-12-20T00:00:00+25:00",
    ]) {
      expect(parseDeploymentTimestampMs(bad as never)).toBeNull();
    }
    expect(extractDeploymentCreatedAtMs({ createTime: "invalid", createdAt: nowMs })).toBeNull();

    // parseMaxAgeDays validation
    expect(parseMaxAgeDays(undefined, { defaultDays: 7 })).toBe(7);
    expect(parseMaxAgeDays("", { defaultDays: 7 })).toBe(7);
    expect(parseMaxAgeDays("", { defaultDays: null })).toBeNull();
    expect(parseMaxAgeDays("7")).toBe(7);
    expect(parseMaxAgeDays("0", { defaultDays: 7 })).toBeNull();
    expect(parseMaxAgeDays(0, { defaultDays: 7 })).toBeNull();
    expect(() => parseMaxAgeDays("-1")).toThrow(/Invalid MAX_PREVIEW_AGE_DAYS/);
    expect(() => parseMaxAgeDays("abc")).toThrow(/Invalid MAX_PREVIEW_AGE_DAYS/);
    expect(() => parseMaxAgeDays("1e500")).toThrow(/Invalid MAX_PREVIEW_AGE_DAYS/);
    expect(() => parseMaxAgeDays(Number.NaN)).toThrow(/Invalid MAX_PREVIEW_AGE_DAYS/);

    const deployments = [
      // Non-preview deployments > 365 days old must NEVER be matched
      {
        name: "prod-ancient",
        deploymentType: "prod",
        projectId: 900,
        createTime: nowMs - 365 * DAY_MS,
      },
      {
        name: "dev-ancient",
        deploymentType: "dev",
        projectId: 900,
        createTime: Math.floor((nowMs - 365 * DAY_MS) / 1000),
      },
      {
        name: "local-ancient",
        deploymentType: "preview",
        kind: "local",
        projectId: 900,
        previewIdentifier: "local-1",
        createTime: nowMs - 365 * DAY_MS,
      },
      {
        name: "preview-other-proj",
        deploymentType: "preview",
        projectId: 999,
        previewIdentifier: "feat-other-1",
        createTime: nowMs - 30 * DAY_MS,
      },
      // Expired previews (> 7 days) across ms, seconds, ISO string, and orphan without identifier
      {
        name: "prev-open-expired-ms",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-long-11",
        createTime: nowMs - 8 * DAY_MS,
      },
      {
        name: "prev-open-expired-sec",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-sec-12",
        createTime: Math.floor((nowMs - (7 * DAY_MS + 60_000)) / 1000),
      },
      {
        name: "prev-manual-expired-iso",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "manual-staging",
        createdAt: new Date(nowMs - 10 * DAY_MS).toISOString(),
      },
      {
        name: "prev-orphan-expired",
        deploymentType: "preview",
        projectId: 900,
        createTime: nowMs - 9 * DAY_MS,
      },
      // Fresh previews (< 7 days, exact 7d boundary, future skew, missing/rollover timestamp, fresh release-2027)
      {
        name: "prev-open-fresh",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-fresh-13",
        createTime: nowMs - 3 * DAY_MS,
      },
      {
        name: "prev-open-exact-7d",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-edge-14",
        createTime: nowMs - 7 * DAY_MS,
      },
      {
        name: "prev-open-future",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-future-15",
        createTime: nowMs + DAY_MS,
      },
      {
        name: "prev-open-no-timestamp",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-notime-16",
      },
      {
        name: "prev-rollover-ts",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-rollover-17",
        createdAt: "2026-02-30T00:00:00Z",
      },
      {
        name: "prev-manual-release-2027",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "release-2027",
        createTime: nowMs - 2 * DAY_MS,
      },
      // Verified closed PR preview that is still fresh (< 7 days)
      {
        name: "prev-closed-fresh",
        deploymentType: "preview",
        projectId: 900,
        previewIdentifier: "feat-closed-99",
        createTime: nowMs - 60_000,
      },
    ];

    const matches = findMatchingPreviewDeployments(deployments, {
      projectId: 900,
      closedPrPreviewNames: new Set(["feat-closed-99"]),
      maxAgeDays: 7,
      nowMs,
    });
    expect(matches.map((d) => d.name).sort()).toEqual([
      "prev-closed-fresh",
      "prev-manual-expired-iso",
      "prev-open-expired-ms",
      "prev-open-expired-sec",
      "prev-orphan-expired",
    ]);

    // maxAgeDays: 0 disables age expiry and deletes only verified closed-PR previews (never release-2027)
    const closedOnly = findMatchingPreviewDeployments(deployments, {
      projectId: 900,
      closedPrPreviewNames: new Set(["feat-closed-99"]),
      maxAgeDays: 0,
      nowMs,
    });
    expect(closedOnly.map((d) => d.name)).toEqual(["prev-closed-fresh"]);

    // Active run protection helper checks PR number, normalized branch prefix, and unidentified active runs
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
      isPreviewProtectedByActiveRuns(null, {
        activePrNumbers: new Set(),
        activeBranchPrefixes: new Set(),
        hasUnidentifiedActiveRun: true,
      }),
    ).toBe(true);
  });
});

describe("cleanupPreviewDeployment flows", () => {
  test("Path A: permanently deletes matching closed PR preview via Management API", async () => {
    const calls: Array<{
      url: string;
      method: string;
      auth: string | null;
      redirect?: RequestRedirect;
    }> = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      calls.push({
        url,
        method: init?.method ?? "GET",
        auth: headers.get("authorization"),
        redirect: init?.redirect,
      });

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
          {
            name: "happy-otter-42",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-cleanup-171",
          },
          {
            name: "busy-beaver-7",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-other-172",
          },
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
      if (url.endsWith("/v1/token_details"))
        return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects"))
        return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          {
            name: "gone-otter-1",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-gone-88",
          },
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

  test("Path A (prune_closed_prs): verifies closed PRs against GitHub, protects fresh manual previews like release-2027, and fails closed on GitHub errors", async () => {
    const DAY_MS = 86_400_000;
    const nowMs = Date.parse("2027-01-10T04:17:00.000Z");
    const deletedNames: string[] = [];

    const pruneFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details"))
        return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects"))
        return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          {
            name: "closed-pr-10",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-old-10",
            createTime: nowMs - DAY_MS,
          },
          {
            name: "open-pr-177",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-ci-177",
            createTime: nowMs - DAY_MS,
          },
          {
            name: "closed-pr-15",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "fix-bug-15",
            createTime: nowMs - DAY_MS,
          },
          // Fresh manual preview with numeric suffix whose PR #2027 does not exist (404)
          {
            name: "manual-release-2027",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "release-2027",
            createTime: nowMs - DAY_MS,
          },
          // Fresh manual preview whose numeric suffix happens to match closed PR #2028 on a different branch
          {
            name: "manual-release-2028",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "release-2028",
            createTime: nowMs - DAY_MS,
          },
          // Fork PR #2029 (same branch slug, different repo) must not match same-repo preview
          {
            name: "manual-fork-2029",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "release-2029",
            createTime: nowMs - DAY_MS,
          },
          {
            name: "manual-prev",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "staging",
            createTime: nowMs - DAY_MS,
          },
        ]);
      }
      if (
        url ===
        "https://api.github.com/repos/disposabl-dev/disposabl/pulls?state=open&per_page=100&page=1"
      ) {
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer ghs_test_token");
        return Response.json([{ number: 177 }, { number: 179 }]);
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/10") {
        return Response.json({
          number: 10,
          state: "closed",
          head: { ref: "feat/old", repo: { full_name: "disposabl-dev/disposabl" } },
        });
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/15") {
        return Response.json({
          number: 15,
          state: "closed",
          head: { ref: "Fix/Bug", repo: { full_name: "disposabl-dev/disposabl" } },
        });
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/2027") {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/2028") {
        return Response.json({
          number: 2028,
          state: "closed",
          head: { ref: "fix/unrelated", repo: { full_name: "disposabl-dev/disposabl" } },
        });
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/2029") {
        return Response.json({
          number: 2029,
          state: "closed",
          head: { ref: "release", repo: { full_name: "external-user/disposabl" } },
        });
      }
      if (url.includes("/actions/runs?")) {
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
      maxAgeDays: 0,
      githubToken: "ghs_test_token",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: pruneFetch,
      nowFn: () => nowMs,
      log: () => {},
      notice: () => {},
    });

    expect(result.mode).toBe("delete");
    expect(result.deleted.sort()).toEqual(["closed-pr-10", "closed-pr-15"]);
    expect(deletedNames.sort()).toEqual(["closed-pr-10", "closed-pr-15"]);

    // Fails closed if GitHub open PR listing fails
    const failingOpenPrFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details"))
        return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects"))
        return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          {
            name: "open-pr-177",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-ci-177",
          },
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
        fetchImpl: failingOpenPrFetch,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/GitHub API failed listing open PRs/);

    // Fails closed if per-PR verification GET /pulls/{n} fails with HTTP 500
    await expect(
      fetchClosedPrPreviewNames({
        deployments: [
          {
            name: "closed-pr-10",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-old-10",
          },
        ],
        projectId: 900,
        openPrNumbers: new Set(),
        githubToken: "ghs_test_token",
        githubRepository: "disposabl-dev/disposabl",
        fetchImpl: (async () =>
          Response.json({ message: "Internal Server Error" }, { status: 500 })) as typeof fetch,
      }),
    ).rejects.toThrow(/GitHub API failed verifying PR #10/);
  });

  test("scheduled cleanup applies 7-day expiry + verified closed-PR pruning, protects active Pipeline runs across all 5 statuses, and skips cleanly without CONVEX_TEAM_TOKEN", async () => {
    const DAY_MS = 86_400_000;
    const nowMs = Date.parse("2027-01-10T04:17:00.000Z");
    const deletedNames: string[] = [];
    const notices: string[] = [];
    const queriedStatuses: string[] = [];

    const scheduledFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/v1/token_details"))
        return Response.json({ type: "teamToken", teamId: 42 });
      if (url.includes("/v1/teams/42/projects"))
        return Response.json([{ id: 900, slug: "disposabl" }]);
      if (url.includes("/list_deployments")) {
        return Response.json([
          {
            name: "prod-keep",
            projectId: 900,
            deploymentType: "prod",
            createTime: nowMs - 90 * DAY_MS,
          },
          {
            name: "open-fresh",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-active-177",
            createTime: nowMs - 2 * DAY_MS,
          },
          {
            name: "open-expired-ms",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-stale-179",
            createTime: nowMs - 8 * DAY_MS,
          },
          // Expired (>7d) open PR previews with active Pipeline runs across all 5 active statuses -> must be skipped!
          {
            name: "open-expired-in-progress",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-building-180",
            createTime: nowMs - 9 * DAY_MS,
          },
          {
            name: "open-expired-queued",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-queued-181",
            createTime: nowMs - 9 * DAY_MS,
          },
          {
            name: "open-expired-waiting",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-waiting-182",
            createTime: nowMs - 9 * DAY_MS,
          },
          {
            name: "open-expired-pending",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-pending-183",
            createTime: nowMs - 9 * DAY_MS,
          },
          {
            name: "open-expired-requested",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-requested-184",
            createTime: nowMs - 9 * DAY_MS,
          },
          // Fresh manual preview release-2027 -> must NOT be deleted as closed PR
          {
            name: "manual-fresh-2027",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "release-2027",
            createTime: nowMs - 2 * DAY_MS,
          },
          // Expired (>7d) manual preview release-2026 -> deleted by age expiry
          {
            name: "manual-expired-sec",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "release-2026",
            createTime: Math.floor((nowMs - 10 * DAY_MS) / 1000),
          },
          {
            name: "closed-fresh",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "fix-merged-15",
            createTime: nowMs - 3600_000,
          },
        ]);
      }
      if (
        url ===
        "https://api.github.com/repos/disposabl-dev/disposabl/pulls?state=open&per_page=100&page=1"
      ) {
        return Response.json([
          { number: 177 },
          { number: 179 },
          { number: 180 },
          { number: 181 },
          { number: 182 },
          { number: 183 },
          { number: 184 },
        ]);
      }
      if (url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/15") {
        return Response.json({
          number: 15,
          state: "closed",
          head: { ref: "fix/merged", repo: { full_name: "disposabl-dev/disposabl" } },
        });
      }
      if (
        url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/2027" ||
        url === "https://api.github.com/repos/disposabl-dev/disposabl/pulls/2026"
      ) {
        return Response.json({ message: "Not Found" }, { status: 404 });
      }
      if (url.includes("/actions/runs?")) {
        const status = new URL(url).searchParams.get("status") ?? "";
        queriedStatuses.push(status);
        const byStatus: Record<string, Array<Record<string, unknown>>> = {
          in_progress: [
            {
              id: 9001,
              path: ".github/workflows/pipeline.yml",
              status: "in_progress",
              head_branch: "feat/building",
              pull_requests: [{ number: 180 }],
            },
          ],
          queued: [
            {
              id: 9002,
              path: ".github/workflows/pipeline.yml",
              status: "queued",
              head_branch: "feat/queued",
              pull_requests: [],
            },
          ],
          waiting: [
            {
              id: 9003,
              path: ".github/workflows/pipeline.yml",
              status: "waiting",
              head_branch: "feat/waiting",
              pull_requests: [{ number: 182 }],
            },
          ],
          pending: [
            {
              id: 9004,
              path: ".github/workflows/pipeline.yml",
              status: "pending",
              head_branch: "feat/pending",
              pull_requests: [{ number: 183 }],
            },
          ],
          requested: [
            {
              id: 9005,
              path: ".github/workflows/pipeline.yml",
              status: "requested",
              head_branch: "feat/requested",
              pull_requests: [{ number: 184 }],
            },
          ],
        };
        return Response.json({ workflow_runs: byStatus[status] ?? [] });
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
      scheduled: true,
      githubToken: "ghs_test_token",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: scheduledFetch,
      nowFn: () => nowMs,
      log: () => {},
      notice: (m) => notices.push(m),
    });

    expect(result.mode).toBe("delete");
    expect(result.deleted.sort()).toEqual([
      "closed-fresh",
      "manual-expired-sec",
      "open-expired-ms",
    ]);
    expect(deletedNames.sort()).toEqual(["closed-fresh", "manual-expired-sec", "open-expired-ms"]);
    expect(queriedStatuses.sort()).toEqual([
      "in_progress",
      "pending",
      "queued",
      "requested",
      "waiting",
    ]);
    for (const protectedName of [
      "open-expired-in-progress",
      "open-expired-queued",
      "open-expired-waiting",
      "open-expired-pending",
      "open-expired-requested",
    ]) {
      expect(notices.some((n) => n.includes(protectedName))).toBe(true);
    }

    // Fails closed if active Pipeline run check errors during sweep
    const failingRunsFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/actions/runs?")) {
        return Response.json({ message: "API rate limit exceeded" }, { status: 403 });
      }
      return scheduledFetch(input);
    }) as typeof fetch;

    await expect(
      cleanupPreviewDeployment({
        teamToken: "team:disposabl-dev|tok",
        previewDeployKey: "preview:disposabl-dev:disposabl|key",
        scheduled: true,
        githubToken: "ghs_test_token",
        githubRepository: "disposabl-dev/disposabl",
        fetchImpl: failingRunsFetch,
        nowFn: () => nowMs,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/GitHub API failed listing active Pipeline runs/);

    // Unidentified active Pipeline run protects all sweep candidates fail-safe
    const unidentifiedRunTargets = await fetchActivePipelineRunTargets({
      githubToken: "ghs_test_token",
      githubRepository: "disposabl-dev/disposabl",
      fetchImpl: (async (input: RequestInfo | URL) => {
        const status = new URL(String(input)).searchParams.get("status");
        return Response.json({
          workflow_runs:
            status === "queued"
              ? [{ id: 9002, path: ".github/workflows/pipeline.yml", status: "queued" }]
              : [],
        });
      }) as typeof fetch,
    });
    expect(unidentifiedRunTargets.hasUnidentifiedActiveRun).toBe(true);

    // Scheduled runs without CONVEX_TEAM_TOKEN (even when CONVEX_DEPLOY_KEY_PREVIEW is set) must skip cleanly
    const skipNotices: string[] = [];
    const skipped = await cleanupPreviewDeployment({
      previewDeployKey: "preview:disposabl-dev:disposabl|key",
      scheduled: true,
      log: () => {},
      notice: (m) => skipNotices.push(m),
    });
    expect(skipped).toEqual({
      mode: "skipped",
      reason: "missing_team_token",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    });
    expect(skipNotices).toHaveLength(1);
    expect(skipNotices[0]).toContain("CONVEX_TEAM_TOKEN");
  });

  test("Path B: authorizes existing preview without creating one, pauses it, emits upgrade notice, and handles 404/invalid origins/secret redaction", async () => {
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

    await expect(
      cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
        pruneClosedPrs: true,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/CONVEX_TEAM_TOKEN/);

    await expect(
      cleanupPreviewDeployment({
        previewDeployKey: "preview:disposabl-dev:disposabl|preview_key_secret",
        maxAgeDays: 7,
        log: () => {},
        notice: () => {},
      }),
    ).rejects.toThrow(/CONVEX_TEAM_TOKEN/);

    const notFoundFetch = (async () =>
      Response.json(
        { code: "DeploymentNotFound", message: "Preview deployment not found" },
        { status: 404 },
      )) as typeof fetch;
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

  test("CLI entrypoint handles missing credentials, SCHEDULED_CLEANUP soft-skip, and manual sweep hard error", async () => {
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

    const baseEnv = { PATH: process.env.PATH ?? "/usr/bin:/bin" };

    // Missing both credentials -> exits 0 with notice
    const missingCredsOut = execFileSync("node", [cleanupScriptPath], {
      encoding: "utf8",
      env: {
        ...baseEnv,
        PREVIEW_BRANCH: "feat/no-secrets",
        PR_NUMBER: "1",
      },
    });
    expect(missingCredsOut).toContain(
      "::notice::Neither CONVEX_TEAM_TOKEN nor CONVEX_DEPLOY_KEY_PREVIEW",
    );

    // SCHEDULED_CLEANUP=true with only CONVEX_DEPLOY_KEY_PREVIEW -> exits 0 with soft-skip notice
    const scheduledSkipOut = execFileSync("node", [cleanupScriptPath], {
      encoding: "utf8",
      env: {
        ...baseEnv,
        CONVEX_DEPLOY_KEY_PREVIEW: "preview:disposabl-dev:disposabl|preview_secret",
        SCHEDULED_CLEANUP: "true",
        PRUNE_CLOSED_PRS: "true",
        MAX_PREVIEW_AGE_DAYS: "7",
      },
    });
    expect(scheduledSkipOut).toContain(
      "::notice::Scheduled Convex preview cleanup requires CONVEX_TEAM_TOKEN",
    );

    // Manual workflow_dispatch sweep (SCHEDULED_CLEANUP=false) without CONVEX_TEAM_TOKEN -> exits non-zero
    for (const sweepEnv of [
      { SCHEDULED_CLEANUP: "false", PRUNE_CLOSED_PRS: "true", MAX_PREVIEW_AGE_DAYS: "7" },
      { SCHEDULED_CLEANUP: "false", PRUNE_CLOSED_PRS: "false", MAX_PREVIEW_AGE_DAYS: "7" },
    ]) {
      const proc = Bun.spawnSync(["node", cleanupScriptPath], {
        env: {
          ...baseEnv,
          CONVEX_DEPLOY_KEY_PREVIEW: "preview:disposabl-dev:disposabl|preview_secret",
          ...sweepEnv,
        },
        stdout: "pipe",
        stderr: "pipe",
      });
      expect(proc.exitCode).toBe(1);
      expect(proc.stderr.toString()).toContain("CONVEX_TEAM_TOKEN");
    }
  });

  test("cancelAndWaitForPrRuns cancels matching active Pipeline runs and awaits completion before cleanup", async () => {
    const events: string[] = [];
    let pollCount = 0;

    const raceFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";

      if (url.startsWith("https://api.github.com/repos/disposabl-dev/disposabl/actions/runs?")) {
        events.push(`list_runs:${new URL(url).searchParams.get("branch")}`);
        return Response.json({
          workflow_runs: [
            {
              id: 5001,
              path: ".github/workflows/pipeline.yml",
              status: "in_progress",
              head_sha: "oldsha",
              pull_requests: [{ number: 171 }],
            },
            {
              id: 5002,
              path: ".github/workflows/pipeline.yml",
              status: "queued",
              head_sha: "abc123def",
              pull_requests: [],
            },
            {
              id: 5003,
              path: ".github/workflows/pipeline.yml",
              status: "completed",
              head_sha: "abc123def",
              pull_requests: [{ number: 171 }],
            },
            {
              id: 5004,
              path: ".github/workflows/cleanup-preview.yml",
              status: "in_progress",
              head_sha: "abc123def",
              pull_requests: [{ number: 171 }],
            },
            {
              id: 5005,
              path: ".github/workflows/pipeline.yml",
              status: "in_progress",
              head_sha: "abc123def",
              pull_requests: [{ number: 999 }],
            },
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
          {
            name: "happy-otter-42",
            projectId: 900,
            deploymentType: "preview",
            previewIdentifier: "feat-race-171",
          },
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
    const lastCompletedIdx = Math.max(
      events.indexOf("poll:5001:completed"),
      events.indexOf("poll:5002:completed"),
    );
    const firstConvexIdx = events.indexOf("convex:token_details");
    expect(lastCompletedIdx).toBeGreaterThan(-1);
    expect(firstConvexIdx).toBeGreaterThan(lastCompletedIdx);
  });

  test("cancelAndWaitForPrRuns handles 409 already-finished runs and bounded timeout, and cleanupPreviewDeployment fails closed on both delete and pause paths", async () => {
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
        return Response.json(
          { message: "Cannot cancel a workflow run that is completed." },
          { status: 409 },
        );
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

    // cleanupPreviewDeployment must fail closed (and never touch Convex) if Pipeline runs time out or listing fails
    let convexCalled = false;
    const failClosedTimeoutFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(CONVEX_API_ORIGIN)) {
        convexCalled = true;
        throw new Error(`Should never call Convex while Pipeline is still active: ${url}`);
      }
      return timeoutFetch(input, init);
    }) as typeof fetch;

    const credModes = [
      {
        teamToken: "team:disposabl-dev|tok",
        previewDeployKey: "preview:disposabl-dev:disposabl|key",
      },
      { previewDeployKey: "preview:disposabl-dev:disposabl|key" },
    ];

    for (const creds of credModes) {
      let t = 0;
      await expect(
        cleanupPreviewDeployment({
          ...creds,
          branch: "feat/stuck",
          prHeadBranch: "feat/stuck",
          prNumber: 172,
          githubToken: "ghs_tok",
          githubRepository: "disposabl-dev/disposabl",
          fetchImpl: failClosedTimeoutFetch,
          sleepFn: async (ms) => {
            t += ms;
          },
          nowFn: () => t,
          cancelWaitTimeoutMs: 500,
          cancelPollIntervalMs: 250,
          log: () => {},
          notice: () => {},
        }),
      ).rejects.toThrow(/still active/);
    }
    expect(convexCalled).toBe(false);

    const listErrorFetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith(CONVEX_API_ORIGIN)) {
        convexCalled = true;
        throw new Error(`Should never call Convex when listing Pipeline runs fails: ${url}`);
      }
      return Response.json({ message: "Service Unavailable" }, { status: 503 });
    }) as typeof fetch;

    for (const creds of credModes) {
      await expect(
        cleanupPreviewDeployment({
          ...creds,
          branch: "feat/list-error",
          prHeadBranch: "feat/list-error",
          prNumber: 173,
          githubToken: "ghs_tok",
          githubRepository: "disposabl-dev/disposabl",
          fetchImpl: listErrorFetch,
          log: () => {},
          notice: () => {},
        }),
      ).rejects.toThrow(/could not be verified/);
    }
    expect(convexCalled).toBe(false);
  });

  test("Path B cancels and awaits active Pipeline runs before authorize_preview and pause_deployment", async () => {
    const events: string[] = [];
    const fetchMock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/actions/runs?")) {
        events.push("github:list_runs");
        return Response.json({
          workflow_runs: [
            {
              id: 7001,
              path: ".github/workflows/pipeline.yml",
              status: "in_progress",
              pull_requests: [{ number: 182 }],
            },
          ],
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

describe("cleanup-preview.yml workflow safety invariants", () => {
  test("uses pull_request_target with same-repo guard, trusted default_branch checkout, and wired env vars", () => {
    const workflow = Bun.YAML.parse(readFileSync(cleanupWorkflowPath, "utf8")) as {
      on?: {
        pull_request?: unknown;
        pull_request_target?: { types?: string[] };
        schedule?: Array<{ cron?: string }>;
        workflow_dispatch?: { inputs?: Record<string, unknown> };
      };
      jobs?: {
        "cleanup-convex-preview"?: {
          if?: string;
          steps?: Array<{
            uses?: string;
            with?: Record<string, unknown>;
            env?: Record<string, string>;
            run?: string;
          }>;
        };
      };
    };

    expect(workflow.on?.pull_request).toBeUndefined();
    expect(workflow.on?.pull_request_target?.types).toEqual(["closed"]);
    expect(workflow.on?.schedule).toEqual([{ cron: "17 4 * * *" }]);

    const job = workflow.jobs?.["cleanup-convex-preview"];
    expect(job).toBeDefined();
    expect(job?.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");

    const checkoutStep = job?.steps?.find((s) => s.uses?.startsWith("actions/checkout@"));
    expect(checkoutStep?.with?.ref).toBe(
      "${{ github.event_name == 'pull_request_target' && github.event.repository.default_branch || '' }}",
    );
    expect(checkoutStep?.with?.["persist-credentials"]).toBe(false);

    const install = job?.steps?.find((s) => s.run === "bun install --frozen-lockfile --ignore-scripts");
    expect(install).toBeDefined();
    expect(install?.env).toBeUndefined();
    const runStep = job?.steps?.find((s) =>
      s.run?.includes("node node_modules/@disposabl/kit/scripts/cleanup-convex-preview.mjs"),
    );
    expect(runStep?.env?.SCHEDULED_CLEANUP).toBe(
      "${{ github.event_name == 'schedule' && 'true' || 'false' }}",
    );
    expect(runStep?.env?.CONVEX_PROJECT_SLUG).toBe("${{ vars.CONVEX_PROJECT_SLUG }}");
    expect(runStep?.env?.CONVEX_TEAM_TOKEN).toBe("${{ secrets.CONVEX_TEAM_TOKEN }}");
    expect(runStep?.env?.CONVEX_MANAGEMENT_TOKEN).toBe("${{ secrets.CONVEX_MANAGEMENT_TOKEN }}");
    expect(runStep?.env?.CONVEX_DEPLOY_KEY_PREVIEW).toBe(
      "${{ secrets.CONVEX_DEPLOY_KEY_PREVIEW }}",
    );
    expect(runStep?.env?.PRUNE_CLOSED_PRS).toBeDefined();
    expect(runStep?.env?.MAX_PREVIEW_AGE_DAYS).toBeDefined();
  });
});

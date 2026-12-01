import { expect, test } from "bun:test";
import { acceptsRelease, deploymentIdentity, parseReport } from "../convex/deployments/validation";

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
  expect(deploymentIdentity({ ...claims, event_name: "pull_request", ref: "refs/pull/17/merge",
    workflow_ref: "customer/example/.github/workflows/deploy.yml@refs/pull/17/merge" })?.pullRequest).toBe(17);
  expect(deploymentIdentity({ ...claims, event_name: "pull_request_target" })).toBeNull();
  expect(deploymentIdentity({ ...claims, job_workflow_ref: claims.workflow_ref })).toBeNull();
  expect(deploymentIdentity({ ...claims, workflow_ref: claims.workflow_ref.replace("deploy.yml", "other.yml") })).toBeNull();
  expect(deploymentIdentity({ ...claims, repository_id: "12345678901234567890" })).toBeNull();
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

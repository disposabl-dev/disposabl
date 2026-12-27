import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CONVEX_API_ORIGIN = "https://api.convex.dev";
const GITHUB_API_ORIGIN = "https://api.github.com";

const PREVIEW_KEY_RE = /^preview:([a-zA-Z0-9][a-zA-Z0-9._-]*):([a-zA-Z0-9][a-zA-Z0-9._-]*)\|([^\s|]+)$/;
const DEPLOYMENT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,127}$/i;
const CONVEX_CLOUD_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.cloud$/i;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const PR_SUFFIX_RE = /-([1-9]\d*)$/;
const NOT_FOUND_ERROR_RE = /not[\s_-]*found|does\s+not\s+exist|already\s+deleted|no\s+preview/i;

const REQUEST_TIMEOUT_MS = 30_000;
const DELETE_CONCURRENCY = 4;
const MAX_GITHUB_PR_PAGES = 50;
const DEFAULT_CANCEL_WAIT_TIMEOUT_MS = 90_000;
const DEFAULT_CANCEL_POLL_INTERVAL_MS = 3_000;
const PIPELINE_WORKFLOW_PATH = ".github/workflows/pipeline.yml";

/**
 * Computes the Convex preview deployment identifier matching `.github/workflows/pipeline.yml`:
 * lowercase ASCII branch with non-`[a-z0-9]` runs collapsed to `-`, leading/trailing `-` stripped,
 * fallback `"preview"`, suffixed with `-${prNumber}` when `prNumber` is present.
 */
export function computePreviewName(branch, prNumber) {
  const asciiLower = String(branch ?? "").replace(/[A-Z]/g, (ch) => ch.toLowerCase());
  const normalized = asciiLower.replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  const base = normalized || "preview";
  const pr =
    prNumber !== undefined && prNumber !== null && String(prNumber).trim() !== ""
      ? String(prNumber).trim()
      : "";
  return pr ? `${base}-${pr}` : base;
}

/**
 * Parses `preview:<teamSlug>:<projectSlug>|<secret>` and returns non-secret routing slugs,
 * or `null` when malformed.
 */
export function parsePreviewDeployKey(deployKey) {
  if (typeof deployKey !== "string") return null;
  const match = PREVIEW_KEY_RE.exec(deployKey.trim());
  if (!match) return null;
  const [, teamSlug, projectSlug] = match;
  if (teamSlug === "." || teamSlug === ".." || projectSlug === "." || projectSlug === "..") {
    return null;
  }
  return { teamSlug, projectSlug };
}

/**
 * Strictly validates a Convex Cloud deployment origin (`https://<slug>.convex.cloud`).
 */
export function validateConvexCloudOrigin(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.search ||
    parsed.hash ||
    (parsed.pathname !== "/" && parsed.pathname !== "")
  ) {
    return null;
  }
  const hostname = parsed.hostname.toLowerCase();
  if (!CONVEX_CLOUD_HOST_RE.test(hostname)) return null;
  return `https://${hostname}`;
}

export function validateDeploymentName(name) {
  return typeof name === "string" && DEPLOYMENT_NAME_RE.test(name.trim()) ? name.trim() : null;
}

export function extractPreviewIdentifier(deployment) {
  if (!deployment || typeof deployment !== "object") return null;
  const raw = deployment.previewIdentifier;
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    for (const field of ["identifier", "name", "branch"]) {
      if (typeof raw[field] === "string" && raw[field].trim()) {
        return raw[field].trim();
      }
    }
  }
  if (typeof deployment.reference === "string" && deployment.reference.trim()) {
    return deployment.reference.trim().replace(/^preview\//i, "");
  }
  return null;
}

export function extractPrNumberFromPreviewName(previewName) {
  if (typeof previewName !== "string") return null;
  const match = PR_SUFFIX_RE.exec(previewName.trim());
  if (!match) return null;
  const prNumber = Number(match[1]);
  return Number.isSafeInteger(prNumber) && prNumber > 0 ? prNumber : null;
}

/**
 * Filters Convex `list_deployments` rows to preview deployments matching either a single
 * `previewName` or all closed PR previews whose trailing `-<num>` is absent from `openPrNumbers`.
 */
export function findMatchingPreviewDeployments(deployments, criteria = {}) {
  if (!Array.isArray(deployments)) return [];
  const { previewName, openPrNumbers, projectId } = criteria;
  const openSet =
    openPrNumbers instanceof Set
      ? openPrNumbers
      : Array.isArray(openPrNumbers)
        ? new Set(openPrNumbers.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))
        : null;
  const targetName = typeof previewName === "string" ? previewName.trim().toLowerCase() : "";

  if (!openSet && !targetName) return [];

  const matched = [];
  for (const dep of deployments) {
    if (!dep || typeof dep !== "object") continue;
    if (dep.deploymentType !== "preview") continue;
    if (dep.kind !== undefined && dep.kind !== "cloud") continue;
    if (projectId !== undefined && dep.projectId !== undefined && dep.projectId !== projectId) continue;

    const name = validateDeploymentName(dep.name);
    if (!name) continue;

    const identifier = extractPreviewIdentifier(dep);
    if (!identifier) continue;

    if (openSet) {
      const prNum = extractPrNumberFromPreviewName(identifier);
      if (prNum !== null && !openSet.has(prNum)) {
        matched.push({ ...dep, name, identifier });
      }
    } else if (identifier.toLowerCase() === targetName) {
      matched.push({ ...dep, name, identifier });
    }
  }
  return matched;
}

function redactSecrets(text, secrets) {
  let clean = String(text ?? "");
  for (const secret of secrets) {
    if (secret && clean.includes(secret)) {
      clean = clean.split(secret).join("[REDACTED]");
    }
  }
  return clean;
}

function parseErrorPayload(rawText, status, secrets) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) return { code: "", message: `HTTP ${status}` };
  // Redact before slicing so a secret spanning the 240-char cutoff can never leak its prefix.
  const redactedRaw = redactSecrets(trimmed, secrets);
  try {
    const parsed = JSON.parse(trimmed);
    const code = typeof parsed?.code === "string" ? redactSecrets(parsed.code.trim(), secrets) : "";
    const message =
      (typeof parsed?.message === "string" && parsed.message.trim()
        ? redactSecrets(parsed.message.trim(), secrets)
        : "") ||
      (typeof parsed?.error === "string" && parsed.error.trim()
        ? redactSecrets(parsed.error.trim(), secrets)
        : "") ||
      redactedRaw.slice(0, 240);
    return { code, message };
  } catch {
    return { code: "", message: redactedRaw.slice(0, 240) };
  }
}

function isNotFoundResponse(status, parsedError) {
  if (status === 404) return true;
  if (status === 400) {
    return (
      NOT_FOUND_ERROR_RE.test(parsedError.code) ||
      NOT_FOUND_ERROR_RE.test(parsedError.message)
    );
  }
  return false;
}

function extractRows(data, key) {
  if (Array.isArray(data)) return { rows: data, nextCursor: null, hasMore: false };
  if (data && typeof data === "object") {
    const rows = Array.isArray(data.items)
      ? data.items
      : Array.isArray(data[key])
        ? data[key]
        : [];
    const nextCursor =
      typeof data.pagination?.nextCursor === "string"
        ? data.pagination.nextCursor
        : typeof data.cursor === "string"
          ? data.cursor
          : null;
    const hasMore = Boolean(data.pagination?.hasMore || nextCursor);
    return { rows, nextCursor, hasMore };
  }
  return { rows: [], nextCursor: null, hasMore: false };
}

function positiveInt(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

async function fetchJson(fetchImpl, url, init, secrets) {
  const res = await fetchImpl(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok) {
    const err = parseErrorPayload(text, res.status, secrets);
    return { ok: false, status: res.status, error: err, headers: res.headers };
  }
  let data = null;
  if (text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON response from ${new URL(url).origin}${new URL(url).pathname}`);
    }
  }
  return { ok: true, status: res.status, data, headers: res.headers };
}

async function fetchOpenPrNumbers({ githubToken, githubRepository, fetchImpl, secrets }) {
  const repo = typeof githubRepository === "string" ? githubRepository.trim() : "";
  if (!GITHUB_REPO_RE.test(repo)) {
    throw new Error("GITHUB_REPOSITORY (owner/repo) is required when prune_closed_prs is enabled.");
  }
  const token = typeof githubToken === "string" ? githubToken.trim() : "";
  if (!token) {
    throw new Error("GITHUB_TOKEN is required when prune_closed_prs is enabled.");
  }
  const [owner, name] = repo.split("/");
  const openPrNumbers = new Set();

  for (let page = 1; page <= MAX_GITHUB_PR_PAGES; page++) {
    const url = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls?state=open&per_page=100&page=${page}`;
    const res = await fetchJson(
      fetchImpl,
      url,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "disposabl-cleanup-convex-preview",
        },
      },
      secrets,
    );
    if (!res.ok) {
      throw new Error(`GitHub API failed listing open PRs (HTTP ${res.status}): ${res.error.message}`);
    }
    if (!Array.isArray(res.data)) {
      throw new Error("GitHub API returned an unexpected payload while listing open PRs.");
    }
    for (const pr of res.data) {
      const num = positiveInt(pr?.number);
      if (num !== null) openPrNumbers.add(num);
    }
    if (res.data.length < 100) return openPrNumbers;
  }

  throw new Error(
    `Exceeded maximum GitHub open PR page cap (${MAX_GITHUB_PR_PAGES * 100} PRs); refusing to prune without complete open PR list.`,
  );
}

function githubHeaders(token) {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "disposabl-cleanup-convex-preview",
  };
}

function matchesPipelineRunForPr(run, { prNum, headSha, workflowPath, currentRunId }) {
  if (!run || typeof run !== "object") return false;
  if (run.status === "completed") return false;
  const runId = positiveInt(run.id);
  if (runId === null || (currentRunId !== null && runId === currentRunId)) return false;

  const path = typeof run.path === "string" ? run.path.trim() : "";
  const name = typeof run.name === "string" ? run.name.trim().toLowerCase() : "";
  const isPipeline = path ? path === workflowPath : name === "pipeline";
  if (!isPipeline) return false;

  const hasPullRequests = Array.isArray(run.pull_requests) && run.pull_requests.length > 0;
  const matchesPr =
    hasPullRequests &&
    run.pull_requests.some((pr) => positiveInt(Number(pr?.number)) === prNum);
  const matchesSha =
    !hasPullRequests &&
    Boolean(headSha) &&
    typeof run.head_sha === "string" &&
    run.head_sha.trim().toLowerCase() === headSha;
  return matchesPr || matchesSha;
}

/**
 * Cancels any queued or in-progress `Pipeline` workflow runs for a closed PR and waits
 * (up to `timeoutMs`) for them to finish before Convex preview cleanup runs, preventing
 * late preview deployments from recreating the preview after cleanup.
 */
export async function cancelAndWaitForPrRuns({
  githubToken: rawGithubToken,
  githubRepository,
  prNumber: rawPrNumber,
  branch,
  headSha: rawHeadSha,
  currentRunId: rawCurrentRunId,
  workflowPath = PIPELINE_WORKFLOW_PATH,
  fetchImpl = globalThis.fetch,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = () => Date.now(),
  timeoutMs = DEFAULT_CANCEL_WAIT_TIMEOUT_MS,
  pollIntervalMs = DEFAULT_CANCEL_POLL_INTERVAL_MS,
  log = console.log,
  notice = (msg) => console.log(`::notice::${msg}`),
  secrets = [],
} = {}) {
  const token = typeof rawGithubToken === "string" ? rawGithubToken.trim() : "";
  const repo = typeof githubRepository === "string" ? githubRepository.trim() : "";
  const prNum = positiveInt(Number(rawPrNumber));
  if (!token || !GITHUB_REPO_RE.test(repo) || prNum === null) {
    return { skipped: true, cancelled: [], completed: [], timedOut: [] };
  }

  const allSecrets = secrets.includes(token) ? secrets : [...secrets, token];
  const [owner, name] = repo.split("/");
  const cleanBranch = typeof branch === "string" ? branch.trim() : "";
  const headSha = typeof rawHeadSha === "string" ? rawHeadSha.trim().toLowerCase() : "";
  const currentRunId = positiveInt(Number(rawCurrentRunId));
  const headers = githubHeaders(token);

  const qs = new URLSearchParams({ event: "pull_request", per_page: "50" });
  if (cleanBranch) qs.set("branch", cleanBranch);

  const listUrl = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/runs?${qs.toString()}`;
  const listRes = await fetchJson(fetchImpl, listUrl, { method: "GET", headers }, allSecrets);
  if (!listRes.ok) {
    notice(
      `Could not list active Pipeline runs for PR #${prNum} (HTTP ${listRes.status}: ${listRes.error.message}); continuing preview cleanup.`,
    );
    return { skipped: false, cancelled: [], completed: [], timedOut: [] };
  }

  const runs = Array.isArray(listRes.data?.workflow_runs) ? listRes.data.workflow_runs : [];
  const activeRunIds = runs
    .filter((run) => matchesPipelineRunForPr(run, { prNum, headSha, workflowPath, currentRunId }))
    .map((run) => run.id);

  if (activeRunIds.length === 0) {
    return { skipped: false, cancelled: [], completed: [], timedOut: [] };
  }

  const cancelled = [];
  const pending = new Set();

  await mapWithConcurrency(activeRunIds, DELETE_CONCURRENCY, async (runId) => {
    const cancelUrl = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/runs/${runId}/cancel`;
    const cancelRes = await fetchJson(fetchImpl, cancelUrl, { method: "POST", headers }, allSecrets);
    if (cancelRes.ok) {
      cancelled.push(runId);
      pending.add(runId);
      log(`Requested cancellation of active Pipeline run ${runId} for PR #${prNum}.`);
    } else if (cancelRes.status === 409) {
      pending.add(runId);
    } else if (cancelRes.status !== 404) {
      notice(
        `Could not cancel Pipeline run ${runId} for PR #${prNum} (HTTP ${cancelRes.status}: ${cancelRes.error.message}).`,
      );
      pending.add(runId);
    }
  });

  const completed = [];
  const deadline = nowFn() + Math.max(0, timeoutMs);

  while (pending.size > 0) {
    const toCheck = Array.from(pending);
    await mapWithConcurrency(toCheck, DELETE_CONCURRENCY, async (runId) => {
      const statusUrl = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/runs/${runId}`;
      const statusRes = await fetchJson(fetchImpl, statusUrl, { method: "GET", headers }, allSecrets);
      if ((statusRes.ok && statusRes.data?.status === "completed") || statusRes.status === 404) {
        pending.delete(runId);
        completed.push(runId);
      }
    });

    if (pending.size === 0 || nowFn() >= deadline) break;
    const waitMs = Math.min(pollIntervalMs, Math.max(1, deadline - nowFn()));
    await sleepFn(waitMs);
  }

  const timedOut = Array.from(pending);
  if (timedOut.length > 0) {
    notice(
      `Timed out waiting for cancelled Pipeline run(s) [${timedOut.join(", ")}] on PR #${prNum} to complete; continuing preview cleanup.`,
    );
  } else if (completed.length > 0) {
    log(`Confirmed Pipeline run(s) [${completed.join(", ")}] completed before cleaning up PR #${prNum} preview.`);
  }

  return { skipped: false, cancelled, completed, timedOut };
}

async function resolveProjectId({ teamToken, projectSlug, fetchImpl, secrets }) {
  const detailsRes = await fetchJson(
    fetchImpl,
    `${CONVEX_API_ORIGIN}/v1/token_details`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${teamToken}`,
        Accept: "application/json",
      },
    },
    secrets,
  );
  if (!detailsRes.ok) {
    throw new Error(`Convex token_details failed (HTTP ${detailsRes.status}): ${detailsRes.error.message}`);
  }
  const details = detailsRes.data && typeof detailsRes.data === "object" ? detailsRes.data : {};
  const directProjectId = positiveInt(details.projectId);
  const teamId = positiveInt(details.teamId);

  if (directProjectId !== null && teamId === null) {
    return directProjectId;
  }
  if (teamId === null) {
    throw new Error("Convex token_details did not return a valid teamId or projectId.");
  }
  if (!projectSlug) {
    throw new Error(
      "Could not determine Convex projectSlug (set CONVEX_DEPLOY_KEY_PREVIEW or CONVEX_PROJECT_SLUG).",
    );
  }

  const targetSlug = projectSlug.toLowerCase();
  const projects = [];
  let cursor = null;
  for (let page = 0; page < 20; page++) {
    const qs = new URLSearchParams({ limit: "100" });
    if (cursor) qs.set("cursor", cursor);
    const projectsRes = await fetchJson(
      fetchImpl,
      `${CONVEX_API_ORIGIN}/v1/teams/${teamId}/projects?${qs.toString()}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${teamToken}`,
          Accept: "application/json",
        },
      },
      secrets,
    );
    if (!projectsRes.ok) {
      throw new Error(`Convex list projects failed (HTTP ${projectsRes.status}): ${projectsRes.error.message}`);
    }
    const { rows, nextCursor, hasMore } = extractRows(projectsRes.data, "projects");
    projects.push(...rows);
    if (!hasMore || !nextCursor) break;
    cursor = nextCursor;
  }

  const bySlug = projects.find(
    (p) => p && typeof p === "object" && typeof p.slug === "string" && p.slug.toLowerCase() === targetSlug,
  );
  const byName =
    bySlug ??
    projects.find(
      (p) => p && typeof p === "object" && typeof p.name === "string" && p.name.toLowerCase() === targetSlug,
    );
  const resolvedId = positiveInt(byName?.id ?? byName?.projectId);
  if (resolvedId === null) {
    throw new Error(`Convex project "${projectSlug}" was not found in team ${teamId}.`);
  }
  return resolvedId;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex++;
        results[index] = await worker(items[index], index);
      }
    }),
  );
  return results;
}

/**
 * Cleans up one closed PR's Convex preview deployment (or prunes all closed-PR previews when
 * `pruneClosedPrs` is true).
 *
 * - Path A (`teamToken`): Permanently deletes matching preview deployments via Convex Management API.
 * - Path B (`previewDeployKey` only): Authorizes existing preview without creating a new one and pauses it.
 */
export async function cleanupPreviewDeployment({
  teamToken: rawTeamToken,
  previewDeployKey: rawPreviewDeployKey,
  projectSlug: explicitProjectSlug,
  branch,
  prHeadBranch,
  prHeadSha,
  prNumber,
  previewName: explicitPreviewName,
  pruneClosedPrs = false,
  githubToken: rawGithubToken,
  githubRepository,
  currentRunId,
  cancelWaitTimeoutMs = DEFAULT_CANCEL_WAIT_TIMEOUT_MS,
  cancelPollIntervalMs = DEFAULT_CANCEL_POLL_INTERVAL_MS,
  fetchImpl = globalThis.fetch,
  sleepFn = (ms) => new Promise((r) => setTimeout(r, ms)),
  nowFn = () => Date.now(),
  log = console.log,
  notice = (msg) => console.log(`::notice::${msg}`),
} = {}) {
  const teamToken = typeof rawTeamToken === "string" ? rawTeamToken.trim() : "";
  const previewDeployKey = typeof rawPreviewDeployKey === "string" ? rawPreviewDeployKey.trim() : "";
  const githubToken = typeof rawGithubToken === "string" ? rawGithubToken.trim() : "";
  const secrets = [teamToken, previewDeployKey, githubToken].filter(Boolean);

  if (!teamToken && !previewDeployKey) {
    notice(
      "Neither CONVEX_TEAM_TOKEN nor CONVEX_DEPLOY_KEY_PREVIEW is configured; skipping Convex preview cleanup.",
    );
    return { mode: "skipped", reason: "missing_credentials", deleted: [], paused: [], alreadyMissing: [] };
  }

  const parsedKey = previewDeployKey ? parsePreviewDeployKey(previewDeployKey) : null;
  if (previewDeployKey && !parsedKey) {
    throw new Error("Expected CONVEX_DEPLOY_KEY_PREVIEW in preview:<team>:<project>|<secret> format.");
  }

  const projectSlug =
    (typeof explicitProjectSlug === "string" ? explicitProjectSlug.trim() : "") ||
    parsedKey?.projectSlug ||
    "";
  const targetPreviewName =
    (typeof explicitPreviewName === "string" ? explicitPreviewName.trim() : "") ||
    (branch ? computePreviewName(branch, prNumber) : "");

  if (!pruneClosedPrs && githubToken && githubRepository && positiveInt(Number(prNumber)) !== null) {
    await cancelAndWaitForPrRuns({
      githubToken,
      githubRepository,
      prNumber,
      branch: prHeadBranch || branch,
      headSha: prHeadSha,
      currentRunId,
      fetchImpl,
      sleepFn,
      nowFn,
      timeoutMs: cancelWaitTimeoutMs,
      pollIntervalMs: cancelPollIntervalMs,
      log,
      notice,
      secrets,
    });
  }

  if (teamToken) {
    if (!pruneClosedPrs && !targetPreviewName) {
      throw new Error("Missing PREVIEW_NAME or PREVIEW_BRANCH for Convex preview cleanup.");
    }

    const projectId = await resolveProjectId({ teamToken, projectSlug, fetchImpl, secrets });
    const deployments = [];
    let depCursor = null;
    for (let page = 0; page < 20; page++) {
      const qs = new URLSearchParams({ deploymentType: "preview" });
      if (depCursor) qs.set("cursor", depCursor);
      const listRes = await fetchJson(
        fetchImpl,
        `${CONVEX_API_ORIGIN}/v1/projects/${projectId}/list_deployments?${qs.toString()}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${teamToken}`,
            Accept: "application/json",
          },
        },
        secrets,
      );
      if (!listRes.ok) {
        throw new Error(
          `Convex list_deployments failed for project ${projectId} (HTTP ${listRes.status}): ${listRes.error.message}`,
        );
      }
      const { rows, nextCursor, hasMore } = extractRows(listRes.data, "deployments");
      deployments.push(...rows);
      if (!hasMore || !nextCursor) break;
      depCursor = nextCursor;
    }
    const openPrNumbers = pruneClosedPrs
      ? await fetchOpenPrNumbers({ githubToken, githubRepository, fetchImpl, secrets })
      : undefined;

    const matches = findMatchingPreviewDeployments(deployments, {
      projectId,
      ...(pruneClosedPrs ? { openPrNumbers } : { previewName: targetPreviewName }),
    });

    if (matches.length === 0) {
      log(
        pruneClosedPrs
          ? "No closed-PR Convex preview deployments found to delete."
          : `No Convex preview deployment found for "${targetPreviewName}"; nothing to delete.`,
      );
      return { mode: "delete", skipped: true, reason: "not_found", deleted: [], paused: [], alreadyMissing: [] };
    }

    const deleted = [];
    const alreadyMissing = [];
    const failures = [];

    await mapWithConcurrency(matches, DELETE_CONCURRENCY, async (dep) => {
      const delRes = await fetchJson(
        fetchImpl,
        `${CONVEX_API_ORIGIN}/v1/deployments/${encodeURIComponent(dep.name)}/delete`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${teamToken}`,
            Accept: "application/json",
          },
        },
        secrets,
      );
      if (delRes.ok) {
        deleted.push(dep.name);
        log(`Deleted Convex preview deployment ${dep.name} (${dep.identifier}).`);
      } else if (isNotFoundResponse(delRes.status, delRes.error)) {
        alreadyMissing.push(dep.name);
        log(`Convex preview deployment ${dep.name} (${dep.identifier}) was already deleted.`);
      } else {
        failures.push(`${dep.name} (HTTP ${delRes.status}): ${delRes.error.message}`);
      }
    });

    if (failures.length > 0) {
      throw new Error(`Failed deleting Convex preview deployment(s): ${failures.join("; ")}`);
    }

    return { mode: "delete", skipped: false, deleted, paused: [], alreadyMissing };
  }

  // Path B: Zero-new-secret fallback pause via preview deploy key.
  if (pruneClosedPrs) {
    throw new Error(
      "prune_closed_prs requires CONVEX_TEAM_TOKEN (or CONVEX_MANAGEMENT_TOKEN) to list and permanently delete preview deployments.",
    );
  }
  if (!targetPreviewName) {
    throw new Error("Missing PREVIEW_NAME or PREVIEW_BRANCH for Convex preview cleanup.");
  }

  const authRes = await fetchJson(
    fetchImpl,
    `${CONVEX_API_ORIGIN}/api/deployment/authorize_preview`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${previewDeployKey}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        previewName: targetPreviewName,
        projectSelection: {
          kind: "teamAndProjectSlugs",
          teamSlug: parsedKey.teamSlug,
          projectSlug: parsedKey.projectSlug,
        },
      }),
    },
    secrets,
  );

  if (!authRes.ok) {
    if (isNotFoundResponse(authRes.status, authRes.error)) {
      log(`No Convex preview deployment found for "${targetPreviewName}"; nothing to pause.`);
      return { mode: "pause", skipped: true, reason: "not_found", deleted: [], paused: [], alreadyMissing: [] };
    }
    throw new Error(
      `Convex authorize_preview failed for "${targetPreviewName}" (HTTP ${authRes.status}): ${authRes.error.message}`,
    );
  }

  const authData = authRes.data && typeof authRes.data === "object" ? authRes.data : {};
  if (authData.deploymentType !== undefined && authData.deploymentType !== "preview") {
    throw new Error(`Refusing to pause non-preview Convex deployment type "${String(authData.deploymentType)}".`);
  }
  const cloudOrigin = validateConvexCloudOrigin(authData.url);
  if (!cloudOrigin) {
    throw new Error("Convex authorize_preview returned an invalid deployment URL.");
  }
  const adminKey = typeof authData.adminKey === "string" ? authData.adminKey.trim() : "";
  if (!adminKey) {
    throw new Error("Convex authorize_preview did not return an admin key.");
  }
  secrets.push(adminKey);

  const deploymentName = validateDeploymentName(authData.deploymentName) ?? targetPreviewName;
  const pauseRes = await fetchJson(
    fetchImpl,
    `${cloudOrigin}/api/v1/pause_deployment`,
    {
      method: "POST",
      headers: {
        Authorization: `Convex ${adminKey}`,
      },
    },
    secrets,
  );

  if (!pauseRes.ok) {
    if (isNotFoundResponse(pauseRes.status, pauseRes.error)) {
      log(`Convex preview deployment ${deploymentName} (${targetPreviewName}) no longer exists.`);
      return {
        mode: "pause",
        skipped: false,
        deleted: [],
        paused: [],
        alreadyMissing: [deploymentName],
      };
    }
    throw new Error(
      `Convex pause_deployment failed for ${deploymentName} (HTTP ${pauseRes.status}): ${pauseRes.error.message}`,
    );
  }

  log(`Paused Convex preview deployment ${deploymentName} (${targetPreviewName}).`);
  notice(
    "Paused Convex preview deployment using CONVEX_DEPLOY_KEY_PREVIEW fallback. Add a CONVEX_TEAM_TOKEN repository secret to upgrade cleanup from pause to permanent deletion and prevent DeploymentQuotaReached (300).",
  );
  return { mode: "pause", skipped: false, deleted: [], paused: [deploymentName], alreadyMissing: [] };
}

async function main() {
  const pruneClosedPrs = /^(1|true|yes)$/i.test(process.env.PRUNE_CLOSED_PRS ?? "");
  await cleanupPreviewDeployment({
    teamToken: process.env.CONVEX_TEAM_TOKEN || process.env.CONVEX_MANAGEMENT_TOKEN,
    previewDeployKey: process.env.CONVEX_DEPLOY_KEY_PREVIEW || process.env.CONVEX_DEPLOY_KEY,
    projectSlug: process.env.CONVEX_PROJECT_SLUG,
    branch: process.env.PREVIEW_BRANCH || process.env.GITHUB_HEAD_REF,
    prHeadBranch: process.env.PR_HEAD_BRANCH || process.env.PREVIEW_BRANCH || process.env.GITHUB_HEAD_REF,
    prHeadSha: process.env.PR_HEAD_SHA,
    prNumber: process.env.PR_NUMBER,
    previewName: process.env.PREVIEW_NAME,
    pruneClosedPrs,
    githubToken: process.env.GITHUB_TOKEN,
    githubRepository: process.env.GITHUB_REPOSITORY,
    currentRunId: process.env.GITHUB_RUN_ID,
  });
}

const isEntrypoint =
  Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isEntrypoint) {
  main().catch((err) => {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

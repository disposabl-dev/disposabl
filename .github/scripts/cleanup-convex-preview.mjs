import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CONVEX_API_ORIGIN = "https://api.convex.dev";
const GITHUB_API_ORIGIN = "https://api.github.com";
const PREVIEW_KEY_RE =
  /^preview:([a-zA-Z0-9][a-zA-Z0-9._-]*):([a-zA-Z0-9][a-zA-Z0-9._-]*)\|([^\s|]+)$/;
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
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MIN_PLAUSIBLE_EPOCH_MS = Date.UTC(2000, 0, 1);
const MAX_PLAUSIBLE_EPOCH_MS = Date.UTC(2200, 0, 1);
const MIN_PLAUSIBLE_EPOCH_SEC = MIN_PLAUSIBLE_EPOCH_MS / 1000;
const MAX_PLAUSIBLE_EPOCH_SEC = MAX_PLAUSIBLE_EPOCH_MS / 1000;
const NON_NEGATIVE_DECIMAL_RE = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const ISO_TIMESTAMP_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i;
const str = (v) => (typeof v === "string" ? v.trim() : "");
const positiveInt = (v) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
const convexHeaders = (token, extra = {}) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/json",
  ...extra,
});
const githubHeaders = (token) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "disposabl-cleanup-convex-preview",
});

export function computePreviewName(branch, prNumber) {
  const base =
    String(branch ?? "")
      .replace(/[A-Z]/g, (c) => c.toLowerCase())
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "preview";
  const pr = prNumber != null ? String(prNumber).trim() : "";
  return pr ? `${base}-${pr}` : base;
}

export function parsePreviewDeployKey(deployKey) {
  const m = typeof deployKey === "string" ? PREVIEW_KEY_RE.exec(deployKey.trim()) : null;
  if (!m || m[1] === "." || m[1] === ".." || m[2] === "." || m[2] === "..") return null;
  return { teamSlug: m[1], projectSlug: m[2] };
}

export function validateConvexCloudOrigin(rawUrl) {
  const trimmed = str(rawUrl);
  if (!trimmed) return null;
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (
    u.protocol !== "https:" ||
    u.username ||
    u.password ||
    u.port ||
    u.search ||
    u.hash ||
    (u.pathname !== "/" && u.pathname !== "")
  )
    return null;
  const host = u.hostname.toLowerCase();
  return CONVEX_CLOUD_HOST_RE.test(host) ? `https://${host}` : null;
}

export const validateDeploymentName = (name) => {
  const t = str(name);
  return t && DEPLOYMENT_NAME_RE.test(t) ? t : null;
};
export function extractPreviewIdentifier(deployment) {
  if (!deployment || typeof deployment !== "object") return null;
  const raw = deployment.previewIdentifier;
  if (str(raw)) return raw.trim();
  if (raw && typeof raw === "object")
    for (const k of ["identifier", "name", "branch"]) if (str(raw[k])) return raw[k].trim();
  return str(deployment.reference) ? deployment.reference.trim().replace(/^preview\//i, "") : null;
}
export const extractPrNumberFromPreviewName = (previewName) => {
  const m = typeof previewName === "string" ? PR_SUFFIX_RE.exec(previewName.trim()) : null;
  return m ? positiveInt(Number(m[1])) : null;
};

export function parseMaxAgeDays(value) {
  if (value === undefined || value === null) return null;
  let parsed;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (!NON_NEGATIVE_DECIMAL_RE.test(trimmed))
      throw new Error(
        `Invalid MAX_PREVIEW_AGE_DAYS value "${trimmed}": expected a non-negative number.`,
      );
    parsed = Number(trimmed);
  } else if (typeof value === "number") {
    parsed = value;
  } else {
    throw new Error("Invalid maxAgeDays value: expected a non-negative finite number.");
  }
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isFinite(parsed * MS_PER_DAY))
    throw new Error(
      `Invalid maxAgeDays value "${String(value)}": expected a non-negative finite number.`,
    );
  return parsed === 0 ? null : parsed;
}

function normalizeNumericTimestampMs(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  if (n >= MIN_PLAUSIBLE_EPOCH_SEC && n <= MAX_PLAUSIBLE_EPOCH_SEC) return Math.round(n * 1000);
  if (n >= MIN_PLAUSIBLE_EPOCH_MS && n <= MAX_PLAUSIBLE_EPOCH_MS) return n;
  return null;
}

export function extractDeploymentCreatedAtMs(deployment) {
  if (!deployment || typeof deployment !== "object") return null;
  const raw =
    deployment.createTime !== undefined && deployment.createTime !== null
      ? deployment.createTime
      : deployment.createdAt;
  if (typeof raw === "number") return normalizeNumericTimestampMs(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (NON_NEGATIVE_DECIMAL_RE.test(trimmed)) return normalizeNumericTimestampMs(Number(trimmed));
    if (ISO_TIMESTAMP_RE.test(trimmed)) {
      const parsed = Date.parse(trimmed);
      return Number.isFinite(parsed) &&
        parsed >= MIN_PLAUSIBLE_EPOCH_MS &&
        parsed <= MAX_PLAUSIBLE_EPOCH_MS
        ? parsed
        : null;
    }
  }
  return null;
}

export function findMatchingPreviewDeployments(
  deployments,
  { previewName, openPrNumbers, projectId, maxAgeDays, nowMs = Date.now() } = {},
) {
  if (!Array.isArray(deployments)) return [];
  const parsedMaxAgeDays = parseMaxAgeDays(maxAgeDays);
  const maxAgeMs = parsedMaxAgeDays !== null ? parsedMaxAgeDays * MS_PER_DAY : null;
  if (
    maxAgeMs !== null &&
    (typeof nowMs !== "number" || !Number.isFinite(nowMs) || nowMs < MIN_PLAUSIBLE_EPOCH_MS)
  )
    throw new Error("Invalid current timestamp for maxAgeDays comparison.");
  const openSet =
    openPrNumbers instanceof Set
      ? openPrNumbers
      : Array.isArray(openPrNumbers)
        ? new Set(openPrNumbers.map(Number).filter((n) => positiveInt(n) !== null))
        : null;
  const target = str(previewName).toLowerCase();
  const isSweep = Boolean(openSet || maxAgeMs !== null);
  if (!isSweep && !target) return [];

  const matched = [];
  for (const dep of deployments) {
    if (!dep || typeof dep !== "object" || dep.deploymentType !== "preview") continue;
    if (dep.kind !== undefined && dep.kind !== "cloud") continue;
    if (projectId !== undefined && dep.projectId !== undefined && dep.projectId !== projectId)
      continue;
    const name = validateDeploymentName(dep.name);
    const identifier = name ? extractPreviewIdentifier(dep) : null;
    if (!name || !identifier) continue;
    if (isSweep) {
      const matchReasons = [];
      if (openSet) {
        const prNum = extractPrNumberFromPreviewName(identifier);
        if (prNum !== null && !openSet.has(prNum)) matchReasons.push(`closed PR #${prNum}`);
      }
      if (maxAgeMs !== null) {
        const createdAtMs = extractDeploymentCreatedAtMs(dep);
        if (createdAtMs !== null && nowMs - createdAtMs > maxAgeMs) {
          const ageDays = ((nowMs - createdAtMs) / MS_PER_DAY).toFixed(1);
          matchReasons.push(`older than ${parsedMaxAgeDays}d (${ageDays}d)`);
        }
      }
      if (matchReasons.length) matched.push({ ...dep, name, identifier, matchReasons });
    } else if (identifier.toLowerCase() === target) {
      matched.push({ ...dep, name, identifier });
    }
  }
  return matched;
}

function redactSecrets(text, secrets) {
  let clean = String(text ?? "");
  for (const s of secrets) if (s && clean.includes(s)) clean = clean.split(s).join("[REDACTED]");
  return clean;
}

function parseErrorPayload(rawText, status, secrets) {
  const trimmed = String(rawText ?? "").trim();
  if (!trimmed) return { code: "", message: `HTTP ${status}` };
  // Redact before slicing so a secret spanning the 240-char cutoff can never leak its prefix.
  const redactedRaw = redactSecrets(trimmed, secrets);
  try {
    const p = JSON.parse(trimmed);
    const msg = str(p?.message) || str(p?.error);
    return {
      code: str(p?.code) ? redactSecrets(p.code.trim(), secrets) : "",
      message: msg ? redactSecrets(msg, secrets) : redactedRaw.slice(0, 240),
    };
  } catch {
    return { code: "", message: redactedRaw.slice(0, 240) };
  }
}

const isNotFoundResponse = (status, err) =>
  status === 404 ||
  (status === 400 && (NOT_FOUND_ERROR_RE.test(err.code) || NOT_FOUND_ERROR_RE.test(err.message)));

function extractRows(data, key) {
  if (Array.isArray(data)) return { rows: data, nextCursor: null, hasMore: false };
  if (data && typeof data === "object") {
    const rows = Array.isArray(data.items) ? data.items : Array.isArray(data[key]) ? data[key] : [];
    const nextCursor =
      typeof data.pagination?.nextCursor === "string"
        ? data.pagination.nextCursor
        : typeof data.cursor === "string"
          ? data.cursor
          : null;
    return { rows, nextCursor, hasMore: Boolean(data.pagination?.hasMore || nextCursor) };
  }
  return { rows: [], nextCursor: null, hasMore: false };
}

async function fetchJson(fetchImpl, url, init, secrets) {
  const res = await fetchImpl(url, {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const text = await res.text().catch(() => "");
  if (!res.ok)
    return {
      ok: false,
      status: res.status,
      error: parseErrorPayload(text, res.status, secrets),
      headers: res.headers,
    };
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

async function fetchAllPages({ fetchImpl, buildUrl, headers, key, label, secrets, maxPages = 20 }) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < maxPages; page++) {
    const res = await fetchJson(fetchImpl, buildUrl(cursor), { method: "GET", headers }, secrets);
    if (!res.ok) throw new Error(`${label} (HTTP ${res.status}): ${res.error.message}`);
    const { rows, nextCursor, hasMore } = extractRows(res.data, key);
    items.push(...rows);
    if (!hasMore || !nextCursor) break;
    cursor = nextCursor;
  }
  return items;
}

async function mapWithConcurrency(items, concurrency, worker) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await worker(items[i], i);
      }
    }),
  );
  return results;
}

async function fetchOpenPrNumbers({ githubToken, githubRepository, fetchImpl, secrets }) {
  const repo = str(githubRepository);
  if (!GITHUB_REPO_RE.test(repo))
    throw new Error("GITHUB_REPOSITORY (owner/repo) is required when prune_closed_prs is enabled.");
  const token = str(githubToken);
  if (!token) throw new Error("GITHUB_TOKEN is required when prune_closed_prs is enabled.");
  const [owner, name] = repo.split("/");
  const openPrNumbers = new Set();
  const headers = githubHeaders(token);

  for (let page = 1; page <= MAX_GITHUB_PR_PAGES; page++) {
    const url = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls?state=open&per_page=100&page=${page}`;
    const res = await fetchJson(fetchImpl, url, { method: "GET", headers }, secrets);
    if (!res.ok)
      throw new Error(
        `GitHub API failed listing open PRs (HTTP ${res.status}): ${res.error.message}`,
      );
    if (!Array.isArray(res.data))
      throw new Error("GitHub API returned an unexpected payload while listing open PRs.");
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

function matchesPipelineRunForPr(run, { prNum, headSha, workflowPath, currentRunId }) {
  if (!run || typeof run !== "object" || run.status === "completed") return false;
  const runId = positiveInt(run.id);
  if (runId === null || (currentRunId !== null && runId === currentRunId)) return false;
  const path = str(run.path);
  if (!(path ? path === workflowPath : str(run.name).toLowerCase() === "pipeline")) return false;
  const hasPrs = Array.isArray(run.pull_requests) && run.pull_requests.length > 0;
  return hasPrs
    ? run.pull_requests.some((pr) => positiveInt(Number(pr?.number)) === prNum)
    : Boolean(headSha) && str(run.head_sha).toLowerCase() === headSha;
}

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
  const token = str(rawGithubToken);
  const repo = str(githubRepository);
  const prNum = positiveInt(Number(rawPrNumber));
  if (!token || !GITHUB_REPO_RE.test(repo) || prNum === null)
    return { skipped: true, cancelled: [], completed: [], timedOut: [] };

  const allSecrets = secrets.includes(token) ? secrets : [...secrets, token];
  const [owner, name] = repo.split("/");
  const repoBase = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
  const headers = githubHeaders(token);
  const qs = new URLSearchParams({ event: "pull_request", per_page: "50" });
  if (str(branch)) qs.set("branch", str(branch));

  const listRes = await fetchJson(
    fetchImpl,
    `${repoBase}/actions/runs?${qs}`,
    { method: "GET", headers },
    allSecrets,
  );
  if (!listRes.ok) {
    notice(
      `Could not list active Pipeline runs for PR #${prNum} (HTTP ${listRes.status}: ${listRes.error.message}); continuing preview cleanup.`,
    );
    return { skipped: false, cancelled: [], completed: [], timedOut: [] };
  }
  const headSha = str(rawHeadSha).toLowerCase();
  const currentRunId = positiveInt(Number(rawCurrentRunId));
  const activeIds = (Array.isArray(listRes.data?.workflow_runs) ? listRes.data.workflow_runs : [])
    .filter((r) => matchesPipelineRunForPr(r, { prNum, headSha, workflowPath, currentRunId }))
    .map((r) => r.id);
  if (!activeIds.length) return { skipped: false, cancelled: [], completed: [], timedOut: [] };

  const cancelled = [];
  const pending = new Set();
  await mapWithConcurrency(activeIds, DELETE_CONCURRENCY, async (runId) => {
    const res = await fetchJson(
      fetchImpl,
      `${repoBase}/actions/runs/${runId}/cancel`,
      { method: "POST", headers },
      allSecrets,
    );
    if (res.ok) {
      cancelled.push(runId);
      pending.add(runId);
      log(`Requested cancellation of active Pipeline run ${runId} for PR #${prNum}.`);
    } else if (res.status === 409) pending.add(runId);
    else if (res.status !== 404) {
      notice(
        `Could not cancel Pipeline run ${runId} for PR #${prNum} (HTTP ${res.status}: ${res.error.message}).`,
      );
      pending.add(runId);
    }
  });

  const completed = [];
  const deadline = nowFn() + Math.max(0, timeoutMs);
  while (pending.size > 0) {
    await mapWithConcurrency([...pending], DELETE_CONCURRENCY, async (runId) => {
      const res = await fetchJson(
        fetchImpl,
        `${repoBase}/actions/runs/${runId}`,
        { method: "GET", headers },
        allSecrets,
      );
      if ((res.ok && res.data?.status === "completed") || res.status === 404) {
        pending.delete(runId);
        completed.push(runId);
      }
    });
    if (pending.size === 0 || nowFn() >= deadline) break;
    await sleepFn(Math.min(pollIntervalMs, Math.max(1, deadline - nowFn())));
  }

  const timedOut = [...pending];
  if (timedOut.length)
    notice(
      `Timed out waiting for cancelled Pipeline run(s) [${timedOut.join(", ")}] on PR #${prNum} to complete; continuing preview cleanup.`,
    );
  else if (completed.length)
    log(
      `Confirmed Pipeline run(s) [${completed.join(", ")}] completed before cleaning up PR #${prNum} preview.`,
    );
  return { skipped: false, cancelled, completed, timedOut };
}

async function resolveProjectId({ teamToken, projectSlug, fetchImpl, secrets }) {
  const headers = convexHeaders(teamToken);
  const detailsRes = await fetchJson(
    fetchImpl,
    `${CONVEX_API_ORIGIN}/v1/token_details`,
    { method: "GET", headers },
    secrets,
  );
  if (!detailsRes.ok)
    throw new Error(
      `Convex token_details failed (HTTP ${detailsRes.status}): ${detailsRes.error.message}`,
    );
  const details = detailsRes.data && typeof detailsRes.data === "object" ? detailsRes.data : {};
  const directProjectId = positiveInt(details.projectId);
  const teamId = positiveInt(details.teamId);
  if (directProjectId !== null && teamId === null) return directProjectId;
  if (teamId === null)
    throw new Error("Convex token_details did not return a valid teamId or projectId.");
  if (!projectSlug)
    throw new Error(
      "Could not determine Convex projectSlug (set CONVEX_DEPLOY_KEY_PREVIEW or CONVEX_PROJECT_SLUG).",
    );

  const projects = await fetchAllPages({
    fetchImpl,
    headers,
    key: "projects",
    label: "Convex list projects failed",
    secrets,
    buildUrl: (cursor) => {
      const qs = new URLSearchParams({ limit: "100" });
      if (cursor) qs.set("cursor", cursor);
      return `${CONVEX_API_ORIGIN}/v1/teams/${teamId}/projects?${qs}`;
    },
  });
  const target = projectSlug.toLowerCase();
  const match =
    projects.find((p) => str(p?.slug).toLowerCase() === target) ??
    projects.find((p) => str(p?.name).toLowerCase() === target);
  const resolvedId = positiveInt(match?.id ?? match?.projectId);
  if (resolvedId === null)
    throw new Error(`Convex project "${projectSlug}" was not found in team ${teamId}.`);
  return resolvedId;
}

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
  maxAgeDays,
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
  const parsedMaxAgeDays = parseMaxAgeDays(maxAgeDays);
  const isSweep = pruneClosedPrs || parsedMaxAgeDays !== null;
  const teamToken = str(rawTeamToken);
  const previewDeployKey = str(rawPreviewDeployKey);
  const githubToken = str(rawGithubToken);
  const secrets = [teamToken, previewDeployKey, githubToken].filter(Boolean);
  if (!teamToken && !previewDeployKey) {
    notice(
      "Neither CONVEX_TEAM_TOKEN nor CONVEX_DEPLOY_KEY_PREVIEW is configured; skipping Convex preview cleanup.",
    );
    return {
      mode: "skipped",
      reason: "missing_credentials",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    };
  }

  const parsedKey = previewDeployKey ? parsePreviewDeployKey(previewDeployKey) : null;
  if (previewDeployKey && !parsedKey)
    throw new Error(
      "Expected CONVEX_DEPLOY_KEY_PREVIEW in preview:<team>:<project>|<secret> format.",
    );
  const projectSlug = str(explicitProjectSlug) || parsedKey?.projectSlug || "";
  const targetPreviewName =
    str(explicitPreviewName) || (branch ? computePreviewName(branch, prNumber) : "");

  if (
    !isSweep &&
    githubToken &&
    githubRepository &&
    positiveInt(Number(prNumber)) !== null
  ) {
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
    if (!isSweep && !targetPreviewName)
      throw new Error("Missing PREVIEW_NAME or PREVIEW_BRANCH for Convex preview cleanup.");
    const projectId = await resolveProjectId({ teamToken, projectSlug, fetchImpl, secrets });
    const headers = convexHeaders(teamToken);
    const deployments = await fetchAllPages({
      fetchImpl,
      headers,
      key: "deployments",
      label: `Convex list_deployments failed for project ${projectId}`,
      secrets,
      buildUrl: (cursor) => {
        const qs = new URLSearchParams({ deploymentType: "preview" });
        if (cursor) qs.set("cursor", cursor);
        return `${CONVEX_API_ORIGIN}/v1/projects/${projectId}/list_deployments?${qs}`;
      },
    });
    const openPrNumbers = pruneClosedPrs
      ? await fetchOpenPrNumbers({ githubToken, githubRepository, fetchImpl, secrets })
      : undefined;
    const matches = findMatchingPreviewDeployments(deployments, {
      projectId,
      nowMs: nowFn(),
      ...(isSweep
        ? { openPrNumbers, maxAgeDays: parsedMaxAgeDays }
        : { previewName: targetPreviewName }),
    });
    if (!matches.length) {
      log(
        pruneClosedPrs && parsedMaxAgeDays !== null
          ? `No closed-PR or expired (>${parsedMaxAgeDays}d) Convex preview deployments found to delete.`
          : pruneClosedPrs
            ? "No closed-PR Convex preview deployments found to delete."
            : parsedMaxAgeDays !== null
              ? `No Convex preview deployments older than ${parsedMaxAgeDays}d found to delete.`
              : `No Convex preview deployment found for "${targetPreviewName}"; nothing to delete.`,
      );
      return {
        mode: "delete",
        skipped: true,
        reason: "not_found",
        deleted: [],
        paused: [],
        alreadyMissing: [],
      };
    }
    const deleted = [];
    const alreadyMissing = [];
    const failures = [];
    await mapWithConcurrency(matches, DELETE_CONCURRENCY, async (dep) => {
      const reasonSuffix =
        isSweep && dep.matchReasons?.length ? `; ${dep.matchReasons.join(", ")}` : "";
      const res = await fetchJson(
        fetchImpl,
        `${CONVEX_API_ORIGIN}/v1/deployments/${encodeURIComponent(dep.name)}/delete`,
        { method: "POST", headers },
        secrets,
      );
      if (res.ok) {
        deleted.push(dep.name);
        log(`Deleted Convex preview deployment ${dep.name} (${dep.identifier}${reasonSuffix}).`);
      } else if (isNotFoundResponse(res.status, res.error)) {
        alreadyMissing.push(dep.name);
        log(
          `Convex preview deployment ${dep.name} (${dep.identifier}${reasonSuffix}) was already deleted.`,
        );
      } else failures.push(`${dep.name} (HTTP ${res.status}): ${res.error.message}`);
    });
    if (failures.length)
      throw new Error(`Failed deleting Convex preview deployment(s): ${failures.join("; ")}`);
    return { mode: "delete", skipped: false, deleted, paused: [], alreadyMissing };
  }

  if (isSweep) {
    const modeLabel =
      pruneClosedPrs && parsedMaxAgeDays !== null
        ? "prune_closed_prs / max_age_days sweep"
        : pruneClosedPrs
          ? "prune_closed_prs"
          : "max_age_days expiry sweep";
    throw new Error(
      `${modeLabel} requires CONVEX_TEAM_TOKEN (or CONVEX_MANAGEMENT_TOKEN) to list and permanently delete preview deployments.`,
    );
  }
  if (!targetPreviewName)
    throw new Error("Missing PREVIEW_NAME or PREVIEW_BRANCH for Convex preview cleanup.");

  const authRes = await fetchJson(
    fetchImpl,
    `${CONVEX_API_ORIGIN}/api/deployment/authorize_preview`,
    {
      method: "POST",
      headers: convexHeaders(previewDeployKey, { "Content-Type": "application/json" }),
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
      return {
        mode: "pause",
        skipped: true,
        reason: "not_found",
        deleted: [],
        paused: [],
        alreadyMissing: [],
      };
    }
    throw new Error(
      `Convex authorize_preview failed for "${targetPreviewName}" (HTTP ${authRes.status}): ${authRes.error.message}`,
    );
  }
  const authData = authRes.data && typeof authRes.data === "object" ? authRes.data : {};
  if (authData.deploymentType !== undefined && authData.deploymentType !== "preview")
    throw new Error(
      `Refusing to pause non-preview Convex deployment type "${String(authData.deploymentType)}".`,
    );
  const cloudOrigin = validateConvexCloudOrigin(authData.url);
  const adminKey = str(authData.adminKey);
  if (!cloudOrigin) throw new Error("Convex authorize_preview returned an invalid deployment URL.");
  if (!adminKey) throw new Error("Convex authorize_preview did not return an admin key.");
  secrets.push(adminKey);
  const deploymentName = validateDeploymentName(authData.deploymentName) ?? targetPreviewName;
  const pauseRes = await fetchJson(
    fetchImpl,
    `${cloudOrigin}/api/v1/pause_deployment`,
    { method: "POST", headers: { Authorization: `Convex ${adminKey}` } },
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
  return {
    mode: "pause",
    skipped: false,
    deleted: [],
    paused: [deploymentName],
    alreadyMissing: [],
  };
}

const isEntrypoint =
  Boolean(process.argv[1]) && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isEntrypoint) {
  const e = process.env;
  cleanupPreviewDeployment({
    teamToken: e.CONVEX_TEAM_TOKEN || e.CONVEX_MANAGEMENT_TOKEN,
    previewDeployKey: e.CONVEX_DEPLOY_KEY_PREVIEW || e.CONVEX_DEPLOY_KEY,
    projectSlug: e.CONVEX_PROJECT_SLUG,
    branch: e.PREVIEW_BRANCH || e.GITHUB_HEAD_REF,
    prHeadBranch: e.PR_HEAD_BRANCH || e.PREVIEW_BRANCH || e.GITHUB_HEAD_REF,
    prHeadSha: e.PR_HEAD_SHA,
    prNumber: e.PR_NUMBER,
    previewName: e.PREVIEW_NAME,
    pruneClosedPrs: /^(1|true|yes)$/i.test(e.PRUNE_CLOSED_PRS ?? ""),
    maxAgeDays: e.MAX_PREVIEW_AGE_DAYS,
    githubToken: e.GITHUB_TOKEN,
    githubRepository: e.GITHUB_REPOSITORY,
    currentRunId: e.GITHUB_RUN_ID,
  }).catch((err) => {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

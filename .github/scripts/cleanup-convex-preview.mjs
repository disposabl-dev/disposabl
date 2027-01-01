import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const CONVEX_API_ORIGIN = "https://api.convex.dev";
export const DEFAULT_MAX_PREVIEW_AGE_DAYS = 7;
const GITHUB_API_ORIGIN = "https://api.github.com";
const PREVIEW_KEY_RE =
  /^preview:([a-zA-Z0-9][a-zA-Z0-9._-]*):([a-zA-Z0-9][a-zA-Z0-9._-]*)\|([^\s|]+)$/;
const DEPLOYMENT_NAME_RE = /^[a-z0-9][a-z0-9-]{0,127}$/i;
const CONVEX_CLOUD_HOST_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.cloud$/i;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const PR_SUFFIX_RE = /-([1-9]\d*)$/;
const NOT_FOUND_ERROR_RE = /not[\s_-]*found|does\s+not\s+exist|already\s+deleted|no\s+preview/i;
const NON_NEGATIVE_DECIMAL_RE = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|([+-])(\d{2}):(\d{2}))$/i;

const MS_PER_DAY = 86_400_000;
const MIN_PLAUSIBLE_EPOCH_MS = Date.UTC(2000, 0, 1);
const MAX_PLAUSIBLE_EPOCH_MS = Date.UTC(2200, 0, 1);
const MIN_PLAUSIBLE_EPOCH_SEC = MIN_PLAUSIBLE_EPOCH_MS / 1000;
const MAX_PLAUSIBLE_EPOCH_SEC = MAX_PLAUSIBLE_EPOCH_MS / 1000;
const REQUEST_TIMEOUT_MS = 30_000;
const DELETE_CONCURRENCY = 4;
const MAX_GITHUB_PR_PAGES = 50;
const MAX_ACTIVE_RUN_PAGES = 10;
const ACTIVE_RUN_STATUSES = ["in_progress", "queued", "waiting", "pending", "requested"];
const DEFAULT_CANCEL_WAIT_TIMEOUT_MS = 90_000;
const DEFAULT_CANCEL_POLL_INTERVAL_MS = 3_000;
const PIPELINE_WORKFLOW_PATH = ".github/workflows/pipeline.yml";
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

function normalizeNumericTimestampMs(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  if (n >= MIN_PLAUSIBLE_EPOCH_SEC && n <= MAX_PLAUSIBLE_EPOCH_SEC) return Math.round(n * 1000);
  if (n >= MIN_PLAUSIBLE_EPOCH_MS && n <= MAX_PLAUSIBLE_EPOCH_MS) return Math.round(n);
  return null;
}

function parseStrictIsoTimestampMs(trimmed) {
  const m = ISO_TIMESTAMP_RE.exec(trimmed);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
    return null;
  if (m[7]) {
    const tzHour = Number(m[8]);
    const tzMin = Number(m[9]);
    if (tzHour > 23 || tzMin > 59) return null;
  }
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  )
    return null;
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) &&
    parsed >= MIN_PLAUSIBLE_EPOCH_MS &&
    parsed <= MAX_PLAUSIBLE_EPOCH_MS
    ? parsed
    : null;
}

export function parseDeploymentTimestampMs(raw) {
  if (typeof raw === "number") return normalizeNumericTimestampMs(raw);
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (NON_NEGATIVE_DECIMAL_RE.test(trimmed)) return normalizeNumericTimestampMs(Number(trimmed));
    return parseStrictIsoTimestampMs(trimmed);
  }
  return null;
}

export function extractDeploymentCreatedAtMs(deployment) {
  if (!deployment || typeof deployment !== "object") return null;
  const raw =
    deployment.createTime !== undefined && deployment.createTime !== null
      ? deployment.createTime
      : deployment.createdAt;
  return parseDeploymentTimestampMs(raw);
}

export function parseMaxAgeDays(raw, { defaultDays = null } = {}) {
  if (raw === undefined || raw === null) return defaultDays;
  let parsed;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return defaultDays;
    if (!NON_NEGATIVE_DECIMAL_RE.test(trimmed))
      throw new Error(
        `Invalid MAX_PREVIEW_AGE_DAYS "${raw}": expected a non-negative finite number of days.`,
      );
    parsed = Number(trimmed);
  } else if (typeof raw === "number") {
    parsed = raw;
  } else {
    throw new Error(
      `Invalid MAX_PREVIEW_AGE_DAYS "${String(raw)}": expected a non-negative finite number of days.`,
    );
  }
  if (!Number.isFinite(parsed) || parsed < 0 || !Number.isFinite(parsed * MS_PER_DAY))
    throw new Error(
      `Invalid MAX_PREVIEW_AGE_DAYS "${String(raw)}": expected a non-negative finite number of days.`,
    );
  return parsed === 0 ? null : parsed;
}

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

export function isPreviewProtectedByActiveRuns(identifier, activeRuns) {
  if (!activeRuns || typeof activeRuns !== "object") return false;
  if (activeRuns.hasUnidentifiedActiveRun) return true;
  const trimmed = str(identifier);
  if (!trimmed) return false;
  const idLower = trimmed.toLowerCase();
  const prNum = extractPrNumberFromPreviewName(trimmed);
  if (prNum !== null && activeRuns.activePrNumbers?.has(prNum)) return true;
  const baseBranch = prNum !== null ? idLower.slice(0, -(`-${prNum}`.length)) : idLower;
  return Boolean(
    activeRuns.activeBranchPrefixes?.has(idLower) ||
      (baseBranch && activeRuns.activeBranchPrefixes?.has(baseBranch)),
  );
}

export function findMatchingPreviewDeployments(
  deployments,
  {
    previewName,
    closedPrPreviewNames,
    projectId,
    maxAgeDays,
    nowMs = Date.now(),
    activeRuns,
  } = {},
) {
  if (!Array.isArray(deployments)) return [];
  const closedPreviewSet =
    closedPrPreviewNames instanceof Set
      ? new Set([...closedPrPreviewNames].map((n) => str(n).toLowerCase()).filter(Boolean))
      : Array.isArray(closedPrPreviewNames)
        ? new Set(closedPrPreviewNames.map((n) => str(n).toLowerCase()).filter(Boolean))
        : null;
  const resolvedMaxAgeDays = parseMaxAgeDays(maxAgeDays);
  const maxAgeMs = resolvedMaxAgeDays !== null ? resolvedMaxAgeDays * MS_PER_DAY : null;
  if (
    maxAgeMs !== null &&
    (typeof nowMs !== "number" || !Number.isFinite(nowMs) || nowMs < MIN_PLAUSIBLE_EPOCH_MS)
  )
    throw new Error("Invalid current timestamp for maxAgeDays comparison.");
  const target = str(previewName).toLowerCase();
  const isSweep = Boolean(closedPreviewSet) || maxAgeMs !== null;
  if (!isSweep && !target) return [];

  const matched = [];
  for (const dep of deployments) {
    if (!dep || typeof dep !== "object" || dep.deploymentType !== "preview") continue;
    if (dep.kind !== undefined && dep.kind !== "cloud") continue;
    if (projectId !== undefined && dep.projectId !== undefined && dep.projectId !== projectId)
      continue;
    const name = validateDeploymentName(dep.name);
    if (!name) continue;
    const identifier = extractPreviewIdentifier(dep);
    if (isSweep) {
      const matchReasons = [];
      if (closedPreviewSet && identifier && closedPreviewSet.has(identifier.toLowerCase())) {
        const prNum = extractPrNumberFromPreviewName(identifier);
        matchReasons.push(prNum !== null ? `closed PR #${prNum}` : "closed PR");
      }
      if (maxAgeMs !== null) {
        const createdAtMs = extractDeploymentCreatedAtMs(dep);
        if (createdAtMs !== null && nowMs - createdAtMs > maxAgeMs) {
          const ageDays = ((nowMs - createdAtMs) / MS_PER_DAY).toFixed(1);
          matchReasons.push(`older than ${resolvedMaxAgeDays}d (${ageDays}d)`);
        }
      }
      if (matchReasons.length && !isPreviewProtectedByActiveRuns(identifier, activeRuns)) {
        matched.push({
          ...dep,
          name,
          identifier: identifier ?? name,
          matchReasons,
        });
      }
    } else if (identifier && identifier.toLowerCase() === target) {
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

async function fetchAllPages({ fetchImpl, buildUrl, headers, key, label, secrets, maxPages = 50 }) {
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

export async function fetchClosedPrPreviewNames({
  deployments,
  projectId,
  openPrNumbers,
  githubToken,
  githubRepository,
  fetchImpl = globalThis.fetch,
  secrets = [],
} = {}) {
  const repo = str(githubRepository);
  if (!GITHUB_REPO_RE.test(repo))
    throw new Error("GITHUB_REPOSITORY (owner/repo) is required when prune_closed_prs is enabled.");
  const token = str(githubToken);
  if (!token) throw new Error("GITHUB_TOKEN is required when prune_closed_prs is enabled.");

  const candidatePrNumbers = new Set();
  for (const dep of Array.isArray(deployments) ? deployments : []) {
    if (!dep || typeof dep !== "object" || dep.deploymentType !== "preview") continue;
    if (dep.kind !== undefined && dep.kind !== "cloud") continue;
    if (projectId !== undefined && dep.projectId !== undefined && dep.projectId !== projectId)
      continue;
    if (!validateDeploymentName(dep.name)) continue;
    const identifier = extractPreviewIdentifier(dep);
    const prNum = identifier ? extractPrNumberFromPreviewName(identifier) : null;
    if (prNum !== null && !openPrNumbers?.has(prNum)) candidatePrNumbers.add(prNum);
  }
  if (!candidatePrNumbers.size) return new Set();

  const allSecrets = secrets.includes(token) ? secrets : [...secrets, token];
  const [owner, name] = repo.split("/");
  const repoLower = repo.toLowerCase();
  const headers = githubHeaders(token);
  const closedPreviewNames = new Set();

  await mapWithConcurrency([...candidatePrNumbers], DELETE_CONCURRENCY, async (prNum) => {
    const url = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pulls/${prNum}`;
    const res = await fetchJson(fetchImpl, url, { method: "GET", headers }, allSecrets);
    if (!res.ok) {
      if (res.status === 404) return;
      throw new Error(
        `GitHub API failed verifying PR #${prNum} (HTTP ${res.status}): ${res.error.message}`,
      );
    }
    const pr = res.data;
    if (!pr || typeof pr !== "object")
      throw new Error(`GitHub API returned an unexpected payload while verifying PR #${prNum}.`);
    if (pr.state !== "closed") return;
    if (pr.number !== undefined && positiveInt(pr.number) !== prNum) return;
    if (pr.head?.repo === null) return;
    const headRepoFullName = str(pr.head?.repo?.full_name);
    if (headRepoFullName && headRepoFullName.toLowerCase() !== repoLower) return;
    const headRef = str(pr.head?.ref);
    if (!headRef) return;
    closedPreviewNames.add(computePreviewName(headRef, prNum).toLowerCase());
  });

  return closedPreviewNames;
}

function isPipelineWorkflowRun(run, { workflowPath = PIPELINE_WORKFLOW_PATH, currentRunId = null }) {
  if (!run || typeof run !== "object" || run.status === "completed") return false;
  const runId = positiveInt(run.id);
  if (runId === null || (currentRunId !== null && runId === currentRunId)) return false;
  const path = str(run.path);
  return path ? path === workflowPath : str(run.name).toLowerCase() === "pipeline";
}

function matchesPipelineRunForPr(run, { prNum, headSha, workflowPath, currentRunId }) {
  if (!isPipelineWorkflowRun(run, { workflowPath, currentRunId })) return false;
  const hasPrs = Array.isArray(run.pull_requests) && run.pull_requests.length > 0;
  return hasPrs
    ? run.pull_requests.some((pr) => positiveInt(Number(pr?.number)) === prNum)
    : Boolean(headSha) && str(run.head_sha).toLowerCase() === headSha;
}

export async function fetchActivePipelineRunTargets({
  githubToken: rawGithubToken,
  githubRepository,
  currentRunId: rawCurrentRunId,
  workflowPath = PIPELINE_WORKFLOW_PATH,
  fetchImpl = globalThis.fetch,
  secrets = [],
} = {}) {
  const repo = str(githubRepository);
  if (!GITHUB_REPO_RE.test(repo))
    throw new Error(
      "GITHUB_REPOSITORY (owner/repo) is required to check active Pipeline runs before sweep deletion.",
    );
  const token = str(rawGithubToken);
  if (!token)
    throw new Error(
      "GITHUB_TOKEN is required to check active Pipeline runs before sweep deletion.",
    );
  const allSecrets = secrets.includes(token) ? secrets : [...secrets, token];
  const [owner, name] = repo.split("/");
  const headers = githubHeaders(token);
  const currentRunId = positiveInt(Number(rawCurrentRunId));
  const activePrNumbers = new Set();
  const activeBranchPrefixes = new Set();
  let hasUnidentifiedActiveRun = false;

  await Promise.all(
    ACTIVE_RUN_STATUSES.map(async (status) => {
      for (let page = 1; page <= MAX_ACTIVE_RUN_PAGES; page++) {
        const qs = new URLSearchParams({
          event: "pull_request",
          status,
          per_page: "100",
          page: String(page),
        });
        const url = `${GITHUB_API_ORIGIN}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/actions/runs?${qs}`;
        const res = await fetchJson(fetchImpl, url, { method: "GET", headers }, allSecrets);
        if (!res.ok)
          throw new Error(
            `GitHub API failed listing active Pipeline runs (status=${status}, HTTP ${res.status}): ${res.error.message}`,
          );
        const runs = res.data?.workflow_runs;
        if (!Array.isArray(runs))
          throw new Error(
            `GitHub API returned an unexpected payload while listing active Pipeline runs (status=${status}).`,
          );
        for (const run of runs) {
          if (!isPipelineWorkflowRun(run, { workflowPath, currentRunId })) continue;
          let identified = false;
          if (Array.isArray(run.pull_requests)) {
            for (const pr of run.pull_requests) {
              const num = positiveInt(Number(pr?.number));
              if (num !== null) {
                activePrNumbers.add(num);
                identified = true;
              }
            }
          }
          const headBranch = str(run.head_branch);
          if (headBranch) {
            activeBranchPrefixes.add(computePreviewName(headBranch).toLowerCase());
            identified = true;
          }
          if (!identified) hasUnidentifiedActiveRun = true;
        }
        if (runs.length < 100) return;
      }
      throw new Error(
        `Exceeded maximum GitHub active runs page cap for status=${status}; refusing to sweep without complete active Pipeline run list.`,
      );
    }),
  );

  return { activePrNumbers, activeBranchPrefixes, hasUnidentifiedActiveRun };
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
    const listError = `HTTP ${listRes.status}: ${listRes.error.message}`;
    notice(`Could not list active Pipeline runs for PR #${prNum} (${listError}).`);
    return { skipped: false, listError, cancelled: [], completed: [], timedOut: [] };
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
      `Timed out waiting for cancelled Pipeline run(s) [${timedOut.join(", ")}] on PR #${prNum} to complete.`,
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
  scheduled = false,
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

  if (!teamToken && scheduled) {
    notice(
      "Scheduled Convex preview cleanup requires CONVEX_TEAM_TOKEN (or CONVEX_MANAGEMENT_TOKEN) to list and permanently delete closed or expired preview deployments; skipping.",
    );
    return {
      mode: "skipped",
      reason: "missing_team_token",
      deleted: [],
      paused: [],
      alreadyMissing: [],
    };
  }

  const effectivePruneClosedPrs = Boolean(pruneClosedPrs || scheduled);
  const resolvedMaxAgeDays = parseMaxAgeDays(maxAgeDays, {
    defaultDays: scheduled ? DEFAULT_MAX_PREVIEW_AGE_DAYS : null,
  });

  const parsedKey = previewDeployKey ? parsePreviewDeployKey(previewDeployKey) : null;
  if (previewDeployKey && !parsedKey)
    throw new Error(
      "Expected CONVEX_DEPLOY_KEY_PREVIEW in preview:<team>:<project>|<secret> format.",
    );
  const projectSlug = str(explicitProjectSlug) || parsedKey?.projectSlug || "";
  const targetPreviewName =
    str(explicitPreviewName) || (branch ? computePreviewName(branch, prNumber) : "");
  const isSweepMode =
    effectivePruneClosedPrs || (!targetPreviewName && resolvedMaxAgeDays !== null);

  if (
    !isSweepMode &&
    githubToken &&
    githubRepository &&
    positiveInt(Number(prNumber)) !== null
  ) {
    const cancelResult = await cancelAndWaitForPrRuns({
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
    if (cancelResult.listError) {
      throw new Error(
        `Refusing to clean up Convex preview for PR #${prNumber} because active Pipeline runs could not be verified (${cancelResult.listError}); re-run this job to retry.`,
      );
    }
    if (cancelResult.timedOut.length > 0) {
      throw new Error(
        `Refusing to clean up Convex preview for PR #${prNumber} while Pipeline run(s) [${cancelResult.timedOut.join(", ")}] are still active; re-run this job once Pipeline finishes.`,
      );
    }
  }

  if (teamToken) {
    if (!isSweepMode && !targetPreviewName)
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
    let closedPrPreviewNames;
    if (effectivePruneClosedPrs) {
      const openPrNumbers = await fetchOpenPrNumbers({
        githubToken,
        githubRepository,
        fetchImpl,
        secrets,
      });
      closedPrPreviewNames = await fetchClosedPrPreviewNames({
        deployments,
        projectId,
        openPrNumbers,
        githubToken,
        githubRepository,
        fetchImpl,
        secrets,
      });
    }
    const candidates = findMatchingPreviewDeployments(deployments, {
      projectId,
      ...(isSweepMode
        ? {
            ...(effectivePruneClosedPrs ? { closedPrPreviewNames } : {}),
            ...(resolvedMaxAgeDays !== null
              ? { maxAgeDays: resolvedMaxAgeDays, nowMs: nowFn() }
              : {}),
          }
        : { previewName: targetPreviewName }),
    });
    if (!candidates.length) {
      log(
        isSweepMode
          ? "No closed-PR or expired Convex preview deployments found to delete."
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

    let matches = candidates;
    if (isSweepMode && (githubToken || str(githubRepository))) {
      const activeRuns = await fetchActivePipelineRunTargets({
        githubToken,
        githubRepository,
        currentRunId,
        fetchImpl,
        secrets,
      });
      const protectedDeps = [];
      matches = [];
      for (const dep of candidates) {
        const protectedId = extractPreviewIdentifier(dep);
        if (isPreviewProtectedByActiveRuns(protectedId, activeRuns)) protectedDeps.push(dep);
        else matches.push(dep);
      }
      if (protectedDeps.length) {
        const list = protectedDeps.map((d) => `${d.name} (${d.identifier})`).join(", ");
        const detail = activeRuns.hasUnidentifiedActiveRun
          ? "an active Pipeline run without PR/branch metadata is in progress"
          : "active Pipeline run(s) are in progress";
        notice(`Skipping Convex preview deletion for [${list}] because ${detail}.`);
      }
      if (!matches.length) {
        return {
          mode: "delete",
          skipped: true,
          reason: "active_runs",
          deleted: [],
          paused: [],
          alreadyMissing: [],
        };
      }
    }

    const deleted = [];
    const alreadyMissing = [];
    const failures = [];
    await mapWithConcurrency(matches, DELETE_CONCURRENCY, async (dep) => {
      const reasonSuffix =
        isSweepMode && dep.matchReasons?.length ? `; ${dep.matchReasons.join(", ")}` : "";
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

  if (effectivePruneClosedPrs || resolvedMaxAgeDays !== null)
    throw new Error(
      "prune_closed_prs and MAX_PREVIEW_AGE_DAYS require CONVEX_TEAM_TOKEN (or CONVEX_MANAGEMENT_TOKEN) to list and permanently delete preview deployments.",
    );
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
    scheduled:
      /^(1|true|yes)$/i.test(e.SCHEDULED_CLEANUP ?? "") || e.GITHUB_EVENT_NAME === "schedule",
    maxAgeDays: e.MAX_PREVIEW_AGE_DAYS,
    githubToken: e.GITHUB_TOKEN,
    githubRepository: e.GITHUB_REPOSITORY,
    currentRunId: e.GITHUB_RUN_ID,
  }).catch((err) => {
    console.error(`::error::${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  });
}

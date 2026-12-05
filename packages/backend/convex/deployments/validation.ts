import { v, type Infer } from "convex/values";
import { appOrigin, hostnameLabel } from "../../../disposabl-kit/server/domains";

export const githubOidcIssuer = "https://token.actions.githubusercontent.com";
export const githubOidcJwks = `${githubOidcIssuer}/.well-known/jwks`;
export const audience = "https://www.disposabl.dev/github/deployments";
const workflow = ".github/workflows/deploy.yml";
const serviceRepository = "disposabl-dev/disposabl";
export const serviceRepositoryId = 1477432304;
const reusableWorkflow = `disposabl-dev/create-disposabl-app/${workflow}@refs/heads/main`;
const platforms = ["web", "api", "mcp", "android", "ios", "macos", "linux", "windows", "claude-plugin", "codex-plugin"] as const;
export type ReportedPlatform = (typeof platforms)[number];
export function platformField(platform: ReportedPlatform) {
  return platform === "claude-plugin" ? "claudePlugin" : platform === "codex-plugin" ? "codexPlugin" : platform;
}
const statuses = ["building", "updating", "done", "error"] as const;
export const releaseStatus = v.union(...statuses.map(status => v.literal(status)));
export const releaseMode = v.union(v.literal("build"), v.literal("update"));
export const releaseRun = v.object({ id: v.number(), number: v.number(), attempt: v.number() });
type Run = Infer<typeof releaseRun>;

export function acceptsRelease(previous: { status: string; run?: Run } | undefined, next: Run) {
  const current = previous?.run;
  if (!current) return true;
  if (current.number !== next.number) return next.number > current.number;
  if (current.id !== next.id) return false;
  if (current.attempt !== next.attempt) return next.attempt > current.attempt;
  return previous.status === "pending" || previous.status === "building" || previous.status === "updating";
}

export const report = v.object({
  platform: v.union(...platforms.map(platform => v.literal(platform))),
  status: releaseStatus,
  url: v.optional(v.string()),
  publicOrigin: v.optional(v.string()),
});
type Report = Infer<typeof report>;
export const recordResult = v.union(v.literal("recorded"), v.literal("ignored"), v.literal("not_found"), v.literal("invalid_url"));

export const recordedDeployment = v.object({ status: recordResult, previewOrigin: v.optional(v.string()) });

export function parseReport(body: Record<string, unknown>): Report | null {
  const platform = platforms.find(value => value === body.platform);
  const status = statuses.find(value => value === body.status);
  const { url, publicOrigin } = body;
  if (!platform || !status) return null;
  if (publicOrigin !== undefined) {
    if (!(platform === "web" || platform === "api" || platform === "mcp") ||
      status !== "done" || typeof url !== "string" || typeof publicOrigin !== "string" || publicOrigin.length > 90) return null;
    const label = hostnameLabel(publicOrigin.slice("https://".length));
    if (!label || appOrigin(label) !== publicOrigin) return null;
  }
  if (url === undefined) return { platform, status };
  if (status !== "done" || typeof url !== "string" || url.length > 512) return null;
  let parsed: URL;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  const expectedPath = { web: "/", api: "/openapi.json", mcp: "/mcp" };
  const valid = platform === "web" || platform === "api" || platform === "mcp"
    ? /^[a-z0-9-]+\.convex\.site$/.test(parsed.hostname) && parsed.pathname === expectedPath[platform]
    : platform === "claude-plugin" || platform === "codex-plugin"
      ? parsed.hostname === "github.com" && /^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/tree\/[a-zA-Z0-9._/-]+$/.test(parsed.pathname)
      : platform === "linux" || platform === "windows"
        ? parsed.hostname === "github.com" && /^\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/releases\/download\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(parsed.pathname)
        : /^(www\.)?appdrop\.app$/.test(parsed.hostname) && /^\/d\/[a-zA-Z0-9]+\/?$/.test(parsed.pathname);
  return valid ? { platform, status, url: parsed.href, ...(publicOrigin === undefined ? {} : { publicOrigin }) } : null;
}

function positiveInteger(value: unknown) {
  if (typeof value !== "string" || !/^[1-9]\d{0,15}$/.test(value)) return undefined;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function prPreviewNames(appSlug: string, pullRequest: number, headBranch?: string, collisionRepositoryId?: number) {
  const branchSlug = headBranch?.normalize("NFKC").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 120).replace(/-$/, "");
  const pr = `pr-${pullRequest}`;
  // Repeated dashes reserve the collision suffix outside normal and manual slugs.
  const collisionSuffix = collisionRepositoryId ? `---repo-${collisionRepositoryId}` : "";
  return {
    previewName: headBranch ? `${headBranch.slice(0, 180)} (PR #${pullRequest})` : pr,
    previewSlug: headBranch ? `${appSlug}-${branchSlug || "branch"}${collisionSuffix}-${pullRequest}` : `${appSlug}--${pr}`,
  };
}

export function deploymentIdentity(claims: Record<string, unknown>, allowServicePreview = false) {
  const { repository, ref, sha, event_name: event } = claims;
  if (typeof repository !== "string" || !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repository) ||
      typeof ref !== "string" || typeof sha !== "string" || !/^[0-9a-f]{40}$/.test(sha) ||
      claims.workflow_ref !== `${repository}/${workflow}@${ref}`) return null;
  const repositoryId = positiveInteger(claims.repository_id);
  const id = positiveInteger(claims.run_id);
  const number = positiveInteger(claims.run_number);
  const attempt = positiveInteger(claims.run_attempt);
  if (!repositoryId || !id || !number || !attempt) return null;
  const pullRequest = event === "pull_request" ? positiveInteger(/^refs\/pull\/([1-9]\d*)\/merge$/.exec(ref)?.[1]) : undefined;
  if (!pullRequest && (event !== "push" || ref !== "refs/heads/main")) return null;
  const servicePreview = allowServicePreview && pullRequest && repository === serviceRepository && repositoryId === serviceRepositoryId &&
    (claims.job_workflow_ref === undefined || claims.job_workflow_ref === claims.workflow_ref);
  if (claims.job_workflow_ref !== reusableWorkflow && !servicePreview) return null;
  const headBranch = typeof claims.head_ref === "string" && claims.head_ref ? claims.head_ref : undefined;
  return {
    repositoryId, githubOwner: repository.split("/")[0].toLowerCase(), commitSha: sha, run: { id, number, attempt }, pullRequest,
    ...(pullRequest && headBranch ? { headBranch } : {}),
  };
}

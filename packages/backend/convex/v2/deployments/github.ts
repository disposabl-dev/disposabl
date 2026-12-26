import { verify } from "@octokit/webhooks-methods";
import { z } from "zod/mini";
import { internal } from "../../_generated/api";
import { env, httpAction } from "../../_generated/server";
import { positiveId } from "../lib/core";
import { verifyGithubBranchDeleted } from "../lib/github";

const ref = z.object({ id: positiveId });
const pullRequestClosedSchema = z.object({
  installation: ref,
  repository: ref,
  action: z.literal("closed"),
  pull_request: z.object({
    number: positiveId,
    closed_at: z.nullish(z.string()),
  }),
});
const branchDeleteSchema = z.object({
  installation: ref,
  repository: z.object({ id: positiveId, default_branch: z.nullish(z.string()) }),
  ref_type: z.literal("branch"),
  ref: z.string().check(z.minLength(1)),
});
const jobSchema = z.object({
  installation: ref,
  repository: ref,
  action: z.enum(["waiting", "queued", "in_progress", "completed"]),
  workflow_job: z.object({
    run_id: positiveId,
    head_branch: z.string(),
    workflow_name: z.literal("Pipeline"),
    head_sha: z.string().check(z.minLength(1)),
    name: z.string(),
    status: z.string(),
    conclusion: z.nullish(z.string()),
    created_at: z.string(),
    started_at: z.nullish(z.string()),
    completed_at: z.nullish(z.string()),
    steps: z.optional(z.array(z.object({ name: z.string(), conclusion: z.nullish(z.string()) }))),
  }),
});

const ts = (v?: string | null) => {
  const t = v ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : undefined;
};

const previewTarget = (branch: string, pr?: number) => {
  const slug = branch.match(/[a-zA-Z0-9]+/g)?.join("-").toLowerCase() ?? "preview";
  return pr === undefined
    ? { branch: `refs/heads/${branch}`, slug }
    : { branch: `refs/pull/${pr}/merge`, slug: `${slug}-${pr}` };
};

function resolveJobTarget(name: string, branch: string) {
  const pr = /^web \(PR (\d+)\)$/.exec(name);
  if (pr) return { type: "native" as const, platforms: ["web"] as const, preview: previewTarget(branch, +pr[1]) };
  if (branch !== "main") {
    return name === "web" ? { type: "native" as const, platforms: ["web"] as const, preview: previewTarget(branch) } : undefined;
  }
  if (name === "web") return { type: "native" as const, platforms: ["web"] as const };
  for (const p of ["ios", "android", "macos"] as const) {
    if (name === `native-${p}` || name === `native (${p})`) return { type: "native" as const, platforms: [p] as const };
  }
  const mobile = /^ota \((ios|android|ios android|android ios)\)$/.exec(name)?.[1];
  return mobile ? { type: "ota" as const, platforms: (["ios", "android"] as const).filter((p) => mobile.includes(p)) } : undefined;
}

function jobOutcome(job: z.infer<typeof jobSchema>["workflow_job"], web: boolean) {
  if (job.status === "waiting" || job.status === "queued") return { status: "pending" as const };
  if (job.status === "in_progress") return { status: "building" as const };
  if (job.status !== "completed" || !job.conclusion) return undefined;
  if (["skipped", "cancelled", "neutral"].includes(job.conclusion)) return { status: "skipped" as const };
  if (job.conclusion !== "success") {
    const failed = job.steps?.find((s) => s.conclusion === "failure");
    return { status: "error" as const, errorMessage: failed ? `Failed step: ${failed.name.slice(0, 256)}` : job.conclusion };
  }
  if (!web) return { status: "success" as const };
  const ok = job.steps?.filter((s) => s.conclusion === "success") ?? [];
  if (ok.some((s) => s.name === "Build web without deployment")) return { status: "skipped" as const };
  const url = ok.find((s) => s.name.startsWith("Published web at "))?.name.slice("Published web at ".length);
  if (url && url.length <= 2048 && /^https:\/\/[^\s]+$/.test(url)) return { status: "success" as const, url };
  return ok.some((s) => ["Deploy web preview", "Deploy production web"].includes(s.name))
    ? { status: "success" as const }
    : { status: "skipped" as const };
}

export const workflowEvent = httpAction(async (ctx, request) => {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 503 });
  const sig = request.headers.get("X-Hub-Signature-256");
  const body = sig && /^sha256=[0-9a-f]{64}$/.test(sig) ? await request.text() : "";
  if (!body || !(await verify(secret, body, sig!))) return new Response(null, { status: 401 });
  const ignored = new Response(null, { status: 204 });
  const eventName = request.headers.get("X-GitHub-Event");
  if (eventName !== "workflow_job" && eventName !== "pull_request" && eventName !== "delete") return ignored;

  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }

  if (eventName === "pull_request") {
    const parsed = pullRequestClosedSchema.safeParse(data).data;
    if (!parsed) return ignored;
    const closedAt = ts(parsed.pull_request.closed_at) ?? Date.now();
    await ctx.runMutation(internal.v2.previews.internal.archiveByBranch, {
      repositoryId: parsed.repository.id,
      installationId: String(parsed.installation.id),
      branch: `refs/pull/${parsed.pull_request.number}/merge`,
      closedAt,
    });
    return ignored;
  }

  if (eventName === "delete") {
    const parsed = branchDeleteSchema.safeParse(data).data;
    if (!parsed) return ignored;
    const branchName = parsed.ref.replace(/^refs\/heads\//, "").trim();
    const defaultBranch = parsed.repository.default_branch?.trim();
    if (!branchName || branchName === "main" || (defaultBranch && branchName === defaultBranch)) return ignored;
    const repo = await ctx.runQuery(internal.v2.previews.internal.resolveWebhookRepo, {
      repositoryId: parsed.repository.id,
      installationId: String(parsed.installation.id),
    });
    if (!repo) return ignored;
    let verified: Awaited<ReturnType<typeof verifyGithubBranchDeleted>>;
    try {
      verified = await verifyGithubBranchDeleted(Number(repo.installationId), repo.owner, repo.repoName, branchName);
    } catch (err) {
      console.error(`[v2/deployments] failed verifying deleted branch ${repo.owner}/${repo.repoName}@${branchName}:`, err);
      return new Response(null, { status: 502 });
    }
    if (!verified.deleted) return ignored;
    await ctx.runMutation(internal.v2.previews.internal.archiveByBranch, {
      repositoryId: parsed.repository.id,
      installationId: repo.installationId,
      branch: `refs/heads/${branchName}`,
      closedAt: verified.checkedAt,
    });
    return ignored;
  }

  const parsed = jobSchema.safeParse(data).data;
  if (!parsed || parsed.action !== parsed.workflow_job.status) return ignored;
  const { workflow_job: job, repository, installation } = parsed;
  const target = resolveJobTarget(job.name, job.head_branch);
  const result = target ? jobOutcome(job, target.platforms[0] === "web") : undefined;
  const createdAt = ts(job.created_at);
  const startedAt = ts(job.started_at);
  const completedAt = ts(job.completed_at);
  const updatedAt = job.status === "completed" ? completedAt : job.status === "in_progress" ? startedAt : createdAt;
  if (!target || !result || !createdAt || !updatedAt) return ignored;

  await ctx.runMutation(internal.v2.deployments.internal.reportJob, {
    event: {
      repositoryId: repository.id,
      installationId: String(installation.id),
      commitSha: job.head_sha,
      runId: job.run_id,
      createdAt,
      updatedAt,
      preview: "preview" in target ? target.preview : undefined,
      platforms: [...target.platforms],
      type: target.type,
      ...result,
    },
  });
  return ignored;
});

import { verify } from "@octokit/webhooks-methods";
import { z } from "zod/mini";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { positiveId } from "../lib/core";

const ref = z.object({ id: positiveId });
const runSchema = z.object({
  installation: ref, repository: ref, action: z.enum(["requested", "in_progress", "completed"]),
  workflow_run: z.object({ id: positiveId, path: z.literal(".github/workflows/pipeline.yml"), event: z.enum(["push", "pull_request", "workflow_dispatch"]), head_repository: ref, head_sha: z.string().check(z.minLength(1)), head_branch: z.string().check(z.minLength(1)), pull_requests: z.optional(z.array(z.object({ number: positiveId, head: z.object({ repo: ref, ref: z.string() }) }))), created_at: z.string(), updated_at: z.optional(z.string()) }),
});
const jobSchema = z.object({
  installation: ref, repository: ref, action: z.enum(["waiting", "queued", "in_progress", "completed"]),
  workflow_job: z.object({ run_id: positiveId, head_branch: z.string(), workflow_name: z.literal("Pipeline"), head_sha: z.string().check(z.minLength(1)), name: z.string(), status: z.string(), conclusion: z.nullish(z.string()), runner_name: z.optional(z.nullish(z.string())), labels: z.optional(z.array(z.string())), created_at: z.string(), started_at: z.nullish(z.string()), completed_at: z.nullish(z.string()), steps: z.optional(z.array(z.object({ name: z.string(), conclusion: z.nullish(z.string()) }))) }),
});
const ts = (v?: string | null) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : undefined; };
const previewTarget = (branch: string, pr?: number) => {
  const slug = branch.match(/[a-zA-Z0-9]+/g)?.join("-").toLowerCase() ?? "preview";
  return pr === undefined ? { branchId: `refs/heads/${branch}`, previewSlug: slug } : { branchId: `refs/pull/${pr}/merge`, previewSlug: `${slug}-${pr}` };
};
function resolveJobTarget(name: string, branch: string) {
  const pr = /^web \(PR (\d+)\)$/.exec(name);
  if (pr) return { type: "native" as const, platforms: ["web"] as const, preview: previewTarget(branch, +pr[1]) };
  if (branch !== "main") return name === "web" ? { type: "native" as const, platforms: ["web"] as const, preview: previewTarget(branch) } : undefined;
  if (name === "web") return { type: "native" as const, platforms: ["web"] as const };
  for (const p of ["ios", "android", "macos"] as const) if (name === `native-${p}` || name === `native (${p})`) return { type: "native" as const, platforms: [p] as const };
  const mobile = /^ota \((ios|android|ios android|android ios)\)$/.exec(name)?.[1];
  return mobile ? { type: "ota" as const, platforms: (["ios", "android"] as const).filter((p) => mobile.includes(p)) } : undefined;
}
function jobOutcome(job: z.infer<typeof jobSchema>["workflow_job"], web: boolean) {
  if (job.status === "waiting" || job.status === "queued") return { status: "pending" as const };
  if (job.status === "in_progress") return { status: "building" as const };
  if (job.status !== "completed" || !job.conclusion) return undefined;
  if (["skipped", "cancelled", "neutral"].includes(job.conclusion)) return { status: "skipped" as const };
  if (job.conclusion !== "success") { const failed = job.steps?.find((s) => s.conclusion === "failure"); return { status: "error" as const, errorMessage: failed ? `Failed step: ${failed.name.slice(0, 256)}` : job.conclusion }; }
  if (!web) return { status: "success" as const };
  const ok = job.steps?.filter((s) => s.conclusion === "success") ?? [];
  if (ok.some((s) => s.name === "Build web without deployment")) return { status: "skipped" as const };
  const url = ok.find((s) => s.name.startsWith("Published web at "))?.name.slice("Published web at ".length);
  if (url && url.length <= 2048 && /^https:\/\/[^\s]+$/.test(url)) return { status: "success" as const, url };
  return ok.some((s) => ["Deploy web preview", "Deploy production web"].includes(s.name)) ? { status: "success" as const } : { status: "skipped" as const };
}

export const workflowEvent = httpAction(async (ctx, request) => {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 503 });
  const sig = request.headers.get("X-Hub-Signature-256"), body = sig && /^sha256=[0-9a-f]{64}$/.test(sig) ? await request.text() : "";
  if (!body || !(await verify(secret, body, sig!))) return new Response(null, { status: 401 });
  const event = request.headers.get("X-GitHub-Event"), ignored = new Response(null, { status: 204 });
  if (event !== "workflow_run" && event !== "workflow_job") return ignored;
  let data: unknown;
  try { data = JSON.parse(body); } catch { return new Response(null, { status: 400 }); }

  if (event === "workflow_run") {
    const p = runSchema.safeParse(data).data;
    if (!p || p.workflow_run.head_repository.id !== p.repository.id) return ignored;
    const { workflow_run: r, action, repository, installation } = p;
    const target = r.event === "push" ? (r.head_branch === "main" ? {} : { preview: previewTarget(r.head_branch) })
      : r.event === "workflow_dispatch" ? (r.head_branch === "main" ? {} : undefined)
      : (() => { const prs = r.pull_requests?.filter((pr) => pr.head.repo.id === repository.id && pr.head.ref === r.head_branch); return prs?.length === 1 ? { preview: previewTarget(r.head_branch, prs[0].number) } : undefined; })();
    const runCreatedAt = ts(r.created_at), finished = action === "completed", updatedAt = finished ? ts(r.updated_at) : runCreatedAt;
    if (!target || !runCreatedAt || !updatedAt) return ignored;
    await Promise.all([
      ctx.runMutation(internal.telemetry.logEvent, { category: "ci", event: `workflow_run_${action}`, runId: r.id, durationMs: finished ? updatedAt - runCreatedAt : undefined, data: { repositoryId: repository.id, commitSha: r.head_sha, branch: r.head_branch, trigger: r.event } }).catch(() => {}),
      ctx.runMutation(internal.deployments.internal.report, { event: { ...target, repositoryId: repository.id, installationId: String(installation.id), commitSha: r.head_sha, runCreatedAt, runId: r.id, updatedAt, finished } }),
    ]);
    return ignored;
  }

  const p = jobSchema.safeParse(data).data;
  if (!p || p.action !== p.workflow_job.status) return ignored;
  const { workflow_job: job, repository, installation } = p, target = resolveJobTarget(job.name, job.head_branch);
  const result = target ? jobOutcome(job, target.platforms[0] === "web") : undefined;
  const createdAt = ts(job.created_at), startedAt = ts(job.started_at), completedAt = ts(job.completed_at);
  const updatedAt = job.status === "completed" ? completedAt : job.status === "in_progress" ? startedAt : createdAt;
  if (!target || !result || !createdAt || !updatedAt) return ignored;
  const queueWaitMs = startedAt ? Math.max(0, startedAt - createdAt) : undefined, execMs = startedAt && completedAt ? Math.max(0, completedAt - startedAt) : undefined;
  await Promise.all([
    ctx.runMutation(internal.telemetry.logEvent, { category: "ci", event: `workflow_job_${job.status}`, runId: job.run_id, durationMs: job.status === "completed" ? execMs : queueWaitMs, data: { repositoryId: repository.id, jobName: job.name, platforms: target.platforms, status: job.status, conclusion: job.conclusion ?? null, runnerName: job.runner_name ?? null, labels: job.labels ?? [], queueWaitMs: queueWaitMs ?? null, execMs: execMs ?? null } }).catch(() => {}),
    (async () => {
      const handledV2 = await ctx.runMutation(internal.v2.deployments.internal.reportJob, {
        event: {
          repositoryId: repository.id,
          installationId: String(installation.id),
          commitSha: job.head_sha,
          runId: job.run_id,
          createdAt,
          updatedAt,
          preview: "preview" in target && target.preview ? { branch: target.preview.branchId, slug: target.preview.previewSlug } : undefined,
          platforms: [...target.platforms],
          type: target.type,
          ...result,
        },
      });
      if (!handledV2) {
        await ctx.runMutation(internal.deployments.internal.report, {
          event: {
            repositoryId: repository.id,
            installationId: String(installation.id),
            commitSha: job.head_sha,
            runId: job.run_id,
            updatedAt,
            preview: "preview" in target ? target.preview : undefined,
            finished: target.platforms[0] === "web" && (result.status === "error" || result.status === "skipped"),
            job: { ...result, type: target.type, platforms: [...target.platforms], createdAt },
          },
        });
      }
    })(),
  ]);
  return ignored;
});

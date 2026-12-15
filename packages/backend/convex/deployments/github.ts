import { verify } from "@octokit/webhooks-methods";
import { z } from "zod/mini";
import { internal } from "../_generated/api";
import { env, httpAction } from "../_generated/server";
import { positiveId } from "../lib/oauth";

const reference = z.object({ id: positiveId });
const source = { installation: reference, repository: reference };
const runDelivery = z.object({
  ...source,
  action: z.enum(["requested", "in_progress", "completed"]),
  workflow_run: z.object({
    id: positiveId,
    path: z.literal(".github/workflows/pipeline.yml"),
    event: z.enum(["push", "pull_request", "workflow_dispatch"]),
    head_repository: reference,
    head_sha: z.string().check(z.minLength(1)),
    head_branch: z.string().check(z.minLength(1)),
    pull_requests: z.optional(
      z.array(
        z.object({
          number: positiveId,
          head: z.object({ repo: reference, ref: z.string() }),
        }),
      ),
    ),
    created_at: z.string(),
    updated_at: z.optional(z.string()),
  }),
});
const jobDelivery = z.object({
  ...source,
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

type Run = z.infer<typeof runDelivery>["workflow_run"];
type Job = z.infer<typeof jobDelivery>["workflow_job"];

function timestamp(value?: string | null) {
  const time = value && Date.parse(value);
  return typeof time === "number" && Number.isFinite(time) ? time : undefined;
}

function previewTarget(branch: string, number?: number) {
  const slug =
    branch
      .match(/[a-zA-Z0-9]+/g)
      ?.join("-")
      .toLowerCase() ?? "preview";
  return number === undefined
    ? { branchId: `refs/heads/${branch}`, previewSlug: slug }
    : { branchId: `refs/pull/${number}/merge`, previewSlug: `${slug}-${number}` };
}

function runTarget(run: Run, repositoryId: number) {
  if (run.head_repository.id !== repositoryId) return;
  if (run.event === "push") {
    return run.head_branch === "main" ? {} : { preview: previewTarget(run.head_branch) };
  }
  if (run.event === "workflow_dispatch") {
    return run.head_branch === "main" ? {} : undefined;
  }
  if (run.event !== "pull_request") return;
  const prs = run.pull_requests?.filter(
    (pr) => pr.head.repo.id === repositoryId && pr.head.ref === run.head_branch,
  );
  if (prs?.length !== 1) return;
  return { preview: previewTarget(run.head_branch, prs[0].number) };
}

function targets({ name, head_branch }: Job) {
  const pr = /^web \(PR (\d+)\)$/.exec(name);
  if (pr)
    return {
      type: "native",
      platforms: ["web"],
      preview: previewTarget(head_branch, Number(pr[1])),
    } as const;
  if (head_branch !== "main") {
    if (name === "web")
      return {
        type: "native",
        platforms: ["web"],
        preview: previewTarget(head_branch),
      } as const;
    return;
  }
  if (name === "web") return { type: "native", platforms: ["web"] } as const;
  for (const platform of ["ios", "android", "macos"] as const) {
    if (name === `native-${platform}` || name === `native (${platform})`) {
      return { type: "native", platforms: [platform] } as const;
    }
  }
  // The OTA publisher switches one manifest atomically for all eligible platforms.
  const mobile = /^ota \((ios|android|ios android|android ios)\)$/.exec(name)?.[1];
  if (!mobile) return;
  const platforms = (["ios", "android"] as const).filter((platform) => mobile.includes(platform));
  return { type: "ota", platforms } as const;
}

function outcome(job: Job, web: boolean) {
  if (job.status === "waiting" || job.status === "queued") return { status: "pending" } as const;
  if (job.status === "in_progress") return { status: "building" } as const;
  if (job.status !== "completed" || !job.conclusion) return;
  if (["skipped", "cancelled", "neutral"].includes(job.conclusion)) return { status: "skipped" } as const;
  if (job.conclusion !== "success") {
    const failure = job.steps?.find((step) => step.conclusion === "failure");
    const errorMessage = failure ? `Failed step: ${failure.name.slice(0, 256)}` : job.conclusion;
    return { status: "error", errorMessage } as const;
  }
  if (web) {
    const successful = job.steps?.filter((step) => step.conclusion === "success") ?? [];
    if (successful.some((step) => step.name === "Build web without deployment")) {
      return { status: "skipped" } as const;
    }
    const summary = successful.find((step) => step.name.startsWith("Published web at "));
    const url = summary?.name.slice("Published web at ".length);
    if (url && url.length <= 2048 && /^https:\/\/[^\s]+$/.test(url))
      return { status: "success", url } as const;
    if (!successful.some((step) => ["Deploy web preview", "Deploy production web"].includes(step.name))) {
      return { status: "skipped" } as const;
    }
  }
  return { status: "success" } as const;
}

export const workflowEvent = httpAction(async (ctx, request) => {
  const secret = env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return new Response(null, { status: 503 });
  const signature = request.headers.get("X-Hub-Signature-256");
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return new Response(null, { status: 401 });
  const body = await request.text();
  if (!body || !(await verify(secret, body, signature))) return new Response(null, { status: 401 });

  const event = request.headers.get("X-GitHub-Event");
  const ignored = new Response(null, { status: 204 });
  if (event !== "workflow_run" && event !== "workflow_job") return ignored;
  let data: unknown;
  try {
    data = JSON.parse(body);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (event === "workflow_run") {
    const payload = runDelivery.safeParse(data).data;
    if (!payload) return ignored;
    const { workflow_run: run, action, repository, installation } = payload;
    const target = runTarget(run, repository.id);
    const finished = action === "completed";
    const runCreatedAt = timestamp(run.created_at);
    const updatedAt = finished ? timestamp(run.updated_at) : runCreatedAt;
    if (!target || !runCreatedAt || !updatedAt) return ignored;
    await ctx.runMutation(internal.deployments.internal.report, {
      event: {
        ...target,
        repositoryId: repository.id,
        installationId: String(installation.id),
        commitSha: run.head_sha,
        runCreatedAt,
        runId: run.id,
        updatedAt,
        finished,
      },
    });
  } else {
    const payload = jobDelivery.safeParse(data).data;
    if (!payload || payload.action !== payload.workflow_job.status) return ignored;
    const { workflow_job: job, repository, installation } = payload;
    const target = targets(job);
    if (!target) return ignored;
    const web = target.platforms[0] === "web";
    const result = outcome(job, web);
    const createdAt = timestamp(job.created_at);
    const updatedAt =
      job.status === "completed"
        ? timestamp(job.completed_at)
        : job.status === "in_progress"
          ? timestamp(job.started_at)
          : createdAt;
    if (!result || !createdAt || !updatedAt) return ignored;
    await ctx.runMutation(internal.deployments.internal.report, {
      event: {
        repositoryId: repository.id,
        installationId: String(installation.id),
        commitSha: job.head_sha,
        runId: job.run_id,
        updatedAt,
        preview: "preview" in target ? target.preview : undefined,
        finished: web && (result.status === "error" || result.status === "skipped"),
        job: { ...result, type: target.type, platforms: [...target.platforms], createdAt },
      },
    });
  }
  return ignored;
});

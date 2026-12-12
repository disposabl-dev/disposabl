import { reportWorkflow } from "create-disposabl-app/deploy.mjs";
import { artifactUrls, downloadPathPrefix, redirectDownload } from "../../disposabl-kit/server/files";
import { registerPlatforms } from "../../disposabl-kit/server/http";

import { httpRouter } from "convex/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";
import { deploymentPlatforms, deploymentStatuses, deploymentTypes } from "./schema";

const http = httpRouter();
const issuer = "https://token.actions.githubusercontent.com";
const jwks = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks`));
const MAX_BODY_BYTES = 32_768;

const positiveIntegerClaim = z.preprocess(
  (value) => typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value,
  z.int().positive(),
);
const githubClaims = z.object({
  repository_id: positiveIntegerClaim,
  repository: z.string().regex(/^[^/]+\/[^/]+$/),
  workflow_ref: z.string(),
  sha: z.string().regex(/^[0-9a-f]{40}$/),
  head_ref: z.string().optional(),
  job_workflow_ref: z.string().optional(),
  run_number: positiveIntegerClaim,
  run_attempt: positiveIntegerClaim,
  iat: z.int().positive(),
  ref: z.string(),
  event_name: z.string(),
}).refine(({ repository, workflow_ref, ref }) =>
  workflow_ref === `${repository}/.github/workflows/deploy.yml@${ref}`,
);

const deployment = z.strictObject({
  platform: z.enum(deploymentPlatforms),
  status: z.enum(deploymentStatuses),
  url: z.url({ protocol: /^https$/ }).max(2048).optional(),
  type: z.enum(deploymentTypes).optional(),
}).refine(
  ({ type, platform }) => type === undefined || platform === "ios" || platform === "android",
  { path: ["type"], message: "type is only valid for ios/android" },
);

const reportBody = z.union([deployment, z.strictObject({ link: z.literal(true) })]);

function deploymentTarget(claims: z.infer<typeof githubClaims>) {
  const { event_name, ref, head_ref, job_workflow_ref } = claims;
  if (event_name === "pull_request") {
    // Only the reporting workflow checks that a PR comes from this repository.
    const local = claims.repository_id === 1489697568 &&
      job_workflow_ref === `${claims.repository}/.github/workflows/report-deployment.yml@${ref}`;
    if (!local && job_workflow_ref !== reportWorkflow) return null;
    const number = /^refs\/pull\/([1-9]\d*)\/merge$/.exec(ref)?.[1];
    if (!number || !head_ref || head_ref === "main" || !Number.isSafeInteger(Number(number))) return null;
    return { environment: "preview" as const, previewSlug: head_ref, prNumber: Number(number) };
  }
  if (event_name !== "push" && event_name !== "workflow_dispatch") return null;
  const branch = /^refs\/heads\/(.+)$/.exec(ref)?.[1];
  if (!branch) return null;
  return branch === "main"
    ? { environment: "production" as const }
    : { environment: "preview" as const, previewSlug: branch };
}

async function verifyGitHubToken(token: string) {
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience: env.CONVEX_SITE_URL,
      algorithms: ["RS256"],
      clockTolerance: 30,
      requiredClaims: ["exp", "iat", "nbf", "sub"],
    });
    return githubClaims.parse(payload);
  } catch {
    return null;
  }
}

async function readBody(req: Request) {
  const reader = req.body?.getReader();
  if (!reader) return "";
  const buffer = new Uint8Array(MAX_BODY_BYTES);
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return new TextDecoder().decode(buffer.subarray(0, size));
      if (size + value.byteLength > MAX_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, size);
      size += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
}

http.route({
  path: "/github/deployment-report",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const token = /^Bearer\s+(\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    if (!token) return Response.json({ error: "unauthorized" }, { status: 401 });

    const claims = await verifyGitHubToken(token);
    if (!claims) return Response.json({ error: "unauthorized" }, { status: 401 });

    const target = deploymentTarget(claims);
    if (!target) return Response.json({ error: "unsupported deployment ref" }, { status: 403 });

    let body: unknown;
    try {
      const text = await readBody(req);
      if (text === null) return Response.json({ error: "payload too large" }, { status: 413 });
      body = JSON.parse(text);
    } catch {
      return Response.json({ error: "invalid deployment report payload" }, { status: 400 });
    }
    const report = reportBody.safeParse(body);
    if (!report.success) {
      return Response.json(
        {
          error: "invalid deployment report payload",
          issues: report.error.issues.map((issue) => issue.path.join(".")),
        },
        { status: 400 },
      );
    }

    const payload = "link" in report.data
      ? target.environment === "preview" && target.prNumber !== undefined
        ? { ...target, prNumber: target.prNumber, link: true as const }
        : null
      : { ...report.data, ...target, commitSha: claims.sha };
    if (!payload) return Response.json({ error: "PR ref required" }, { status: 403 });

    try {
      const result = await ctx.runMutation(internal.deployments.internal.reportFromOidc, {
        report: payload,
        repositoryId: claims.repository_id,
        order: {
          workflow: claims.workflow_ref.split("@", 1)[0],
          run: claims.run_number,
          attempt: claims.run_attempt,
          issuedAt: claims.iat,
        },
      });
      switch (result.status) {
        case "linked":
          return Response.json({ previewId: result.previewId });
        case "ok":
          return Response.json({ deploymentId: result.deploymentId, previewId: result.previewId });
        case "not_found":
          return Response.json({ error: "No app registered for this GitHub repository" }, { status: 404 });
        case "preview_conflict":
          return Response.json({ error: "Branch and PR have different previews" }, { status: 409 });
        default:
          return Response.json({ error: "internal" }, { status: 500 });
      }
    } catch (error) {
      console.error("Deployment report failed", error);
      return Response.json({ error: "internal" }, { status: 500 });
    }
  }),
});

const artifacts = z.strictObject({
  file: z.enum(["Disposabl.apk", "Disposabl.ipa", "Disposabl-macOS.zip"]),
  size: z.int().positive().max(1_073_741_824),
});

http.route({
  path: "/github/artifact-upload",
  method: "POST",
  handler: httpAction(async (_ctx, req) => {
    const token = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
    const claims = token ? await verifyGitHubToken(token) : null;
    const authorizedRef = claims?.ref === "refs/heads/main"
      ? claims.event_name === "push" || claims.event_name === "workflow_dispatch"
      : claims?.event_name === "workflow_dispatch" && claims.ref.startsWith("refs/heads/") &&
        claims.ref === env.GITHUB_ARTIFACT_PREVIEW_REF;
    if (!claims || !authorizedRef || claims.repository_id !== 1489697568 ||
        claims.repository !== "disposabl-dev/disposabl") {
      return Response.json({ error: "unauthorized" }, { status: 401 });
    }
    const body = artifacts.safeParse(await req.json().catch(() => null));
    if (!body.success) return Response.json({ error: "invalid artifact" }, { status: 400 });
    const { file, size } = body.data;
    const urls = await artifactUrls(`disposabl-one/${claims.run_number}/${claims.run_attempt}/${file}`, size);
    if (!urls) return Response.json({ error: "object storage unavailable" }, { status: 503 });
    return Response.json(urls, { headers: { "Cache-Control": "no-store" } });
  }),
});

registerPlatforms(http);
http.route({ pathPrefix: downloadPathPrefix, method: "GET", handler: redirectDownload });

export default http;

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
  workflow_ref: z.string().regex(/^[^@]+@.+$/),
  run_number: positiveIntegerClaim,
  run_attempt: positiveIntegerClaim,
  iat: z.int().positive(),
});

const reportFields = {
  platform: z.enum(deploymentPlatforms),
  commitSha: z.string().trim().min(1).max(64),
  status: z.enum(deploymentStatuses),
  url: z.url({ protocol: /^https$/ }).max(2048).optional(),
  type: z.enum(deploymentTypes).optional(),
};
const reportBody = z.discriminatedUnion("environment", [
  z.strictObject({ ...reportFields, environment: z.literal("production") }),
  z.strictObject({
    ...reportFields,
    environment: z.literal("preview"),
    previewSlug: z.string().max(128).regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/),
    prNumber: z.int().positive(),
  }),
]).refine(
  ({ type, platform }) => type === undefined || platform === "ios" || platform === "android",
  { path: ["type"], message: "type is only valid for ios/android" },
);

async function verifyGitHubToken(token: string, audience: string) {
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer,
      audience,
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

    const audience = env.GITHUB_OIDC_AUDIENCE || env.CONVEX_SITE_URL;
    const claims = await verifyGitHubToken(token, audience);
    if (!claims) return Response.json({ error: "unauthorized" }, { status: 401 });

    if (Number(req.headers.get("content-length")) > MAX_BODY_BYTES) {
      return Response.json({ error: "payload too large" }, { status: 413 });
    }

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

    try {
      const result = await ctx.runMutation(internal.deployments.reportFromOidc, {
        report: report.data,
        repositoryId: claims.repository_id,
        order: {
          workflow: claims.workflow_ref.split("@", 1)[0],
          run: claims.run_number,
          attempt: claims.run_attempt,
          issuedAt: claims.iat,
        },
      });
      switch (result.status) {
        case "ok":
          return Response.json({ deploymentId: result.deploymentId, previewId: result.previewId });
        case "not_found":
          return Response.json({ error: "No app registered for this GitHub repository" }, { status: 404 });
        case "preview_conflict":
          return Response.json({ error: "Preview slug already bound to a different PR" }, { status: 409 });
      }
    } catch (error) {
      console.error("Deployment report failed", error);
      return Response.json({ error: "internal" }, { status: 500 });
    }
  }),
});

export default http;

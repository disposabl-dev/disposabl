import { httpRouter } from "convex/server";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { internal } from "./_generated/api";
import { env, httpAction } from "./_generated/server";

/**
 * GitHub Actions OIDC deployment reports.
 *
 * A workflow in the app's own repo mints a short-lived OIDC token
 * (permissions: id-token: write) and POSTs it as a bearer token with
 * a small report payload. We verify the token against GitHub's JWKS
 * and take the repository id from the verified claims — the payload
 * never identifies the app. The internal mutation then upserts the
 * preview/deployment rows. No shared secrets, no kit CLI required.
 */
const http = httpRouter();

const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const githubJwks = createRemoteJWKSet(
  new URL(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`),
);

const reportFields = {
  platform: z.enum([
    "web",
    "ios",
    "android",
    "macos",
    "api",
    "mcp",
    "cli",
    "sdk",
    "claude-plugin",
    "codex-plugin",
  ]),
  commitSha: z.string().min(1),
  status: z.enum(["building", "success", "error", "failed"]),
  url: z.string().optional(),
  type: z.enum(["ota", "native"]).optional(),
};

const deploymentReport = z.discriminatedUnion("environment", [
  z.strictObject({
    environment: z.literal("production"),
    ...reportFields,
  }),
  z.strictObject({
    environment: z.literal("preview"),
    previewSlug: z.string().min(1),
    prNumber: z.number().int().positive(),
    ...reportFields,
  }),
]);

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

http.route({
  path: "/github/deployment-report",
  method: "POST",
  handler: httpAction(async (ctx, req) => {
    const authorization = req.headers.get("authorization") ?? "";
    const [scheme, token] = authorization.split(" ");
    if (scheme !== "Bearer" || !token) {
      return json({ error: "Missing bearer token" }, 401);
    }

    let repositoryId: unknown;
    try {
      const { payload } = await jwtVerify(token, githubJwks, {
        issuer: GITHUB_OIDC_ISSUER,
        audience: env.GITHUB_OIDC_AUDIENCE ?? "disposabl",
      });
      repositoryId = payload.repository_id;
    } catch {
      return json({ error: "Invalid OIDC token" }, 401);
    }
    if (
      typeof repositoryId !== "number" ||
      !Number.isInteger(repositoryId) ||
      repositoryId <= 0
    ) {
      return json({ error: "OIDC token missing repository_id" }, 401);
    }

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Request body must be JSON" }, 400);
    }
    const parsed = deploymentReport.safeParse(body);
    if (!parsed.success) {
      return json({ error: "Invalid deployment report payload" }, 400);
    }

    const result = await ctx.runMutation(internal.deployments.reportFromOidc, {
      githubRepositoryId: repositoryId,
      ...parsed.data,
    });
    if (!result.ok) {
      return json(
        { error: "No app registered for this GitHub repository" },
        404,
      );
    }
    return json(
      {
        deploymentId: result.deploymentId,
        ...(result.previewId ? { previewId: result.previewId } : {}),
      },
      200,
    );
  }),
});

export default http;

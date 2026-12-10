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
 *
 * Effective URL: POST /api/github/deployment-report on the
 * deployment's `.convex.site` domain (the app's httpPrefix is "/api").
 * Trust scope: the token proves repo origin only — any workflow in
 * the repo holding `id-token: write` is a trusted deployer.
 */
const http = httpRouter();

const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
const githubJwks = createRemoteJWKSet(
  new URL(`${GITHUB_OIDC_ISSUER}/.well-known/jwks`),
);
const MAX_BODY_BYTES = 32_768;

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
  commitSha: z.string().min(1).max(64),
  status: z.enum(["building", "success", "error", "failed"]),
  url: z
    .string()
    .min(1)
    .max(2048)
    .refine((u) => u.startsWith("https://"), "url must use https")
    .optional(),
  type: z.enum(["ota", "native"]).optional(),
};

const deploymentReport = z
  .discriminatedUnion("environment", [
    z.strictObject({
      environment: z.literal("production"),
      ...reportFields,
    }),
    z.strictObject({
      environment: z.literal("preview"),
      previewSlug: z
        .string()
        .min(1)
        .max(128)
        .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, "invalid previewSlug"),
      prNumber: z.number().int().positive(),
      ...reportFields,
    }),
  ])
  .superRefine((data, ctx) => {
    if (
      data.type !== undefined &&
      data.platform !== "ios" &&
      data.platform !== "android"
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["type"],
        message: "type is only valid for ios/android",
      });
    }
  });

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
    const audience = env.GITHUB_OIDC_AUDIENCE;
    if (!audience) {
      console.error("GITHUB_OIDC_AUDIENCE is not set; refusing report");
      return json({ error: "internal" }, 500);
    }

    const token = /^Bearer\s+(\S+)$/i.exec(
      req.headers.get("authorization") ?? "",
    )?.[1];
    if (!token) return json({ error: "unauthorized" }, 401);

    let repositoryId: number;
    let reportedAt: number;
    try {
      const { payload } = await jwtVerify(token, githubJwks, {
        issuer: GITHUB_OIDC_ISSUER,
        audience,
        algorithms: ["RS256"],
        clockTolerance: 30,
        requiredClaims: ["exp", "iat", "nbf", "iss", "aud", "sub"],
      });
      // GitHub emits repository_id as a digit string; accept both forms.
      const raw = payload.repository_id;
      const parsed =
        typeof raw === "number"
          ? raw
          : typeof raw === "string" && /^\d+$/.test(raw)
            ? Number(raw)
            : NaN;
      if (!Number.isSafeInteger(parsed) || parsed <= 0) {
        return json({ error: "unauthorized" }, 401);
      }
      repositoryId = parsed;
      reportedAt =
        typeof payload.iat === "number" ? payload.iat * 1000 : Date.now();
    } catch {
      return json({ error: "unauthorized" }, 401);
    }

    const declaredLength = Number(req.headers.get("content-length"));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
      return json({ error: "payload too large" }, 413);
    }
    const text = await req.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return json({ error: "payload too large" }, 413);
    }
    let body: unknown;
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      return json({ error: "invalid deployment report payload" }, 400);
    }
    const parsedReport = deploymentReport.safeParse(body);
    if (!parsedReport.success) {
      return json(
        {
          error: "invalid deployment report payload",
          issues: parsedReport.error.issues.map((i) => i.path.join(".")),
        },
        400,
      );
    }

    let result: Awaited<
      ReturnType<typeof ctx.runMutation<typeof internal.deployments.reportFromOidc>>
    >;
    try {
      result = await ctx.runMutation(internal.deployments.reportFromOidc, {
        githubRepositoryId: repositoryId,
        reportedAt,
        ...parsedReport.data,
      });
    } catch (error) {
      console.error("deployment report failed", error);
      return json({ error: "internal" }, 500);
    }
    if (!result.ok) {
      if ("reason" in result && result.reason === "preview_pr_mismatch") {
        return json(
          { error: "preview slug already bound to a different PR" },
          409,
        );
      }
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

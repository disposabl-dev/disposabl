"use node";

import { createHmac } from "node:crypto";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { createRemoteJWKSet, jwtVerify, SignJWT } from "jose";
import { v } from "convex/values";
import { internal } from "../_generated/api";
import { env, internalAction } from "../_generated/server";
import { ensurePreviewDeployment, ensureProductionDeployment, getProject } from "../apps/actions/convex";
import { githubAppToken, installationToken } from "../apps/actions/github";
import { request } from "../apps/actions/provider";
import { decryptConvexToken } from "../connections/actions/crypto";
import { deploymentIdentity, githubOidcIssuer, githubOidcJwks } from "./validation";

const audience = "https://www.disposabl.dev/github/convex";
export const relaySession = v.object({ session: v.string(), cloud: v.string(), site: v.string(), expiresAt: v.number() });
const githubKeys = createRemoteJWKSet(new URL(githubOidcJwks));
const response = v.object({ status: v.number(), body: v.string() });
type Result = { status: number; body: string };
const json = (value: unknown, status = 200): Result => ({ status, body: JSON.stringify(value) });
const error = (message: string, status: number) => json({ code: "DisposablRelay", message }, status);

function signingKey() {
  const key = Buffer.from(env.CONNECTIONS_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new Error("Convex connection encryption is unavailable.");
  return createHmac("sha256", key).update("disposabl-convex-ci-v1").digest();
}

export async function issueRelaySession(
  repositoryId: number, projectId: number, deployment: string, preview: boolean, sandboxMessage?: string,
) {
  const expiresAt = Date.now() + 15 * 60_000;
  const session = await new SignJWT({ repositoryId, projectId, deployment, preview, sandboxMessage })
    .setProtectedHeader({ alg: "HS256" }).setAudience(audience).setIssuer("disposabl-ci")
    .setExpirationTime(Math.floor(expiresAt / 1000)).sign(signingKey());
  return { session, cloud: `https://${deployment}.convex.cloud`, site: `https://${deployment}.convex.site`, expiresAt };
}

const deployPaths = new Set([
  "/api/get_config_hashes",
  "/api/deploy2/evaluate_schema",
  "/api/deploy2/evaluate_push",
  "/api/deploy2/start_push",
  "/api/deploy2/wait_for_schema",
  "/api/deploy2/finish_push",
  "/api/deploy2/report_push_completed",
]);
const hostingFunctions = new Set([
  "lib:getUrls", "lib:getCurrentDeployment", "lib:generateUploadUrls", "lib:stageAssets", "lib:publishDeployment",
  "lib:listPendingBlobCleanup", "lib:acknowledgeBlobCleanup", "lib:cleanupAbandonedStaging",
  "lib:cleanupUnreferencedStorage", "lib:cleanupPendingStorage", "lib:discardStagedDeployment",
  "lib:deleteUploadedFiles", "lib:queueBlobCleanup",
]);

export const authorize = internalAction({
  args: { token: v.string() },
  returns: response,
  handler: async (ctx, { token }): Promise<Result> => {
    const claims = await jwtVerify(token, githubKeys, { issuer: githubOidcIssuer, audience, algorithms: ["RS256"], requiredClaims: ["exp", "nbf"] })
      .then(({ payload }) => payload, () => null);
    const identity = claims && deploymentIdentity(claims);
    if (!identity) return error("Untrusted deployment workflow.", 401);
    const target = await ctx.runQuery(internal.deployments.internal.relayTarget, { repositoryId: identity.repositoryId });
    if (!target || claims?.repository !== `${target.githubOwner}/${target.githubRepoName}`)
      return error("Repository is not linked to an app with ready connections.", 404);
    try {
      if (identity.pullRequest) {
        const appToken = githubAppToken(env.DISPOSABL_GITHUB_APP_ID, env.DISPOSABL_GITHUB_APP_PRIVATE_KEY);
        const credential = await installationToken(appToken, Number(target.installationId), {
          repository_ids: [identity.repositoryId], permissions: { pull_requests: "read" },
        });
        const { head, state } = await request<{ head: { repo: { id: number } | null; ref: string }; state: string }>(
          "GitHub", credential.token, `/repos/${target.githubOwner}/${target.githubRepoName}/pulls/${identity.pullRequest}`,
        );
        if (state !== "open" || head.repo?.id !== identity.repositoryId || head.ref !== claims?.head_ref)
          return error("Preview deploys require a branch in the linked repository.", 403);
      }
      const oauth = decryptConvexToken(target.accessToken, target.userId, target.teamId);
      const project = await getProject(oauth, target.projectId, target.teamId);
      const deployment = identity.pullRequest
        ? await ensurePreviewDeployment(oauth, project.id, `pr-${identity.pullRequest}`)
        : await ensureProductionDeployment(oauth, project.id);
      return json(await issueRelaySession(identity.repositoryId, project.id, deployment, Boolean(identity.pullRequest)));
    } catch {
      return error("Could not authorize the linked Convex deployment. Check your provider connections and preview quota.", 502);
    }
  },
});

export const forward = internalAction({
  args: { token: v.string(), operation: v.string(), body: v.bytes(), compressed: v.boolean() },
  returns: response,
  handler: async (ctx, { token, operation, body, compressed }): Promise<Result> => {
    const claims = await jwtVerify(token, signingKey(), { issuer: "disposabl-ci", audience, algorithms: ["HS256"], requiredClaims: ["exp"] })
      .then(({ payload }) => payload, () => null);
    if (!claims || typeof claims.repositoryId !== "number" || typeof claims.deployment !== "string" ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(claims.deployment) || typeof claims.preview !== "boolean") return error("Invalid or expired deployment session.", 401);
    const sandboxMessage = typeof claims.sandboxMessage === "string" ? claims.sandboxMessage : undefined;
    if (sandboxMessage && !claims.preview) return error("Sandbox sessions are preview-only.", 403);
    const target = await ctx.runQuery(internal.deployments.internal.relayTarget, {
      repositoryId: claims.repositoryId, sandboxMessage, now: sandboxMessage ? Date.now() : undefined,
    });
    if (!target || target.projectId !== claims.projectId) return error("App connection changed. Restart the build.", 403);

    let payload: Record<string, unknown>;
    try {
      const bytes = Buffer.from(body);
      const value: unknown = JSON.parse((compressed ? brotliDecompressSync(bytes, { maxOutputLength: 16_000_000 }) : bytes).toString());
      if (!value || typeof value !== "object" || Array.isArray(value)) return error("Expected a JSON object.", 400);
      payload = value as Record<string, unknown>;
    } catch {
      return error("Invalid deployment request.", 400);
    }
    const oauth = decryptConvexToken(target.accessToken, target.userId, target.teamId);
    if (operation === "env") {
      const { name, value } = payload;
      const writable = typeof name === "string" && /^(APPDROP|EXACT_INSTALL)_(ANDROID|IOS|MACOS|LINUX|WINDOWS)$/.test(name);
      if (name === "PUBLIC_SITE_URL" && typeof value === "string" && /^https:\/\/[a-z0-9-]+\.disposabl\.xyz$/.test(value)) {
        await request({ deployment: claims.deployment }, oauth, "/update_environment_variables", { changes: [{ name, value }] });
        return json({ value });
      }
      const previewWritable = claims.preview && !sandboxMessage && (writable || name === "ANDROID_APK_SIGNING");
      if ((claims.preview && !previewWritable) || !(writable || name === "EXACT_UPDATE_SEED" || name === "ANDROID_APK_SIGNING"))
        return error("Environment variable is outside the deployment session.", 403);
      const deployment = { deployment: claims.deployment };
      if (value === undefined) {
        const { environmentVariables } = await request<{ environmentVariables: Record<string, string> }>(deployment, oauth, "/list_environment_variables");
        return json({ value: environmentVariables[name] ?? "" });
      }
      if (!(writable || previewWritable) || typeof value !== "string" || value.length > 8192) return error("Invalid environment update.", 400);
      await request(deployment, oauth, "/update_environment_variables", { changes: [{ name, value }] });
      return json({ value });
    }
    if (operation === "/api/function") {
      if (payload.componentPath !== "staticHosting" || typeof payload.path !== "string" || !hostingFunctions.has(payload.path))
        return error("Function is outside the deployment session.", 403);
    } else if (deployPaths.has(operation)) {
      payload.adminKey = oauth;
      if (operation === "/api/deploy2/wait_for_schema") payload.timeoutMs = 8000;
    } else {
      return error("Unsupported deployment operation.", 404);
    }
    const data = JSON.stringify(payload);
    const upstream = await fetch(`https://${claims.deployment}.convex.cloud${operation}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(90_000),
      headers: { Authorization: `Convex ${oauth}`, "Content-Type": "application/json", ...(compressed ? { "Content-Encoding": "br" } : {}) },
      body: compressed ? brotliCompressSync(data) : data,
    });
    const result = await upstream.text();
    if (result.length > 4_000_000 || result.includes(oauth)) return error("Invalid upstream deployment response.", 502);
    return { status: upstream.status, body: result };
  },
});

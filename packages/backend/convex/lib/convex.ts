import { ConvexError } from "convex/values";
import { z } from "zod/mini";
import type { Doc, Id } from "../_generated/dataModel";
import { keyBytes, sealSecret, unsealSecret } from "./crypto";
import { ensure, HttpError } from "./errors";
import { credentials, positiveId } from "./oauth";

const api = "https://api.convex.dev";
const team = z.object({ type: z.literal("teamToken"), teamId: positiveId });
type Team = NonNullable<Doc<"connections">["convex"]>;

export function convexConnectionUrl(state: string) {
  keyBytes();
  const { client_id, redirect_uri } = credentials("convex");
  const params = new URLSearchParams({ client_id, redirect_uri, response_type: "code", state });
  return `https://dashboard.convex.dev/oauth/authorize/team?${params}`;
}

async function convexJson(path: string, options: RequestInit) {
  const response = await fetch(api + path, { ...options, redirect: "error" }).catch(() => null);
  const unavailable = "Convex unavailable. Retry later.";
  const denied = path === "/oauth/token" ? [400, 401, 403] : [401, 403];
  if (denied.includes(response?.status ?? 0)) return null;
  ensure(response?.ok, unavailable, 502);
  const data = await response.json().catch(() => null);
  ensure(data, unavailable, 502);
  return data;
}

async function teamIdFor(token: string) {
  const data = await convexJson("/v1/token_details", { headers: { Authorization: `Bearer ${token}` } });
  return team.safeParse(data).data?.teamId;
}

export async function resolveConvexToken(userId: Id<"users">, { teamId, sealedAccessToken }: Team) {
  const token = await unsealSecret(userId, `convex:${teamId}`, sealedAccessToken);
  if (!token) return null;
  if ((await teamIdFor(token)) !== teamId) return null;
  return token;
}

export async function checkConvex(userId: Id<"users">, connection: Team) {
  const token = await resolveConvexToken(userId, connection);
  if (!token) return null;
  return {
    createConvexProject: (slug: string, feedbackKey?: string) =>
      createConvexProject(token, connection.teamId, slug, feedbackKey),
    deleteConvexProject: (projectId: number) => deleteConvexProject(token, projectId),
  };
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const body = new URLSearchParams({ ...credentials("convex"), grant_type: "authorization_code", code });
  const headers = { Accept: "application/json" };
  const response = await convexJson("/oauth/token", { method: "POST", body, headers });
  const token = response?.access_token;
  ensure(typeof token === "string", "Convex authorization failed.");
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  ensure(teamSlug, "Convex did not return a valid team token.");
  const teamId = await teamIdFor(token);
  ensure(teamId, "Authorize access to a Convex team.");
  const sealedAccessToken = await sealSecret(userId, `convex:${teamId}`, token);
  return { teamId, teamSlug, sealedAccessToken };
}

const deploymentNamePattern = /^[a-z0-9-]+$/;

async function createConvexProject(
  token: string,
  teamId: number,
  projectName: string,
  feedbackKey?: string,
) {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const response = await convexJson(`/v1/teams/${teamId}/create_project`, {
    method: "POST",
    headers,
    body: JSON.stringify({ projectName, deploymentType: "prod" }),
  });
  const projectId = positiveId.parse(response?.id ?? response?.projectId);
  let deploymentName =
    typeof response?.deploymentName === "string" && deploymentNamePattern.test(response.deploymentName)
      ? response.deploymentName
      : undefined;
  if (!deploymentName) {
    const deployment = await convexJson(`/v1/projects/${projectId}/deployment?defaultProd=true`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    ensure(
      typeof deployment?.name === "string" && deploymentNamePattern.test(deployment.name),
      "Convex did not return a production deployment name.",
      502,
    );
    deploymentName = deployment.name;
  }

  const [prod, preview] = await Promise.all([
    convexJson(`/v1/deployments/${deploymentName}/create_deploy_key`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "github-actions-production" }),
    }),
    convexJson(`/v1/projects/${projectId}/create_preview_deploy_key`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "github-actions-preview" }),
    }),
  ]);
  const deployKey = prod?.deployKey;
  ensure(
    typeof deployKey === "string" && deployKey.startsWith(`prod:${deploymentName}|`),
    "Convex did not issue a production deploy key.",
    502,
  );
  const previewDeployKey =
    typeof preview?.previewDeployKey === "string" &&
    /^preview:[^:\s]+:[^|\s]+\|[^|\s]+$/.test(preview.previewDeployKey)
      ? preview.previewDeployKey
      : undefined;
  if (feedbackKey) {
    const change = { name: "DISPOSABL_FEEDBACK_KEY", value: feedbackKey };
    await Promise.all([
      fetch(`https://${deploymentName}.convex.cloud/api/v1/update_environment_variables`, {
        method: "POST",
        headers: { Authorization: `Convex ${deployKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ changes: [change] }),
        redirect: "error",
      }).catch(() => null),
      fetch(`${api}/v1/projects/${projectId}/update_default_environment_variables`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          changes: [{ ...change, deploymentType: "preview", applyToExistingDeployments: true }],
        }),
        redirect: "error",
      }).catch(() => null),
    ]);
  }
  return {
    projectId,
    deploymentName,
    convexSiteUrl: `https://${deploymentName}.convex.site`,
    deployKey,
    previewDeployKey,
  };
}

async function deleteConvexProject(token: string, projectId: number) {
  const response = await fetch(`${api}/v1/projects/${projectId}/delete`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
  }).catch(() => null);
  const unavailable = "Convex unavailable. Retry later.";
  if (!response) throw new HttpError(unavailable, 502);
  if (response.status === 404) return false;
  if (response.status === 401 || response.status === 403) {
    throw new ConvexError("Convex denied deleting this project. Check your connected Convex team.");
  }
  if (response.status === 400) {
    const body = await response.text().catch(() => "");
    if (/not\s*found|already\s+deleted/i.test(body)) return false;
    throw new ConvexError("Convex rejected deleting this project.");
  }
  ensure(response.ok, unavailable, 502);
  return true;
}

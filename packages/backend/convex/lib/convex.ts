import { ConvexError } from "convex/values";
import { z } from "zod/mini";
import type { Doc, Id } from "../_generated/dataModel";
import { credentials, ensure, HttpError, keyBytes, positiveId, sealSecret, unsealSecret } from "./core";

const API = "https://api.convex.dev", TEAM = z.object({ type: z.literal("teamToken"), teamId: positiveId }), DEPLOY_RE = /^[a-z0-9-]+$/;
type Team = NonNullable<Doc<"connections">["convex"]>;

export const convexConnectionUrl = (state: string) => { keyBytes(); const { client_id, redirect_uri } = credentials("convex"); return `https://dashboard.convex.dev/oauth/authorize/team?${new URLSearchParams({ client_id, redirect_uri, response_type: "code", state })}`; };
async function convexJson(path: string, init: RequestInit) {
  const res = await fetch(API + path, { ...init, redirect: "error" }).catch(() => null);
  if ((path === "/oauth/token" ? [400, 401, 403] : [401, 403]).includes(res?.status ?? 0)) return null;
  if (!res?.ok) {
    let msg = "Convex unavailable. Retry later.";
    try { const p = JSON.parse((await res?.text().catch(() => "")) ?? "") as { message?: string }; if (p?.message) msg = p.message; } catch { /* ignore */ }
    if (res && res.status >= 400 && res.status < 500) throw new ConvexError(msg);
    throw new HttpError(msg, 502);
  }
  const data = await res.json().catch(() => null);
  ensure(data, "Convex unavailable. Retry later.", 502);
  return data;
}
const teamIdFor = async (token: string) => TEAM.safeParse(await convexJson("/v1/token_details", { headers: { Authorization: `Bearer ${token}` } })).data?.teamId;
export async function resolveConvexToken(userId: Id<"users">, { teamId, sealedAccessToken }: Team) { const token = await unsealSecret(userId, `convex:${teamId}`, sealedAccessToken); return token && (await teamIdFor(token)) === teamId ? token : null; }
export async function checkConvex(userId: Id<"users">, conn: Team) {
  const token = await resolveConvexToken(userId, conn);
  return token ? { createConvexProject: (slug: string, feedbackKey?: string) => createConvexProject(token, conn.teamId, slug, feedbackKey), deleteConvexProject: (projectId: number) => deleteConvexProject(token, projectId) } : null;
}
export async function verifyTeam(code: string, userId: Id<"users">) {
  const token = (await convexJson("/oauth/token", { method: "POST", body: new URLSearchParams({ ...credentials("convex"), grant_type: "authorization_code", code }), headers: { Accept: "application/json" } }))?.access_token;
  ensure(typeof token === "string", "Convex authorization failed.");
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1], teamId = teamSlug ? await teamIdFor(token) : undefined;
  ensure(teamSlug, "Convex did not return a valid team token.");
  ensure(teamId, "Authorize access to a Convex team.");
  return { teamId, teamSlug, sealedAccessToken: await sealSecret(userId, `convex:${teamId}`, token) };
}

async function createConvexProject(token: string, teamId: number, projectName: string, feedbackKey?: string) {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const res = await convexJson(`/v1/teams/${teamId}/create_project`, { method: "POST", headers, body: JSON.stringify({ projectName, deploymentType: "prod" }) });
  const projectId = positiveId.parse(res?.id ?? res?.projectId);
  let deploymentName = typeof res?.deploymentName === "string" && DEPLOY_RE.test(res.deploymentName) ? res.deploymentName : undefined;
  if (!deploymentName) { const dep = await convexJson(`/v1/projects/${projectId}/deployment?defaultProd=true`, { headers }); ensure(typeof dep?.name === "string" && DEPLOY_RE.test(dep.name), "Convex did not return a production deployment name.", 502); deploymentName = dep.name; }
  const [prod, preview] = await Promise.all([
    convexJson(`/v1/deployments/${deploymentName}/create_deploy_key`, { method: "POST", headers, body: JSON.stringify({ name: "github-actions-production" }) }),
    convexJson(`/v1/projects/${projectId}/create_preview_deploy_key`, { method: "POST", headers, body: JSON.stringify({ name: "github-actions-preview" }) }),
  ]);
  const deployKey = prod?.deployKey;
  ensure(typeof deployKey === "string" && deployKey.startsWith(`prod:${deploymentName}|`), "Convex did not issue a production deploy key.", 502);
  const previewDeployKey = typeof preview?.previewDeployKey === "string" && /^preview:[^:\s]+:[^|\s]+\|[^|\s]+$/.test(preview.previewDeployKey) ? preview.previewDeployKey : undefined;
  if (feedbackKey) {
    const change = { name: "DISPOSABL_FEEDBACK_KEY", value: feedbackKey };
    await Promise.all([
      fetch(`https://${deploymentName}.convex.cloud/api/v1/update_environment_variables`, { method: "POST", headers: { Authorization: `Convex ${deployKey}`, "Content-Type": "application/json" }, body: JSON.stringify({ changes: [change] }), redirect: "error" }).catch(() => null),
      fetch(`${API}/v1/projects/${projectId}/update_default_environment_variables`, { method: "POST", headers, body: JSON.stringify({ changes: [{ ...change, deploymentType: "preview", applyToExistingDeployments: true }] }), redirect: "error" }).catch(() => null),
    ]);
  }
  return { projectId, deploymentName, convexSiteUrl: `https://${deploymentName}.convex.site`, deployKey, previewDeployKey };
}

async function deleteConvexProject(token: string, projectId: number) {
  const res = await fetch(`${API}/v1/projects/${projectId}/delete`, { method: "POST", headers: { Authorization: `Bearer ${token}` }, redirect: "error" }).catch(() => null);
  if (!res) throw new HttpError("Convex unavailable. Retry later.", 502);
  if (res.status === 404) return false;
  if (res.status === 401 || res.status === 403) throw new ConvexError("Convex denied deleting this project.");
  if (res.status === 400) { if (/not\s*found|already\s+deleted/i.test(await res.text().catch(() => ""))) return false; throw new ConvexError("Convex rejected deleting this project."); }
  ensure(res.ok, "Convex unavailable. Retry later.", 502);
  return true;
}

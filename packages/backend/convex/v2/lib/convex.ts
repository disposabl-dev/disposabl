import { ConvexError } from "convex/values";
import { z } from "zod/mini";
import type { Doc, Id } from "../../_generated/dataModel";
import { credentials, ensure, HttpError, keyBytes, positiveId, sealSecret, unsealSecret } from "./core";
import { SCOPES } from "./crypto";
import type { SecretChange } from "./github";

const API = "https://api.convex.dev";
const TEAM = z.object({ type: z.literal("teamToken"), teamId: positiveId });
const DEPLOY_RE = /^[a-z0-9-]+$/;
const PROD_KEY_RE = /^prod:([a-z0-9-]+)\|[^|\s]+$/;
const SITE_ORIGIN_RE = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)?)\.convex\.site\/?$/i;
const PROJECT_LIMIT_RE =
  /project.*limit|projects.*limit|limit.*project|max(?:imum)?\s*(?:number\s*of\s*)?projects|too many projects|quota|40 projects/i;

export type ConvexErrorCode = "convex_auth_revoked" | "convex_project_limit" | "convex_permission_denied" | "convex_error";
export type ConvexProjectInfo = { teamId: number; projectId: number; deploymentName: string; siteUrl: string };
export type ConvexResult<T> =
  | { ok: true; data: T }
  | { ok: false; errorCode: ConvexErrorCode; message: string; status?: number };

export const CONVEX_FREE_PROJECT_LIMIT = 40;
export const convexConnectionKey = (conn: Doc<"v2Connections">["convex"]) => conn?.accessToken;

export const convexConnectionUrl = (state: string) => {
  keyBytes();
  const { client_id, redirect_uri } = credentials("convex");
  return `https://dashboard.convex.dev/oauth/authorize/team?${new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    state,
  })}`;
};

export const convexFlowUrl = (state: string) => ({ url: convexConnectionUrl(state) });

export function appConvex(app: Doc<"v2Apps">) {
  return "convex" in app.state ? app.state.convex : undefined;
}

function parseConvexError(raw: string, status: number): { code?: string; message: string } {
  if (!raw.trim()) return { message: `HTTP ${status}` };
  try {
    const p = JSON.parse(raw) as { code?: unknown; message?: unknown; error?: unknown };
    const code = typeof p.code === "string" && p.code.trim() ? p.code.trim() : undefined;
    const message =
      (typeof p.message === "string" && p.message.trim()) ||
      (typeof p.error === "string" && p.error.trim()) ||
      raw.slice(0, 300);
    return { code, message };
  } catch {
    return { message: raw.slice(0, 300) };
  }
}

async function convexOAuthJson(path: string, init: RequestInit) {
  const res = await fetch(API + path, { ...init, redirect: "error" }).catch(() => null);
  if ((path === "/oauth/token" ? [400, 401, 403] : [401, 403]).includes(res?.status ?? 0)) return null;
  if (!res?.ok) {
    const msg = res ? parseConvexError(await res.text().catch(() => ""), res.status).message : "Convex unavailable. Retry later.";
    if (res && res.status >= 400 && res.status < 500) throw new ConvexError(msg);
    throw new HttpError(msg, 502);
  }
  const data = await res.json().catch(() => null);
  ensure(data, "Convex unavailable. Retry later.", 502);
  return data;
}

const teamIdFor = async (token: string) =>
  TEAM.safeParse(await convexOAuthJson("/v1/token_details", { headers: { Authorization: `Bearer ${token}` } })).data?.teamId;

export async function resolveConvexToken(userId: Id<"users">, { teamId, accessToken }: NonNullable<Doc<"v2Connections">["convex"]>) {
  const token = await unsealSecret(userId, `convex:${teamId}`, accessToken);
  return token && (await teamIdFor(token)) === teamId ? token : null;
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const token = (
    await convexOAuthJson("/oauth/token", {
      method: "POST",
      body: new URLSearchParams({ ...credentials("convex"), grant_type: "authorization_code", code }),
      headers: { Accept: "application/json" },
    })
  )?.access_token;
  ensure(typeof token === "string", "Convex authorization failed.");
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  const teamId = teamSlug ? await teamIdFor(token) : undefined;
  ensure(teamSlug, "Convex did not return a valid team token.");
  ensure(teamId, "Authorize access to a Convex team.");
  return { teamId, teamSlug, accessToken: await sealSecret(userId, `convex:${teamId}`, token) };
}

async function convexApi<T>(path: string, init: RequestInit): Promise<ConvexResult<T>> {
  const res = await fetch(API + path, { ...init, redirect: "error" }).catch(() => null);
  if (!res) throw new HttpError("Convex Management API unavailable.", 502);
  if (res.status === 429 || res.status >= 500) {
    const err = parseConvexError(await res.text().catch(() => ""), res.status);
    throw new HttpError(`Convex Management API failed (HTTP ${res.status}): ${err.message}`, 502);
  }
  if (!res.ok) {
    const { code, message } = parseConvexError(await res.text().catch(() => ""), res.status);
    const tagged = code ? `${code}: ${message}` : message;
    if (res.status === 401) {
      return {
        ok: false,
        errorCode: "convex_auth_revoked",
        message: `Convex authorization expired (${tagged}). Reconnect Convex via v2/connections/startFlow.`,
        status: res.status,
      };
    }
    if (res.status === 402 || PROJECT_LIMIT_RE.test(tagged)) {
      return {
        ok: false,
        errorCode: "convex_project_limit",
        message: `Convex project limit reached (${tagged}). Delete an unused Convex project or upgrade your Convex plan, then call retryCreate to resume.`,
        status: res.status,
      };
    }
    if (res.status === 403) {
      return {
        ok: false,
        errorCode: "convex_permission_denied",
        message: `Convex denied the request (${tagged}). Verify your Convex team access or reconnect via v2/connections/startFlow.`,
        status: res.status,
      };
    }
    return {
      ok: false,
      errorCode: "convex_error",
      message: `Convex rejected the request (HTTP ${res.status}): ${tagged}`,
      status: res.status,
    };
  }
  const data = (await res.json().catch(() => null)) as T | null;
  if (data === null) throw new HttpError("Convex returned an invalid JSON response.", 502);
  return { ok: true, data };
}

export async function verifyConvexToken(
  userId: Id<"users">,
  conn: NonNullable<Doc<"v2Connections">["convex"]>,
): Promise<ConvexResult<string>> {
  const token = await unsealSecret(userId, `convex:${conn.teamId}`, conn.accessToken);
  if (!token) {
    return {
      ok: false,
      errorCode: "convex_auth_revoked",
      message: "Saved Convex credentials could not be read. Reconnect Convex via v2/connections/startFlow.",
    };
  }
  const details = await convexApi<unknown>("/v1/token_details", { headers: { Authorization: `Bearer ${token}` } });
  if (!details.ok) {
    return details.errorCode === "convex_permission_denied"
      ? { ok: false, errorCode: "convex_auth_revoked", message: details.message }
      : details;
  }
  if (TEAM.safeParse(details.data).data?.teamId !== conn.teamId) {
    return {
      ok: false,
      errorCode: "convex_auth_revoked",
      message: "Convex team token no longer matches the connected team. Reconnect Convex via v2/connections/startFlow.",
    };
  }
  return { ok: true, data: token };
}

async function resolveDeploymentName(token: string, projectId: number, initial?: unknown): Promise<ConvexResult<string>> {
  if (typeof initial === "string" && DEPLOY_RE.test(initial)) return { ok: true, data: initial };
  const dep = await convexApi<{ name?: unknown }>(`/v1/projects/${projectId}/deployment?defaultProd=true`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!dep.ok) return dep;
  if (typeof dep.data.name !== "string" || !DEPLOY_RE.test(dep.data.name)) {
    throw new HttpError("Convex did not return a valid production deployment name.", 502);
  }
  return { ok: true, data: dep.data.name };
}

function extractProjectRows(data: unknown): { rows: unknown[]; hasMore: boolean } {
  if (Array.isArray(data)) return { rows: data, hasMore: false };
  if (typeof data === "object" && data !== null) {
    const rec = data as { items?: unknown; projects?: unknown; pagination?: { hasMore?: unknown } };
    const rows = Array.isArray(rec.items) ? rec.items : Array.isArray(rec.projects) ? rec.projects : [];
    return { rows, hasMore: Boolean(rec.pagination?.hasMore) };
  }
  return { rows: [], hasMore: false };
}

export async function countConvexTeamProjects(
  token: string,
  teamId: number,
): Promise<{ count: number; hasMore: boolean } | null> {
  try {
    const listed = await convexApi<unknown>(`/v1/teams/${teamId}/projects?limit=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    });
    if (!listed.ok) return null;
    const { rows, hasMore } = extractProjectRows(listed.data);
    return { count: rows.length, hasMore };
  } catch {
    return null;
  }
}

export async function findExistingConvexProject(
  token: string,
  teamId: number,
  slug: string,
  createdAfterMs: number,
  excludeProjectIds: ReadonlySet<number>,
): Promise<ConvexProjectInfo | null> {
  const listed = await convexApi<unknown>(`/v1/teams/${teamId}/projects`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
  });
  if (!listed.ok) return null;
  const { rows } = extractProjectRows(listed.data);
  const target = slug.toLowerCase();
  const match = rows.find((item) => {
    if (!item || typeof item !== "object") return false;
    const rec = item as { id?: unknown; name?: unknown; slug?: unknown; createTime?: unknown };
    const id = positiveId.safeParse(rec.id).data;
    if (!id || excludeProjectIds.has(id)) return false;
    const nameMatch =
      (typeof rec.name === "string" && rec.name.toLowerCase() === target) ||
      (typeof rec.slug === "string" && rec.slug.toLowerCase() === target);
    if (!nameMatch) return false;
    const createdMs = typeof rec.createTime === "number" ? (rec.createTime < 1e12 ? rec.createTime * 1000 : rec.createTime) : undefined;
    if (createdMs !== undefined && createdMs < createdAfterMs - 5_000) return false;
    return true;
  }) as { id: number } | undefined;
  if (!match) return null;
  const dep = await resolveDeploymentName(token, match.id);
  if (!dep.ok) return null;
  return { teamId, projectId: match.id, deploymentName: dep.data, siteUrl: `https://${dep.data}.convex.site` };
}

export async function resolveConvexProject(
  token: string,
  teamId: number,
  projectId: number,
  initialDeployment?: unknown,
): Promise<ConvexResult<ConvexProjectInfo>> {
  const dep = await resolveDeploymentName(token, projectId, initialDeployment);
  if (!dep.ok) return dep;
  return { ok: true, data: { teamId, projectId, deploymentName: dep.data, siteUrl: `https://${dep.data}.convex.site` } };
}

export async function createConvexProject(
  token: string,
  teamId: number,
  slug: string,
): Promise<ConvexResult<{ projectId: number; deploymentName?: string }>> {
  const created = await convexApi<{ id?: unknown; projectId?: unknown; deploymentName?: unknown }>(`/v1/teams/${teamId}/create_project`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ projectName: slug, deploymentType: "prod" }),
  });
  if (!created.ok) return created;
  const projectId = positiveId.safeParse(created.data.id ?? created.data.projectId).data;
  if (!projectId) throw new HttpError("Convex did not return a valid project ID.", 502);
  const deploymentName = typeof created.data.deploymentName === "string" && DEPLOY_RE.test(created.data.deploymentName)
    ? created.data.deploymentName
    : undefined;
  return { ok: true, data: { projectId, ...(deploymentName ? { deploymentName } : {}) } };
}

export async function mintConvexDeployKeys(
  token: string,
  convex: ConvexProjectInfo,
  opts: { prod: boolean; preview: boolean },
): Promise<ConvexResult<{ deployKey?: string; previewDeployKey?: string }>> {
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const [prod, preview] = await Promise.all([
    opts.prod
      ? convexApi<{ deployKey?: unknown }>(`/v1/deployments/${convex.deploymentName}/create_deploy_key`, {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "github-actions-production" }),
        })
      : null,
    opts.preview
      ? convexApi<{ previewDeployKey?: unknown }>(`/v1/projects/${convex.projectId}/create_preview_deploy_key`, {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "github-actions-preview" }),
        })
      : null,
  ]);
  if (prod && !prod.ok) return prod;
  if (preview && !preview.ok && preview.errorCode === "convex_auth_revoked") return preview;
  let deployKey: string | undefined;
  if (prod?.ok) {
    if (typeof prod.data.deployKey !== "string" || !prod.data.deployKey.startsWith(`prod:${convex.deploymentName}|`)) {
      throw new HttpError("Convex did not issue a valid production deploy key.", 502);
    }
    deployKey = prod.data.deployKey;
  }
  let previewDeployKey: string | undefined;
  if (preview?.ok) {
    if (typeof preview.data.previewDeployKey !== "string" || !/^preview:[^:\s]+:[^|\s]+\|[^|\s]+$/.test(preview.data.previewDeployKey)) {
      throw new HttpError("Convex did not issue a valid preview deploy key.", 502);
    }
    previewDeployKey = preview.data.previewDeployKey;
  }
  return { ok: true, data: { deployKey, previewDeployKey } };
}

function cloudUrlFromSiteUrl(siteUrl: string): string {
  const match = SITE_ORIGIN_RE.exec(siteUrl.trim());
  if (!match) throw new ConvexError("Invalid Convex preview deployment URL.");
  return `https://${match[1].toLowerCase()}.convex.cloud`;
}

async function setConvexPreviewDeploymentPaused(
  userId: Id<"users">,
  conn: NonNullable<Doc<"v2Connections">["convex"]>,
  projectId: number,
  siteUrl: string,
  paused: boolean,
): Promise<void> {
  const expectedCloudUrl = cloudUrlFromSiteUrl(siteUrl);
  const tokenRes = await verifyConvexToken(userId, conn);
  if (!tokenRes.ok) throw new ConvexError(`[${tokenRes.errorCode}] ${tokenRes.message}`);

  const listed = await convexApi<unknown>(`/v1/projects/${projectId}/list_deployments?deploymentType=preview`, {
    headers: { Authorization: `Bearer ${tokenRes.data}`, Accept: "application/json" },
  });
  if (!listed.ok) {
    if (paused && listed.status === 404) return;
    throw new ConvexError(`[${listed.errorCode}] ${listed.message}`);
  }
  const rows = Array.isArray(listed.data) ? listed.data : [];
  const hostPrefix = expectedCloudUrl.slice("https://".length, -".convex.cloud".length);
  const matched = rows.find((item) => {
    if (!item || typeof item !== "object") return false;
    const rec = item as {
      projectId?: unknown;
      deploymentType?: unknown;
      kind?: unknown;
      name?: unknown;
      deploymentUrl?: unknown;
    };
    if (rec.projectId !== projectId || rec.deploymentType !== "preview") return false;
    if (rec.kind !== undefined && rec.kind !== "cloud") return false;
    if (typeof rec.deploymentUrl === "string") {
      return rec.deploymentUrl.trim().replace(/\/+$/, "").toLowerCase() === expectedCloudUrl;
    }
    return typeof rec.name === "string" && rec.name.trim().toLowerCase() === hostPrefix;
  }) as { deploymentUrl?: string } | undefined;

  if (!matched) {
    if (paused) return;
    throw new ConvexError(
      "Convex preview deployment not found in this app's project. Push a commit or re-run the preview workflow to recreate it.",
    );
  }

  const targetOrigin =
    typeof matched.deploymentUrl === "string" &&
    /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.cloud\/?$/i.test(matched.deploymentUrl.trim())
      ? matched.deploymentUrl.trim().replace(/\/+$/, "")
      : expectedCloudUrl;
  const endpoint = `${targetOrigin}/api/v1/${paused ? "pause_deployment" : "unpause_deployment"}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { Authorization: `Convex ${tokenRes.data}` },
    redirect: "error",
  }).catch(() => null);
  if (!res) throw new HttpError("Convex deployment API unavailable.", 502);
  if (res.status === 429 || res.status >= 500) {
    const err = parseConvexError(await res.text().catch(() => ""), res.status);
    throw new HttpError(`Convex deployment API failed (HTTP ${res.status}): ${err.message}`, 502);
  }
  if (!res.ok) {
    const { code, message } = parseConvexError(await res.text().catch(() => ""), res.status);
    const tagged = code ? `${code}: ${message}` : message;
    if (res.status === 401) {
      throw new ConvexError(`Convex authorization expired (${tagged}). Reconnect Convex via v2/connections/startFlow.`);
    }
    if (res.status === 404) {
      if (paused) return;
      throw new ConvexError("Convex preview deployment no longer exists. Push a commit or re-run the preview workflow to recreate it.");
    }
    throw new ConvexError(`Convex rejected ${paused ? "pausing" : "resuming"} the preview deployment (HTTP ${res.status}): ${tagged}`);
  }
}

export const pauseConvexDeployment = (
  userId: Id<"users">,
  conn: NonNullable<Doc<"v2Connections">["convex"]>,
  projectId: number,
  siteUrl: string,
) => setConvexPreviewDeploymentPaused(userId, conn, projectId, siteUrl, true);

export const unpauseConvexDeployment = (
  userId: Id<"users">,
  conn: NonNullable<Doc<"v2Connections">["convex"]>,
  projectId: number,
  siteUrl: string,
) => setConvexPreviewDeploymentPaused(userId, conn, projectId, siteUrl, false);

export async function deleteConvexProject(
  userId: Id<"users">,
  conn: NonNullable<Doc<"v2Connections">["convex"]>,
  projectId: number,
  hooks?: { beforeDelete?: () => Promise<void>; onAmbiguous?: () => Promise<void> },
): Promise<boolean> {
  const tokenRes = await verifyConvexToken(userId, conn);
  if (!tokenRes.ok) throw new ConvexError(`[${tokenRes.errorCode}] ${tokenRes.message}`);
  await hooks?.beforeDelete?.();
  const res = await fetch(`${API}/v1/projects/${projectId}/delete`, {
    method: "POST",
    headers: { Authorization: `Bearer ${tokenRes.data}` },
    redirect: "error",
  }).catch(() => null);
  if (!res) {
    await hooks?.onAmbiguous?.();
    throw new HttpError("Convex Management API unavailable.", 502);
  }
  if (res.status === 404) return false;
  if (res.status === 429 || res.status >= 500) {
    await hooks?.onAmbiguous?.();
    const err = parseConvexError(await res.text().catch(() => ""), res.status);
    throw new HttpError(`Convex Management API failed (HTTP ${res.status}): ${err.message}`, 502);
  }
  if (!res.ok) {
    const { code, message } = parseConvexError(await res.text().catch(() => ""), res.status);
    const tagged = code ? `${code}: ${message}` : message;
    if (res.status === 400 && /not\s*found|already\s+deleted/i.test(tagged)) return false;
    if (res.status === 401) {
      throw new ConvexError(`Convex authorization expired (${tagged}). Reconnect Convex via v2/connections/startFlow.`);
    }
    throw new ConvexError(`Convex rejected deleting project ${projectId} (HTTP ${res.status}): ${tagged}`);
  }
  return true;
}

export async function updateConvexDeploymentEnvVars(
  deployKey: string,
  changes: Array<{ name: string; value: string | null }>,
) {
  if (!changes.length) return;
  const match = PROD_KEY_RE.exec(deployKey.trim());
  ensure(match?.[1], "Expected a Convex production deploy key (prod:<deployment>|<token>).", 400);
  const deploymentName = match[1];
  const res = await fetch(`https://${deploymentName}.convex.cloud/api/v1/update_environment_variables`, {
    method: "POST",
    headers: { Authorization: `Convex ${deployKey.trim()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ changes }),
    redirect: "error",
  }).catch(() => null);
  if (!res) throw new HttpError("Convex deployment unavailable. Retry later.", 502);
  if (res.status === 401 || res.status === 403) {
    throw new ConvexError("Convex rejected the production deploy key.");
  }
  if (!res.ok) {
    const msg = parseConvexError(await res.text().catch(() => ""), res.status).message;
    if (res.status >= 400 && res.status < 500) throw new ConvexError(msg);
    throw new HttpError(msg, 502);
  }
}

export async function resolveDeployKey(
  userId: Id<"users">,
  app: Doc<"v2Apps">,
  account: Doc<"v2Connections"> | null,
  secrets: Doc<"v2AppSecrets">[],
): Promise<string> {
  const keyRow = secrets.find((s) => s.name === "CONVEX_DEPLOY_KEY");
  const fromSecret = keyRow ? await unsealSecret(userId, SCOPES.appSecret(app._id, "CONVEX_DEPLOY_KEY"), keyRow.value) : null;
  if (fromSecret) return fromSecret;

  if (account?.convex) {
    const cx = appConvex(app);
    if (cx) {
      const tokenRes = await verifyConvexToken(userId, account.convex);
      if (tokenRes.ok) {
        const minted = await mintConvexDeployKeys(tokenRes.data, cx, { prod: true, preview: false });
        if (minted.ok && minted.data.deployKey) return minted.data.deployKey;
      }
    }
  }
  throw new ConvexError("Connect Convex or store CONVEX_DEPLOY_KEY to sync Convex environment variables.");
}

export async function syncConvexEnvVars(
  userId: Id<"users">,
  app: Doc<"v2Apps">,
  account: Doc<"v2Connections"> | null,
  secrets: Doc<"v2AppSecrets">[],
  changes: SecretChange[],
): Promise<string[]> {
  if (!changes.length) return [];
  await updateConvexDeploymentEnvVars(await resolveDeployKey(userId, app, account, secrets), changes);
  return changes.map((c) => c.name);
}

// --- Custom Domains (Convex Management API) ---

export type ConvexRequestDestination = "convexSite" | "convexCloud";

export type ConvexCustomDomain = {
  creationTime: number;
  deploymentName: string;
  requestDestination: ConvexRequestDestination;
  domain: string;
  verificationTime: number | null;
};

export type ConvexDomainOpResult<T = true> =
  | { ok: true; data: T }
  | { ok: false; proPlanRequired: boolean; authRevoked: boolean; reason: string };

const CONVEX_SITE_HOST_RE = /^https:\/\/([a-z0-9-]+)\.convex\.site\/?$/i;
const PRO_PLAN_ERROR_RE =
  /\b(pro\s*plan|professional|upgrade|plan\s+required|subscription|billing|custom\s+domains?\s+(are|is)\s+(only|not)\s+(available|enabled|supported)|requires?\s+a?\s*(paid|pro))\b/i;

export function deploymentNameFromSiteUrl(convexSiteUrl?: string): string | null {
  if (!convexSiteUrl) return null;
  const m = CONVEX_SITE_HOST_RE.exec(convexSiteUrl.trim());
  return m?.[1] && DEPLOY_RE.test(m[1]) ? m[1] : null;
}

export async function resolveAppDeploymentName(
  _token: string,
  app: Doc<"v2Apps">,
): Promise<ConvexResult<string>> {
  const cx = appConvex(app);
  if (!cx) {
    return {
      ok: false,
      errorCode: "convex_error",
      message: "App is still provisioning its Convex deployment. Wait until the app is ready before linking a domain.",
    };
  }
  return { ok: true, data: cx.deploymentName };
}

async function parseDomainError(res: Response, fallback: string): Promise<string> {
  const text = await res.text().catch(() => "");
  if (!text) return fallback;
  const parsed = parseConvexError(text, res.status);
  return parsed.message || fallback;
}

function domainFailure(res: Response, reason: string): { ok: false; proPlanRequired: boolean; authRevoked: boolean; reason: string } {
  const authRevoked = res.status === 401;
  const proPlanRequired =
    res.status === 402 || ((res.status === 400 || res.status === 403) && PRO_PLAN_ERROR_RE.test(reason));
  return { ok: false, proPlanRequired, authRevoked, reason };
}

export async function listConvexCustomDomains(
  token: string,
  deploymentName: string,
): Promise<ConvexDomainOpResult<ConvexCustomDomain[]>> {
  const res = await fetch(`${API}/v1/deployments/${encodeURIComponent(deploymentName)}/custom_domains`, {
    method: "GET",
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, authRevoked: false, reason: "Convex API unavailable." };
  if (!res.ok) return domainFailure(res, await parseDomainError(res, `Convex returned HTTP ${res.status}.`));
  const data = (await res.json().catch(() => null)) as { domains?: unknown } | null;
  const domains = Array.isArray(data?.domains)
    ? data.domains.filter(
        (item): item is ConvexCustomDomain =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as ConvexCustomDomain).domain === "string" &&
          typeof (item as ConvexCustomDomain).deploymentName === "string",
      )
    : [];
  return { ok: true, data: domains };
}

export async function createConvexCustomDomain(
  token: string,
  deploymentName: string,
  domain: string,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexDomainOpResult<{ alreadyExists: boolean }>> {
  const res = await fetch(`${API}/v1/deployments/${encodeURIComponent(deploymentName)}/create_custom_domain`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ domain, requestDestination }),
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, authRevoked: false, reason: "Convex API unavailable." };
  if (res.ok) return { ok: true, data: { alreadyExists: false } };
  const reason = await parseDomainError(res, `Convex rejected custom domain (HTTP ${res.status}).`);
  if (/already\s+(exists|configured|added|registered)/i.test(reason)) {
    return { ok: true, data: { alreadyExists: true } };
  }
  return domainFailure(res, reason);
}

export async function validateConvexCustomDomains(
  token: string,
  deploymentName: string,
): Promise<ConvexDomainOpResult<true>> {
  const res = await fetch(`${API}/v1/deployments/${encodeURIComponent(deploymentName)}/validate_custom_domains`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, authRevoked: false, reason: "Convex API unavailable." };
  if (res.ok) return { ok: true, data: true };
  return domainFailure(res, await parseDomainError(res, `Convex domain validation failed (HTTP ${res.status}).`));
}

export async function deleteConvexCustomDomain(
  token: string,
  deploymentName: string,
  domain: string,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexDomainOpResult<true>> {
  const res = await fetch(`${API}/v1/deployments/${encodeURIComponent(deploymentName)}/delete_custom_domain`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ domain, requestDestination }),
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, authRevoked: false, reason: "Convex API unavailable." };
  if (res.ok || res.status === 404) return { ok: true, data: true };
  const reason = await parseDomainError(res, `Convex could not delete domain (HTTP ${res.status}).`);
  if (/not\s*found|does\s+not\s+exist/i.test(reason)) return { ok: true, data: true };
  return domainFailure(res, reason);
}

/**
 * Updates a deployment's canonical CONVEX_SITE_URL (or CONVEX_CLOUD_URL) via Convex Deployment API
 * using the user's OAuth Team Token (`Authorization: Convex <token>`).
 */
export async function updateConvexCanonicalUrl(
  token: string,
  deploymentName: string,
  url: string | null,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexDomainOpResult<true>> {
  const res = await fetch(`https://${encodeURIComponent(deploymentName)}.convex.cloud/api/v1/update_canonical_url`, {
    method: "POST",
    headers: { Authorization: `Convex ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requestDestination, ...(url !== null ? { url } : {}) }),
    redirect: "error",
  }).catch(() => null);
  if (!res) return { ok: false, proPlanRequired: false, authRevoked: false, reason: "Convex deployment API unavailable." };
  if (res.ok) return { ok: true, data: true };
  return domainFailure(res, await parseDomainError(res, `Convex canonical URL update failed (HTTP ${res.status}).`));
}

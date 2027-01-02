import { ConvexError } from "convex/values";
import { z } from "zod/mini";
import type { Doc, Id } from "../_generated/dataModel";
import { credentials, ensure, HttpError, positiveId, sealSecret, unsealSecret } from "./core";
import { SCOPES } from "./crypto";
import type { SecretChange } from "./github";
import { bearerHeaders, oauthFlowUrl, postOAuthToken, timedFetch } from "./oauth";

const API = "https://api.convex.dev",
  TEAM = z.object({ type: z.literal("teamToken"), teamId: positiveId });
const DEPLOY_RE = /^[a-z0-9-]+$/,
  PROD_KEY_RE = /^prod:([a-z0-9-]+)\|[^|\s]+$/;
const SITE_ORIGIN_RE = /^https:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)?)\.convex\.site\/?$/i;
const CLOUD_ORIGIN_RE = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)?\.convex\.cloud\/?$/i;
const PROJECT_LIMIT_RE =
  /project.*limit|projects.*limit|limit.*project|max(?:imum)?\s*(?:number\s*of\s*)?projects|too many projects|quota|40 projects/i;
const PRO_PLAN_ERROR_RE =
  /\b(pro\s*plan|professional|upgrade|plan\s+required|subscription|billing|custom\s+domains?\s+(are|is)\s+(only|not)\s+(available|enabled|supported)|log\s*streams?\s+(are|is)\s+(only|not)|exception\s+reporting\s+(is|are)\s+only|requires?\s+a?\s*(paid|pro))\b/i;

export type ConvexErrorCode =
  "convex_auth_revoked" | "convex_project_limit" | "convex_permission_denied" | "convex_error";
export type ConvexProjectInfo = {
  teamId: number;
  projectId: number;
  deploymentName: string;
  siteUrl: string;
};
export type ConvexResult<T> =
  | { ok: true; data: T }
  | { ok: false; errorCode: ConvexErrorCode; message: string; status?: number };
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

export const CONVEX_FREE_PROJECT_LIMIT = 40;
export const convexConnectionKey = (conn: Doc<"connections">["convex"]) => conn?.accessToken;
export const appConvex = (app: Doc<"apps">) =>
  "convex" in app.state ? app.state.convex : undefined;
export const convexFlowUrl = (state: string) =>
  oauthFlowUrl("convex", "https://dashboard.convex.dev/oauth/authorize/team", state);

function parseConvexError(raw: string, status: number): { code?: string; message: string } {
  if (!raw.trim()) return { message: `HTTP ${status}` };
  try {
    const p = JSON.parse(raw) as { code?: unknown; message?: unknown; error?: unknown };
    return {
      code: typeof p.code === "string" && p.code.trim() ? p.code.trim() : undefined,
      message:
        (typeof p.message === "string" && p.message.trim()) ||
        (typeof p.error === "string" && p.error.trim()) ||
        raw.slice(0, 300),
    };
  } catch {
    return { message: raw.slice(0, 300) };
  }
}
const readTaggedError = async (res: Response) => {
  const { code, message } = parseConvexError(await res.text().catch(() => ""), res.status);
  return { message, tagged: code ? `${code}: ${message}` : message };
};
const convexAuthExpiredMsg = (tagged: string) =>
  `Convex authorization expired (${tagged}). Reconnect Convex via connections/startFlow.`;

async function checkConvexFailure(
  res: Response | null,
  apiLabel: string,
  onAmbiguous?: () => Promise<void>,
): Promise<{ status: number; message: string; tagged: string } | null> {
  if (!res) {
    await onAmbiguous?.();
    throw new HttpError(`${apiLabel} unavailable.`, 502);
  }
  if (res.ok) return null;
  const { message, tagged } = await readTaggedError(res);
  if (res.status === 429 || res.status >= 500) {
    await onAmbiguous?.();
    throw new HttpError(`${apiLabel} failed (HTTP ${res.status}): ${message}`, 502);
  }
  return { status: res.status, message, tagged };
}

export async function verifyTeam(code: string, userId: Id<"users">) {
  const tokens = await postOAuthToken({
    url: `${API}/oauth/token`,
    body: new URLSearchParams({
      ...credentials("convex"),
      grant_type: "authorization_code",
      code,
    }),
    providerLabel: "Convex",
  });
  ensure(tokens, "Convex authorization failed.");
  const token = tokens.accessToken;
  const teamSlug = /^team:([a-zA-Z0-9_-]+)\|[^|\s]+$/.exec(token)?.[1];
  ensure(teamSlug, "Convex did not return a valid team token.");
  const details = await convexApi<unknown>("/v1/token_details", token, undefined, 15_000);
  if (!details.ok && details.status !== 401 && details.status !== 403)
    throw new ConvexError(details.message);
  const teamId = details.ok ? TEAM.safeParse(details.data).data?.teamId : undefined;
  ensure(teamId, "Authorize access to a Convex team.");
  return { teamId, teamSlug, accessToken: await sealSecret(userId, `convex:${teamId}`, token) };
}

async function convexApi<T>(
  path: string,
  token: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<ConvexResult<T>> {
  const hasBody = body !== undefined;
  const res = await timedFetch(
    API + path,
    {
      headers: bearerHeaders(token, hasBody),
      ...(hasBody && { method: "POST", body: JSON.stringify(body) }),
    },
    timeoutMs,
  );
  const err = await checkConvexFailure(res, "Convex Management API");
  if (err) {
    if (err.status === 401)
      return {
        ok: false,
        errorCode: "convex_auth_revoked",
        status: err.status,
        message: convexAuthExpiredMsg(err.tagged),
      };
    if (err.status === 402 || PROJECT_LIMIT_RE.test(err.tagged))
      return {
        ok: false,
        errorCode: "convex_project_limit",
        status: err.status,
        message: `Convex project limit reached (${err.tagged}). Delete an unused Convex project or upgrade your Convex plan, then call retryCreate to resume.`,
      };
    if (err.status === 403)
      return {
        ok: false,
        errorCode: "convex_permission_denied",
        status: err.status,
        message: `Convex denied the request (${err.tagged}). Verify your Convex team access or reconnect via connections/startFlow.`,
      };
    return {
      ok: false,
      errorCode: "convex_error",
      status: err.status,
      message: `Convex rejected the request (HTTP ${err.status}): ${err.tagged}`,
    };
  }
  const data = (await res!.json().catch(() => null)) as T | null;
  if (data === null) throw new HttpError("Convex returned an invalid JSON response.", 502);
  return { ok: true, data };
}

export async function verifyConvexToken(
  userId: Id<"users">,
  conn: NonNullable<Doc<"connections">["convex"]>,
): Promise<ConvexResult<string>> {
  const token = await unsealSecret(userId, `convex:${conn.teamId}`, conn.accessToken);
  if (!token)
    return {
      ok: false,
      errorCode: "convex_auth_revoked",
      message:
        "Saved Convex credentials could not be read. Reconnect Convex via connections/startFlow.",
    };
  const details = await convexApi<unknown>("/v1/token_details", token);
  if (!details.ok)
    return details.errorCode === "convex_permission_denied"
      ? { ok: false, errorCode: "convex_auth_revoked", message: details.message }
      : details;
  if (TEAM.safeParse(details.data).data?.teamId !== conn.teamId)
    return {
      ok: false,
      errorCode: "convex_auth_revoked",
      message:
        "Convex team token no longer matches the connected team. Reconnect Convex via connections/startFlow.",
    };
  return { ok: true, data: token };
}

async function resolveDeploymentName(
  token: string,
  projectId: number,
  initial?: unknown,
): Promise<ConvexResult<string>> {
  if (typeof initial === "string" && DEPLOY_RE.test(initial)) return { ok: true, data: initial };
  const dep = await convexApi<{ name?: unknown }>(
    `/v1/projects/${projectId}/deployment?defaultProd=true`,
    token,
  );
  if (!dep.ok) return dep;
  if (typeof dep.data.name !== "string" || !DEPLOY_RE.test(dep.data.name))
    throw new HttpError("Convex did not return a valid production deployment name.", 502);
  return { ok: true, data: dep.data.name };
}

function extractProjectRows(data: unknown): { rows: unknown[]; hasMore: boolean } {
  if (Array.isArray(data)) return { rows: data, hasMore: false };
  if (typeof data === "object" && data !== null) {
    const rec = data as { items?: unknown; projects?: unknown; pagination?: { hasMore?: unknown } };
    return {
      rows: Array.isArray(rec.items) ? rec.items : Array.isArray(rec.projects) ? rec.projects : [],
      hasMore: Boolean(rec.pagination?.hasMore),
    };
  }
  return { rows: [], hasMore: false };
}

export async function countConvexTeamProjects(
  token: string,
  teamId: number,
): Promise<{ count: number; hasMore: boolean } | null> {
  try {
    const listed = await convexApi<unknown>(`/v1/teams/${teamId}/projects?limit=100`, token);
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
  const listed = await convexApi<unknown>(`/v1/teams/${teamId}/projects`, token);
  if (!listed.ok) return null;
  const target = slug.toLowerCase();
  const match = extractProjectRows(listed.data).rows.find((item) => {
    if (!item || typeof item !== "object") return false;
    const r = item as { id?: unknown; name?: unknown; slug?: unknown; createTime?: unknown },
      id = positiveId.safeParse(r.id).data;
    if (
      !id ||
      excludeProjectIds.has(id) ||
      ((typeof r.name !== "string" || r.name.toLowerCase() !== target) &&
        (typeof r.slug !== "string" || r.slug.toLowerCase() !== target))
    )
      return false;
    const ms =
      typeof r.createTime === "number"
        ? r.createTime < 1e12
          ? r.createTime * 1000
          : r.createTime
        : undefined;
    return ms === undefined || ms >= createdAfterMs - 5_000;
  }) as { id: number } | undefined;
  const dep = match ? await resolveDeploymentName(token, match.id) : null;
  return dep?.ok && match
    ? {
        teamId,
        projectId: match.id,
        deploymentName: dep.data,
        siteUrl: `https://${dep.data}.convex.site`,
      }
    : null;
}

export async function resolveConvexProject(
  token: string,
  teamId: number,
  projectId: number,
  initialDeployment?: unknown,
): Promise<ConvexResult<ConvexProjectInfo>> {
  const dep = await resolveDeploymentName(token, projectId, initialDeployment);
  return dep.ok
    ? {
        ok: true,
        data: {
          teamId,
          projectId,
          deploymentName: dep.data,
          siteUrl: `https://${dep.data}.convex.site`,
        },
      }
    : dep;
}

export async function createConvexProject(
  token: string,
  teamId: number,
  slug: string,
): Promise<ConvexResult<{ projectId: number; deploymentName?: string }>> {
  const created = await convexApi<{ id?: unknown; projectId?: unknown; deploymentName?: unknown }>(
    `/v1/teams/${teamId}/create_project`,
    token,
    { projectName: slug, deploymentType: "prod" },
  );
  if (!created.ok) return created;
  const projectId = positiveId.safeParse(created.data.id ?? created.data.projectId).data;
  if (!projectId) throw new HttpError("Convex did not return a valid project ID.", 502);
  const deploymentName =
    typeof created.data.deploymentName === "string" && DEPLOY_RE.test(created.data.deploymentName)
      ? created.data.deploymentName
      : undefined;
  return { ok: true, data: { projectId, ...(deploymentName && { deploymentName }) } };
}

export async function mintConvexDeployKeys(
  token: string,
  convex: ConvexProjectInfo,
  opts: { prod: boolean; preview: boolean },
): Promise<ConvexResult<{ deployKey?: string; previewDeployKey?: string }>> {
  const [prod, preview] = await Promise.all([
    opts.prod
      ? convexApi<{ deployKey?: unknown }>(
          `/v1/deployments/${convex.deploymentName}/create_deploy_key`,
          token,
          { name: "github-actions-production" },
        )
      : null,
    opts.preview
      ? convexApi<{ previewDeployKey?: unknown }>(
          `/v1/projects/${convex.projectId}/create_preview_deploy_key`,
          token,
          { name: "github-actions-preview" },
        )
      : null,
  ]);
  if (prod && !prod.ok) return prod;
  if (preview && !preview.ok) return preview;
  const deployKey = prod?.ok ? prod.data.deployKey : undefined,
    previewDeployKey = preview?.ok ? preview.data.previewDeployKey : undefined;
  if (
    prod?.ok &&
    (typeof deployKey !== "string" || !deployKey.startsWith(`prod:${convex.deploymentName}|`))
  )
    throw new HttpError("Convex did not issue a valid production deploy key.", 502);
  if (
    preview?.ok &&
    (typeof previewDeployKey !== "string" ||
      !/^preview:[^:\s]+:[^|\s]+\|[^|\s]+$/.test(previewDeployKey))
  )
    throw new HttpError("Convex did not issue a valid preview deploy key.", 502);
  return {
    ok: true,
    data: {
      deployKey: deployKey as string | undefined,
      previewDeployKey: previewDeployKey as string | undefined,
    },
  };
}

async function setConvexPreviewDeploymentPaused(
  userId: Id<"users">,
  conn: NonNullable<Doc<"connections">["convex"]>,
  projectId: number,
  siteUrl: string,
  paused: boolean,
): Promise<void> {
  const siteMatch = SITE_ORIGIN_RE.exec(siteUrl.trim());
  if (!siteMatch) throw new ConvexError("Invalid Convex preview deployment URL.");
  const hostPrefix = siteMatch[1].toLowerCase(),
    expectedCloudUrl = `https://${hostPrefix}.convex.cloud`;
  const tokenRes = await verifyConvexToken(userId, conn);
  if (!tokenRes.ok) throw new ConvexError(`[${tokenRes.errorCode}] ${tokenRes.message}`);
  const listed = await convexApi<unknown>(
    `/v1/projects/${projectId}/list_deployments?deploymentType=preview`,
    tokenRes.data,
  );
  if (!listed.ok) {
    if (paused && listed.status === 404) return;
    throw new ConvexError(`[${listed.errorCode}] ${listed.message}`);
  }
  const matched = (Array.isArray(listed.data) ? listed.data : []).find((item) => {
    if (!item || typeof item !== "object") return false;
    const r = item as {
      projectId?: unknown;
      deploymentType?: unknown;
      kind?: unknown;
      name?: unknown;
      deploymentUrl?: unknown;
    };
    if (
      r.projectId !== projectId ||
      r.deploymentType !== "preview" ||
      (r.kind !== undefined && r.kind !== "cloud")
    )
      return false;
    return typeof r.deploymentUrl === "string"
      ? r.deploymentUrl.trim().replace(/\/+$/, "").toLowerCase() === expectedCloudUrl
      : typeof r.name === "string" && r.name.trim().toLowerCase() === hostPrefix;
  }) as { deploymentUrl?: string } | undefined;
  if (!matched) {
    if (paused) return;
    throw new ConvexError(
      "Convex preview deployment not found in this app's project. Push a commit or re-run the preview workflow to recreate it.",
    );
  }
  const targetOrigin =
    typeof matched.deploymentUrl === "string" && CLOUD_ORIGIN_RE.test(matched.deploymentUrl.trim())
      ? matched.deploymentUrl.trim().replace(/\/+$/, "")
      : expectedCloudUrl;
  const res = await timedFetch(
    `${targetOrigin}/api/v1/${paused ? "pause_deployment" : "unpause_deployment"}`,
    { method: "POST", headers: { Authorization: `Convex ${tokenRes.data}` } },
  );
  const err = await checkConvexFailure(res, "Convex deployment API");
  if (!err) return;
  if (err.status === 401) throw new ConvexError(convexAuthExpiredMsg(err.tagged));
  if (err.status === 404) {
    if (paused) return;
    throw new ConvexError(
      "Convex preview deployment no longer exists. Push a commit or re-run the preview workflow to recreate it.",
    );
  }
  throw new ConvexError(
    `Convex rejected ${paused ? "pausing" : "resuming"} the preview deployment (HTTP ${err.status}): ${err.tagged}`,
  );
}

export const pauseConvexDeployment = (
  userId: Id<"users">,
  conn: NonNullable<Doc<"connections">["convex"]>,
  projectId: number,
  siteUrl: string,
) => setConvexPreviewDeploymentPaused(userId, conn, projectId, siteUrl, true);
export const unpauseConvexDeployment = (
  userId: Id<"users">,
  conn: NonNullable<Doc<"connections">["convex"]>,
  projectId: number,
  siteUrl: string,
) => setConvexPreviewDeploymentPaused(userId, conn, projectId, siteUrl, false);

export async function deleteConvexProject(
  userId: Id<"users">,
  conn: NonNullable<Doc<"connections">["convex"]>,
  projectId: number,
  hooks?: { beforeDelete?: () => Promise<void>; onAmbiguous?: () => Promise<void> },
): Promise<boolean> {
  const tokenRes = await verifyConvexToken(userId, conn);
  if (!tokenRes.ok) throw new ConvexError(`[${tokenRes.errorCode}] ${tokenRes.message}`);
  await hooks?.beforeDelete?.();
  const res = await timedFetch(`${API}/v1/projects/${projectId}/delete`, {
    method: "POST",
    headers: bearerHeaders(tokenRes.data),
  });
  const err = await checkConvexFailure(res, "Convex Management API", hooks?.onAmbiguous);
  if (!err) return true;
  if (
    err.status === 404 ||
    (err.status === 400 && /not\s*found|already\s+deleted/i.test(err.tagged))
  )
    return false;
  if (err.status === 401) throw new ConvexError(convexAuthExpiredMsg(err.tagged));
  throw new ConvexError(
    `Convex rejected deleting project ${projectId} (HTTP ${err.status}): ${err.tagged}`,
  );
}

export async function updateConvexDeploymentEnvVars(
  deployKey: string,
  changes: Array<{ name: string; value: string | null }>,
) {
  if (!changes.length) return;
  const match = PROD_KEY_RE.exec(deployKey.trim());
  ensure(match?.[1], "Expected a Convex production deploy key (prod:<deployment>|<token>).", 400);
  const res = await timedFetch(
    `https://${match[1]}.convex.cloud/api/v1/update_environment_variables`,
    {
      method: "POST",
      headers: { Authorization: `Convex ${deployKey.trim()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ changes }),
    },
  );
  const err = await checkConvexFailure(res, "Convex deployment");
  if (!err) return;
  if (err.status === 401 || err.status === 403)
    throw new ConvexError("Convex rejected the production deploy key.");
  throw new ConvexError(err.message);
}

export async function resolveDeployKey(
  userId: Id<"users">,
  app: Doc<"apps">,
  account: Doc<"connections"> | null,
  secrets: Doc<"appSecrets">[],
): Promise<string> {
  const keyRow = secrets.find((s) => s.name === "CONVEX_DEPLOY_KEY");
  const fromSecret = keyRow
    ? await unsealSecret(userId, SCOPES.appSecret(app._id, "CONVEX_DEPLOY_KEY"), keyRow.value)
    : null;
  if (fromSecret) return fromSecret;
  const cx = account?.convex ? appConvex(app) : undefined;
  if (cx && account?.convex && account.convex.teamId === cx.teamId) {
    const tokenRes = await verifyConvexToken(userId, account.convex);
    if (tokenRes.ok) {
      const minted = await mintConvexDeployKeys(tokenRes.data, cx, { prod: true, preview: false });
      if (minted.ok && minted.data.deployKey) return minted.data.deployKey;
    }
  }
  throw new ConvexError(
    "Connect Convex or store CONVEX_DEPLOY_KEY to sync Convex environment variables.",
  );
}

export async function syncConvexEnvVars(
  userId: Id<"users">,
  app: Doc<"apps">,
  account: Doc<"connections"> | null,
  secrets: Doc<"appSecrets">[],
  changes: SecretChange[],
): Promise<string[]> {
  if (!changes.length) return [];
  await updateConvexDeploymentEnvVars(
    await resolveDeployKey(userId, app, account, secrets),
    changes,
  );
  return changes.map((c) => c.name);
}

async function convexDomainFetch<T = true>(
  url: string,
  init: RequestInit,
  opts: {
    unavailableMsg?: string;
    errorFallback: (s: number) => string;
    onOk?: (res: Response) => Promise<T>;
    onError?: (res: Response, reason: string) => ConvexDomainOpResult<T> | null;
  },
): Promise<ConvexDomainOpResult<T>> {
  const res = await timedFetch(url, init);
  if (!res)
    return {
      ok: false,
      proPlanRequired: false,
      authRevoked: false,
      reason: opts.unavailableMsg ?? "Convex API unavailable.",
    };
  if (res.ok) return { ok: true, data: opts.onOk ? await opts.onOk(res) : (true as T) };
  const text = await res.text().catch(() => ""),
    reason =
      (text ? parseConvexError(text, res.status).message : "") || opts.errorFallback(res.status);
  return (
    opts.onError?.(res, reason) ?? {
      ok: false,
      authRevoked: res.status === 401,
      proPlanRequired:
        res.status === 402 ||
        ((res.status === 400 || res.status === 403) && PRO_PLAN_ERROR_RE.test(reason)),
      reason,
    }
  );
}

const deploymentPath = (deploymentName: string, action: string) =>
  `${API}/v1/deployments/${encodeURIComponent(deploymentName)}/${action}`;

export const listConvexCustomDomains = (
  token: string,
  deploymentName: string,
): Promise<ConvexDomainOpResult<ConvexCustomDomain[]>> =>
  convexDomainFetch(
    deploymentPath(deploymentName, "custom_domains"),
    { method: "GET", headers: bearerHeaders(token) },
    {
      errorFallback: (s) => `Convex returned HTTP ${s}.`,
      onOk: async (res) => {
        const data = (await res.json().catch(() => null)) as { domains?: unknown } | null;
        return Array.isArray(data?.domains)
          ? data.domains.filter(
              (i): i is ConvexCustomDomain =>
                typeof i === "object" &&
                i !== null &&
                typeof (i as ConvexCustomDomain).domain === "string" &&
                typeof (i as ConvexCustomDomain).deploymentName === "string",
            )
          : [];
      },
    },
  );

export const createConvexCustomDomain = (
  token: string,
  deploymentName: string,
  domain: string,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexDomainOpResult<{ alreadyExists: boolean }>> =>
  convexDomainFetch<{ alreadyExists: boolean }>(
    deploymentPath(deploymentName, "create_custom_domain"),
    {
      method: "POST",
      headers: bearerHeaders(token, true),
      body: JSON.stringify({ domain, requestDestination }),
    },
    {
      errorFallback: (s) => `Convex rejected custom domain (HTTP ${s}).`,
      onOk: async () => ({ alreadyExists: false }),
      onError: (_r, reason) =>
        /already\s+(exists|configured|added|registered)/i.test(reason)
          ? { ok: true, data: { alreadyExists: true } }
          : null,
    },
  );

export const validateConvexCustomDomains = (
  token: string,
  deploymentName: string,
): Promise<ConvexDomainOpResult<true>> =>
  convexDomainFetch(
    deploymentPath(deploymentName, "validate_custom_domains"),
    { method: "POST", headers: bearerHeaders(token) },
    { errorFallback: (s) => `Convex domain validation failed (HTTP ${s}).` },
  );

export const deleteConvexCustomDomain = (
  token: string,
  deploymentName: string,
  domain: string,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexDomainOpResult<true>> =>
  convexDomainFetch(
    deploymentPath(deploymentName, "delete_custom_domain"),
    {
      method: "POST",
      headers: bearerHeaders(token, true),
      body: JSON.stringify({ domain, requestDestination }),
    },
    {
      errorFallback: (s) => `Convex could not delete domain (HTTP ${s}).`,
      onError: (res, reason) =>
        res.status === 404 || /not\s*found|does\s+not\s+exist/i.test(reason)
          ? { ok: true, data: true }
          : null,
    },
  );

export const updateConvexCanonicalUrl = (
  token: string,
  deploymentName: string,
  url: string | null,
  requestDestination: ConvexRequestDestination = "convexSite",
): Promise<ConvexDomainOpResult<true>> =>
  convexDomainFetch(
    `https://${encodeURIComponent(deploymentName)}.convex.cloud/api/v1/update_canonical_url`,
    {
      method: "POST",
      headers: { Authorization: `Convex ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requestDestination, ...(url !== null && { url }) }),
    },
    {
      unavailableMsg: "Convex deployment API unavailable.",
      errorFallback: (s) => `Convex canonical URL update failed (HTTP ${s}).`,
    },
  );

export type ConvexIntegrationSummary = {
  id: string;
  logStreamType: string;
  host?: string;
  serviceName?: string;
  apiKey?: string;
};

export type ConvexPostHogSyncResult = {
  status: "active" | "pro_plan_required" | "failed" | "skipped";
  logsIntegrationId?: string;
  errorsIntegrationId?: string;
  uncertainLogsCreate?: boolean;
  uncertainErrorsCreate?: boolean;
  resolvedUncertainLogs?: boolean;
  resolvedUncertainErrors?: boolean;
  authRevoked?: boolean;
  note?: string;
};

export type ConvexPostHogRemoveResult = {
  ok: boolean;
  deletedLogsId?: string;
  deletedErrorsId?: string;
  remainingLogsId?: string;
  remainingErrorsId?: string;
  resolvedUncertainLogs?: boolean;
  resolvedUncertainErrors?: boolean;
  authRevoked?: boolean;
  error?: string;
};

type ConvexPostHogIntegrationPayload =
  | { logStreamType: "postHogLogs"; apiKey: string; host: string; serviceName?: string }
  | { logStreamType: "postHogErrorTracking"; apiKey: string; host: string };

function convexIntegrationsUrl(deploymentName: string, id?: string): string {
  const base = `https://${encodeURIComponent(deploymentName)}.convex.cloud/api/v1/integrations`;
  return id ? `${base}/${encodeURIComponent(id)}` : base;
}

export const listConvexIntegrations = (
  token: string,
  deploymentName: string,
): Promise<ConvexDomainOpResult<ConvexIntegrationSummary[]>> =>
  convexDomainFetch(
    convexIntegrationsUrl(deploymentName),
    {
      method: "GET",
      headers: { Authorization: `Convex ${token}`, Accept: "application/json" },
    },
    {
      unavailableMsg: "Convex deployment API unavailable.",
      errorFallback: (s) => `Convex returned HTTP ${s} while listing integrations.`,
      onOk: async (res) => {
        const data = (await res.json().catch(() => null)) as
          | { integrations?: unknown }
          | unknown[]
          | null;
        const rows = Array.isArray(data)
          ? data
          : data && typeof data === "object" && Array.isArray(data.integrations)
            ? data.integrations
            : [];
        return rows
          .map((item) => {
            if (!item || typeof item !== "object") return null;
            const r = item as {
              id?: unknown;
              logStreamType?: unknown;
              host?: unknown;
              serviceName?: unknown;
              apiKey?: unknown;
              config?: unknown;
            };
            if (typeof r.id !== "string" || typeof r.logStreamType !== "string") return null;
            const cfg =
              r.config && typeof r.config === "object"
                ? (r.config as { host?: unknown; serviceName?: unknown; apiKey?: unknown })
                : null;
            const host =
              typeof r.host === "string"
                ? r.host
                : typeof cfg?.host === "string"
                  ? cfg.host
                  : undefined;
            const serviceName =
              typeof r.serviceName === "string"
                ? r.serviceName
                : typeof cfg?.serviceName === "string"
                  ? cfg.serviceName
                  : undefined;
            const apiKey =
              typeof r.apiKey === "string"
                ? r.apiKey
                : typeof cfg?.apiKey === "string"
                  ? cfg.apiKey
                  : undefined;
            return {
              id: r.id,
              logStreamType: r.logStreamType,
              ...(host ? { host } : {}),
              ...(serviceName ? { serviceName } : {}),
              ...(apiKey ? { apiKey } : {}),
            };
          })
          .filter((row): row is ConvexIntegrationSummary => row !== null);
      },
    },
  );

export const createConvexIntegration = (
  token: string,
  deploymentName: string,
  payload: ConvexPostHogIntegrationPayload,
): Promise<ConvexDomainOpResult<ConvexIntegrationSummary>> =>
  convexDomainFetch(
    convexIntegrationsUrl(deploymentName),
    {
      method: "POST",
      headers: {
        Authorization: `Convex ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    },
    {
      unavailableMsg: "Convex deployment API unavailable.",
      errorFallback: (s) =>
        `Convex rejected creating ${payload.logStreamType} integration (HTTP ${s}).`,
      onOk: async (res) => {
        const data = (await res.json().catch(() => null)) as {
          id?: unknown;
          logStreamType?: unknown;
        } | null;
        return {
          id: typeof data?.id === "string" ? data.id : "",
          logStreamType:
            typeof data?.logStreamType === "string" ? data.logStreamType : payload.logStreamType,
        };
      },
    },
  );

export const updateConvexIntegration = (
  token: string,
  deploymentName: string,
  integrationId: string,
  payload: ConvexPostHogIntegrationPayload,
): Promise<ConvexDomainOpResult<ConvexIntegrationSummary>> =>
  convexDomainFetch(
    convexIntegrationsUrl(deploymentName, integrationId),
    {
      method: "PATCH",
      headers: {
        Authorization: `Convex ${token}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    },
    {
      unavailableMsg: "Convex deployment API unavailable.",
      errorFallback: (s) =>
        `Convex rejected updating ${payload.logStreamType} integration (HTTP ${s}).`,
      onOk: async (res) => {
        const data = (await res.json().catch(() => null)) as {
          id?: unknown;
          logStreamType?: unknown;
        } | null;
        return {
          id: typeof data?.id === "string" && data.id ? data.id : integrationId,
          logStreamType:
            typeof data?.logStreamType === "string" ? data.logStreamType : payload.logStreamType,
        };
      },
    },
  );

export const deleteConvexIntegration = (
  token: string,
  deploymentName: string,
  integrationId: string,
): Promise<ConvexDomainOpResult<true>> =>
  convexDomainFetch(
    convexIntegrationsUrl(deploymentName, integrationId),
    {
      method: "DELETE",
      headers: { Authorization: `Convex ${token}`, Accept: "application/json" },
    },
    {
      unavailableMsg: "Convex deployment API unavailable.",
      errorFallback: (s) => `Convex rejected deleting integration (HTTP ${s}).`,
      onError: (res, reason) =>
        res.status === 404 || /not\s*found|does\s+not\s+exist/i.test(reason)
          ? { ok: true, data: true }
          : null,
    },
  );

/**
 * Automatically configures Convex's native `postHogLogs` and `postHogErrorTracking` integrations
 * for paid Convex Pro deployments using the user's Convex OAuth team token or production deploy key.
 * Updates existing integrations in place via `PATCH /api/v1/integrations/{id}` so transient failures
 * never destroy live Pro streams, and gracefully detects Convex Free plans (`pro_plan_required`).
 */
export async function syncConvexPostHogIntegrations(
  token: string,
  deploymentName: string,
  opts: {
    projectToken: string;
    host: string;
    serviceName: string;
    existingLogsId?: string;
    existingErrorsId?: string;
    adoptUncertainLogs?: boolean;
    adoptUncertainErrors?: boolean;
    adoptUncertainLogsTokens?: string[];
    adoptUncertainErrorsTokens?: string[];
  },
): Promise<ConvexPostHogSyncResult> {
  const existing = await listConvexIntegrations(token, deploymentName);
  if (!existing.ok) {
    if (existing.proPlanRequired) {
      return {
        status: "pro_plan_required",
        ...(opts.adoptUncertainLogs ? { resolvedUncertainLogs: true } : {}),
        ...(opts.adoptUncertainErrors ? { resolvedUncertainErrors: true } : {}),
        note: "Convex Log Streams and PostHog Error Tracking require a Convex Pro plan. Client, CLI, and @posthog/convex analytics remain active.",
      };
    }
    return {
      status: "failed",
      authRevoked: existing.authRevoked,
      ...(opts.existingLogsId ? { logsIntegrationId: opts.existingLogsId } : {}),
      ...(opts.existingErrorsId ? { errorsIntegrationId: opts.existingErrorsId } : {}),
      note: existing.reason,
    };
  }

  const beforeIds = new Set(existing.data.map((i) => i.id));
  const normalizeHostUrl = (raw?: string) => raw?.trim().replace(/\/+$/, "");
  const expectedHost = normalizeHostUrl(opts.host);
  const uncertainLogTokens = new Set(opts.adoptUncertainLogsTokens ?? []);
  const uncertainErrorTokens = new Set(opts.adoptUncertainErrorsTokens ?? []);

  const matchesOwnLogs = (i: ConvexIntegrationSummary) =>
    i.logStreamType === "postHogLogs" &&
    (i.apiKey
      ? i.apiKey === opts.projectToken
      : Boolean(i.serviceName) &&
        i.serviceName === opts.serviceName &&
        normalizeHostUrl(i.host) === expectedHost);
  const matchesOwnErrors = (i: ConvexIntegrationSummary) =>
    i.logStreamType === "postHogErrorTracking" &&
    Boolean(i.apiKey) &&
    i.apiKey === opts.projectToken;

  const managedLogs =
    (opts.existingLogsId
      ? existing.data.find((i) => i.id === opts.existingLogsId && i.logStreamType === "postHogLogs")
      : existing.data.find(matchesOwnLogs)) ??
    (opts.adoptUncertainLogs
      ? existing.data.find(
          (i) =>
            i.logStreamType === "postHogLogs" &&
            (!i.apiKey ||
              i.apiKey === opts.projectToken ||
              uncertainLogTokens.has(i.apiKey)),
        )
      : undefined);
  const managedErrors =
    (opts.existingErrorsId
      ? existing.data.find(
          (i) => i.id === opts.existingErrorsId && i.logStreamType === "postHogErrorTracking",
        )
      : existing.data.find(matchesOwnErrors)) ??
    (opts.adoptUncertainErrors
      ? existing.data.find(
          (i) =>
            i.logStreamType === "postHogErrorTracking" &&
            (!i.apiKey ||
              i.apiKey === opts.projectToken ||
              uncertainErrorTokens.has(i.apiKey)),
        )
      : undefined);
  const unmanagedLogs = !managedLogs
    ? existing.data.find((i) => i.logStreamType === "postHogLogs")
    : undefined;
  const unmanagedErrors = !managedErrors
    ? existing.data.find((i) => i.logStreamType === "postHogErrorTracking")
    : undefined;

  const logsPayload: ConvexPostHogIntegrationPayload = {
    logStreamType: "postHogLogs",
    apiKey: opts.projectToken,
    host: opts.host,
    serviceName: opts.serviceName,
  };
  const errorsPayload: ConvexPostHogIntegrationPayload = {
    logStreamType: "postHogErrorTracking",
    apiKey: opts.projectToken,
    host: opts.host,
  };

  const creatingLogs = !unmanagedLogs && !managedLogs?.id;
  const creatingErrors = !unmanagedErrors && !managedErrors?.id;

  // Never overwrite or take ownership of pre-existing manual Convex PostHog integrations whose IDs
  // were not provisioned by Disposabl (so disabling Disposabl analytics never deletes user streams).
  let [logsRes, errorsRes] = await Promise.all([
    unmanagedLogs
      ? Promise.resolve(null)
      : managedLogs?.id
        ? updateConvexIntegration(token, deploymentName, managedLogs.id, logsPayload)
        : createConvexIntegration(token, deploymentName, logsPayload),
    unmanagedErrors
      ? Promise.resolve(null)
      : managedErrors?.id
        ? updateConvexIntegration(token, deploymentName, managedErrors.id, errorsPayload)
        : createConvexIntegration(token, deploymentName, errorsPayload),
  ]);

  // If a fresh POST create failed ambiguously (e.g. response timeout after Convex created the
  // stream), re-list once and adopt any newly created stream whose ID was absent before our POST.
  const maybeAmbiguousLogsCreate = Boolean(
    creatingLogs && logsRes && !logsRes.ok && !logsRes.proPlanRequired && !logsRes.authRevoked,
  );
  const maybeAmbiguousErrorsCreate = Boolean(
    creatingErrors &&
      errorsRes &&
      !errorsRes.ok &&
      !errorsRes.proPlanRequired &&
      !errorsRes.authRevoked,
  );
  let uncertainLogsCreate = false;
  let uncertainErrorsCreate = false;
  if (maybeAmbiguousLogsCreate || maybeAmbiguousErrorsCreate) {
    const after = await listConvexIntegrations(token, deploymentName);
    if (after.ok) {
      if (maybeAmbiguousLogsCreate) {
        const created = after.data.find(
          (i) => i.logStreamType === "postHogLogs" && !beforeIds.has(i.id),
        );
        if (created) logsRes = { ok: true, data: created };
      }
      if (maybeAmbiguousErrorsCreate) {
        const created = after.data.find(
          (i) => i.logStreamType === "postHogErrorTracking" && !beforeIds.has(i.id),
        );
        if (created) errorsRes = { ok: true, data: created };
      }
    } else {
      // Re-list also failed during an outage — flag uncertain create(s) so the next retry adopts
      // any stream created by this POST instead of leaving it untracked as a manual stream.
      uncertainLogsCreate = maybeAmbiguousLogsCreate;
      uncertainErrorsCreate = maybeAmbiguousErrorsCreate;
    }
  }

  const logsId = logsRes
    ? logsRes.ok
      ? logsRes.data.id || managedLogs?.id
      : managedLogs?.id
    : undefined;
  const errorsId = errorsRes
    ? errorsRes.ok
      ? errorsRes.data.id || managedErrors?.id
      : managedErrors?.id
    : undefined;

  const preservedNote =
    unmanagedLogs || unmanagedErrors
      ? "Existing manually configured Convex PostHog integration(s) were left untouched so Disposabl won't overwrite or delete them."
      : undefined;
  const resolvedUncertainLogs = Boolean(opts.adoptUncertainLogs && !uncertainLogsCreate);
  const resolvedUncertainErrors = Boolean(opts.adoptUncertainErrors && !uncertainErrorsCreate);

  if (!logsRes && !errorsRes) {
    return {
      status: "skipped",
      ...(resolvedUncertainLogs ? { resolvedUncertainLogs: true } : {}),
      ...(resolvedUncertainErrors ? { resolvedUncertainErrors: true } : {}),
      note: preservedNote,
    };
  }

  const logsOk = !logsRes || logsRes.ok;
  const errorsOk = !errorsRes || errorsRes.ok;

  if (logsOk && errorsOk) {
    return {
      status: "active",
      ...(logsId ? { logsIntegrationId: logsId } : {}),
      ...(errorsId ? { errorsIntegrationId: errorsId } : {}),
      ...(resolvedUncertainLogs ? { resolvedUncertainLogs: true } : {}),
      ...(resolvedUncertainErrors ? { resolvedUncertainErrors: true } : {}),
      ...(preservedNote ? { note: preservedNote } : {}),
    };
  }
  if (
    (logsRes && !logsRes.ok && logsRes.proPlanRequired) ||
    (errorsRes && !errorsRes.ok && errorsRes.proPlanRequired)
  ) {
    return {
      status: "pro_plan_required",
      ...(logsId ? { logsIntegrationId: logsId } : {}),
      ...(errorsId ? { errorsIntegrationId: errorsId } : {}),
      ...(resolvedUncertainLogs ? { resolvedUncertainLogs: true } : {}),
      ...(resolvedUncertainErrors ? { resolvedUncertainErrors: true } : {}),
      note: "Convex Log Streams and PostHog Error Tracking require a Convex Pro plan. Client, CLI, and @posthog/convex analytics remain active.",
    };
  }

  const reasons = [
    ...(logsRes && !logsRes.ok ? [`Logs: ${logsRes.reason}`] : []),
    ...(errorsRes && !errorsRes.ok ? [`Error Tracking: ${errorsRes.reason}`] : []),
    ...(preservedNote ? [preservedNote] : []),
  ];
  return {
    status: "failed",
    authRevoked:
      Boolean(logsRes && !logsRes.ok && logsRes.authRevoked) ||
      Boolean(errorsRes && !errorsRes.ok && errorsRes.authRevoked),
    ...(logsId ? { logsIntegrationId: logsId } : {}),
    ...(errorsId ? { errorsIntegrationId: errorsId } : {}),
    ...(uncertainLogsCreate ? { uncertainLogsCreate: true } : {}),
    ...(uncertainErrorsCreate ? { uncertainErrorsCreate: true } : {}),
    ...(resolvedUncertainLogs ? { resolvedUncertainLogs: true } : {}),
    ...(resolvedUncertainErrors ? { resolvedUncertainErrors: true } : {}),
    note: reasons.join(" "),
  };
}

export async function removeConvexPostHogIntegrations(
  token: string,
  deploymentName: string,
  ids: {
    logsIntegrationId?: string;
    errorsIntegrationId?: string;
    uncertainLogs?: boolean;
    uncertainErrors?: boolean;
    uncertainLogsTokens?: string[];
    uncertainErrorsTokens?: string[];
    projectToken?: string;
  },
): Promise<ConvexPostHogRemoveResult> {
  let logsId = ids.logsIntegrationId?.trim() || undefined;
  let errorsId = ids.errorsIntegrationId?.trim() || undefined;
  const needResolveLogs = Boolean(ids.uncertainLogs);
  const needResolveErrors = Boolean(ids.uncertainErrors);
  if (!logsId && !errorsId && !needResolveLogs && !needResolveErrors) return { ok: true };

  let listError: string | undefined;
  let listAuthRevoked = false;
  let listedOk = false;
  let listedProPlanRequired = false;

  if (needResolveLogs || needResolveErrors) {
    const listed = await listConvexIntegrations(token, deploymentName);
    if (listed.ok) {
      listedOk = true;
      const logTokens = new Set([
        ...(ids.uncertainLogsTokens ?? []),
        ...(ids.projectToken ? [ids.projectToken] : []),
      ]);
      const errTokens = new Set([
        ...(ids.uncertainErrorsTokens ?? []),
        ...(ids.projectToken ? [ids.projectToken] : []),
      ]);
      if (needResolveLogs) {
        const stillPresent = logsId
          ? listed.data.find((i) => i.id === logsId && i.logStreamType === "postHogLogs")
          : undefined;
        if (!stillPresent) {
          const found = listed.data.find(
            (i) => i.logStreamType === "postHogLogs" && (!i.apiKey || logTokens.has(i.apiKey)),
          );
          logsId = found?.id;
        }
      }
      if (needResolveErrors) {
        const stillPresent = errorsId
          ? listed.data.find(
              (i) => i.id === errorsId && i.logStreamType === "postHogErrorTracking",
            )
          : undefined;
        if (!stillPresent) {
          const found = listed.data.find(
            (i) =>
              i.logStreamType === "postHogErrorTracking" && (!i.apiKey || errTokens.has(i.apiKey)),
          );
          errorsId = found?.id;
        }
      }
    } else if (listed.proPlanRequired) {
      listedProPlanRequired = true;
    } else {
      listError = `List: ${listed.reason}`;
      listAuthRevoked = Boolean(listed.authRevoked);
    }
  }

  const [logsRes, errorsRes] = await Promise.all([
    logsId ? deleteConvexIntegration(token, deploymentName, logsId) : Promise.resolve(null),
    errorsId ? deleteConvexIntegration(token, deploymentName, errorsId) : Promise.resolve(null),
  ]);

  const deletedLogsId = logsRes && logsRes.ok ? logsId : undefined;
  const deletedErrorsId = errorsRes && errorsRes.ok ? errorsId : undefined;
  const remainingLogsId = logsRes && !logsRes.ok ? logsId : undefined;
  const remainingErrorsId = errorsRes && !errorsRes.ok ? errorsId : undefined;

  const resolvedUncertainLogs = needResolveLogs
    ? listedProPlanRequired || (listedOk && (!logsId || Boolean(deletedLogsId)))
    : Boolean(ids.uncertainLogs && Boolean(deletedLogsId));
  const resolvedUncertainErrors = needResolveErrors
    ? listedProPlanRequired || (listedOk && (!errorsId || Boolean(deletedErrorsId)))
    : Boolean(ids.uncertainErrors && Boolean(deletedErrorsId));

  const unresolvedLogs = Boolean(ids.uncertainLogs && !resolvedUncertainLogs);
  const unresolvedErrors = Boolean(ids.uncertainErrors && !resolvedUncertainErrors);

  const errors = [
    ...(listError ? [listError] : []),
    ...(logsRes && !logsRes.ok ? [`Logs: ${logsRes.reason}`] : []),
    ...(errorsRes && !errorsRes.ok ? [`Error Tracking: ${errorsRes.reason}`] : []),
  ];

  if (!remainingLogsId && !remainingErrorsId && !unresolvedLogs && !unresolvedErrors) {
    return {
      ok: true,
      ...(deletedLogsId ? { deletedLogsId } : {}),
      ...(deletedErrorsId ? { deletedErrorsId } : {}),
      ...(resolvedUncertainLogs ? { resolvedUncertainLogs: true } : {}),
      ...(resolvedUncertainErrors ? { resolvedUncertainErrors: true } : {}),
    };
  }
  return {
    ok: false,
    ...(deletedLogsId ? { deletedLogsId } : {}),
    ...(deletedErrorsId ? { deletedErrorsId } : {}),
    ...(remainingLogsId ? { remainingLogsId } : {}),
    ...(remainingErrorsId ? { remainingErrorsId } : {}),
    ...(resolvedUncertainLogs ? { resolvedUncertainLogs: true } : {}),
    ...(resolvedUncertainErrors ? { resolvedUncertainErrors: true } : {}),
    authRevoked: Boolean(
      listAuthRevoked ||
        (logsRes && !logsRes.ok && logsRes.authRevoked) ||
        (errorsRes && !errorsRes.ok && errorsRes.authRevoked),
    ),
    error: errors.join(" ") || "Convex Pro stream removal failed.",
  };
}

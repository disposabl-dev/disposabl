import { base64url } from "jose";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { callbackPath, ensure, HttpError, keyBytes, sealSecret } from "./core";
import {
  bearerHeaders,
  fetchJson,
  postOAuthToken,
  resolveOAuthAccessToken,
  timedFetch,
  type OAuthTokensUpdate,
} from "./oauth";

export const POSTHOG_OAUTH_AUTHORIZE_URL = "https://oauth.posthog.com/oauth/authorize/";
export const POSTHOG_OAUTH_TOKEN_URL = "https://oauth.posthog.com/oauth/token/";
export const POSTHOG_CIMD_PATH = "/oauth/posthog-client";
export const POSTHOG_OAUTH_SCOPES = [
  "organization:read",
  "project:read",
  "project:write",
  "user:read",
] as const;

export const POSTHOG_FREE_PROJECT_LIMIT = 1;
export const POSTHOG_PAYG_PROJECT_LIMIT = 6;

const REGION_ENDPOINTS = {
  us: { apiHost: "https://us.posthog.com", ingestHost: "https://us.i.posthog.com" },
  eu: { apiHost: "https://eu.posthog.com", ingestHost: "https://eu.i.posthog.com" },
} as const;

const PROJECT_LIMIT_RE =
  /maximum\s+(?:number|limit)\s+of\s+(?:allowed\s+)?projects|project.*limit|organizations_projects|upgrade\s+your\s+plan\s+to\s+be\s+able\s+to\s+create|includes\s+one\s+project\s+per\s+organization|max_projects|multiple\s+projects|payment_required|add\s+a\s+(?:credit\s+)?card.*project/i;

export type PostHogRegion = "us" | "eu";
export type PostHogConn = NonNullable<Doc<"connections">["posthog"]>;
export type PostHogTokensUpdate = OAuthTokensUpdate;
export type PostHogLimitTier = "free" | "pay_as_you_go" | "other";

export type PostHogProjectSummary = {
  id: number;
  name: string;
  apiToken: string;
  isDemo: boolean;
  createdAt?: string;
};

export type PostHogErrorCode =
  | "posthog_auth_revoked"
  | "posthog_project_limit"
  | "posthog_permission_denied"
  | "posthog_error";

export type PostHogProjectCreateResult =
  | { ok: true; project: PostHogProjectSummary }
  | {
      ok: false;
      errorCode: PostHogErrorCode;
      message: string;
      status?: number;
      limitTier?: PostHogLimitTier;
      projectLimit?: number;
      existingProjects?: PostHogProjectSummary[];
      billingUrl?: string;
    };

export const posthogConnectionKey = (conn: Doc<"connections">["posthog"]) => conn?.accessToken;
const posthogScope = (region: PostHogRegion, organizationId: string) =>
  `posthog:${region}:${organizationId}`;

export function posthogClientConfig(siteUrl = env.CONVEX_SITE_URL) {
  const cleanClientId = env.POSTHOG_OAUTH_CLIENT_ID?.trim();
  const cleanClientSecret = env.POSTHOG_OAUTH_CLIENT_SECRET?.trim();
  const clientId = cleanClientId || new URL(POSTHOG_CIMD_PATH, siteUrl).href;
  const redirectUri = new URL(callbackPath("posthog"), siteUrl).href;
  return {
    clientId,
    ...(cleanClientId && cleanClientSecret ? { clientSecret: cleanClientSecret } : {}),
    redirectUri,
    isCimd: !cleanClientId,
  };
}

/**
 * Generates the OAuth 2.0 Client ID Metadata Document (CIMD) hosted at `GET /oauth/posthog-client`.
 * Allows PostHog OAuth to go live across US and EU Cloud with zero pre-registration.
 */
export function renderPostHogCimdDocument(siteUrl = env.CONVEX_SITE_URL) {
  const clientId = new URL(POSTHOG_CIMD_PATH, siteUrl).href;
  const verificationToken = env.POSTHOG_CIMD_VERIFICATION_TOKEN?.trim();
  return {
    client_id: clientId,
    client_name: "Disposabl",
    logo_uri: new URL("/app-icon.png", siteUrl).href,
    redirect_uris: [new URL(callbackPath("posthog"), siteUrl).href],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    "com.posthog": {
      scopes: [...POSTHOG_OAUTH_SCOPES],
      ...(verificationToken ? { verification_token: verificationToken } : {}),
    },
  };
}

export async function createPkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }> {
  const verifier = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return {
    codeVerifier: verifier,
    codeChallenge: base64url.encode(new Uint8Array(digest)),
  };
}

export function posthogFlowUrl(state: string, codeChallenge: string): { url: string } {
  keyBytes();
  const { clientId, redirectUri } = posthogClientConfig();
  return {
    url: `${POSTHOG_OAUTH_AUTHORIZE_URL}?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: POSTHOG_OAUTH_SCOPES.join(" "),
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
    })}`,
  };
}

function postPostHogToken(tokenUrl: string, params: Record<string, string>) {
  const { clientId, clientSecret } = posthogClientConfig();
  const body = new URLSearchParams({
    client_id: clientId,
    ...(clientSecret ? { client_secret: clientSecret } : {}),
    ...params,
  });
  return postOAuthToken({
    url: tokenUrl,
    body,
    providerLabel: "PostHog",
    timeoutMs: 15_000,
  });
}

type RawOrganization = {
  id?: unknown;
  name?: unknown;
  available_product_features?: unknown;
};

type RawUserMe = {
  email?: unknown;
  organization?: { id?: unknown; name?: unknown } | null;
};

type RawProject = {
  id?: unknown;
  name?: unknown;
  api_token?: unknown;
  is_demo?: unknown;
  created_at?: unknown;
};

function parseProject(raw: unknown): PostHogProjectSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as RawProject;
  const id = typeof r.id === "number" && Number.isInteger(r.id) && r.id > 0 ? r.id : null;
  const apiToken = typeof r.api_token === "string" && r.api_token.trim() ? r.api_token.trim() : null;
  if (!id || !apiToken) return null;
  return {
    id,
    name: typeof r.name === "string" && r.name.trim() ? r.name.trim() : `Project ${id}`,
    apiToken,
    isDemo: Boolean(r.is_demo),
    ...(typeof r.created_at === "string" && r.created_at ? { createdAt: r.created_at } : {}),
  };
}

function extractResultsArray(data: unknown): unknown[] {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object" && "results" in data && Array.isArray((data as { results?: unknown }).results)) {
    return (data as { results: unknown[] }).results;
  }
  return [];
}

async function discoverPostHogRegionAndOrg(accessToken: string): Promise<{
  region: PostHogRegion;
  apiHost: string;
  ingestHost: string;
  organizationId: string;
  organizationName: string;
  email?: string;
}> {
  let lastTransientError = false;
  for (const region of ["us", "eu"] as const) {
    const { apiHost, ingestHost } = REGION_ENDPOINTS[region];
    const orgsRes = await fetchJson<unknown>(`${apiHost}/api/organizations/`, {
      token: accessToken,
      timeoutMs: 12_000,
    });
    if (!orgsRes || orgsRes.status >= 500) {
      lastTransientError = true;
      continue;
    }
    if (!orgsRes.ok) continue;

    const orgs = extractResultsArray(orgsRes.data).filter(
      (item): item is RawOrganization => Boolean(item && typeof item === "object"),
    );
    const meRes = await fetchJson<RawUserMe>(`${apiHost}/api/users/@me/`, {
      token: accessToken,
      timeoutMs: 10_000,
    });
    const me = meRes?.ok ? meRes.data : null;
    const email = typeof me?.email === "string" && me.email.trim() ? me.email.trim() : undefined;
    const preferredOrgId =
      typeof me?.organization?.id === "string" && me.organization.id.trim()
        ? me.organization.id.trim()
        : undefined;
    const preferredOrg =
      (preferredOrgId
        ? orgs.find((o) => typeof o.id === "string" && o.id === preferredOrgId)
        : undefined) ?? orgs[0];

    const orgId =
      (typeof preferredOrg?.id === "string" && preferredOrg.id.trim()) ||
      preferredOrgId ||
      "";
    const orgName =
      (typeof preferredOrg?.name === "string" && preferredOrg.name.trim()) ||
      (typeof me?.organization?.name === "string" && me.organization.name.trim()) ||
      orgId;
    ensure(
      orgId,
      "Could not find an authorized PostHog organization. Reconnect PostHog and grant organization access.",
    );
    return {
      region,
      apiHost,
      ingestHost,
      organizationId: orgId,
      organizationName: orgName,
      ...(email ? { email } : {}),
    };
  }
  if (lastTransientError) {
    throw new HttpError("PostHog API unavailable. Retry later.", 502);
  }
  throw new HttpError(
    "Could not verify your PostHog organization across US or EU Cloud. Reconnect PostHog and try again.",
    401,
  );
}

export async function verifyPostHogCode(
  code: string,
  userId: Id<"users">,
  codeVerifier?: string,
): Promise<PostHogConn> {
  const { redirectUri } = posthogClientConfig();
  const tokens = await postPostHogToken(POSTHOG_OAUTH_TOKEN_URL, {
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
    ...(codeVerifier ? { code_verifier: codeVerifier } : {}),
  });
  ensure(tokens, "PostHog authorization failed.");

  const discovered = await discoverPostHogRegionAndOrg(tokens.accessToken);
  const scope = posthogScope(discovered.region, discovered.organizationId);
  const [accessToken, refreshToken] = await Promise.all([
    sealSecret(userId, scope, tokens.accessToken),
    tokens.refreshToken
      ? sealSecret(userId, scope, tokens.refreshToken)
      : Promise.resolve(undefined),
  ]);
  return {
    region: discovered.region,
    apiHost: discovered.apiHost,
    ingestHost: discovered.ingestHost,
    organizationId: discovered.organizationId,
    organizationName: discovered.organizationName,
    ...(discovered.email ? { email: discovered.email } : {}),
    accessToken,
    ...(refreshToken ? { refreshToken } : {}),
    ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
    scopes: tokens.scopes.length ? tokens.scopes : [...POSTHOG_OAUTH_SCOPES],
    connectedAt: Date.now(),
  };
}

export const resolvePostHogAccessToken = (
  userId: Id<"users">,
  conn: PostHogConn,
  onRefresh: (update: PostHogTokensUpdate) => Promise<void>,
  opts?: { forceRefresh?: boolean },
) =>
  resolveOAuthAccessToken({
    userId,
    scope: posthogScope(conn.region, conn.organizationId),
    conn,
    onRefresh,
    forceRefresh: opts?.forceRefresh,
    refresh: (refresh_token) =>
      postPostHogToken(`${conn.apiHost}/oauth/token/`, {
        grant_type: "refresh_token",
        refresh_token,
      }).catch(() => null),
  });

function parsePostHogErrorBody(raw: string, status: number): { code?: string; message: string } {
  if (!raw.trim()) return { message: `HTTP ${status}` };
  try {
    const parsed = JSON.parse(raw) as {
      code?: unknown;
      detail?: unknown;
      message?: unknown;
      error?: unknown;
      error_description?: unknown;
    };
    const msg =
      (typeof parsed.detail === "string" && parsed.detail.trim()) ||
      (typeof parsed.message === "string" && parsed.message.trim()) ||
      (typeof parsed.error_description === "string" && parsed.error_description.trim()) ||
      (typeof parsed.error === "string" && parsed.error.trim()) ||
      raw.slice(0, 300);
    return {
      code: typeof parsed.code === "string" && parsed.code.trim() ? parsed.code.trim() : undefined,
      message: msg,
    };
  } catch {
    return { message: raw.slice(0, 300) };
  }
}

export function extractOrgProjectLimit(orgData: unknown): number | null {
  if (!orgData || typeof orgData !== "object") return null;
  const features = (orgData as RawOrganization).available_product_features;
  if (!Array.isArray(features)) return null;
  for (const feat of features) {
    if (!feat || typeof feat !== "object") continue;
    const f = feat as { key?: unknown; limit?: unknown };
    if (f.key === "organizations_projects") {
      return typeof f.limit === "number" && Number.isFinite(f.limit) && f.limit > 0
        ? f.limit
        : null;
    }
  }
  return null;
}

export function classifyPostHogProjectLimit(opts: {
  orgLimit: number | null;
  nonDemoProjectCount: number;
  apiHost: string;
}): {
  limitTier: PostHogLimitTier;
  projectLimit: number;
  message: string;
  billingUrl: string;
} {
  const billingUrl = `${opts.apiHost.replace(/\/+$/, "")}/organization/billing`;
  const effectiveLimit =
    opts.orgLimit ??
    (opts.nonDemoProjectCount <= POSTHOG_FREE_PROJECT_LIMIT
      ? POSTHOG_FREE_PROJECT_LIMIT
      : opts.nonDemoProjectCount <= POSTHOG_PAYG_PROJECT_LIMIT
        ? POSTHOG_PAYG_PROJECT_LIMIT
        : opts.nonDemoProjectCount);

  if (effectiveLimit <= POSTHOG_FREE_PROJECT_LIMIT) {
    return {
      limitTier: "free",
      projectLimit: POSTHOG_FREE_PROJECT_LIMIT,
      billingUrl,
      message:
        "Analytics was automatically disabled because your PostHog Free plan is limited to 1 project (no payment card on file). Add a card in PostHog Billing for Pay-as-you-go (up to 6 projects), delete an unused project, or link an existing PostHog project.",
    };
  }
  if (effectiveLimit <= POSTHOG_PAYG_PROJECT_LIMIT) {
    return {
      limitTier: "pay_as_you_go",
      projectLimit: POSTHOG_PAYG_PROJECT_LIMIT,
      billingUrl,
      message:
        "Analytics was automatically disabled because your PostHog Pay-as-you-go plan reached its limit (6 projects). Delete an unused PostHog project, upgrade your PostHog plan in Billing, or link an existing PostHog project.",
    };
  }
  return {
    limitTier: "other",
    projectLimit: effectiveLimit,
    billingUrl,
    message: `Analytics was automatically disabled because your PostHog organization reached its project limit (${effectiveLimit} projects). Delete an unused project, upgrade your plan, or link an existing PostHog project.`,
  };
}

export async function listPostHogProjects(
  apiHost: string,
  accessToken: string,
  organizationId: string,
): Promise<{ ok: true; projects: PostHogProjectSummary[] } | { ok: false; status: number; message: string }> {
  const res = await timedFetch(
    `${apiHost}/api/organizations/${encodeURIComponent(organizationId)}/projects/?limit=100`,
    { headers: bearerHeaders(accessToken) },
    15_000,
  );
  if (!res) return { ok: false, status: 503, message: "PostHog API unavailable." };
  if (!res.ok) {
    const err = parsePostHogErrorBody(await res.text().catch(() => ""), res.status);
    return { ok: false, status: res.status, message: err.message };
  }
  const data = await res.json().catch(() => null);
  const projects = extractResultsArray(data)
    .map(parseProject)
    .filter((p): p is PostHogProjectSummary => p !== null);
  return { ok: true, projects };
}

export function isValidPostHogProjectId(projectId: number): boolean {
  return Number.isSafeInteger(projectId) && projectId > 0;
}

export async function getPostHogProject(
  apiHost: string,
  accessToken: string,
  organizationId: string,
  projectId: number,
): Promise<{ ok: true; project: PostHogProjectSummary; appUrls: string[] } | { ok: false; status: number; message: string }> {
  if (!isValidPostHogProjectId(projectId)) {
    return { ok: false, status: 400, message: "Invalid PostHog project ID." };
  }
  const res = await timedFetch(
    `${apiHost}/api/organizations/${encodeURIComponent(organizationId)}/projects/${projectId}/`,
    { headers: bearerHeaders(accessToken) },
    15_000,
  );
  if (!res) return { ok: false, status: 503, message: "PostHog API unavailable." };
  if (!res.ok) {
    const err = parsePostHogErrorBody(await res.text().catch(() => ""), res.status);
    return { ok: false, status: res.status, message: err.message };
  }
  const raw = (await res.json().catch(() => null)) as (RawProject & { app_urls?: unknown }) | null;
  const project = parseProject(raw);
  if (!project) return { ok: false, status: 502, message: "PostHog returned an invalid project payload." };
  const appUrls = Array.isArray(raw?.app_urls)
    ? raw.app_urls.filter((u): u is string => typeof u === "string" && u.trim().length > 0)
    : [];
  return { ok: true, project, appUrls };
}

export const FULL_CAPTURE_PROJECT_SETTINGS = {
  session_recording_opt_in: true,
  capture_console_log_opt_in: true,
  capture_performance_opt_in: true,
  autocapture_exceptions_opt_in: true,
  autocapture_web_vitals_opt_in: true,
  heatmaps_opt_in: true,
  capture_dead_clicks: true,
  surveys_opt_in: true,
} as const;

export async function configurePostHogProjectSettings(
  apiHost: string,
  accessToken: string,
  organizationId: string,
  projectId: number,
  appUrls: readonly string[],
  existingAppUrls?: readonly string[],
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  if (!isValidPostHogProjectId(projectId)) {
    return { ok: false, status: 400, message: "Invalid PostHog project ID." };
  }
  let baseUrls = existingAppUrls;
  if (baseUrls === undefined) {
    const existing = await getPostHogProject(apiHost, accessToken, organizationId, projectId);
    if (!existing.ok) {
      return { ok: false, status: existing.status, message: existing.message };
    }
    baseUrls = existing.appUrls;
  }
  const mergedUrls = [...new Set([...baseUrls, ...appUrls.filter(Boolean)])];
  const res = await timedFetch(
    `${apiHost}/api/organizations/${encodeURIComponent(organizationId)}/projects/${projectId}/`,
    {
      method: "PATCH",
      headers: bearerHeaders(accessToken, true),
      body: JSON.stringify({
        ...FULL_CAPTURE_PROJECT_SETTINGS,
        ...(mergedUrls.length ? { app_urls: mergedUrls } : {}),
      }),
    },
    15_000,
  );
  if (!res) return { ok: false, status: 503, message: "PostHog API unavailable." };
  if (!res.ok) {
    const err = parsePostHogErrorBody(await res.text().catch(() => ""), res.status);
    return { ok: false, status: res.status, message: err.message };
  }
  return { ok: true };
}

/**
 * Creates a new PostHog project with full capture settings enabled.
 * Project limits (1 on Free, 6 on Pay-as-you-go) are ONLY inspected and surfaced if PostHog rejects creation.
 */
export async function createPostHogProject(
  apiHost: string,
  accessToken: string,
  organizationId: string,
  name: string,
  appUrls: readonly string[],
): Promise<PostHogProjectCreateResult> {
  const res = await timedFetch(
    `${apiHost}/api/organizations/${encodeURIComponent(organizationId)}/projects/`,
    {
      method: "POST",
      headers: bearerHeaders(accessToken, true),
      body: JSON.stringify({
        name,
        ...FULL_CAPTURE_PROJECT_SETTINGS,
        ...(appUrls.length ? { app_urls: [...new Set(appUrls.filter(Boolean))] } : {}),
      }),
    },
    20_000,
  );
  if (!res) {
    throw new HttpError("PostHog API unavailable. Retry later.", 502);
  }
  if (res.ok) {
    const raw = await res.json().catch(() => null);
    const project = parseProject(raw);
    if (!project) {
      throw new HttpError("PostHog did not return a valid project token.", 502);
    }
    return { ok: true, project };
  }

  const rawText = await res.text().catch(() => "");
  const err = parsePostHogErrorBody(rawText, res.status);
  if (res.status === 429 || res.status >= 500) {
    throw new HttpError(`PostHog API failed (HTTP ${res.status}): ${err.message}`, 502);
  }
  if (res.status === 401) {
    return {
      ok: false,
      errorCode: "posthog_auth_revoked",
      status: res.status,
      message: "PostHog authorization expired. Reconnect PostHog to continue.",
    };
  }

  // Only inspect and show project limits when PostHog actually rejects creation with a project limit error.
  if (
    res.status === 402 ||
    ((res.status === 400 || res.status === 403) &&
      (err.code === "payment_required" ||
        PROJECT_LIMIT_RE.test(err.message) ||
        PROJECT_LIMIT_RE.test(err.code ?? "")))
  ) {
    const [orgRes, projectsRes] = await Promise.all([
      fetchJson<unknown>(`${apiHost}/api/organizations/${encodeURIComponent(organizationId)}/`, {
        token: accessToken,
        timeoutMs: 10_000,
      }),
      listPostHogProjects(apiHost, accessToken, organizationId),
    ]);
    const existingProjects = projectsRes.ok ? projectsRes.projects.filter((p) => !p.isDemo) : [];
    const orgLimit = orgRes?.ok ? extractOrgProjectLimit(orgRes.data) : null;
    const classified = classifyPostHogProjectLimit({
      orgLimit,
      nonDemoProjectCount: existingProjects.length,
      apiHost,
    });
    return {
      ok: false,
      errorCode: "posthog_project_limit",
      status: res.status,
      limitTier: classified.limitTier,
      projectLimit: classified.projectLimit,
      billingUrl: classified.billingUrl,
      existingProjects,
      message: classified.message,
    };
  }

  if (res.status === 403) {
    return {
      ok: false,
      errorCode: "posthog_permission_denied",
      status: res.status,
      message: `PostHog denied project creation (${err.message}). Verify you have permission to create projects in this organization, or link an existing project.`,
    };
  }

  return {
    ok: false,
    errorCode: "posthog_error",
    status: res.status,
    message: `PostHog rejected project creation (HTTP ${res.status}): ${err.message}`,
  };
}

export function posthogProjectDashboardUrl(apiHost: string, projectId: number): string {
  return `${apiHost.replace(/\/+$/, "")}/project/${projectId}`;
}

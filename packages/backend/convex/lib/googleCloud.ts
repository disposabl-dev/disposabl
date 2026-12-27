import type { Doc, Id } from "../_generated/dataModel";
import { credentials, ensure, HttpError, keyBytes, sealSecret } from "./core";
import { postOAuthToken, resolveOAuthAccessToken, type OAuthTokensUpdate } from "./oauth";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth",
  TOKEN_URL = "https://oauth2.googleapis.com/token",
  USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
export const REQUIRED_GOOGLE_CLOUD_SCOPE = "https://www.googleapis.com/auth/cloud-platform";
export const GOOGLE_CLOUD_OAUTH_SCOPES = ["openid", "email", REQUIRED_GOOGLE_CLOUD_SCOPE] as const;

export type GoogleCloudConn = NonNullable<Doc<"connections">["googleCloud"]>;
export type GoogleCloudTokensUpdate = OAuthTokensUpdate;
export type GoogleApiResponse<T> =
  { ok: true; data: T } | { ok: false; status: number; code?: string; message: string };
export type GoogleOperation<T = unknown> = {
  name?: string;
  done?: boolean;
  response?: T;
  error?: { code?: number; status?: string; message?: string };
};

export const googleCloudConnectionKey = (conn: Doc<"connections">["googleCloud"]) =>
  conn?.accessToken;
const gcScope = (subject: string) => `googleCloud:${subject}`;

export function googleCloudFlowUrl(state: string) {
  keyBytes();
  const { client_id, redirect_uri } = credentials("googleCloud");
  return {
    url: `${AUTH_URL}?${new URLSearchParams({ client_id, redirect_uri, response_type: "code", scope: GOOGLE_CLOUD_OAUTH_SCOPES.join(" "), access_type: "offline", prompt: "consent", include_granted_scopes: "true", state })}`,
  };
}

const postGoogleToken = (params: Record<string, string>) => {
  const { client_id, client_secret } = credentials("googleCloud");
  return postOAuthToken({
    url: TOKEN_URL,
    body: new URLSearchParams({ client_id, client_secret, ...params }),
    providerLabel: "Google Cloud",
    timeoutMs: 10_000,
  });
};

export async function verifyGoogleCloudCode(
  code: string,
  userId: Id<"users">,
): Promise<GoogleCloudConn> {
  const tokens = await postGoogleToken({
    grant_type: "authorization_code",
    code,
    redirect_uri: credentials("googleCloud").redirect_uri,
  });
  ensure(tokens, "Google Cloud authorization failed.");
  ensure(
    tokens.scopes.includes(REQUIRED_GOOGLE_CLOUD_SCOPE),
    "Google Cloud access was not granted. Reconnect Google Cloud and approve Cloud Platform permissions.",
  );
  ensure(
    tokens.refreshToken,
    "Google did not issue an offline refresh token. Reconnect Google Cloud and approve consent.",
  );

  const infoRes = await fetch(USERINFO_URL, {
    headers: { Authorization: `Bearer ${tokens.accessToken}`, Accept: "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!infoRes || (!infoRes.ok && infoRes.status >= 500))
    throw new HttpError("Google userinfo unavailable. Retry later.", 502);
  const info = infoRes.ok
    ? ((await infoRes.json().catch(() => null)) as { sub?: unknown; email?: unknown } | null)
    : null;
  const subject = typeof info?.sub === "string" ? info.sub.trim() : "",
    email = typeof info?.email === "string" ? info.email.trim() : "";
  ensure(
    subject && email,
    "Could not verify your Google Cloud account identity. Reconnect and grant email access.",
  );

  const scope = gcScope(subject);
  const [accessToken, refreshToken] = await Promise.all([
    sealSecret(userId, scope, tokens.accessToken),
    sealSecret(userId, scope, tokens.refreshToken),
  ]);
  return {
    email,
    subject,
    accessToken,
    refreshToken,
    ...(tokens.expiresAt !== undefined && { expiresAt: tokens.expiresAt }),
    scopes: tokens.scopes,
    connectedAt: Date.now(),
  };
}

export const resolveGoogleCloudAccessToken = (
  userId: Id<"users">,
  conn: GoogleCloudConn,
  onRefresh: (update: GoogleCloudTokensUpdate) => Promise<void>,
  opts?: { forceRefresh?: boolean },
) =>
  resolveOAuthAccessToken({
    userId,
    scope: gcScope(conn.subject),
    conn,
    onRefresh,
    forceRefresh: opts?.forceRefresh,
    refresh: (refresh_token) => postGoogleToken({ grant_type: "refresh_token", refresh_token }),
  });

export async function googleApiRequest<T>(
  url: string,
  token: string,
  init?: { method?: "GET" | "POST"; body?: unknown },
): Promise<GoogleApiResponse<T>> {
  const res = await fetch(url, {
    method: init?.method ?? "GET",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(init?.body !== undefined && { "Content-Type": "application/json" }),
    },
    ...(init?.body !== undefined && { body: JSON.stringify(init.body) }),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  }).catch(() => null);
  if (!res) return { ok: false, status: 503, message: "Google Cloud API unavailable." };
  const json = (await res.json().catch(() => null)) as
    (T & { error?: { status?: string; message?: string } }) | null;
  if (!res.ok)
    return {
      ok: false,
      status: res.status,
      code: json?.error?.status,
      message: json?.error?.message?.trim() || `Google API returned HTTP ${res.status}.`,
    };
  return { ok: true, data: (json ?? {}) as T };
}

const RPC_STATUS: Record<number, { status: number; code?: string }> = {
  3: { status: 400 },
  5: { status: 404 },
  6: { status: 409 },
  7: { status: 403 },
  8: { status: 429, code: "RESOURCE_EXHAUSTED" },
  9: { status: 400 },
  16: { status: 401 },
};

export async function pollGoogleOperation<T>(
  origin: string,
  op: GoogleOperation<T>,
  token: string,
  maxAttempts = 10,
): Promise<GoogleApiResponse<T>> {
  let cur = op;
  for (let i = 0; i < maxAttempts; i++) {
    if (cur.done) {
      if (cur.error) {
        const mapped = cur.error.code !== undefined ? RPC_STATUS[cur.error.code] : undefined;
        const status =
          mapped?.status ??
          (cur.error.code && cur.error.code >= 400 && cur.error.code < 600 ? cur.error.code : 500);
        return {
          ok: false,
          status,
          code: cur.error.status ?? mapped?.code,
          message: cur.error.message || "Google Cloud operation failed.",
        };
      }
      return { ok: true, data: (cur.response ?? {}) as T };
    }
    if (!cur.name)
      return { ok: false, status: 502, message: "Google Cloud returned an incomplete operation." };
    await new Promise((r) => setTimeout(r, Math.min(250 * (i + 1), 1_500)));
    const next = await googleApiRequest<GoogleOperation<T>>(
      `${origin}/${cur.name.replace(/^\/+/, "")}`,
      token,
    );
    if (!next.ok) return next;
    cur = next.data;
  }
  return { ok: false, status: 504, message: "Google Cloud operation timed out. Retry shortly." };
}

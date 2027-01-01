import type { Id } from "../_generated/dataModel";
import { credentials, HttpError, keyBytes, sealSecret, unsealSecret } from "./core";

const TOKEN_REFRESH_SKEW_MS = 60_000;
export type OAuthTokensUpdate = { accessToken: string; refreshToken?: string; expiresAt?: number };
export type OAuthTokenResponse = OAuthTokensUpdate & { scopes: string[] };

export function oauthFlowUrl(
  provider: Parameters<typeof credentials>[0],
  authUrl: string,
  state: string,
  extra?: Record<string, string>,
) {
  keyBytes();
  const { client_id, redirect_uri } = credentials(provider);
  return {
    url: `${authUrl}?${new URLSearchParams({ client_id, redirect_uri, response_type: "code", ...extra, state })}`,
  };
}

export const timedFetch = (url: string, init: RequestInit = {}, timeoutMs = 30_000) =>
  fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(timeoutMs) }).catch(
    () => null,
  );

export const bearerHeaders = (token: string, json = false): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/json",
  ...(json && { "Content-Type": "application/json" }),
});

export async function fetchJson<T>(
  url: string,
  opts: { token: string; method?: string; body?: unknown; timeoutMs?: number },
): Promise<{ ok: boolean; status: number; data: T | null } | null> {
  const hasBody = opts.body !== undefined;
  const res = await timedFetch(
    url,
    {
      method: opts.method ?? (hasBody ? "POST" : "GET"),
      headers: bearerHeaders(opts.token, hasBody),
      ...(hasBody && { body: JSON.stringify(opts.body) }),
    },
    opts.timeoutMs,
  );
  if (!res) return null;
  return {
    ok: res.ok,
    status: res.status,
    data: (await res.json().catch(() => null)) as T | null,
  };
}

export async function postOAuthToken(opts: {
  url: string;
  body: URLSearchParams;
  providerLabel: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<OAuthTokenResponse | null> {
  const res = await timedFetch(
    opts.url,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        ...opts.headers,
      },
      body: opts.body,
    },
    opts.timeoutMs ?? 15_000,
  );
  if (!res || (!res.ok && ![400, 401, 403].includes(res.status)))
    throw new HttpError(`${opts.providerLabel} OAuth unavailable. Retry later.`, 502);
  if (!res.ok) return null;
  const data = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    scope?: unknown;
  } | null;
  if (typeof data?.access_token !== "string" || !data.access_token) return null;
  const ttl =
    typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
      ? data.expires_in
      : undefined;
  return {
    accessToken: data.access_token,
    refreshToken:
      typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined,
    expiresAt: ttl ? Date.now() + ttl * 1000 : undefined,
    scopes: typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : [],
  };
}

export async function resolveOAuthAccessToken(opts: {
  userId: Id<"users">;
  scope: string;
  conn: { accessToken: string; refreshToken?: string; expiresAt?: number };
  refresh: (refreshToken: string) => Promise<OAuthTokensUpdate | null>;
  onRefresh: (update: OAuthTokensUpdate) => Promise<void>;
  forceRefresh?: boolean;
}): Promise<string | null> {
  const { userId, scope, conn } = opts,
    needsRefresh =
      Boolean(opts.forceRefresh) ||
      (conn.expiresAt !== undefined && conn.expiresAt <= Date.now() + TOKEN_REFRESH_SKEW_MS);
  if (!needsRefresh) {
    const plain = await unsealSecret(userId, scope, conn.accessToken);
    if (plain) return plain;
  }
  const plainRefresh = conn.refreshToken
    ? await unsealSecret(userId, scope, conn.refreshToken)
    : null;
  if (!plainRefresh) return needsRefresh ? null : unsealSecret(userId, scope, conn.accessToken);
  const refreshed = await opts.refresh(plainRefresh);
  if (!refreshed) return null;
  const [accessToken, refreshToken] = await Promise.all([
    sealSecret(userId, scope, refreshed.accessToken),
    refreshed.refreshToken
      ? sealSecret(userId, scope, refreshed.refreshToken)
      : Promise.resolve(conn.refreshToken),
  ]);
  await opts.onRefresh({
    accessToken,
    ...(refreshToken && { refreshToken }),
    ...(refreshed.expiresAt !== undefined && { expiresAt: refreshed.expiresAt }),
  });
  return refreshed.accessToken;
}

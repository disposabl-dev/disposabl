import { ConvexError } from "convex/values";
import type { Doc, Id } from "../_generated/dataModel";
import { credentials, ensure, HttpError, keyBytes, sealSecret, unsealSecret } from "./core";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const TOKEN_REFRESH_SKEW_MS = 60_000;

export const REQUIRED_GOOGLE_CLOUD_SCOPE = "https://www.googleapis.com/auth/cloud-platform";

export const GOOGLE_CLOUD_OAUTH_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/cloud-platform",
] as const;

type GoogleCloudConn = NonNullable<Doc<"connections">["googleCloud"]>;

export type GoogleCloudTokensUpdate = {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
};

export const googleCloudConnectionKey = (conn: Doc<"connections">["googleCloud"]) =>
  conn?.accessToken;

function gcScope(subject: string) {
  return `googleCloud:${subject}`;
}

export function googleCloudFlowUrl(state: string) {
  keyBytes();
  const { client_id, redirect_uri } = credentials("googleCloud");
  const url = `${GOOGLE_AUTH_URL}?${new URLSearchParams({
    client_id,
    redirect_uri,
    response_type: "code",
    scope: GOOGLE_CLOUD_OAUTH_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  })}`;
  return { url };
}

async function postGoogleToken(params: Record<string, string>): Promise<{
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  scopes: string[];
} | null> {
  const { client_id, client_secret } = credentials("googleCloud");
  const body = new URLSearchParams({
    ...params,
    client_id,
    client_secret,
  });
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body,
    redirect: "error",
  }).catch(() => null);
  if (!res) throw new HttpError("Google Cloud OAuth unavailable. Retry later.", 502);
  if (res.status === 400 || res.status === 401 || res.status === 403) return null;
  if (!res.ok) throw new HttpError("Google Cloud OAuth unavailable. Retry later.", 502);
  const data = (await res.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    scope?: unknown;
  } | null;
  if (typeof data?.access_token !== "string" || !data.access_token) return null;
  const refreshToken =
    typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined;
  const expiresAt =
    typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
      ? Date.now() + data.expires_in * 1000
      : undefined;
  const scopes =
    typeof data.scope === "string"
      ? Array.from(new Set(data.scope.trim().split(/\s+/).filter(Boolean)))
      : [];
  return { accessToken: data.access_token, refreshToken, expiresAt, scopes };
}

export async function verifyGoogleCloudCode(
  code: string,
  userId: Id<"users">,
): Promise<GoogleCloudConn> {
  const { redirect_uri } = credentials("googleCloud");
  const tokens = await postGoogleToken({
    grant_type: "authorization_code",
    code,
    redirect_uri,
  });
  ensure(tokens, "Google Cloud authorization failed.");
  ensure(
    tokens.scopes.includes(REQUIRED_GOOGLE_CLOUD_SCOPE),
    "Google Cloud access permission was not granted. Reconnect Google Cloud and grant access to Google Cloud.",
  );
  ensure(
    tokens.refreshToken,
    "Google Cloud did not return an offline refresh token. Reconnect Google Cloud and approve consent to enable background provisioning.",
  );

  const userinfoRes = await fetch(GOOGLE_USERINFO_URL, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${tokens.accessToken}`,
      Accept: "application/json",
    },
    redirect: "error",
  }).catch(() => null);
  if (!userinfoRes) throw new HttpError("Google Cloud user info unavailable. Retry later.", 502);
  if (userinfoRes.status === 401 || userinfoRes.status === 403) {
    throw new ConvexError("Google Cloud authorization failed.");
  }
  if (!userinfoRes.ok) throw new HttpError("Google Cloud user info unavailable. Retry later.", 502);

  const userinfo = (await userinfoRes.json().catch(() => null)) as {
    sub?: unknown;
    email?: unknown;
    email_verified?: unknown;
  } | null;
  const subject = typeof userinfo?.sub === "string" ? userinfo.sub.trim() : "";
  const email = typeof userinfo?.email === "string" ? userinfo.email.trim() : "";
  ensure(
    subject && email && userinfo?.email_verified !== false,
    "Could not verify your Google Cloud account email. Reconnect Google Cloud and approve email access.",
  );

  const scope = gcScope(subject);
  const [sealedAccess, sealedRefresh] = await Promise.all([
    sealSecret(userId, scope, tokens.accessToken),
    sealSecret(userId, scope, tokens.refreshToken),
  ]);
  return {
    email,
    subject,
    accessToken: sealedAccess,
    refreshToken: sealedRefresh,
    ...(tokens.expiresAt !== undefined ? { expiresAt: tokens.expiresAt } : {}),
    scopes: tokens.scopes,
    connectedAt: Date.now(),
  };
}

export async function resolveGoogleCloudAccessToken(
  userId: Id<"users">,
  conn: GoogleCloudConn,
  onRefresh: (update: GoogleCloudTokensUpdate) => Promise<void>,
  opts?: { forceRefresh?: boolean },
): Promise<string | null> {
  const scope = gcScope(conn.subject);
  const needsRefresh =
    Boolean(opts?.forceRefresh) ||
    (conn.expiresAt !== undefined && conn.expiresAt <= Date.now() + TOKEN_REFRESH_SKEW_MS);

  if (!needsRefresh) {
    const plain = await unsealSecret(userId, scope, conn.accessToken);
    if (plain) return plain;
  }

  if (!conn.refreshToken) return null;
  const plainRefresh = await unsealSecret(userId, scope, conn.refreshToken);
  if (!plainRefresh) return null;

  const refreshed = await postGoogleToken({
    grant_type: "refresh_token",
    refresh_token: plainRefresh,
  });
  if (!refreshed) return null;
  if (refreshed.scopes.length > 0 && !refreshed.scopes.includes(REQUIRED_GOOGLE_CLOUD_SCOPE)) {
    return null;
  }

  const [sealedAccess, sealedRefresh] = await Promise.all([
    sealSecret(userId, scope, refreshed.accessToken),
    refreshed.refreshToken
      ? sealSecret(userId, scope, refreshed.refreshToken)
      : Promise.resolve(conn.refreshToken),
  ]);
  await onRefresh({
    accessToken: sealedAccess,
    ...(sealedRefresh ? { refreshToken: sealedRefresh } : {}),
    ...(refreshed.expiresAt !== undefined ? { expiresAt: refreshed.expiresAt } : {}),
  });
  return refreshed.accessToken;
}

import { importPKCS8, SignJWT } from "jose";
import type { Doc, Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import { ensure, sealSecret, unsealSecret } from "./core";
import { SCOPES } from "./crypto";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const CRM_API_BASE = "https://cloudresourcemanager.googleapis.com/v3";
const SERVICE_USAGE_API_BASE = "https://serviceusage.googleapis.com/v1";
const FIREBASE_API_BASE = "https://firebase.googleapis.com/v1beta1";
const ASC_API_BASE = "https://api.appstoreconnect.apple.com";

const TOKEN_REFRESH_SKEW_MS = 60_000;
const DEFAULT_MAX_LRO_POLLS = 15;
const ANDROID_PACKAGE_RE = /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const APPLE_BUNDLE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*(?:\.[a-zA-Z0-9][a-zA-Z0-9-]*)+$/;
const SAFE_OP_NAME_RE = /^[A-Za-z0-9/_.:-]+$/;
const SAFE_RESOURCE_SEGMENT_RE = /^[A-Za-z0-9:._-]+$/;
const FIREBASE_TERMS_RE = /\b(?:terms(?:\s+of\s+service)?|tos)\b|terms_of_service/i;
const QUOTA_ERROR_RE =
  /quota|resource_exhausted|project\s+limit|limit\s+exceeded|too\s+many\s+projects|exceeded\s+.*limit/i;

const PROJECT_ID_ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";

export type GoogleCloudConnection = NonNullable<Doc<"connections">["googleCloud"]>;
export type ApnsConnection = NonNullable<Doc<"connections">["apns"]>;
export type AppleConnection = NonNullable<Doc<"connections">["apple"]>;
export type AndroidPushConnection = NonNullable<Doc<"appConnections">["androidPush"]>;
export type ApplePushConnection = NonNullable<Doc<"appConnections">["applePush"]>;

export type GoogleCloudTokenRefreshUpdate = {
  subject: string;
  expectedAccessToken: string;
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
};

export type AndroidPushErrorCode =
  | "android_push_not_connected"
  | "android_push_auth_revoked"
  | "android_push_permission_denied"
  | "android_push_quota_exceeded"
  | "android_push_firebase_terms_required"
  | "android_push_transient"
  | "android_push_error";

export type AndroidPushError = {
  ok: false;
  code: AndroidPushErrorCode;
  retryable: boolean;
  message: string;
  projectId?: string;
  partial?: AndroidPushConnection;
};

export type AndroidPushResult =
  | { ok: true; androidPush: AndroidPushConnection }
  | AndroidPushError;

export type ApplePushErrorCode =
  | "apple_push_not_connected"
  | "apple_push_asc_required"
  | "apple_push_auth_revoked"
  | "apple_push_permission_denied"
  | "apple_push_bundle_id_taken"
  | "apple_push_transient"
  | "apple_push_error";

export type ApplePushError = {
  ok: false;
  code: ApplePushErrorCode;
  retryable: boolean;
  message: string;
};

export type ApplePushResult =
  | { ok: true; applePush: ApplePushConnection }
  | ApplePushError;

export type ProvisionAndroidPushOptions = {
  maxPollAttempts?: number;
  sleep?: (ms: number) => Promise<void>;
  generateSuffix?: () => string;
  now?: () => number;
};

export type ProvisionApplePushOptions = {
  now?: () => number;
};

export function googleCloudScope(subject: string): string {
  return `googleCloud:${subject}`;
}

export function validateAndroidPackageName(raw: string): string {
  const value = raw.trim();
  ensure(
    value.length > 0 && value.length <= 150 && ANDROID_PACKAGE_RE.test(value),
    "Android package name must be a valid reverse-DNS identifier like com.example.myapp.",
    400,
  );
  return value;
}

export function validateAppleBundleId(raw: string): string {
  const value = raw.trim();
  ensure(
    value.length > 0 && value.length <= 150 && APPLE_BUNDLE_ID_RE.test(value),
    "Apple bundle ID must be a valid reverse-DNS identifier like com.example.myapp.",
    400,
  );
  return value;
}

function randomLowerAlnum(length: number): string {
  const limit = 256 - (256 % PROJECT_ID_ALPHABET.length);
  let out = "";
  const buf = new Uint8Array(length * 2);
  while (out.length < length) {
    crypto.getRandomValues(buf);
    for (const byte of buf) {
      if (byte < limit) {
        out += PROJECT_ID_ALPHABET[byte % PROJECT_ID_ALPHABET.length];
        if (out.length === length) break;
      }
    }
  }
  return out;
}

export function generateGcpProjectId(appSlug: string, customSuffix?: string): string {
  const rawSuffix = (customSuffix ?? randomLowerAlnum(6))
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 6);
  const suffix = rawSuffix.length === 6 ? rawSuffix : (rawSuffix + randomLowerAlnum(6)).slice(0, 6);
  const slugPart =
    appSlug
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 13)
      .replace(/-+$/g, "") || "app";
  return `disposabl-${slugPart}-${suffix}`;
}

function sanitizeGcpDisplayName(appName: string, appSlug: string): string {
  const clean = (raw: string) =>
    raw
      .normalize("NFKC")
      .replace(/[^A-Za-z0-9' !-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 30)
      .trim();
  let candidate = clean(appName) || clean(appSlug) || "Disposabl App";
  if (candidate.length < 4) {
    candidate = `${candidate} App`.slice(0, 30).trim();
  }
  return candidate.length >= 4 ? candidate : "Disposabl App";
}

function sanitizeAscBundleName(appName: string, bundleId: string): string {
  const clean = (raw: string) =>
    raw
      .normalize("NFKC")
      .replace(/[^A-Za-z0-9 ]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100);
  return clean(appName) || clean(bundleId.replace(/\./g, " ")) || "Disposabl App";
}

function encodePathSegmentPreserveColon(segment: string): string | null {
  if (!segment || segment.includes("..") || !SAFE_RESOURCE_SEGMENT_RE.test(segment)) return null;
  return encodeURIComponent(segment).replace(/%3A/gi, ":");
}

function decodeBase64Utf8(raw: string): string | null {
  const normalized = raw.replace(/\s+/g, "").replace(/-/g, "+").replace(/_/g, "/");
  if (!normalized) return null;
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  try {
    const bin = atob(padded);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type GoogleRpcError = {
  code?: unknown;
  message?: unknown;
  status?: unknown;
  details?: unknown;
};

type GoogleLroResponse = {
  name?: unknown;
  done?: unknown;
  response?: Record<string, unknown>;
  error?: GoogleRpcError;
};

function parseGoogleErrorText(raw: string, fallbackStatus: number): GoogleRpcError {
  if (!raw.trim()) return { code: fallbackStatus, message: `HTTP ${fallbackStatus}` };
  try {
    const parsed = JSON.parse(raw) as { error?: GoogleRpcError; message?: unknown; status?: unknown };
    if (parsed.error && typeof parsed.error === "object") return parsed.error;
    return {
      code: fallbackStatus,
      message: typeof parsed.message === "string" ? parsed.message : raw.slice(0, 300),
      status: parsed.status,
    };
  } catch {
    return { code: fallbackStatus, message: raw.slice(0, 300) };
  }
}

function isGoogleAlreadyExists(httpStatus: number, rpcError?: GoogleRpcError): boolean {
  if (httpStatus === 409) return true;
  if (!rpcError) return false;
  if (rpcError.status === "ALREADY_EXISTS") return true;
  if (rpcError.code === 6 || rpcError.code === 409) return true;
  return false;
}

function mapGoogleError(params: {
  httpStatus: number;
  rpcError?: GoogleRpcError;
  step: string;
  projectId?: string;
  checkFirebaseTerms?: boolean;
}): AndroidPushError {
  const { httpStatus, rpcError, step, projectId, checkFirebaseTerms } = params;
  const rpcCode = typeof rpcError?.code === "number" ? rpcError.code : undefined;
  const rpcStatus = typeof rpcError?.status === "string" ? rpcError.status.toUpperCase() : "";
  const rpcMessage =
    typeof rpcError?.message === "string" && rpcError.message.trim()
      ? rpcError.message.trim()
      : `HTTP ${httpStatus}`;
  const detailsText = rpcError?.details ? JSON.stringify(rpcError.details) : "";
  const combined = `${rpcStatus} ${rpcMessage} ${detailsText}`;
  const withProject = projectId ? { projectId } : {};

  if (httpStatus === 401 || rpcCode === 16 || rpcStatus === "UNAUTHENTICATED") {
    return {
      ok: false,
      code: "android_push_auth_revoked",
      retryable: false,
      message: `Google Cloud authorization expired while ${step}. Reconnect Google Cloud in Connections and retry.`,
      ...withProject,
    };
  }

  if (
    checkFirebaseTerms &&
    (httpStatus === 400 ||
      httpStatus === 403 ||
      rpcCode === 3 ||
      rpcCode === 7 ||
      rpcCode === 9 ||
      rpcStatus === "FAILED_PRECONDITION" ||
      rpcStatus === "PERMISSION_DENIED") &&
    FIREBASE_TERMS_RE.test(combined)
  ) {
    return {
      ok: false,
      code: "android_push_firebase_terms_required",
      retryable: false,
      message:
        "Accept the Firebase Terms of Service once at https://console.firebase.google.com/ with your connected Google Cloud account, then retry push provisioning.",
      ...withProject,
    };
  }

  if (
    httpStatus === 429 ||
    rpcCode === 8 ||
    rpcStatus === "RESOURCE_EXHAUSTED" ||
    QUOTA_ERROR_RE.test(combined)
  ) {
    return {
      ok: false,
      code: "android_push_quota_exceeded",
      retryable: false,
      message: `Google Cloud quota exceeded while ${step} (${rpcMessage}). Delete unused Google Cloud projects or request a quota increase, then retry.`,
      ...withProject,
    };
  }

  if (httpStatus === 403 || rpcCode === 7 || rpcStatus === "PERMISSION_DENIED") {
    return {
      ok: false,
      code: "android_push_permission_denied",
      retryable: false,
      message: `Google Cloud denied permission while ${step} (${rpcMessage}). Verify your Google Cloud account permissions and organization policies, then retry.`,
      ...withProject,
    };
  }

  if (
    httpStatus >= 500 ||
    httpStatus === 408 ||
    rpcCode === 4 ||
    rpcCode === 13 ||
    rpcCode === 14 ||
    rpcStatus === "UNAVAILABLE" ||
    rpcStatus === "DEADLINE_EXCEEDED" ||
    rpcStatus === "INTERNAL"
  ) {
    return {
      ok: false,
      code: "android_push_transient",
      retryable: true,
      message: `Google Cloud temporarily failed while ${step} (${rpcMessage}). Retry push provisioning shortly.`,
      ...withProject,
    };
  }

  return {
    ok: false,
    code: "android_push_error",
    retryable: false,
    message: `Google Cloud rejected ${step} (${rpcMessage}).`,
    ...withProject,
  };
}

class GoogleCloudSession {
  private sealedAccessToken: string;
  private sealedRefreshToken?: string;
  private expiresAt?: number;
  private plainAccessToken: string | null = null;
  private readonly scope: string;
  private readonly now: () => number;

  constructor(
    private readonly userId: Id<"users">,
    private readonly conn: GoogleCloudConnection,
    private readonly onRefreshTokens: (update: GoogleCloudTokenRefreshUpdate) => Promise<void>,
    now?: () => number,
  ) {
    this.sealedAccessToken = conn.accessToken;
    this.sealedRefreshToken = conn.refreshToken;
    this.expiresAt = conn.expiresAt;
    this.scope = googleCloudScope(conn.subject);
    this.now = now ?? (() => Date.now());
  }

  async getAccessToken(
    projectId?: string,
  ): Promise<{ ok: true; token: string; refreshed: boolean } | AndroidPushError> {
    const needsRefresh =
      this.expiresAt !== undefined && this.expiresAt <= this.now() + TOKEN_REFRESH_SKEW_MS;

    if (!needsRefresh) {
      if (this.plainAccessToken) return { ok: true, token: this.plainAccessToken, refreshed: false };
      const plain = await unsealSecret(this.userId, this.scope, this.sealedAccessToken);
      if (plain) {
        this.plainAccessToken = plain;
        return { ok: true, token: plain, refreshed: false };
      }
    }

    const refreshed = await this.refreshAccessToken(projectId);
    return refreshed.ok ? { ok: true, token: refreshed.token, refreshed: true } : refreshed;
  }

  async refreshAccessToken(
    projectId?: string,
  ): Promise<{ ok: true; token: string } | AndroidPushError> {
    const withProject = projectId ? { projectId } : {};
    if (!this.sealedRefreshToken) {
      return {
        ok: false,
        code: "android_push_auth_revoked",
        retryable: false,
        message:
          "Google Cloud authorization expired and no refresh token is available. Reconnect Google Cloud in Connections.",
        ...withProject,
      };
    }

    const plainRefresh = await unsealSecret(this.userId, this.scope, this.sealedRefreshToken);
    if (!plainRefresh) {
      return {
        ok: false,
        code: "android_push_auth_revoked",
        retryable: false,
        message:
          "Saved Google Cloud refresh token could not be decrypted. Reconnect Google Cloud in Connections.",
        ...withProject,
      };
    }

    const clientId = env.GOOGLE_CLOUD_OAUTH_CLIENT_ID;
    const clientSecret = env.GOOGLE_CLOUD_OAUTH_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return {
        ok: false,
        code: "android_push_auth_revoked",
        retryable: false,
        message:
          "Google Cloud authorization expired and OAuth token refresh is not configured. Reconnect Google Cloud in Connections.",
        ...withProject,
      };
    }

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        grant_type: "refresh_token",
        refresh_token: plainRefresh,
      }),
      redirect: "error",
    }).catch(() => null);

    if (!res) {
      return {
        ok: false,
        code: "android_push_transient",
        retryable: true,
        message: "Could not reach Google OAuth to refresh your Google Cloud session. Retry shortly.",
        ...withProject,
      };
    }

    if (res.status === 429 || res.status >= 500) {
      return {
        ok: false,
        code: "android_push_transient",
        retryable: true,
        message: `Google OAuth temporarily failed while refreshing your Google Cloud session (HTTP ${res.status}). Retry shortly.`,
        ...withProject,
      };
    }

    if (res.status === 400 || res.status === 401 || res.status === 403) {
      return {
        ok: false,
        code: "android_push_auth_revoked",
        retryable: false,
        message:
          "Google Cloud authorization was revoked or expired. Reconnect Google Cloud in Connections and retry.",
        ...withProject,
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        code: "android_push_transient",
        retryable: true,
        message: `Google OAuth returned HTTP ${res.status} while refreshing your session. Retry shortly.`,
        ...withProject,
      };
    }

    const data = (await res.json().catch(() => null)) as {
      access_token?: unknown;
      refresh_token?: unknown;
      expires_in?: unknown;
    } | null;

    if (typeof data?.access_token !== "string" || !data.access_token) {
      return {
        ok: false,
        code: "android_push_auth_revoked",
        retryable: false,
        message:
          "Google OAuth did not return an access token. Reconnect Google Cloud in Connections and retry.",
        ...withProject,
      };
    }

    const nextExpiresAt =
      typeof data.expires_in === "number" && Number.isFinite(data.expires_in) && data.expires_in > 0
        ? this.now() + data.expires_in * 1000
        : undefined;
    const rotatedRefresh =
      typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : undefined;

    const [nextSealedAccess, nextSealedRefresh] = await Promise.all([
      sealSecret(this.userId, this.scope, data.access_token),
      rotatedRefresh ? sealSecret(this.userId, this.scope, rotatedRefresh) : Promise.resolve(undefined),
    ]);

    const expectedAccessToken = this.sealedAccessToken;
    await this.onRefreshTokens({
      subject: this.conn.subject,
      expectedAccessToken,
      accessToken: nextSealedAccess,
      ...(nextSealedRefresh !== undefined ? { refreshToken: nextSealedRefresh } : {}),
      ...(nextExpiresAt !== undefined ? { expiresAt: nextExpiresAt } : {}),
    });

    this.sealedAccessToken = nextSealedAccess;
    if (nextSealedRefresh !== undefined) this.sealedRefreshToken = nextSealedRefresh;
    if (nextExpiresAt !== undefined) this.expiresAt = nextExpiresAt;
    this.plainAccessToken = data.access_token;

    return { ok: true, token: data.access_token };
  }

  async fetchJson<T>(params: {
    url: string;
    method: "GET" | "POST";
    body?: unknown;
    step: string;
    projectId?: string;
    checkFirebaseTerms?: boolean;
  }): Promise<
    | { ok: true; data: T }
    | { ok: false; alreadyExists: boolean; error: AndroidPushError }
  > {
    const { url, method, body, step, projectId, checkFirebaseTerms } = params;
    const withProject = projectId ? { projectId } : {};

    const initialToken = await this.getAccessToken(projectId);
    if (!initialToken.ok) return { ok: false, alreadyExists: false, error: initialToken };

    const execute = (token: string) =>
      fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
      }).catch(() => null);

    let res = await execute(initialToken.token);
    if (res?.status === 401 && !initialToken.refreshed) {
      const refreshed = await this.refreshAccessToken(projectId);
      if (!refreshed.ok) return { ok: false, alreadyExists: false, error: refreshed };
      res = await execute(refreshed.token);
    }

    if (!res) {
      return {
        ok: false,
        alreadyExists: false,
        error: {
          ok: false,
          code: "android_push_transient",
          retryable: true,
          message: `Network error while ${step}. Retry push provisioning shortly.`,
          ...withProject,
        },
      };
    }

    if (!res.ok) {
      const raw = await res.text().catch(() => "");
      const rpcError = parseGoogleErrorText(raw, res.status);
      return {
        ok: false,
        alreadyExists: isGoogleAlreadyExists(res.status, rpcError),
        error: mapGoogleError({
          httpStatus: res.status,
          rpcError,
          step,
          projectId,
          checkFirebaseTerms,
        }),
      };
    }

    const data = (await res.json().catch(() => null)) as T | null;
    if (data === null) {
      return {
        ok: false,
        alreadyExists: false,
        error: {
          ok: false,
          code: "android_push_transient",
          retryable: true,
          message: `Google Cloud returned an unreadable response while ${step}. Retry push provisioning.`,
          ...withProject,
        },
      };
    }

    return { ok: true, data };
  }
}

async function pollGoogleLro(params: {
  session: GoogleCloudSession;
  baseUrl: string;
  initial: GoogleLroResponse;
  step: string;
  projectId?: string;
  checkFirebaseTerms?: boolean;
  maxPollAttempts: number;
  sleep: (ms: number) => Promise<void>;
}): Promise<
  | { ok: true; response: Record<string, unknown> | undefined }
  | { ok: false; alreadyExists: boolean; error: AndroidPushError }
> {
  const { session, baseUrl, initial, step, projectId, checkFirebaseTerms, maxPollAttempts, sleep } =
    params;
  const withProject = projectId ? { projectId } : {};

  let op: GoogleLroResponse = initial;
  for (let attempt = 0; attempt <= maxPollAttempts; attempt++) {
    if (op.done === true) {
      if (op.error) {
        const rpcCode = typeof op.error.code === "number" ? op.error.code : 500;
        return {
          ok: false,
          alreadyExists: isGoogleAlreadyExists(rpcCode === 6 ? 409 : 0, op.error),
          error: mapGoogleError({
            httpStatus: rpcCode >= 100 ? rpcCode : 400,
            rpcError: op.error,
            step,
            projectId,
            checkFirebaseTerms,
          }),
        };
      }
      return { ok: true, response: op.response };
    }

    if (attempt === maxPollAttempts) break;

    const rawName = typeof op.name === "string" ? op.name.trim().replace(/^\/+/, "") : "";
    if (!rawName || rawName.includes("..") || rawName.includes("://") || !SAFE_OP_NAME_RE.test(rawName)) {
      return {
        ok: false,
        alreadyExists: false,
        error: {
          ok: false,
          code: "android_push_transient",
          retryable: true,
          message: `Google Cloud returned an invalid operation reference while ${step}. Retry push provisioning.`,
          ...withProject,
        },
      };
    }

    const delayMs = Math.min(1500, Math.round(150 * Math.pow(1.6, attempt)));
    await sleep(delayMs);

    const polled = await session.fetchJson<GoogleLroResponse>({
      url: `${baseUrl}/${rawName}`,
      method: "GET",
      step: `polling ${step}`,
      projectId,
      checkFirebaseTerms,
    });
    if (!polled.ok) return polled;
    op = polled.data;
  }

  return {
    ok: false,
    alreadyExists: false,
    error: {
      ok: false,
      code: "android_push_transient",
      retryable: true,
      message: `Timed out waiting for ${step}. Retry push provisioning shortly.`,
      ...withProject,
    },
  };
}

async function fetchAndroidPushConfig(params: {
  session: GoogleCloudSession;
  userId: Id<"users">;
  appId: Id<"apps">;
  projectId: string;
  androidAppId: string;
}): Promise<
  | { ok: true; sealedConfig: string }
  | { ok: false; fatalAuth: boolean; error: AndroidPushError }
> {
  const { session, userId, appId, projectId, androidAppId } = params;
  const encodedAppId = encodePathSegmentPreserveColon(androidAppId);
  if (!encodedAppId) {
    return {
      ok: false,
      fatalAuth: false,
      error: {
        ok: false,
        code: "android_push_transient",
        retryable: true,
        message: "Invalid Firebase Android app identifier when fetching google-services.json.",
        projectId,
      },
    };
  }

  const res = await session.fetchJson<{ configFileContents?: unknown }>({
    url: `${FIREBASE_API_BASE}/projects/${encodeURIComponent(projectId)}/androidApps/${encodedAppId}/config`,
    method: "GET",
    step: "fetching Android push config (google-services.json)",
    projectId,
  });

  if (!res.ok) {
    const fatalAuth =
      res.error.code === "android_push_auth_revoked" ||
      res.error.code === "android_push_permission_denied";
    return { ok: false, fatalAuth, error: res.error };
  }

  const rawB64 = typeof res.data.configFileContents === "string" ? res.data.configFileContents : "";
  const decoded = rawB64 ? decodeBase64Utf8(rawB64) : null;
  let parsed: unknown = null;
  if (decoded) {
    try {
      parsed = JSON.parse(decoded);
    } catch {
      parsed = null;
    }
  }

  if (!decoded || typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return {
      ok: false,
      fatalAuth: false,
      error: {
        ok: false,
        code: "android_push_transient",
        retryable: true,
        message: "Firebase returned an invalid google-services.json payload. Retry push provisioning.",
        projectId,
      },
    };
  }

  const sealedConfig = await sealSecret(userId, SCOPES.appAndroidPush(appId), decoded);
  return { ok: true, sealedConfig };
}

function extractProjectNumber(value: unknown): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return String(value);
  return null;
}

async function lookupFirebaseProjectNumber(
  session: GoogleCloudSession,
  projectId: string,
): Promise<{ ok: true; projectNumber: string } | AndroidPushError> {
  const res = await session.fetchJson<{ projectNumber?: unknown }>({
    url: `${FIREBASE_API_BASE}/projects/${encodeURIComponent(projectId)}`,
    method: "GET",
    step: "reading Firebase project details",
    projectId,
  });
  if (!res.ok) return res.error;
  const projectNumber = extractProjectNumber(res.data.projectNumber);
  if (!projectNumber) {
    return {
      ok: false,
      code: "android_push_transient",
      retryable: true,
      message: "Firebase did not return a project number. Retry push provisioning.",
      projectId,
    };
  }
  return { ok: true, projectNumber };
}

async function lookupFirebaseAndroidAppId(
  session: GoogleCloudSession,
  projectId: string,
  packageName: string,
): Promise<{ ok: true; androidAppId: string } | AndroidPushError> {
  let pageToken: string | undefined;
  for (let page = 0; page < 5; page++) {
    const query = pageToken
      ? `?pageSize=100&pageToken=${encodeURIComponent(pageToken)}`
      : "?pageSize=100";
    const res = await session.fetchJson<{
      apps?: Array<{ appId?: unknown; packageName?: unknown }>;
      nextPageToken?: unknown;
    }>({
      url: `${FIREBASE_API_BASE}/projects/${encodeURIComponent(projectId)}/androidApps${query}`,
      method: "GET",
      step: "listing Firebase Android apps",
      projectId,
    });
    if (!res.ok) return res.error;
    const match = (res.data.apps ?? []).find(
      (item) =>
        item.packageName === packageName &&
        typeof item.appId === "string" &&
        item.appId.trim().length > 0,
    );
    if (match && typeof match.appId === "string") {
      return { ok: true, androidAppId: match.appId.trim() };
    }
    pageToken =
      typeof res.data.nextPageToken === "string" && res.data.nextPageToken.trim()
        ? res.data.nextPageToken.trim()
        : undefined;
    if (!pageToken) break;
  }

  return {
    ok: false,
    code: "android_push_error",
    retryable: false,
    message: `Could not locate registered Android app "${packageName}" in Firebase project "${projectId}".`,
    projectId,
  };
}

export async function provisionAndroidPush(params: {
  userId: Id<"users">;
  appId: Id<"apps">;
  appName: string;
  appSlug: string;
  packageName: string;
  googleCloud: GoogleCloudConnection | null;
  existing: AndroidPushConnection | null;
  onRefreshTokens: (update: GoogleCloudTokenRefreshUpdate) => Promise<void>;
  options?: ProvisionAndroidPushOptions;
}): Promise<AndroidPushResult> {
  const { userId, appId, appName, appSlug, packageName, googleCloud, existing, onRefreshTokens, options } =
    params;

  const hasExistingIds = Boolean(
    existing &&
      existing.packageName === packageName &&
      existing.projectId &&
      existing.projectNumber &&
      existing.androidAppId,
  );

  // Fast-path idempotency: already fully provisioned for this packageName.
  if (hasExistingIds && existing?.googleServicesJson) {
    return { ok: true, androidPush: existing };
  }

  if (!googleCloud) {
    if (hasExistingIds && existing) return { ok: true, androidPush: existing };
    return {
      ok: false,
      code: "android_push_not_connected",
      retryable: false,
      message:
        "Connect Google Cloud in Connections before provisioning Android push notifications.",
    };
  }

  const session = new GoogleCloudSession(userId, googleCloud, onRefreshTokens, options?.now);

  // Idempotent config backfill when identifiers were already saved without googleServicesJson.
  if (hasExistingIds && existing) {
    const configRes = await fetchAndroidPushConfig({
      session,
      userId,
      appId,
      projectId: existing.projectId,
      androidAppId: existing.androidAppId,
    });
    if (configRes.ok) {
      return {
        ok: true,
        androidPush: { ...existing, googleServicesJson: configRes.sealedConfig },
      };
    }
    if (configRes.fatalAuth) {
      return { ...configRes.error, partial: existing };
    }
    return { ok: true, androidPush: existing };
  }

  const maxPollAttempts = options?.maxPollAttempts ?? DEFAULT_MAX_LRO_POLLS;
  const sleep = options?.sleep ?? defaultSleep;
  const displayName = sanitizeGcpDisplayName(appName, appSlug);

  // Step A: Create GCP project (retry once on 409 ALREADY_EXISTS with fresh suffix).
  let projectId = "";
  let created = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    projectId = generateGcpProjectId(appSlug, options?.generateSuffix?.());
    const createRes = await session.fetchJson<GoogleLroResponse>({
      url: `${CRM_API_BASE}/projects`,
      method: "POST",
      body: { projectId, displayName },
      step: "creating the Google Cloud project",
    });

    if (!createRes.ok) {
      if (createRes.alreadyExists && attempt === 0) continue;
      if (createRes.alreadyExists) {
        return {
          ok: false,
          code: "android_push_transient",
          retryable: true,
          message:
            "Could not allocate a unique Google Cloud project ID due to a collision. Retry push provisioning.",
        };
      }
      return createRes.error;
    }

    const polled = await pollGoogleLro({
      session,
      baseUrl: CRM_API_BASE,
      initial: createRes.data,
      step: "creating the Google Cloud project",
      maxPollAttempts,
      sleep,
    });

    if (!polled.ok) {
      if (polled.alreadyExists && attempt === 0) continue;
      if (polled.alreadyExists) {
        return {
          ok: false,
          code: "android_push_transient",
          retryable: true,
          message:
            "Could not allocate a unique Google Cloud project ID due to a collision. Retry push provisioning.",
        };
      }
      return polled.error;
    }

    created = true;
    break;
  }

  if (!created || !projectId) {
    return {
      ok: false,
      code: "android_push_transient",
      retryable: true,
      message: "Could not create a Google Cloud project. Retry push provisioning.",
    };
  }

  // Step B: Batch enable Firebase & FCM APIs.
  const enableRes = await session.fetchJson<GoogleLroResponse>({
    url: `${SERVICE_USAGE_API_BASE}/projects/${encodeURIComponent(projectId)}/services:batchEnable`,
    method: "POST",
    body: { serviceIds: ["firebase.googleapis.com", "fcm.googleapis.com"] },
    step: "enabling Firebase and FCM APIs",
    projectId,
  });
  if (!enableRes.ok) return enableRes.error;

  const enablePolled = await pollGoogleLro({
    session,
    baseUrl: SERVICE_USAGE_API_BASE,
    initial: enableRes.data,
    step: "enabling Firebase and FCM APIs",
    projectId,
    maxPollAttempts,
    sleep,
  });
  if (!enablePolled.ok) return enablePolled.error;

  // Step C: Add Firebase to the GCP project.
  let projectNumber: string;
  const addFirebaseRes = await session.fetchJson<GoogleLroResponse>({
    url: `${FIREBASE_API_BASE}/projects/${encodeURIComponent(projectId)}:addFirebase`,
    method: "POST",
    body: {},
    step: "adding Firebase to the Google Cloud project",
    projectId,
    checkFirebaseTerms: true,
  });

  if (!addFirebaseRes.ok) {
    if (!addFirebaseRes.alreadyExists) return addFirebaseRes.error;
    const lookedUp = await lookupFirebaseProjectNumber(session, projectId);
    if (!lookedUp.ok) return lookedUp;
    projectNumber = lookedUp.projectNumber;
  } else {
    const firebasePolled = await pollGoogleLro({
      session,
      baseUrl: FIREBASE_API_BASE,
      initial: addFirebaseRes.data,
      step: "adding Firebase to the Google Cloud project",
      projectId,
      checkFirebaseTerms: true,
      maxPollAttempts,
      sleep,
    });
    if (!firebasePolled.ok) {
      if (!firebasePolled.alreadyExists) return firebasePolled.error;
      const lookedUp = await lookupFirebaseProjectNumber(session, projectId);
      if (!lookedUp.ok) return lookedUp;
      projectNumber = lookedUp.projectNumber;
    } else {
      const fromOp = extractProjectNumber(firebasePolled.response?.projectNumber);
      if (fromOp) {
        projectNumber = fromOp;
      } else {
        const lookedUp = await lookupFirebaseProjectNumber(session, projectId);
        if (!lookedUp.ok) return lookedUp;
        projectNumber = lookedUp.projectNumber;
      }
    }
  }

  // Step D: Register Android app in Firebase.
  let androidAppId: string;
  const createAppRes = await session.fetchJson<GoogleLroResponse>({
    url: `${FIREBASE_API_BASE}/projects/${encodeURIComponent(projectId)}/androidApps`,
    method: "POST",
    body: { displayName, packageName },
    step: "registering the Android app in Firebase",
    projectId,
  });

  if (!createAppRes.ok) {
    if (!createAppRes.alreadyExists) return createAppRes.error;
    const lookedUp = await lookupFirebaseAndroidAppId(session, projectId, packageName);
    if (!lookedUp.ok) return lookedUp;
    androidAppId = lookedUp.androidAppId;
  } else {
    const appPolled = await pollGoogleLro({
      session,
      baseUrl: FIREBASE_API_BASE,
      initial: createAppRes.data,
      step: "registering the Android app in Firebase",
      projectId,
      maxPollAttempts,
      sleep,
    });
    if (!appPolled.ok) {
      if (!appPolled.alreadyExists) return appPolled.error;
      const lookedUp = await lookupFirebaseAndroidAppId(session, projectId, packageName);
      if (!lookedUp.ok) return lookedUp;
      androidAppId = lookedUp.androidAppId;
    } else {
      const fromOp = appPolled.response?.appId;
      if (typeof fromOp === "string" && fromOp.trim()) {
        androidAppId = fromOp.trim();
      } else {
        const lookedUp = await lookupFirebaseAndroidAppId(session, projectId, packageName);
        if (!lookedUp.ok) return lookedUp;
        androidAppId = lookedUp.androidAppId;
      }
    }
  }

  const baseConfig: AndroidPushConnection = {
    projectId,
    projectNumber,
    androidAppId,
    packageName,
  };

  // Step E: Fetch google-services.json config and seal it.
  // On transient config fetch errors, degrade gracefully so provisioned identifiers are preserved.
  const configRes = await fetchAndroidPushConfig({
    session,
    userId,
    appId,
    projectId,
    androidAppId,
  });

  if (configRes.ok) {
    return {
      ok: true,
      androidPush: { ...baseConfig, googleServicesJson: configRes.sealedConfig },
    };
  }

  if (configRes.fatalAuth) {
    return { ...configRes.error, partial: baseConfig };
  }

  return { ok: true, androidPush: baseConfig };
}

// --- Apple Push (App Store Connect Bundle ID + PUSH_NOTIFICATIONS capability) ---

type AscErrorBody = {
  errors?: Array<{ status?: unknown; code?: unknown; title?: unknown; detail?: unknown }>;
};

function parseAscErrorDetail(raw: string, status: number): string {
  if (!raw.trim()) return `HTTP ${status}`;
  try {
    const parsed = JSON.parse(raw) as AscErrorBody;
    const first = parsed.errors?.[0];
    if (first) {
      const detail = typeof first.detail === "string" ? first.detail.trim() : "";
      const title = typeof first.title === "string" ? first.title.trim() : "";
      const code = typeof first.code === "string" ? first.code.trim() : "";
      return detail || title || code || `HTTP ${status}`;
    }
  } catch {
    // fall back to truncated raw response
  }
  return raw.slice(0, 300);
}

function mapAscError(params: {
  status: number;
  detail: string;
  step: string;
  bundleId: string;
  conflictIsBundleTaken?: boolean;
}): ApplePushError {
  const { status, detail, step, bundleId, conflictIsBundleTaken } = params;

  if (status === 401) {
    return {
      ok: false,
      code: "apple_push_auth_revoked",
      retryable: false,
      message: `App Store Connect rejected your API key while ${step} (${detail}). Reconnect your App Store Connect Team API key in Connections.`,
    };
  }

  if (status === 403) {
    return {
      ok: false,
      code: "apple_push_permission_denied",
      retryable: false,
      message: `App Store Connect denied permission while ${step} (${detail}). Ensure you connected a Team API key with Admin or App Manager role and an active Apple Developer Program membership.`,
    };
  }

  if (status === 409 && conflictIsBundleTaken) {
    return {
      ok: false,
      code: "apple_push_bundle_id_taken",
      retryable: false,
      message: `iOS Bundle ID "${bundleId}" is already registered to another Apple Developer account (${detail}). Update "id" in disposabl.json to a unique reverse-DNS identifier and retry.`,
    };
  }

  if (status === 429 || status >= 500 || status === 408) {
    return {
      ok: false,
      code: "apple_push_transient",
      retryable: true,
      message: `App Store Connect temporarily failed while ${step} (${detail}). Retry push provisioning shortly.`,
    };
  }

  return {
    ok: false,
    code: "apple_push_error",
    retryable: false,
    message: `App Store Connect rejected ${step} (${detail}).`,
  };
}

async function signAscJwt(
  userId: Id<"users">,
  apple: AppleConnection,
  nowSec: number,
): Promise<{ ok: true; token: string } | ApplePushError> {
  const pem = await unsealSecret(userId, SCOPES.appleApiKey, apple.apiKey);
  if (!pem) {
    return {
      ok: false,
      code: "apple_push_auth_revoked",
      retryable: false,
      message:
        "Could not decrypt your saved App Store Connect API key. Reconnect your App Store Connect Team API key in Connections.",
    };
  }

  let privateKey;
  try {
    privateKey = await importPKCS8(pem, "ES256");
  } catch {
    return {
      ok: false,
      code: "apple_push_auth_revoked",
      retryable: false,
      message:
        "Saved App Store Connect API key is not a valid ES256 .p8 private key. Re-upload your Team API key in Connections.",
    };
  }

  const token = await new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: apple.keyId, typ: "JWT" })
    .setIssuer(apple.issuerId)
    .setAudience("appstoreconnect-v1")
    .setIssuedAt(nowSec)
    .setExpirationTime(nowSec + 600)
    .sign(privateKey);

  return { ok: true, token };
}

async function ascFetchJson<T>(params: {
  jwt: string;
  path: string;
  method: "GET" | "POST";
  body?: unknown;
  step: string;
  bundleId: string;
  conflictIsBundleTaken?: boolean;
  treatConflictAsOk?: boolean;
}): Promise<{ ok: true; data: T | null; conflict?: boolean } | ApplePushError> {
  const { jwt, path, method, body, step, bundleId, conflictIsBundleTaken, treatConflictAsOk } = params;
  const res = await fetch(`${ASC_API_BASE}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${jwt}`,
      Accept: "application/json",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    redirect: "error",
  }).catch(() => null);

  if (!res) {
    return {
      ok: false,
      code: "apple_push_transient",
      retryable: true,
      message: `Network error contacting App Store Connect while ${step}. Retry push provisioning shortly.`,
    };
  }

  if (res.status === 409 && treatConflictAsOk) {
    return { ok: true, data: null, conflict: true };
  }

  if (!res.ok) {
    const detail = parseAscErrorDetail(await res.text().catch(() => ""), res.status);
    return mapAscError({ status: res.status, detail, step, bundleId, conflictIsBundleTaken });
  }

  const data = (await res.json().catch(() => null)) as T | null;
  if (data === null) {
    return {
      ok: false,
      code: "apple_push_transient",
      retryable: true,
      message: `App Store Connect returned an unreadable response while ${step}. Retry push provisioning.`,
    };
  }
  return { ok: true, data };
}

export async function provisionApplePush(params: {
  userId: Id<"users">;
  appName: string;
  bundleId: string;
  apns: ApnsConnection | null;
  apple: AppleConnection | null;
  existing: ApplePushConnection | null;
  options?: ProvisionApplePushOptions;
}): Promise<ApplePushResult> {
  const { userId, appName, bundleId, apns, apple, existing, options } = params;

  if (!apns || !apns.teamId.trim() || (!apns.production && !apns.sandbox)) {
    return {
      ok: false,
      code: "apple_push_not_connected",
      retryable: false,
      message:
        "Connect an Apple Push Notification service (APNs) key in Connections before provisioning Apple push notifications.",
    };
  }

  // Fast-path idempotency: already provisioned for this bundleId + teamId.
  if (
    existing &&
    existing.bundleId === bundleId &&
    existing.teamId === apns.teamId &&
    existing.bundleResourceId
  ) {
    return { ok: true, applePush: existing };
  }

  if (!apple) {
    return {
      ok: false,
      code: "apple_push_asc_required",
      retryable: false,
      message:
        "Connect an App Store Connect Team API key in Connections so Disposabl can register your iOS Bundle ID and enable Push Notifications automatically.",
    };
  }

  const nowSec = Math.floor((options?.now ? options.now() : Date.now()) / 1000);
  const jwtRes = await signAscJwt(userId, apple, nowSec);
  if (!jwtRes.ok) return jwtRes;
  const jwt = jwtRes.token;

  // Step A: Look up existing Bundle ID in App Store Connect.
  const listRes = await ascFetchJson<{
    data?: Array<{ id?: unknown; attributes?: { identifier?: unknown } }>;
  }>({
    jwt,
    path: `/v1/bundleIds?filter[identifier]=${encodeURIComponent(bundleId)}&limit=10`,
    method: "GET",
    step: `looking up iOS Bundle ID "${bundleId}"`,
    bundleId,
  });
  if (!listRes.ok) return listRes;

  const exactMatch = (listRes.data?.data ?? []).find(
    (item) =>
      item.attributes?.identifier === bundleId &&
      typeof item.id === "string" &&
      item.id.trim().length > 0,
  );

  let bundleResourceId =
    exactMatch && typeof exactMatch.id === "string" ? exactMatch.id.trim() : "";

  // Step B: Register Bundle ID if not found.
  if (!bundleResourceId) {
    const createRes = await ascFetchJson<{ data?: { id?: unknown } }>({
      jwt,
      path: "/v1/bundleIds",
      method: "POST",
      body: {
        data: {
          type: "bundleIds",
          attributes: {
            identifier: bundleId,
            name: sanitizeAscBundleName(appName, bundleId),
            platform: "IOS",
          },
        },
      },
      step: `registering iOS Bundle ID "${bundleId}"`,
      bundleId,
      conflictIsBundleTaken: true,
    });
    if (!createRes.ok) return createRes;

    const createdId = createRes.data?.data?.id;
    if (typeof createdId !== "string" || !createdId.trim()) {
      return {
        ok: false,
        code: "apple_push_transient",
        retryable: true,
        message: "App Store Connect did not return a Bundle ID resource identifier. Retry push provisioning.",
      };
    }
    bundleResourceId = createdId.trim();
  }

  // Step C: Check existing capabilities and enable PUSH_NOTIFICATIONS if missing.
  const capsRes = await ascFetchJson<{
    data?: Array<{ attributes?: { capabilityType?: unknown } }>;
  }>({
    jwt,
    path: `/v1/bundleIds/${encodeURIComponent(bundleResourceId)}/bundleIdCapabilities?limit=50`,
    method: "GET",
    step: `checking capabilities for iOS Bundle ID "${bundleId}"`,
    bundleId,
  });
  if (!capsRes.ok) return capsRes;

  const pushEnabled = (capsRes.data?.data ?? []).some(
    (cap) => cap.attributes?.capabilityType === "PUSH_NOTIFICATIONS",
  );

  if (!pushEnabled) {
    const enableCapRes = await ascFetchJson<unknown>({
      jwt,
      path: "/v1/bundleIdCapabilities",
      method: "POST",
      body: {
        data: {
          type: "bundleIdCapabilities",
          attributes: {
            capabilityType: "PUSH_NOTIFICATIONS",
          },
          relationships: {
            bundleId: {
              data: {
                type: "bundleIds",
                id: bundleResourceId,
              },
            },
          },
        },
      },
      step: `enabling Push Notifications for iOS Bundle ID "${bundleId}"`,
      bundleId,
      treatConflictAsOk: true,
    });
    if (!enableCapRes.ok) return enableCapRes;
  }

  return {
    ok: true,
    applePush: {
      bundleId,
      teamId: apns.teamId,
      bundleResourceId,
    },
  };
}

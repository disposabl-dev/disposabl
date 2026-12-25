import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { ensure, SECRET_NAME_RE } from "../../lib/core";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APPLE_ID_RE = /^[A-Z0-9]{10}$/;
const ASC_KEY_ID_RE = /^[A-Z0-9]{6,20}$/i;
const SERVICES_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{2,149}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const SHA1_RE = /^[0-9a-f]{40}$/i;
const BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;
const PEM_HEADER = "-----BEGIN PRIVATE KEY-----";
const PEM_FOOTER = "-----END PRIVATE KEY-----";

export const V2_SCOPES = {
  appleAuth: "v2:appleAuth",
  googleAuth: "v2:googleAuth",
  appleApiKey: "v2:apple:apiKey",
  appleIosCert: "v2:apple:iosCert",
  appleMacosCert: "v2:apple:macosCert",
  play: "v2:play",
  appGoogleAuth: (appId: Id<"apps">) => `v2:app:${appId}:googleAuth`,
  appAndroidKeystore: (appId: Id<"apps">) => `v2:app:${appId}:androidKeystore`,
  appSecret: (appId: Id<"apps">, name: string) => `v2:app:${appId}:secret:${name}`,
} as const;

export function v2ConnectionKey(conn: Doc<"v2Connections">["github" | "convex"]): string | undefined {
  if (!conn) return undefined;
  return "accessToken" in conn
    ? conn.accessToken
    : `${conn.installationId}:${conn.owner}:${conn.member.id}:${conn.member.login}`;
}

export function toLibGithub(
  conn: NonNullable<Doc<"v2Connections">["github"]>,
): NonNullable<Doc<"connections">["github"]> {
  return {
    owner: conn.owner,
    installationId: conn.installationId,
    member: conn.member,
    ...(conn.userToken !== undefined ? { sealedUserToken: conn.userToken } : {}),
    ...(conn.refreshToken !== undefined ? { sealedRefreshToken: conn.refreshToken } : {}),
  };
}

export function fromLibGithub(
  conn: NonNullable<Doc<"connections">["github"]>,
): NonNullable<Doc<"v2Connections">["github"]> {
  return {
    owner: conn.owner,
    installationId: conn.installationId,
    member: conn.member,
    ...(conn.sealedUserToken !== undefined ? { userToken: conn.sealedUserToken } : {}),
    ...(conn.sealedRefreshToken !== undefined ? { refreshToken: conn.sealedRefreshToken } : {}),
  };
}

export function toLibConvex(
  conn: NonNullable<Doc<"v2Connections">["convex"]>,
): NonNullable<Doc<"connections">["convex"]> {
  return {
    teamId: conn.teamId,
    teamSlug: conn.teamSlug,
    sealedAccessToken: conn.accessToken,
  };
}

export function fromLibConvex(
  conn: NonNullable<Doc<"connections">["convex"]>,
): NonNullable<Doc<"v2Connections">["convex"]> {
  return {
    teamId: conn.teamId,
    teamSlug: conn.teamSlug,
    accessToken: conn.sealedAccessToken,
  };
}

export function extractAppleKeyIdFromFilename(fileName?: string): string | undefined {
  if (!fileName) return undefined;
  const base = fileName.trim().split(/[/\\]/).pop() ?? "";
  const match = /^AuthKey_([A-Z0-9]{10})\.p8$/i.exec(base);
  return match?.[1]?.toUpperCase();
}

export function normalizePemPrivateKey(raw: string, label: string): string {
  const unescaped = raw.trim().replace(/\\n/g, "\n");
  ensure(unescaped.length >= 40, `${label} private key (.p8) is required.`, 400);
  if (unescaped.includes(PEM_HEADER)) {
    ensure(unescaped.includes(PEM_FOOTER), `${label} private key PEM is incomplete.`, 400);
    return unescaped;
  }
  const compact = unescaped.replace(/\s+/g, "");
  ensure(/^[A-Za-z0-9+/=]{40,}$/.test(compact), `${label} private key must be a valid .p8 PEM or base64 key.`, 400);
  return `${PEM_HEADER}\n${compact}\n${PEM_FOOTER}`;
}

export function validateAppleTeamId(raw: string): string {
  const teamId = raw.trim().toUpperCase();
  ensure(APPLE_ID_RE.test(teamId), "Apple Team ID must be 10 alphanumeric characters (e.g. XP9JVYA69J).", 400);
  return teamId;
}

export function validateAppleAuthKeyId(raw: string): string {
  const keyId = raw.trim().toUpperCase();
  ensure(
    APPLE_ID_RE.test(keyId),
    "Apple Sign-In Key ID must be 10 alphanumeric characters (or upload AuthKey_<KEY_ID>.p8).",
    400,
  );
  return keyId;
}

export function validateAscIssuerId(raw: string): string {
  const issuerId = raw.trim();
  ensure(UUID_RE.test(issuerId), "App Store Connect Issuer ID must be a valid UUID.", 400);
  return issuerId;
}

export function validateAscKeyId(raw: string): string {
  const keyId = raw.trim().toUpperCase();
  ensure(ASC_KEY_ID_RE.test(keyId), "App Store Connect Key ID is invalid.", 400);
  return keyId;
}

export function normalizeServicesId(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  ensure(
    SERVICES_ID_RE.test(trimmed) && trimmed.includes("."),
    "Apple Services ID must be a reverse-domain identifier like dev.myapp.auth.",
    400,
  );
  return trimmed;
}

export function parseGoogleClientSecretJson(raw: string): { clientId: string; clientSecret: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    throw new ConvexError("Google OAuth JSON must be valid JSON (downloaded from Google Cloud Console).");
  }
  const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  const block =
    (obj?.web && typeof obj.web === "object" ? (obj.web as Record<string, unknown>) : null) ??
    (obj?.installed && typeof obj.installed === "object" ? (obj.installed as Record<string, unknown>) : null) ??
    obj;
  const clientId = typeof block?.client_id === "string" ? block.client_id.trim() : "";
  const clientSecret = typeof block?.client_secret === "string" ? block.client_secret.trim() : "";
  ensure(
    clientId.length >= 8 && clientSecret.length >= 8,
    "Google OAuth JSON must include web.client_id and web.client_secret.",
    400,
  );
  return { clientId, clientSecret };
}

export function parseGooglePlayServiceAccount(raw: string): { clientEmail: string; normalizedJson: string } {
  const trimmed = raw.trim();
  let parsed: { type?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(trimmed) as { type?: unknown; client_email?: unknown; private_key?: unknown };
  } catch {
    throw new ConvexError("Google Play service account must be valid JSON.");
  }
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey = typeof parsed.private_key === "string" ? parsed.private_key : "";
  ensure(
    parsed.type === "service_account" && EMAIL_RE.test(clientEmail) && privateKey.includes("PRIVATE KEY"),
    "Invalid Google Play service account JSON.",
    400,
  );
  return { clientEmail, normalizedJson: trimmed };
}

export function validateP12Input(p12: string, password: string, label: string): { p12: string; password: string } {
  const cleanP12 = p12.trim().replace(/\s+/g, "");
  ensure(cleanP12.length >= 32 && BASE64_RE.test(cleanP12), `${label} .p12 must be valid base64.`, 400);
  ensure(password.length > 0, `${label} .p12 password is required.`, 400);
  return { p12: cleanP12, password };
}

export function validateSha1(raw: string): string {
  const clean = raw.trim().replace(/:/g, "");
  ensure(SHA1_RE.test(clean), "Certificate SHA-1 must be 40 hex characters.", 400);
  return clean.toUpperCase();
}

export function validateSecretName(raw: string): string {
  const name = raw.trim();
  ensure(SECRET_NAME_RE.test(name), "Secret name must match ^[A-Z][A-Z0-9_]{1,127}$.", 400);
  return name;
}

export function parseJsonObject<T>(raw: string | null, errorMsg: string): T {
  ensure(raw, errorMsg, 500);
  try {
    return JSON.parse(raw) as T;
  } catch {
    throw new ConvexError(errorMsg);
  }
}

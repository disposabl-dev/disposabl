import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { ensure, SECRET_NAME_RE } from "../../lib/core";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APPLE_ID_RE = /^[A-Z0-9]{10}$/;
const ASC_KEY_RE = /^[A-Z0-9]{6,20}$/i;
const SERVICES_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{2,149}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const BASE64_RE = /^[A-Za-z0-9+/=\s]+$/;
const PEM_BEGIN = "-----BEGIN PRIVATE KEY-----";
const PEM_END = "-----END PRIVATE KEY-----";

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

export const v2ConnectionKey = (conn: Doc<"v2Connections">["github" | "convex"]) =>
  !conn ? undefined : "accessToken" in conn ? conn.accessToken : `${conn.installationId}:${conn.owner}:${conn.member.id}:${conn.member.login}`;

export const toLibGithub = ({ userToken, refreshToken, ...rest }: NonNullable<Doc<"v2Connections">["github"]>): NonNullable<Doc<"connections">["github"]> => ({
  ...rest,
  ...(userToken !== undefined ? { sealedUserToken: userToken } : {}),
  ...(refreshToken !== undefined ? { sealedRefreshToken: refreshToken } : {}),
});

export const fromLibGithub = ({ sealedUserToken, sealedRefreshToken, ...rest }: NonNullable<Doc<"connections">["github"]>): NonNullable<Doc<"v2Connections">["github"]> => ({
  ...rest,
  ...(sealedUserToken !== undefined ? { userToken: sealedUserToken } : {}),
  ...(sealedRefreshToken !== undefined ? { refreshToken: sealedRefreshToken } : {}),
});

export const toLibConvex = ({ accessToken, ...rest }: NonNullable<Doc<"v2Connections">["convex"]>): NonNullable<Doc<"connections">["convex"]> => ({
  ...rest,
  sealedAccessToken: accessToken,
});

export const fromLibConvex = ({ sealedAccessToken, ...rest }: NonNullable<Doc<"connections">["convex"]>): NonNullable<Doc<"v2Connections">["convex"]> => ({
  ...rest,
  accessToken: sealedAccessToken,
});

export const extractAppleKeyId = (fileName?: string) =>
  /^AuthKey_([A-Z0-9]{10})\.p8$/i.exec(fileName?.trim().split(/[/\\]/).pop() ?? "")?.[1]?.toUpperCase();

export function normalizePemKey(raw: string, label: string): string {
  const text = raw.trim().replace(/\\n/g, "\n");
  ensure(text.length >= 40, `${label} private key (.p8) is required.`, 400);
  if (text.includes(PEM_BEGIN)) {
    ensure(text.includes(PEM_END), `${label} private key PEM is incomplete.`, 400);
    return text;
  }
  const b64 = text.replace(/\s+/g, "");
  ensure(/^[A-Za-z0-9+/=]{40,}$/.test(b64), `${label} private key must be a valid .p8 PEM or base64 key.`, 400);
  return `${PEM_BEGIN}\n${b64}\n${PEM_END}`;
}

export const assertAppleId = (raw: string, label: string) => {
  const id = raw.trim().toUpperCase();
  ensure(APPLE_ID_RE.test(id), `${label} must be 10 alphanumeric characters.`, 400);
  return id;
};

export const assertAscIssuerId = (raw: string) => {
  const id = raw.trim();
  ensure(UUID_RE.test(id), "App Store Connect Issuer ID must be a valid UUID.", 400);
  return id;
};

export const assertAscKeyId = (raw: string) => {
  const id = raw.trim().toUpperCase();
  ensure(ASC_KEY_RE.test(id), "App Store Connect Key ID is invalid.", 400);
  return id;
};

export function normalizeServicesId(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  ensure(SERVICES_ID_RE.test(trimmed) && trimmed.includes("."), "Apple Services ID must be a reverse-domain ID like dev.myapp.auth.", 400);
  return trimmed;
}

export function parseGoogleClientInput(input: { clientId?: string; clientSecret?: string; clientSecretJson?: string }) {
  let clientId = input.clientId?.trim() ?? "";
  let clientSecret = input.clientSecret?.trim() ?? "";
  if (input.clientSecretJson?.trim()) {
    let parsed: unknown;
    try { parsed = JSON.parse(input.clientSecretJson.trim()); } catch { throw new ConvexError("Google OAuth JSON must be valid JSON."); }
    const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
    const block = (obj?.web && typeof obj.web === "object" ? obj.web : obj?.installed && typeof obj.installed === "object" ? obj.installed : obj) as Record<string, unknown> | null;
    clientId = clientId || (typeof block?.client_id === "string" ? block.client_id.trim() : "");
    clientSecret = clientSecret || (typeof block?.client_secret === "string" ? block.client_secret.trim() : "");
  }
  ensure(clientId.length >= 8, "Google OAuth Client ID is required.", 400);
  ensure(clientSecret.length >= 8, "Google OAuth Client Secret is required.", 400);
  return { clientId, clientSecret };
}

export function parsePlayServiceAccount(raw: string) {
  const trimmed = raw.trim();
  let parsed: { type?: unknown; client_email?: unknown; private_key?: unknown };
  try { parsed = JSON.parse(trimmed) as typeof parsed; } catch { throw new ConvexError("Google Play service account must be valid JSON."); }
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  ensure(parsed.type === "service_account" && EMAIL_RE.test(clientEmail) && typeof parsed.private_key === "string" && parsed.private_key.includes("PRIVATE KEY"), "Invalid Google Play service account JSON.", 400);
  return { clientEmail, json: trimmed };
}

export function validateP12(p12: string, password: string, label: string) {
  const clean = p12.trim().replace(/\s+/g, "");
  ensure(clean.length >= 32 && BASE64_RE.test(clean), `${label} .p12 must be valid base64.`, 400);
  ensure(password.length > 0, `${label} .p12 password is required.`, 400);
  return { p12: clean, password };
}

export const validateSecretName = (raw: string) => {
  const name = raw.trim();
  ensure(SECRET_NAME_RE.test(name), "Secret name must match ^[A-Z][A-Z0-9_]{1,127}$.", 400);
  return name;
};

export function parseSealedJson<T>(raw: string | null, msg: string): T {
  ensure(raw, msg, 500);
  try { return JSON.parse(raw) as T; } catch { throw new ConvexError(msg); }
}

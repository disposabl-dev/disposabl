import { ConvexError } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import { ensure, sealSecret, SECRET_NAME_RE, unsealSecret } from "../../lib/core";

export const RE = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  appleId: /^[A-Z0-9]{10}$/,
  ascKey: /^[A-Z0-9]{6,20}$/i,
  servicesId: /^[a-zA-Z0-9][a-zA-Z0-9.-]{2,149}$/,
  email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
  base64: /^[A-Za-z0-9+/=\s]+$/,
  keyFile: /^AuthKey_([A-Z0-9]{10})\.p8$/i,
  secretName: SECRET_NAME_RE,
} as const;

export const SCOPES = {
  appleAuth: "v2:appleAuth", googleAuth: "v2:googleAuth", appleApiKey: "v2:apple:apiKey",
  appleIosCert: "v2:apple:iosCert", appleMacosCert: "v2:apple:macosCert", play: "v2:play",
  appGoogleAuth: (id: Id<"apps">) => `v2:app:${id}:googleAuth`,
  appKeystore: (id: Id<"apps">) => `v2:app:${id}:androidKeystore`,
  appSecret: (id: Id<"apps">, name: string) => `v2:app:${id}:secret:${name}`,
} as const;

export const defined = (obj: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));

export const connectionKey = (c: Doc<"v2Connections">["github" | "convex"]) =>
  !c ? undefined : "accessToken" in c ? c.accessToken : `${c.installationId}:${c.owner}:${c.member.id}:${c.member.login}`;

export const fromLibGithub = ({ sealedUserToken: userToken, sealedRefreshToken: refreshToken, ...r }: NonNullable<Doc<"connections">["github"]>) =>
  defined({ ...r, userToken, refreshToken }) as NonNullable<Doc<"v2Connections">["github"]>;
export const fromLibConvex = ({ sealedAccessToken: accessToken, ...r }: NonNullable<Doc<"connections">["convex"]>) => ({ ...r, accessToken });
export const toLibConvex = ({ accessToken: sealedAccessToken, ...r }: NonNullable<Doc<"v2Connections">["convex"]>) => ({ ...r, sealedAccessToken });
export const extractKeyId = (file?: string) => RE.keyFile.exec(file?.trim().split(/[/\\]/).pop() ?? "")?.[1]?.toUpperCase();
export const parseJson = <T>(raw: string, msg: string): T => { try { return JSON.parse(raw) as T; } catch { throw new ConvexError(msg); } };

export const matchId = (raw: string, re: RegExp, msg: string, upper = false) => {
  const val = upper ? raw.trim().toUpperCase() : raw.trim();
  ensure(re.test(val), msg, 400);
  return val;
};

export const servicesId = (raw?: string) => {
  const val = raw?.trim();
  if (!val) return undefined;
  ensure(RE.servicesId.test(val) && val.includes("."), "Apple Services ID must be a reverse-domain ID like dev.myapp.auth.", 400);
  return val;
};

export function resolveAuthSources(app: Doc<"apps">, account: Doc<"v2Connections"> | null, appConn: Doc<"v2AppConnections"> | null) {
  const explicitSid = appConn?.appleServicesId?.trim() || undefined;
  const sid = explicitSid ?? account?.appleAuth?.defaultServicesId;
  const googleSource = appConn?.googleAuth ? ("app" as const) : account?.googleAuth ? ("account" as const) : null;
  return {
    explicitSid, servicesId: sid,
    appleReady: Boolean(app.authSettings?.appleEnabled !== false && account?.appleAuth && sid),
    googleSource, googleReady: Boolean(app.authSettings?.googleEnabled !== false && googleSource !== null),
    googleClientId: googleSource === "app" ? appConn?.googleAuth?.clientId : account?.googleAuth?.clientId,
  };
}

export function pemKey(raw: string, label: string) {
  const t = raw.trim().replace(/\\n/g, "\n");
  ensure(t.length >= 40, `${label} private key (.p8) is required.`, 400);
  if (t.includes("-----BEGIN PRIVATE KEY-----")) {
    ensure(t.includes("-----END PRIVATE KEY-----"), `${label} private key PEM is incomplete.`, 400);
    return t;
  }
  const b64 = t.replace(/\s+/g, "");
  ensure(/^[A-Za-z0-9+/=]{40,}$/.test(b64), `${label} private key must be a valid .p8 PEM or base64 key.`, 400);
  return `-----BEGIN PRIVATE KEY-----\n${b64}\n-----END PRIVATE KEY-----`;
}

export function p12Input(p12: string, password: string, label: string) {
  const clean = p12.trim().replace(/\s+/g, "");
  ensure(clean.length >= 32 && RE.base64.test(clean), `${label} .p12 must be valid base64.`, 400);
  ensure(password.length > 0, `${label} .p12 password is required.`, 400);
  return { p12: clean, password };
}

export async function sealAppleAuth(userId: Id<"users">, aa: { teamId?: string; keyId?: string; privateKey?: string; fileName?: string; defaultServicesId?: string }) {
  const kid = aa.keyId ?? extractKeyId(aa.fileName);
  return defined({
    teamId: aa.teamId !== undefined ? matchId(aa.teamId, RE.appleId, "Apple Team ID must be 10 alphanumeric characters.", true) : undefined,
    keyId: kid !== undefined ? matchId(kid, RE.appleId, "Apple Sign-In Key ID must be 10 alphanumeric characters.", true) : undefined,
    defaultServicesId: aa.defaultServicesId !== undefined ? (servicesId(aa.defaultServicesId) ?? null) : undefined,
    privateKey: aa.privateKey?.trim() ? await sealSecret(userId, SCOPES.appleAuth, pemKey(aa.privateKey, "Apple Sign-In")) : undefined,
  });
}

export async function sealGoogle(userId: Id<"users">, scope: string, { clientId, clientSecret, clientSecretJson }: { clientId?: string; clientSecret?: string; clientSecretJson?: string }) {
  let id = clientId?.trim() ?? "", secret = clientSecret?.trim() ?? "";
  if (clientSecretJson?.trim()) {
    const p = parseJson<Record<string, unknown>>(clientSecretJson.trim(), "Google OAuth JSON must be valid JSON.");
    const b = ((p?.web && typeof p.web === "object" ? p.web : p?.installed && typeof p.installed === "object" ? p.installed : p) ?? {}) as Record<string, unknown>;
    id ||= typeof b.client_id === "string" ? b.client_id.trim() : "";
    secret ||= typeof b.client_secret === "string" ? b.client_secret.trim() : "";
  }
  ensure(id.length >= 8, "Google OAuth Client ID is required.", 400);
  ensure(secret.length >= 8, "Google OAuth Client Secret is required.", 400);
  return { clientId: id, clientSecret: await sealSecret(userId, scope, secret) };
}

export async function sealPlay(userId: Id<"users">, raw: string) {
  const json = raw.trim();
  const p = parseJson<{ type?: unknown; client_email?: unknown; private_key?: unknown }>(json, "Google Play service account must be valid JSON.");
  const clientEmail = typeof p.client_email === "string" ? p.client_email.trim() : "";
  ensure(p.type === "service_account" && RE.email.test(clientEmail) && typeof p.private_key === "string" && p.private_key.includes("PRIVATE KEY"), "Invalid Google Play service account JSON.", 400);
  return { clientEmail, serviceAccount: await sealSecret(userId, SCOPES.play, json) };
}

export async function sealKeystore(userId: Id<"users">, appId: Id<"apps">, raw: { alias: string; base64: string; password: string }) {
  const alias = raw.alias.trim();
  ensure(alias.length > 0 && alias.length <= 128, "Android keystore alias is required.", 400);
  const { p12: base64, password } = p12Input(raw.base64, raw.password, "Android keystore");
  return { alias, keystore: await sealSecret(userId, SCOPES.appKeystore(appId), JSON.stringify({ base64, password })) };
}

export async function unsealOrThrow(userId: Id<"users">, scope: string, sealed: string, label: string) {
  const plain = await unsealSecret(userId, scope, sealed);
  ensure(plain !== null, `Could not decrypt ${label}.`, 500);
  return plain;
}

export const unsealJson = async <T>(userId: Id<"users">, scope: string, sealed: string, label: string) =>
  parseJson<T>(await unsealOrThrow(userId, scope, sealed, label), `Could not decrypt ${label}.`);

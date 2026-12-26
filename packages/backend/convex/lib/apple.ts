import { v } from "convex/values";
import { importPKCS8, SignJWT } from "jose";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { ensure, HttpError, sealSecret } from "./core";
import { defined, matchId, p12Input, pemKey, SCOPES, unsealJson, unsealOrThrow } from "./crypto";

export const apnsEnvironment = v.union(v.literal("production"), v.literal("sandbox"), v.literal("both"));

type AppleTargetApp = Pick<Doc<"apps">, "_id" | "platforms" | "features">;
type ApnsKeyInput = { keyId?: string; privateKey?: string; fileName?: string };
type ApnsInput = {
  teamId?: string;
  keyId?: string;
  privateKey?: string;
  fileName?: string;
  environment?: "production" | "sandbox" | "both";
  production?: ApnsKeyInput;
  sandbox?: ApnsKeyInput;
};
type ApnsKeyPatch = { keyId?: string; privateKey?: string };
type ApnsPatch = { teamId?: string; production?: ApnsKeyPatch; sandbox?: ApnsKeyPatch };

export type AppleStoreAccessResult =
  | { ok: true }
  | { ok: false; code: "invalid_credentials" | "insufficient_permissions" | "transient"; message: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const APPLE_ID_RE = /^[A-Z0-9]{10}$/;
const ASC_KEY_RE = /^[A-Z0-9]{6,20}$/i;
const SERVICES_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{2,149}$/;
const KEY_FILE_RE = /^AuthKey_([A-Z0-9]{10})\.p8$/i;
const APPLE_AUTH_VARS = ["AUTH_APPLE_CLIENT_ID", "AUTH_APPLE_TEAM_ID", "AUTH_APPLE_KEY_ID", "AUTH_APPLE_PRIVATE_KEY"] as const;

const extractKeyId = (file?: string) => KEY_FILE_RE.exec(file?.trim().split(/[/\\]/).pop() ?? "")?.[1]?.toUpperCase();

function parseServicesId(raw: string) {
  const val = raw.trim();
  ensure(SERVICES_ID_RE.test(val) && val.includes("."), "Apple Services ID must be a reverse-domain ID like dev.myapp.auth.", 400);
  return val;
}

async function sealCert(ctx: ActionCtx, userId: Id<"users">, input: { p12: string; password: string }, label: string, scope: string) {
  const { p12, password } = p12Input(input.p12, input.password, label);
  const info = await ctx.runAction(internal.lib.secretsNode.inspectP12, { p12Base64: p12, password });
  ensure(info.expiresAt > Date.now(), `${label} certificate has expired.`, 400);
  return { ...info, p12: await sealSecret(userId, scope, JSON.stringify({ p12, password })) };
}

export async function sealAccountAppleAuth(
  userId: Id<"users">,
  input: { teamId?: string; keyId?: string; privateKey?: string; fileName?: string },
) {
  const keyId = input.keyId ?? extractKeyId(input.fileName);
  return defined({
    teamId: input.teamId !== undefined ? matchId(input.teamId, APPLE_ID_RE, "Apple Team ID must be 10 alphanumeric characters.", true) : undefined,
    keyId: keyId !== undefined ? matchId(keyId, APPLE_ID_RE, "Apple Sign-In Key ID must be 10 alphanumeric characters.", true) : undefined,
    privateKey: input.privateKey?.trim() ? await sealSecret(userId, SCOPES.appleAuth, pemKey(input.privateKey, "Apple Sign-In")) : undefined,
  });
}

export async function sealAppAppleAuth(
  userId: Id<"users">,
  appId: Id<"apps">,
  input: { servicesId?: string; teamId?: string; keyId?: string; privateKey?: string; fileName?: string },
) {
  const keyId = input.keyId ?? extractKeyId(input.fileName);
  return defined({
    servicesId: input.servicesId !== undefined ? parseServicesId(input.servicesId) : undefined,
    teamId: input.teamId !== undefined ? matchId(input.teamId, APPLE_ID_RE, "Apple Team ID must be 10 alphanumeric characters.", true) : undefined,
    keyId: keyId !== undefined ? matchId(keyId, APPLE_ID_RE, "Apple Sign-In Key ID must be 10 alphanumeric characters.", true) : undefined,
    privateKey: input.privateKey?.trim() ? await sealSecret(userId, SCOPES.appAppleAuth(appId), pemKey(input.privateKey, "Apple Sign-In")) : undefined,
  });
}

export async function sealAppleStore(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: { issuerId?: string; keyId?: string; apiKey?: string; fileName?: string; iosCert?: { p12: string; password: string }; macosCert?: { p12: string; password: string } },
) {
  const keyId = input.keyId ?? extractKeyId(input.fileName);
  const [ios, mac] = await Promise.all([
    input.iosCert ? sealCert(ctx, userId, input.iosCert, "iOS Distribution", SCOPES.appleIosCert) : null,
    input.macosCert ? sealCert(ctx, userId, input.macosCert, "macOS Developer ID", SCOPES.appleMacosCert) : null,
  ]);
  return defined({
    issuerId: input.issuerId !== undefined ? matchId(input.issuerId, UUID_RE, "App Store Connect Issuer ID must be a valid UUID.") : undefined,
    keyId: keyId !== undefined ? matchId(keyId, ASC_KEY_RE, "App Store Connect Key ID is invalid.", true) : undefined,
    apiKey: input.apiKey?.trim() ? await sealSecret(userId, SCOPES.appleApiKey, pemKey(input.apiKey, "App Store Connect API")) : undefined,
    iosCert: ios ? { sha1: ios.sha1, expiresAt: ios.expiresAt, p12: ios.p12 } : undefined,
    macosCert: mac ? { identity: mac.identity, expiresAt: mac.expiresAt, p12: mac.p12 } : undefined,
  });
}

async function validatedApnsPem(raw: string): Promise<string> {
  const pem = pemKey(raw, "Apple Push Notifications (APNs)");
  try {
    await importPKCS8(pem, "ES256");
  } catch {
    throw new HttpError("Apple Push Notifications (APNs) private key must be a valid ES256 (.p8) PKCS#8 key.", 400);
  }
  return pem;
}

async function sealApnsKey(
  userId: Id<"users">,
  scope: string,
  input: ApnsKeyInput,
): Promise<ApnsKeyPatch> {
  const rawKeyId = input.keyId ?? extractKeyId(input.fileName);
  const keyId =
    rawKeyId !== undefined
      ? matchId(rawKeyId, APPLE_ID_RE, "APNs Key ID must be 10 alphanumeric characters.", true)
      : undefined;
  const privateKey = input.privateKey?.trim()
    ? await sealSecret(userId, scope, await validatedApnsPem(input.privateKey))
    : undefined;
  return defined({ keyId, privateKey });
}

export async function sealApns(userId: Id<"users">, input: ApnsInput): Promise<ApnsPatch> {
  const teamId =
    input.teamId !== undefined
      ? matchId(input.teamId, APPLE_ID_RE, "Apple Team ID must be 10 alphanumeric characters.", true)
      : undefined;
  const hasShorthand =
    input.keyId !== undefined || input.privateKey !== undefined || input.fileName !== undefined;
  const env = input.environment ?? "both";
  const shorthand: ApnsKeyInput | undefined = hasShorthand
    ? { keyId: input.keyId, privateKey: input.privateKey, fileName: input.fileName }
    : undefined;
  const prodInput =
    input.production ?? (shorthand && (env === "production" || env === "both") ? shorthand : undefined);
  const sandInput =
    input.sandbox ?? (shorthand && (env === "sandbox" || env === "both") ? shorthand : undefined);

  const [production, sandbox] = await Promise.all([
    prodInput ? sealApnsKey(userId, SCOPES.apnsProduction, prodInput) : undefined,
    sandInput ? sealApnsKey(userId, SCOPES.apnsSandbox, sandInput) : undefined,
  ]);

  return defined({
    teamId,
    production: production && Object.keys(production).length ? production : undefined,
    sandbox: sandbox && Object.keys(sandbox).length ? sandbox : undefined,
  });
}

export function mergeAccountAppleAuth(
  prev: Doc<"connections">["appleAuth"],
  next: { teamId?: string; keyId?: string; privateKey?: string },
) {
  const teamId = next.teamId ?? prev?.teamId;
  const keyId = next.keyId ?? prev?.keyId;
  const privateKey = next.privateKey ?? (prev?.keyId === keyId ? prev?.privateKey : undefined);
  ensure(teamId && keyId && privateKey, "Provide Apple Team ID, Key ID, and .p8 private key.", 400);
  return { teamId, keyId, privateKey };
}

export function mergeAppAppleAuth(
  prev: Doc<"appConnections">["appleAuth"],
  next: { servicesId?: string; teamId?: string; keyId?: string; privateKey?: string },
) {
  const servicesId = next.servicesId ?? prev?.servicesId;
  ensure(servicesId, "Apple Services ID is required.", 400);
  const teamId = next.teamId ?? prev?.teamId;
  const keyId = next.keyId ?? prev?.keyId;
  const privateKey = next.privateKey ?? (prev?.keyId === keyId ? prev?.privateKey : undefined);
  const hasAnyKeyField = Boolean(teamId || keyId || privateKey);
  if (hasAnyKeyField) ensure(teamId && keyId && privateKey, "Provide Apple Team ID, Key ID, and .p8 private key together, or omit all three to inherit your account default.", 400);
  return defined({ servicesId, teamId, keyId, privateKey }) as NonNullable<Doc<"appConnections">["appleAuth"]>;
}

export function mergeAppleStore(
  prev: Doc<"connections">["apple"],
  next: { issuerId?: string; keyId?: string; apiKey?: string; iosCert?: { sha1: string; expiresAt: number; p12: string }; macosCert?: { identity: string; expiresAt: number; p12: string } },
) {
  const issuerId = next.issuerId ?? prev?.issuerId;
  const keyId = next.keyId ?? prev?.keyId;
  const sameIssuer = prev?.issuerId === issuerId;
  const apiKey = next.apiKey ?? (sameIssuer && prev?.keyId === keyId ? prev?.apiKey : undefined);
  ensure(issuerId && keyId && apiKey, "Provide App Store Connect Issuer ID, Key ID, and .p8 API key.", 400);
  return defined({
    issuerId,
    keyId,
    apiKey,
    iosCert: next.iosCert ?? (sameIssuer ? prev?.iosCert : undefined),
    macosCert: next.macosCert ?? (sameIssuer ? prev?.macosCert : undefined),
  }) as NonNullable<Doc<"connections">["apple"]>;
}

function mergeApnsKey(
  prev: { keyId: string; privateKey: string } | undefined,
  next: ApnsKeyPatch | undefined,
  sameTeam: boolean,
  envLabel: "production" | "sandbox",
): { keyId: string; privateKey: string } | undefined {
  const base = sameTeam ? prev : undefined;
  if (!next) return base;
  const keyId = next.keyId ?? base?.keyId;
  const privateKey = next.privateKey ?? (base?.keyId === keyId ? base?.privateKey : undefined);
  ensure(keyId && privateKey, `Provide both Key ID and .p8 private key for APNs ${envLabel}.`, 400);
  return { keyId, privateKey };
}

export function mergeApns(
  prev: Doc<"connections">["apns"],
  next: ApnsPatch,
): NonNullable<Doc<"connections">["apns"]> {
  const teamId = next.teamId ?? prev?.teamId;
  ensure(teamId, "Provide Apple Team ID and at least one APNs key (Key ID and .p8 private key).", 400);
  const sameTeam = prev?.teamId === teamId;
  const production = mergeApnsKey(prev?.production, next.production, sameTeam, "production");
  const sandbox = mergeApnsKey(prev?.sandbox, next.sandbox, sameTeam, "sandbox");
  ensure(
    production || sandbox,
    "Provide Apple Team ID and at least one APNs key (Key ID and .p8 private key).",
    400,
  );
  return defined({ teamId, production, sandbox }) as NonNullable<Doc<"connections">["apns"]>;
}

export async function signApnsJwt(
  userId: Id<"users">,
  apns: NonNullable<Doc<"connections">["apns"]>,
  environment: "production" | "sandbox",
): Promise<string> {
  const key = apns[environment];
  ensure(key, `APNs ${environment} key is not configured.`, 400);
  const scope = environment === "production" ? SCOPES.apnsProduction : SCOPES.apnsSandbox;
  const pem = await unsealOrThrow(userId, scope, key.privateKey, `APNs ${environment} private key`);
  let signingKey;
  try {
    signingKey = await importPKCS8(pem, "ES256");
  } catch {
    throw new HttpError(`Stored APNs ${environment} private key is invalid.`, 500);
  }
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: key.keyId })
    .setIssuer(apns.teamId)
    .setIssuedAt()
    .sign(signingKey);
}

export async function signAscJwt(
  userId: Id<"users">,
  apple: NonNullable<Doc<"connections">["apple"]>,
): Promise<string> {
  const pem = await unsealOrThrow(userId, SCOPES.appleApiKey, apple.apiKey, "Apple App Store Connect API key");
  let signingKey;
  try {
    signingKey = await importPKCS8(pem, "ES256");
  } catch {
    throw new HttpError("App Store Connect API key must be a valid ES256 (.p8) PKCS#8 key.", 400);
  }
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "ES256", kid: apple.keyId, typ: "JWT" })
    .setIssuer(apple.issuerId)
    .setAudience("appstoreconnect-v1")
    .setIssuedAt(now)
    .setExpirationTime(now + 10 * 60)
    .sign(signingKey);
}

export async function verifyAppleStoreAccess(
  userId: Id<"users">,
  apple: NonNullable<Doc<"connections">["apple"]>,
): Promise<AppleStoreAccessResult> {
  let token: string;
  try {
    token = await signAscJwt(userId, apple);
  } catch (err) {
    if (err instanceof HttpError && err.status === 400) {
      return { ok: false, code: "invalid_credentials", message: err.data };
    }
    return {
      ok: false,
      code: "transient",
      message: "Could not sign App Store Connect JWT. Please retry shortly.",
    };
  }

  let res: Response;
  try {
    res = await fetch("https://api.appstoreconnect.apple.com/v1/bundleIds?limit=1", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return {
      ok: false,
      code: "transient",
      message: "Could not reach App Store Connect API. Please retry shortly.",
    };
  }

  if (res.ok) return { ok: true };
  if (res.status === 401) {
    return {
      ok: false,
      code: "invalid_credentials",
      message:
        "App Store Connect rejected the API key (HTTP 401). Check your Issuer ID, Key ID, and .p8 private key.",
    };
  }
  if (res.status === 403) {
    return {
      ok: false,
      code: "insufficient_permissions",
      message:
        "App Store Connect API key lacks permissions to inspect Bundle IDs (HTTP 403). Grant Admin or App Manager access.",
    };
  }
  return {
    ok: false,
    code: "transient",
    message: `App Store Connect API returned HTTP ${res.status}. Please retry shortly.`,
  };
}

export function resolveAppleAuth(
  app: AppleTargetApp,
  account: Doc<"connections"> | null,
  appConn: Doc<"appConnections"> | null,
) {
  const servicesId = appConn?.appleAuth?.servicesId;
  const hasAppKey = Boolean(appConn?.appleAuth?.teamId && appConn.appleAuth.keyId && appConn.appleAuth.privateKey);
  const source = hasAppKey ? ("app" as const) : account?.appleAuth ? ("account" as const) : null;
  const creds = hasAppKey
    ? { teamId: appConn!.appleAuth!.teamId!, keyId: appConn!.appleAuth!.keyId!, privateKey: appConn!.appleAuth!.privateKey!, scope: SCOPES.appAppleAuth(app._id) }
    : account?.appleAuth
      ? { teamId: account.appleAuth.teamId, keyId: account.appleAuth.keyId, privateKey: account.appleAuth.privateKey, scope: SCOPES.appleAuth }
      : null;
  const ready = Boolean(servicesId && creds) && !appConn?.appleAuthDisabled;
  return { ready, source, servicesId, creds: ready ? creds : null };
}

export async function collectAppleSecrets(
  userId: Id<"users">,
  app: AppleTargetApp,
  account: Doc<"connections"> | null,
  appConn: Doc<"appConnections"> | null,
  opts: { iap: boolean; clearUnconfiguredAuth: boolean },
) {
  const gh: Array<[string, string | null]> = [];
  const cx: Array<[string, string | null]> = [];
  const hasIos = app.platforms.includes("ios");
  const hasMacos = app.platforms.includes("macos");

  if (account?.apple && (hasIos || hasMacos || opts.iap)) {
    const a = account.apple;
    const apiKey = await unsealOrThrow(userId, SCOPES.appleApiKey, a.apiKey, "Apple App Store Connect API key");
    if (hasIos || hasMacos) {
      gh.push(["APP_STORE_CONNECT_ISSUER_ID", a.issuerId], ["APP_STORE_CONNECT_KEY_ID", a.keyId], ["APP_STORE_CONNECT_PRIVATE_KEY", apiKey]);
    }
    if (hasIos && a.iosCert) {
      const c = await unsealJson<{ p12: string; password: string }>(userId, SCOPES.appleIosCert, a.iosCert.p12, "iOS Distribution certificate");
      gh.push(["IOS_DISTRIBUTION_P12_BASE64", c.p12], ["IOS_DISTRIBUTION_P12_PASSWORD", c.password]);
    }
    if (hasMacos && a.macosCert) {
      const c = await unsealJson<{ p12: string; password: string }>(userId, SCOPES.appleMacosCert, a.macosCert.p12, "macOS Developer ID certificate");
      gh.push(["MACOS_DEVELOPER_ID_P12_BASE64", c.p12], ["MACOS_DEVELOPER_ID_P12_PASSWORD", c.password], ["MACOS_SIGNING_IDENTITY", a.macosCert.identity]);
    }
    if (opts.iap) {
      cx.push(["APP_STORE_ISSUER_ID", a.issuerId], ["APP_STORE_KEY_ID", a.keyId], ["APP_STORE_PRIVATE_KEY", apiKey]);
    }
  }

  if (app.features.includes("authentication") || appConn?.appleAuth || appConn?.appleAuthDisabled || opts.clearUnconfiguredAuth) {
    const auth = resolveAppleAuth(app, account, appConn);
    if (auth.ready && auth.servicesId && auth.creds) {
      const key = await unsealOrThrow(userId, auth.creds.scope, auth.creds.privateKey, "Sign in with Apple key");
      cx.push(["AUTH_APPLE_CLIENT_ID", auth.servicesId], ["AUTH_APPLE_TEAM_ID", auth.creds.teamId], ["AUTH_APPLE_KEY_ID", auth.creds.keyId], ["AUTH_APPLE_PRIVATE_KEY", key]);
    } else if (opts.clearUnconfiguredAuth || appConn?.appleAuthDisabled) {
      for (const name of APPLE_AUTH_VARS) cx.push([name, null]);
    }
  }

  return { gh, cx };
}

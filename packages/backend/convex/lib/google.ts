import type { Doc, Id } from "../_generated/dataModel";
import { ensure, sealSecret } from "./core";
import { p12Input, parseJson, SCOPES, unsealJson, unsealOrThrow } from "./crypto";

type GoogleTargetApp = Pick<Doc<"apps">, "_id" | "platforms" | "features">;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const ANDROID_KS_VARS = [
  "ANDROID_KEYSTORE_BASE64",
  "ANDROID_KEYSTORE_PASSWORD",
  "ANDROID_KEY_ALIAS",
] as const;

export async function sealGoogleAuth(
  userId: Id<"users">,
  scope: string,
  input: { clientId?: string; clientSecret?: string; clientSecretJson?: string },
) {
  let id = input.clientId?.trim() ?? "",
    secret = input.clientSecret?.trim() ?? "";
  if (input.clientSecretJson?.trim()) {
    const p = parseJson<Record<string, unknown>>(
      input.clientSecretJson.trim(),
      "Google OAuth JSON must be valid JSON.",
    );
    const blk = ((p?.web && typeof p.web === "object"
      ? p.web
      : p?.installed && typeof p.installed === "object"
        ? p.installed
        : p) ?? {}) as Record<string, unknown>;
    id ||= typeof blk.client_id === "string" ? blk.client_id.trim() : "";
    secret ||= typeof blk.client_secret === "string" ? blk.client_secret.trim() : "";
  }
  ensure(id.length >= 8, "Google OAuth Client ID is required.", 400);
  ensure(secret.length >= 8, "Google OAuth Client Secret is required.", 400);
  return { clientId: id, clientSecret: await sealSecret(userId, scope, secret) };
}

export async function sealPlayAccount(userId: Id<"users">, rawJson: string) {
  const json = rawJson.trim();
  const parsed = parseJson<{ type?: unknown; client_email?: unknown; private_key?: unknown }>(
    json,
    "Google Play service account must be valid JSON.",
  );
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  ensure(
    parsed.type === "service_account" &&
      EMAIL_RE.test(clientEmail) &&
      typeof parsed.private_key === "string" &&
      parsed.private_key.includes("PRIVATE KEY"),
    "Invalid Google Play service account JSON.",
    400,
  );
  return { clientEmail, serviceAccount: await sealSecret(userId, SCOPES.play, json) };
}

export async function sealAndroidKeystore(
  userId: Id<"users">,
  appId: Id<"apps">,
  input: { alias: string; base64: string; password: string },
) {
  const alias = input.alias.trim();
  ensure(alias.length > 0 && alias.length <= 128, "Android keystore alias is required.", 400);
  const { p12: base64, password } = p12Input(input.base64, input.password, "Android keystore");
  return {
    alias,
    keystore: await sealSecret(
      userId,
      SCOPES.appKeystore(appId),
      JSON.stringify({ base64, password }),
    ),
  };
}

export function resolveGoogleAuth(
  app: GoogleTargetApp,
  account: Doc<"connections"> | null,
  appConn: Doc<"appConnections"> | null,
) {
  const source = appConn?.googleAuth
    ? ("app" as const)
    : account?.googleAuth
      ? ("account" as const)
      : null;
  const creds =
    source === "app"
      ? { ...appConn!.googleAuth!, scope: SCOPES.appGoogleAuth(app._id) }
      : source === "account"
        ? { ...account!.googleAuth!, scope: SCOPES.googleAuth }
        : null;
  const ready = Boolean(creds) && !appConn?.googleAuthDisabled;
  return { ready, source, clientId: creds?.clientId, creds: ready ? creds : null };
}

async function unsealAndroidKeystoreGithubSecrets(
  userId: Id<"users">,
  appId: Id<"apps">,
  androidKeystore: NonNullable<Doc<"appConnections">["androidKeystore"]>,
): Promise<Array<[string, string]>> {
  const ks = await unsealJson<{ base64: string; password: string }>(
    userId,
    SCOPES.appKeystore(appId),
    androidKeystore.keystore,
    "Android upload keystore",
  );
  return [
    ["ANDROID_KEYSTORE_BASE64", ks.base64],
    ["ANDROID_KEYSTORE_PASSWORD", ks.password],
    ["ANDROID_KEY_ALIAS", androidKeystore.alias],
  ];
}

export async function collectPlayStoreGithubSecrets(
  userId: Id<"users">,
  app: Pick<GoogleTargetApp, "_id" | "platforms">,
  account: Doc<"connections"> | null,
  appConn: Doc<"appConnections"> | null,
): Promise<Array<[string, string]>> {
  if (!app.platforms.includes("android")) return [];
  const gh: Array<[string, string]> = [];
  if (account?.play) {
    const sa = await unsealOrThrow(
      userId,
      SCOPES.play,
      account.play.serviceAccount,
      "Google Play service account",
    );
    gh.push(["GOOGLE_PLAY_SERVICE_ACCOUNT", sa]);
  }
  if (appConn?.androidKeystore) {
    gh.push(
      ...(await unsealAndroidKeystoreGithubSecrets(userId, app._id, appConn.androidKeystore)),
    );
  }
  return gh;
}

export async function collectGoogleSecrets(
  userId: Id<"users">,
  app: GoogleTargetApp,
  account: Doc<"connections"> | null,
  appConn: Doc<"appConnections"> | null,
  opts: {
    iap: boolean;
    clearUnconfiguredAuth: boolean;
    clearRemovedKeystore: boolean;
    playStoreLinked: boolean;
  },
) {
  const gh: Array<[string, string | null]> = [],
    cx: Array<[string, string | null]> = [],
    hasAndroid = app.platforms.includes("android"),
    wantPlayStore = hasAndroid && opts.playStoreLinked;
  if (account?.play && (wantPlayStore || opts.iap)) {
    const sa = await unsealOrThrow(
      userId,
      SCOPES.play,
      account.play.serviceAccount,
      "Google Play service account",
    );
    if (wantPlayStore) gh.push(["GOOGLE_PLAY_SERVICE_ACCOUNT", sa]);
    if (opts.iap) cx.push(["GOOGLE_PLAY_SERVICE_ACCOUNT", sa]);
  }
  if (hasAndroid && appConn?.androidKeystore) {
    gh.push(
      ...(await unsealAndroidKeystoreGithubSecrets(userId, app._id, appConn.androidKeystore)),
    );
  } else if (opts.clearRemovedKeystore && !appConn?.androidKeystore)
    for (const name of ANDROID_KS_VARS) gh.push([name, null]);
  if (appConn?.androidPush) {
    gh.push([
      "GOOGLE_SERVICES_JSON",
      appConn.androidPush.googleServicesJson
        ? await unsealOrThrow(
            userId,
            SCOPES.appAndroidPush(app._id),
            appConn.androidPush.googleServicesJson,
            "Android google-services.json",
          )
        : null,
    ]);
  }
  if (
    app.features.includes("authentication") ||
    appConn?.googleAuth ||
    appConn?.googleAuthDisabled ||
    opts.clearUnconfiguredAuth
  ) {
    const auth = resolveGoogleAuth(app, account, appConn);
    if (auth.ready && auth.creds)
      cx.push(
        ["AUTH_GOOGLE_CLIENT_ID", auth.creds.clientId],
        [
          "AUTH_GOOGLE_CLIENT_SECRET",
          await unsealOrThrow(
            userId,
            auth.creds.scope,
            auth.creds.clientSecret,
            `${auth.source} Google OAuth secret`,
          ),
        ],
      );
    else if (opts.clearUnconfiguredAuth || appConn?.googleAuthDisabled)
      cx.push(["AUTH_GOOGLE_CLIENT_ID", null], ["AUTH_GOOGLE_CLIENT_SECRET", null]);
  }
  return { gh, cx };
}

import { ConvexError, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { resolveProdDeployKeyForProject, updateConvexDeploymentEnvVars } from "../../lib/convex";
import { appSecretScope, ensure, unsealSecret } from "../../lib/core";
import { githubRepoSecretsClient } from "../../lib/github";
import { secretTarget } from "../../schema";
import { resolveAuthSources, SCOPES, toLibConvex, unsealJson, unsealOrThrow } from "./parse";

export type SecretTarget = Infer<typeof secretTarget>;
export type SecretChange = { name: string; value: string | null };
export type SyncAppResult = { githubSynced: string[]; convexSynced: string[]; derivedSynced: string[]; customSynced: string[] };
export type AppContext = {
  app: Doc<"apps">; account: Doc<"v2Connections"> | null; appConn: Doc<"v2AppConnections"> | null;
  secrets: Doc<"v2AppSecrets">[]; legacyConn: Doc<"connections"> | null; legacyDeployKey: string | null;
};

export const targetsGithub = (t: SecretTarget) => t !== "convex";
export const targetsConvex = (t: SecretTarget) => t !== "github";

const APPLE_AUTH_VARS = ["AUTH_APPLE_CLIENT_ID", "AUTH_APPLE_TEAM_ID", "AUTH_APPLE_KEY_ID", "AUTH_APPLE_PRIVATE_KEY"] as const;
const ANDROID_KS_VARS = ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"] as const;

type SyncPlan = { gh: Map<string, string | null>; cx: Map<string, string | null>; derived: Set<string>; custom: Set<string> };

const addDerived = (plan: SyncPlan, target: "gh" | "cx", pairs: ReadonlyArray<readonly [string, string | null]>) => {
  for (const [k, v] of pairs) { plan[target].set(k, v); plan.derived.add(k); }
};

async function getGithubClient({ app, account, legacyConn }: AppContext) {
  const owner = app.githubOwner.toLowerCase();
  const id = app.githubInstallationId
    ?? (account?.github?.owner.toLowerCase() === owner ? account.github.installationId : undefined)
    ?? (legacyConn?.github?.owner.toLowerCase() === owner ? legacyConn.github.installationId : undefined);
  ensure(id, `Connect GitHub for ${app.githubOwner} to sync GitHub secrets.`, 400);
  return githubRepoSecretsClient(app.githubOwner, id);
}

async function getConvexDeployKey(userId: Id<"users">, ctx: AppContext): Promise<string> {
  const v2Key = ctx.secrets.find((s) => s.name === "CONVEX_DEPLOY_KEY");
  const fromV2 = v2Key ? await unsealSecret(userId, SCOPES.appSecret(ctx.app._id, "CONVEX_DEPLOY_KEY"), v2Key.value) : null;
  if (fromV2) return fromV2;
  const fromV1 = ctx.legacyDeployKey ? await unsealSecret(userId, appSecretScope(ctx.app._id, "CONVEX_DEPLOY_KEY"), ctx.legacyDeployKey) : null;
  if (fromV1) return fromV1;
  for (const cxConn of [ctx.account?.convex && toLibConvex(ctx.account.convex), ctx.legacyConn?.convex]) {
    const minted = cxConn ? await resolveProdDeployKeyForProject(userId, cxConn, ctx.app.convexProjectId) : null;
    if (minted) return minted;
  }
  throw new ConvexError("Connect Convex or store CONVEX_DEPLOY_KEY to sync Convex environment variables.");
}

export async function pushTargets(actCtx: ActionCtx, userId: Id<"users">, appCtx: AppContext, ghChanges: SecretChange[], cxChanges: SecretChange[]) {
  const githubSynced: string[] = [], convexSynced: string[] = [];
  if (ghChanges.length) {
    const gh = await getGithubClient(appCtx);
    const puts = ghChanges.flatMap((c) => (c.value === null ? [] : [{ name: c.name, value: c.value }]));
    const dels = ghChanges.flatMap((c) => (c.value === null ? [c.name] : [])).sort();
    if (puts.length) {
      const pk = await gh.getRepoPublicKey(appCtx.app.githubRepoName);
      const sealed: Array<{ name: string; encryptedValue: string }> = await actCtx.runAction(internal.lib.secretsNode.sealGithubSecrets, { publicKey: pk.key, entries: puts });
      await Promise.all(sealed.map((s) => gh.putRepoSecret(appCtx.app.githubRepoName, s.name, s.encryptedValue, pk.key_id)));
      githubSynced.push(...sealed.map((s) => s.name));
    }
    if (dels.length) { await Promise.all(dels.map((n) => gh.deleteRepoSecret(appCtx.app.githubRepoName, n))); githubSynced.push(...dels); }
  }
  if (cxChanges.length) { await updateConvexDeploymentEnvVars(await getConvexDeployKey(userId, appCtx), cxChanges); convexSynced.push(...cxChanges.map((c) => c.name)); }
  return { githubSynced, convexSynced };
}

async function collectStores(userId: Id<"users">, { app, account, appConn }: AppContext, plan: SyncPlan, iap: boolean, clearRemovedKeystore: boolean) {
  const hasIos = app.platforms.includes("ios"), hasMacos = app.platforms.includes("macos"), hasAndroid = app.platforms.includes("android");
  if (account?.apple && (hasIos || hasMacos || iap)) {
    const a = account.apple;
    const apiKey = await unsealOrThrow(userId, SCOPES.appleApiKey, a.apiKey, "Apple App Store Connect API key");
    if (hasIos || hasMacos) addDerived(plan, "gh", [["APP_STORE_CONNECT_ISSUER_ID", a.issuerId], ["APP_STORE_CONNECT_KEY_ID", a.keyId], ["APP_STORE_CONNECT_PRIVATE_KEY", apiKey]]);
    if (hasIos && a.iosCert) {
      const c = await unsealJson<{ p12: string; password: string }>(userId, SCOPES.appleIosCert, a.iosCert.p12, "iOS Distribution certificate");
      addDerived(plan, "gh", [["IOS_DISTRIBUTION_P12_BASE64", c.p12], ["IOS_DISTRIBUTION_P12_PASSWORD", c.password]]);
    }
    if (hasMacos && a.macosCert) {
      const c = await unsealJson<{ p12: string; password: string }>(userId, SCOPES.appleMacosCert, a.macosCert.p12, "macOS Developer ID certificate");
      addDerived(plan, "gh", [["MACOS_DEVELOPER_ID_P12_BASE64", c.p12], ["MACOS_DEVELOPER_ID_P12_PASSWORD", c.password], ["MACOS_SIGNING_IDENTITY", a.macosCert.identity]]);
    }
    if (iap) addDerived(plan, "cx", [["APP_STORE_ISSUER_ID", a.issuerId], ["APP_STORE_KEY_ID", a.keyId], ["APP_STORE_PRIVATE_KEY", apiKey]]);
  }
  if (account?.play && (hasAndroid || iap)) {
    const sa = await unsealOrThrow(userId, SCOPES.play, account.play.serviceAccount, "Google Play service account");
    if (hasAndroid) addDerived(plan, "gh", [["GOOGLE_PLAY_SERVICE_ACCOUNT", sa]]);
    if (iap) addDerived(plan, "cx", [["GOOGLE_PLAY_SERVICE_ACCOUNT", sa]]);
  }
  if (hasAndroid && appConn?.androidKeystore) {
    const ks = await unsealJson<{ base64: string; password: string }>(userId, SCOPES.appKeystore(app._id), appConn.androidKeystore.keystore, "Android upload keystore");
    addDerived(plan, "gh", [["ANDROID_KEYSTORE_BASE64", ks.base64], ["ANDROID_KEYSTORE_PASSWORD", ks.password], ["ANDROID_KEY_ALIAS", appConn.androidKeystore.alias]]);
  } else if (clearRemovedKeystore && !appConn?.androidKeystore) addDerived(plan, "gh", ANDROID_KS_VARS.map((k) => [k, null]));
}

async function collectAuth(userId: Id<"users">, { app, account, appConn }: AppContext, plan: SyncPlan, clearUnconfigured: boolean) {
  if (!app.features?.includes("authentication") && !appConn?.appleServicesId && !appConn?.googleAuth && !clearUnconfigured) return;
  const auth = resolveAuthSources(app, account, appConn);
  if (auth.appleReady && account?.appleAuth && auth.servicesId) {
    const key = await unsealOrThrow(userId, SCOPES.appleAuth, account.appleAuth.privateKey, "Sign in with Apple key");
    addDerived(plan, "cx", [["AUTH_APPLE_CLIENT_ID", auth.servicesId], ["AUTH_APPLE_TEAM_ID", account.appleAuth.teamId], ["AUTH_APPLE_KEY_ID", account.appleAuth.keyId], ["AUTH_APPLE_PRIVATE_KEY", key]]);
  } else if (clearUnconfigured) addDerived(plan, "cx", APPLE_AUTH_VARS.map((k) => [k, null]));

  if (auth.googleReady && auth.googleSource && auth.googleClientId) {
    const isApp = auth.googleSource === "app";
    const secret = await unsealOrThrow(userId, isApp ? SCOPES.appGoogleAuth(app._id) : SCOPES.googleAuth, isApp ? appConn!.googleAuth!.clientSecret : account!.googleAuth!.clientSecret, `${auth.googleSource} Google OAuth secret`);
    addDerived(plan, "cx", [["AUTH_GOOGLE_CLIENT_ID", auth.googleClientId], ["AUTH_GOOGLE_CLIENT_SECRET", secret]]);
  } else if (clearUnconfigured) addDerived(plan, "cx", [["AUTH_GOOGLE_CLIENT_ID", null], ["AUTH_GOOGLE_CLIENT_SECRET", null]]);
}

export async function syncAppImpl(
  actCtx: ActionCtx, userId: Id<"users">, appId: Id<"apps">,
  opts?: { includeIap?: boolean; clearUnconfiguredAuth?: boolean; clearRemovedKeystore?: boolean },
): Promise<SyncAppResult> {
  const appCtx: AppContext | null = await actCtx.runQuery(internal.v2.connections.db.getAppContext, { userId, appId });
  ensure(appCtx, "App not found.", 404);
  const plan: SyncPlan = { gh: new Map(), cx: new Map(), derived: new Set(), custom: new Set() };
  const iap = Boolean(opts?.includeIap) || Boolean((appCtx.app.features as readonly string[] | undefined)?.includes("payments"));

  await collectStores(userId, appCtx, plan, iap, Boolean(opts?.clearRemovedKeystore));
  await collectAuth(userId, appCtx, plan, Boolean(opts?.clearUnconfiguredAuth));
  for (const row of appCtx.secrets) {
    const plain = await unsealOrThrow(userId, SCOPES.appSecret(appId, row.name), row.value, `custom app secret ${row.name}`);
    if (targetsGithub(row.target)) plan.gh.set(row.name, plain);
    if (targetsConvex(row.target)) plan.cx.set(row.name, plain);
    plan.custom.add(row.name);
    plan.derived.delete(row.name);
  }

  const { githubSynced, convexSynced } = await pushTargets(actCtx, userId, appCtx, Array.from(plan.gh, ([name, value]) => ({ name, value })), Array.from(plan.cx, ([name, value]) => ({ name, value })));
  const synced = new Set([...githubSynced, ...convexSynced]);
  return { githubSynced, convexSynced, derivedSynced: Array.from(plan.derived).filter((n) => synced.has(n)).sort(), customSynced: Array.from(plan.custom).filter((n) => synced.has(n)).sort() };
}

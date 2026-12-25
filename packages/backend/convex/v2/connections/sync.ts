import { ConvexError, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { resolveProdDeployKeyForProject, updateConvexDeploymentEnvVars } from "../../lib/convex";
import { appSecretScope, ensure, unsealSecret } from "../../lib/core";
import { githubRepoSecretsClient } from "../../lib/github";
import { secretTarget } from "../../schema";
import { toLibConvex, V2_SCOPES } from "./helpers";
import { unsealAndroidKeystore, unsealAppleAuth, unsealAppleStore, unsealGoogleAuth, unsealPlayStore } from "./internal";

export type SecretTarget = Infer<typeof secretTarget>;
export const targetsGithub = (t: SecretTarget) => t === "github" || t === "both";
export const targetsConvex = (t: SecretTarget) => t === "convex" || t === "both";

export type SyncAppResult = {
  githubSynced: string[];
  convexSynced: string[];
  derivedSynced: string[];
  customSynced: string[];
};

const ANDROID_KEYSTORE_SECRETS = ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"] as const;

export async function resolveV2GithubClient(ctx: ActionCtx, userId: Id<"users">, app: Pick<Doc<"apps">, "githubOwner" | "githubInstallationId">) {
  const owner = app.githubOwner.toLowerCase();
  const v2Conn = app.githubInstallationId ? null : await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  const v1Conn = app.githubInstallationId || v2Conn?.github?.owner.toLowerCase() === owner ? null : await ctx.runQuery(internal.connections.internal.get, { userId });
  const installationId =
    app.githubInstallationId ??
    (v2Conn?.github?.owner.toLowerCase() === owner ? v2Conn.github.installationId : undefined) ??
    (v1Conn?.github?.owner.toLowerCase() === owner ? v1Conn.github.installationId : undefined);
  ensure(installationId, `Connect GitHub for ${app.githubOwner} to sync GitHub secrets.`, 400);
  return githubRepoSecretsClient(app.githubOwner, installationId);
}

export async function resolveV2ConvexDeployKey(ctx: ActionCtx, userId: Id<"users">, appId: Id<"apps">, convexProjectId: number) {
  const v2Row = await ctx.runQuery(internal.v2.connections.internal.getAppSecretRaw, { userId, appId, name: "CONVEX_DEPLOY_KEY" });
  const fromV2 = v2Row ? await unsealSecret(userId, V2_SCOPES.appSecret(appId, "CONVEX_DEPLOY_KEY"), v2Row.value) : null;
  if (fromV2) return fromV2;

  const v1Row = await ctx.runQuery(internal.apps.secrets.getRaw, { userId, appId, name: "CONVEX_DEPLOY_KEY" });
  const fromV1 = v1Row ? await unsealSecret(userId, appSecretScope(appId, "CONVEX_DEPLOY_KEY"), v1Row.sealedValue) : null;
  if (fromV1) return fromV1;

  const v2Conn = await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  if (v2Conn?.convex) {
    const key = await resolveProdDeployKeyForProject(userId, toLibConvex(v2Conn.convex), convexProjectId);
    if (key) return key;
  }
  const v1Conn = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (v1Conn?.convex) {
    const key = await resolveProdDeployKeyForProject(userId, v1Conn.convex, convexProjectId);
    if (key) return key;
  }
  throw new ConvexError("Connect Convex or store CONVEX_DEPLOY_KEY to sync Convex environment variables.");
}

export async function pushTargetSecrets(
  ctx: ActionCtx,
  userId: Id<"users">,
  app: Pick<Doc<"apps">, "_id" | "githubOwner" | "githubRepoName" | "githubInstallationId" | "convexProjectId">,
  githubEntries: Array<{ name: string; value: string }>,
  convexChanges: Array<{ name: string; value: string | null }>,
  githubRemovals: string[] = [],
) {
  const githubSynced: string[] = [];
  const convexSynced: string[] = [];

  if (githubEntries.length || githubRemovals.length) {
    const gh = await resolveV2GithubClient(ctx, userId, app);
    if (githubEntries.length) {
      const pk = await gh.getRepoPublicKey(app.githubRepoName);
      const encrypted: Array<{ name: string; encryptedValue: string }> = await ctx.runAction(
        internal.lib.secretsNode.sealGithubSecrets,
        { publicKey: pk.key, entries: githubEntries },
      );
      await Promise.all(encrypted.map((s) => gh.putRepoSecret(app.githubRepoName, s.name, s.encryptedValue, pk.key_id)));
      githubSynced.push(...encrypted.map((s) => s.name));
    }
    if (githubRemovals.length) {
      await Promise.all(githubRemovals.map((name) => gh.deleteRepoSecret(app.githubRepoName, name)));
      githubSynced.push(...githubRemovals);
    }
  }

  if (convexChanges.length) {
    const deployKey = await resolveV2ConvexDeployKey(ctx, userId, app._id, app.convexProjectId);
    await updateConvexDeploymentEnvVars(deployKey, convexChanges);
    convexSynced.push(...convexChanges.map((e) => e.name));
  }
  return { githubSynced, convexSynced };
}

export async function syncAppImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  options?: { includeIap?: boolean; clearUnconfiguredAuth?: boolean; clearRemovedAndroidKeystore?: boolean },
): Promise<SyncAppResult> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const [account, appConn, customRows] = await Promise.all([
    ctx.runQuery(internal.v2.connections.internal.getAccount, { userId }),
    ctx.runQuery(internal.v2.connections.internal.getApp, { userId, appId }),
    ctx.runQuery(internal.v2.connections.internal.listAppSecretsRaw, { userId, appId }),
  ]);

  const gh = new Map<string, string>();
  const ghRemove = new Set<string>();
  const cx = new Map<string, string | null>();
  const derived = new Set<string>();
  const custom = new Set<string>();
  const setGh = (k: string, v: string) => { gh.set(k, v); ghRemove.delete(k); derived.add(k); };
  const setCx = (k: string, v: string | null) => { cx.set(k, v); derived.add(k); };

  const hasIos = app.platforms.includes("ios");
  const hasMacos = app.platforms.includes("macos");
  const hasAndroid = app.platforms.includes("android");
  const hasPayments = Boolean(options?.includeIap) || Boolean((app.features as readonly string[] | undefined)?.includes("payments"));

  if ((hasIos || hasMacos || hasPayments) && account?.apple) {
    const apple = await unsealAppleStore(userId, account.apple);
    if (apple) {
      if (hasIos || hasMacos) {
        setGh("APP_STORE_CONNECT_ISSUER_ID", apple.issuerId);
        setGh("APP_STORE_CONNECT_KEY_ID", apple.keyId);
        setGh("APP_STORE_CONNECT_PRIVATE_KEY", apple.apiKey);
      }
      if (hasIos && apple.iosCert) {
        setGh("IOS_DISTRIBUTION_P12_BASE64", apple.iosCert.p12);
        setGh("IOS_DISTRIBUTION_P12_PASSWORD", apple.iosCert.password);
      }
      if (hasMacos && apple.macosCert) {
        setGh("MACOS_DEVELOPER_ID_P12_BASE64", apple.macosCert.p12);
        setGh("MACOS_DEVELOPER_ID_P12_PASSWORD", apple.macosCert.password);
        setGh("MACOS_SIGNING_IDENTITY", apple.macosCert.identity);
      }
      if (hasPayments) {
        setCx("APP_STORE_ISSUER_ID", apple.issuerId);
        setCx("APP_STORE_KEY_ID", apple.keyId);
        setCx("APP_STORE_PRIVATE_KEY", apple.apiKey);
      }
    }
  }

  if ((hasAndroid || hasPayments) && account?.play) {
    const play = await unsealPlayStore(userId, account.play);
    if (play) {
      if (hasAndroid) setGh("GOOGLE_PLAY_SERVICE_ACCOUNT", play.serviceAccount);
      if (hasPayments) setCx("GOOGLE_PLAY_SERVICE_ACCOUNT", play.serviceAccount);
    }
  }

  if (hasAndroid && appConn?.androidKeystore) {
    const ks = await unsealAndroidKeystore(userId, appId, appConn);
    if (ks) {
      setGh("ANDROID_KEYSTORE_BASE64", ks.base64);
      setGh("ANDROID_KEYSTORE_PASSWORD", ks.password);
      setGh("ANDROID_KEY_ALIAS", ks.alias);
    }
  } else if (options?.clearRemovedAndroidKeystore && !appConn?.androidKeystore) {
    for (const k of ANDROID_KEYSTORE_SECRETS) { ghRemove.add(k); derived.add(k); }
  }

  if (app.features?.includes("authentication") || appConn?.appleServicesId || appConn?.googleAuth || options?.clearUnconfiguredAuth) {
    const appleAuth = app.authSettings?.appleEnabled !== false ? await unsealAppleAuth(userId, account, appConn) : null;
    if (appleAuth?.servicesId) {
      setCx("AUTH_APPLE_CLIENT_ID", appleAuth.servicesId);
      setCx("AUTH_APPLE_TEAM_ID", appleAuth.teamId);
      setCx("AUTH_APPLE_KEY_ID", appleAuth.keyId);
      setCx("AUTH_APPLE_PRIVATE_KEY", appleAuth.privateKey);
    } else if (options?.clearUnconfiguredAuth) {
      for (const k of ["AUTH_APPLE_CLIENT_ID", "AUTH_APPLE_TEAM_ID", "AUTH_APPLE_KEY_ID", "AUTH_APPLE_PRIVATE_KEY"]) setCx(k, null);
    }

    const googleAuth = app.authSettings?.googleEnabled !== false ? await unsealGoogleAuth(userId, appId, account, appConn) : null;
    if (googleAuth) {
      setCx("AUTH_GOOGLE_CLIENT_ID", googleAuth.clientId);
      setCx("AUTH_GOOGLE_CLIENT_SECRET", googleAuth.clientSecret);
    } else if (options?.clearUnconfiguredAuth) {
      setCx("AUTH_GOOGLE_CLIENT_ID", null);
      setCx("AUTH_GOOGLE_CLIENT_SECRET", null);
    }
  }

  for (const row of customRows) {
    const plain = await unsealSecret(userId, V2_SCOPES.appSecret(appId, row.name), row.value);
    ensure(plain !== null, `Could not decrypt custom app secret ${row.name}.`, 500);
    if (targetsGithub(row.target)) { gh.set(row.name, plain); ghRemove.delete(row.name); custom.add(row.name); derived.delete(row.name); }
    if (targetsConvex(row.target)) { cx.set(row.name, plain); custom.add(row.name); derived.delete(row.name); }
  }

  const { githubSynced, convexSynced } = await pushTargetSecrets(
    ctx, userId, app,
    Array.from(gh, ([name, value]) => ({ name, value })),
    Array.from(cx, ([name, value]) => ({ name, value })),
    Array.from(ghRemove).sort(),
  );
  const syncedSet = new Set([...githubSynced, ...convexSynced]);
  return {
    githubSynced,
    convexSynced,
    derivedSynced: Array.from(derived).filter((n) => syncedSet.has(n)).sort(),
    customSynced: Array.from(custom).filter((n) => syncedSet.has(n)).sort(),
  };
}

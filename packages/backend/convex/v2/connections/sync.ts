import { ConvexError, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { ActionCtx } from "../../_generated/server";
import { resolveProdDeployKeyForProject, updateConvexDeploymentEnvVars } from "../../lib/convex";
import { appSecretScope, ensure, unsealSecret } from "../../lib/core";
import { githubRepoSecretsClient } from "../../lib/github";
import { secretTarget } from "../../schema";
import { toLibConvex, V2_SCOPES } from "./helpers";
import {
  resolveAndroidKeystore,
  resolveAppleAuth,
  resolveAppleStore,
  resolveGoogleAuth,
  resolvePlayStore,
} from "./internal";

export type SecretTarget = Infer<typeof secretTarget>;

export const targetsGithub = (target: SecretTarget) => target === "github" || target === "both";
export const targetsConvex = (target: SecretTarget) => target === "convex" || target === "both";

export type SyncEntriesResult = {
  githubEntries: Array<{ name: string; value: string }>;
  githubRemovals: string[];
  convexChanges: Array<{ name: string; value: string | null }>;
  derivedNames: string[];
  customNames: string[];
};

export type SyncAppResult = {
  githubSynced: string[];
  convexSynced: string[];
  derivedSynced: string[];
  customSynced: string[];
};

export async function resolveV2GithubClient(
  ctx: ActionCtx,
  userId: Id<"users">,
  app: Pick<Doc<"apps">, "githubOwner" | "githubInstallationId">,
) {
  let installationId = app.githubInstallationId;
  if (!installationId) {
    const v2Conn = await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
    if (v2Conn?.github && v2Conn.github.owner.toLowerCase() === app.githubOwner.toLowerCase()) {
      installationId = v2Conn.github.installationId;
    }
  }
  if (!installationId) {
    const v1Conn = await ctx.runQuery(internal.connections.internal.get, { userId });
    if (v1Conn?.github && v1Conn.github.owner.toLowerCase() === app.githubOwner.toLowerCase()) {
      installationId = v1Conn.github.installationId;
    }
  }
  ensure(installationId, `Connect GitHub for ${app.githubOwner} to sync GitHub secrets.`, 400);
  return githubRepoSecretsClient(app.githubOwner, installationId);
}

export async function resolveV2ConvexDeployKey(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  convexProjectId: number,
): Promise<string> {
  // 1. Check v2AppSecrets override if present.
  const v2Row = await ctx.runQuery(internal.v2.connections.internal.getAppSecretRaw, {
    userId,
    appId,
    name: "CONVEX_DEPLOY_KEY",
  });
  if (v2Row) {
    const key = await unsealSecret(userId, V2_SCOPES.appSecret(appId, "CONVEX_DEPLOY_KEY"), v2Row.value);
    if (key) return key;
  }

  // 2. Fallback to v1 appSecrets during migration.
  const v1Row = await ctx.runQuery(internal.apps.secrets.getRaw, {
    userId,
    appId,
    name: "CONVEX_DEPLOY_KEY",
  });
  if (v1Row) {
    const key = await unsealSecret(userId, appSecretScope(appId, "CONVEX_DEPLOY_KEY"), v1Row.sealedValue);
    if (key) return key;
  }

  // 3. Mint via v2 Convex team connection.
  const v2Conn = await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  if (v2Conn?.convex) {
    const key = await resolveProdDeployKeyForProject(userId, toLibConvex(v2Conn.convex), convexProjectId);
    if (key) return key;
  }

  // 4. Fallback to v1 Convex team connection during migration.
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
): Promise<{ githubSynced: string[]; convexSynced: string[] }> {
  const githubSynced: string[] = [];
  const convexSynced: string[] = [];

  if (githubEntries.length || githubRemovals.length) {
    const gh = await resolveV2GithubClient(ctx, userId, app);
    if (githubEntries.length) {
      const publicKey = await gh.getRepoPublicKey(app.githubRepoName);
      const encrypted: Array<{ name: string; encryptedValue: string }> = await ctx.runAction(
        internal.lib.secretsNode.sealGithubSecrets,
        {
          publicKey: publicKey.key,
          entries: githubEntries,
        },
      );
      await Promise.all(
        encrypted.map((s) => gh.putRepoSecret(app.githubRepoName, s.name, s.encryptedValue, publicKey.key_id)),
      );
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

/**
 * Pure materializer: derives all GitHub Actions secrets and Convex production env vars
 * from account `v2Connections`, app `v2AppConnections`, and custom `v2AppSecrets`.
 */
export async function resolveAppSyncEntries(
  ctx: ActionCtx,
  userId: Id<"users">,
  app: Doc<"apps">,
  options?: { includeIap?: boolean; clearUnconfiguredAuth?: boolean; clearRemovedAndroidKeystore?: boolean },
): Promise<SyncEntriesResult> {
  const [account, appConn, customRows] = await Promise.all([
    ctx.runQuery(internal.v2.connections.internal.getAccount, { userId }),
    ctx.runQuery(internal.v2.connections.internal.getApp, { userId, appId: app._id }),
    ctx.runQuery(internal.v2.connections.internal.listAppSecretsRaw, { userId, appId: app._id }),
  ]);

  const ghMap = new Map<string, string>();
  const ghRemovalSet = new Set<string>();
  const cxMap = new Map<string, string | null>();
  const derivedNames = new Set<string>();
  const customNames = new Set<string>();

  const setGhDerived = (name: string, value: string) => {
    ghMap.set(name, value);
    ghRemovalSet.delete(name);
    derivedNames.add(name);
  };
  const setCxDerived = (name: string, value: string | null) => {
    cxMap.set(name, value);
    derivedNames.add(name);
  };

  const hasIos = app.platforms.includes("ios");
  const hasMacos = app.platforms.includes("macos");
  const hasAndroid = app.platforms.includes("android");
  const hasAuth = Boolean(app.features?.includes("authentication"));
  const appleAuthEnabled = app.authSettings?.appleEnabled !== false;
  const googleAuthEnabled = app.authSettings?.googleEnabled !== false;
  const hasPayments =
    Boolean(options?.includeIap) ||
    Boolean((app.features as readonly string[] | undefined)?.includes("payments"));

  // 1. Apple Store Connect + TestFlight + macOS Signing/Notarization + IAP
  if ((hasIos || hasMacos || hasPayments) && account?.apple) {
    const apple = await resolveAppleStore(ctx, userId, account);
    if (apple) {
      if (hasIos || hasMacos) {
        setGhDerived("APP_STORE_CONNECT_ISSUER_ID", apple.issuerId);
        setGhDerived("APP_STORE_CONNECT_KEY_ID", apple.keyId);
        setGhDerived("APP_STORE_CONNECT_PRIVATE_KEY", apple.apiKey);
      }
      if (hasIos && apple.iosCert) {
        setGhDerived("IOS_DISTRIBUTION_P12_BASE64", apple.iosCert.p12);
        setGhDerived("IOS_DISTRIBUTION_P12_PASSWORD", apple.iosCert.password);
      }
      if (hasMacos && apple.macosCert) {
        setGhDerived("MACOS_DEVELOPER_ID_P12_BASE64", apple.macosCert.p12);
        setGhDerived("MACOS_DEVELOPER_ID_P12_PASSWORD", apple.macosCert.password);
        setGhDerived("MACOS_SIGNING_IDENTITY", apple.macosCert.identity);
      }
      if (hasPayments) {
        setCxDerived("APP_STORE_ISSUER_ID", apple.issuerId);
        setCxDerived("APP_STORE_KEY_ID", apple.keyId);
        setCxDerived("APP_STORE_PRIVATE_KEY", apple.apiKey);
      }
    }
  }

  // 2. Google Play + Android Upload Keystore + IAP
  if ((hasAndroid || hasPayments) && account?.play) {
    const play = await resolvePlayStore(ctx, userId, account);
    if (play) {
      if (hasAndroid) {
        setGhDerived("GOOGLE_PLAY_SERVICE_ACCOUNT", play.serviceAccount);
      }
      if (hasPayments) {
        setCxDerived("GOOGLE_PLAY_SERVICE_ACCOUNT", play.serviceAccount);
      }
    }
  }

  if (hasAndroid && appConn?.androidKeystore) {
    const ks = await resolveAndroidKeystore(ctx, userId, app._id, appConn);
    if (ks) {
      setGhDerived("ANDROID_KEYSTORE_BASE64", ks.base64);
      setGhDerived("ANDROID_KEYSTORE_PASSWORD", ks.password);
      setGhDerived("ANDROID_KEY_ALIAS", ks.alias);
    }
  } else if (options?.clearRemovedAndroidKeystore && !appConn?.androidKeystore) {
    for (const name of ["ANDROID_KEYSTORE_BASE64", "ANDROID_KEYSTORE_PASSWORD", "ANDROID_KEY_ALIAS"]) {
      ghRemovalSet.add(name);
      derivedNames.add(name);
    }
  }

  // 3. Sign in with Apple & Sign in with Google (Convex env)
  // Respect explicit per-provider disable flags in app.authSettings so disabled providers are never re-enabled on sync.
  if (
    hasAuth ||
    Boolean(appConn?.appleServicesId) ||
    Boolean(appConn?.googleAuth) ||
    Boolean(options?.clearUnconfiguredAuth)
  ) {
    const appleAuth = appleAuthEnabled
      ? await resolveAppleAuth(ctx, userId, app._id, account, appConn)
      : null;
    if (appleAuth?.servicesId) {
      setCxDerived("AUTH_APPLE_CLIENT_ID", appleAuth.servicesId);
      setCxDerived("AUTH_APPLE_TEAM_ID", appleAuth.teamId);
      setCxDerived("AUTH_APPLE_KEY_ID", appleAuth.keyId);
      setCxDerived("AUTH_APPLE_PRIVATE_KEY", appleAuth.privateKey);
    } else if (options?.clearUnconfiguredAuth) {
      setCxDerived("AUTH_APPLE_CLIENT_ID", null);
      setCxDerived("AUTH_APPLE_TEAM_ID", null);
      setCxDerived("AUTH_APPLE_KEY_ID", null);
      setCxDerived("AUTH_APPLE_PRIVATE_KEY", null);
    }

    const googleAuth = googleAuthEnabled
      ? await resolveGoogleAuth(ctx, userId, app._id, account, appConn)
      : null;
    if (googleAuth) {
      setCxDerived("AUTH_GOOGLE_CLIENT_ID", googleAuth.clientId);
      setCxDerived("AUTH_GOOGLE_CLIENT_SECRET", googleAuth.clientSecret);
    } else if (options?.clearUnconfiguredAuth) {
      setCxDerived("AUTH_GOOGLE_CLIENT_ID", null);
      setCxDerived("AUTH_GOOGLE_CLIENT_SECRET", null);
    }
  }

  // 4. Custom app secrets overlay on top (explicit user secrets always win and cancel derived removals).
  for (const row of customRows) {
    const plaintext = await unsealSecret(userId, V2_SCOPES.appSecret(app._id, row.name), row.value);
    ensure(plaintext !== null, `Could not decrypt custom app secret ${row.name}.`, 500);
    if (targetsGithub(row.target)) {
      ghMap.set(row.name, plaintext);
      ghRemovalSet.delete(row.name);
      customNames.add(row.name);
      derivedNames.delete(row.name);
    }
    if (targetsConvex(row.target)) {
      cxMap.set(row.name, plaintext);
      customNames.add(row.name);
      derivedNames.delete(row.name);
    }
  }

  return {
    githubEntries: Array.from(ghMap, ([name, value]) => ({ name, value })),
    githubRemovals: Array.from(ghRemovalSet).sort(),
    convexChanges: Array.from(cxMap, ([name, value]) => ({ name, value })),
    derivedNames: Array.from(derivedNames).sort(),
    customNames: Array.from(customNames).sort(),
  };
}

export async function syncAppImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  options?: { includeIap?: boolean; clearUnconfiguredAuth?: boolean; clearRemovedAndroidKeystore?: boolean },
): Promise<SyncAppResult> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const { githubEntries, githubRemovals, convexChanges, derivedNames, customNames } =
    await resolveAppSyncEntries(ctx, userId, app, options);
  const { githubSynced, convexSynced } = await pushTargetSecrets(
    ctx,
    userId,
    app,
    githubEntries,
    convexChanges,
    githubRemovals,
  );
  const syncedSet = new Set([...githubSynced, ...convexSynced]);
  return {
    githubSynced,
    convexSynced,
    derivedSynced: derivedNames.filter((n) => syncedSet.has(n)),
    customSynced: customNames.filter((n) => syncedSet.has(n)),
  };
}

import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { action, query } from "../../_generated/server";
import { getOwnedApp } from "../../apps/internal";
import { mutation } from "../../functions";
import { convexConnectionUrl, updateConvexDeploymentEnvVars } from "../../lib/convex";
import { appOrigin, convexSiteOrigin, ensure, hashState, sealSecret } from "../../lib/core";
import { githubAuthorizationUrl, githubInstallationUrl } from "../../lib/github";
import { secretTarget } from "../../schema";
import { oauthProvider } from "../../states";
import {
  assertAppleId,
  assertAscIssuerId,
  assertAscKeyId,
  extractAppleKeyId,
  normalizePemKey,
  normalizeServicesId,
  parseGoogleClientInput,
  parsePlayServiceAccount,
  V2_SCOPES,
  v2ConnectionKey,
  validateP12,
  validateSecretName,
} from "./helpers";
import { disconnectSlot, getV2AppConnection, getV2Connections } from "./internal";
import {
  pushTargetSecrets,
  resolveV2ConvexDeployKey,
  resolveV2GithubClient,
  syncAppImpl,
  targetsConvex,
  targetsGithub,
  type SyncAppResult,
} from "./sync";

const certP12Arg = v.object({ p12: v.string(), password: v.string() });
const googleAuthArg = v.object({
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  clientSecretJson: v.optional(v.string()),
});

const presentedAccount = v.object({
  github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
  convex: v.union(v.object({ teamId: v.number(), teamSlug: v.string() }), v.null()),
  appleAuth: v.union(v.object({ teamId: v.string(), keyId: v.string(), defaultServicesId: v.optional(v.string()) }), v.null()),
  googleAuth: v.union(v.object({ clientId: v.string() }), v.null()),
  apple: v.union(
    v.object({
      issuerId: v.string(),
      keyId: v.string(),
      iosCert: v.optional(v.object({ sha1: v.string(), expiresAt: v.number() })),
      macosCert: v.optional(v.object({ identity: v.string(), expiresAt: v.number() })),
    }),
    v.null(),
  ),
  play: v.union(v.object({ clientEmail: v.string() }), v.null()),
});

const presentedApp = v.object({
  appId: v.id("apps"),
  callbacks: v.object({ appleDomain: v.string(), appleReturnUrl: v.string(), googleRedirectUri: v.string() }),
  appleAuth: v.object({ ready: v.boolean(), servicesId: v.optional(v.string()), usesAccountDefault: v.boolean() }),
  googleAuth: v.object({ ready: v.boolean(), source: v.union(v.literal("app"), v.literal("account"), v.null()), clientId: v.optional(v.string()) }),
  apple: v.object({ ready: v.boolean(), testflightReady: v.boolean(), notarizationReady: v.boolean() }),
  play: v.object({ ready: v.boolean(), keystoreAlias: v.optional(v.string()) }),
  secrets: v.array(v.object({ _id: v.id("v2AppSecrets"), name: v.string(), target: secretTarget })),
});

const syncResultValidator = v.object({
  githubSynced: v.array(v.string()),
  convexSynced: v.array(v.string()),
  derivedSynced: v.array(v.string()),
  customSynced: v.array(v.string()),
});

function presentAccount(saved: Doc<"v2Connections"> | null): Infer<typeof presentedAccount> {
  return {
    github: saved?.github ? { owner: saved.github.owner, login: saved.github.member.login } : null,
    convex: saved?.convex ? { teamId: saved.convex.teamId, teamSlug: saved.convex.teamSlug } : null,
    appleAuth: saved?.appleAuth
      ? {
          teamId: saved.appleAuth.teamId,
          keyId: saved.appleAuth.keyId,
          ...(saved.appleAuth.defaultServicesId ? { defaultServicesId: saved.appleAuth.defaultServicesId } : {}),
        }
      : null,
    googleAuth: saved?.googleAuth ? { clientId: saved.googleAuth.clientId } : null,
    apple: saved?.apple
      ? {
          issuerId: saved.apple.issuerId,
          keyId: saved.apple.keyId,
          ...(saved.apple.iosCert ? { iosCert: { sha1: saved.apple.iosCert.sha1, expiresAt: saved.apple.iosCert.expiresAt } } : {}),
          ...(saved.apple.macosCert ? { macosCert: { identity: saved.apple.macosCert.identity, expiresAt: saved.apple.macosCert.expiresAt } } : {}),
        }
      : null,
    play: saved?.play ? { clientEmail: saved.play.clientEmail } : null,
  };
}

// --- Queries ---

export const get = query({
  args: {},
  returns: presentedAccount,
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    return presentAccount(userId ? await getV2Connections(ctx, userId) : null);
  },
});

export const getApp = query({
  args: { appId: v.id("apps") },
  returns: v.union(presentedApp, v.null()),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;

    const [account, appConn, domains, secrets] = await Promise.all([
      getV2Connections(ctx, userId),
      getV2AppConnection(ctx, userId, appId),
      ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    ]);
    const domain =
      domains.find((d) => d.state.kind === "active" && d.routingMode === "convex" && d.isPrimary) ??
      domains.find((d) => d.state.kind === "active" && d.routingMode === "convex");
    const oauthOrigin = domain ? `https://${domain.hostname}` : (convexSiteOrigin(app.convexSiteUrl) ?? appOrigin(app.slug));
    const explicitServicesId = appConn?.appleServicesId?.trim() || undefined;
    const servicesId = explicitServicesId ?? account?.appleAuth?.defaultServicesId;
    const googleSource = appConn?.googleAuth ? ("app" as const) : account?.googleAuth ? ("account" as const) : null;
    const googleClientId = googleSource === "app" ? appConn?.googleAuth?.clientId : account?.googleAuth?.clientId;

    return {
      appId,
      callbacks: {
        appleDomain: new URL(oauthOrigin).hostname,
        appleReturnUrl: `${oauthOrigin}/oauth/apple/callback`,
        googleRedirectUri: `${oauthOrigin}/oauth/google/callback`,
      },
      appleAuth: {
        ready: Boolean(app.authSettings?.appleEnabled !== false && account?.appleAuth && servicesId),
        ...(servicesId ? { servicesId } : {}),
        usesAccountDefault: !explicitServicesId && Boolean(account?.appleAuth?.defaultServicesId),
      },
      googleAuth: {
        ready: Boolean(app.authSettings?.googleEnabled !== false && googleSource !== null),
        source: googleSource,
        ...(googleClientId ? { clientId: googleClientId } : {}),
      },
      apple: {
        ready: Boolean(account?.apple),
        testflightReady: Boolean(account?.apple?.iosCert),
        notarizationReady: Boolean(account?.apple?.macosCert),
      },
      play: {
        ready: Boolean(account?.play),
        ...(appConn?.androidKeystore ? { keystoreAlias: appConn.androidKeystore.alias } : {}),
      },
      secrets: secrets.map(({ _id, name, target }) => ({ _id, name, target })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
});

// --- Account Actions & Mutations ---

export const startFlow = action({
  args: { provider: oauthProvider },
  returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { provider }) => {
    const userId = await requireUserId(ctx);
    const saved = await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
    const state = crypto.randomUUID();
    await ctx.runMutation(internal.v2.connections.flows.start, {
      userId,
      provider,
      stateHash: await hashState(state),
      expected: v2ConnectionKey(saved?.[provider]),
    });
    return provider === "convex"
      ? { url: convexConnectionUrl(state) }
      : { url: githubAuthorizationUrl(state), fallbackUrl: githubInstallationUrl(state) };
  },
});

export const save = action({
  args: {
    appleAuth: v.optional(
      v.object({
        teamId: v.optional(v.string()),
        keyId: v.optional(v.string()),
        privateKey: v.optional(v.string()),
        fileName: v.optional(v.string()),
        defaultServicesId: v.optional(v.string()),
      }),
    ),
    googleAuth: v.optional(googleAuthArg),
    apple: v.optional(
      v.object({
        issuerId: v.optional(v.string()),
        keyId: v.optional(v.string()),
        apiKey: v.optional(v.string()),
        fileName: v.optional(v.string()),
        iosCert: v.optional(certP12Arg),
        macosCert: v.optional(certP12Arg),
      }),
    ),
    play: v.optional(v.object({ serviceAccount: v.string() })),
  },
  returns: presentedAccount,
  handler: async (ctx, input): Promise<Infer<typeof presentedAccount>> => {
    const userId = await requireUserId(ctx);
    const patch: {
      appleAuth?: { teamId?: string; keyId?: string; defaultServicesId?: string | null; privateKey?: string };
      googleAuth?: { clientId: string; clientSecret: string };
      apple?: {
        issuerId?: string;
        keyId?: string;
        apiKey?: string;
        iosCert?: { sha1: string; expiresAt: number; p12: string };
        macosCert?: { identity: string; expiresAt: number; p12: string };
      };
      play?: { clientEmail: string; serviceAccount: string };
    } = {};

    if (input.appleAuth) {
      const rawKeyId = input.appleAuth.keyId ?? extractAppleKeyId(input.appleAuth.fileName);
      patch.appleAuth = {
        ...(input.appleAuth.teamId !== undefined ? { teamId: assertAppleId(input.appleAuth.teamId, "Apple Team ID") } : {}),
        ...(rawKeyId !== undefined ? { keyId: assertAppleId(rawKeyId, "Apple Sign-In Key ID") } : {}),
        ...(input.appleAuth.defaultServicesId !== undefined ? { defaultServicesId: normalizeServicesId(input.appleAuth.defaultServicesId) ?? null } : {}),
        ...(input.appleAuth.privateKey?.trim()
          ? { privateKey: await sealSecret(userId, V2_SCOPES.appleAuth, normalizePemKey(input.appleAuth.privateKey, "Apple Sign-In")) }
          : {}),
      };
    }

    if (input.googleAuth) {
      const { clientId, clientSecret } = parseGoogleClientInput(input.googleAuth);
      patch.googleAuth = { clientId, clientSecret: await sealSecret(userId, V2_SCOPES.googleAuth, clientSecret) };
    }

    if (input.apple) {
      const inspectAndSealCert = async (cert: { p12: string; password: string }, label: string, scope: string) => {
        const { p12, password } = validateP12(cert.p12, cert.password, label);
        const inspected = await ctx.runAction(internal.v2.connections.certNode.inspectP12, { p12Base64: p12, password });
        ensure(inspected.expiresAt > Date.now(), `${label} certificate has expired.`, 400);
        return { ...inspected, p12: await sealSecret(userId, scope, JSON.stringify({ p12, password })) };
      };
      const rawKeyId = input.apple.keyId ?? extractAppleKeyId(input.apple.fileName);
      const [ios, mac] = await Promise.all([
        input.apple.iosCert ? inspectAndSealCert(input.apple.iosCert, "iOS Distribution", V2_SCOPES.appleIosCert) : null,
        input.apple.macosCert ? inspectAndSealCert(input.apple.macosCert, "macOS Developer ID", V2_SCOPES.appleMacosCert) : null,
      ]);
      patch.apple = {
        ...(input.apple.issuerId !== undefined ? { issuerId: assertAscIssuerId(input.apple.issuerId) } : {}),
        ...(rawKeyId !== undefined ? { keyId: assertAscKeyId(rawKeyId) } : {}),
        ...(input.apple.apiKey?.trim()
          ? { apiKey: await sealSecret(userId, V2_SCOPES.appleApiKey, normalizePemKey(input.apple.apiKey, "App Store Connect API")) }
          : {}),
        ...(ios ? { iosCert: { sha1: ios.sha1, expiresAt: ios.expiresAt, p12: ios.p12 } } : {}),
        ...(mac ? { macosCert: { identity: mac.identity, expiresAt: mac.expiresAt, p12: mac.p12 } } : {}),
      };
    }

    if (input.play) {
      const { clientEmail, json } = parsePlayServiceAccount(input.play.serviceAccount);
      patch.play = { clientEmail, serviceAccount: await sealSecret(userId, V2_SCOPES.play, json) };
    }

    if (Object.keys(patch).length > 0) {
      await ctx.runMutation(internal.v2.connections.internal.patchAccount, { userId, ...patch });
    }
    return presentAccount(await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId }));
  },
});

export const disconnect = mutation({
  args: { slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { slot }): Promise<null> =>
    ctx.runMutation(internal.v2.connections.internal.disconnectAccount, { userId: await requireUserId(ctx), slot }),
});

// --- App Connection & Custom Secret Actions ---

export const setApp = action({
  args: {
    appId: v.id("apps"),
    appleServicesId: v.optional(v.union(v.string(), v.null())),
    googleAuth: v.optional(v.union(googleAuthArg, v.null())),
    androidKeystore: v.optional(v.union(v.object({ alias: v.string(), base64: v.string(), password: v.string() }), v.null())),
    sync: v.optional(v.boolean()),
  },
  returns: v.object({ appId: v.id("apps"), synced: v.optional(syncResultValidator) }),
  handler: async (ctx, input): Promise<{ appId: typeof input.appId; synced?: SyncAppResult }> => {
    const userId = await requireUserId(ctx);
    ensure(await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId: input.appId }), "App not found.", 404);

    const appleServicesId = input.appleServicesId === undefined ? undefined : input.appleServicesId === null ? null : (normalizeServicesId(input.appleServicesId) ?? null);
    let googleAuth: { clientId: string; clientSecret: string } | null | undefined;
    if (input.googleAuth === null) googleAuth = null;
    else if (input.googleAuth) {
      const { clientId, clientSecret } = parseGoogleClientInput(input.googleAuth);
      googleAuth = { clientId, clientSecret: await sealSecret(userId, V2_SCOPES.appGoogleAuth(input.appId), clientSecret) };
    }
    let androidKeystore: { alias: string; keystore: string } | null | undefined;
    if (input.androidKeystore === null) androidKeystore = null;
    else if (input.androidKeystore) {
      const alias = input.androidKeystore.alias.trim();
      ensure(alias.length > 0 && alias.length <= 128, "Android keystore alias is required.", 400);
      const { p12: base64, password } = validateP12(input.androidKeystore.base64, input.androidKeystore.password, "Android keystore");
      androidKeystore = { alias, keystore: await sealSecret(userId, V2_SCOPES.appAndroidKeystore(input.appId), JSON.stringify({ base64, password })) };
    }

    await ctx.runMutation(internal.v2.connections.internal.patchApp, {
      userId,
      appId: input.appId,
      ...(appleServicesId !== undefined ? { appleServicesId } : {}),
      ...(googleAuth !== undefined ? { googleAuth } : {}),
      ...(androidKeystore !== undefined ? { androidKeystore } : {}),
    });
    if (!input.sync) return { appId: input.appId };
    return {
      appId: input.appId,
      synced: await syncAppImpl(ctx, userId, input.appId, {
        clearUnconfiguredAuth: appleServicesId === null || googleAuth === null,
        clearRemovedAndroidKeystore: androidKeystore === null,
      }),
    };
  },
});

export const setSecret = action({
  args: { appId: v.id("apps"), name: v.string(), value: v.string(), target: secretTarget, sync: v.optional(v.boolean()) },
  returns: v.object({ name: v.string(), target: secretTarget, syncedGithub: v.boolean(), syncedConvex: v.boolean() }),
  handler: async (
    ctx,
    { appId, name: rawName, value, target, sync },
  ): Promise<{ name: string; target: Infer<typeof secretTarget>; syncedGithub: boolean; syncedConvex: boolean }> => {
    const userId = await requireUserId(ctx);
    const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
    ensure(app, "App not found.", 404);
    const name = validateSecretName(rawName);
    const sealedValue = await sealSecret(userId, V2_SCOPES.appSecret(appId, name), value);
    await ctx.runMutation(internal.v2.connections.internal.upsertAppSecrets, { userId, appId, rows: [{ name, value: sealedValue, target }] });
    const res = (sync ?? true)
      ? await pushTargetSecrets(ctx, userId, app, targetsGithub(target) ? [{ name, value }] : [], targetsConvex(target) ? [{ name, value }] : [])
      : { githubSynced: [], convexSynced: [] };
    return { name, target, syncedGithub: res.githubSynced.includes(name), syncedConvex: res.convexSynced.includes(name) };
  },
});

export const removeSecret = action({
  args: { appId: v.id("apps"), name: v.string(), syncRemote: v.optional(v.boolean()) },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, { appId, name: rawName, syncRemote }) => {
    const userId = await requireUserId(ctx);
    const name = validateSecretName(rawName);
    const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
    ensure(app, "App not found.", 404);
    const existing = await ctx.runQuery(internal.v2.connections.internal.getAppSecretRaw, { userId, appId, name });
    if (!existing) return { removed: false };
    if (syncRemote) {
      if (targetsGithub(existing.target)) await (await resolveV2GithubClient(ctx, userId, app)).deleteRepoSecret(app.githubRepoName, name);
      if (targetsConvex(existing.target) && name !== "CONVEX_DEPLOY_KEY") {
        await updateConvexDeploymentEnvVars(await resolveV2ConvexDeployKey(ctx, userId, app._id, app.convexProjectId), [{ name, value: null }]);
      }
    }
    await ctx.runMutation(internal.v2.connections.internal.deleteAppSecret, { userId, appId, name });
    return { removed: true };
  },
});

export const syncApp = action({
  args: { appId: v.id("apps"), includeIap: v.optional(v.boolean()) },
  returns: syncResultValidator,
  handler: async (ctx, { appId, includeIap }) => syncAppImpl(ctx, await requireUserId(ctx), appId, { includeIap }),
});

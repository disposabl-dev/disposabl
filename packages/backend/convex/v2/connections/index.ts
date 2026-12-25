import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { action, query, type ActionCtx } from "../../_generated/server";
import { getOwnedApp } from "../../apps/internal";
import { mutation } from "../../functions";
import { convexConnectionUrl } from "../../lib/convex";
import { appOrigin, convexSiteOrigin, ensure, hashState, sealSecret } from "../../lib/core";
import { githubAuthorizationUrl, githubInstallationUrl } from "../../lib/github";
import { secretTarget } from "../../schema";
import { oauthProvider } from "../../states";
import { disconnectSlot, readAccount } from "./db";
import { connectionKey, defined, extractKeyId, matchId, p12Input, pemKey, RE, resolveAuthSources, SCOPES, sealAppleAuth, sealGoogle, sealKeystore, sealPlay, servicesId } from "./parse";
import { pushTargets, syncAppImpl, targetsConvex, targetsGithub, type AppContext, type SyncAppResult } from "./sync";

const certArg = v.object({ p12: v.string(), password: v.string() });
const googleArg = v.object({ clientId: v.optional(v.string()), clientSecret: v.optional(v.string()), clientSecretJson: v.optional(v.string()) });

const accountView = v.object({
  github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
  convex: v.union(v.object({ teamId: v.number(), teamSlug: v.string() }), v.null()),
  appleAuth: v.union(v.object({ teamId: v.string(), keyId: v.string(), defaultServicesId: v.optional(v.string()) }), v.null()),
  googleAuth: v.union(v.object({ clientId: v.string() }), v.null()),
  apple: v.union(v.object({ issuerId: v.string(), keyId: v.string(), iosCert: v.optional(v.object({ sha1: v.string(), expiresAt: v.number() })), macosCert: v.optional(v.object({ identity: v.string(), expiresAt: v.number() })) }), v.null()),
  play: v.union(v.object({ clientEmail: v.string() }), v.null()),
});

const appView = v.object({
  appId: v.id("apps"),
  callbacks: v.object({ appleDomain: v.string(), appleReturnUrl: v.string(), googleRedirectUri: v.string() }),
  appleAuth: v.object({ ready: v.boolean(), servicesId: v.optional(v.string()), usesAccountDefault: v.boolean() }),
  googleAuth: v.object({ ready: v.boolean(), source: v.union(v.literal("app"), v.literal("account"), v.null()), clientId: v.optional(v.string()) }),
  apple: v.object({ ready: v.boolean(), testflightReady: v.boolean(), notarizationReady: v.boolean() }),
  play: v.object({ ready: v.boolean(), keystoreAlias: v.optional(v.string()) }),
  secrets: v.array(v.object({ _id: v.id("v2AppSecrets"), name: v.string(), target: secretTarget })),
});

const syncView = v.object({ githubSynced: v.array(v.string()), convexSynced: v.array(v.string()), derivedSynced: v.array(v.string()), customSynced: v.array(v.string()) });

const nullable = async <T, R>(val: T | null | undefined, fn: (v: T) => R | Promise<R>) =>
  val === undefined ? undefined : val === null ? null : fn(val);

function presentAccount(s: Doc<"v2Connections"> | null): Infer<typeof accountView> {
  const { github, convex, appleAuth, googleAuth, apple, play } = s ?? {};
  return {
    github: github ? { owner: github.owner, login: github.member.login } : null,
    convex: convex ? { teamId: convex.teamId, teamSlug: convex.teamSlug } : null,
    appleAuth: appleAuth ? (defined({ teamId: appleAuth.teamId, keyId: appleAuth.keyId, defaultServicesId: appleAuth.defaultServicesId }) as NonNullable<Infer<typeof accountView>["appleAuth"]>) : null,
    googleAuth: googleAuth ? { clientId: googleAuth.clientId } : null,
    apple: apple ? (defined({ issuerId: apple.issuerId, keyId: apple.keyId, iosCert: apple.iosCert && { sha1: apple.iosCert.sha1, expiresAt: apple.iosCert.expiresAt }, macosCert: apple.macosCert && { identity: apple.macosCert.identity, expiresAt: apple.macosCert.expiresAt } }) as NonNullable<Infer<typeof accountView>["apple"]>) : null,
    play: play ? { clientEmail: play.clientEmail } : null,
  };
}

async function sealCert(ctx: ActionCtx, userId: Id<"users">, input: { p12: string; password: string }, label: string, scope: string) {
  const { p12, password } = p12Input(input.p12, input.password, label);
  const info = await ctx.runAction(internal.lib.secretsNode.inspectP12, { p12Base64: p12, password });
  ensure(info.expiresAt > Date.now(), `${label} certificate has expired.`, 400);
  return { ...info, p12: await sealSecret(userId, scope, JSON.stringify({ p12, password })) };
}

async function sealApple(ctx: ActionCtx, userId: Id<"users">, ap: { issuerId?: string; keyId?: string; apiKey?: string; fileName?: string; iosCert?: { p12: string; password: string }; macosCert?: { p12: string; password: string } }) {
  const kid = ap.keyId ?? extractKeyId(ap.fileName);
  const [ios, mac] = await Promise.all([
    ap.iosCert ? sealCert(ctx, userId, ap.iosCert, "iOS Distribution", SCOPES.appleIosCert) : null,
    ap.macosCert ? sealCert(ctx, userId, ap.macosCert, "macOS Developer ID", SCOPES.appleMacosCert) : null,
  ]);
  return defined({
    issuerId: ap.issuerId !== undefined ? matchId(ap.issuerId, RE.uuid, "App Store Connect Issuer ID must be a valid UUID.") : undefined,
    keyId: kid !== undefined ? matchId(kid, RE.ascKey, "App Store Connect Key ID is invalid.", true) : undefined,
    apiKey: ap.apiKey?.trim() ? await sealSecret(userId, SCOPES.appleApiKey, pemKey(ap.apiKey, "App Store Connect API")) : undefined,
    iosCert: ios ? { sha1: ios.sha1, expiresAt: ios.expiresAt, p12: ios.p12 } : undefined,
    macosCert: mac ? { identity: mac.identity, expiresAt: mac.expiresAt, p12: mac.p12 } : undefined,
  });
}

export const get = query({
  args: {}, returns: accountView,
  handler: async (ctx) => { const uid = await getAuthUserId(ctx); return presentAccount(uid ? await readAccount(ctx, uid) : null); },
});

export const getApp = query({
  args: { appId: v.id("apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    const app = userId ? await getOwnedApp(ctx, userId, appId) : null;
    if (!userId || !app) return null;
    const [account, appConn, domains, secrets] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    ]);
    const active = domains.filter((d) => d.state.kind === "active" && d.routingMode === "convex");
    const dom = active.find((d) => d.isPrimary) ?? active[0];
    const origin = dom ? `https://${dom.hostname}` : (convexSiteOrigin(app.convexSiteUrl) ?? appOrigin(app.slug));
    const auth = resolveAuthSources(app, account, appConn);
    return {
      appId,
      callbacks: { appleDomain: new URL(origin).hostname, appleReturnUrl: `${origin}/oauth/apple/callback`, googleRedirectUri: `${origin}/oauth/google/callback` },
      appleAuth: { ready: auth.appleReady, ...(auth.servicesId ? { servicesId: auth.servicesId } : {}), usesAccountDefault: !auth.explicitSid && Boolean(account?.appleAuth?.defaultServicesId) },
      googleAuth: { ready: auth.googleReady, source: auth.googleSource, ...(auth.googleClientId ? { clientId: auth.googleClientId } : {}) },
      apple: { ready: Boolean(account?.apple), testflightReady: Boolean(account?.apple?.iosCert), notarizationReady: Boolean(account?.apple?.macosCert) },
      play: { ready: Boolean(account?.play), ...(appConn?.androidKeystore ? { keystoreAlias: appConn.androidKeystore.alias } : {}) },
      secrets: secrets.map(({ _id, name, target }) => ({ _id, name, target })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
});

export const startFlow = action({
  args: { provider: oauthProvider },
  returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { provider }) => {
    const userId = await requireUserId(ctx);
    const saved = await ctx.runQuery(internal.v2.connections.db.getAccount, { userId });
    const state = crypto.randomUUID();
    await ctx.runMutation(internal.v2.connections.db.startFlow, { userId, provider, stateHash: await hashState(state), expected: connectionKey(saved?.[provider]) });
    return provider === "convex" ? { url: convexConnectionUrl(state) } : { url: githubAuthorizationUrl(state), fallbackUrl: githubInstallationUrl(state) };
  },
});

export const save = action({
  args: {
    appleAuth: v.optional(v.object({ teamId: v.optional(v.string()), keyId: v.optional(v.string()), privateKey: v.optional(v.string()), fileName: v.optional(v.string()), defaultServicesId: v.optional(v.string()) })),
    googleAuth: v.optional(googleArg),
    apple: v.optional(v.object({ issuerId: v.optional(v.string()), keyId: v.optional(v.string()), apiKey: v.optional(v.string()), fileName: v.optional(v.string()), iosCert: v.optional(certArg), macosCert: v.optional(certArg) })),
    play: v.optional(v.object({ serviceAccount: v.string() })),
  },
  returns: accountView,
  handler: async (ctx, { appleAuth: aa, googleAuth: ga, apple: ap, play: pl }): Promise<Infer<typeof accountView>> => {
    const userId = await requireUserId(ctx);
    const patch = defined({
      appleAuth: aa ? await sealAppleAuth(userId, aa) : undefined,
      googleAuth: ga ? await sealGoogle(userId, SCOPES.googleAuth, ga) : undefined,
      apple: ap ? await sealApple(ctx, userId, ap) : undefined,
      play: pl ? await sealPlay(userId, pl.serviceAccount) : undefined,
    });
    if (Object.keys(patch).length) await ctx.runMutation(internal.v2.connections.db.patchAccount, { userId, ...patch });
    return presentAccount(await ctx.runQuery(internal.v2.connections.db.getAccount, { userId }));
  },
});

export const disconnect = mutation({
  args: { slot: disconnectSlot }, returns: v.null(),
  handler: async (ctx, { slot }): Promise<null> => ctx.runMutation(internal.v2.connections.db.disconnectAccount, { userId: await requireUserId(ctx), slot }),
});

export const setApp = action({
  args: {
    appId: v.id("apps"), appleServicesId: v.optional(v.union(v.string(), v.null())), googleAuth: v.optional(v.union(googleArg, v.null())),
    androidKeystore: v.optional(v.union(v.object({ alias: v.string(), base64: v.string(), password: v.string() }), v.null())), sync: v.optional(v.boolean()),
  },
  returns: v.object({ appId: v.id("apps"), synced: v.optional(syncView) }),
  handler: async (ctx, { appId, appleServicesId: rawSid, googleAuth: rawG, androidKeystore: rawKs, sync }): Promise<{ appId: typeof appId; synced?: SyncAppResult }> => {
    const userId = await requireUserId(ctx);
    ensure(await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId }), "App not found.", 404);
    const [sid, gAuth, ks] = await Promise.all([
      nullable(rawSid, (v) => servicesId(v) ?? null),
      nullable(rawG, (v) => sealGoogle(userId, SCOPES.appGoogleAuth(appId), v)),
      nullable(rawKs, (v) => sealKeystore(userId, appId, v)),
    ]);
    await ctx.runMutation(internal.v2.connections.db.patchApp, { userId, appId, ...defined({ appleServicesId: sid, googleAuth: gAuth, androidKeystore: ks }) });
    return sync ? { appId, synced: await syncAppImpl(ctx, userId, appId, { clearUnconfiguredAuth: sid === null || gAuth === null, clearRemovedKeystore: ks === null }) } : { appId };
  },
});

export const setSecret = action({
  args: { appId: v.id("apps"), name: v.string(), value: v.string(), target: secretTarget, sync: v.optional(v.boolean()) },
  returns: v.object({ name: v.string(), target: secretTarget, syncedGithub: v.boolean(), syncedConvex: v.boolean() }),
  handler: async (ctx, { appId, name: rawName, value, target, sync }): Promise<{ name: string; target: Infer<typeof secretTarget>; syncedGithub: boolean; syncedConvex: boolean }> => {
    const userId = await requireUserId(ctx);
    const name = matchId(rawName, RE.secretName, "Secret name must match ^[A-Z][A-Z0-9_]{1,127}$.");
    await ctx.runMutation(internal.v2.connections.db.writeAppSecrets, { userId, appId, rows: [{ name, value: await sealSecret(userId, SCOPES.appSecret(appId, name), value), target }] });
    if (!(sync ?? true)) return { name, target, syncedGithub: false, syncedConvex: false };
    const appCtx: AppContext | null = await ctx.runQuery(internal.v2.connections.db.getAppContext, { userId, appId });
    ensure(appCtx, "App not found.", 404);
    const res = await pushTargets(ctx, userId, appCtx, targetsGithub(target) ? [{ name, value }] : [], targetsConvex(target) ? [{ name, value }] : []);
    return { name, target, syncedGithub: res.githubSynced.includes(name), syncedConvex: res.convexSynced.includes(name) };
  },
});

export const removeSecret = action({
  args: { appId: v.id("apps"), name: v.string(), syncRemote: v.optional(v.boolean()) },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, { appId, name: rawName, syncRemote }): Promise<{ removed: boolean }> => {
    const userId = await requireUserId(ctx);
    const name = matchId(rawName, RE.secretName, "Secret name must match ^[A-Z][A-Z0-9_]{1,127}$.");
    const appCtx: AppContext | null = await ctx.runQuery(internal.v2.connections.db.getAppContext, { userId, appId });
    ensure(appCtx, "App not found.", 404);
    const existing = appCtx.secrets.find((s) => s.name === name);
    if (!existing) return { removed: false };
    if (syncRemote) await pushTargets(ctx, userId, appCtx, targetsGithub(existing.target) ? [{ name, value: null }] : [], targetsConvex(existing.target) && name !== "CONVEX_DEPLOY_KEY" ? [{ name, value: null }] : []);
    await ctx.runMutation(internal.v2.connections.db.writeAppSecrets, { userId, appId, rows: [{ name, value: null }] });
    return { removed: true };
  },
});

export const syncApp = action({
  args: { appId: v.id("apps"), includeIap: v.optional(v.boolean()) }, returns: syncView,
  handler: async (ctx, { appId, includeIap }) => syncAppImpl(ctx, await requireUserId(ctx), appId, { includeIap }),
});

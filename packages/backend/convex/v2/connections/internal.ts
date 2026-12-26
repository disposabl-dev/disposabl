import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { DataModel, Doc, Id } from "../../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../../_generated/server";
import { internalMutation, internalQuery, platform } from "../../functions";
import { appOrigin, convexSiteOrigin, ensure, hashState, HttpError, sealSecret } from "../lib/core";
import { v2ConnectionFlow } from "../../machines";
import schema, {
  secretTarget,
  v2AndroidKeystore,
  v2AppleIosCert,
  v2AppleMacosCert,
  v2Cloudflare,
  v2Convex,
  v2Github,
  v2GoogleAuth,
  v2Play,
} from "../../schema";
import { oauthProvider } from "../../states";
import { readAccount } from "../lib/account";
import {
  collectAppleSecrets,
  mergeAccountAppleAuth,
  mergeAppAppleAuth,
  mergeAppleStore,
  resolveAppleAuth,
  sealAccountAppleAuth,
  sealAppAppleAuth,
  sealAppleStore,
} from "../lib/apple";
import { cloudflareConnectionKey, cloudflareFlowUrl } from "../lib/cloudflare";
import { appConvex, convexConnectionKey, convexFlowUrl, syncConvexEnvVars } from "../lib/convex";
import { defined, SCOPES, secretName, unsealOrThrow } from "../lib/crypto";
import { primaryVerifiedDomain } from "../lib/domains";
import { githubConnectionKey, githubFlowUrls, syncGithubSecrets, type SecretChange } from "../lib/github";
import { collectGoogleSecrets, resolveGoogleAuth, sealAndroidKeystore, sealGoogleAuth, sealPlayAccount } from "../lib/google";

const EXPIRED_MSG = "Invalid or expired connection link. Request a new link from Disposabl.";
const ACCOUNT_SLOTS = ["github", "convex", "cloudflare", "googleAuth", "play", "appleAuth", "apple"] as const;
const APP_SLOTS = ["appleAuth", "appleAuthDisabled", "googleAuth", "googleAuthDisabled", "androidKeystore"] as const;

type FlowCtx = JobCtx<DataModel> & InternalCtx;
type OAuthProvider = Infer<typeof oauthProvider>;
type AppContext = { app: Doc<"v2Apps">; account: Doc<"v2Connections"> | null; appConn: Doc<"v2AppConnections"> | null; secrets: Doc<"v2AppSecrets">[] };

async function getOwnedApp(ctx: QueryCtx, userId: Id<"users">, appId: Id<"v2Apps">): Promise<Doc<"v2Apps"> | null> {
  const app = await ctx.db.get("v2Apps", appId);
  return app?.userId === userId ? app : null;
}

export const disconnectSlot = v.union(
  v.literal("github"), v.literal("convex"), v.literal("cloudflare"), v.literal("appleAuth"), v.literal("googleAuth"),
  v.literal("apple"), v.literal("appleIosCert"), v.literal("appleMacosCert"), v.literal("play"),
);

export const certArg = v.object({ p12: v.string(), password: v.string() });
export const googleAuthArg = v.object({ clientId: v.optional(v.string()), clientSecret: v.optional(v.string()), clientSecretJson: v.optional(v.string()) });
export const accountAppleAuthArg = v.object({ teamId: v.optional(v.string()), keyId: v.optional(v.string()), privateKey: v.optional(v.string()), fileName: v.optional(v.string()) });
export const appAppleAuthArg = v.object({ servicesId: v.optional(v.string()), teamId: v.optional(v.string()), keyId: v.optional(v.string()), privateKey: v.optional(v.string()), fileName: v.optional(v.string()) });
export const appleStoreArg = v.object({ issuerId: v.optional(v.string()), keyId: v.optional(v.string()), apiKey: v.optional(v.string()), fileName: v.optional(v.string()), iosCert: v.optional(certArg), macosCert: v.optional(certArg) });
export const keystoreArg = v.object({ alias: v.string(), base64: v.string(), password: v.string() });

export const accountView = v.object({
  github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
  convex: v.union(v.object({ teamId: v.number(), teamSlug: v.string() }), v.null()),
  cloudflare: v.union(v.object({ accountId: v.string(), accountName: v.string() }), v.null()),
  appleAuth: v.union(v.object({ teamId: v.string(), keyId: v.string() }), v.null()),
  googleAuth: v.union(v.object({ clientId: v.string() }), v.null()),
  apple: v.union(v.object({ issuerId: v.string(), keyId: v.string(), iosCert: v.optional(v.object({ sha1: v.string(), expiresAt: v.number() })), macosCert: v.optional(v.object({ identity: v.string(), expiresAt: v.number() })) }), v.null()),
  play: v.union(v.object({ clientEmail: v.string() }), v.null()),
});

export const appView = v.object({
  appId: v.id("v2Apps"),
  callbacks: v.object({ appleDomain: v.string(), appleReturnUrl: v.string(), googleRedirectUri: v.string() }),
  appleAuth: v.object({ ready: v.boolean(), source: v.union(v.literal("app"), v.literal("account"), v.null()), servicesId: v.optional(v.string()) }),
  googleAuth: v.object({ ready: v.boolean(), source: v.union(v.literal("app"), v.literal("account"), v.null()), clientId: v.optional(v.string()) }),
  apple: v.object({ ready: v.boolean(), testflightReady: v.boolean(), notarizationReady: v.boolean() }),
  play: v.object({ ready: v.boolean(), keystoreAlias: v.optional(v.string()) }),
  secrets: v.array(v.object({ _id: v.id("v2AppSecrets"), name: v.string(), target: secretTarget })),
});

export const syncView = v.object({
  githubSynced: v.array(v.string()),
  convexSynced: v.array(v.string()),
  derivedSynced: v.array(v.string()),
  customSynced: v.array(v.string()),
});

const applePatchArg = v.object({ issuerId: v.optional(v.string()), keyId: v.optional(v.string()), apiKey: v.optional(v.string()), iosCert: v.optional(v2AppleIosCert), macosCert: v.optional(v2AppleMacosCert) });
const appleAuthPatchArg = v.object({ teamId: v.optional(v.string()), keyId: v.optional(v.string()), privateKey: v.optional(v.string()) });
const appAppleAuthPatchArg = v.object({ servicesId: v.optional(v.string()), teamId: v.optional(v.string()), keyId: v.optional(v.string()), privateKey: v.optional(v.string()) });

const nullable = async <T, R>(val: T | null | undefined, fn: (v: T) => R | Promise<R>) =>
  val === undefined ? undefined : val === null ? null : fn(val);

function slotPatch<K extends string>(updates: Partial<Record<K, unknown>>, keys: readonly K[]) {
  const patch: Record<string, unknown> = {};
  for (const k of keys) if (updates[k] !== undefined) patch[k] = updates[k] === null ? undefined : updates[k];
  return patch;
}

export function presentAccount(s: Doc<"v2Connections"> | null): Infer<typeof accountView> {
  const { github, convex, cloudflare, appleAuth, googleAuth, apple, play } = s ?? {};
  return {
    github: github ? { owner: github.owner, login: github.member.login } : null,
    convex: convex ? { teamId: convex.teamId, teamSlug: convex.teamSlug } : null,
    cloudflare: cloudflare ? { accountId: cloudflare.accountId, accountName: cloudflare.accountName } : null,
    appleAuth: appleAuth ? { teamId: appleAuth.teamId, keyId: appleAuth.keyId } : null,
    googleAuth: googleAuth ? { clientId: googleAuth.clientId } : null,
    apple: apple
      ? (defined({
          issuerId: apple.issuerId,
          keyId: apple.keyId,
          iosCert: apple.iosCert && { sha1: apple.iosCert.sha1, expiresAt: apple.iosCert.expiresAt },
          macosCert: apple.macosCert && { identity: apple.macosCert.identity, expiresAt: apple.macosCert.expiresAt },
        }) as NonNullable<Infer<typeof accountView>["apple"]>)
      : null,
    play: play ? { clientEmail: play.clientEmail } : null,
  };
}

async function supersedeFlows(ctx: FlowCtx, userId: Id<"users">, provider: OAuthProvider) {
  for (const kind of ["pending", "claimed"] as const) {
    const active = await ctx.db
      .query("v2ConnectionFlows")
      .withIndex("by_userId_and_provider_and_state", (q) => q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind))
      .collect();
    for (const flow of active) await v2ConnectionFlow.trySend(ctx, flow._id, { type: "SUPERSEDE" });
  }
}

async function findPendingFlow(ctx: QueryCtx, stateHash: string, provider: OAuthProvider) {
  const flow = await ctx.db.query("v2ConnectionFlows").withIndex("by_stateHash", (q) => q.eq("state.stateHash", stateHash)).unique();
  return flow && flow.provider === provider && flow.state.kind === "pending" ? flow : null;
}

function safeSyncError(target: "GitHub" | "Convex", err: unknown): string {
  if (err instanceof ConvexError && typeof err.data === "string") return `${target} sync failed: ${err.data}`;
  console.error(`[v2/connections] ${target} sync failed:`, err);
  return `${target} sync failed. Please try again.`;
}

async function pushIndependent(
  ctx: ActionCtx,
  userId: Id<"users">,
  appCtx: AppContext,
  ghChanges: SecretChange[],
  cxChanges: SecretChange[],
) {
  const [ghRes, cxRes] = await Promise.allSettled([
    syncGithubSecrets(ctx, appCtx.app, appCtx.account, ghChanges),
    syncConvexEnvVars(userId, appCtx.app, appCtx.account, appCtx.secrets, cxChanges),
  ]);
  const errors: string[] = [];
  if (ghRes.status === "rejected") errors.push(safeSyncError("GitHub", ghRes.reason));
  if (cxRes.status === "rejected") errors.push(safeSyncError("Convex", cxRes.reason));
  if (errors.length) {
    const succeeded = [
      ...(ghRes.status === "fulfilled" && ghRes.value.length ? [`GitHub (${ghRes.value.length})`] : []),
      ...(cxRes.status === "fulfilled" && cxRes.value.length ? [`Convex (${cxRes.value.length})`] : []),
    ];
    const message = succeeded.length ? `${errors.join(" ")} (Succeeded: ${succeeded.join(", ")}.)` : errors.join(" ");
    const isTransient =
      (ghRes.status === "rejected" && ghRes.reason instanceof HttpError) ||
      (cxRes.status === "rejected" && cxRes.reason instanceof HttpError);
    if (isTransient) throw new HttpError(message, 502);
    throw new ConvexError(message);
  }
  return {
    githubSynced: ghRes.status === "fulfilled" ? ghRes.value : [],
    convexSynced: cxRes.status === "fulfilled" ? cxRes.value : [],
  };
}

export async function runAppSync(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  opts?: { includeIap?: boolean; clearUnconfiguredAuth?: boolean; clearRemovedKeystore?: boolean },
): Promise<Infer<typeof syncView>> {
  const appCtx: AppContext | null = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId });
  ensure(appCtx, "App not found.", 404);
  const { app, account, appConn, secrets } = appCtx;
  const iap = Boolean(opts?.includeIap) || app.features.includes("payments");

  const [appleSecrets, googleSecrets] = await Promise.all([
    collectAppleSecrets(userId, app, account, appConn, { iap, clearUnconfiguredAuth: Boolean(opts?.clearUnconfiguredAuth) }),
    collectGoogleSecrets(userId, app, account, appConn, { iap, clearUnconfiguredAuth: Boolean(opts?.clearUnconfiguredAuth), clearRemovedKeystore: Boolean(opts?.clearRemovedKeystore) }),
  ]);

  const gh = new Map<string, string | null>();
  const cx = new Map<string, string | null>();
  const derived = new Set<string>();
  const custom = new Set<string>();

  for (const [k, val] of [...appleSecrets.gh, ...googleSecrets.gh]) { gh.set(k, val); derived.add(k); }
  for (const [k, val] of [...appleSecrets.cx, ...googleSecrets.cx]) { cx.set(k, val); derived.add(k); }
  for (const row of secrets) {
    const plain = await unsealOrThrow(userId, SCOPES.appSecret(appId, row.name), row.value, `custom app secret ${row.name}`);
    if (row.target !== "convex") gh.set(row.name, plain);
    if (row.target !== "github") cx.set(row.name, plain);
    custom.add(row.name);
    derived.delete(row.name);
  }

  const ghChanges: SecretChange[] = Array.from(gh, ([name, value]) => ({ name, value }));
  const cxChanges: SecretChange[] = Array.from(cx, ([name, value]) => ({ name, value }));
  const { githubSynced, convexSynced } = await pushIndependent(ctx, userId, appCtx, ghChanges, cxChanges);
  const synced = new Set([...githubSynced, ...convexSynced]);
  return {
    githubSynced,
    convexSynced,
    derivedSynced: Array.from(derived).filter((n) => synced.has(n)).sort(),
    customSynced: Array.from(custom).filter((n) => synced.has(n)).sort(),
  };
}

// --- Internal DB Primitives ---

export const getAccountRow = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(schema.doc("v2Connections"), v.null()),
  handler: (ctx, { userId }) => readAccount(ctx, userId),
});

export const getAppContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.union(
    v.object({
      app: schema.doc("v2Apps"),
      account: v.union(schema.doc("v2Connections"), v.null()),
      appConn: v.union(schema.doc("v2AppConnections"), v.null()),
      secrets: v.array(schema.doc("v2AppSecrets")),
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [account, appConn, secrets] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    ]);
    return { app, account, appConn, secrets };
  },
});

export const patchAccount = internalMutation({
  args: {
    userId: v.id("users"),
    github: v.optional(v.union(v2Github, v.null())),
    convex: v.optional(v.union(v2Convex, v.null())),
    cloudflare: v.optional(v.union(v2Cloudflare, v.null())),
    appleAuth: v.optional(v.union(appleAuthPatchArg, v.null())),
    googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    apple: v.optional(v.union(applePatchArg, v.null())),
    play: v.optional(v.union(v2Play, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, apple, appleAuth, ...rest }) => {
    const existing = await readAccount(ctx, userId);
    const patch = slotPatch({
      ...rest,
      ...(appleAuth !== undefined ? { appleAuth: appleAuth === null ? null : mergeAccountAppleAuth(existing?.appleAuth, appleAuth) } : {}),
      ...(apple !== undefined ? { apple: apple === null ? null : mergeAppleStore(existing?.apple, apple) } : {}),
    }, ACCOUNT_SLOTS);
    if (!Object.keys(patch).length) return null;
    if (existing) await ctx.db.patch("v2Connections", existing._id, patch);
    else if (Object.values(patch).some((val) => val !== undefined)) await ctx.db.insert("v2Connections", { userId, ...patch });
    if ("apple" in patch) {
      await ctx.runMutation(internal.v2.appPublishing.internal.reconcileForUser, { userId, store: "apple" });
    }
    if ("play" in patch) {
      await ctx.runMutation(internal.v2.appPublishing.internal.reconcileForUser, { userId, store: "play" });
    }
    return null;
  },
});

export const patchApp = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    appleAuth: v.optional(v.union(appAppleAuthPatchArg, v.null())),
    appleAuthDisabled: v.optional(v.union(v.boolean(), v.null())),
    googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    googleAuthDisabled: v.optional(v.union(v.boolean(), v.null())),
    androidKeystore: v.optional(v.union(v2AndroidKeystore, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, appleAuth, ...rest }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique();
    const patch = slotPatch({
      ...rest,
      ...(appleAuth !== undefined ? { appleAuth: appleAuth === null ? null : mergeAppAppleAuth(existing?.appleAuth, appleAuth) } : {}),
    }, APP_SLOTS);
    if (!Object.keys(patch).length) return null;
    if (existing) {
      if (APP_SLOTS.every((k) => (k in patch ? patch[k] : existing[k]) === undefined)) await ctx.db.delete("v2AppConnections", existing._id);
      else await ctx.db.patch("v2AppConnections", existing._id, patch);
    } else if (Object.values(patch).some((val) => val !== undefined)) {
      await ctx.db.insert("v2AppConnections", { appId, ...patch });
    }
    if (rest.androidKeystore === null) {
      await ctx.runMutation(internal.v2.appPublishing.internal.reconcileForApp, { userId, appId, store: "play" });
    }
    return null;
  },
});

export const updateGithubTokens = internalMutation({
  args: { userId: v.id("users"), installationId: v.string(), userToken: v.string(), refreshToken: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, installationId, userToken, refreshToken }) => {
    const saved = await readAccount(ctx, userId);
    if (saved?.github?.installationId === installationId) {
      await ctx.db.patch("v2Connections", saved._id, {
        github: { ...saved.github, userToken, ...(refreshToken !== undefined ? { refreshToken } : {}) },
      });
    }
    return null;
  },
});

export const updateCloudflareTokens = internalMutation({
  args: {
    userId: v.id("users"),
    accountId: v.string(),
    expectedAccessToken: v.string(),
    accessToken: v.string(),
    refreshToken: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
  },
  returns: v.boolean(),
  handler: async (
    ctx,
    { userId, accountId, expectedAccessToken, accessToken, refreshToken, expiresAt },
  ) => {
    const saved = await readAccount(ctx, userId);
    if (
      saved?.cloudflare?.accountId === accountId &&
      saved.cloudflare.accessToken === expectedAccessToken
    ) {
      await ctx.db.patch("v2Connections", saved._id, {
        cloudflare: {
          ...saved.cloudflare,
          accessToken,
          ...(refreshToken !== undefined ? { refreshToken } : {}),
          ...(expiresAt !== undefined ? { expiresAt } : {}),
        },
      });
      return true;
    }
    return false;
  },
});

export const writeAppSecrets = internalMutation({
  args: { userId: v.id("users"), appId: v.id("v2Apps"), rows: v.array(v.object({ name: v.string(), value: v.union(v.string(), v.null()), target: v.optional(secretTarget) })) },
  returns: v.null(),
  handler: async (ctx, { userId, appId, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    for (const row of rows) {
      const existing = await ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name)).unique();
      if (row.value === null) { if (existing) await ctx.db.delete("v2AppSecrets", existing._id); continue; }
      const target = row.target ?? "both";
      if (existing) await ctx.db.patch("v2AppSecrets", existing._id, { value: row.value, target });
      else await ctx.db.insert("v2AppSecrets", { appId, name: row.name, value: row.value, target });
    }
    return null;
  },
});

// --- OAuth Connection Flows ---

export const checkPendingFlow = internalQuery({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.union(v.number(), v.null()),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await findPendingFlow(ctx, stateHash, provider);
    return flow?.state.kind === "pending" ? flow.state.expiresAt : null;
  },
});

export const createFlow = internalMutation({
  args: { userId: v.id("users"), provider: oauthProvider, stateHash: v.string(), expected: v.optional(v.string()) },
  returns: v.id("v2ConnectionFlows"),
  handler: async (ctx, { userId, provider, stateHash, expected }) => {
    const account = await readAccount(ctx, userId);
    const current =
      provider === "github"
        ? githubConnectionKey(account?.github)
        : provider === "convex"
          ? convexConnectionKey(account?.convex)
          : cloudflareConnectionKey(account?.cloudflare);
    ensure(current === expected, "Connections changed. Retry connection.");
    await supersedeFlows(ctx, userId, provider);
    return (await v2ConnectionFlow.create(ctx, { userId, provider }, { type: "START", stateHash })).id;
  },
});

export const claimFlow = internalMutation({
  args: { stateHash: v.string(), provider: oauthProvider },
  returns: v.object({ flowId: v.id("v2ConnectionFlows"), userId: v.id("users") }),
  handler: async (ctx, { stateHash, provider }) => {
    const flow = await findPendingFlow(ctx, stateHash, provider);
    ensure(flow && (await ctx.db.get("users", flow.userId)), EXPIRED_MSG);
    ensure((await v2ConnectionFlow.trySend(ctx, flow._id, { type: "CLAIM" })).status === "done", EXPIRED_MSG);
    return { flowId: flow._id, userId: flow.userId };
  },
});

export const saveFlow = internalMutation({
  args: {
    flowId: v.id("v2ConnectionFlows"),
    connection: v.union(
      v.object({ github: v2Github }),
      v.object({ convex: v2Convex }),
      v.object({ cloudflare: v2Cloudflare }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { flowId, connection }) => {
    const flow = await ctx.db.get("v2ConnectionFlows", flowId);
    const provider: OAuthProvider =
      "github" in connection ? "github" : "convex" in connection ? "convex" : "cloudflare";
    ensure(flow && flow.provider === provider && flow.state.kind === "claimed" && (await ctx.db.get("users", flow.userId)), EXPIRED_MSG);
    ensure((await v2ConnectionFlow.trySend(ctx, flowId, { type: "COMPLETE", connection })).status === "done", EXPIRED_MSG);
    return null;
  },
});

// --- Platform-Exposed Operations (platforms: true) ---

export const get = platform.internalQuery({
  platforms: true,
  description: "View your account-level GitHub, Convex, Cloudflare, Apple, Google, and Play connections.",
  args: { userId: v.id("users") },
  returns: accountView,
  handler: async (ctx, { userId }) => presentAccount(await readAccount(ctx, userId)),
});

export const getApp = platform.internalQuery({
  platforms: true,
  description: "View an app's Sign in with Apple, Sign in with Google, store readiness, OAuth callbacks, and custom secrets.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [account, appConn, secrets, domains] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("v2Domains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect(),
    ]);
    const verifiedDomain = primaryVerifiedDomain(domains);
    const origin = verifiedDomain
      ? `https://${verifiedDomain.hostname}`
      : (convexSiteOrigin(appConvex(app)?.siteUrl) ?? appOrigin(app.state.slug));
    const appleAuth = resolveAppleAuth(app, account, appConn);
    const googleAuth = resolveGoogleAuth(app, account, appConn);
    return {
      appId,
      callbacks: { appleDomain: new URL(origin).hostname, appleReturnUrl: `${origin}/oauth/apple/callback`, googleRedirectUri: `${origin}/oauth/google/callback` },
      appleAuth: { ready: appleAuth.ready, source: appleAuth.source, ...(appleAuth.servicesId ? { servicesId: appleAuth.servicesId } : {}) },
      googleAuth: { ready: googleAuth.ready, source: googleAuth.source, ...(googleAuth.clientId ? { clientId: googleAuth.clientId } : {}) },
      apple: { ready: Boolean(account?.apple), testflightReady: Boolean(account?.apple?.iosCert), notarizationReady: Boolean(account?.apple?.macosCert) },
      play: { ready: Boolean(account?.play), ...(appConn?.androidKeystore ? { keystoreAlias: appConn.androidKeystore.alias } : {}) },
      secrets: secrets.map(({ _id, name, target }) => ({ _id, name, target })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  },
});

export const startFlow = platform.internalAction({
  platforms: true,
  description: "Start a private GitHub, Convex, or Cloudflare OAuth connection flow and return its authorization link.",
  args: { userId: v.id("users"), provider: oauthProvider },
  returns: v.object({ url: v.string(), fallbackUrl: v.optional(v.string()) }),
  handler: async (ctx, { userId, provider }) => {
    const account = await ctx.runQuery(internal.v2.connections.internal.getAccountRow, { userId });
    const expected =
      provider === "github"
        ? githubConnectionKey(account?.github)
        : provider === "convex"
          ? convexConnectionKey(account?.convex)
          : cloudflareConnectionKey(account?.cloudflare);
    const state = crypto.randomUUID();
    await ctx.runMutation(internal.v2.connections.internal.createFlow, { userId, provider, stateHash: await hashState(state), expected });
    return provider === "convex"
      ? convexFlowUrl(state)
      : provider === "cloudflare"
        ? cloudflareFlowUrl(state)
        : githubFlowUrls(state);
  },
});

export const save = platform.internalAction({
  platforms: true,
  description: "Save or update account-level Apple Sign-In, Google Sign-In, App Store Connect / macOS notarization certs, or Google Play credentials.",
  args: {
    userId: v.id("users"),
    appleAuth: v.optional(accountAppleAuthArg),
    googleAuth: v.optional(googleAuthArg),
    apple: v.optional(appleStoreArg),
    play: v.optional(v.object({ serviceAccount: v.string() })),
  },
  returns: accountView,
  handler: async (ctx, { userId, appleAuth, googleAuth, apple, play }): Promise<Infer<typeof accountView>> => {
    const patch = defined({
      appleAuth: appleAuth ? await sealAccountAppleAuth(userId, appleAuth) : undefined,
      googleAuth: googleAuth ? await sealGoogleAuth(userId, SCOPES.googleAuth, googleAuth) : undefined,
      apple: apple ? await sealAppleStore(ctx, userId, apple) : undefined,
      play: play ? await sealPlayAccount(userId, play.serviceAccount) : undefined,
    });
    if (Object.keys(patch).length) await ctx.runMutation(internal.v2.connections.internal.patchAccount, { userId, ...patch });
    return presentAccount(await ctx.runQuery(internal.v2.connections.internal.getAccountRow, { userId }));
  },
});

export const disconnect = platform.internalMutation({
  platforms: true,
  description: "Disconnect an account-level connection or Apple signing certificate.",
  args: { userId: v.id("users"), slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { userId, slot }) => {
    const saved = await readAccount(ctx, userId);
    if (slot === "github" || slot === "convex" || slot === "cloudflare") await supersedeFlows(ctx, userId, slot);
    if (!saved) return null;
    const certKey = slot === "appleIosCert" ? "iosCert" : slot === "appleMacosCert" ? "macosCert" : null;
    if (certKey) {
      if (saved.apple?.[certKey]) await ctx.db.patch("v2Connections", saved._id, { apple: { ...saved.apple, [certKey]: undefined } });
    } else {
      await ctx.db.patch("v2Connections", saved._id, { [slot]: undefined });
    }
    if (slot === "apple" || slot === "appleIosCert") {
      await ctx.runMutation(internal.v2.appPublishing.internal.reconcileForUser, { userId, store: "apple" });
    } else if (slot === "play") {
      await ctx.runMutation(internal.v2.appPublishing.internal.reconcileForUser, { userId, store: "play" });
    }
    return null;
  },
});

export const setApp = platform.internalAction({
  platforms: true,
  description: "Configure or clear per-app Sign in with Apple, Sign in with Google, or Android upload keystore, and optionally sync to GitHub and Convex.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    appleAuth: v.optional(v.union(appAppleAuthArg, v.null())),
    appleAuthDisabled: v.optional(v.boolean()),
    googleAuth: v.optional(v.union(googleAuthArg, v.null())),
    googleAuthDisabled: v.optional(v.boolean()),
    androidKeystore: v.optional(v.union(keystoreArg, v.null())),
    sync: v.optional(v.boolean()),
  },
  returns: v.object({ appId: v.id("v2Apps"), synced: v.optional(syncView) }),
  handler: async (ctx, { userId, appId, appleAuth, appleAuthDisabled, googleAuth, googleAuthDisabled, androidKeystore, sync }): Promise<{ appId: Id<"v2Apps">; synced?: Infer<typeof syncView> }> => {
    ensure(await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId }), "App not found.", 404);
    const [aAuth, gAuth, ks] = await Promise.all([
      nullable(appleAuth, (input) => sealAppAppleAuth(userId, appId, input)),
      nullable(googleAuth, (input) => sealGoogleAuth(userId, SCOPES.appGoogleAuth(appId), input)),
      nullable(androidKeystore, (input) => sealAndroidKeystore(userId, appId, input)),
    ]);
    const aDisabled =
      appleAuthDisabled !== undefined ? (appleAuthDisabled ? true : null) : aAuth !== undefined ? null : undefined;
    const gDisabled =
      googleAuthDisabled !== undefined ? (googleAuthDisabled ? true : null) : gAuth ? null : undefined;
    await ctx.runMutation(internal.v2.connections.internal.patchApp, {
      userId,
      appId,
      ...defined({
        appleAuth: aAuth,
        appleAuthDisabled: aDisabled,
        googleAuth: gAuth,
        googleAuthDisabled: gDisabled,
        androidKeystore: ks,
      }),
    });
    return sync
      ? {
          appId,
          synced: await runAppSync(ctx, userId, appId, {
            clearUnconfiguredAuth:
              aAuth === null || appleAuthDisabled === true || gAuth === null || googleAuthDisabled === true,
            clearRemovedKeystore: ks === null,
          }),
        }
      : { appId };
  },
});

export const setSecret = platform.internalAction({
  platforms: true,
  description: "Store a custom app secret and optionally sync it to GitHub Actions and/or Convex.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), name: v.string(), value: v.string(), target: secretTarget, sync: v.optional(v.boolean()) },
  returns: v.object({ name: v.string(), target: secretTarget, syncedGithub: v.boolean(), syncedConvex: v.boolean() }),
  handler: async (ctx, { userId, appId, name: rawName, value, target, sync }): Promise<{ name: string; target: Infer<typeof secretTarget>; syncedGithub: boolean; syncedConvex: boolean }> => {
    const name = secretName(rawName);
    await ctx.runMutation(internal.v2.connections.internal.writeAppSecrets, {
      userId,
      appId,
      rows: [{ name, value: await sealSecret(userId, SCOPES.appSecret(appId, name), value), target }],
    });
    if (!(sync ?? true)) return { name, target, syncedGithub: false, syncedConvex: false };
    const appCtx: AppContext | null = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId });
    ensure(appCtx, "App not found.", 404);
    const { githubSynced, convexSynced } = await pushIndependent(
      ctx,
      userId,
      appCtx,
      target !== "convex" ? [{ name, value }] : [],
      target !== "github" ? [{ name, value }] : [],
    );
    return { name, target, syncedGithub: githubSynced.includes(name), syncedConvex: convexSynced.includes(name) };
  },
});

export const removeSecret = platform.internalAction({
  platforms: true,
  description: "Delete a custom app secret locally and optionally remove it from GitHub Actions and Convex.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), name: v.string(), syncRemote: v.optional(v.boolean()) },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, { userId, appId, name: rawName, syncRemote }): Promise<{ removed: boolean }> => {
    const name = secretName(rawName);
    const appCtx: AppContext | null = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId });
    ensure(appCtx, "App not found.", 404);
    const existing = appCtx.secrets.find((s) => s.name === name);
    if (!existing) return { removed: false };
    if (syncRemote) {
      await syncGithubSecrets(ctx, appCtx.app, appCtx.account, existing.target !== "convex" ? [{ name, value: null }] : []);
      await syncConvexEnvVars(userId, appCtx.app, appCtx.account, appCtx.secrets, existing.target !== "github" && name !== "CONVEX_DEPLOY_KEY" ? [{ name, value: null }] : []);
    }
    await ctx.runMutation(internal.v2.connections.internal.writeAppSecrets, { userId, appId, rows: [{ name, value: null }] });
    return { removed: true };
  },
});

export const syncApp = platform.internalAction({
  platforms: true,
  description: "Sync an app's store signing certs, notarization, Sign in with Apple/Google, IAP credentials, and custom secrets to GitHub Actions and Convex.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), includeIap: v.optional(v.boolean()) },
  returns: syncView,
  handler: (ctx, { userId, appId, includeIap }) => runAppSync(ctx, userId, appId, { includeIap }),
});

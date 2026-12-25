import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { action, query, type ActionCtx, type QueryCtx } from "../../_generated/server";
import { getOwnedApp } from "../../apps/internal";
import { mutation, platform } from "../../functions";
import { convexConnectionUrl, updateConvexDeploymentEnvVars } from "../../lib/convex";
import { appOrigin, convexSiteOrigin, ensure, hashState, sealSecret } from "../../lib/core";
import { githubAuthorizationUrl, githubInstallationUrl } from "../../lib/github";
import { secretTarget } from "../../schema";
import { oauthProvider } from "../../states";
import {
  extractAppleKeyIdFromFilename,
  normalizePemPrivateKey,
  normalizeServicesId,
  parseGoogleClientSecretJson,
  parseGooglePlayServiceAccount,
  V2_SCOPES,
  v2ConnectionKey,
  validateAppleAuthKeyId,
  validateAppleTeamId,
  validateAscIssuerId,
  validateAscKeyId,
  validateP12Input,
  validateSecretName,
  validateSha1,
} from "./helpers";
import { getV2AppConnection, getV2Connections } from "./internal";
import {
  pushTargetSecrets,
  resolveV2ConvexDeployKey,
  resolveV2GithubClient,
  syncAppImpl,
  targetsConvex,
  targetsGithub,
  type SecretTarget,
  type SyncAppResult,
} from "./sync";

// --- Safe Metadata Validators (never expose sealed or plaintext secrets) ---

export const presentedAccountConnections = v.object({
  github: v.union(v.object({ owner: v.string(), login: v.string() }), v.null()),
  convex: v.union(v.object({ teamId: v.number(), teamSlug: v.string() }), v.null()),
  appleAuth: v.union(
    v.object({
      teamId: v.string(),
      keyId: v.string(),
      defaultServicesId: v.optional(v.string()),
    }),
    v.null(),
  ),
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

export const presentedAppSecret = v.object({
  _id: v.id("v2AppSecrets"),
  name: v.string(),
  target: secretTarget,
});

export const presentedAppConnections = v.object({
  appId: v.id("apps"),
  callbacks: v.object({
    appleDomain: v.string(),
    appleReturnUrl: v.string(),
    googleRedirectUri: v.string(),
  }),
  appleAuth: v.object({
    ready: v.boolean(),
    servicesId: v.optional(v.string()),
    usesAccountDefault: v.boolean(),
  }),
  googleAuth: v.object({
    ready: v.boolean(),
    source: v.union(v.literal("app"), v.literal("account"), v.null()),
    clientId: v.optional(v.string()),
  }),
  apple: v.object({
    ready: v.boolean(),
    testflightReady: v.boolean(),
    notarizationReady: v.boolean(),
  }),
  play: v.object({
    ready: v.boolean(),
    keystoreAlias: v.optional(v.string()),
  }),
  secrets: v.array(presentedAppSecret),
});

const saveAppleAuthArgs = {
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
  defaultServicesId: v.optional(v.string()),
};

const saveAppleAuthResult = v.object({
  teamId: v.string(),
  keyId: v.string(),
  defaultServicesId: v.optional(v.string()),
});

const saveGoogleAuthArgs = {
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  clientSecretJson: v.optional(v.string()),
};

const saveGoogleAuthResult = v.object({
  clientId: v.string(),
});

const iosCertInput = v.object({
  p12: v.string(),
  password: v.string(),
  sha1: v.optional(v.string()),
  expiresAt: v.optional(v.number()),
});

const macosCertInput = v.object({
  p12: v.string(),
  password: v.string(),
  identity: v.optional(v.string()),
  expiresAt: v.optional(v.number()),
});

const saveAppleArgs = {
  issuerId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  apiKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
  iosCert: v.optional(iosCertInput),
  macosCert: v.optional(macosCertInput),
};

const saveAppleResult = v.object({
  issuerId: v.string(),
  keyId: v.string(),
  iosCert: v.optional(v.object({ sha1: v.string(), expiresAt: v.number() })),
  macosCert: v.optional(v.object({ identity: v.string(), expiresAt: v.number() })),
});

const savePlayArgs = {
  serviceAccount: v.string(),
};

const savePlayResult = v.object({
  clientEmail: v.string(),
});

const disconnectSlot = v.union(
  v.literal("github"),
  v.literal("convex"),
  v.literal("appleAuth"),
  v.literal("googleAuth"),
  v.literal("apple"),
  v.literal("appleIosCert"),
  v.literal("appleMacosCert"),
  v.literal("play"),
);

const setAppArgs = {
  appId: v.id("apps"),
  appleServicesId: v.optional(v.union(v.string(), v.null())),
  googleAuth: v.optional(
    v.union(
      v.object({
        clientId: v.optional(v.string()),
        clientSecret: v.optional(v.string()),
        clientSecretJson: v.optional(v.string()),
      }),
      v.null(),
    ),
  ),
  androidKeystore: v.optional(
    v.union(
      v.object({
        alias: v.string(),
        base64: v.string(),
        password: v.string(),
      }),
      v.null(),
    ),
  ),
  sync: v.optional(v.boolean()),
};

const syncResultValidator = v.object({
  githubSynced: v.array(v.string()),
  convexSynced: v.array(v.string()),
  derivedSynced: v.array(v.string()),
  customSynced: v.array(v.string()),
});

const setAppResult = v.object({
  appId: v.id("apps"),
  synced: v.optional(syncResultValidator),
});

const setSecretArgs = {
  appId: v.id("apps"),
  name: v.string(),
  value: v.string(),
  target: secretTarget,
  sync: v.optional(v.boolean()),
};

const setSecretResult = v.object({
  name: v.string(),
  target: secretTarget,
  syncedGithub: v.boolean(),
  syncedConvex: v.boolean(),
});

const removeSecretArgs = {
  appId: v.id("apps"),
  name: v.string(),
  syncRemote: v.optional(v.boolean()),
};

// --- Readers ---

function presentAccount(saved: Doc<"v2Connections"> | null) {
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
          ...(saved.apple.iosCert
            ? { iosCert: { sha1: saved.apple.iosCert.sha1, expiresAt: saved.apple.iosCert.expiresAt } }
            : {}),
          ...(saved.apple.macosCert
            ? {
                macosCert: {
                  identity: saved.apple.macosCert.identity,
                  expiresAt: saved.apple.macosCert.expiresAt,
                },
              }
            : {}),
        }
      : null,
    play: saved?.play ? { clientEmail: saved.play.clientEmail } : null,
  };
}

async function readAppView(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;

  const [account, appConn, domains, secretRows] = await Promise.all([
    getV2Connections(ctx, userId),
    getV2AppConnection(ctx, userId, appId),
    ctx.db
      .query("appDomains")
      .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId))
      .collect(),
    ctx.db
      .query("v2AppSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
      .collect(),
  ]);

  const activeConvexDomain =
    domains.find((d) => d.state.kind === "active" && d.routingMode === "convex" && d.isPrimary) ??
    domains.find((d) => d.state.kind === "active" && d.routingMode === "convex");
  const oauthOrigin = activeConvexDomain
    ? `https://${activeConvexDomain.hostname}`
    : (convexSiteOrigin(app.convexSiteUrl) ?? appOrigin(app.slug));
  const appleDomain = new URL(oauthOrigin).hostname;

  const explicitServicesId = appConn?.appleServicesId?.trim() || undefined;
  const resolvedServicesId = explicitServicesId ?? account?.appleAuth?.defaultServicesId;
  const googleSource: "app" | "account" | null = appConn?.googleAuth
    ? "app"
    : account?.googleAuth
      ? "account"
      : null;
  const googleClientId =
    googleSource === "app"
      ? appConn?.googleAuth?.clientId
      : googleSource === "account"
        ? account?.googleAuth?.clientId
        : undefined;

  return {
    appId,
    callbacks: {
      appleDomain,
      appleReturnUrl: `${oauthOrigin}/oauth/apple/callback`,
      googleRedirectUri: `${oauthOrigin}/oauth/google/callback`,
    },
    appleAuth: {
      ready: Boolean(account?.appleAuth && resolvedServicesId),
      ...(resolvedServicesId ? { servicesId: resolvedServicesId } : {}),
      usesAccountDefault: !explicitServicesId && Boolean(account?.appleAuth?.defaultServicesId),
    },
    googleAuth: {
      ready: googleSource !== null,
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
    secrets: secretRows
      .map(({ _id, name, target }) => ({ _id, name, target }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

// --- Queries ---

export const get = query({
  args: {},
  returns: presentedAccountConnections,
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return presentAccount(null);
    return presentAccount(await getV2Connections(ctx, userId));
  },
});

export const getForUser = platform.internalQuery({
  platforms: true,
  description: "View account-wide v2 connections (GitHub, Convex, Apple/Google Sign-In, App Store/macOS, and Google Play metadata; no secrets).",
  args: { userId: v.id("users") },
  returns: presentedAccountConnections,
  handler: async (ctx, { userId }) => presentAccount(await getV2Connections(ctx, userId)),
});

export const getApp = query({
  args: { appId: v.id("apps") },
  returns: v.union(presentedAppConnections, v.null()),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? readAppView(ctx, userId, appId) : null;
  },
});

export const getAppForUser = platform.internalQuery({
  platforms: true,
  description: "View effective v2 app-level connections, OAuth callback URLs, inherited defaults, Android keystore status, and custom secrets metadata.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(presentedAppConnections, v.null()),
  handler: (ctx, { userId, appId }) => readAppView(ctx, userId, appId),
});

// --- Account Connection Actions & Mutations ---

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

type SaveAppleAuthResult = {
  teamId: string;
  keyId: string;
  defaultServicesId?: string;
};

type SaveAppleResult = {
  issuerId: string;
  keyId: string;
  iosCert?: { sha1: string; expiresAt: number };
  macosCert?: { identity: string; expiresAt: number };
};

async function saveAppleAuthImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: {
    teamId?: string;
    keyId?: string;
    privateKey?: string;
    fileName?: string;
    defaultServicesId?: string;
  },
): Promise<SaveAppleAuthResult> {
  const existing: Doc<"v2Connections"> | null = await ctx.runQuery(
    internal.v2.connections.internal.getAccount,
    { userId },
  );
  const prev = existing?.appleAuth;

  const teamId = validateAppleTeamId(input.teamId ?? prev?.teamId ?? "");
  const keyId = validateAppleAuthKeyId(
    input.keyId ?? extractAppleKeyIdFromFilename(input.fileName) ?? prev?.keyId ?? "",
  );

  let privateKey: string;
  if (input.privateKey?.trim()) {
    const pem = normalizePemPrivateKey(input.privateKey, "Apple Sign-In");
    privateKey = await sealSecret(userId, V2_SCOPES.appleAuth, pem);
  } else if (prev && prev.keyId === keyId) {
    privateKey = prev.privateKey;
  } else {
    throw new ConvexError("Provide the Sign in with Apple .p8 private key.");
  }

  const defaultServicesId =
    input.defaultServicesId !== undefined ? normalizeServicesId(input.defaultServicesId) : prev?.defaultServicesId;

  await ctx.runMutation(internal.v2.connections.internal.patchAccount, {
    userId,
    appleAuth: {
      teamId,
      keyId,
      ...(defaultServicesId ? { defaultServicesId } : {}),
      privateKey,
    },
  });

  return {
    teamId,
    keyId,
    ...(defaultServicesId ? { defaultServicesId } : {}),
  };
}

export const saveAppleAuth = action({
  args: saveAppleAuthArgs,
  returns: saveAppleAuthResult,
  handler: async (ctx, input) => saveAppleAuthImpl(ctx, await requireUserId(ctx), input),
});

export const saveAppleAuthForUser = platform.internalAction({
  platforms: true,
  description: "Save account-wide Sign in with Apple credentials (Team ID, Key ID, .p8 key, optional default Services ID).",
  args: { userId: v.id("users"), ...saveAppleAuthArgs },
  returns: saveAppleAuthResult,
  handler: (ctx, { userId, ...input }) => saveAppleAuthImpl(ctx, userId, input),
});

async function saveGoogleAuthImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: { clientId?: string; clientSecret?: string; clientSecretJson?: string },
) {
  let clientId = input.clientId?.trim() ?? "";
  let clientSecret = input.clientSecret?.trim() ?? "";
  if (input.clientSecretJson?.trim()) {
    const parsed = parseGoogleClientSecretJson(input.clientSecretJson);
    clientId = clientId || parsed.clientId;
    clientSecret = clientSecret || parsed.clientSecret;
  }
  ensure(clientId.length >= 8, "Google OAuth Client ID is required.", 400);
  ensure(clientSecret.length >= 8, "Google OAuth Client Secret is required.", 400);

  const sealed = await sealSecret(userId, V2_SCOPES.googleAuth, clientSecret);
  await ctx.runMutation(internal.v2.connections.internal.patchAccount, {
    userId,
    googleAuth: { clientId, clientSecret: sealed },
  });
  return { clientId };
}

export const saveGoogleAuth = action({
  args: saveGoogleAuthArgs,
  returns: saveGoogleAuthResult,
  handler: async (ctx, input) => saveGoogleAuthImpl(ctx, await requireUserId(ctx), input),
});

export const saveGoogleAuthForUser = platform.internalAction({
  platforms: true,
  description: "Save account-wide Sign in with Google OAuth credentials (from client_secret.json or Client ID + Secret).",
  args: { userId: v.id("users"), ...saveGoogleAuthArgs },
  returns: saveGoogleAuthResult,
  handler: (ctx, { userId, ...input }) => saveGoogleAuthImpl(ctx, userId, input),
});

async function saveAppleImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: {
    issuerId?: string;
    keyId?: string;
    apiKey?: string;
    fileName?: string;
    iosCert?: { p12: string; password: string; sha1?: string; expiresAt?: number };
    macosCert?: { p12: string; password: string; identity?: string; expiresAt?: number };
  },
): Promise<SaveAppleResult> {
  const existing: Doc<"v2Connections"> | null = await ctx.runQuery(
    internal.v2.connections.internal.getAccount,
    { userId },
  );
  const prev = existing?.apple;

  const issuerId = validateAscIssuerId(input.issuerId ?? prev?.issuerId ?? "");
  const keyId = validateAscKeyId(
    input.keyId ?? extractAppleKeyIdFromFilename(input.fileName) ?? prev?.keyId ?? "",
  );

  let apiKey: string;
  if (input.apiKey?.trim()) {
    const pem = normalizePemPrivateKey(input.apiKey, "App Store Connect API");
    apiKey = await sealSecret(userId, V2_SCOPES.appleApiKey, pem);
  } else if (prev && prev.issuerId === issuerId && prev.keyId === keyId) {
    apiKey = prev.apiKey;
  } else {
    throw new ConvexError("Provide the App Store Connect API .p8 private key.");
  }

  const sameIssuer = prev?.issuerId === issuerId;
  let iosCert = sameIssuer ? prev?.iosCert : undefined;
  if (input.iosCert) {
    const { p12, password } = validateP12Input(input.iosCert.p12, input.iosCert.password, "iOS Distribution");
    let sha1 = input.iosCert.sha1 ? validateSha1(input.iosCert.sha1) : undefined;
    let expiresAt = input.iosCert.expiresAt;
    if (!sha1 || expiresAt === undefined) {
      const inspected = await ctx.runAction(internal.v2.connections.certNode.inspectP12, {
        p12Base64: p12,
        password,
      });
      sha1 = sha1 ?? inspected.sha1;
      expiresAt = expiresAt ?? inspected.expiresAt;
    }
    ensure(
      expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt > Date.now(),
      "iOS Distribution certificate has expired.",
      400,
    );
    iosCert = {
      sha1,
      expiresAt,
      p12: await sealSecret(userId, V2_SCOPES.appleIosCert, JSON.stringify({ p12, password })),
    };
  }

  let macosCert = sameIssuer ? prev?.macosCert : undefined;
  if (input.macosCert) {
    const { p12, password } = validateP12Input(input.macosCert.p12, input.macosCert.password, "macOS Developer ID");
    let identity = input.macosCert.identity?.trim() || undefined;
    let expiresAt = input.macosCert.expiresAt;
    if (!identity || expiresAt === undefined) {
      const inspected = await ctx.runAction(internal.v2.connections.certNode.inspectP12, {
        p12Base64: p12,
        password,
      });
      identity = identity ?? inspected.identity;
      expiresAt = expiresAt ?? inspected.expiresAt;
    }
    ensure(typeof identity === "string" && identity.length > 0, "macOS Developer ID signing identity is required.", 400);
    ensure(
      expiresAt !== undefined && Number.isFinite(expiresAt) && expiresAt > Date.now(),
      "macOS Developer ID certificate has expired.",
      400,
    );
    macosCert = {
      identity,
      expiresAt,
      p12: await sealSecret(userId, V2_SCOPES.appleMacosCert, JSON.stringify({ p12, password })),
    };
  }

  await ctx.runMutation(internal.v2.connections.internal.patchAccount, {
    userId,
    apple: {
      issuerId,
      keyId,
      apiKey,
      ...(iosCert ? { iosCert } : {}),
      ...(macosCert ? { macosCert } : {}),
    },
  });

  return {
    issuerId,
    keyId,
    ...(iosCert ? { iosCert: { sha1: iosCert.sha1, expiresAt: iosCert.expiresAt } } : {}),
    ...(macosCert ? { macosCert: { identity: macosCert.identity, expiresAt: macosCert.expiresAt } } : {}),
  };
}

export const saveApple = action({
  args: saveAppleArgs,
  returns: saveAppleResult,
  handler: async (ctx, input) => saveAppleImpl(ctx, await requireUserId(ctx), input),
});

export const saveAppleForUser = platform.internalAction({
  platforms: true,
  description:
    "Save account-wide Apple Developer credentials: App Store Connect API key (.p8) plus optional iOS Distribution (.p12) and macOS Developer ID (.p12) certificates.",
  args: { userId: v.id("users"), ...saveAppleArgs },
  returns: saveAppleResult,
  handler: (ctx, { userId, ...input }) => saveAppleImpl(ctx, userId, input),
});

async function savePlayImpl(ctx: ActionCtx, userId: Id<"users">, serviceAccount: string) {
  const { clientEmail, normalizedJson } = parseGooglePlayServiceAccount(serviceAccount);
  const sealed = await sealSecret(userId, V2_SCOPES.play, normalizedJson);
  await ctx.runMutation(internal.v2.connections.internal.patchAccount, {
    userId,
    play: { clientEmail, serviceAccount: sealed },
  });
  return { clientEmail };
}

export const savePlay = action({
  args: savePlayArgs,
  returns: savePlayResult,
  handler: async (ctx, { serviceAccount }) => savePlayImpl(ctx, await requireUserId(ctx), serviceAccount),
});

export const savePlayForUser = platform.internalAction({
  platforms: true,
  description: "Save account-wide Google Play service account JSON for Play Testing, store releases, and IAP verification.",
  args: { userId: v.id("users"), ...savePlayArgs },
  returns: savePlayResult,
  handler: (ctx, { userId, serviceAccount }) => savePlayImpl(ctx, userId, serviceAccount),
});

type DisconnectCtx = QueryCtx & {
  db: QueryCtx["db"] & {
    patch(table: "v2Connections", id: Id<"v2Connections">, value: Partial<Doc<"v2Connections">>): Promise<void>;
  };
};

async function disconnectSlotImpl(
  ctx: DisconnectCtx,
  userId: Id<"users">,
  slot:
    | "github"
    | "convex"
    | "appleAuth"
    | "googleAuth"
    | "apple"
    | "appleIosCert"
    | "appleMacosCert"
    | "play",
) {
  const saved = await getV2Connections(ctx, userId);
  if (!saved) return null;
  if (slot === "appleIosCert") {
    if (saved.apple?.iosCert) {
      await ctx.db.patch("v2Connections", saved._id, {
        apple: { ...saved.apple, iosCert: undefined },
      });
    }
    return null;
  }
  if (slot === "appleMacosCert") {
    if (saved.apple?.macosCert) {
      await ctx.db.patch("v2Connections", saved._id, {
        apple: { ...saved.apple, macosCert: undefined },
      });
    }
    return null;
  }
  await ctx.db.patch("v2Connections", saved._id, { [slot]: undefined });
  return null;
}

export const disconnect = mutation({
  args: { slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { slot }) => disconnectSlotImpl(ctx, await requireUserId(ctx), slot),
});

export const disconnectForUser = platform.internalMutation({
  platforms: true,
  destructive: true,
  description: "Disconnect an account-wide v2 connection or Apple certificate slot.",
  args: { userId: v.id("users"), slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { userId, slot }) => disconnectSlotImpl(ctx, userId, slot),
});

// --- App-Level Connection Overrides & Secrets ---

async function setAppImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: {
    appId: Id<"apps">;
    appleServicesId?: string | null;
    googleAuth?: { clientId?: string; clientSecret?: string; clientSecretJson?: string } | null;
    androidKeystore?: { alias: string; base64: string; password: string } | null;
    sync?: boolean;
  },
): Promise<{ appId: Id<"apps">; synced?: SyncAppResult }> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId: input.appId });
  ensure(app, "App not found.", 404);

  let nextAppleServicesId: string | null | undefined;
  if (input.appleServicesId !== undefined) {
    nextAppleServicesId = input.appleServicesId === null ? null : (normalizeServicesId(input.appleServicesId) ?? null);
  }

  let nextGoogleAuth: { clientId: string; clientSecret: string } | null | undefined;
  if (input.googleAuth !== undefined) {
    if (input.googleAuth === null) {
      nextGoogleAuth = null;
    } else {
      let clientId = input.googleAuth.clientId?.trim() ?? "";
      let clientSecret = input.googleAuth.clientSecret?.trim() ?? "";
      if (input.googleAuth.clientSecretJson?.trim()) {
        const parsed = parseGoogleClientSecretJson(input.googleAuth.clientSecretJson);
        clientId = clientId || parsed.clientId;
        clientSecret = clientSecret || parsed.clientSecret;
      }
      ensure(clientId.length >= 8, "Google OAuth Client ID is required.", 400);
      ensure(clientSecret.length >= 8, "Google OAuth Client Secret is required.", 400);
      nextGoogleAuth = {
        clientId,
        clientSecret: await sealSecret(userId, V2_SCOPES.appGoogleAuth(input.appId), clientSecret),
      };
    }
  }

  let nextAndroidKeystore: { alias: string; keystore: string } | null | undefined;
  if (input.androidKeystore !== undefined) {
    if (input.androidKeystore === null) {
      nextAndroidKeystore = null;
    } else {
      const alias = input.androidKeystore.alias.trim();
      ensure(alias.length > 0 && alias.length <= 128, "Android keystore alias is required.", 400);
      const { p12: base64, password } = validateP12Input(
        input.androidKeystore.base64,
        input.androidKeystore.password,
        "Android keystore",
      );
      nextAndroidKeystore = {
        alias,
        keystore: await sealSecret(
          userId,
          V2_SCOPES.appAndroidKeystore(input.appId),
          JSON.stringify({ base64, password }),
        ),
      };
    }
  }

  await ctx.runMutation(internal.v2.connections.internal.patchApp, {
    userId,
    appId: input.appId,
    ...(nextAppleServicesId !== undefined ? { appleServicesId: nextAppleServicesId } : {}),
    ...(nextGoogleAuth !== undefined ? { googleAuth: nextGoogleAuth } : {}),
    ...(nextAndroidKeystore !== undefined ? { androidKeystore: nextAndroidKeystore } : {}),
  });

  if (input.sync) {
    const synced = await syncAppImpl(ctx, userId, input.appId, {
      clearUnconfiguredAuth: nextAppleServicesId === null || nextGoogleAuth === null,
    });
    return { appId: input.appId, synced };
  }
  return { appId: input.appId };
}

export const setApp = action({
  args: setAppArgs,
  returns: setAppResult,
  handler: async (ctx, input) => setAppImpl(ctx, await requireUserId(ctx), input),
});

export const setAppForUser = platform.internalAction({
  platforms: true,
  description:
    "Set or clear per-app connection overrides (Apple Services ID, custom Google OAuth client, or Android upload keystore) and optionally sync to GitHub/Convex.",
  args: { userId: v.id("users"), ...setAppArgs },
  returns: setAppResult,
  handler: (ctx, { userId, ...input }) => setAppImpl(ctx, userId, input),
});

async function setSecretImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  rawName: string,
  value: string,
  target: SecretTarget,
  sync: boolean,
) {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const name = validateSecretName(rawName);
  const sealedValue = await sealSecret(userId, V2_SCOPES.appSecret(appId, name), value);

  await ctx.runMutation(internal.v2.connections.internal.upsertAppSecrets, {
    userId,
    appId,
    rows: [{ name, value: sealedValue, target }],
  });

  let syncedGithub = false;
  let syncedConvex = false;
  if (sync) {
    const res = await pushTargetSecrets(
      ctx,
      userId,
      app,
      targetsGithub(target) ? [{ name, value }] : [],
      targetsConvex(target) ? [{ name, value }] : [],
    );
    syncedGithub = res.githubSynced.includes(name);
    syncedConvex = res.convexSynced.includes(name);
  }
  return { name, target, syncedGithub, syncedConvex };
}

export const setSecret = action({
  args: setSecretArgs,
  returns: setSecretResult,
  handler: async (ctx, { appId, name, value, target, sync }) =>
    setSecretImpl(ctx, await requireUserId(ctx), appId, name, value, target, sync ?? true),
});

export const setSecretForUser = platform.internalAction({
  platforms: true,
  description: "Store an encrypted custom app secret and sync it to GitHub Actions and/or Convex production.",
  args: { userId: v.id("users"), ...setSecretArgs },
  returns: setSecretResult,
  handler: (ctx, { userId, appId, name, value, target, sync }) =>
    setSecretImpl(ctx, userId, appId, name, value, target, sync ?? true),
});

async function removeSecretImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  rawName: string,
  syncRemote: boolean,
) {
  const name = validateSecretName(rawName);
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const existing = await ctx.runQuery(internal.v2.connections.internal.getAppSecretRaw, {
    userId,
    appId,
    name,
  });
  if (!existing) return { removed: false };

  if (syncRemote) {
    if (targetsGithub(existing.target)) {
      const gh = await resolveV2GithubClient(ctx, userId, app);
      await gh.deleteRepoSecret(app.githubRepoName, name);
    }
    if (targetsConvex(existing.target) && name !== "CONVEX_DEPLOY_KEY") {
      const deployKey = await resolveV2ConvexDeployKey(ctx, userId, app._id, app.convexProjectId);
      await updateConvexDeploymentEnvVars(deployKey, [{ name, value: null }]);
    }
  }
  await ctx.runMutation(internal.v2.connections.internal.deleteAppSecret, {
    userId,
    appId,
    name,
  });
  return { removed: true };
}

export const removeSecret = action({
  args: removeSecretArgs,
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, { appId, name, syncRemote }) =>
    removeSecretImpl(ctx, await requireUserId(ctx), appId, name, syncRemote ?? false),
});

export const removeSecretForUser = platform.internalAction({
  platforms: true,
  destructive: true,
  description: "Delete a custom app secret and optionally remove it from GitHub Actions and Convex.",
  args: { userId: v.id("users"), ...removeSecretArgs },
  returns: v.object({ removed: v.boolean() }),
  handler: (ctx, { userId, appId, name, syncRemote }) =>
    removeSecretImpl(ctx, userId, appId, name, syncRemote ?? false),
});

export const syncApp = action({
  args: {
    appId: v.id("apps"),
    includeIap: v.optional(v.boolean()),
  },
  returns: syncResultValidator,
  handler: async (ctx, { appId, includeIap }) =>
    syncAppImpl(ctx, await requireUserId(ctx), appId, { includeIap }),
});

export const syncAppForUser = platform.internalAction({
  platforms: true,
  description:
    "Sync all resolved account connections, per-app overrides (including TestFlight, Play Testing, macOS notarization, Sign-In, and Android keystore), and custom secrets to an app's GitHub repo and Convex deployment.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    includeIap: v.optional(v.boolean()),
  },
  returns: syncResultValidator,
  handler: (ctx, { userId, appId, includeIap }) =>
    syncAppImpl(ctx, userId, appId, { includeIap }),
});

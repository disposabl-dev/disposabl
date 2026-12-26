import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { internalMutation, platform } from "../functions";
import { deploymentNameFromSiteUrl } from "../lib/convex";
import { appOrigin, convexSiteOrigin, defaultPackageName, ensure } from "../lib/core";
import { appAuthSettings, secretTarget, v2AppId } from "../schema";
import { readAccount } from "../v2/lib/account";
import { resolveAppleAuth, sealAppAppleAuth } from "../v2/lib/apple";
import { appConvex, syncConvexEnvVars } from "../v2/lib/convex";
import { SCOPES, unsealOrThrow } from "../v2/lib/crypto";
import { sealGoogleAuth } from "../v2/lib/google";
import { getOwnedApp } from "./internal";

const AUTH_SECRET_NAMES = new Set([
  "AUTH_APPLE_CLIENT_ID",
  "AUTH_APPLE_TEAM_ID",
  "AUTH_APPLE_KEY_ID",
  "AUTH_APPLE_PRIVATE_KEY",
  "AUTH_GOOGLE_CLIENT_ID",
  "AUTH_GOOGLE_CLIENT_SECRET",
]);

const SYSTEM_SECRET_NAMES = new Set([
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOY_KEY_PREVIEW",
  "OTA_SIGNING_KEY_PEM",
  "DISPOSABL_FEEDBACK_KEY",
  "APP_STORE_CONNECT_ISSUER_ID",
  "APP_STORE_CONNECT_KEY_ID",
  "APP_STORE_CONNECT_PRIVATE_KEY",
  "IOS_DISTRIBUTION_P12_BASE64",
  "IOS_DISTRIBUTION_P12_PASSWORD",
  "GOOGLE_PLAY_SERVICE_ACCOUNT",
]);

const secretCategory = v.union(v.literal("auth"), v.literal("system"), v.literal("custom"));

export const settingsSecretItem = v.object({
  _id: v.id("v2AppSecrets"),
  name: v.string(),
  target: secretTarget,
  category: secretCategory,
});

export const appSettingsPayload = v.object({
  app: v.object({
    _id: v.id("apps"),
    name: v.string(),
    slug: v.string(),
    packageName: v.string(),
    githubOwner: v.string(),
    githubRepoName: v.string(),
    platforms: v.array(v.string()),
    hasAuthentication: v.boolean(),
    convexSiteUrl: v.optional(v.string()),
    oauthOrigin: v.string(),
    usesConvexSiteCallback: v.boolean(),
  }),
  callbacks: v.object({
    appleDomain: v.string(),
    appleReturnUrl: v.string(),
    googleRedirectUri: v.string(),
  }),
  accountConnections: v.object({
    apple: v.union(v.object({ teamId: v.string(), keyId: v.string() }), v.null()),
    google: v.union(v.object({ clientId: v.string() }), v.null()),
    appleStore: v.boolean(),
    playStore: v.boolean(),
  }),
  auth: v.object({
    apple: v.object({
      enabled: v.boolean(),
      servicesId: v.optional(v.string()),
      usesAccountDefault: v.boolean(),
      ready: v.boolean(),
      missingReason: v.optional(v.string()),
    }),
    google: v.object({
      enabled: v.boolean(),
      mode: v.union(v.literal("account"), v.literal("custom")),
      clientId: v.optional(v.string()),
      hasSecret: v.boolean(),
      ready: v.boolean(),
      missingReason: v.optional(v.string()),
    }),
  }),
  secrets: v.array(settingsSecretItem),
});

const configureAuthArgs = {
  appId: v.id("apps"),
  provider: v.union(v.literal("apple"), v.literal("google")),
  enabled: v.boolean(),
  servicesId: v.optional(v.string()),
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  privateKey: v.optional(v.string()),
  fileName: v.optional(v.string()),
  googleMode: v.optional(v.union(v.literal("account"), v.literal("custom"))),
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  clientSecretJson: v.optional(v.string()),
  sync: v.optional(v.boolean()),
};

const configureAuthResult = v.object({
  provider: v.union(v.literal("apple"), v.literal("google")),
  enabled: v.boolean(),
  syncedConvex: v.boolean(),
  syncedVars: v.array(v.string()),
});

const liveAuthResult = v.object({
  ok: v.boolean(),
  enabled: v.boolean(),
  google: v.boolean(),
  apple: v.boolean(),
  site: v.optional(v.string()),
  error: v.optional(v.string()),
});

function classifySecret(name: string): "auth" | "system" | "custom" {
  if (AUTH_SECRET_NAMES.has(name)) return "auth";
  if (SYSTEM_SECRET_NAMES.has(name)) return "system";
  return "custom";
}

export const patchAuthSettings = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), authSettings: appAuthSettings },
  returns: v.null(),
  handler: async (ctx, { userId, appId, authSettings }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    await ctx.db.patch("apps", appId, { authSettings });
    return null;
  },
});

async function buildAppSettings(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;

  const [account, appConn, domains, secretRows] = await Promise.all([
    readAccount(ctx, userId),
    ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    ctx.db.query("appDomains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).collect(),
    ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
  ]);

  const activeConvexDomain =
    domains.find((d) => d.state.kind === "active" && d.routingMode === "convex" && d.isPrimary) ??
    domains.find((d) => d.state.kind === "active" && d.routingMode === "convex");
  const convexOrigin = convexSiteOrigin(app.convexSiteUrl);
  const oauthOrigin = activeConvexDomain ? `https://${activeConvexDomain.hostname}` : (convexOrigin ?? appOrigin(app.slug));
  const usesConvexSiteCallback = !activeConvexDomain && Boolean(convexOrigin);
  const appleDomain = new URL(oauthOrigin).hostname;

  const authCfg = app.authSettings ?? {};
  const appleAuth = resolveAppleAuth(app, account, appConn);

  const appleEnabled = Boolean(authCfg.appleEnabled);
  const appleMissingReason = !appleAuth.creds
    ? "Save Sign in with Apple credentials on this app or in Account Connections first."
    : !appleAuth.servicesId
      ? "Enter an Apple Services ID for this app."
      : undefined;

  const googleEnabled = Boolean(authCfg.googleEnabled);
  const googleMode: "account" | "custom" = authCfg.googleMode ?? (appConn?.googleAuth ? "custom" : "account");
  const googleHasSecret = googleMode === "custom" ? Boolean(appConn?.googleAuth) : Boolean(account?.googleAuth);
  const googleClientId = googleMode === "custom" ? appConn?.googleAuth?.clientId : account?.googleAuth?.clientId;
  const googleMissingReason =
    googleMode === "account" && !account?.googleAuth
      ? "Connect Google OAuth in Account Connections or switch to an app-specific client."
      : googleMode === "custom" && !appConn?.googleAuth
        ? "Provide a Google OAuth Client ID and Secret (or upload client_secret.json)."
        : undefined;

  return {
    app: {
      _id: app._id,
      name: app.name,
      slug: app.slug,
      packageName: app.packageName ?? defaultPackageName(app.githubOwner, app.slug),
      githubOwner: app.githubOwner,
      githubRepoName: app.githubRepoName,
      platforms: app.platforms,
      hasAuthentication: Boolean(app.features?.includes("authentication")),
      ...(app.convexSiteUrl ? { convexSiteUrl: app.convexSiteUrl } : {}),
      oauthOrigin,
      usesConvexSiteCallback,
    },
    callbacks: {
      appleDomain,
      appleReturnUrl: `${oauthOrigin}/oauth/apple/callback`,
      googleRedirectUri: `${oauthOrigin}/oauth/google/callback`,
    },
    accountConnections: {
      apple: account?.appleAuth ? { teamId: account.appleAuth.teamId, keyId: account.appleAuth.keyId } : null,
      google: account?.googleAuth ? { clientId: account.googleAuth.clientId } : null,
      appleStore: Boolean(account?.apple),
      playStore: Boolean(account?.play),
    },
    auth: {
      apple: {
        enabled: appleEnabled,
        ...(appleAuth.servicesId ? { servicesId: appleAuth.servicesId } : {}),
        usesAccountDefault: false,
        ready: !appleMissingReason,
        ...(appleMissingReason ? { missingReason: appleMissingReason } : {}),
      },
      google: {
        enabled: googleEnabled,
        mode: googleMode,
        ...(googleClientId ? { clientId: googleClientId } : {}),
        hasSecret: googleHasSecret,
        ready: !googleMissingReason,
        ...(googleMissingReason ? { missingReason: googleMissingReason } : {}),
      },
    },
    secrets: secretRows
      .map(({ _id, name, target }) => ({
        _id,
        name,
        target,
        category: classifySecret(name),
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export const get = query({
  args: { appId: v.id("apps") },
  returns: v.union(appSettingsPayload, v.null()),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? buildAppSettings(ctx, userId, appId) : null;
  },
});

export const getForUser = platform.internalQuery({
  platforms: true,
  description:
    "Inspect an app's settings: OAuth callback URLs, Sign in with Apple / Google status, account defaults, and encrypted secrets metadata.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(appSettingsPayload, v.null()),
  handler: (ctx, { userId, appId }) => buildAppSettings(ctx, userId, appId),
});

async function configureAuthImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: {
    appId: Id<"apps">;
    provider: "apple" | "google";
    enabled: boolean;
    servicesId?: string;
    teamId?: string;
    keyId?: string;
    privateKey?: string;
    fileName?: string;
    googleMode?: "account" | "custom";
    clientId?: string;
    clientSecret?: string;
    clientSecretJson?: string;
    sync?: boolean;
  },
): Promise<{
  provider: "apple" | "google";
  enabled: boolean;
  syncedConvex: boolean;
  syncedVars: string[];
}> {
  let appCtx = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId: input.appId });
  ensure(appCtx && !("state" in appCtx.app), "App not found.", 404);
  const shouldSync = input.sync ?? true;
  const prev = appCtx.app.authSettings ?? {};
  const envChanges: Array<{ name: string; value: string | null }> = [];
  const nextSettings = { ...prev };

  let clearAppGoogleAfterSync = false;

  if (input.provider === "apple") {
    nextSettings.appleEnabled = input.enabled;
    if (input.servicesId !== undefined || input.teamId !== undefined || input.keyId !== undefined || input.privateKey !== undefined) {
      const sealedApple = await sealAppAppleAuth(userId, input.appId, {
        servicesId: input.servicesId,
        teamId: input.teamId,
        keyId: input.keyId,
        privateKey: input.privateKey,
        fileName: input.fileName,
      });
      if (Object.keys(sealedApple).length) {
        await ctx.runMutation(internal.v2.connections.internal.patchApp, {
          userId,
          appId: input.appId,
          appleAuth: sealedApple,
        });
        appCtx = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId: input.appId });
        ensure(appCtx && !("state" in appCtx.app), "App not found.", 404);
      }
    }

    if (input.enabled) {
      const resolved = resolveAppleAuth({ ...appCtx.app, authSettings: nextSettings }, appCtx.account, appCtx.appConn);
      ensure(resolved.creds, "Save Sign in with Apple credentials on this app or in Account Connections first.", 400);
      ensure(resolved.servicesId, "Provide an Apple Services ID (e.g. dev.myapp.auth).", 400);
      const privateKey = await unsealOrThrow(userId, resolved.creds.scope, resolved.creds.privateKey, "Sign in with Apple key");
      envChanges.push(
        { name: "AUTH_APPLE_CLIENT_ID", value: resolved.servicesId },
        { name: "AUTH_APPLE_TEAM_ID", value: resolved.creds.teamId },
        { name: "AUTH_APPLE_KEY_ID", value: resolved.creds.keyId },
        { name: "AUTH_APPLE_PRIVATE_KEY", value: privateKey },
      );
    } else {
      envChanges.push(
        { name: "AUTH_APPLE_CLIENT_ID", value: null },
        { name: "AUTH_APPLE_TEAM_ID", value: null },
        { name: "AUTH_APPLE_KEY_ID", value: null },
        { name: "AUTH_APPLE_PRIVATE_KEY", value: null },
      );
    }
  } else {
    const hasCustomInput = Boolean(input.clientSecretJson?.trim() || input.clientId?.trim() || input.clientSecret?.trim());
    const mode: "account" | "custom" = input.googleMode ?? (hasCustomInput ? "custom" : (prev.googleMode ?? "account"));
    nextSettings.googleEnabled = input.enabled;
    nextSettings.googleMode = mode;

    if (input.enabled) {
      if (mode === "custom") {
        if (hasCustomInput) {
          const hasJson = Boolean(input.clientSecretJson?.trim());
          const saved = !hasJson ? appCtx.appConn?.googleAuth : undefined;
          const fallbackSecret =
            !input.clientSecret?.trim() && saved
              ? await unsealOrThrow(userId, SCOPES.appGoogleAuth(input.appId), saved.clientSecret, "app Google OAuth secret")
              : undefined;
          const sealed = await sealGoogleAuth(userId, SCOPES.appGoogleAuth(input.appId), {
            clientId: input.clientId?.trim() || saved?.clientId,
            clientSecret: input.clientSecret?.trim() || fallbackSecret,
            clientSecretJson: input.clientSecretJson,
          });
          await ctx.runMutation(internal.v2.connections.internal.patchApp, {
            userId,
            appId: input.appId,
            googleAuth: sealed,
          });
          appCtx = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId: input.appId });
          ensure(appCtx && !("state" in appCtx.app), "App not found.", 404);
        }
        ensure(appCtx.appConn?.googleAuth, "Google OAuth Client ID and Secret are required for custom mode.", 400);
        const secret = await unsealOrThrow(userId, SCOPES.appGoogleAuth(input.appId), appCtx.appConn.googleAuth.clientSecret, "app Google OAuth secret");
        envChanges.push(
          { name: "AUTH_GOOGLE_CLIENT_ID", value: appCtx.appConn.googleAuth.clientId },
          { name: "AUTH_GOOGLE_CLIENT_SECRET", value: secret },
        );
      } else {
        ensure(appCtx.account?.googleAuth, "Save Google OAuth defaults in Account Connections or switch to app-specific credentials.", 400);
        const secret = await unsealOrThrow(userId, SCOPES.googleAuth, appCtx.account.googleAuth.clientSecret, "account Google OAuth secret");
        envChanges.push(
          { name: "AUTH_GOOGLE_CLIENT_ID", value: appCtx.account.googleAuth.clientId },
          { name: "AUTH_GOOGLE_CLIENT_SECRET", value: secret },
        );
        clearAppGoogleAfterSync = Boolean(appCtx.appConn?.googleAuth);
      }
    } else {
      envChanges.push(
        { name: "AUTH_GOOGLE_CLIENT_ID", value: null },
        { name: "AUTH_GOOGLE_CLIENT_SECRET", value: null },
      );
    }
  }

  let syncedConvex = false;
  if (shouldSync && envChanges.length) {
    await syncConvexEnvVars(userId, appCtx.app, appCtx.account, appCtx.secrets, envChanges);
    syncedConvex = true;
  }

  if (clearAppGoogleAfterSync) {
    await ctx.runMutation(internal.v2.connections.internal.patchApp, { userId, appId: input.appId, googleAuth: null });
  }

  await ctx.runMutation(internal.apps.settings.patchAuthSettings, {
    userId,
    appId: input.appId,
    authSettings: nextSettings,
  });

  return {
    provider: input.provider,
    enabled: input.enabled,
    syncedConvex,
    syncedVars: envChanges.map((e) => e.name),
  };
}

export const configureAuth = action({
  args: configureAuthArgs,
  returns: configureAuthResult,
  handler: async (ctx, input) => configureAuthImpl(ctx, await requireUserId(ctx), input),
});

export const configureAuthForUser = platform.internalAction({
  platforms: true,
  description:
    "Enable, update, or disable Sign in with Apple or Sign in with Google for an app using account-level Connections or app-specific overrides, and sync immediately to Convex production.",
  args: { userId: v.id("users"), ...configureAuthArgs },
  returns: configureAuthResult,
  handler: (ctx, { userId, ...input }) => configureAuthImpl(ctx, userId, input),
});

async function checkLiveAuthImpl(ctx: ActionCtx, userId: Id<"users">, appId: Id<"apps"> | Id<"v2Apps">) {
  const appCtx = await ctx.runQuery(internal.v2.connections.internal.getAppContext, { userId, appId });
  ensure(appCtx, "App not found.", 404);
  const siteUrl = "state" in appCtx.app ? appConvex(appCtx.app)?.siteUrl : appCtx.app.convexSiteUrl;
  const deployment = deploymentNameFromSiteUrl(siteUrl);
  if (!deployment) {
    return {
      ok: false,
      enabled: false,
      google: false,
      apple: false,
      error: "App Convex deployment URL is not available yet.",
    };
  }
  try {
    const res = await fetch(`https://${deployment}.convex.cloud/api/query`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path: "auth:providers", args: {}, format: "json" }),
      redirect: "error",
    });
    if (!res.ok) {
      return { ok: false, enabled: false, google: false, apple: false, error: `Live check failed (HTTP ${res.status}).` };
    }
    const payload = (await res.json()) as {
      status?: string;
      value?: { enabled?: boolean; google?: boolean; apple?: boolean; site?: string };
      errorMessage?: string;
    };
    if (payload.status !== "success" || !payload.value) {
      return {
        ok: false,
        enabled: false,
        google: false,
        apple: false,
        error: payload.errorMessage || "Authentication is not deployed on this app yet.",
      };
    }
    return {
      ok: true,
      enabled: Boolean(payload.value.enabled),
      google: Boolean(payload.value.google),
      apple: Boolean(payload.value.apple),
      ...(typeof payload.value.site === "string" ? { site: payload.value.site } : {}),
    };
  } catch (err) {
    throw new ConvexError(err instanceof Error ? err.message : "Could not reach live Convex deployment.");
  }
}

export const checkLiveAuth = action({
  args: { appId: v2AppId },
  returns: liveAuthResult,
  handler: async (ctx, { appId }) => checkLiveAuthImpl(ctx, await requireUserId(ctx), appId),
});

export const checkLiveAuthForUser = platform.internalAction({
  platforms: true,
  description: "Verify live auth:providers status (Google and Apple sign-in) on an app's deployed Convex production backend.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: liveAuthResult,
  handler: (ctx, { userId, appId }) => checkLiveAuthImpl(ctx, userId, appId),
});

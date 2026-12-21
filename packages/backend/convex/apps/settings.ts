import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import {
  normalizeServicesId,
  parseGoogleClientSecretJson,
  resolveAccountAppleAuth,
  resolveAccountGoogleAuth,
} from "../connections/auth";
import { getConnections } from "../connections/internal";
import { internalMutation, platform } from "../functions";
import { deploymentNameFromSiteUrl, updateConvexDeploymentEnvVars } from "../lib/convex";
import { appOrigin, appSecretScope, convexSiteOrigin, defaultPackageName, ensure, unsealSecret } from "../lib/core";
import { appAuthSettings, secretTarget } from "../schema";
import { getOwnedApp } from "./internal";
import { resolveConvexDeployKey } from "./secrets";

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
  "CONVEX_PREVIEW_DEPLOY_KEY",
  "DISPOSABL_FEEDBACK_KEY",
  "OTA_SIGNING_KEY_PEM",
  "APP_STORE_CONNECT_ISSUER_ID",
  "APP_STORE_CONNECT_KEY_ID",
  "APP_STORE_CONNECT_PRIVATE_KEY",
  "IOS_DISTRIBUTION_P12_BASE64",
  "IOS_DISTRIBUTION_P12_PASSWORD",
  "GOOGLE_PLAY_SERVICE_ACCOUNT",
]);

const secretCategory = v.union(v.literal("auth"), v.literal("system"), v.literal("custom"));

export const settingsSecretItem = v.object({
  _id: v.id("appSecrets"),
  name: v.string(),
  target: secretTarget,
  category: secretCategory,
  fingerprint: v.string(),
  syncedGithubAt: v.optional(v.number()),
  syncedConvexAt: v.optional(v.number()),
  updatedAt: v.number(),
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
    apple: v.union(
      v.object({
        teamId: v.string(),
        keyId: v.string(),
        defaultServicesId: v.optional(v.string()),
      }),
      v.null(),
    ),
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
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    authSettings: appAuthSettings,
  },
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

  const [savedConn, domains, secretRows] = await Promise.all([
    getConnections(ctx, userId),
    ctx.db
      .query("appDomains")
      .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId))
      .collect(),
    ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
      .collect(),
  ]);

  const activeConvexDomain =
    domains.find((d) => d.state.kind === "active" && d.routingMode === "convex" && d.isPrimary) ??
    domains.find((d) => d.state.kind === "active" && d.routingMode === "convex");
  const convexOrigin = convexSiteOrigin(app.convexSiteUrl);
  const oauthOrigin = activeConvexDomain
    ? `https://${activeConvexDomain.hostname}`
    : (convexOrigin ?? appOrigin(app.slug));
  const usesConvexSiteCallback = !activeConvexDomain && Boolean(convexOrigin);
  const appleDomain = new URL(oauthOrigin).hostname;

  const secretByName = new Map(secretRows.map((s) => [s.name, s]));
  const authCfg = app.authSettings ?? {};

  const accountApple = savedConn?.appleAuth ?? null;
  const accountGoogle = savedConn?.googleAuth ?? null;

  const appleEnabled = Boolean(authCfg.appleEnabled);
  const explicitServicesId = authCfg.appleServicesId?.trim() || undefined;
  const resolvedServicesId = explicitServicesId ?? accountApple?.defaultServicesId;
  const appleUsesAccountDefault = !explicitServicesId && Boolean(accountApple?.defaultServicesId);
  const appleMissingReason = !accountApple
    ? "Connect Sign in with Apple in Account Connections first."
    : !resolvedServicesId
      ? "Enter an Apple Services ID (or set a default Services ID in Account Connections)."
      : undefined;

  const googleEnabled = Boolean(authCfg.googleEnabled);
  const hasCustomGoogle =
    secretByName.has("AUTH_GOOGLE_CLIENT_ID") && secretByName.has("AUTH_GOOGLE_CLIENT_SECRET");
  const googleMode: "account" | "custom" =
    authCfg.googleMode ?? (hasCustomGoogle ? "custom" : "account");
  const googleHasSecret = googleMode === "custom" ? hasCustomGoogle : Boolean(accountGoogle);
  const googleClientId =
    googleMode === "custom" ? undefined : accountGoogle?.clientId;
  const googleMissingReason =
    googleMode === "account" && !accountGoogle
      ? "Connect Google OAuth in Account Connections or switch to an app-specific client."
      : googleMode === "custom" && !hasCustomGoogle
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
      apple: accountApple
        ? {
            teamId: accountApple.teamId,
            keyId: accountApple.keyId,
            ...(accountApple.defaultServicesId ? { defaultServicesId: accountApple.defaultServicesId } : {}),
          }
        : null,
      google: accountGoogle ? { clientId: accountGoogle.clientId } : null,
      appleStore: Boolean(savedConn?.apple),
      playStore: Boolean(savedConn?.play),
    },
    auth: {
      apple: {
        enabled: appleEnabled,
        ...(resolvedServicesId ? { servicesId: resolvedServicesId } : {}),
        usesAccountDefault: appleUsesAccountDefault,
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
      .map(({ _id, name, target, fingerprint, syncedGithubAt, syncedConvexAt, updatedAt }) => ({
        _id,
        name,
        target,
        category: classifySecret(name),
        fingerprint,
        syncedGithubAt,
        syncedConvexAt,
        updatedAt,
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
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId: input.appId });
  ensure(app, "App not found.", 404);
  const shouldSync = input.sync ?? true;
  const prev = app.authSettings ?? {};
  const envChanges: Array<{ name: string; value: string | null }> = [];
  const nextSettings = { ...prev };

  if (input.provider === "apple") {
    nextSettings.appleEnabled = input.enabled;
    if (input.servicesId !== undefined) {
      nextSettings.appleServicesId = normalizeServicesId(input.servicesId);
    }

    if (input.enabled) {
      const accountApple = await resolveAccountAppleAuth(ctx, userId);
      ensure(
        accountApple,
        "Save your Apple Team ID & Sign in with Apple .p8 key in Account Connections first.",
        400,
      );
      const effectiveServicesId = nextSettings.appleServicesId ?? accountApple.defaultServicesId;
      ensure(
        effectiveServicesId,
        "Provide an Apple Services ID (e.g. dev.myapp.auth) or set a default Services ID in Account Connections.",
        400,
      );
      envChanges.push(
        { name: "AUTH_APPLE_CLIENT_ID", value: effectiveServicesId },
        { name: "AUTH_APPLE_TEAM_ID", value: accountApple.teamId },
        { name: "AUTH_APPLE_KEY_ID", value: accountApple.keyId },
        { name: "AUTH_APPLE_PRIVATE_KEY", value: accountApple.privateKey },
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
    const hasCustomInput = Boolean(
      input.clientSecretJson?.trim() || input.clientId?.trim() || input.clientSecret?.trim(),
    );
    const mode: "account" | "custom" =
      input.googleMode ?? (hasCustomInput ? "custom" : (prev.googleMode ?? "account"));
    nextSettings.googleEnabled = input.enabled;
    nextSettings.googleMode = mode;

    if (input.enabled) {
      if (mode === "custom") {
        let clientId = input.clientId?.trim() ?? "";
        let clientSecret = input.clientSecret?.trim() ?? "";
        if (input.clientSecretJson?.trim()) {
          const parsed = parseGoogleClientSecretJson(input.clientSecretJson);
          clientId = clientId || parsed.clientId;
          clientSecret = clientSecret || parsed.clientSecret;
        }
        if (!clientId || !clientSecret) {
          const [existingIdRow, existingSecretRow] = await Promise.all([
            ctx.runQuery(internal.apps.secrets.getRaw, {
              userId,
              appId: input.appId,
              name: "AUTH_GOOGLE_CLIENT_ID",
            }),
            ctx.runQuery(internal.apps.secrets.getRaw, {
              userId,
              appId: input.appId,
              name: "AUTH_GOOGLE_CLIENT_SECRET",
            }),
          ]);
          if (!clientId && existingIdRow) {
            clientId =
              (await unsealSecret(
                userId,
                appSecretScope(input.appId, "AUTH_GOOGLE_CLIENT_ID"),
                existingIdRow.sealedValue,
              )) ?? "";
          }
          if (!clientSecret && existingSecretRow) {
            clientSecret =
              (await unsealSecret(
                userId,
                appSecretScope(input.appId, "AUTH_GOOGLE_CLIENT_SECRET"),
                existingSecretRow.sealedValue,
              )) ?? "";
          }
        }
        ensure(clientId.length >= 8, "Google OAuth Client ID is required for custom mode.", 400);
        ensure(clientSecret.length >= 8, "Google OAuth Client Secret is required for custom mode.", 400);
        await ctx.runAction(internal.apps.secrets.setManyForUser, {
          userId,
          appId: input.appId,
          sync: false,
          entries: [
            { name: "AUTH_GOOGLE_CLIENT_ID", value: clientId, target: "convex" },
            { name: "AUTH_GOOGLE_CLIENT_SECRET", value: clientSecret, target: "convex" },
          ],
        });
        envChanges.push(
          { name: "AUTH_GOOGLE_CLIENT_ID", value: clientId },
          { name: "AUTH_GOOGLE_CLIENT_SECRET", value: clientSecret },
        );
      } else {
        const accountGoogle = await resolveAccountGoogleAuth(ctx, userId);
        ensure(
          accountGoogle,
          "Save Google OAuth defaults in Account Connections or switch to app-specific credentials.",
          400,
        );
        envChanges.push(
          { name: "AUTH_GOOGLE_CLIENT_ID", value: accountGoogle.clientId },
          { name: "AUTH_GOOGLE_CLIENT_SECRET", value: accountGoogle.clientSecret },
        );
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
    const deployKey = await resolveConvexDeployKey(ctx, userId, app._id, app.convexProjectId);
    await updateConvexDeploymentEnvVars(deployKey, envChanges);
    syncedConvex = true;
    const syncedCustomNames = envChanges
      .filter((e) => e.value !== null && e.name.startsWith("AUTH_GOOGLE_") && nextSettings.googleMode === "custom")
      .map((e) => e.name);
    if (syncedCustomNames.length) {
      await ctx.runMutation(internal.apps.secrets.markSynced, {
        userId,
        appId: app._id,
        githubNames: [],
        convexNames: syncedCustomNames,
      });
    }
  }

  await ctx.runMutation(internal.apps.settings.patchAuthSettings, {
    userId,
    appId: app._id,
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

async function checkLiveAuthImpl(ctx: ActionCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const deployment = deploymentNameFromSiteUrl(app.convexSiteUrl);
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
      return {
        ok: false,
        enabled: false,
        google: false,
        apple: false,
        error: `Live check failed (HTTP ${res.status}).`,
      };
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
  args: { appId: v.id("apps") },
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

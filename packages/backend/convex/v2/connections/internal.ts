import { v } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { getOwnedApp } from "../../apps/internal";
import { internalMutation, internalQuery } from "../../functions";
import { ensure, unsealSecret } from "../../lib/core";
import { v2ConnectionFlow } from "../../machines";
import schema, {
  secretTarget,
  v2AndroidKeystore,
  v2AppleIosCert,
  v2AppleMacosCert,
  v2Convex,
  v2Github,
  v2GoogleAuth,
  v2Play,
} from "../../schema";
import { parseSealedJson, V2_SCOPES } from "./helpers";

export const disconnectSlot = v.union(
  v.literal("github"),
  v.literal("convex"),
  v.literal("appleAuth"),
  v.literal("googleAuth"),
  v.literal("apple"),
  v.literal("appleIosCert"),
  v.literal("appleMacosCert"),
  v.literal("play"),
);

export async function getV2Connections(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
}

export async function getV2AppConnection(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  if (!(await getOwnedApp(ctx, userId, appId))) return null;
  return ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique();
}

export const getAccount = internalQuery({
  args: { userId: v.id("users") },
  returns: v.union(schema.doc("v2Connections"), v.null()),
  handler: (ctx, { userId }) => getV2Connections(ctx, userId),
});

export const getApp = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(schema.doc("v2AppConnections"), v.null()),
  handler: (ctx, { userId, appId }) => getV2AppConnection(ctx, userId, appId),
});

const applePatchArg = v.object({
  issuerId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  apiKey: v.optional(v.string()),
  iosCert: v.optional(v2AppleIosCert),
  macosCert: v.optional(v2AppleMacosCert),
});

const appleAuthPatchArg = v.object({
  teamId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  defaultServicesId: v.optional(v.union(v.string(), v.null())),
  privateKey: v.optional(v.string()),
});

export const patchAccount = internalMutation({
  args: {
    userId: v.id("users"),
    ifEmpty: v.optional(v.boolean()),
    github: v.optional(v.union(v2Github, v.null())),
    convex: v.optional(v.union(v2Convex, v.null())),
    appleAuth: v.optional(v.union(appleAuthPatchArg, v.null())),
    googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    apple: v.optional(v.union(applePatchArg, v.null())),
    play: v.optional(v.union(v2Play, v.null())),
  },
  returns: v.array(v.string()),
  handler: async (ctx, { userId, ifEmpty, apple, appleAuth, ...rest }) => {
    const existing = await getV2Connections(ctx, userId);
    const patch: Record<string, unknown> = {};
    const written: string[] = [];

    for (const key of ["github", "convex", "googleAuth", "play"] as const) {
      const val = rest[key];
      if (val === undefined) continue;
      if (ifEmpty && (existing?.[key] !== undefined || val === null)) continue;
      patch[key] = val === null ? undefined : val;
      if (val !== null) written.push(key);
    }

    if (appleAuth !== undefined && !(ifEmpty && (existing?.appleAuth !== undefined || appleAuth === null))) {
      if (appleAuth === null) {
        patch.appleAuth = undefined;
      } else {
        const prev = existing?.appleAuth;
        const teamId = appleAuth.teamId ?? prev?.teamId;
        const keyId = appleAuth.keyId ?? prev?.keyId;
        const privateKey = appleAuth.privateKey ?? (prev?.keyId === keyId ? prev?.privateKey : undefined);
        ensure(teamId && keyId && privateKey, "Provide Apple Team ID, Key ID, and .p8 private key.", 400);
        const defaultServicesId =
          appleAuth.defaultServicesId === undefined
            ? prev?.defaultServicesId
            : appleAuth.defaultServicesId === null
              ? undefined
              : appleAuth.defaultServicesId;
        patch.appleAuth = { teamId, keyId, ...(defaultServicesId ? { defaultServicesId } : {}), privateKey };
        written.push("appleAuth");
      }
    }

    if (apple !== undefined && !(ifEmpty && (existing?.apple !== undefined || apple === null))) {
      if (apple === null) {
        patch.apple = undefined;
      } else {
        const prev = existing?.apple;
        const issuerId = apple.issuerId ?? prev?.issuerId;
        const keyId = apple.keyId ?? prev?.keyId;
        const sameIssuer = prev?.issuerId === issuerId;
        const apiKey = apple.apiKey ?? (sameIssuer && prev?.keyId === keyId ? prev?.apiKey : undefined);
        ensure(issuerId && keyId && apiKey, "Provide App Store Connect Issuer ID, Key ID, and .p8 API key.", 400);
        const iosCert = apple.iosCert ?? (sameIssuer ? prev?.iosCert : undefined);
        const macosCert = apple.macosCert ?? (sameIssuer ? prev?.macosCert : undefined);
        patch.apple = { issuerId, keyId, apiKey, ...(iosCert ? { iosCert } : {}), ...(macosCert ? { macosCert } : {}) };
        written.push("apple");
      }
    }

    if (Object.keys(patch).length === 0) return written;
    if (existing) await ctx.db.patch("v2Connections", existing._id, patch);
    else if (written.length > 0) await ctx.db.insert("v2Connections", { userId, ...patch });
    return written;
  },
});

export const updateGithubTokens = internalMutation({
  args: { userId: v.id("users"), installationId: v.string(), userToken: v.string(), refreshToken: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, { userId, installationId, userToken, refreshToken }) => {
    const saved = await getV2Connections(ctx, userId);
    if (saved?.github?.installationId === installationId) {
      await ctx.db.patch("v2Connections", saved._id, { github: { ...saved.github, userToken, refreshToken } });
    }
    return null;
  },
});

export const disconnectAccount = internalMutation({
  args: { userId: v.id("users"), slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { userId, slot }) => {
    const saved = await getV2Connections(ctx, userId);
    if (slot === "github" || slot === "convex") {
      for (const kind of ["pending", "claimed"] as const) {
        const active = await ctx.db
          .query("v2ConnectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) => q.eq("userId", userId).eq("provider", slot).eq("state.kind", kind))
          .collect();
        for (const flow of active) await v2ConnectionFlow.trySend(ctx, flow._id, { type: "SUPERSEDE" });
      }
    }
    if (!saved) return null;
    if (slot === "appleIosCert" || slot === "appleMacosCert") {
      const certKey = slot === "appleIosCert" ? "iosCert" : "macosCert";
      if (saved.apple?.[certKey]) await ctx.db.patch("v2Connections", saved._id, { apple: { ...saved.apple, [certKey]: undefined } });
      return null;
    }
    await ctx.db.patch("v2Connections", saved._id, { [slot]: undefined });
    return null;
  },
});

const APP_SLOTS = ["appleServicesId", "googleAuth", "androidKeystore"] as const;

export const patchApp = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    ifEmpty: v.optional(v.boolean()),
    appleServicesId: v.optional(v.union(v.string(), v.null())),
    googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    androidKeystore: v.optional(v.union(v2AndroidKeystore, v.null())),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, ifEmpty, ...slots }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique();
    const patch: Record<string, unknown> = {};
    for (const key of APP_SLOTS) {
      const val = slots[key];
      if (val === undefined) continue;
      if (ifEmpty && (existing?.[key] !== undefined || val === null)) continue;
      patch[key] = val === null ? undefined : val;
    }
    if (Object.keys(patch).length === 0) return false;
    if (existing) {
      const allEmpty = APP_SLOTS.every((k) => (k in patch ? patch[k] : existing[k]) === undefined);
      if (allEmpty) await ctx.db.delete("v2AppConnections", existing._id);
      else await ctx.db.patch("v2AppConnections", existing._id, patch);
    } else if (Object.values(patch).some((val) => val !== undefined)) {
      await ctx.db.insert("v2AppConnections", { appId, ...patch });
    }
    return true;
  },
});

export const listAppSecretsRaw = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(schema.doc("v2AppSecrets")),
  handler: async (ctx, { userId, appId }) =>
    (await getOwnedApp(ctx, userId, appId))
      ? ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect()
      : [],
});

export const getAppSecretRaw = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps"), name: v.string() },
  returns: v.union(schema.doc("v2AppSecrets"), v.null()),
  handler: async (ctx, { userId, appId, name }) =>
    (await getOwnedApp(ctx, userId, appId))
      ? ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name)).unique()
      : null,
});

export const upsertAppSecrets = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    ifMissing: v.optional(v.boolean()),
    rows: v.array(v.object({ name: v.string(), value: v.string(), target: secretTarget })),
  },
  returns: v.number(),
  handler: async (ctx, { userId, appId, ifMissing, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    let written = 0;
    for (const row of rows) {
      const existing = await ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name)).unique();
      if (existing) {
        if (ifMissing) continue;
        await ctx.db.patch("v2AppSecrets", existing._id, { value: row.value, target: row.target });
      } else {
        await ctx.db.insert("v2AppSecrets", { appId, ...row });
      }
      written++;
    }
    return written;
  },
});

export const deleteAppSecret = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), name: v.string() },
  returns: v.union(secretTarget, v.null()),
  handler: async (ctx, { userId, appId, name }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name)).unique();
    if (!existing) return null;
    await ctx.db.delete("v2AppSecrets", existing._id);
    return existing.target;
  },
});

// --- Action-side runtime credential unsealers ---

export async function unsealAppleStore(userId: Id<"users">, apple?: Doc<"v2Connections">["apple"]) {
  if (!apple) return null;
  const apiKey = await unsealSecret(userId, V2_SCOPES.appleApiKey, apple.apiKey);
  ensure(apiKey, "Could not decrypt saved Apple App Store Connect API key.", 500);
  const iosCert = apple.iosCert
    ? { sha1: apple.iosCert.sha1, expiresAt: apple.iosCert.expiresAt, ...parseSealedJson<{ p12: string; password: string }>(await unsealSecret(userId, V2_SCOPES.appleIosCert, apple.iosCert.p12), "Could not decrypt saved iOS Distribution certificate.") }
    : undefined;
  const macosCert = apple.macosCert
    ? { identity: apple.macosCert.identity, expiresAt: apple.macosCert.expiresAt, ...parseSealedJson<{ p12: string; password: string }>(await unsealSecret(userId, V2_SCOPES.appleMacosCert, apple.macosCert.p12), "Could not decrypt saved macOS Developer ID certificate.") }
    : undefined;
  return { issuerId: apple.issuerId, keyId: apple.keyId, apiKey, ...(iosCert ? { iosCert } : {}), ...(macosCert ? { macosCert } : {}) };
}

export async function unsealPlayStore(userId: Id<"users">, play?: Doc<"v2Connections">["play"]) {
  if (!play) return null;
  const serviceAccount = await unsealSecret(userId, V2_SCOPES.play, play.serviceAccount);
  ensure(serviceAccount, "Could not decrypt saved Google Play service account.", 500);
  return { clientEmail: play.clientEmail, serviceAccount };
}

export async function unsealAppleAuth(userId: Id<"users">, account?: Doc<"v2Connections"> | null, appConn?: Doc<"v2AppConnections"> | null) {
  if (!account?.appleAuth) return null;
  const privateKey = await unsealSecret(userId, V2_SCOPES.appleAuth, account.appleAuth.privateKey);
  ensure(privateKey, "Could not decrypt saved Sign in with Apple key.", 500);
  const servicesId = appConn?.appleServicesId?.trim() || account.appleAuth.defaultServicesId;
  return { teamId: account.appleAuth.teamId, keyId: account.appleAuth.keyId, privateKey, ...(servicesId ? { servicesId } : {}) };
}

export async function unsealGoogleAuth(userId: Id<"users">, appId: Id<"apps">, account?: Doc<"v2Connections"> | null, appConn?: Doc<"v2AppConnections"> | null) {
  if (appConn?.googleAuth) {
    const clientSecret = await unsealSecret(userId, V2_SCOPES.appGoogleAuth(appId), appConn.googleAuth.clientSecret);
    ensure(clientSecret, "Could not decrypt app Google OAuth secret.", 500);
    return { clientId: appConn.googleAuth.clientId, clientSecret };
  }
  if (!account?.googleAuth) return null;
  const clientSecret = await unsealSecret(userId, V2_SCOPES.googleAuth, account.googleAuth.clientSecret);
  ensure(clientSecret, "Could not decrypt saved account Google OAuth secret.", 500);
  return { clientId: account.googleAuth.clientId, clientSecret };
}

export async function unsealAndroidKeystore(userId: Id<"users">, appId: Id<"apps">, appConn?: Doc<"v2AppConnections"> | null) {
  if (!appConn?.androidKeystore) return null;
  return {
    alias: appConn.androidKeystore.alias,
    ...parseSealedJson<{ base64: string; password: string }>(
      await unsealSecret(userId, V2_SCOPES.appAndroidKeystore(appId), appConn.androidKeystore.keystore),
      "Could not decrypt saved Android upload keystore.",
    ),
  };
}

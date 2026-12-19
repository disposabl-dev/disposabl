import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, internalAction, mutation, type ActionCtx } from "../_generated/server";
import { internalMutation, platform } from "../functions";
import { ensure, sealSecret, unsealSecret } from "../lib/core";
import { githubRepoSecretsClient } from "../lib/github";
import { apple, play } from "../schema";
import { getConnections } from "./internal";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const KEY_ID_RE = /^[A-Z0-9]{6,20}$/i;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

type ApplePayload = {
  issuerId: string;
  keyId: string;
  privateKey: string;
  p12?: string;
  password?: string;
  certificateId?: string;
};

const macosInput = v.object({
  p12: v.string(),
  password: v.string(),
  identity: v.string(),
  expiresAt: v.number(),
});

const appleSaveArgs = {
  issuerId: v.string(),
  keyId: v.string(),
  privateKey: v.string(),
  p12: v.optional(v.string()),
  password: v.optional(v.string()),
  certificateId: v.optional(v.string()),
  macos: v.optional(macosInput),
};

const appleSaveResult = v.object({ issuerId: v.string(), hasMacos: v.boolean() });
const playSaveResult = v.object({ clientEmail: v.string() });
const syncStoreResult = v.object({ synced: v.array(v.string()) });

const appleScope = (issuerId: string) => `apple:${issuerId}`;
const macosScope = (issuerId: string) => `apple:${issuerId}:macos`;
const playScope = (clientEmail: string) => `play:${clientEmail}`;

export const patchStore = internalMutation({
  args: {
    userId: v.id("users"),
    apple: v.optional(v.union(apple, v.null())),
    play: v.optional(v.union(play, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, apple: nextApple, play: nextPlay }) => {
    const existing = await getConnections(ctx, userId);
    const patch: { apple?: typeof existing extends null ? never : NonNullable<typeof existing>["apple"]; play?: typeof existing extends null ? never : NonNullable<typeof existing>["play"] } = {};
    if (nextApple !== undefined) patch.apple = nextApple === null ? undefined : nextApple;
    if (nextPlay !== undefined) patch.play = nextPlay === null ? undefined : nextPlay;
    if (existing) {
      await ctx.db.patch("connections", existing._id, patch);
    } else if (patch.apple || patch.play) {
      await ctx.db.insert("connections", { userId, ...patch });
    }
    return null;
  },
});

async function saveAppleImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: {
    issuerId: string;
    keyId: string;
    privateKey: string;
    p12?: string;
    password?: string;
    certificateId?: string;
    macos?: { p12: string; password: string; identity: string; expiresAt: number };
  },
): Promise<{ issuerId: string; hasMacos: boolean }> {
  const issuerId = input.issuerId.trim();
  const keyId = input.keyId.trim();
  const privateKey = input.privateKey.trim();
  const rawP12 = input.p12?.trim();
  const rawPassword = input.password;
  ensure(UUID_RE.test(issuerId), "App Store Connect issuerId must be a valid UUID.", 400);
  ensure(KEY_ID_RE.test(keyId), "App Store Connect keyId is invalid.", 400);
  ensure(privateKey.includes("PRIVATE KEY"), "App Store Connect privateKey must be a PEM key.", 400);
  if (rawP12 !== undefined || rawPassword !== undefined) {
    ensure(
      Boolean(rawP12 && rawP12.length >= 32 && rawPassword && rawPassword.length > 0),
      "Apple Distribution .p12 and password must both be provided together.",
      400,
    );
  }

  // Preserve existing .p12 / macOS identity if user updates only their App Store Connect API key.
  const existingConn = await ctx.runQuery(internal.connections.internal.get, { userId });
  let preservedP12 = rawP12;
  let preservedPassword = rawPassword;
  let preservedCertId = input.certificateId?.trim();
  if ((!preservedP12 || !preservedPassword) && existingConn?.apple?.issuerId === issuerId) {
    const prevRaw = await unsealSecret(userId, appleScope(issuerId), existingConn.apple.sealedCredentials);
    if (prevRaw) {
      const prev = JSON.parse(prevRaw) as ApplePayload;
      preservedP12 = preservedP12 ?? prev.p12;
      preservedPassword = preservedPassword ?? prev.password;
      preservedCertId = preservedCertId ?? prev.certificateId;
    }
  }

  const payload: ApplePayload = {
    issuerId,
    keyId,
    privateKey,
    ...(preservedP12 && preservedPassword ? { p12: preservedP12, password: preservedPassword } : {}),
    ...(preservedCertId ? { certificateId: preservedCertId } : {}),
  };
  const sealedCredentials = await sealSecret(userId, appleScope(issuerId), JSON.stringify(payload));
  let macos: { sealedIdentity: string; expiresAt: number } | undefined =
    existingConn?.apple?.issuerId === issuerId ? existingConn.apple.macos : undefined;
  if (input.macos) {
    ensure(input.macos.p12.trim().length >= 32 && input.macos.password.length > 0 && input.macos.identity.trim().length > 0, "Invalid macOS Developer ID identity.", 400);
    macos = {
      sealedIdentity: await sealSecret(
        userId,
        macosScope(issuerId),
        JSON.stringify({
          p12: input.macos.p12.trim(),
          password: input.macos.password,
          identity: input.macos.identity.trim(),
        }),
      ),
      expiresAt: input.macos.expiresAt,
    };
  }
  await ctx.runMutation(internal.connections.stores.patchStore, {
    userId,
    apple: { issuerId, sealedCredentials, ...(macos ? { macos } : {}) },
  });
  return { issuerId, hasMacos: Boolean(macos) };
}

async function savePlayImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  serviceAccountJson: string,
): Promise<{ clientEmail: string }> {
  const raw = serviceAccountJson.trim();
  let parsed: { type?: unknown; client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(raw) as { type?: unknown; client_email?: unknown; private_key?: unknown };
  } catch {
    throw new ConvexError("Google Play service account must be valid JSON.");
  }
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey = typeof parsed.private_key === "string" ? parsed.private_key : "";
  ensure(parsed.type === "service_account" && EMAIL_RE.test(clientEmail) && privateKey.includes("PRIVATE KEY"), "Invalid Google Play service account JSON.", 400);

  const sealedCredentials = await sealSecret(userId, playScope(clientEmail), raw);
  await ctx.runMutation(internal.connections.stores.patchStore, {
    userId,
    play: { clientEmail, sealedCredentials },
  });
  return { clientEmail };
}

export const saveAppleForUser = internalAction({
  args: { userId: v.id("users"), ...appleSaveArgs },
  returns: appleSaveResult,
  handler: (ctx, { userId, ...input }) => saveAppleImpl(ctx, userId, input),
});

export const saveApple = action({
  args: appleSaveArgs,
  returns: appleSaveResult,
  handler: async (ctx, input) => saveAppleImpl(ctx, await requireUserId(ctx), input),
});

export const savePlayForUser = internalAction({
  args: { userId: v.id("users"), serviceAccountJson: v.string() },
  returns: playSaveResult,
  handler: (ctx, { userId, serviceAccountJson }) => savePlayImpl(ctx, userId, serviceAccountJson),
});

export const savePlay = action({
  args: { serviceAccountJson: v.string() },
  returns: playSaveResult,
  handler: async (ctx, { serviceAccountJson }) => savePlayImpl(ctx, await requireUserId(ctx), serviceAccountJson),
});

export const disconnect = mutation({
  args: { store: v.union(v.literal("apple"), v.literal("play")) },
  returns: v.null(),
  handler: async (ctx, { store }) => {
    const userId = await requireUserId(ctx);
    const existing = await getConnections(ctx, userId);
    if (!existing) return null;
    await ctx.db.patch("connections", existing._id, store === "apple" ? { apple: undefined } : { play: undefined });
    return null;
  },
});

export async function resolveStorePublishingCredentials(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<{
  apple?: { issuerId: string; keyId: string; privateKey: string };
  play?: { clientEmail: string; serviceAccountJson: string };
}> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (!saved) return {};
  const result: {
    apple?: { issuerId: string; keyId: string; privateKey: string };
    play?: { clientEmail: string; serviceAccountJson: string };
  } = {};

  if (saved.apple) {
    const raw = await unsealSecret(userId, appleScope(saved.apple.issuerId), saved.apple.sealedCredentials);
    ensure(raw, "Could not decrypt saved Apple App Store Connect credentials.", 500);
    const parsed = JSON.parse(raw) as ApplePayload;
    result.apple = {
      issuerId: parsed.issuerId,
      keyId: parsed.keyId,
      privateKey: parsed.privateKey,
    };
  }

  if (saved.play) {
    const raw = await unsealSecret(userId, playScope(saved.play.clientEmail), saved.play.sealedCredentials);
    ensure(raw, "Could not decrypt saved Google Play credentials.", 500);
    result.play = {
      clientEmail: saved.play.clientEmail,
      serviceAccountJson: raw,
    };
  }

  return result;
}

export async function resolveStoreGithubEntries(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<Array<{ name: string; value: string }>> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (!saved) return [];
  const entries: Array<{ name: string; value: string }> = [];

  if (saved.apple) {
    const raw = await unsealSecret(userId, appleScope(saved.apple.issuerId), saved.apple.sealedCredentials);
    ensure(raw, "Could not decrypt saved Apple App Store Connect credentials.", 500);
    const parsed = JSON.parse(raw) as ApplePayload;
    entries.push(
      { name: "APP_STORE_CONNECT_ISSUER_ID", value: parsed.issuerId },
      { name: "APP_STORE_CONNECT_KEY_ID", value: parsed.keyId },
      { name: "APP_STORE_CONNECT_PRIVATE_KEY", value: parsed.privateKey },
    );
    if (parsed.p12 && parsed.password) {
      entries.push(
        { name: "IOS_DISTRIBUTION_P12_BASE64", value: parsed.p12 },
        { name: "IOS_DISTRIBUTION_P12_PASSWORD", value: parsed.password },
      );
    }
  }

  if (saved.play) {
    const raw = await unsealSecret(userId, playScope(saved.play.clientEmail), saved.play.sealedCredentials);
    ensure(raw, "Could not decrypt saved Google Play credentials.", 500);
    entries.push({ name: "GOOGLE_PLAY_SERVICE_ACCOUNT", value: raw });
  }

  return entries;
}

async function syncToAppImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<{ synced: string[] }> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const entries = await resolveStoreGithubEntries(ctx, userId);
  if (!entries.length) return { synced: [] };

  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const installationId =
    app.githubInstallationId ??
    (saved?.github && saved.github.owner.toLowerCase() === app.githubOwner.toLowerCase()
      ? saved.github.installationId
      : undefined);
  ensure(installationId, `Connect GitHub for ${app.githubOwner} to sync store secrets.`, 400);

  const gh = await githubRepoSecretsClient(app.githubOwner, installationId);
  const publicKey = await gh.getRepoPublicKey(app.githubRepoName);
  const encrypted: Array<{ name: string; encryptedValue: string }> = await ctx.runAction(
    internal.lib.secretsNode.sealGithubSecrets,
    {
      publicKey: publicKey.key,
      entries,
    },
  );
  await Promise.all(
    encrypted.map((s) => gh.putRepoSecret(app.githubRepoName, s.name, s.encryptedValue, publicKey.key_id)),
  );
  return { synced: encrypted.map((s) => s.name) };
}

export const syncToAppForUser = platform.internalAction({
  platforms: true,
  description: "Sync your saved Apple TestFlight and Google Play Testing account credentials to an app's GitHub repository.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: syncStoreResult,
  handler: (ctx, { userId, appId }): Promise<{ synced: string[] }> => syncToAppImpl(ctx, userId, appId),
});

export const syncToApp = action({
  args: { appId: v.id("apps") },
  returns: syncStoreResult,
  handler: async (ctx, { appId }): Promise<{ synced: string[] }> =>
    syncToAppImpl(ctx, await requireUserId(ctx), appId),
});

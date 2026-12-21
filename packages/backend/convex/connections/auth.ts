import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v } from "convex/values";
import { internal } from "../_generated/api";
import type { Doc, Id } from "../_generated/dataModel";
import { action, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { internalMutation, platform } from "../functions";
import { ensure, sealSecret, unsealSecret } from "../lib/core";
import { appleAuth, googleAuth } from "../schema";
import { getConnections } from "./internal";

const TEAM_OR_KEY_ID_RE = /^[A-Z0-9]{10}$/;
const SERVICES_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{2,149}$/;
const PEM_HEADER = "-----BEGIN PRIVATE KEY-----";
const PEM_FOOTER = "-----END PRIVATE KEY-----";

export const appleAuthScope = (keyId: string) => `appleAuth:${keyId}`;
export const googleAuthScope = (clientId: string) => `googleAuth:${clientId}`;

export function extractAppleKeyIdFromFilename(fileName?: string): string | undefined {
  if (!fileName) return undefined;
  const base = fileName.trim().split(/[/\\]/).pop() ?? "";
  const match = /^AuthKey_([A-Z0-9]{10})\.p8$/i.exec(base);
  return match?.[1]?.toUpperCase();
}

export function normalizeApplePrivateKey(raw: string): string {
  const unescaped = raw.trim().replace(/\\n/g, "\n");
  ensure(unescaped.length >= 40, "Apple Sign-In private key (.p8) is required.", 400);
  if (unescaped.includes(PEM_HEADER)) {
    ensure(unescaped.includes(PEM_FOOTER), "Apple Sign-In private key PEM is incomplete.", 400);
    return unescaped;
  }
  const compact = unescaped.replace(/\s+/g, "");
  ensure(/^[A-Za-z0-9+/=]{40,}$/.test(compact), "Apple Sign-In private key must be a valid .p8 PEM or base64 key.", 400);
  return `${PEM_HEADER}\n${compact}\n${PEM_FOOTER}`;
}

export function normalizeServicesId(raw?: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  ensure(
    SERVICES_ID_RE.test(trimmed) && trimmed.includes("."),
    "Apple Services ID must be a reverse-domain identifier like dev.myapp.auth.",
    400,
  );
  return trimmed;
}

export function parseGoogleClientSecretJson(raw: string): { clientId: string; clientSecret: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch {
    throw new ConvexError("Google OAuth JSON must be valid JSON (downloaded from Google Cloud Console).");
  }
  const obj = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : null;
  const block =
    (obj?.web && typeof obj.web === "object" ? (obj.web as Record<string, unknown>) : null) ??
    (obj?.installed && typeof obj.installed === "object" ? (obj.installed as Record<string, unknown>) : null) ??
    obj;
  const clientId = typeof block?.client_id === "string" ? block.client_id.trim() : "";
  const clientSecret = typeof block?.client_secret === "string" ? block.client_secret.trim() : "";
  ensure(
    clientId.length >= 8 && clientSecret.length >= 8,
    "Google OAuth JSON must include web.client_id and web.client_secret.",
    400,
  );
  return { clientId, clientSecret };
}

export const presentedAuthDetails = v.object({
  appleAuth: v.union(
    v.object({
      teamId: v.string(),
      keyId: v.string(),
      defaultServicesId: v.optional(v.string()),
      updatedAt: v.number(),
    }),
    v.null(),
  ),
  googleAuth: v.union(
    v.object({
      clientId: v.string(),
      updatedAt: v.number(),
    }),
    v.null(),
  ),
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
  updatedAt: v.number(),
});

const saveGoogleAuthArgs = {
  clientId: v.optional(v.string()),
  clientSecret: v.optional(v.string()),
  clientSecretJson: v.optional(v.string()),
};

const saveGoogleAuthResult = v.object({
  clientId: v.string(),
  updatedAt: v.number(),
});

export const patchAuth = internalMutation({
  args: {
    userId: v.id("users"),
    appleAuth: v.optional(v.union(appleAuth, v.null())),
    googleAuth: v.optional(v.union(googleAuth, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appleAuth: nextApple, googleAuth: nextGoogle }) => {
    const existing = await getConnections(ctx, userId);
    const patch: {
      appleAuth?: Doc<"connections">["appleAuth"];
      googleAuth?: Doc<"connections">["googleAuth"];
    } = {};
    if (nextApple !== undefined) patch.appleAuth = nextApple === null ? undefined : nextApple;
    if (nextGoogle !== undefined) patch.googleAuth = nextGoogle === null ? undefined : nextGoogle;
    if (existing) {
      await ctx.db.patch("connections", existing._id, patch);
    } else if (patch.appleAuth || patch.googleAuth) {
      await ctx.db.insert("connections", { userId, ...patch });
    }
    return null;
  },
});

async function readAuthDetails(ctx: QueryCtx, userId: Id<"users">) {
  const saved = await ctx.db
    .query("connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
  return {
    appleAuth: saved?.appleAuth
      ? {
          teamId: saved.appleAuth.teamId,
          keyId: saved.appleAuth.keyId,
          ...(saved.appleAuth.defaultServicesId ? { defaultServicesId: saved.appleAuth.defaultServicesId } : {}),
          updatedAt: saved.appleAuth.updatedAt,
        }
      : null,
    googleAuth: saved?.googleAuth
      ? {
          clientId: saved.googleAuth.clientId,
          updatedAt: saved.googleAuth.updatedAt,
        }
      : null,
  };
}

export const details = query({
  args: {},
  returns: presentedAuthDetails,
  handler: async (ctx) => {
    const userId = await getAuthUserId(ctx);
    return userId ? readAuthDetails(ctx, userId) : { appleAuth: null, googleAuth: null };
  },
});

export const detailsForUser = platform.internalQuery({
  platforms: true,
  description: "View saved account-level Sign in with Apple and Google OAuth defaults (metadata only, no secrets).",
  args: { userId: v.id("users") },
  returns: presentedAuthDetails,
  handler: (ctx, { userId }) => readAuthDetails(ctx, userId),
});

type SaveAppleAuthResult = {
  teamId: string;
  keyId: string;
  defaultServicesId?: string;
  updatedAt: number;
};

type SaveGoogleAuthResult = {
  clientId: string;
  updatedAt: number;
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
  const existing: Doc<"connections"> | null = await ctx.runQuery(internal.connections.internal.get, { userId });
  const prev = existing?.appleAuth;

  const teamId = (input.teamId?.trim() || prev?.teamId || "").toUpperCase();
  ensure(TEAM_OR_KEY_ID_RE.test(teamId), "Apple Team ID must be a 10-character alphanumeric ID (e.g. XP9JVYA69J).", 400);

  const parsedFromFile = extractAppleKeyIdFromFilename(input.fileName);
  const keyId = (input.keyId?.trim() || parsedFromFile || prev?.keyId || "").toUpperCase();
  ensure(
    TEAM_OR_KEY_ID_RE.test(keyId),
    "Apple Sign-In Key ID must be 10 alphanumeric characters (or upload AuthKey_<KEY_ID>.p8 to auto-fill).",
    400,
  );

  let sealedPrivateKey: string;
  if (input.privateKey?.trim()) {
    const pem = normalizeApplePrivateKey(input.privateKey);
    sealedPrivateKey = await sealSecret(userId, appleAuthScope(keyId), pem);
  } else if (prev && prev.keyId === keyId) {
    sealedPrivateKey = prev.sealedPrivateKey;
  } else {
    throw new ConvexError("Provide the Sign in with Apple .p8 private key contents.");
  }

  const defaultServicesId =
    input.defaultServicesId !== undefined ? normalizeServicesId(input.defaultServicesId) : prev?.defaultServicesId;
  const updatedAt = Date.now();

  await ctx.runMutation(internal.connections.auth.patchAuth, {
    userId,
    appleAuth: {
      teamId,
      keyId,
      ...(defaultServicesId ? { defaultServicesId } : {}),
      sealedPrivateKey,
      updatedAt,
    },
  });

  return {
    teamId,
    keyId,
    ...(defaultServicesId ? { defaultServicesId } : {}),
    updatedAt,
  };
}

async function saveGoogleAuthImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  input: { clientId?: string; clientSecret?: string; clientSecretJson?: string },
): Promise<SaveGoogleAuthResult> {
  let clientId = input.clientId?.trim() ?? "";
  let clientSecret = input.clientSecret?.trim() ?? "";
  if (input.clientSecretJson?.trim()) {
    const parsed = parseGoogleClientSecretJson(input.clientSecretJson);
    clientId = clientId || parsed.clientId;
    clientSecret = clientSecret || parsed.clientSecret;
  }
  ensure(clientId.length >= 8, "Google OAuth Client ID is required.", 400);
  ensure(clientSecret.length >= 8, "Google OAuth Client Secret is required.", 400);

  const sealedClientSecret = await sealSecret(userId, googleAuthScope(clientId), clientSecret);
  const updatedAt = Date.now();
  await ctx.runMutation(internal.connections.auth.patchAuth, {
    userId,
    googleAuth: { clientId, sealedClientSecret, updatedAt },
  });
  return { clientId, updatedAt };
}

export const saveAppleAuth = action({
  args: saveAppleAuthArgs,
  returns: saveAppleAuthResult,
  handler: async (ctx, input): Promise<SaveAppleAuthResult> =>
    saveAppleAuthImpl(ctx, await requireUserId(ctx), input),
});

export const saveAppleAuthForUser = platform.internalAction({
  platforms: true,
  description:
    "Save account-level Sign in with Apple credentials (Team ID, Key ID, .p8 private key, and optional default Services ID) to reuse across all your apps.",
  args: { userId: v.id("users"), ...saveAppleAuthArgs },
  returns: saveAppleAuthResult,
  handler: (ctx, { userId, ...input }): Promise<SaveAppleAuthResult> =>
    saveAppleAuthImpl(ctx, userId, input),
});

export const saveGoogleAuth = action({
  args: saveGoogleAuthArgs,
  returns: saveGoogleAuthResult,
  handler: async (ctx, input): Promise<SaveGoogleAuthResult> =>
    saveGoogleAuthImpl(ctx, await requireUserId(ctx), input),
});

export const saveGoogleAuthForUser = platform.internalAction({
  platforms: true,
  description:
    "Save account-level Google OAuth defaults (from Google Cloud client_secret.json or Client ID + Secret) to reuse across your apps.",
  args: { userId: v.id("users"), ...saveGoogleAuthArgs },
  returns: saveGoogleAuthResult,
  handler: (ctx, { userId, ...input }): Promise<SaveGoogleAuthResult> =>
    saveGoogleAuthImpl(ctx, userId, input),
});

export const disconnect = action({
  args: { provider: v.union(v.literal("apple"), v.literal("google")) },
  returns: v.null(),
  handler: async (ctx, { provider }) => {
    const userId = await requireUserId(ctx);
    await ctx.runMutation(internal.connections.auth.patchAuth, {
      userId,
      ...(provider === "apple" ? { appleAuth: null } : { googleAuth: null }),
    });
    return null;
  },
});

export const disconnectForUser = platform.internalAction({
  platforms: true,
  description: "Remove saved account-level Apple or Google OAuth defaults from Connections.",
  args: { userId: v.id("users"), provider: v.union(v.literal("apple"), v.literal("google")) },
  returns: v.null(),
  handler: async (ctx, { userId, provider }) => {
    await ctx.runMutation(internal.connections.auth.patchAuth, {
      userId,
      ...(provider === "apple" ? { appleAuth: null } : { googleAuth: null }),
    });
    return null;
  },
});

export async function resolveAccountAppleAuth(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<{ teamId: string; keyId: string; privateKey: string; defaultServicesId?: string } | null> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (!saved?.appleAuth) return null;
  const privateKey = await unsealSecret(
    userId,
    appleAuthScope(saved.appleAuth.keyId),
    saved.appleAuth.sealedPrivateKey,
  );
  ensure(privateKey, "Could not decrypt saved account Sign in with Apple key.", 500);
  return {
    teamId: saved.appleAuth.teamId,
    keyId: saved.appleAuth.keyId,
    privateKey,
    ...(saved.appleAuth.defaultServicesId ? { defaultServicesId: saved.appleAuth.defaultServicesId } : {}),
  };
}

export async function resolveAccountGoogleAuth(
  ctx: ActionCtx,
  userId: Id<"users">,
): Promise<{ clientId: string; clientSecret: string } | null> {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (!saved?.googleAuth) return null;
  const clientSecret = await unsealSecret(
    userId,
    googleAuthScope(saved.googleAuth.clientId),
    saved.googleAuth.sealedClientSecret,
  );
  ensure(clientSecret, "Could not decrypt saved account Google OAuth secret.", 500);
  return {
    clientId: saved.googleAuth.clientId,
    clientSecret,
  };
}

export async function resolveAuthConvexEntries(
  ctx: ActionCtx,
  userId: Id<"users">,
  app: Pick<Doc<"apps">, "_id" | "authSettings">,
  existingAppSecretNames?: Set<string>,
): Promise<Array<{ name: string; value: string }>> {
  const entries: Array<{ name: string; value: string }> = [];
  const settings = app.authSettings;
  if (!settings) return entries;

  if (settings.appleEnabled) {
    const accountApple = await resolveAccountAppleAuth(ctx, userId);
    const servicesId = settings.appleServicesId?.trim() || accountApple?.defaultServicesId;
    if (accountApple && servicesId) {
      if (!existingAppSecretNames?.has("AUTH_APPLE_CLIENT_ID")) {
        entries.push({ name: "AUTH_APPLE_CLIENT_ID", value: servicesId });
      }
      if (!existingAppSecretNames?.has("AUTH_APPLE_TEAM_ID")) {
        entries.push({ name: "AUTH_APPLE_TEAM_ID", value: accountApple.teamId });
      }
      if (!existingAppSecretNames?.has("AUTH_APPLE_KEY_ID")) {
        entries.push({ name: "AUTH_APPLE_KEY_ID", value: accountApple.keyId });
      }
      if (!existingAppSecretNames?.has("AUTH_APPLE_PRIVATE_KEY")) {
        entries.push({ name: "AUTH_APPLE_PRIVATE_KEY", value: accountApple.privateKey });
      }
    }
  }

  if (settings.googleEnabled && settings.googleMode !== "custom") {
    const accountGoogle = await resolveAccountGoogleAuth(ctx, userId);
    if (accountGoogle) {
      if (!existingAppSecretNames?.has("AUTH_GOOGLE_CLIENT_ID")) {
        entries.push({ name: "AUTH_GOOGLE_CLIENT_ID", value: accountGoogle.clientId });
      }
      if (!existingAppSecretNames?.has("AUTH_GOOGLE_CLIENT_SECRET")) {
        entries.push({ name: "AUTH_GOOGLE_CLIENT_SECRET", value: accountGoogle.clientSecret });
      }
    }
  }

  return entries;
}

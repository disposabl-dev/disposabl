import { v } from "convex/values";
import type { Doc, Id } from "../../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../../_generated/server";
import { internal } from "../../_generated/api";
import { getOwnedApp } from "../../apps/internal";
import { internalMutation, internalQuery } from "../../functions";
import { ensure, unsealSecret } from "../../lib/core";
import { v2ConnectionFlow } from "../../machines";
import schema, {
  secretTarget,
  v2AndroidKeystore,
  v2Apple,
  v2AppleAuth,
  v2Convex,
  v2Github,
  v2GoogleAuth,
  v2Play,
} from "../../schema";
import { parseJsonObject, V2_SCOPES } from "./helpers";

export async function getV2Connections(ctx: QueryCtx, userId: Id<"users">) {
  ensure(await ctx.db.get("users", userId), "Account unavailable.");
  return ctx.db
    .query("v2Connections")
    .withIndex("by_userId", (q) => q.eq("userId", userId))
    .unique();
}

export async function getV2AppConnection(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  return ctx.db
    .query("v2AppConnections")
    .withIndex("by_appId", (q) => q.eq("appId", appId))
    .unique();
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

export const patchAccount = internalMutation({
  args: {
    userId: v.id("users"),
    github: v.optional(v.union(v2Github, v.null())),
    convex: v.optional(v.union(v2Convex, v.null())),
    appleAuth: v.optional(v.union(v2AppleAuth, v.null())),
    googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    apple: v.optional(v.union(v2Apple, v.null())),
    play: v.optional(v.union(v2Play, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, github, convex, appleAuth, googleAuth, apple, play }) => {
    const existing = await getV2Connections(ctx, userId);
    const patch: Partial<Omit<Doc<"v2Connections">, "_id" | "_creationTime" | "userId">> = {};
    if (github !== undefined) patch.github = github === null ? undefined : github;
    if (convex !== undefined) patch.convex = convex === null ? undefined : convex;
    if (appleAuth !== undefined) patch.appleAuth = appleAuth === null ? undefined : appleAuth;
    if (googleAuth !== undefined) patch.googleAuth = googleAuth === null ? undefined : googleAuth;
    if (apple !== undefined) patch.apple = apple === null ? undefined : apple;
    if (play !== undefined) patch.play = play === null ? undefined : play;

    if (existing) {
      await ctx.db.patch("v2Connections", existing._id, patch);
    } else if (Object.values(patch).some((val) => val !== undefined)) {
      await ctx.db.insert("v2Connections", { userId, ...patch });
    }
    return null;
  },
});

/**
 * Atomic fill-if-empty account patch used by migration so concurrent user saves are never overwritten.
 */
export const patchAccountIfEmpty = internalMutation({
  args: {
    userId: v.id("users"),
    github: v.optional(v2Github),
    convex: v.optional(v2Convex),
    appleAuth: v.optional(v2AppleAuth),
    googleAuth: v.optional(v2GoogleAuth),
    apple: v.optional(v2Apple),
    play: v.optional(v2Play),
  },
  returns: v.array(v.string()),
  handler: async (ctx, { userId, github, convex, appleAuth, googleAuth, apple, play }) => {
    const existing = await getV2Connections(ctx, userId);
    const patch: Partial<Omit<Doc<"v2Connections">, "_id" | "_creationTime" | "userId">> = {};
    const written: string[] = [];

    if (github !== undefined && !existing?.github) {
      patch.github = github;
      written.push("github");
    }
    if (convex !== undefined && !existing?.convex) {
      patch.convex = convex;
      written.push("convex");
    }
    if (appleAuth !== undefined && !existing?.appleAuth) {
      patch.appleAuth = appleAuth;
      written.push("appleAuth");
    }
    if (googleAuth !== undefined && !existing?.googleAuth) {
      patch.googleAuth = googleAuth;
      written.push("googleAuth");
    }
    if (apple !== undefined && !existing?.apple) {
      patch.apple = apple;
      written.push("apple");
    }
    if (play !== undefined && !existing?.play) {
      patch.play = play;
      written.push("play");
    }

    if (written.length > 0) {
      if (existing) {
        await ctx.db.patch("v2Connections", existing._id, patch);
      } else {
        await ctx.db.insert("v2Connections", { userId, ...patch });
      }
    }
    return written;
  },
});

export const updateGithubTokens = internalMutation({
  args: {
    userId: v.id("users"),
    installationId: v.string(),
    userToken: v.string(),
    refreshToken: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, installationId, userToken, refreshToken }) => {
    const saved = await getV2Connections(ctx, userId);
    if (saved?.github?.installationId === installationId) {
      await ctx.db.patch("v2Connections", saved._id, {
        github: { ...saved.github, userToken, refreshToken },
      });
    }
    return null;
  },
});

export const patchApp = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    appleServicesId: v.optional(v.union(v.string(), v.null())),
    googleAuth: v.optional(v.union(v2GoogleAuth, v.null())),
    androidKeystore: v.optional(v.union(v2AndroidKeystore, v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, appleServicesId, googleAuth, androidKeystore }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db
      .query("v2AppConnections")
      .withIndex("by_appId", (q) => q.eq("appId", appId))
      .unique();
    const patch: Partial<Omit<Doc<"v2AppConnections">, "_id" | "_creationTime" | "appId">> = {};
    if (appleServicesId !== undefined) patch.appleServicesId = appleServicesId === null ? undefined : appleServicesId;
    if (googleAuth !== undefined) patch.googleAuth = googleAuth === null ? undefined : googleAuth;
    if (androidKeystore !== undefined) patch.androidKeystore = androidKeystore === null ? undefined : androidKeystore;

    if (existing) {
      const merged = {
        appleServicesId: "appleServicesId" in patch ? patch.appleServicesId : existing.appleServicesId,
        googleAuth: "googleAuth" in patch ? patch.googleAuth : existing.googleAuth,
        androidKeystore: "androidKeystore" in patch ? patch.androidKeystore : existing.androidKeystore,
      };
      if (
        merged.appleServicesId === undefined &&
        merged.googleAuth === undefined &&
        merged.androidKeystore === undefined
      ) {
        await ctx.db.delete("v2AppConnections", existing._id);
      } else {
        await ctx.db.patch("v2AppConnections", existing._id, patch);
      }
    } else if (Object.values(patch).some((val) => val !== undefined)) {
      await ctx.db.insert("v2AppConnections", { appId, ...patch });
    }
    return null;
  },
});

/**
 * Atomic fill-if-empty app connection patch used by migration so concurrent user saves are never overwritten.
 */
export const patchAppIfEmpty = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    appleServicesId: v.optional(v.string()),
    googleAuth: v.optional(v2GoogleAuth),
    androidKeystore: v.optional(v2AndroidKeystore),
  },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, appleServicesId, googleAuth, androidKeystore }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db
      .query("v2AppConnections")
      .withIndex("by_appId", (q) => q.eq("appId", appId))
      .unique();
    const patch: Partial<Omit<Doc<"v2AppConnections">, "_id" | "_creationTime" | "appId">> = {};
    if (appleServicesId !== undefined && existing?.appleServicesId === undefined) {
      patch.appleServicesId = appleServicesId;
    }
    if (googleAuth !== undefined && existing?.googleAuth === undefined) {
      patch.googleAuth = googleAuth;
    }
    if (androidKeystore !== undefined && existing?.androidKeystore === undefined) {
      patch.androidKeystore = androidKeystore;
    }
    if (Object.keys(patch).length === 0) return false;
    if (existing) {
      await ctx.db.patch("v2AppConnections", existing._id, patch);
    } else {
      await ctx.db.insert("v2AppConnections", { appId, ...patch });
    }
    return true;
  },
});

export const listAppSecretsRaw = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(schema.doc("v2AppSecrets")),
  handler: async (ctx, { userId, appId }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return [];
    return ctx.db
      .query("v2AppSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
      .collect();
  },
});

export const getAppSecretRaw = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps"), name: v.string() },
  returns: v.union(schema.doc("v2AppSecrets"), v.null()),
  handler: async (ctx, { userId, appId, name }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return null;
    return ctx.db
      .query("v2AppSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name))
      .unique();
  },
});

export const upsertAppSecrets = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    rows: v.array(
      v.object({
        name: v.string(),
        value: v.string(),
        target: secretTarget,
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    for (const row of rows) {
      const existing = await ctx.db
        .query("v2AppSecrets")
        .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name))
        .unique();
      if (existing) {
        await ctx.db.patch("v2AppSecrets", existing._id, {
          value: row.value,
          target: row.target,
        });
      } else {
        await ctx.db.insert("v2AppSecrets", {
          appId,
          name: row.name,
          value: row.value,
          target: row.target,
        });
      }
    }
    return null;
  },
});

/**
 * Atomic insert-if-missing custom secrets used by migration so newer secrets are never overwritten.
 */
export const insertAppSecretsIfMissing = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    rows: v.array(
      v.object({
        name: v.string(),
        value: v.string(),
        target: secretTarget,
      }),
    ),
  },
  returns: v.number(),
  handler: async (ctx, { userId, appId, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    let inserted = 0;
    for (const row of rows) {
      const existing = await ctx.db
        .query("v2AppSecrets")
        .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name))
        .unique();
      if (!existing) {
        await ctx.db.insert("v2AppSecrets", {
          appId,
          name: row.name,
          value: row.value,
          target: row.target,
        });
        inserted++;
      }
    }
    return inserted;
  },
});

export const deleteAppSecret = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), name: v.string() },
  returns: v.union(secretTarget, v.null()),
  handler: async (ctx, { userId, appId, name }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db
      .query("v2AppSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name))
      .unique();
    if (!existing) return null;
    await ctx.db.delete("v2AppSecrets", existing._id);
    return existing.target;
  },
});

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

export const disconnectAccount = internalMutation({
  args: { userId: v.id("users"), slot: disconnectSlot },
  returns: v.null(),
  handler: async (ctx, { userId, slot }) => {
    const saved = await getV2Connections(ctx, userId);
    // Supersede active OAuth flows atomically even when no connection row exists yet so in-flight callbacks cannot reconnect.
    if (slot === "github" || slot === "convex") {
      for (const kind of ["pending", "claimed"] as const) {
        const active = await ctx.db
          .query("v2ConnectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) =>
            q.eq("userId", userId).eq("provider", slot).eq("state.kind", kind),
          )
          .collect();
        for (const flow of active) {
          await v2ConnectionFlow.trySend(ctx, flow._id, { type: "SUPERSEDE" });
        }
      }
    }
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
  },
});

export const purgeApp = internalMutation({
  args: { appId: v.id("apps") },
  returns: v.null(),
  handler: async (ctx, { appId }) => {
    const [appConns, secrets] = await Promise.all([
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    ]);
    await Promise.all([
      ...appConns.map((r) => ctx.db.delete("v2AppConnections", r._id)),
      ...secrets.map((r) => ctx.db.delete("v2AppSecrets", r._id)),
    ]);
    return null;
  },
});

export const purgeUser = internalMutation({
  args: { userId: v.id("users") },
  returns: v.null(),
  handler: async (ctx, { userId }) => {
    for (const provider of ["github", "convex"] as const) {
      for (const kind of ["pending", "claimed", "completed", "superseded", "expired"] as const) {
        const flows = await ctx.db
          .query("v2ConnectionFlows")
          .withIndex("by_userId_and_provider_and_state", (q) =>
            q.eq("userId", userId).eq("provider", provider).eq("state.kind", kind),
          )
          .collect();
        for (const flow of flows) {
          await v2ConnectionFlow.purge(ctx, flow._id, { force: true });
        }
      }
    }
    const conns = await ctx.db
      .query("v2Connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    await Promise.all(conns.map((r) => ctx.db.delete("v2Connections", r._id)));
    return null;
  },
});

// --- Action-side runtime credential resolvers ---

export type ResolvedAppleStore = {
  issuerId: string;
  keyId: string;
  apiKey: string;
  iosCert?: { sha1: string; expiresAt: number; p12: string; password: string };
  macosCert?: { identity: string; expiresAt: number; p12: string; password: string };
};

export async function resolveAppleStore(
  ctx: ActionCtx,
  userId: Id<"users">,
  account?: Doc<"v2Connections"> | null,
): Promise<ResolvedAppleStore | null> {
  const saved = account !== undefined ? account : await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  if (!saved?.apple) return null;

  const apiKey = await unsealSecret(userId, V2_SCOPES.appleApiKey, saved.apple.apiKey);
  ensure(apiKey, "Could not decrypt saved Apple App Store Connect API key.", 500);

  let iosCert: ResolvedAppleStore["iosCert"];
  if (saved.apple.iosCert) {
    const raw = await unsealSecret(userId, V2_SCOPES.appleIosCert, saved.apple.iosCert.p12);
    const parsed = parseJsonObject<{ p12: string; password: string }>(
      raw,
      "Could not decrypt saved iOS Distribution certificate.",
    );
    iosCert = {
      sha1: saved.apple.iosCert.sha1,
      expiresAt: saved.apple.iosCert.expiresAt,
      p12: parsed.p12,
      password: parsed.password,
    };
  }

  let macosCert: ResolvedAppleStore["macosCert"];
  if (saved.apple.macosCert) {
    const raw = await unsealSecret(userId, V2_SCOPES.appleMacosCert, saved.apple.macosCert.p12);
    const parsed = parseJsonObject<{ p12: string; password: string }>(
      raw,
      "Could not decrypt saved macOS Developer ID certificate.",
    );
    macosCert = {
      identity: saved.apple.macosCert.identity,
      expiresAt: saved.apple.macosCert.expiresAt,
      p12: parsed.p12,
      password: parsed.password,
    };
  }

  return {
    issuerId: saved.apple.issuerId,
    keyId: saved.apple.keyId,
    apiKey,
    ...(iosCert ? { iosCert } : {}),
    ...(macosCert ? { macosCert } : {}),
  };
}

export async function resolvePlayStore(
  ctx: ActionCtx,
  userId: Id<"users">,
  account?: Doc<"v2Connections"> | null,
): Promise<{ clientEmail: string; serviceAccount: string } | null> {
  const saved = account !== undefined ? account : await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  if (!saved?.play) return null;
  const serviceAccount = await unsealSecret(userId, V2_SCOPES.play, saved.play.serviceAccount);
  ensure(serviceAccount, "Could not decrypt saved Google Play service account.", 500);
  return { clientEmail: saved.play.clientEmail, serviceAccount };
}

export async function resolveAppleAuth(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId?: Id<"apps">,
  account?: Doc<"v2Connections"> | null,
  appConn?: Doc<"v2AppConnections"> | null,
): Promise<{ teamId: string; keyId: string; privateKey: string; servicesId?: string } | null> {
  const saved = account !== undefined ? account : await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  if (!saved?.appleAuth) return null;
  const privateKey = await unsealSecret(userId, V2_SCOPES.appleAuth, saved.appleAuth.privateKey);
  ensure(privateKey, "Could not decrypt saved Sign in with Apple key.", 500);

  const resolvedAppConn =
    appConn !== undefined
      ? appConn
      : appId
        ? await ctx.runQuery(internal.v2.connections.internal.getApp, { userId, appId })
        : null;
  const servicesId = resolvedAppConn?.appleServicesId?.trim() || saved.appleAuth.defaultServicesId;
  return {
    teamId: saved.appleAuth.teamId,
    keyId: saved.appleAuth.keyId,
    privateKey,
    ...(servicesId ? { servicesId } : {}),
  };
}

export async function resolveGoogleAuth(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId?: Id<"apps">,
  account?: Doc<"v2Connections"> | null,
  appConn?: Doc<"v2AppConnections"> | null,
): Promise<{ clientId: string; clientSecret: string; source: "app" | "account" } | null> {
  const resolvedAppConn =
    appConn !== undefined
      ? appConn
      : appId
        ? await ctx.runQuery(internal.v2.connections.internal.getApp, { userId, appId })
        : null;

  if (appId && resolvedAppConn?.googleAuth) {
    const clientSecret = await unsealSecret(
      userId,
      V2_SCOPES.appGoogleAuth(appId),
      resolvedAppConn.googleAuth.clientSecret,
    );
    ensure(clientSecret, "Could not decrypt app Google OAuth secret.", 500);
    return { clientId: resolvedAppConn.googleAuth.clientId, clientSecret, source: "app" };
  }

  const saved = account !== undefined ? account : await ctx.runQuery(internal.v2.connections.internal.getAccount, { userId });
  if (!saved?.googleAuth) return null;
  const clientSecret = await unsealSecret(userId, V2_SCOPES.googleAuth, saved.googleAuth.clientSecret);
  ensure(clientSecret, "Could not decrypt saved account Google OAuth secret.", 500);
  return { clientId: saved.googleAuth.clientId, clientSecret, source: "account" };
}

export async function resolveAndroidKeystore(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  appConn?: Doc<"v2AppConnections"> | null,
): Promise<{ alias: string; base64: string; password: string } | null> {
  const resolved =
    appConn !== undefined ? appConn : await ctx.runQuery(internal.v2.connections.internal.getApp, { userId, appId });
  if (!resolved?.androidKeystore) return null;
  const raw = await unsealSecret(userId, V2_SCOPES.appAndroidKeystore(appId), resolved.androidKeystore.keystore);
  const parsed = parseJsonObject<{ base64: string; password: string }>(
    raw,
    "Could not decrypt saved Android upload keystore.",
  );
  return {
    alias: resolved.androidKeystore.alias,
    base64: parsed.base64,
    password: parsed.password,
  };
}

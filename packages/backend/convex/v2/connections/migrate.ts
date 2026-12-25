import { v } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { internalAction } from "../../_generated/server";
import { appleAuthScope, googleAuthScope } from "../../connections/auth";
import { internalQuery } from "../../functions";
import { appSecretScope, sealSecret, unsealSecret } from "../../lib/core";
import { fromLibConvex, fromLibGithub, V2_SCOPES } from "./helpers";

const SYSTEM_GENERATED_SECRET_NAMES = new Set([
  "CONVEX_DEPLOY_KEY",
  "CONVEX_DEPLOY_KEY_PREVIEW",
  "DISPOSABL_FEEDBACK_KEY",
  "OTA_SIGNING_KEY_PEM",
  "ANDROID_KEYSTORE_BASE64",
  "ANDROID_KEYSTORE_PASSWORD",
  "ANDROID_KEY_ALIAS",
  "AUTH_GOOGLE_CLIENT_ID",
  "AUTH_GOOGLE_CLIENT_SECRET",
  "AUTH_APPLE_CLIENT_ID",
  "AUTH_APPLE_TEAM_ID",
  "AUTH_APPLE_KEY_ID",
  "AUTH_APPLE_PRIVATE_KEY",
  "APP_STORE_CONNECT_ISSUER_ID",
  "APP_STORE_CONNECT_KEY_ID",
  "APP_STORE_CONNECT_PRIVATE_KEY",
  "IOS_DISTRIBUTION_P12_BASE64",
  "IOS_DISTRIBUTION_P12_PASSWORD",
]);

type LegacyApplePayload = {
  issuerId: string;
  keyId: string;
  privateKey: string;
  p12?: string;
  password?: string;
  certificateId?: string;
};

type LegacyMacosPayload = {
  p12: string;
  password: string;
  identity: string;
};

export const listUserApps = internalQuery({
  args: { userId: v.id("users") },
  returns: v.array(
    v.object({
      _id: v.id("apps"),
      authSettings: v.optional(
        v.object({
          appleEnabled: v.optional(v.boolean()),
          appleServicesId: v.optional(v.string()),
          googleEnabled: v.optional(v.boolean()),
          googleMode: v.optional(v.union(v.literal("account"), v.literal("custom"))),
        }),
      ),
    }),
  ),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .collect();
    return apps.map(({ _id, authSettings }) => ({
      _id,
      ...(authSettings ? { authSettings } : {}),
    }));
  },
});

/**
 * Idempotent migration from v1 (`connections`, `apps.authSettings`, `appSecrets`)
 * into v2 (`v2Connections`, `v2AppConnections`, `v2AppSecrets`).
 * Re-seals credentials under v2 AAD scopes without mutating or deleting v1 records.
 */
export const backfillUser = internalAction({
  args: { userId: v.id("users") },
  returns: v.object({
    migratedAccountSlots: v.array(v.string()),
    migratedApps: v.number(),
    migratedCustomSecrets: v.number(),
  }),
  handler: async (
    ctx,
    { userId },
  ): Promise<{
    migratedAccountSlots: string[];
    migratedApps: number;
    migratedCustomSecrets: number;
  }> => {
    const [v1Conn, existingV2]: [Doc<"connections"> | null, Doc<"v2Connections"> | null] = await Promise.all([
      ctx.runQuery(internal.connections.internal.get, { userId }),
      ctx.runQuery(internal.v2.connections.internal.getAccount, { userId }),
    ]);

    const migratedAccountSlots: string[] = [];
    const accountPatch: {
      github?: NonNullable<Doc<"v2Connections">["github"]>;
      convex?: NonNullable<Doc<"v2Connections">["convex"]>;
      appleAuth?: NonNullable<Doc<"v2Connections">["appleAuth"]>;
      googleAuth?: NonNullable<Doc<"v2Connections">["googleAuth"]>;
      apple?: NonNullable<Doc<"v2Connections">["apple"]>;
      play?: NonNullable<Doc<"v2Connections">["play"]>;
    } = {};

    if (v1Conn?.github && !existingV2?.github) {
      accountPatch.github = fromLibGithub(v1Conn.github);
      migratedAccountSlots.push("github");
    }

    if (v1Conn?.convex && !existingV2?.convex) {
      accountPatch.convex = fromLibConvex(v1Conn.convex);
      migratedAccountSlots.push("convex");
    }

    if (v1Conn?.appleAuth && !existingV2?.appleAuth) {
      const pem = await unsealSecret(
        userId,
        appleAuthScope(v1Conn.appleAuth.keyId),
        v1Conn.appleAuth.sealedPrivateKey,
      );
      if (pem) {
        accountPatch.appleAuth = {
          teamId: v1Conn.appleAuth.teamId,
          keyId: v1Conn.appleAuth.keyId,
          ...(v1Conn.appleAuth.defaultServicesId ? { defaultServicesId: v1Conn.appleAuth.defaultServicesId } : {}),
          privateKey: await sealSecret(userId, V2_SCOPES.appleAuth, pem),
        };
        migratedAccountSlots.push("appleAuth");
      }
    }

    if (v1Conn?.googleAuth && !existingV2?.googleAuth) {
      const secret = await unsealSecret(
        userId,
        googleAuthScope(v1Conn.googleAuth.clientId),
        v1Conn.googleAuth.sealedClientSecret,
      );
      if (secret) {
        accountPatch.googleAuth = {
          clientId: v1Conn.googleAuth.clientId,
          clientSecret: await sealSecret(userId, V2_SCOPES.googleAuth, secret),
        };
        migratedAccountSlots.push("googleAuth");
      }
    }

    if (v1Conn?.apple && !existingV2?.apple) {
      const rawApple = await unsealSecret(
        userId,
        `apple:${v1Conn.apple.issuerId}`,
        v1Conn.apple.sealedCredentials,
      );
      if (rawApple) {
        const parsed = JSON.parse(rawApple) as LegacyApplePayload;
        let iosCert: NonNullable<Doc<"v2Connections">["apple"]>["iosCert"];
        if (parsed.p12 && parsed.password) {
          const inspected = await ctx
            .runAction(internal.v2.connections.certNode.inspectP12, {
              p12Base64: parsed.p12,
              password: parsed.password,
            })
            .catch(() => null);
          iosCert = {
            sha1: inspected?.sha1 ?? "0000000000000000000000000000000000000000",
            expiresAt: inspected?.expiresAt ?? Date.now() + 365 * 86_400_000,
            p12: await sealSecret(
              userId,
              V2_SCOPES.appleIosCert,
              JSON.stringify({ p12: parsed.p12, password: parsed.password }),
            ),
          };
        }

        let macosCert: NonNullable<Doc<"v2Connections">["apple"]>["macosCert"];
        if (v1Conn.apple.macos) {
          const rawMacos = await unsealSecret(
            userId,
            `apple:${v1Conn.apple.issuerId}:macos`,
            v1Conn.apple.macos.sealedIdentity,
          );
          if (rawMacos) {
            const parsedMac = JSON.parse(rawMacos) as LegacyMacosPayload;
            macosCert = {
              identity: parsedMac.identity,
              expiresAt: v1Conn.apple.macos.expiresAt,
              p12: await sealSecret(
                userId,
                V2_SCOPES.appleMacosCert,
                JSON.stringify({ p12: parsedMac.p12, password: parsedMac.password }),
              ),
            };
          }
        }

        accountPatch.apple = {
          issuerId: parsed.issuerId,
          keyId: parsed.keyId,
          apiKey: await sealSecret(userId, V2_SCOPES.appleApiKey, parsed.privateKey),
          ...(iosCert ? { iosCert } : {}),
          ...(macosCert ? { macosCert } : {}),
        };
        migratedAccountSlots.push("apple");
      }
    }

    if (v1Conn?.play && !existingV2?.play) {
      const rawPlay = await unsealSecret(
        userId,
        `play:${v1Conn.play.clientEmail}`,
        v1Conn.play.sealedCredentials,
      );
      if (rawPlay) {
        accountPatch.play = {
          clientEmail: v1Conn.play.clientEmail,
          serviceAccount: await sealSecret(userId, V2_SCOPES.play, rawPlay),
        };
        migratedAccountSlots.push("play");
      }
    }

    if (migratedAccountSlots.length > 0) {
      await ctx.runMutation(internal.v2.connections.internal.patchAccount, {
        userId,
        ...accountPatch,
      });
    }

    // Migrate per-app overrides, Android upload keystores, and custom secrets.
    const apps = await ctx.runQuery(internal.v2.connections.migrate.listUserApps, { userId });
    let migratedApps = 0;
    let migratedCustomSecrets = 0;

    for (const app of apps) {
      const [v1Secrets, existingAppConn, existingV2Secrets] = await Promise.all([
        ctx.runQuery(internal.apps.secrets.listRaw, { userId, appId: app._id }),
        ctx.runQuery(internal.v2.connections.internal.getApp, { userId, appId: app._id }),
        ctx.runQuery(internal.v2.connections.internal.listAppSecretsRaw, { userId, appId: app._id }),
      ]);

      const unsealedByName = new Map<string, { value: string; target: "github" | "convex" | "both" }>();
      for (const row of v1Secrets) {
        const plain = await unsealSecret(userId, appSecretScope(app._id, row.name), row.sealedValue);
        if (plain !== null) {
          unsealedByName.set(row.name, { value: plain, target: row.target });
        }
      }

      const appPatch: {
        appleServicesId?: string;
        googleAuth?: { clientId: string; clientSecret: string };
        androidKeystore?: { alias: string; keystore: string };
      } = {};

      if (app.authSettings?.appleServicesId && !existingAppConn?.appleServicesId) {
        appPatch.appleServicesId = app.authSettings.appleServicesId;
      }

      const customGoogleId = unsealedByName.get("AUTH_GOOGLE_CLIENT_ID")?.value;
      const customGoogleSecret = unsealedByName.get("AUTH_GOOGLE_CLIENT_SECRET")?.value;
      if (customGoogleId && customGoogleSecret && !existingAppConn?.googleAuth) {
        appPatch.googleAuth = {
          clientId: customGoogleId,
          clientSecret: await sealSecret(userId, V2_SCOPES.appGoogleAuth(app._id), customGoogleSecret),
        };
      }

      const ksBase64 = unsealedByName.get("ANDROID_KEYSTORE_BASE64")?.value;
      const ksPassword = unsealedByName.get("ANDROID_KEYSTORE_PASSWORD")?.value;
      const ksAlias = unsealedByName.get("ANDROID_KEY_ALIAS")?.value;
      if (ksBase64 && ksPassword && ksAlias && !existingAppConn?.androidKeystore) {
        appPatch.androidKeystore = {
          alias: ksAlias,
          keystore: await sealSecret(
            userId,
            V2_SCOPES.appAndroidKeystore(app._id),
            JSON.stringify({ base64: ksBase64, password: ksPassword }),
          ),
        };
      }

      if (Object.keys(appPatch).length > 0) {
        await ctx.runMutation(internal.v2.connections.internal.patchApp, {
          userId,
          appId: app._id,
          ...appPatch,
        });
        migratedApps++;
      }

      const existingV2Names = new Set(existingV2Secrets.map((s: Doc<"v2AppSecrets">) => s.name));
      const customToInsert: Array<{ name: string; value: string; target: "github" | "convex" | "both" }> = [];
      for (const [name, entry] of unsealedByName) {
        if (SYSTEM_GENERATED_SECRET_NAMES.has(name) || existingV2Names.has(name)) continue;
        customToInsert.push({
          name,
          target: entry.target,
          value: await sealSecret(userId, V2_SCOPES.appSecret(app._id, name), entry.value),
        });
      }
      if (customToInsert.length > 0) {
        await ctx.runMutation(internal.v2.connections.internal.upsertAppSecrets, {
          userId,
          appId: app._id,
          rows: customToInsert,
        });
        migratedCustomSecrets += customToInsert.length;
      }
    }

    return { migratedAccountSlots, migratedApps, migratedCustomSecrets };
  },
});

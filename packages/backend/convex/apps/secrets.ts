import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, internalAction, query, type ActionCtx, type QueryCtx } from "../_generated/server";
import { resolveAuthConvexEntries } from "../connections/auth";
import { resolveStoreGithubEntries } from "../connections/stores";
import { internalMutation, internalQuery, platform } from "../functions";
import { resolveProdDeployKeyForProject, updateConvexDeploymentEnvVars } from "../lib/convex";
import { appSecretScope, ensure, sealSecret, SECRET_NAME_RE, secretFingerprint, unsealSecret } from "../lib/core";
import { githubRepoSecretsClient } from "../lib/github";
import { secretTarget } from "../schema";
import { getOwnedApp } from "./internal";

type SecretTarget = Infer<typeof secretTarget>;

export const presentedAppSecret = v.object({
  _id: v.id("appSecrets"),
  name: v.string(),
  target: secretTarget,
  fingerprint: v.string(),
  syncedGithubAt: v.optional(v.number()),
  syncedConvexAt: v.optional(v.number()),
  updatedAt: v.number(),
});

const rawSecretRow = v.object({
  _id: v.id("appSecrets"),
  userId: v.id("users"),
  appId: v.id("apps"),
  name: v.string(),
  sealedValue: v.string(),
  target: secretTarget,
  fingerprint: v.string(),
  syncedGithubAt: v.optional(v.number()),
  syncedConvexAt: v.optional(v.number()),
  updatedAt: v.number(),
});

const setResult = v.object({
  name: v.string(),
  target: secretTarget,
  fingerprint: v.string(),
  syncedGithub: v.boolean(),
  syncedConvex: v.boolean(),
});

const syncResult = v.object({
  githubSynced: v.array(v.string()),
  convexSynced: v.array(v.string()),
  storeSynced: v.array(v.string()),
});

function validateSecretName(raw: string): string {
  const name = raw.trim();
  ensure(SECRET_NAME_RE.test(name), "Secret name must match ^[A-Z][A-Z0-9_]{1,127}$.", 400);
  return name;
}

const targetsGithub = (target: SecretTarget) => target === "github" || target === "both";
const targetsConvex = (target: SecretTarget) => target === "convex" || target === "both";

async function listPresented(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return [];
  const rows = await ctx.db
    .query("appSecrets")
    .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
    .collect();
  return rows
    .map(({ _id, name, target, fingerprint, syncedGithubAt, syncedConvexAt, updatedAt }) => ({
      _id,
      name,
      target,
      fingerprint,
      syncedGithubAt,
      syncedConvexAt,
      updatedAt,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const list = query({
  args: { appId: v.id("apps") },
  returns: v.array(presentedAppSecret),
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    return userId ? listPresented(ctx, userId, appId) : [];
  },
});

export const listForUser = platform.internalQuery({
  platforms: true,
  description: "List encrypted secret metadata (names, targets, fingerprints, sync status) for an app.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(presentedAppSecret),
  handler: (ctx, { userId, appId }) => listPresented(ctx, userId, appId),
});

export const listRaw = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(rawSecretRow),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return [];
    const rows = await ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
      .collect();
    return rows.map(({ _creationTime: _, ...rest }) => rest);
  },
});

export const getRaw = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps"), name: v.string() },
  returns: v.union(rawSecretRow, v.null()),
  handler: async (ctx, { userId, appId, name }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return null;
    const row = await ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name))
      .unique();
    if (!row) return null;
    const { _creationTime: _, ...rest } = row;
    return rest;
  },
});

export const upsertMany = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    rows: v.array(
      v.object({
        name: v.string(),
        sealedValue: v.string(),
        target: secretTarget,
        fingerprint: v.string(),
        syncedGithubAt: v.optional(v.number()),
        syncedConvexAt: v.optional(v.number()),
      }),
    ),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, rows }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const now = Date.now();
    for (const row of rows) {
      const existing = await ctx.db
        .query("appSecrets")
        .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name))
        .unique();
      if (existing) {
        await ctx.db.patch("appSecrets", existing._id, {
          sealedValue: row.sealedValue,
          target: row.target,
          fingerprint: row.fingerprint,
          updatedAt: now,
          ...(row.syncedGithubAt !== undefined ? { syncedGithubAt: row.syncedGithubAt } : {}),
          ...(row.syncedConvexAt !== undefined ? { syncedConvexAt: row.syncedConvexAt } : {}),
        });
      } else {
        await ctx.db.insert("appSecrets", {
          userId,
          appId,
          name: row.name,
          sealedValue: row.sealedValue,
          target: row.target,
          fingerprint: row.fingerprint,
          syncedGithubAt: row.syncedGithubAt,
          syncedConvexAt: row.syncedConvexAt,
          updatedAt: now,
        });
      }
    }
    return null;
  },
});

export const markSynced = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    githubNames: v.array(v.string()),
    convexNames: v.array(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, githubNames, convexNames }) => {
    if (!(await getOwnedApp(ctx, userId, appId))) return null;
    const now = Date.now();
    const ghSet = new Set(githubNames);
    const cxSet = new Set(convexNames);
    const rows = await ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
      .collect();
    for (const row of rows) {
      const patch: { syncedGithubAt?: number; syncedConvexAt?: number } = {};
      if (ghSet.has(row.name)) patch.syncedGithubAt = now;
      if (cxSet.has(row.name)) patch.syncedConvexAt = now;
      if (patch.syncedGithubAt !== undefined || patch.syncedConvexAt !== undefined) {
        await ctx.db.patch("appSecrets", row._id, patch);
      }
    }
    return null;
  },
});

export const deleteRow = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), name: v.string() },
  returns: v.union(secretTarget, v.null()),
  handler: async (ctx, { userId, appId, name }) => {
    ensure(await getOwnedApp(ctx, userId, appId), "App not found.", 404);
    const existing = await ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", name))
      .unique();
    if (!existing) return null;
    await ctx.db.delete("appSecrets", existing._id);
    return existing.target;
  },
});

async function resolveGithubClient(ctx: ActionCtx, userId: Id<"users">, app: { githubOwner: string; githubInstallationId?: string }) {
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  const installationId =
    app.githubInstallationId ??
    (saved?.github && saved.github.owner.toLowerCase() === app.githubOwner.toLowerCase()
      ? saved.github.installationId
      : undefined);
  ensure(installationId, `Connect GitHub for ${app.githubOwner} to sync GitHub secrets.`, 400);
  return githubRepoSecretsClient(app.githubOwner, installationId);
}

type RawSecretRow = {
  _id: Id<"appSecrets">;
  userId: Id<"users">;
  appId: Id<"apps">;
  name: string;
  sealedValue: string;
  target: SecretTarget;
  fingerprint: string;
  syncedGithubAt?: number;
  syncedConvexAt?: number;
  updatedAt: number;
};

type SetManyResult = {
  saved: Array<{ name: string; target: SecretTarget; fingerprint: string }>;
  githubSynced: string[];
  convexSynced: string[];
};

type SetOneResult = {
  name: string;
  target: SecretTarget;
  fingerprint: string;
  syncedGithub: boolean;
  syncedConvex: boolean;
};

type SyncAppResult = {
  githubSynced: string[];
  convexSynced: string[];
  storeSynced: string[];
};

type IntegrityResult = {
  ok: boolean;
  appSecretsChecked: number;
  storeSecretsAvailable: string[];
  mismatched: string[];
};

export async function resolveConvexDeployKey(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  convexProjectId: number,
): Promise<string> {
  const row: RawSecretRow | null = await ctx.runQuery(internal.apps.secrets.getRaw, {
    userId,
    appId,
    name: "CONVEX_DEPLOY_KEY",
  });
  if (row) {
    const key = await unsealSecret(userId, appSecretScope(appId, "CONVEX_DEPLOY_KEY"), row.sealedValue);
    if (key) return key;
  }
  const saved = await ctx.runQuery(internal.connections.internal.get, { userId });
  if (saved?.convex) {
    const key = await resolveProdDeployKeyForProject(userId, saved.convex, convexProjectId);
    if (key) return key;
  }
  throw new ConvexError("Store CONVEX_DEPLOY_KEY in app secrets or connect Convex for this project to sync Convex env vars.");
}

async function pushEntries(
  ctx: ActionCtx,
  userId: Id<"users">,
  app: { _id: Id<"apps">; githubOwner: string; githubRepoName: string; githubInstallationId?: string; convexProjectId: number },
  githubEntries: Array<{ name: string; value: string }>,
  convexEntries: Array<{ name: string; value: string }>,
): Promise<{ githubSynced: string[]; convexSynced: string[] }> {
  const githubSynced: string[] = [];
  const convexSynced: string[] = [];

  if (githubEntries.length) {
    const gh = await resolveGithubClient(ctx, userId, app);
    const publicKey = await gh.getRepoPublicKey(app.githubRepoName);
    const encrypted: Array<{ name: string; encryptedValue: string }> = await ctx.runAction(
      internal.lib.secretsNode.sealGithubSecrets,
      {
        publicKey: publicKey.key,
        entries: githubEntries,
      },
    );
    await Promise.all(
      encrypted.map((s) => gh.putRepoSecret(app.githubRepoName, s.name, s.encryptedValue, publicKey.key_id)),
    );
    githubSynced.push(...encrypted.map((s) => s.name));
  }

  if (convexEntries.length) {
    const deployKey = await resolveConvexDeployKey(ctx, userId, app._id, app.convexProjectId);
    await updateConvexDeploymentEnvVars(deployKey, convexEntries);
    convexSynced.push(...convexEntries.map((e) => e.name));
  }

  return { githubSynced, convexSynced };
}

async function setManyImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  entries: Array<{ name: string; value: string; target: SecretTarget }>,
  sync: boolean,
): Promise<SetManyResult> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  if (!entries.length) return { saved: [], githubSynced: [], convexSynced: [] };

  const normalized = entries.map((e) => ({
    name: validateSecretName(e.name),
    value: e.value,
    target: e.target,
  }));
  const sealedRows = await Promise.all(
    normalized.map(async (e) => ({
      name: e.name,
      target: e.target,
      sealedValue: await sealSecret(userId, appSecretScope(appId, e.name), e.value),
      fingerprint: await secretFingerprint(e.value),
    })),
  );
  await ctx.runMutation(internal.apps.secrets.upsertMany, { userId, appId, rows: sealedRows });

  let githubSynced: string[] = [];
  let convexSynced: string[] = [];
  if (sync) {
    const ghEntries = normalized.filter((e) => targetsGithub(e.target)).map(({ name, value }) => ({ name, value }));
    const cxEntries = normalized.filter((e) => targetsConvex(e.target)).map(({ name, value }) => ({ name, value }));
    const res = await pushEntries(ctx, userId, app, ghEntries, cxEntries);
    githubSynced = res.githubSynced;
    convexSynced = res.convexSynced;
    if (githubSynced.length || convexSynced.length) {
      await ctx.runMutation(internal.apps.secrets.markSynced, {
        userId,
        appId,
        githubNames: githubSynced,
        convexNames: convexSynced,
      });
    }
  }
  return {
    saved: sealedRows.map(({ name, target, fingerprint }) => ({ name, target, fingerprint })),
    githubSynced,
    convexSynced,
  };
}

export const setManyForUser = internalAction({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    entries: v.array(v.object({ name: v.string(), value: v.string(), target: secretTarget })),
    sync: v.optional(v.boolean()),
  },
  returns: v.object({
    saved: v.array(v.object({ name: v.string(), target: secretTarget, fingerprint: v.string() })),
    githubSynced: v.array(v.string()),
    convexSynced: v.array(v.string()),
  }),
  handler: (ctx, { userId, appId, entries, sync }): Promise<SetManyResult> =>
    setManyImpl(ctx, userId, appId, entries, sync ?? false),
});

async function setOneImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  name: string,
  value: string,
  target: SecretTarget,
  sync: boolean,
): Promise<SetOneResult> {
  const res = await setManyImpl(ctx, userId, appId, [{ name, value, target }], sync);
  const item = res.saved[0];
  ensure(item, "Could not save secret.", 500);
  return {
    name: item.name,
    target: item.target,
    fingerprint: item.fingerprint,
    syncedGithub: res.githubSynced.includes(item.name),
    syncedConvex: res.convexSynced.includes(item.name),
  };
}

export const setForUser = platform.internalAction({
  platforms: true,
  description: "Store an encrypted app-specific secret or env variable and sync it to GitHub Actions and/or Convex production.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    name: v.string(),
    value: v.string(),
    target: secretTarget,
    sync: v.optional(v.boolean()),
  },
  returns: setResult,
  handler: (ctx, { userId, appId, name, value, target, sync }): Promise<SetOneResult> =>
    setOneImpl(ctx, userId, appId, name, value, target, sync ?? true),
});

export const set = action({
  args: {
    appId: v.id("apps"),
    name: v.string(),
    value: v.string(),
    target: secretTarget,
    sync: v.optional(v.boolean()),
  },
  returns: setResult,
  handler: async (ctx, { appId, name, value, target, sync }): Promise<SetOneResult> =>
    setOneImpl(ctx, await requireUserId(ctx), appId, name, value, target, sync ?? true),
});

async function removeImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  rawName: string,
  syncRemote: boolean,
): Promise<{ removed: boolean }> {
  const name = validateSecretName(rawName);
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const previousTarget: SecretTarget | null = await ctx.runMutation(internal.apps.secrets.deleteRow, { userId, appId, name });
  if (!previousTarget) return { removed: false };
  if (syncRemote) {
    if (targetsGithub(previousTarget)) {
      const gh = await resolveGithubClient(ctx, userId, app);
      await gh.deleteRepoSecret(app.githubRepoName, name);
    }
    if (targetsConvex(previousTarget) && name !== "CONVEX_DEPLOY_KEY") {
      const deployKey = await resolveConvexDeployKey(ctx, userId, app._id, app.convexProjectId);
      await updateConvexDeploymentEnvVars(deployKey, [{ name, value: null }]);
    }
  }
  return { removed: true };
}

export const removeForUser = platform.internalAction({
  platforms: true,
  destructive: true,
  description: "Delete an app-specific secret from Disposabl and optionally remove it from GitHub Actions and Convex.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    name: v.string(),
    syncRemote: v.optional(v.boolean()),
  },
  returns: v.object({ removed: v.boolean() }),
  handler: (ctx, { userId, appId, name, syncRemote }) =>
    removeImpl(ctx, userId, appId, name, syncRemote ?? false),
});

export const remove = action({
  args: {
    appId: v.id("apps"),
    name: v.string(),
    syncRemote: v.optional(v.boolean()),
  },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, { appId, name, syncRemote }) =>
    removeImpl(ctx, await requireUserId(ctx), appId, name, syncRemote ?? false),
});

async function syncAppImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  includeStoreConnections: boolean,
): Promise<SyncAppResult> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  const rows: RawSecretRow[] = await ctx.runQuery(internal.apps.secrets.listRaw, { userId, appId });

  const ghMap = new Map<string, string>();
  const cxEntries: Array<{ name: string; value: string }> = [];
  const storeSynced: string[] = [];

  if (includeStoreConnections) {
    const storeEntries = await resolveStoreGithubEntries(ctx, userId);
    for (const entry of storeEntries) {
      ghMap.set(entry.name, entry.value);
      storeSynced.push(entry.name);
    }
  }

  const appGhNames = new Set<string>();
  const appCxNames = new Set<string>();
  for (const row of rows) {
    const value = await unsealSecret(userId, appSecretScope(appId, row.name), row.sealedValue);
    ensure(value !== null, `Could not decrypt app secret ${row.name}.`, 500);
    if (targetsGithub(row.target)) {
      ghMap.set(row.name, value);
      appGhNames.add(row.name);
    }
    if (targetsConvex(row.target)) {
      cxEntries.push({ name: row.name, value });
      appCxNames.add(row.name);
    }
  }

  if (includeStoreConnections) {
    const authEntries = await resolveAuthConvexEntries(ctx, userId, app, appCxNames);
    for (const entry of authEntries) {
      cxEntries.push(entry);
      storeSynced.push(entry.name);
    }
  }

  const ghEntries = Array.from(ghMap, ([name, value]) => ({ name, value }));
  const { githubSynced, convexSynced } = await pushEntries(ctx, userId, app, ghEntries, cxEntries);
  const syncedAppGhNames = githubSynced.filter((n) => appGhNames.has(n));
  const syncedAppCxNames = convexSynced.filter((n) => appCxNames.has(n));
  if (syncedAppGhNames.length || syncedAppCxNames.length) {
    await ctx.runMutation(internal.apps.secrets.markSynced, {
      userId,
      appId,
      githubNames: syncedAppGhNames,
      convexNames: syncedAppCxNames,
    });
  }
  return {
    githubSynced: syncedAppGhNames,
    convexSynced: syncedAppCxNames,
    storeSynced: storeSynced.filter((n) => githubSynced.includes(n) || convexSynced.includes(n)),
  };
}

export const syncAppForUser = platform.internalAction({
  platforms: true,
  description: "Sync all stored app secrets (and saved Apple/Google Play account store credentials) to an app's GitHub repo and Convex production deployment.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    includeStoreConnections: v.optional(v.boolean()),
  },
  returns: syncResult,
  handler: (ctx, { userId, appId, includeStoreConnections }) =>
    syncAppImpl(ctx, userId, appId, includeStoreConnections ?? true),
});

export const syncApp = action({
  args: {
    appId: v.id("apps"),
    includeStoreConnections: v.optional(v.boolean()),
  },
  returns: syncResult,
  handler: async (ctx, { appId, includeStoreConnections }) =>
    syncAppImpl(ctx, await requireUserId(ctx), appId, includeStoreConnections ?? true),
});

export const verifyIntegrity = internalAction({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.object({
    ok: v.boolean(),
    appSecretsChecked: v.number(),
    storeSecretsAvailable: v.array(v.string()),
    mismatched: v.array(v.string()),
  }),
  handler: async (ctx, { userId, appId }): Promise<IntegrityResult> => {
    const rows: RawSecretRow[] = await ctx.runQuery(internal.apps.secrets.listRaw, { userId, appId });
    const mismatched: string[] = [];
    for (const row of rows) {
      const value = await unsealSecret(userId, appSecretScope(appId, row.name), row.sealedValue);
      if (value === null || (await secretFingerprint(value)) !== row.fingerprint) {
        mismatched.push(row.name);
      }
    }
    const storeEntries = await resolveStoreGithubEntries(ctx, userId);
    return {
      ok: mismatched.length === 0,
      appSecretsChecked: rows.length,
      storeSecretsAvailable: storeEntries.map((e) => e.name),
      mismatched,
    };
  },
});

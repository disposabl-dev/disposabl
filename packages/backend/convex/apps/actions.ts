import { internalAction } from "@disposabl/kit/server/lib/functions";
import { ConvexError, v, type ObjectType } from "convex/values";
import { internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";
import { resolveAccountAppleAuth, resolveAccountGoogleAuth } from "../connections/auth";
import { requireConnections } from "../connections/flows";
import { resolveStoreGithubEntries } from "../connections/stores";
import { updateConvexDeploymentEnvVars } from "../lib/convex";
import {
  appOrigin,
  appSecretScope,
  defaultPackageName,
  ensure,
  hashState,
  normalizePackageName,
  sanitizeSvgIcon,
  sealSecret,
  secretFingerprint,
} from "../lib/core";
import schema from "../schema";

const { name, platforms, features, packageName, iconStorageId } = schema.doc("apps").fields;
export const createFields = {
  name,
  platforms: v.optional(platforms),
  features,
  packageName,
  iconStorageId,
  iconSvg: v.optional(v.string()),
};
export const setBrandingFields = {
  appId: v.id("apps"),
  packageName: v.optional(v.string()),
  iconStorageId: v.optional(v.id("_storage")),
  iconSvg: v.optional(v.string()),
  clearIcon: v.optional(v.boolean()),
};
export const brandingActionResult = v.object({
  appId: v.id("apps"),
  packageName: v.string(),
  iconUrl: v.optional(v.string()),
});
export const deleteFields = { appId: v.id("apps") };
export const deleteResult = v.object({ appId: v.id("apps"), deletedGithubRepo: v.boolean(), deletedConvexProject: v.boolean(), deletedPreviews: v.number(), deletedDeployments: v.number(), deletedFiles: v.number() });
const args = { userId: v.id("users"), ...createFields };
const setBrandingArgs = { userId: v.id("users"), ...setBrandingFields };

export const create = internalAction({ platforms: true, description: "Create new apps with optional package name and logo.", args, returns: v.id("apps"), handler: createApp });
export const setBranding = internalAction({
  platforms: true,
  description: "Set an app's package name and/or logo (uploaded storageId or inline SVG).",
  args: setBrandingArgs,
  returns: brandingActionResult,
  handler: setAppBranding,
});

export async function createApp(ctx: ActionCtx, input: ObjectType<typeof args>): Promise<Id<"apps">> {
  const tStart = Date.now(), log = (event: string, durationMs: number, data?: Record<string, unknown>) => ctx.runMutation(internal.telemetry.logEvent, { category: "app", event, userId: input.userId, durationMs, data }).catch(() => {});
  const { userId, platforms = [], features } = input, appName = input.name.trim(), len = [...appName].length;
  ensure(len >= 3 && len <= 100 && /[\p{L}\p{N}]/u.test(appName) && !/[\p{Cc}]/u.test(appName), "Use a name of 3–100 characters containing a letter or number.");
  const explicitPackageName = input.packageName !== undefined ? normalizePackageName(input.packageName) : undefined;
  const cleanSvg = input.iconSvg !== undefined ? sanitizeSvgIcon(input.iconSvg) : undefined;

  const tConn = Date.now();
  const { github, teamId, createRepo, deleteRepo, getRepoPublicKey, putRepoSecret, createConvexProject } = await requireConnections(ctx, userId);
  void log("require_connections", Date.now() - tConn, { owner: github.owner });

  const target = { userId, name: appName, github, teamId };
  let repo, githubRepositoryId, from = 1;
  const tRepo = Date.now();
  do { repo = await ctx.runQuery(internal.apps.internal.nextSlug, { ...target, from }); githubRepositoryId = await createRepo(repo.slug); from = repo.attempt + 1; } while (!githubRepositoryId);
  const { slug, attempt } = repo;
  void log("github_create_repo", Date.now() - tRepo, { owner: github.owner, slug });

  const feedbackKey = "dsp_feedback_" + Array.from(crypto.getRandomValues(new Uint8Array(24)), (b) => b.toString(16).padStart(2, "0")).join("");
  const tParallel = Date.now();
  const [feedbackKeyHash, publicKey, convexProject] = await Promise.all([
    hashState(feedbackKey), getRepoPublicKey(slug),
    createConvexProject(slug, feedbackKey).catch(async (err) => {
      await deleteRepo(slug, githubRepositoryId).catch(() => {});
      throw new ConvexError(`Convex project creation failed: ${err instanceof ConvexError ? String(err.data) : `Check Convex for project ${slug}.`}`);
    }),
  ]);
  void log("convex_and_pubkey", Date.now() - tParallel, { slug, projectId: convexProject.projectId });

  const tSecrets = Date.now();
  const storeEntries = await resolveStoreGithubEntries(ctx, userId).catch(() => []);
  const prepared: {
    encrypted: Array<{ name: string; encryptedValue: string }>;
    appSecrets: Array<{ name: string; value: string }>;
  } = await ctx.runAction(internal.lib.secretsNode.prepareRepoSecrets, {
    publicKey: publicKey.key,
    deployKey: convexProject.deployKey,
    previewDeployKey: convexProject.previewDeployKey,
    ...(storeEntries.length ? { extraEntries: storeEntries } : {}),
  });
  await Promise.all(prepared.encrypted.map((s) => putRepoSecret(slug, s.name, s.encryptedValue, publicKey.key_id)));
  const syncedAt = Date.now();
  void log("github_put_secrets", syncedAt - tSecrets, { slug, count: prepared.encrypted.length });

  let resolvedIconStorageId = input.iconStorageId;
  if (!resolvedIconStorageId && cleanSvg) {
    resolvedIconStorageId = await ctx.storage.store(new Blob([cleanSvg], { type: "image/svg+xml" }));
  }
  const resolvedPackageName = explicitPackageName ?? defaultPackageName(github.owner, slug);

  const appId = await ctx.runMutation(internal.apps.internal.create, {
    target: { ...target, from: attempt },
    packageName: resolvedPackageName,
    ...(resolvedIconStorageId ? { iconStorageId: resolvedIconStorageId } : {}),
    githubRepoName: slug,
    githubRepositoryId,
    convexProjectId: convexProject.projectId,
    convexSiteUrl: convexProject.convexSiteUrl,
    feedbackKeyHash,
    platforms: [...new Set(["web" as const, ...platforms])],
    features: features && [...new Set(features)],
  });
  const persistEntries: Array<{ name: string; value: string; target: "github" | "convex"; syncedGithubAt?: number; syncedConvexAt?: number }> = [
    ...prepared.appSecrets.map((s) => ({ ...s, target: "github" as const, syncedGithubAt: syncedAt })),
    { name: "DISPOSABL_FEEDBACK_KEY", value: feedbackKey, target: "convex" as const, syncedConvexAt: syncedAt },
  ];
  const sealedRows = await Promise.all(
    persistEntries.map(async (s) => ({
      name: s.name,
      target: s.target,
      sealedValue: await sealSecret(userId, appSecretScope(appId, s.name), s.value),
      fingerprint: await secretFingerprint(s.value),
      syncedGithubAt: s.syncedGithubAt,
      syncedConvexAt: s.syncedConvexAt,
    })),
  );
  await ctx.runMutation(internal.apps.secrets.upsertMany, { userId, appId, rows: sealedRows });

  // Configure the branded .disposabl.xyz origin on every newly generated app so
  // OAuth discovery, consent links, and MCP metadata avoid *.convex.site URLs.
  const autoChanges: Array<{ name: string; value: string }> = [
    { name: "DISPOSABL_SITE_URL", value: appOrigin(slug) },
  ];
  const normalizedFeatures = features && [...new Set(features)];
  let nextAuthSettings:
    | {
        appleEnabled?: boolean;
        appleServicesId?: string;
        googleEnabled?: boolean;
        googleMode?: "account";
      }
    | undefined;
  if (normalizedFeatures?.includes("authentication")) {
    const [accountApple, accountGoogle] = await Promise.all([
      resolveAccountAppleAuth(ctx, userId).catch(() => null),
      resolveAccountGoogleAuth(ctx, userId).catch(() => null),
    ]);
    const authPatch: NonNullable<typeof nextAuthSettings> = {};
    if (accountApple?.defaultServicesId) {
      authPatch.appleEnabled = true;
      autoChanges.push(
        { name: "AUTH_APPLE_CLIENT_ID", value: accountApple.defaultServicesId },
        { name: "AUTH_APPLE_TEAM_ID", value: accountApple.teamId },
        { name: "AUTH_APPLE_KEY_ID", value: accountApple.keyId },
        { name: "AUTH_APPLE_PRIVATE_KEY", value: accountApple.privateKey },
      );
    }
    if (accountGoogle) {
      authPatch.googleEnabled = true;
      authPatch.googleMode = "account";
      autoChanges.push(
        { name: "AUTH_GOOGLE_CLIENT_ID", value: accountGoogle.clientId },
        { name: "AUTH_GOOGLE_CLIENT_SECRET", value: accountGoogle.clientSecret },
      );
    }
    if (Object.keys(authPatch).length) nextAuthSettings = authPatch;
  }
  await updateConvexDeploymentEnvVars(convexProject.deployKey, autoChanges).catch(() => {});
  if (nextAuthSettings) {
    await ctx.runMutation(internal.apps.settings.patchAuthSettings, {
      userId,
      appId,
      authSettings: nextAuthSettings,
    });
  }

  void log("app_create_done", Date.now() - tStart, { appId, slug, packageName: resolvedPackageName, owner: github.owner });
  return appId;
}

export async function setAppBranding(
  ctx: ActionCtx,
  input: ObjectType<typeof setBrandingArgs>,
): Promise<ObjectType<typeof brandingActionResult.fields>> {
  const { userId, appId, packageName: pkg, clearIcon } = input;
  const cleanSvg = !clearIcon && input.iconSvg !== undefined ? sanitizeSvgIcon(input.iconSvg) : undefined;
  let nextIconStorageId = input.iconStorageId;
  if (!clearIcon && !nextIconStorageId && cleanSvg) {
    nextIconStorageId = await ctx.storage.store(new Blob([cleanSvg], { type: "image/svg+xml" }));
  }
  return ctx.runMutation(internal.apps.internal.updateBranding, {
    userId,
    appId,
    ...(pkg !== undefined ? { packageName: pkg } : {}),
    ...(nextIconStorageId !== undefined ? { iconStorageId: nextIconStorageId } : {}),
    ...(clearIcon !== undefined ? { clearIcon } : {}),
  });
}

export async function deleteApp(ctx: ActionCtx, { userId, appId }: { userId: Id<"users">; appId: Id<"apps"> }): Promise<ObjectType<typeof deleteResult.fields>> {
  const app = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.");
  const { github, deleteRepo, deleteConvexProject } = await requireConnections(ctx, userId);
  ensure(github.owner.toLowerCase() === app.githubOwner.toLowerCase(), `Connect GitHub account ${app.githubOwner} to delete this app.`);
  const [deletedConvexProject, deletedGithubRepo] = await Promise.all([deleteConvexProject(app.convexProjectId), deleteRepo(app.githubRepoName, app.githubRepositoryId)]);
  let deletedDeployments = 0, deletedPreviews = 0, deletedFiles = 0;
  for (;;) {
    const b = await ctx.runMutation(internal.apps.internal.purgeRecords, { userId, appId });
    deletedDeployments += b.deletedDeployments; deletedPreviews += b.deletedPreviews; deletedFiles += b.deletedFiles;
    if (b.done) break;
  }
  return { appId, deletedGithubRepo, deletedConvexProject, deletedPreviews, deletedDeployments, deletedFiles };
}

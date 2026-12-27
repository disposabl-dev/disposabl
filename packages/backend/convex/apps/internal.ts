import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../_generated/server";
import { internalMutation, internalQuery, platform } from "../functions";
import {
  ALLOWED_APP_ICON_TYPES,
  appOrigin,
  brandDeployment,
  defaultPackageName,
  ensure,
  HttpError,
  MAX_APP_ICON_BYTES,
  MAX_APP_ICON_SVG_BYTES,
  MAX_DNS_LABEL,
  parseIconDataUrl,
  sanitizeSvgIcon,
  validateIconBytes,
} from "../lib/core";
import { appMachine, deploymentMachine, domainMachine, notificationProviderMachine, previewMachine } from "../machines";
import schema, { secretTarget, androidKeystore } from "../schema";
import {
  appAccessLevel,
  appFeature,
  appMemberRole,
  appVisibility,
  platform as platformValidator,
  appConvexInfo,
  appErrorCode,
  appGithubInfo,
  appStage,
} from "../states";
import { runAppSync } from "../connections/internal";
import { latestDeployments, deploymentView, type DeploymentView } from "../deployments/internal";
import { isPreviewBranchClosed } from "../previews/internal";
import { appConvex, CONVEX_FREE_PROJECT_LIMIT, countConvexTeamProjects, deleteConvexProject, verifyConvexToken } from "../lib/convex";
import { appGithub, checkGithubRepoExists, deleteGithubRepo, verifyGithubAccess } from "../lib/github";
import { sealAndroidKeystore } from "../lib/google";
import {
  getOwnedApp,
  normalizeInviteEmail,
  resolveAppAccess,
  resolveVerifiedUserEmail,
  type AppAccessLevel,
} from "./access";

const WAIT_TIMEOUT_MS = 25_000;
const MAX_APP_MEMBERS = 50;

export const startCreateFields = {
  name: v.string(),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  visibility: v.optional(appVisibility),
  idempotencyKey: v.optional(v.string()),
};

export const createAppFields = {
  ...startCreateFields,
  iconStorageId: v.optional(v.id("_storage")),
};

export const createActionFields = {
  ...createAppFields,
  iconSvg: v.optional(v.string()),
  iconDataUrl: v.optional(v.string()),
  wait: v.optional(v.boolean()),
};

export const preflightActionFields = {
  name: v.optional(v.string()),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  iconStorageId: v.optional(v.id("_storage")),
  iconSvg: v.optional(v.string()),
  iconDataUrl: v.optional(v.string()),
};

export const appPreflightResult = v.object({
  ok: v.boolean(),
  preview: v.optional(
    v.object({
      name: v.string(),
      slug: v.string(),
      packageName: v.string(),
      url: v.string(),
      githubOwner: v.string(),
      platforms: v.array(platformValidator),
      features: v.array(appFeature),
      slugTakenOnGithub: v.optional(v.boolean()),
    }),
  ),
  checks: v.object({
    input: v.object({
      ok: v.boolean(),
      errorCode: v.optional(v.string()),
      message: v.optional(v.string()),
    }),
    github: v.object({
      ok: v.boolean(),
      owner: v.optional(v.string()),
      errorCode: v.optional(v.string()),
      message: v.optional(v.string()),
    }),
    convex: v.object({
      ok: v.boolean(),
      teamId: v.optional(v.number()),
      teamSlug: v.optional(v.string()),
      projectCount: v.optional(v.number()),
      projectCountHasMore: v.optional(v.boolean()),
      errorCode: v.optional(v.string()),
      message: v.optional(v.string()),
    }),
  }),
  warnings: v.array(v.string()),
});
export type AppPreflightResult = Infer<typeof appPreflightResult>;

export const updateAppFields = {
  appId: v.id("apps"),
  name: v.optional(v.string()),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  visibility: v.optional(appVisibility),
  iconStorageId: v.optional(v.id("_storage")),
  iconSvg: v.optional(v.string()),
  iconDataUrl: v.optional(v.string()),
  clearIcon: v.optional(v.boolean()),
};

export const appMemberView = v.object({
  memberId: v.id("appMembers"),
  appId: v.id("apps"),
  email: v.string(),
  role: appMemberRole,
  invitedAt: v.number(),
});
export type AppMemberView = Infer<typeof appMemberView>;

export const deleteAppResult = v.object({
  appId: v.id("apps"),
  deletedGithubRepo: v.boolean(),
  deletedConvexProject: v.boolean(),
  deletedPreviews: v.number(),
  deletedDeployments: v.number(),
  deletedFiles: v.number(),
});
export type DeleteAppResult = Infer<typeof deleteAppResult>;

export const appView = v.object({
  appId: v.id("apps"),
  name: v.string(),
  slug: v.string(),
  packageName: v.optional(v.string()),
  platforms: v.array(platformValidator),
  features: v.array(appFeature),
  visibility: appVisibility,
  access: appAccessLevel,
  status: v.union(
    v.literal("creating_github"),
    v.literal("creating_convex"),
    v.literal("syncing_secrets"),
    v.literal("retry_wait"),
    v.literal("needs_attention"),
    v.literal("ready"),
    v.literal("deleting"),
  ),
  github: v.optional(appGithubInfo),
  convex: v.optional(appConvexInfo),
  url: v.optional(v.string()),
  iconUrl: v.optional(v.string()),
  error: v.optional(
    v.object({
      stage: appStage,
      code: appErrorCode,
      message: v.string(),
      nextRetryAt: v.optional(v.number()),
    }),
  ),
  createdAt: v.number(),
});
export type AppView = Infer<typeof appView>;

export const appSummary = v.object({
  app: appView,
  deployments: v.array(deploymentView),
  previewCount: v.number(),
  lastActivityAt: v.number(),
});
export type AppSummary = Infer<typeof appSummary>;

export const publicAppResult = v.union(
  v.null(),
  v.object({
    kind: v.literal("invite_gate"),
    appId: v.id("apps"),
    name: v.string(),
    iconUrl: v.optional(v.string()),
    visibility: v.literal("private"),
  }),
  v.object({
    kind: v.literal("app"),
    summary: appSummary,
  }),
);
export type PublicAppResult = Infer<typeof publicAppResult>;

function validateAppName(raw: string): string {
  const name = raw.trim();
  const len = [...name].length;
  ensure(
    len >= 3 && len <= 100 && /[\p{L}\p{N}]/u.test(name) && !/[\p{Cc}]/u.test(name),
    "Use a name of 3–100 characters containing a letter or number.",
    400,
  );
  return name;
}

export async function presentAppSummary(
  ctx: QueryCtx,
  app: Doc<"apps">,
  access: AppAccessLevel = "owner",
): Promise<AppSummary> {
  const canSeePreviews = access === "owner" || access === "write";
  const [view, rawDeployments, pendingPreviews, publishedPreviews] = await Promise.all([
    presentApp(ctx, app, access),
    latestDeployments(ctx, app._id, undefined, app.platforms, { onlySuccess: access === "read" }),
    canSeePreviews
      ? ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", app._id).eq("state.kind", "pending")).order("desc").take(100)
      : Promise.resolve([]),
    canSeePreviews
      ? ctx.db.query("previews").withIndex("by_appId_and_state", (q) => q.eq("appId", app._id).eq("state.kind", "published")).order("desc").take(100)
      : Promise.resolve([]),
  ]);
  const activePendingCount = (await Promise.all(pendingPreviews.map((p) => isPreviewBranchClosed(ctx, app._id, p.branch)))).filter((closed) => !closed).length;
  const origin = appOrigin(app.state.slug);
  const deployments: DeploymentView[] = rawDeployments.map((d) => brandDeployment(d, origin));
  return {
    app: view,
    deployments,
    previewCount: canSeePreviews ? activePendingCount + publishedPreviews.length : 0,
    lastActivityAt: Math.max(app._creationTime, ...deployments.map((d) => d.updatedAt)),
  };
}

async function validateIcon(ctx: QueryCtx, iconStorageId: Id<"_storage">) {
  const meta = await ctx.db.system.get("_storage", iconStorageId);
  ensure(meta, "Uploaded app icon not found.", 400);
  ensure(meta.size <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);
  const contentType = meta.contentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  ensure(ALLOWED_APP_ICON_TYPES.has(contentType), "App icon must be a PNG, JPEG, WebP, or SVG image.", 400);
  if (contentType === "image/svg+xml") {
    ensure(meta.size <= MAX_APP_ICON_SVG_BYTES, "App icon SVG must be 64 KB or smaller.", 400);
  }
}

async function inspectUploadedIcon(
  ctx: ActionCtx,
  storageId: Id<"_storage">,
  opts: { clone: boolean },
): Promise<{ storageId: Id<"_storage">; createdBlobId?: Id<"_storage"> }> {
  const blob = await ctx.storage.get(storageId);
  ensure(blob, "Uploaded app icon not found.", 400);
  ensure(blob.size <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parsed = validateIconBytes(bytes, blob.type);
  if (!opts.clone) return { storageId };
  // Always write validated/sanitized bytes into a fresh app-owned blob and never delete
  // caller-supplied storageIds (Convex _storage IDs are not user-scoped).
  const cleanId = await ctx.storage.store(new Blob([parsed.bytes], { type: parsed.contentType }));
  return { storageId: cleanId, createdBlobId: cleanId };
}

export async function allocateSlug(ctx: QueryCtx, name: string, from = 1): Promise<{ slug: string; attempt: number } | null> {
  const base = name.toLowerCase().match(/[a-z0-9]+/g)?.join("-") ?? "app";
  for (let n = from; n <= 99; n++) {
    const sfx = n === 1 ? "" : `-${n}`;
    const slug = (base.slice(0, MAX_DNS_LABEL - sfx.length).replace(/-+$/, "") || "app") + sfx;
    const hit = await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first();
    if (!hit) {
      return { slug, attempt: n };
    }
  }
  return null;
}

export async function presentApp(
  ctx: Pick<QueryCtx, "storage">,
  app: Doc<"apps">,
  access: AppAccessLevel = "owner",
): Promise<AppView> {
  const iconUrl = app.iconStorageId ? ((await ctx.storage.getUrl(app.iconStorageId)) ?? undefined) : undefined;
  const isOwner = access === "owner";
  const github = isOwner ? appGithub(app) : undefined;
  const convex = isOwner ? appConvex(app) : undefined;
  const githubOwner = "githubOwner" in app.state ? app.state.githubOwner : app.state.github.owner;
  const error =
    isOwner && app.state.kind === "retry_wait"
      ? {
          stage: app.state.resumeStage,
          code: app.state.errorCode,
          message: app.state.errorMessage,
          nextRetryAt: app.state.nextRetryAt,
        }
      : isOwner && app.state.kind === "needs_attention"
        ? { stage: app.state.resumeStage, code: app.state.errorCode, message: app.state.errorMessage }
        : undefined;
  return {
    appId: app._id,
    name: app.name,
    slug: app.state.slug,
    ...(isOwner ? { packageName: defaultPackageName(githubOwner, app.state.slug) } : {}),
    platforms: app.platforms,
    features: app.features,
    visibility: app.visibility,
    access,
    status: app.state.kind,
    ...(github ? { github } : {}),
    ...(convex ? { convex } : {}),
    ...(app.state.kind === "ready" ? { url: appOrigin(app.state.slug) } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(error ? { error } : {}),
    createdAt: app._creationTime,
  };
}

function normalizeFeatures(raw?: Infer<typeof appFeature>[]): Infer<typeof appFeature>[] {
  const set = new Set(raw ?? []);
  if (set.has("payments")) set.add("authentication");
  return [...set];
}

// --- Internal Helpers (Workers & Auto-Resume) ---

export const getOwned = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(
    v.object({
      _id: v.id("apps"),
      name: v.string(),
      slug: v.string(),
      iconStorageId: v.optional(v.id("_storage")),
      convexProjectId: v.optional(v.number()),
      convexSiteUrl: v.optional(v.string()),
    }),
    v.null(),
  ),
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const cx = appConvex(app);
    return {
      _id: app._id,
      name: app.name,
      slug: app.state.slug,
      ...(app.iconStorageId ? { iconStorageId: app.iconStorageId } : {}),
      ...(cx ? { convexProjectId: cx.projectId, convexSiteUrl: cx.siteUrl } : {}),
    };
  },
});

export const getWorkerContext = internalQuery({
  args: { appId: v.id("apps") },
  returns: v.union(
    v.object({
      app: schema.doc("apps"),
      account: v.union(schema.doc("connections"), v.null()),
      appConn: v.union(schema.doc("appConnections"), v.null()),
      secrets: v.array(schema.doc("appSecrets")),
    }),
    v.null(),
  ),
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app) return null;
    const [account, appConn, secrets] = await Promise.all([
      ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", app.userId)).unique(),
      ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    ]);
    return { app, account, appConn, secrets };
  },
});

export const usedProviderIds = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({ githubRepositoryIds: v.array(v.number()), convexProjectIds: v.array(v.number()) }),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db.query("apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId)).collect();
    const githubRepositoryIds = apps.flatMap((a) => {
      const gh = appGithub(a);
      return gh ? [gh.repositoryId] : [];
    });
    const convexProjectIds = apps.flatMap((a) => {
      const cx = appConvex(a);
      return cx ? [cx.projectId] : [];
    });
    return { githubRepositoryIds, convexProjectIds };
  },
});

export const markConvexProgress = internalMutation({
  args: {
    appId: v.id("apps"),
    opSeq: v.number(),
    attemptedAt: v.optional(v.number()),
    pendingProjectId: v.optional(v.number()),
    clearPendingProject: v.optional(v.boolean()),
  },
  returns: v.boolean(),
  handler: async (ctx, { appId, opSeq, attemptedAt, pendingProjectId, clearPendingProject }) => {
    const res = await appMachine.trySend(ctx, appId, {
      type: "MARK_CONVEX_PROGRESS",
      opSeq,
      ...(attemptedAt !== undefined ? { attemptedAt } : {}),
      ...(pendingProjectId !== undefined ? { pendingProjectId } : {}),
      ...(clearPendingProject ? { clearPendingProject } : {}),
    });
    return res.status === "done";
  },
});

export const saveGeneratedKeys = internalMutation({
  args: {
    appId: v.id("apps"),
    opSeq: v.number(),
    secrets: v.array(v.object({ name: v.string(), value: v.string(), target: secretTarget })),
    androidKeystore: v.optional(androidKeystore),
  },
  returns: v.boolean(),
  handler: async (ctx, { appId, opSeq, secrets, androidKeystore }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.state.kind !== "syncing_secrets" || app.state.opSeq !== opSeq) return false;
    for (const row of secrets) {
      const existing = await ctx.db
        .query("appSecrets")
        .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name))
        .unique();
      if (!existing) await ctx.db.insert("appSecrets", { appId, name: row.name, value: row.value, target: row.target });
    }
    if (androidKeystore) {
      const existingConn = await ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique();
      if (!existingConn) {
        await ctx.db.insert("appConnections", { appId, androidKeystore });
      } else if (!existingConn.androidKeystore) {
        await ctx.db.patch("appConnections", existingConn._id, { androidKeystore });
      }
    }
    return true;
  },
});

export const resumePausedForUser = internalMutation({
  args: { userId: v.id("users") },
  returns: v.number(),
  handler: async (ctx, { userId }) => {
    const account = await ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    if (!account?.github || !account.convex) return 0;
    const [paused, retrying] = await Promise.all([
      ctx.db.query("apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "needs_attention")).collect(),
      ctx.db.query("apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "retry_wait")).collect(),
    ]);
    let resumed = 0;
    for (const app of [...paused, ...retrying]) {
      const res = await appMachine.trySend(ctx, app._id, {
        type: "RETRY",
        githubOwner: account.github.owner,
        githubInstallationId: account.github.installationId,
        convexTeamId: account.convex.teamId,
      });
      if (res.status === "done") resumed++;
    }
    return resumed;
  },
});

export const deleteTempIcon = internalMutation({
  args: { storageId: v.id("_storage"), appId: v.optional(v.id("apps")) },
  returns: v.null(),
  handler: async (ctx, { storageId, appId }) => {
    if (appId) {
      const app = await ctx.db.get("apps", appId);
      if (app?.iconStorageId === storageId) return null;
    }
    if (await ctx.db.system.get("_storage", storageId)) await ctx.storage.delete(storageId);
    return null;
  },
});

export const applyUpdate = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    name: v.optional(v.string()),
    platforms: v.optional(v.array(platformValidator)),
    features: v.optional(v.array(appFeature)),
    visibility: v.optional(appVisibility),
    iconStorageId: v.optional(v.id("_storage")),
    clearIcon: v.optional(v.boolean()),
  },
  returns: v.object({
    ready: v.boolean(),
    needAndroidKeystore: v.boolean(),
  }),
  handler: async (ctx, { userId, appId, name, platforms, features, visibility, iconStorageId, clearIcon }) => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "Cannot update an app that is being deleted.", 409);

    const patch: Partial<Pick<Doc<"apps">, "name" | "platforms" | "features" | "visibility" | "iconStorageId">> = {};
    if (name !== undefined) patch.name = validateAppName(name);
    if (visibility !== undefined && visibility !== app.visibility) patch.visibility = visibility;

    let nextPlatforms = app.platforms;
    if (platforms !== undefined) {
      nextPlatforms = [...new Set(["web" as const, ...platforms])];
      if (nextPlatforms.length !== app.platforms.length || nextPlatforms.some((p, i) => app.platforms[i] !== p)) {
        patch.platforms = nextPlatforms;
      }
    }

    if (features !== undefined) {
      const nextFeatures = normalizeFeatures(features);
      if (nextFeatures.length !== app.features.length || nextFeatures.some((f, i) => app.features[i] !== f)) {
        patch.features = nextFeatures;
      }
    }

    const prevIcon = app.iconStorageId;
    if (clearIcon) {
      patch.iconStorageId = undefined;
    } else if (iconStorageId !== undefined && iconStorageId !== prevIcon) {
      await validateIcon(ctx, iconStorageId);
      patch.iconStorageId = iconStorageId;
    }

    if (Object.keys(patch).length) await ctx.db.patch("apps", appId, patch);
    if (patch.features || patch.platforms) {
      const enabled = (patch.features ?? app.features).includes("notifications");
      if (!enabled && app.features.includes("notifications")) {
        await ctx.runMutation(internal.notifications.internal.disable, { userId, appId });
      } else if (enabled && app.state.kind === "ready" && (patch.platforms || !app.features.includes("notifications"))) {
        await ctx.scheduler.runAfter(0, internal.notifications.internal.configureGeneratedApp, { userId, appId });
      }
    }
    if (prevIcon && (clearIcon || (iconStorageId !== undefined && iconStorageId !== prevIcon))) {
      if (await ctx.db.system.get("_storage", prevIcon)) await ctx.storage.delete(prevIcon);
    }

    const appConn = nextPlatforms.includes("android")
      ? await ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique()
      : null;

    return {
      ready: app.state.kind === "ready",
      needAndroidKeystore: nextPlatforms.includes("android") && !appConn?.androidKeystore,
    };
  },
});

export const ensureAndroidKeystore = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), androidKeystore: androidKeystore },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, androidKeystore }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId) return false;
    const existing = await ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique();
    if (!existing) {
      await ctx.db.insert("appConnections", { appId, androidKeystore });
      return true;
    }
    if (!existing.androidKeystore) {
      await ctx.db.patch("appConnections", existing._id, { androidKeystore });
      return true;
    }
    return false;
  },
});

export const beginDelete = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.object({
    deleteSeq: v.number(),
    github: v.optional(appGithubInfo),
    convexProjectId: v.optional(v.number()),
    account: v.union(schema.doc("connections"), v.null()),
  }),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(
      app.state.kind === "ready" || app.state.kind === "needs_attention" || app.state.kind === "retry_wait" || app.state.kind === "deleting",
      "App provisioning is currently in progress. Wait a moment for it to finish or pause before deleting.",
      409,
    );

    const account = await ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    const gh = app.state.kind === "deleting" ? (app.state.githubDeleted ? undefined : app.state.github) : appGithub(app);
    const cx = appConvex(app);
    const cxProjectId =
      app.state.kind === "deleting"
        ? app.state.convexProjectId
        : (cx?.projectId ?? ("convexPendingProjectId" in app.state ? app.state.convexPendingProjectId : undefined));
    const cxTeamId =
      app.state.kind === "deleting"
        ? app.state.convexTeamId
        : (cx?.teamId ?? ("convexTeamId" in app.state ? app.state.convexTeamId : undefined));

    if (gh) {
      ensure(
        account?.github && account.github.owner.toLowerCase() === gh.owner.toLowerCase(),
        `Connect GitHub account ${gh.owner} via connections/startFlow to delete this app.`,
        400,
      );
    }
    if (cxProjectId !== undefined) {
      ensure(
        account?.convex && (cxTeamId === undefined || account.convex.teamId === cxTeamId),
        "Connect the Convex team that owns this project via connections/startFlow to delete this app.",
        400,
      );
    }

    const res =
      app.state.kind === "deleting"
        ? await appMachine.trySend(ctx, appId, { type: "CLAIM_DELETE" })
        : await appMachine.trySend(ctx, appId, { type: "START_DELETE" });
    ensure(res.status === "done", "App provisioning state changed. Retry delete.", 409);

    const claimed = await ctx.db.get("apps", appId);
    ensure(claimed && claimed.state.kind === "deleting", "App deletion state changed. Retry delete.", 409);
    return {
      deleteSeq: claimed.state.deleteSeq,
      ...(!claimed.state.githubDeleted && claimed.state.github ? { github: claimed.state.github } : {}),
      ...(claimed.state.convexProjectId !== undefined ? { convexProjectId: claimed.state.convexProjectId } : {}),
      account,
    };
  },
});

export const hasDeleteClaim = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, deleteSeq }) => {
    const app = await ctx.db.get("apps", appId);
    return Boolean(app && app.userId === userId && app.state.kind === "deleting" && app.state.deleteSeq === deleteSeq);
  },
});

export const commitDelete = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, deleteSeq }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId || app.state.kind !== "deleting") return false;
    const res = await appMachine.trySend(ctx, appId, { type: "COMMIT_DELETE", deleteSeq });
    return res.status === "done";
  },
});

export const markGithubDeleted = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId || app.state.kind !== "deleting") return false;
    const res = await appMachine.trySend(ctx, appId, { type: "MARK_GITHUB_DELETED" });
    return res.status === "done";
  },
});

export const abortDelete = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, deleteSeq }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId || app.state.kind !== "deleting") return false;
    const res = await appMachine.trySend(ctx, appId, { type: "ABORT_DELETE", deleteSeq });
    return res.status === "done";
  },
});

export const purgeRecords = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.object({ done: v.boolean(), deletedDeployments: v.number(), deletedPreviews: v.number(), deletedFiles: v.number() }),
  handler: async (ctx, { userId, appId, deleteSeq }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId) return { done: true, deletedDeployments: 0, deletedPreviews: 0, deletedFiles: 0 };
    ensure(
      app.state.kind === "deleting" && app.state.deleteSeq === deleteSeq,
      "App deletion state changed. Retry delete.",
      409,
    );

    const deployments = await ctx.db.query("deployments").withIndex("by_commit", (q) => q.eq("appId", appId)).take(25);
    const fileIds: string[] = [];
    for (const d of deployments) {
      if (d.state.kind === "building" || d.state.kind === "success") {
        for (const a of d.state.artifacts ?? []) fileIds.push(a.fileId);
      }
      await deploymentMachine.purge(ctx, d._id, { force: true });
    }
    const deletedFiles = fileIds.length
      ? await ctx.runMutation(components.files.lib.deleteFiles, { fileIds, userId })
      : 0;
    if (deployments.length === 25) return { done: false, deletedDeployments: 25, deletedPreviews: 0, deletedFiles };

    const previews = await ctx.db.query("previews").withIndex("by_appId_and_slug", (q) => q.eq("appId", appId)).take(25);
    for (const p of previews) {
      await previewMachine.purge(ctx, p._id, { force: true });
    }
    if (previews.length === 25) return { done: false, deletedDeployments: deployments.length, deletedPreviews: 25, deletedFiles };

    const previewClosures = await ctx.db
      .query("previewClosures")
      .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId))
      .take(50);
    for (const c of previewClosures) await ctx.db.delete("previewClosures", c._id);
    if (previewClosures.length === 50) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };

    const secrets = await ctx.db.query("appSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).take(50);
    for (const s of secrets) await ctx.db.delete("appSecrets", s._id);
    if (secrets.length === 50) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };

    const members = await ctx.db.query("appMembers").withIndex("by_appId_and_email", (q) => q.eq("appId", appId)).take(50);
    for (const m of members) await ctx.db.delete("appMembers", m._id);
    if (members.length === 50) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };

    const appConns = await ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).collect();
    for (const c of appConns) await ctx.db.delete("appConnections", c._id);

    const receipts = await ctx.db.query("pushReceipts").withIndex("by_delivery", q => q.eq("appId", appId)).take(100);
    for (const receipt of receipts) await ctx.db.delete("pushReceipts", receipt._id);
    if (receipts.length === 100) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };

    const notifProviders = await ctx.db
      .query("notificationProviders")
      .withIndex("by_app_and_provider", (q) => q.eq("appId", appId))
      .collect();
    for (const np of notifProviders) await notificationProviderMachine.purge(ctx, np._id, { force: true });

    const domains = await ctx.db.query("domains").withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId)).take(25);
    for (const dom of domains) {
      await domainMachine.purge(ctx, dom._id, { force: true });
    }
    if (domains.length === 25) return { done: false, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };

    if (app.iconStorageId && (await ctx.db.system.get("_storage", app.iconStorageId))) {
      await ctx.storage.delete(app.iconStorageId);
    }
    await appMachine.purge(ctx, appId, { force: true });
    return { done: true, deletedDeployments: deployments.length, deletedPreviews: previews.length, deletedFiles };
  },
});

// --- Platform-Exposed Operations ---

export const createIconUploadUrl = platform.internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for uploading an app icon (PNG, JPEG, WebP, or SVG).",
  args: { userId: v.id("users") },
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => ({ uploadUrl: await ctx.storage.generateUploadUrl(), maxBytes: MAX_APP_ICON_BYTES }),
});

export const get = platform.internalQuery({
  platforms: true,
  ui: "components/apps/AppsListView",
  description: "Inspect an app's status, endpoints, and (for owners) provisioning details.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind !== "owner" && access.kind !== "write" && access.kind !== "read") return null;
    return presentApp(ctx, app, access.kind);
  },
});

export const getBySlug = platform.internalQuery({
  platforms: true,
  ui: "components/apps/AppsListView",
  description: "Look up one of your apps (owned or invited) by slug along with its latest production deployments.",
  args: { userId: v.id("users"), slug: v.string() },
  returns: v.union(appSummary, v.null()),
  handler: async (ctx, { userId, slug }) => {
    const app = await ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first();
    if (!app) return null;
    const access = await resolveAppAccess(ctx, app, userId);
    if (access.kind === "owner" || access.kind === "write" || (access.kind === "read" && access.member)) {
      return presentAppSummary(ctx, app, access.kind);
    }
    return null;
  },
});

export const list = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/apps/AppsListView",
    title: "Disposabl Apps",
    description: "Interactive list of your Disposabl apps and production deployments.",
  },
  description: "List your apps (owned and invited) with their latest production deployments and preview counts.",
  args: { userId: v.id("users") },
  returns: v.array(appSummary),
  handler: async (ctx, { userId }) => {
    const [ownedApps, verifiedEmail] = await Promise.all([
      ctx.db.query("apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId)).collect(),
      resolveVerifiedUserEmail(ctx, userId),
    ]);
    const ownedIds = new Set(ownedApps.map((a) => a._id));
    const invitedEntries: Array<{ app: Doc<"apps">; access: AppAccessLevel }> = [];
    if (verifiedEmail) {
      const memberships = await ctx.db
        .query("appMembers")
        .withIndex("by_email", (q) => q.eq("email", verifiedEmail))
        .take(100);
      const invitedApps = await Promise.all(memberships.map((m) => ctx.db.get("apps", m.appId)));
      for (let i = 0; i < memberships.length; i++) {
        const app = invitedApps[i];
        const m = memberships[i];
        if (!app || ownedIds.has(app._id) || app.state.kind === "deleting") continue;
        invitedEntries.push({ app, access: m.role });
      }
    }
    const summaries = await Promise.all([
      ...ownedApps.map((app) => presentAppSummary(ctx, app, "owner")),
      ...invitedEntries.map(({ app, access }) => presentAppSummary(ctx, app, access)),
    ]);
    return summaries.sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  },
});

export const listMembers = platform.internalQuery({
  platforms: true,
  description: "List people invited to an app along with their read or write role.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.array(appMemberView),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId) return [];
    const rows = await ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_email", (q) => q.eq("appId", appId))
      .collect();
    return rows
      .map((m) => ({ memberId: m._id, appId: m.appId, email: m.email, role: m.role, invitedAt: m.invitedAt }))
      .sort((a, b) => b.invitedAt - a.invitedAt);
  },
});

export const inviteMember = platform.internalMutation({
  platforms: true,
  description: "Invite an email address to an app with read-only or write (previews & deployments) access.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    email: v.string(),
    role: appMemberRole,
  },
  returns: appMemberView,
  handler: async (ctx, { userId, appId, email: rawEmail, role }) => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "Cannot invite members while an app is being deleted.", 409);

    const email = normalizeInviteEmail(rawEmail);
    const ownerEmail = await resolveVerifiedUserEmail(ctx, userId);
    ensure(email !== ownerEmail, "You already own this app.", 400);

    const existing = await ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_email", (q) => q.eq("appId", appId).eq("email", email))
      .unique();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch("appMembers", existing._id, { role, invitedBy: userId, invitedAt: now });
      return { memberId: existing._id, appId, email, role, invitedAt: now };
    }

    const current = await ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_email", (q) => q.eq("appId", appId))
      .take(MAX_APP_MEMBERS);
    ensure(current.length < MAX_APP_MEMBERS, `An app can have at most ${MAX_APP_MEMBERS} invited members.`, 400);

    const memberId = await ctx.db.insert("appMembers", {
      appId,
      email,
      role,
      invitedBy: userId,
      invitedAt: now,
    });
    return { memberId, appId, email, role, invitedAt: now };
  },
});

export const removeMember = platform.internalMutation({
  platforms: true,
  description: "Revoke an invited member's access to an app.",
  args: { userId: v.id("users"), appId: v.id("apps"), memberId: v.id("appMembers") },
  returns: v.object({ removed: v.boolean() }),
  handler: async (ctx, { userId, appId, memberId }) => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    const member = await ctx.db.get("appMembers", memberId);
    if (!member || member.appId !== appId) return { removed: false };
    await ctx.db.delete("appMembers", memberId);
    return { removed: true };
  },
});

async function startCreateImpl(
  ctx: JobCtx<DataModel> & InternalCtx,
  input: {
    userId: Id<"users">;
    name: string;
    platforms?: Array<Infer<typeof platformValidator>>;
    features?: Array<Infer<typeof appFeature>>;
    visibility?: Infer<typeof appVisibility>;
    iconStorageId?: Id<"_storage">;
    idempotencyKey?: string;
  },
): Promise<AppView> {
  const name = validateAppName(input.name);
  ensure(await ctx.db.get("users", input.userId), "Account unavailable.", 404);

  const idempotencyKey = input.idempotencyKey?.trim() || crypto.randomUUID();
  if (input.idempotencyKey?.trim()) {
    const existing = await ctx.db
      .query("apps")
      .withIndex("by_userId_and_idempotencyKey", (q) => q.eq("userId", input.userId).eq("idempotencyKey", idempotencyKey))
      .first();
    if (existing) return presentApp(ctx, existing);
  }

  const account = await ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", input.userId)).unique();
  ensure(
    account?.github,
    "GitHub is not connected. Call connections/startFlow with provider=\"github\" first.",
    400,
  );
  ensure(
    account?.convex,
    "Convex is not connected. Call connections/startFlow with provider=\"convex\" first.",
    400,
  );

  if (input.iconStorageId) await validateIcon(ctx, input.iconStorageId);

  const allocated = await allocateSlug(ctx, name, 1);
  ensure(allocated, `Could not allocate a unique slug for "${name}". Choose a different app name.`, 409);

  const platforms = [...new Set(["web" as const, ...(input.platforms ?? [])])];
  const features = normalizeFeatures(input.features);

  const created = await appMachine.create(
    ctx,
    {
      userId: input.userId,
      idempotencyKey,
      name,
      ...(input.iconStorageId ? { iconStorageId: input.iconStorageId } : {}),
      platforms,
      features,
      visibility: input.visibility ?? "private",
    },
    {
      type: "START",
      slug: allocated.slug,
      githubOwner: account.github.owner,
      githubInstallationId: account.github.installationId,
      convexTeamId: account.convex.teamId,
    },
  );
  const row = await ctx.db.get("apps", created.id);
  ensure(row, "Failed to read newly created app.", 500);
  return presentApp(ctx, row);
}

export const startCreate = platform.internalMutation({
  platforms: true,
  description: "Start resumable creation of an app (reserves slug immediately and provisions GitHub, Convex, and secrets asynchronously).",
  args: { userId: v.id("users"), ...startCreateFields },
  returns: appView,
  handler: (ctx, input): Promise<AppView> => startCreateImpl(ctx, input),
});

export const startCreateVerified = internalMutation({
  args: { userId: v.id("users"), ...createAppFields },
  returns: appView,
  handler: (ctx, input): Promise<AppView> => startCreateImpl(ctx, input),
});

export const retryCreate = platform.internalMutation({
  platforms: true,
  description: "Resume a paused or retrying app creation from its saved checkpoint without recreating completed resources.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: appView,
  handler: async (ctx, { userId, appId }): Promise<AppView> => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "App deletion is already in progress.", 409);
    if (app.state.kind === "ready" || app.state.kind === "creating_github" || app.state.kind === "creating_convex" || app.state.kind === "syncing_secrets") {
      return presentApp(ctx, app);
    }
    const account = await ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    ensure(
      account?.github,
      "GitHub is not connected. Call connections/startFlow with provider=\"github\" first.",
      400,
    );
    ensure(
      account?.convex,
      "Convex is not connected. Call connections/startFlow with provider=\"convex\" first.",
      400,
    );
    await appMachine.send(ctx, appId, {
      type: "RETRY",
      githubOwner: account.github.owner,
      githubInstallationId: account.github.installationId,
      convexTeamId: account.convex.teamId,
    });
    const updated = await ctx.db.get("apps", appId);
    ensure(updated, "App not found.", 404);
    return presentApp(ctx, updated);
  },
});

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof ConvexError && typeof err.data === "string" && err.data.trim()) return err.data;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

const isTransientError = (err: unknown) => err instanceof HttpError && (err.status === 429 || err.status >= 500);

export const getPreflightContext = internalQuery({
  args: {
    userId: v.id("users"),
    name: v.optional(v.string()),
    iconStorageId: v.optional(v.id("_storage")),
    idempotencyKey: v.optional(v.string()),
  },
  returns: v.object({
    existingApp: v.union(appView, v.null()),
    account: v.union(schema.doc("connections"), v.null()),
    cleanName: v.optional(v.string()),
    allocatedSlug: v.optional(v.string()),
    inputIssues: v.array(v.object({ errorCode: v.string(), message: v.string() })),
  }),
  handler: async (ctx, { userId, name, iconStorageId, idempotencyKey }) => {
    ensure(await ctx.db.get("users", userId), "Account unavailable.", 404);

    const trimmedKey = idempotencyKey?.trim();
    if (trimmedKey) {
      const existing = await ctx.db
        .query("apps")
        .withIndex("by_userId_and_idempotencyKey", (q) => q.eq("userId", userId).eq("idempotencyKey", trimmedKey))
        .first();
      if (existing) {
        return { existingApp: await presentApp(ctx, existing), account: null, inputIssues: [] };
      }
    }

    const account = await ctx.db.query("connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    const inputIssues: Array<{ errorCode: string; message: string }> = [];
    let cleanName: string | undefined;
    let allocatedSlug: string | undefined;

    if (name !== undefined) {
      try {
        cleanName = validateAppName(name);
      } catch (err) {
        inputIssues.push({ errorCode: "invalid_input", message: extractErrorMessage(err, "Invalid app name.") });
      }
      if (cleanName) {
        const allocated = await allocateSlug(ctx, cleanName, 1);
        if (allocated) {
          allocatedSlug = allocated.slug;
        } else {
          inputIssues.push({
            errorCode: "slug_exhausted",
            message: `Could not allocate a unique slug for "${cleanName}". Choose a different app name.`,
          });
        }
      }
    }

    if (iconStorageId !== undefined) {
      const meta = await ctx.db.system.get("_storage", iconStorageId);
      if (!meta) {
        inputIssues.push({ errorCode: "invalid_input", message: "Uploaded app icon not found." });
      } else if (meta.size > MAX_APP_ICON_BYTES) {
        inputIssues.push({ errorCode: "invalid_input", message: "App icon must be 5 MB or smaller." });
      }
    }

    return {
      existingApp: null,
      account,
      ...(cleanName !== undefined ? { cleanName } : {}),
      ...(allocatedSlug !== undefined ? { allocatedSlug } : {}),
      inputIssues,
    };
  },
});

async function runPreflight(
  ctx: ActionCtx,
  input: {
    userId: Id<"users">;
    name?: string;
    platforms?: Array<Infer<typeof platformValidator>>;
    features?: Array<Infer<typeof appFeature>>;
    iconStorageId?: Id<"_storage">;
    iconSvg?: string;
    iconDataUrl?: string;
    idempotencyKey?: string;
  },
  opts: { advisory: boolean },
): Promise<
  | { existingApp: AppView }
  | {
      existingApp: null;
      inlineIcon?: { bytes: Uint8Array<ArrayBuffer>; contentType: string };
      githubTransient: boolean;
      convexTransient: boolean;
      result: AppPreflightResult;
    }
> {
  const pre = await ctx.runQuery(internal.apps.internal.getPreflightContext, {
    userId: input.userId,
    ...(input.name !== undefined ? { name: input.name } : {}),
    ...(input.iconStorageId !== undefined ? { iconStorageId: input.iconStorageId } : {}),
    ...(input.idempotencyKey !== undefined ? { idempotencyKey: input.idempotencyKey } : {}),
  });
  if (pre.existingApp) return { existingApp: pre.existingApp };

  const inputIssues = [...pre.inputIssues];
  let inlineIcon: { bytes: Uint8Array<ArrayBuffer>; contentType: string } | undefined;
  if (input.iconStorageId && inputIssues.length === 0) {
    try {
      await inspectUploadedIcon(ctx, input.iconStorageId, { clone: false });
    } catch (err) {
      inputIssues.push({ errorCode: "invalid_input", message: extractErrorMessage(err, "Invalid app icon.") });
    }
  } else if (!input.iconStorageId) {
    if (input.iconDataUrl !== undefined) {
      try {
        inlineIcon = parseIconDataUrl(input.iconDataUrl);
      } catch (err) {
        inputIssues.push({ errorCode: "invalid_input", message: extractErrorMessage(err, "Invalid icon image.") });
      }
    } else if (input.iconSvg !== undefined) {
      try {
        const cleanSvg = sanitizeSvgIcon(input.iconSvg);
        const encoded = new TextEncoder().encode(cleanSvg);
        const bytes = new Uint8Array(new ArrayBuffer(encoded.byteLength));
        bytes.set(encoded);
        inlineIcon = { bytes, contentType: "image/svg+xml" };
      } catch (err) {
        inputIssues.push({ errorCode: "invalid_input", message: extractErrorMessage(err, "Invalid SVG icon.") });
      }
    }
  }

  const checkGithub = async (): Promise<{
    ok: boolean;
    transient: boolean;
    owner?: string;
    slugTakenOnGithub?: boolean;
    errorCode?: string;
    message?: string;
  }> => {
    const gh = pre.account?.github;
    if (!gh) {
      return {
        ok: false,
        transient: false,
        errorCode: "github_not_connected",
        message: 'GitHub is not connected. Call connections/startFlow with provider="github" first.',
      };
    }
    try {
      const verified = await verifyGithubAccess(input.userId, gh, async (tokens) => {
        await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
          userId: input.userId,
          installationId: gh.installationId,
          ...tokens,
        });
      });
      if (!verified.ok) {
        return { ok: false, transient: false, owner: gh.owner, errorCode: verified.errorCode, message: verified.message };
      }
      const slugTakenOnGithub =
        opts.advisory && pre.allocatedSlug
          ? await checkGithubRepoExists(
              verified.repoClient,
              gh.owner,
              pre.allocatedSlug,
              verified.repositorySelection === "all",
            )
          : undefined;
      return { ok: true, transient: false, owner: gh.owner, slugTakenOnGithub };
    } catch (err) {
      const transient = isTransientError(err);
      return {
        ok: false,
        transient,
        owner: gh.owner,
        errorCode: transient ? "github_unavailable" : "github_error",
        message: extractErrorMessage(err, "GitHub verification failed."),
      };
    }
  };

  const checkConvex = async (): Promise<{
    ok: boolean;
    transient: boolean;
    teamId?: number;
    teamSlug?: string;
    projectCount?: number;
    projectCountHasMore?: boolean;
    errorCode?: string;
    message?: string;
  }> => {
    const cx = pre.account?.convex;
    if (!cx) {
      return {
        ok: false,
        transient: false,
        errorCode: "convex_not_connected",
        message: 'Convex is not connected. Call connections/startFlow with provider="convex" first.',
      };
    }
    try {
      const verified = await verifyConvexToken(input.userId, cx);
      if (!verified.ok) {
        return {
          ok: false,
          transient: false,
          teamId: cx.teamId,
          teamSlug: cx.teamSlug,
          errorCode: verified.errorCode,
          message: verified.message,
        };
      }
      const counts = opts.advisory ? await countConvexTeamProjects(verified.data, cx.teamId) : null;
      return {
        ok: true,
        transient: false,
        teamId: cx.teamId,
        teamSlug: cx.teamSlug,
        ...(counts ? { projectCount: counts.count, projectCountHasMore: counts.hasMore } : {}),
      };
    } catch (err) {
      const transient = isTransientError(err);
      return {
        ok: false,
        transient,
        teamId: cx.teamId,
        teamSlug: cx.teamSlug,
        errorCode: transient ? "convex_unavailable" : "convex_error",
        message: extractErrorMessage(err, "Convex verification failed."),
      };
    }
  };

  const [ghCheck, cxCheck] = await Promise.all([checkGithub(), checkConvex()]);
  const warnings: string[] = [];
  if (ghCheck.slugTakenOnGithub === true && pre.allocatedSlug && ghCheck.owner) {
    warnings.push(
      `Repository ${ghCheck.owner}/${pre.allocatedSlug} already exists on GitHub; creation will automatically allocate the next available suffix.`,
    );
  }
  if (cxCheck.projectCount !== undefined && (cxCheck.projectCount >= CONVEX_FREE_PROJECT_LIMIT || cxCheck.projectCountHasMore)) {
    const label = cxCheck.projectCountHasMore ? `${cxCheck.projectCount}+` : String(cxCheck.projectCount);
    warnings.push(
      `Convex team ${cxCheck.teamSlug} currently has ${label} projects. Free Convex accounts are capped at ${CONVEX_FREE_PROJECT_LIMIT} projects — creation may fail with convex_project_limit unless you delete an unused project or are on a paid plan.`,
    );
  }

  const preview =
    pre.cleanName && pre.allocatedSlug && pre.account?.github
      ? {
          name: pre.cleanName,
          slug: pre.allocatedSlug,
          packageName: defaultPackageName(pre.account.github.owner, pre.allocatedSlug),
          url: appOrigin(pre.allocatedSlug),
          githubOwner: pre.account.github.owner,
          platforms: [...new Set(["web" as const, ...(input.platforms ?? [])])],
          features: normalizeFeatures(input.features),
          ...(ghCheck.slugTakenOnGithub !== undefined ? { slugTakenOnGithub: ghCheck.slugTakenOnGithub } : {}),
        }
      : undefined;

  const inputCheck = inputIssues.length
    ? { ok: false, errorCode: inputIssues[0].errorCode, message: inputIssues.map((i) => i.message).join(" ") }
    : { ok: true };

  return {
    existingApp: null,
    ...(inlineIcon !== undefined ? { inlineIcon } : {}),
    githubTransient: ghCheck.transient,
    convexTransient: cxCheck.transient,
    result: {
      ok: inputCheck.ok && ghCheck.ok && cxCheck.ok,
      ...(preview ? { preview } : {}),
      checks: {
        input: inputCheck,
        github: {
          ok: ghCheck.ok,
          ...(ghCheck.owner !== undefined ? { owner: ghCheck.owner } : {}),
          ...(ghCheck.errorCode !== undefined ? { errorCode: ghCheck.errorCode } : {}),
          ...(ghCheck.message !== undefined ? { message: ghCheck.message } : {}),
        },
        convex: {
          ok: cxCheck.ok,
          ...(cxCheck.teamId !== undefined ? { teamId: cxCheck.teamId } : {}),
          ...(cxCheck.teamSlug !== undefined ? { teamSlug: cxCheck.teamSlug } : {}),
          ...(cxCheck.projectCount !== undefined ? { projectCount: cxCheck.projectCount } : {}),
          ...(cxCheck.projectCountHasMore !== undefined ? { projectCountHasMore: cxCheck.projectCountHasMore } : {}),
          ...(cxCheck.errorCode !== undefined ? { errorCode: cxCheck.errorCode } : {}),
          ...(cxCheck.message !== undefined ? { message: cxCheck.message } : {}),
        },
      },
      warnings,
    },
  };
}

async function waitForCreate(ctx: ActionCtx, userId: Id<"users">, initial: AppView): Promise<AppView> {
  let view = initial;
  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (let delay = 250; view.status !== "ready" && Date.now() < deadline; delay = Math.min(1_000, delay * 1.5)) {
    if (view.status === "needs_attention" && view.error) {
      throw new ConvexError(`[${view.error.code}] ${view.error.message} (appId: ${view.appId})`);
    }
    await new Promise((r) => setTimeout(r, delay));
    const latest = await ctx.runQuery(internal.apps.internal.get, { userId, appId: view.appId });
    if (!latest) break;
    view = latest;
  }
  if (view.status === "needs_attention" && view.error) {
    throw new ConvexError(`[${view.error.code}] ${view.error.message} (appId: ${view.appId})`);
  }
  return view;
}

export const preflight = platform.internalAction({
  platforms: true,
  description:
    "Run a read-only dry run before creating an app: validates input, verifies GitHub and Convex credentials/permissions in parallel, previews the slug/packageName/URL, and warns if Convex project count is near or at the 40-project free limit.",
  args: { userId: v.id("users"), ...preflightActionFields },
  returns: appPreflightResult,
  handler: async (ctx, input): Promise<AppPreflightResult> => {
    const checked = await runPreflight(ctx, input, { advisory: true });
    if (checked.existingApp) throw new ConvexError("Unexpected existing app during preflight.");
    return checked.result;
  },
});

export const create = platform.internalAction({
  platforms: true,
  description: "Create an app with optional logo (iconStorageId, iconDataUrl, or iconSvg) and wait for GitHub, Convex, and secret provisioning to finish.",
  args: { userId: v.id("users"), ...createActionFields },
  returns: appView,
  handler: async (ctx, { iconSvg, iconDataUrl, wait = true, ...fields }): Promise<AppView> => {
    const gate = await runPreflight(ctx, { ...fields, iconSvg, iconDataUrl }, { advisory: false });
    if (gate.existingApp) return wait ? waitForCreate(ctx, fields.userId, gate.existingApp) : gate.existingApp;

    const failures: Array<{ errorCode: string; message: string }> = [];
    if (!gate.result.checks.input.ok && gate.result.checks.input.message) {
      failures.push({
        errorCode: gate.result.checks.input.errorCode ?? "invalid_input",
        message: gate.result.checks.input.message,
      });
    }
    if (!gate.result.checks.github.ok && !gate.githubTransient && gate.result.checks.github.message) {
      failures.push({
        errorCode: gate.result.checks.github.errorCode ?? "github_error",
        message: gate.result.checks.github.message,
      });
    }
    if (!gate.result.checks.convex.ok && !gate.convexTransient && gate.result.checks.convex.message) {
      failures.push({
        errorCode: gate.result.checks.convex.errorCode ?? "convex_error",
        message: gate.result.checks.convex.message,
      });
    }
    if (failures.length) {
      throw new ConvexError(failures.map((f) => `[${f.errorCode}] ${f.message}`).join(" "));
    }

    let iconStorageId: Id<"_storage"> | undefined;
    let uploadedIconId: Id<"_storage"> | undefined;
    if (fields.iconStorageId) {
      const checked = await inspectUploadedIcon(ctx, fields.iconStorageId, { clone: true });
      iconStorageId = checked.storageId;
      uploadedIconId = checked.createdBlobId;
    } else if (gate.inlineIcon !== undefined) {
      uploadedIconId = await ctx.storage.store(new Blob([gate.inlineIcon.bytes], { type: gate.inlineIcon.contentType }));
      iconStorageId = uploadedIconId;
    }

    let view: AppView;
    try {
      view = await ctx.runMutation(internal.apps.internal.startCreateVerified, {
        ...fields,
        ...(iconStorageId ? { iconStorageId } : {}),
      });
    } catch (err) {
      if (uploadedIconId) await ctx.runMutation(internal.apps.internal.deleteTempIcon, { storageId: uploadedIconId }).catch(() => {});
      throw err;
    }
    if (uploadedIconId) {
      await ctx.runMutation(internal.apps.internal.deleteTempIcon, { storageId: uploadedIconId, appId: view.appId }).catch(() => {});
    }

    return wait ? waitForCreate(ctx, fields.userId, view) : view;
  },
});

export const update = platform.internalAction({
  platforms: true,
  description: "Update an app's name, visibility, platforms, features, or logo (iconStorageId, iconDataUrl, iconSvg, or clearIcon); automatically provisions a permanent Android upload keystore if Android is added.",
  args: { userId: v.id("users"), ...updateAppFields },
  returns: appView,
  handler: async (ctx, { userId, appId, name, platforms, features, visibility, iconStorageId, iconSvg, iconDataUrl, clearIcon }): Promise<AppView> => {
    const owned = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
    ensure(owned, "App not found.", 404);
    let nextIconId: Id<"_storage"> | undefined;
    let uploadedIconId: Id<"_storage"> | undefined;
    if (!clearIcon) {
      if (iconStorageId && iconStorageId !== owned.iconStorageId) {
        const checked = await inspectUploadedIcon(ctx, iconStorageId, { clone: true });
        nextIconId = checked.storageId;
        uploadedIconId = checked.createdBlobId;
      } else if (!iconStorageId && iconDataUrl !== undefined) {
        const parsed = parseIconDataUrl(iconDataUrl);
        uploadedIconId = await ctx.storage.store(new Blob([parsed.bytes], { type: parsed.contentType }));
        nextIconId = uploadedIconId;
      } else if (!iconStorageId && iconSvg !== undefined) {
        const cleanSvg = sanitizeSvgIcon(iconSvg);
        uploadedIconId = await ctx.storage.store(new Blob([cleanSvg], { type: "image/svg+xml" }));
        nextIconId = uploadedIconId;
      }
    }

    let res: { ready: boolean; needAndroidKeystore: boolean };
    try {
      res = await ctx.runMutation(internal.apps.internal.applyUpdate, {
        userId,
        appId,
        ...(name !== undefined ? { name } : {}),
        ...(platforms !== undefined ? { platforms } : {}),
        ...(features !== undefined ? { features } : {}),
        ...(visibility !== undefined ? { visibility } : {}),
        ...(nextIconId !== undefined ? { iconStorageId: nextIconId } : {}),
        ...(clearIcon !== undefined ? { clearIcon } : {}),
      });
    } catch (err) {
      if (uploadedIconId) await ctx.runMutation(internal.apps.internal.deleteTempIcon, { storageId: uploadedIconId }).catch(() => {});
      throw err;
    }
    if (uploadedIconId) {
      await ctx.runMutation(internal.apps.internal.deleteTempIcon, { storageId: uploadedIconId, appId }).catch(() => {});
    }

    let createdKeystore = false;
    if (res.needAndroidKeystore) {
      const generated: { androidKeystore?: { alias: string; base64: string; password: string } } = await ctx.runAction(
        internal.lib.secretsNode.generateAppKeys,
        { ota: false, androidKeystore: true },
      );
      if (generated.androidKeystore) {
        const sealed = await sealAndroidKeystore(userId, appId, generated.androidKeystore);
        createdKeystore = await ctx.runMutation(internal.apps.internal.ensureAndroidKeystore, {
          userId,
          appId,
          androidKeystore: sealed,
        });
      }
    }

    if (res.ready && (platforms !== undefined || features !== undefined || createdKeystore)) {
      await runAppSync(ctx, userId, appId);
    }

    const updated = await ctx.runQuery(internal.apps.internal.get, { userId, appId });
    ensure(updated, "App not found.", 404);
    return updated;
  },
});

const remove = platform.internalAction({
  platforms: true,
  destructive: true,
  description: "Permanently delete an app along with its GitHub repository, Convex project, previews, deployments, and secrets.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: deleteAppResult,
  handler: async (ctx, { userId, appId }): Promise<DeleteAppResult> => {
    const claim: {
      deleteSeq: number;
      github?: Infer<typeof appGithubInfo>;
      convexProjectId?: number;
      account: Doc<"connections"> | null;
    } = await ctx.runMutation(internal.apps.internal.beginDelete, { userId, appId });

    let remoteMutated = false;
    const hooks = {
      beforeDelete: async () => {
        const active = await ctx.runQuery(internal.apps.internal.hasDeleteClaim, {
          userId,
          appId,
          deleteSeq: claim.deleteSeq,
        });
        ensure(active, "App deletion state changed. Retry delete.", 409);
      },
      onAmbiguous: async () => {
        remoteMutated = true;
        await ctx.runMutation(internal.apps.internal.commitDelete, {
          userId,
          appId,
          deleteSeq: claim.deleteSeq,
        });
      },
    };

    let deletedGithubRepo = false;
    let deletedConvexProject = false;
    try {
      if (claim.github && claim.account?.github) {
        deletedGithubRepo = await deleteGithubRepo(
          userId,
          claim.account.github,
          claim.github.repoName,
          claim.github.repositoryId,
          async (tokens) => {
            await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
              userId,
              installationId: claim.account!.github!.installationId,
              ...tokens,
            });
          },
          hooks,
        );
        remoteMutated = true;
        // Checkpoint confirmed GitHub deletion before deleting Convex so retries skip GitHub on selected-repo scopes.
        await ctx.runMutation(internal.apps.internal.markGithubDeleted, { userId, appId });
      }

      if (claim.convexProjectId !== undefined && claim.account?.convex) {
        deletedConvexProject = await deleteConvexProject(userId, claim.account.convex, claim.convexProjectId, hooks);
      }
    } catch (err) {
      if (!remoteMutated) {
        await ctx.runMutation(internal.apps.internal.abortDelete, { userId, appId, deleteSeq: claim.deleteSeq }).catch(() => {});
      }
      throw err;
    }

    let deletedDeployments = 0;
    let deletedPreviews = 0;
    let deletedFiles = 0;
    for (;;) {
      const batch = await ctx.runMutation(internal.apps.internal.purgeRecords, {
        userId,
        appId,
        deleteSeq: claim.deleteSeq,
      });
      deletedDeployments += batch.deletedDeployments;
      deletedPreviews += batch.deletedPreviews;
      deletedFiles += batch.deletedFiles;
      if (batch.done) break;
    }

    return { appId, deletedGithubRepo, deletedConvexProject, deletedPreviews, deletedDeployments, deletedFiles };
  },
});
export { remove as delete };

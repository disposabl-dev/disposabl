import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import type { ActionCtx, QueryCtx } from "../_generated/server";
import { runAppSync } from "../connections/internal";
import { deploymentView, latestDeployments, type DeploymentView } from "../deployments/internal";
import { internalMutation, internalQuery, platform } from "../functions";
import { readAccount } from "../lib/account";
import {
  appConvex,
  CONVEX_FREE_PROJECT_LIMIT,
  countConvexTeamProjects,
  deleteConvexProject,
  verifyConvexToken,
} from "../lib/convex";
import {
  ALLOWED_APP_ICON_TYPES,
  appOrigin,
  brandDeployment,
  defaultPackageName,
  ensure,
  errorMessage,
  isTransientHttpError,
  MAX_APP_ICON_BYTES,
  MAX_APP_ICON_SVG_BYTES,
  MAX_DNS_LABEL,
  parseIconDataUrl,
  sanitizeSvgIcon,
  validateIconBytes,
} from "../lib/core";
import { defined } from "../lib/crypto";
import {
  appGithub,
  appGithubOwner,
  checkGithubRepoExists,
  deleteGithubRepo,
  verifyGithubAccess,
} from "../lib/github";
import { sealAndroidKeystore } from "../lib/google";
import { primaryVerifiedDomain } from "../lib/domains";
import {
  appMachine,
  deploymentMachine,
  domainMachine,
  notificationProviderMachine,
  previewMachine,
  publishDraftMachine,
  publishStoreMachine,
  publishSubmissionMachine,
} from "../machines";
import { bumpAnalyticsConfigSeq, markAnalyticsInactive } from "../analytics/internal";
import { bumpNotificationConfigSeq } from "../notifications/internal";
import { closedPreviewBranches } from "../previews/internal";
import schema, { androidKeystore, secretTarget } from "../schema";
import {
  appAccessLevel,
  appConvexInfo,
  appErrorCode,
  appFeature,
  appGithubInfo,
  appMemberRole,
  appStage,
  appVisibility,
  platform as platformValidator,
} from "../states";
import {
  getOwnedApp,
  loadAppBundle,
  normalizeInviteEmail,
  readAppConn,
  readAppSecrets,
  resolveAppAccess,
  resolveVerifiedUserEmail,
  upsertAppConn,
  type AppAccessLevel,
} from "./access";

const WAIT_TIMEOUT_MS = 25_000,
  MAX_APP_MEMBERS = 50,
  textEnc = new TextEncoder();
const iconFields = {
  iconStorageId: v.optional(v.id("_storage")),
  iconSvg: v.optional(v.string()),
  iconDataUrl: v.optional(v.string()),
};

export const startCreateFields = {
  name: v.string(),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  visibility: v.optional(appVisibility),
  idempotencyKey: v.optional(v.string()),
};
export const createActionFields = {
  ...startCreateFields,
  ...iconFields,
  wait: v.optional(v.boolean()),
};
export const preflightActionFields = {
  name: v.optional(v.string()),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  ...iconFields,
};
export const updateAppFields = {
  appId: v.id("apps"),
  name: v.optional(v.string()),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  visibility: v.optional(appVisibility),
  ...iconFields,
  clearIcon: v.optional(v.boolean()),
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
  customDomain: v.optional(v.string()),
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
    visibility: v.literal("private"),
  }),
  v.object({ kind: v.literal("app"), summary: appSummary }),
);
export type PublicAppResult = Infer<typeof publicAppResult>;

type InlineIcon = { bytes: Uint8Array<ArrayBuffer>; contentType: string };
type PurgeCtx = JobCtx<DataModel> & InternalCtx;

const validateAppName = (raw: string) => {
  const n = raw.trim(),
    len = [...n].length;
  ensure(
    len >= 3 && len <= 100 && /[\p{L}\p{N}]/u.test(n) && !/[\p{Cc}]/u.test(n),
    "Use a name of 3–100 characters containing a letter or number.",
    400,
  );
  return n;
};
const normalizeFeatures = (raw?: Infer<typeof appFeature>[]) => {
  const s = new Set(raw ?? []);
  if (s.has("payments")) s.add("authentication");
  return [...s];
};
const requireConnectedAccount = async (ctx: Pick<QueryCtx, "db">, userId: Id<"users">) => {
  const account = await readAccount(ctx, userId);
  ensure(
    account?.github,
    'GitHub is not connected. Call connections/startFlow with provider="github" first.',
    400,
  );
  ensure(
    account?.convex,
    'Convex is not connected. Call connections/startFlow with provider="convex" first.',
    400,
  );
  return { github: account.github, convex: account.convex };
};

function parseInlineIcon(input: {
  iconDataUrl?: string;
  iconSvg?: string;
}): InlineIcon | undefined {
  if (input.iconDataUrl !== undefined) return parseIconDataUrl(input.iconDataUrl);
  if (input.iconSvg === undefined) return undefined;
  const enc = textEnc.encode(sanitizeSvgIcon(input.iconSvg)),
    bytes = new Uint8Array(new ArrayBuffer(enc.byteLength));
  bytes.set(enc);
  return { bytes, contentType: "image/svg+xml" };
}

async function validateIcon(ctx: QueryCtx, iconStorageId: Id<"_storage">) {
  const meta = await ctx.db.system.get("_storage", iconStorageId);
  ensure(meta, "Uploaded app icon not found.", 400);
  ensure(meta.size <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);
  const ct = meta.contentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  ensure(ALLOWED_APP_ICON_TYPES.has(ct), "App icon must be a PNG, JPEG, WebP, or SVG image.", 400);
  if (ct === "image/svg+xml")
    ensure(meta.size <= MAX_APP_ICON_SVG_BYTES, "App icon SVG must be 64 KB or smaller.", 400);
}

async function inspectUploadedIcon(ctx: ActionCtx, storageId: Id<"_storage">, clone: boolean) {
  const blob = await ctx.storage.get(storageId);
  ensure(blob, "Uploaded app icon not found.", 400);
  ensure(blob.size <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);
  const parsed = validateIconBytes(new Uint8Array(await blob.arrayBuffer()), blob.type);
  if (!clone) return { storageId };
  const cleanId = await ctx.storage.store(new Blob([parsed.bytes], { type: parsed.contentType }));
  return { storageId: cleanId, createdBlobId: cleanId };
}

async function withStoredIcon<T>(
  ctx: ActionCtx,
  opts: {
    iconStorageId?: Id<"_storage">;
    currentIconId?: Id<"_storage">;
    iconDataUrl?: string;
    iconSvg?: string;
    preParsed?: InlineIcon;
    skip?: boolean;
  },
  fn: (iconStorageId?: Id<"_storage">) => Promise<{ result: T; appId?: Id<"apps"> }>,
): Promise<T> {
  let iconStorageId: Id<"_storage"> | undefined, uploadedIconId: Id<"_storage"> | undefined;
  if (!opts.skip) {
    if (opts.iconStorageId && opts.iconStorageId !== opts.currentIconId) {
      const c = await inspectUploadedIcon(ctx, opts.iconStorageId, true);
      iconStorageId = c.storageId;
      uploadedIconId = c.createdBlobId;
    } else if (!opts.iconStorageId) {
      const inline = opts.preParsed ?? parseInlineIcon(opts);
      if (inline)
        iconStorageId = uploadedIconId = await ctx.storage.store(
          new Blob([inline.bytes], { type: inline.contentType }),
        );
    }
  }
  let out: { result: T; appId?: Id<"apps"> };
  try {
    out = await fn(iconStorageId);
  } catch (err) {
    if (uploadedIconId)
      await ctx
        .runMutation(internal.apps.internal.deleteTempIcon, { storageId: uploadedIconId })
        .catch(() => {});
    throw err;
  }
  if (uploadedIconId)
    await ctx
      .runMutation(internal.apps.internal.deleteTempIcon, {
        storageId: uploadedIconId,
        ...(out.appId && { appId: out.appId }),
      })
      .catch(() => {});
  return out.result;
}

export async function allocateSlug(
  ctx: QueryCtx,
  name: string,
  from = 1,
): Promise<{ slug: string; attempt: number } | null> {
  const base =
    name
      .toLowerCase()
      .match(/[a-z0-9]+/g)
      ?.join("-") ?? "app";
  for (let n = from; n <= 99; n++) {
    const sfx = n === 1 ? "" : `-${n}`,
      slug = (base.slice(0, MAX_DNS_LABEL - sfx.length).replace(/-+$/, "") || "app") + sfx;
    if (
      !(await ctx.db
        .query("apps")
        .withIndex("by_slug", (q) => q.eq("state.slug", slug))
        .first())
    )
      return { slug, attempt: n };
  }
  return null;
}

export async function presentApp(
  ctx: Pick<QueryCtx, "db" | "storage">,
  app: Doc<"apps">,
  access: AppAccessLevel = "owner",
  prefetchedDomains?: readonly Doc<"domains">[],
): Promise<AppView> {
  const [iconUrl, domains] = await Promise.all([
    app.iconStorageId
      ? ctx.storage.getUrl(app.iconStorageId).then((u) => u ?? undefined)
      : Promise.resolve(undefined),
    prefetchedDomains !== undefined
      ? Promise.resolve(prefetchedDomains)
      : ctx.db
          .query("domains")
          .withIndex("by_appId_and_hostname", (q) => q.eq("appId", app._id))
          .collect(),
  ]);
  const verifiedDomain = primaryVerifiedDomain(domains);
  const customDomain = verifiedDomain?.hostname;
  const liveOrigin = customDomain ? `https://${customDomain}` : appOrigin(app.state.slug);
  const isOwner = access === "owner",
    github = isOwner ? appGithub(app) : undefined,
    convex = isOwner ? appConvex(app) : undefined;
  const error =
    isOwner && (app.state.kind === "retry_wait" || app.state.kind === "needs_attention")
      ? {
          stage: app.state.resumeStage,
          code: app.state.errorCode,
          message: app.state.errorMessage,
          ...(app.state.kind === "retry_wait" && { nextRetryAt: app.state.nextRetryAt }),
        }
      : undefined;
  return {
    appId: app._id,
    name: app.name,
    slug: app.state.slug,
    platforms: app.platforms,
    features: app.features,
    visibility: app.visibility,
    access,
    status: app.state.kind,
    createdAt: app._creationTime,
    ...(isOwner && { packageName: defaultPackageName(appGithubOwner(app), app.state.slug) }),
    ...(app.state.kind === "ready" && { url: liveOrigin }),
    ...defined({ github, convex, customDomain, iconUrl, error }),
  };
}

export async function presentAppSummary(
  ctx: QueryCtx,
  app: Doc<"apps">,
  access: AppAccessLevel = "owner",
): Promise<AppSummary> {
  const canSeePreviews = access === "owner" || access === "write";
  const previewRows = (kind: "pending" | "published") =>
    canSeePreviews
      ? ctx.db
          .query("previews")
          .withIndex("by_appId_and_state", (q) => q.eq("appId", app._id).eq("state.kind", kind))
          .order("desc")
          .take(100)
      : Promise.resolve([]);
  const [domains, rawDeployments, pending, published] = await Promise.all([
    ctx.db
      .query("domains")
      .withIndex("by_appId_and_hostname", (q) => q.eq("appId", app._id))
      .collect(),
    latestDeployments(ctx, app._id, undefined, app.platforms, { onlySuccess: access === "read" }),
    previewRows("pending"),
    previewRows("published"),
  ]);
  const [view, closed] = await Promise.all([
    presentApp(ctx, app, access, domains),
    pending.length
      ? closedPreviewBranches(
          ctx,
          app._id,
          pending.map((p) => p.branch),
        )
      : Promise.resolve(null),
  ]);
  const verifiedDomain = primaryVerifiedDomain(domains);
  const liveOrigin = verifiedDomain
    ? `https://${verifiedDomain.hostname}`
    : appOrigin(app.state.slug);
  const deployments: DeploymentView[] = rawDeployments.map((d) => brandDeployment(d, liveOrigin));
  return {
    app: view,
    deployments,
    previewCount: canSeePreviews
      ? (closed ? pending.filter((p) => !closed.has(p.branch)).length : pending.length) +
        published.length
      : 0,
    lastActivityAt: Math.max(app._creationTime, ...deployments.map((d) => d.updatedAt)),
  };
}

export async function purgeAppRecordsBatch(ctx: PurgeCtx, userId: Id<"users">, app: Doc<"apps">) {
  const appId = app._id,
    deployments = await ctx.db
      .query("deployments")
      .withIndex("by_commit", (q) => q.eq("appId", appId))
      .take(25),
    fileIds: string[] = [];
  for (const d of deployments) {
    if (d.state.kind === "building" || d.state.kind === "success")
      for (const a of d.state.artifacts ?? []) fileIds.push(a.fileId);
    await deploymentMachine.purge(ctx, d._id, { force: true });
  }
  const deletedFiles = fileIds.length
    ? await ctx.runMutation(components.files.lib.deleteFiles, { fileIds, userId })
    : 0;
  if (deployments.length === 25)
    return { done: false, deletedDeployments: 25, deletedPreviews: 0, deletedFiles };

  const previews = await ctx.db
    .query("previews")
    .withIndex("by_appId_and_slug", (q) => q.eq("appId", appId))
    .take(25);
  for (const p of previews) await previewMachine.purge(ctx, p._id, { force: true });
  const counts = {
    deletedDeployments: deployments.length,
    deletedPreviews: previews.length,
    deletedFiles,
  };
  if (previews.length === 25) return { done: false, ...counts };

  const [closures, secrets, members] = await Promise.all([
    ctx.db
      .query("previewClosures")
      .withIndex("by_appId_and_branch", (q) => q.eq("appId", appId))
      .take(50),
    ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) => q.eq("appId", appId))
      .take(50),
    ctx.db
      .query("appMembers")
      .withIndex("by_appId_and_email", (q) => q.eq("appId", appId))
      .take(50),
  ]);
  await Promise.all([
    ...closures.map((c) => ctx.db.delete("previewClosures", c._id)),
    ...secrets.map((s) => ctx.db.delete("appSecrets", s._id)),
    ...members.map((m) => ctx.db.delete("appMembers", m._id)),
  ]);
  if (closures.length === 50 || secrets.length === 50 || members.length === 50)
    return { done: false, ...counts };

  const [appConn, notifProviders, domains, pubStores, pubDrafts, pubSubs, pubEvents] =
    await Promise.all([
      readAppConn(ctx, appId),
      ctx.db
        .query("notificationProviders")
        .withIndex("by_app_and_provider", (q) => q.eq("appId", appId))
        .take(25),
      ctx.db
        .query("domains")
        .withIndex("by_appId_and_hostname", (q) => q.eq("appId", appId))
        .take(25),
      ctx.db
        .query("publishStores")
        .withIndex("by_app_store", (q) => q.eq("appId", appId))
        .take(25),
      ctx.db
        .query("publishDrafts")
        .withIndex("by_app_store", (q) => q.eq("appId", appId))
        .take(25),
      ctx.db
        .query("publishSubmissions")
        .withIndex("by_app_store_target", (q) => q.eq("appId", appId))
        .take(25),
      ctx.db
        .query("publishEvents")
        .withIndex("by_app_time", (q) => q.eq("appId", appId))
        .take(50),
    ]);
  await Promise.all([
    ...(appConn ? [ctx.db.delete("appConnections", appConn._id)] : []),
    ...pubEvents.map((e) => ctx.db.delete("publishEvents", e._id)),
    ctx.runMutation(internal.notifications.relay.purgeAppReceipts, { appId }),
  ]);
  for (const np of notifProviders)
    await notificationProviderMachine.purge(ctx, np._id, { force: true });
  for (const dom of domains) await domainMachine.purge(ctx, dom._id, { force: true });
  for (const ps of pubStores) await publishStoreMachine.purge(ctx, ps._id, { force: true });
  const draftMediaToDelete = new Set<Id<"_storage">>();
  for (const pd of pubDrafts) {
    for (const ch of pd.changes) {
      if (ch.mediaStorageId) draftMediaToDelete.add(ch.mediaStorageId);
    }
    await publishDraftMachine.purge(ctx, pd._id, { force: true });
  }
  for (const sid of draftMediaToDelete) {
    if (await ctx.db.system.get("_storage", sid)) {
      await ctx.storage.delete(sid);
    }
  }
  for (const psub of pubSubs) await publishSubmissionMachine.purge(ctx, psub._id, { force: true });
  if (
    notifProviders.length === 25 ||
    domains.length === 25 ||
    pubStores.length === 25 ||
    pubDrafts.length === 25 ||
    pubSubs.length === 25 ||
    pubEvents.length === 50
  )
    return { done: false, ...counts };

  if (app.iconStorageId && (await ctx.db.system.get("_storage", app.iconStorageId)))
    await ctx.storage.delete(app.iconStorageId);
  await appMachine.purge(ctx, appId, { force: true });
  return { done: true, ...counts };
}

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
    const app = await getOwnedApp(ctx, userId, appId),
      cx = app ? appConvex(app) : undefined;
    return app
      ? {
          _id: app._id,
          name: app.name,
          slug: app.state.slug,
          ...(app.iconStorageId && { iconStorageId: app.iconStorageId }),
          ...(cx && { convexProjectId: cx.projectId, convexSiteUrl: cx.siteUrl }),
        }
      : null;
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
    return { app, ...(await loadAppBundle(ctx, app)) };
  },
});

export const usedProviderIds = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({
    githubRepositoryIds: v.array(v.number()),
    convexProjectIds: v.array(v.number()),
  }),
  handler: async (ctx, { userId }) => {
    const apps = await ctx.db
      .query("apps")
      .withIndex("by_userId_and_state", (q) => q.eq("userId", userId))
      .collect();
    return {
      githubRepositoryIds: apps.flatMap((a) => {
        const gh = appGithub(a);
        return gh ? [gh.repositoryId] : [];
      }),
      convexProjectIds: apps.flatMap((a) => {
        const cx = appConvex(a);
        return cx ? [cx.projectId] : [];
      }),
    };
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
  handler: async (ctx, { appId, opSeq, attemptedAt, pendingProjectId, clearPendingProject }) =>
    (
      await appMachine.trySend(ctx, appId, {
        type: "MARK_CONVEX_PROGRESS",
        opSeq,
        ...defined({ attemptedAt, pendingProjectId }),
        ...(clearPendingProject && { clearPendingProject }),
      })
    ).status === "done",
});

export const saveGeneratedKeys = internalMutation({
  args: {
    appId: v.id("apps"),
    opSeq: v.number(),
    secrets: v.array(v.object({ name: v.string(), value: v.string(), target: secretTarget })),
    androidKeystore: v.optional(androidKeystore),
  },
  returns: v.boolean(),
  handler: async (ctx, { appId, opSeq, secrets, androidKeystore: ks }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.state.kind !== "syncing_secrets" || app.state.opSeq !== opSeq) return false;
    const [existingSecrets, existingConn] = await Promise.all([
      secrets.length ? readAppSecrets(ctx, appId) : Promise.resolve([]),
      ks ? readAppConn(ctx, appId) : Promise.resolve(null),
    ]);
    const names = new Set(existingSecrets.map((s) => s.name));
    await Promise.all([
      ...secrets
        .filter((r) => !names.has(r.name))
        .map((r) =>
          ctx.db.insert("appSecrets", { appId, name: r.name, value: r.value, target: r.target }),
        ),
      ...(ks && !existingConn?.androidKeystore
        ? [upsertAppConn(ctx, appId, { androidKeystore: ks }, existingConn)]
        : []),
    ]);
    return true;
  },
});

export const resumePausedForUser = internalMutation({
  args: { userId: v.id("users") },
  returns: v.number(),
  handler: async (ctx, { userId }) => {
    const account = await readAccount(ctx, userId);
    if (!account?.github || !account.convex) return 0;
    const rows = (
      await Promise.all(
        (["needs_attention", "retry_wait"] as const).map((kind) =>
          ctx.db
            .query("apps")
            .withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", kind))
            .collect(),
        ),
      )
    ).flat();
    let resumed = 0;
    for (const app of rows)
      if (
        (
          await appMachine.trySend(ctx, app._id, {
            type: "RETRY",
            githubOwner: account.github.owner,
            githubInstallationId: account.github.installationId,
            convexTeamId: account.convex.teamId,
          })
        ).status === "done"
      )
        resumed++;
    return resumed;
  },
});

export const deleteTempIcon = internalMutation({
  args: { storageId: v.id("_storage"), appId: v.optional(v.id("apps")) },
  returns: v.null(),
  handler: async (ctx, { storageId, appId }) => {
    if (
      !(appId && (await ctx.db.get("apps", appId))?.iconStorageId === storageId) &&
      (await ctx.db.system.get("_storage", storageId))
    )
      await ctx.storage.delete(storageId);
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
    onlyIfNoIcon: v.optional(v.boolean()),
  },
  returns: v.object({
    ready: v.boolean(),
    needAndroidKeystore: v.boolean(),
    iconUrl: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    {
      userId,
      appId,
      name,
      platforms,
      features,
      visibility,
      iconStorageId,
      clearIcon,
      onlyIfNoIcon,
    },
  ) => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "Cannot update an app that is being deleted.", 409);

    const patch: Partial<
      Pick<Doc<"apps">, "name" | "platforms" | "features" | "visibility" | "iconStorageId">
    > = {};
    if (name !== undefined) patch.name = validateAppName(name);
    if (visibility !== undefined && visibility !== app.visibility) patch.visibility = visibility;
    let nextPlatforms = app.platforms;
    if (platforms !== undefined) {
      nextPlatforms = [...new Set(["web" as const, ...platforms])];
      if (
        nextPlatforms.length !== app.platforms.length ||
        nextPlatforms.some((p, i) => app.platforms[i] !== p)
      )
        patch.platforms = nextPlatforms;
    }
    if (features !== undefined) {
      const nf = normalizeFeatures(features);
      if (nf.length !== app.features.length || nf.some((f, i) => app.features[i] !== f))
        patch.features = nf;
    }
    const prevIcon = app.iconStorageId;
    if (clearIcon) patch.iconStorageId = undefined;
    else if (
      iconStorageId !== undefined &&
      iconStorageId !== prevIcon &&
      (!onlyIfNoIcon || !prevIcon)
    ) {
      await validateIcon(ctx, iconStorageId);
      patch.iconStorageId = iconStorageId;
    }

    if (Object.keys(patch).length) await ctx.db.patch("apps", appId, patch);
    if (patch.features || patch.platforms) {
      const enabled = (patch.features ?? app.features).includes("notifications");
      if (!enabled && app.features.includes("notifications"))
        await ctx.runMutation(internal.notifications.internal.disable, { userId, appId });
      else if (
        enabled &&
        app.state.kind === "ready" &&
        (patch.platforms || !app.features.includes("notifications"))
      )
        await ctx.scheduler.runAfter(0, internal.notifications.internal.configureGeneratedApp, {
          userId,
          appId,
          configSeq: await bumpNotificationConfigSeq(ctx, appId),
        });
    }
    if (patch.features) {
      const analyticsOn = patch.features.includes("analytics");
      const wasAnalyticsOn = app.features.includes("analytics");
      if (analyticsOn !== wasAnalyticsOn) {
        const configSeq = await bumpAnalyticsConfigSeq(ctx, appId);
        if (analyticsOn && app.state.kind === "ready") {
          await ctx.scheduler.runAfter(0, internal.analytics.internal.configureGeneratedApp, {
            userId,
            appId,
            configSeq,
          });
        } else if (!analyticsOn) {
          await markAnalyticsInactive(ctx, appId);
          if (app.state.kind === "ready") {
            await ctx.scheduler.runAfter(0, internal.analytics.internal.disableScheduled, {
              userId,
              appId,
              expectedConfigSeq: configSeq,
            });
          }
        }
      }
    }
    if (
      prevIcon &&
      (clearIcon || (patch.iconStorageId !== undefined && patch.iconStorageId !== prevIcon)) &&
      (await ctx.db.system.get("_storage", prevIcon))
    )
      await ctx.storage.delete(prevIcon);

    const activeIconId = "iconStorageId" in patch ? patch.iconStorageId : prevIcon;
    const [appConn, iconUrl] = await Promise.all([
      nextPlatforms.includes("android") ? readAppConn(ctx, appId) : Promise.resolve(null),
      activeIconId ? ctx.storage.getUrl(activeIconId) : Promise.resolve(null),
    ]);
    return {
      ready: app.state.kind === "ready",
      needAndroidKeystore: nextPlatforms.includes("android") && !appConn?.androidKeystore,
      ...(iconUrl && { iconUrl }),
    };
  },
});

export const ensureAndroidKeystore = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), androidKeystore },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, androidKeystore: ks }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId) return false;
    const existing = await readAppConn(ctx, appId);
    if (existing?.androidKeystore) return false;
    await upsertAppConn(ctx, appId, { androidKeystore: ks }, existing);
    return true;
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
      ["ready", "needs_attention", "retry_wait", "deleting"].includes(app.state.kind),
      "App provisioning is currently in progress. Wait a moment for it to finish or pause before deleting.",
      409,
    );
    const account = await readAccount(ctx, userId),
      cx = appConvex(app);
    const gh =
      app.state.kind === "deleting"
        ? app.state.githubDeleted
          ? undefined
          : app.state.github
        : appGithub(app);
    const cxProjectId =
      app.state.kind === "deleting"
        ? app.state.convexProjectId
        : (cx?.projectId ??
          ("convexPendingProjectId" in app.state ? app.state.convexPendingProjectId : undefined));
    const cxTeamId =
      app.state.kind === "deleting"
        ? app.state.convexTeamId
        : (cx?.teamId ?? ("convexTeamId" in app.state ? app.state.convexTeamId : undefined));
    if (gh)
      ensure(
        account?.github && account.github.owner.toLowerCase() === gh.owner.toLowerCase(),
        `Connect GitHub account ${gh.owner} via connections/startFlow to delete this app.`,
        400,
      );
    if (cxProjectId !== undefined)
      ensure(
        account?.convex && (cxTeamId === undefined || account.convex.teamId === cxTeamId),
        "Connect the Convex team that owns this project via connections/startFlow to delete this app.",
        400,
      );
    ensure(
      (
        await appMachine.trySend(ctx, appId, {
          type: app.state.kind === "deleting" ? "CLAIM_DELETE" : "START_DELETE",
        })
      ).status === "done",
      "App provisioning state changed. Retry delete.",
      409,
    );
    const claimed = await ctx.db.get("apps", appId);
    ensure(
      claimed && claimed.state.kind === "deleting",
      "App deletion state changed. Retry delete.",
      409,
    );
    return {
      deleteSeq: claimed.state.deleteSeq,
      ...(!claimed.state.githubDeleted && claimed.state.github && { github: claimed.state.github }),
      ...(claimed.state.convexProjectId !== undefined && {
        convexProjectId: claimed.state.convexProjectId,
      }),
      account,
    };
  },
});

const sendDeleting = async (
  ctx: PurgeCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  run: () => Promise<{ status: string }>,
) => {
  const app = await ctx.db.get("apps", appId);
  return Boolean(
    app &&
    app.userId === userId &&
    app.state.kind === "deleting" &&
    (await run()).status === "done",
  );
};
export const hasDeleteClaim = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.boolean(),
  handler: async (ctx, { userId, appId, deleteSeq }) => {
    const a = await ctx.db.get("apps", appId);
    return Boolean(
      a && a.userId === userId && a.state.kind === "deleting" && a.state.deleteSeq === deleteSeq,
    );
  },
});
export const commitDelete = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.boolean(),
  handler: (ctx, { userId, appId, deleteSeq }) =>
    sendDeleting(ctx, userId, appId, () =>
      appMachine.trySend(ctx, appId, { type: "COMMIT_DELETE", deleteSeq }),
    ),
});
export const markGithubDeleted = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.boolean(),
  handler: (ctx, { userId, appId }) =>
    sendDeleting(ctx, userId, appId, () =>
      appMachine.trySend(ctx, appId, { type: "MARK_GITHUB_DELETED" }),
    ),
});
export const abortDelete = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.boolean(),
  handler: (ctx, { userId, appId, deleteSeq }) =>
    sendDeleting(ctx, userId, appId, () =>
      appMachine.trySend(ctx, appId, { type: "ABORT_DELETE", deleteSeq }),
    ),
});
export const purgeRecords = internalMutation({
  args: { userId: v.id("users"), appId: v.id("apps"), deleteSeq: v.number() },
  returns: v.object({
    done: v.boolean(),
    deletedDeployments: v.number(),
    deletedPreviews: v.number(),
    deletedFiles: v.number(),
  }),
  handler: async (ctx, { userId, appId, deleteSeq }) => {
    const app = await ctx.db.get("apps", appId);
    if (!app || app.userId !== userId)
      return { done: true, deletedDeployments: 0, deletedPreviews: 0, deletedFiles: 0 };
    ensure(
      app.state.kind === "deleting" && app.state.deleteSeq === deleteSeq,
      "App deletion state changed. Retry delete.",
      409,
    );
    return purgeAppRecordsBatch(ctx, userId, app);
  },
});

export const createIconUploadUrl = platform.internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for uploading an app icon (PNG, JPEG, WebP, or SVG).",
  args: { userId: v.id("users") },
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => ({
    uploadUrl: await ctx.storage.generateUploadUrl(),
    maxBytes: MAX_APP_ICON_BYTES,
  }),
});

export const get = platform.internalQuery({
  platforms: true,
  ui: "components/apps/AppsListView",
  description: "Inspect an app's status, endpoints, and (for owners) provisioning details.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(appView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("apps", appId),
      access = app ? await resolveAppAccess(ctx, app, userId) : null;
    return app &&
      access &&
      (access.kind === "owner" || access.kind === "write" || access.kind === "read")
      ? presentApp(ctx, app, access.kind)
      : null;
  },
});

export const getBySlug = platform.internalQuery({
  platforms: true,
  ui: "components/apps/AppsListView",
  description:
    "Look up one of your apps (owned or invited) by slug along with its latest production deployments.",
  args: { userId: v.id("users"), slug: v.string() },
  returns: v.union(appSummary, v.null()),
  handler: async (ctx, { userId, slug }) => {
    const app = await ctx.db
      .query("apps")
      .withIndex("by_slug", (q) => q.eq("state.slug", slug))
      .first();
    const access = app ? await resolveAppAccess(ctx, app, userId) : null;
    return app &&
      access &&
      (access.kind === "owner" ||
        access.kind === "write" ||
        (access.kind === "read" && access.member))
      ? presentAppSummary(ctx, app, access.kind)
      : null;
  },
});

export const list = platform.internalQuery({
  platforms: true,
  ui: {
    component: "components/apps/AppsListView",
    title: "Disposabl Apps",
    description: "Interactive list of your Disposabl apps and production deployments.",
  },
  description:
    "List your apps (owned and invited) with their latest production deployments and preview counts.",
  args: { userId: v.id("users") },
  returns: v.array(appSummary),
  handler: async (ctx, { userId }) => {
    const [ownedApps, verifiedEmail] = await Promise.all([
      ctx.db
        .query("apps")
        .withIndex("by_userId_and_state", (q) => q.eq("userId", userId))
        .collect(),
      resolveVerifiedUserEmail(ctx, userId),
    ]);
    const ownedIds = new Set(ownedApps.map((a) => a._id)),
      invited: Array<{ app: Doc<"apps">; access: AppAccessLevel }> = [];
    if (verifiedEmail) {
      const memberships = await ctx.db
        .query("appMembers")
        .withIndex("by_email", (q) => q.eq("email", verifiedEmail))
        .take(100);
      const apps = await Promise.all(memberships.map((m) => ctx.db.get("apps", m.appId)));
      for (let i = 0; i < memberships.length; i++) {
        const a = apps[i];
        if (a && !ownedIds.has(a._id) && a.state.kind !== "deleting")
          invited.push({ app: a, access: memberships[i].role });
      }
    }
    return (
      await Promise.all([
        ...ownedApps.map((a) => presentAppSummary(ctx, a, "owner")),
        ...invited.map(({ app, access }) => presentAppSummary(ctx, app, access)),
      ])
    ).sort((a, b) => b.lastActivityAt - a.lastActivityAt);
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
    return (
      await ctx.db
        .query("appMembers")
        .withIndex("by_appId_and_email", (q) => q.eq("appId", appId))
        .collect()
    )
      .map((m) => ({
        memberId: m._id,
        appId: m.appId,
        email: m.email,
        role: m.role,
        invitedAt: m.invitedAt,
      }))
      .sort((a, b) => b.invitedAt - a.invitedAt);
  },
});

export const inviteMember = platform.internalMutation({
  platforms: true,
  description:
    "Invite an email address to an app with read-only or write (previews & deployments) access.",
  args: { userId: v.id("users"), appId: v.id("apps"), email: v.string(), role: appMemberRole },
  returns: appMemberView,
  handler: async (ctx, { userId, appId, email: rawEmail, role }) => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(
      app.state.kind !== "deleting",
      "Cannot invite members while an app is being deleted.",
      409,
    );
    const email = normalizeInviteEmail(rawEmail);
    ensure(
      email !== (await resolveVerifiedUserEmail(ctx, userId)),
      "You already own this app.",
      400,
    );
    const existing = await ctx.db
        .query("appMembers")
        .withIndex("by_appId_and_email", (q) => q.eq("appId", appId).eq("email", email))
        .unique(),
      now = Date.now();
    if (existing) {
      await ctx.db.patch("appMembers", existing._id, { role, invitedBy: userId, invitedAt: now });
      return { memberId: existing._id, appId, email, role, invitedAt: now };
    }
    ensure(
      (
        await ctx.db
          .query("appMembers")
          .withIndex("by_appId_and_email", (q) => q.eq("appId", appId))
          .take(MAX_APP_MEMBERS)
      ).length < MAX_APP_MEMBERS,
      `An app can have at most ${MAX_APP_MEMBERS} invited members.`,
      400,
    );
    return {
      memberId: await ctx.db.insert("appMembers", {
        appId,
        email,
        role,
        invitedBy: userId,
        invitedAt: now,
      }),
      appId,
      email,
      role,
      invitedAt: now,
    };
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

export const startCreate = platform.internalMutation({
  platforms: true,
  description:
    "Start resumable creation of an app (reserves slug immediately and provisions GitHub, Convex, and secrets asynchronously).",
  args: { userId: v.id("users"), ...startCreateFields },
  returns: appView,
  handler: async (ctx, input): Promise<AppView> => {
    const name = validateAppName(input.name);
    ensure(await ctx.db.get("users", input.userId), "Account unavailable.", 404);
    const idempotencyKey = input.idempotencyKey?.trim() || crypto.randomUUID();
    if (input.idempotencyKey?.trim()) {
      const existing = await ctx.db
        .query("apps")
        .withIndex("by_userId_and_idempotencyKey", (q) =>
          q.eq("userId", input.userId).eq("idempotencyKey", idempotencyKey),
        )
        .first();
      if (existing) return presentApp(ctx, existing);
    }
    const { github, convex } = await requireConnectedAccount(ctx, input.userId);
    const allocated = await allocateSlug(ctx, name, 1);
    ensure(
      allocated,
      `Could not allocate a unique slug for "${name}". Choose a different app name.`,
      409,
    );
    const created = await appMachine.create(
      ctx,
      {
        userId: input.userId,
        idempotencyKey,
        name,
        platforms: [...new Set(["web" as const, ...(input.platforms ?? [])])],
        features: normalizeFeatures(input.features),
        visibility: input.visibility ?? "private",
      },
      {
        type: "START",
        slug: allocated.slug,
        githubOwner: github.owner,
        githubInstallationId: github.installationId,
        convexTeamId: convex.teamId,
      },
    );
    const row = await ctx.db.get("apps", created.id);
    ensure(row, "Failed to read newly created app.", 500);
    return presentApp(ctx, row);
  },
});

export const retryCreate = platform.internalMutation({
  platforms: true,
  description:
    "Resume a paused or retrying app creation from its saved checkpoint without recreating completed resources.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: appView,
  handler: async (ctx, { userId, appId }): Promise<AppView> => {
    const app = await ctx.db.get("apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    ensure(app.state.kind !== "deleting", "App deletion is already in progress.", 409);
    if (["ready", "creating_github", "creating_convex", "syncing_secrets"].includes(app.state.kind))
      return presentApp(ctx, app);
    const { github, convex } = await requireConnectedAccount(ctx, userId);
    await appMachine.send(ctx, appId, {
      type: "RETRY",
      githubOwner: github.owner,
      githubInstallationId: github.installationId,
      convexTeamId: convex.teamId,
    });
    const updated = await ctx.db.get("apps", appId);
    ensure(updated, "App not found.", 404);
    return presentApp(ctx, updated);
  },
});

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
        .withIndex("by_userId_and_idempotencyKey", (q) =>
          q.eq("userId", userId).eq("idempotencyKey", trimmedKey),
        )
        .first();
      if (existing)
        return { existingApp: await presentApp(ctx, existing), account: null, inputIssues: [] };
    }
    const account = await readAccount(ctx, userId),
      inputIssues: Array<{ errorCode: string; message: string }> = [];
    let cleanName: string | undefined, allocatedSlug: string | undefined;
    if (name !== undefined) {
      try {
        cleanName = validateAppName(name);
      } catch (err) {
        inputIssues.push({
          errorCode: "invalid_input",
          message: errorMessage(err, "Invalid app name."),
        });
      }
      if (cleanName) {
        const allocated = await allocateSlug(ctx, cleanName, 1);
        if (allocated) allocatedSlug = allocated.slug;
        else
          inputIssues.push({
            errorCode: "slug_exhausted",
            message: `Could not allocate a unique slug for "${cleanName}". Choose a different app name.`,
          });
      }
    }
    if (iconStorageId !== undefined) {
      const meta = await ctx.db.system.get("_storage", iconStorageId);
      if (!meta)
        inputIssues.push({ errorCode: "invalid_input", message: "Uploaded app icon not found." });
      else if (meta.size > MAX_APP_ICON_BYTES)
        inputIssues.push({
          errorCode: "invalid_input",
          message: "App icon must be 5 MB or smaller.",
        });
    }
    return {
      existingApp: null,
      account,
      ...defined({ cleanName, allocatedSlug }),
      inputIssues,
    };
  },
});

async function checkProvider<Conn, Meta extends Record<string, unknown>, Data>(
  conn: Conn | undefined,
  prefix: "github" | "convex",
  meta: (conn: Conn) => Meta,
  run: (
    conn: Conn,
  ) => Promise<{ ok: true; data: Data } | { ok: false; errorCode: string; message: string }>,
) {
  const label = prefix === "github" ? "GitHub" : "Convex";
  if (!conn)
    return {
      ok: false as const,
      transient: false,
      check: {
        ok: false,
        errorCode: `${prefix}_not_connected`,
        message: `${label} is not connected. Call connections/startFlow with provider="${prefix}" first.`,
      },
    };
  const m = meta(conn);
  try {
    const res = await run(conn);
    return res.ok
      ? { ok: true as const, transient: false, meta: m, data: res.data }
      : {
          ok: false as const,
          transient: false,
          check: { ok: false, ...m, errorCode: res.errorCode, message: res.message },
        };
  } catch (err) {
    const transient = isTransientHttpError(err);
    return {
      ok: false as const,
      transient,
      check: {
        ok: false,
        ...m,
        errorCode: `${prefix}_${transient ? "unavailable" : "error"}`,
        message: errorMessage(err, `${label} verification failed.`),
      },
    };
  }
}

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
  advisory: boolean,
): Promise<
  | { existingApp: AppView }
  | {
      existingApp: null;
      inlineIcon?: InlineIcon;
      githubTransient: boolean;
      convexTransient: boolean;
      result: AppPreflightResult;
    }
> {
  const pre = await ctx.runQuery(internal.apps.internal.getPreflightContext, {
    userId: input.userId,
    ...defined({
      name: input.name,
      iconStorageId: input.iconStorageId,
      idempotencyKey: input.idempotencyKey,
    }),
  });
  if (pre.existingApp) return { existingApp: pre.existingApp };

  const inputIssues = [...pre.inputIssues];
  let inlineIcon: InlineIcon | undefined;
  if (input.iconStorageId && !inputIssues.length) {
    try {
      await inspectUploadedIcon(ctx, input.iconStorageId, false);
    } catch (err) {
      inputIssues.push({
        errorCode: "invalid_input",
        message: errorMessage(err, "Invalid app icon."),
      });
    }
  } else if (
    !input.iconStorageId &&
    (input.iconDataUrl !== undefined || input.iconSvg !== undefined)
  ) {
    try {
      inlineIcon = parseInlineIcon(input);
    } catch (err) {
      inputIssues.push({
        errorCode: "invalid_input",
        message: errorMessage(err, "Invalid app icon."),
      });
    }
  }

  const [ghCheck, cxCheck] = await Promise.all([
    checkProvider(
      pre.account?.github,
      "github",
      (gh) => ({ owner: gh.owner }),
      async (gh) => {
        const res = await verifyGithubAccess(input.userId, gh, async (tokens) => {
          await ctx.runMutation(internal.connections.internal.updateGithubTokens, {
            userId: input.userId,
            installationId: gh.installationId,
            ...tokens,
          });
        });
        return res.ok
          ? {
              ok: true,
              data:
                advisory && pre.allocatedSlug
                  ? await checkGithubRepoExists(
                      res.repoClient,
                      gh.owner,
                      pre.allocatedSlug,
                      res.repositorySelection === "all",
                    )
                  : undefined,
            }
          : res;
      },
    ),
    checkProvider(
      pre.account?.convex,
      "convex",
      (cx) => ({ teamId: cx.teamId, teamSlug: cx.teamSlug }),
      async (cx) => {
        const res = await verifyConvexToken(input.userId, cx);
        return res.ok
          ? {
              ok: true,
              data: advisory ? await countConvexTeamProjects(res.data, cx.teamId) : null,
            }
          : res;
      },
    ),
  ]);

  const slugTakenOnGithub = ghCheck.ok ? ghCheck.data : undefined;
  const warnings: string[] = [];
  if (slugTakenOnGithub === true && pre.allocatedSlug && ghCheck.ok)
    warnings.push(
      `Repository ${ghCheck.meta.owner}/${pre.allocatedSlug} already exists on GitHub; creation will automatically allocate the next available suffix.`,
    );
  if (
    cxCheck.ok &&
    cxCheck.data &&
    (cxCheck.data.count >= CONVEX_FREE_PROJECT_LIMIT || cxCheck.data.hasMore)
  )
    warnings.push(
      `Convex team ${cxCheck.meta.teamSlug} currently has ${cxCheck.data.hasMore ? `${cxCheck.data.count}+` : cxCheck.data.count} projects. Free Convex accounts are capped at ${CONVEX_FREE_PROJECT_LIMIT} projects — creation may fail with convex_project_limit unless you delete an unused project or are on a paid plan.`,
    );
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
          ...defined({ slugTakenOnGithub }),
        }
      : undefined;
  const inputCheck = inputIssues.length
    ? {
        ok: false,
        errorCode: inputIssues[0].errorCode,
        message: inputIssues.map((i) => i.message).join(" "),
      }
    : { ok: true };
  return {
    existingApp: null,
    ...defined({ inlineIcon }),
    githubTransient: ghCheck.transient,
    convexTransient: cxCheck.transient,
    result: {
      ok: inputCheck.ok && ghCheck.ok && cxCheck.ok,
      ...(preview && { preview }),
      warnings,
      checks: {
        input: inputCheck,
        github: ghCheck.ok ? { ok: true, ...ghCheck.meta } : ghCheck.check,
        convex: cxCheck.ok
          ? {
              ok: true,
              ...cxCheck.meta,
              ...(cxCheck.data && {
                projectCount: cxCheck.data.count,
                projectCountHasMore: cxCheck.data.hasMore,
              }),
            }
          : cxCheck.check,
      },
    },
  };
}

async function waitForCreate(
  ctx: ActionCtx,
  userId: Id<"users">,
  initial: AppView,
): Promise<AppView> {
  let view = initial;
  for (
    let delay = 250, deadline = Date.now() + WAIT_TIMEOUT_MS;
    view.status !== "ready" && Date.now() < deadline;
    delay = Math.min(1_000, delay * 1.5)
  ) {
    if (view.status === "needs_attention" && view.error)
      throw new ConvexError(`[${view.error.code}] ${view.error.message} (appId: ${view.appId})`);
    await new Promise((r) => setTimeout(r, delay));
    const latest = await ctx.runQuery(internal.apps.internal.get, { userId, appId: view.appId });
    if (!latest) break;
    view = latest;
  }
  if (view.status === "needs_attention" && view.error)
    throw new ConvexError(`[${view.error.code}] ${view.error.message} (appId: ${view.appId})`);
  return view;
}

export const preflight = platform.internalAction({
  platforms: true,
  description:
    "Run a read-only dry run before creating an app: validates input, verifies GitHub and Convex credentials/permissions in parallel, previews the slug/packageName/URL, and warns if Convex project count is near or at the 40-project free limit.",
  args: { userId: v.id("users"), ...preflightActionFields },
  returns: appPreflightResult,
  handler: async (ctx, input): Promise<AppPreflightResult> => {
    const c = await runPreflight(ctx, input, true);
    if (c.existingApp) throw new ConvexError("Unexpected existing app during preflight.");
    return c.result;
  },
});

export const create = platform.internalAction({
  platforms: true,
  description:
    "Create an app with optional logo (iconStorageId, iconDataUrl, or iconSvg) and wait for GitHub, Convex, and secret provisioning to finish.",
  args: { userId: v.id("users"), ...createActionFields },
  returns: appView,
  handler: async (
    ctx,
    { iconStorageId: rawIconId, iconSvg, iconDataUrl, wait = true, ...fields },
  ): Promise<AppView> => {
    const gate = await runPreflight(
      ctx,
      { ...fields, iconStorageId: rawIconId, iconSvg, iconDataUrl },
      false,
    );
    if (gate.existingApp)
      return wait ? waitForCreate(ctx, fields.userId, gate.existingApp) : gate.existingApp;
    const { input: ic, github: gc, convex: cc } = gate.result.checks;
    const failures = [
      ...(!ic.ok && ic.message ? [`[${ic.errorCode ?? "invalid_input"}] ${ic.message}`] : []),
      ...(!gc.ok && !gate.githubTransient && gc.message
        ? [`[${gc.errorCode ?? "github_error"}] ${gc.message}`]
        : []),
      ...(!cc.ok && !gate.convexTransient && cc.message
        ? [`[${cc.errorCode ?? "convex_error"}] ${cc.message}`]
        : []),
    ];
    if (failures.length) throw new ConvexError(failures.join(" "));
    const view = await withStoredIcon(
      ctx,
      { iconStorageId: rawIconId, preParsed: gate.inlineIcon },
      async (iconStorageId) => {
        let cur = await ctx.runMutation(internal.apps.internal.startCreate, fields);
        if (iconStorageId) {
          const applied = await ctx.runMutation(internal.apps.internal.applyUpdate, {
            userId: fields.userId,
            appId: cur.appId,
            iconStorageId,
            onlyIfNoIcon: true,
          });
          if (applied.iconUrl) cur = { ...cur, iconUrl: applied.iconUrl };
        }
        return { result: cur, appId: cur.appId };
      },
    );
    return wait ? waitForCreate(ctx, fields.userId, view) : view;
  },
});

export const update = platform.internalAction({
  platforms: true,
  description:
    "Update an app's name, visibility, platforms, features, or logo (iconStorageId, iconDataUrl, iconSvg, or clearIcon); automatically provisions a permanent Android upload keystore if Android is added.",
  args: { userId: v.id("users"), ...updateAppFields },
  returns: appView,
  handler: async (
    ctx,
    {
      userId,
      appId,
      name,
      platforms,
      features,
      visibility,
      iconStorageId,
      iconSvg,
      iconDataUrl,
      clearIcon,
    },
  ): Promise<AppView> => {
    const owned = await ctx.runQuery(internal.apps.internal.getOwned, { userId, appId });
    ensure(owned, "App not found.", 404);
    const res = await withStoredIcon(
      ctx,
      { iconStorageId, currentIconId: owned.iconStorageId, iconDataUrl, iconSvg, skip: clearIcon },
      async (nextIconId) => ({
        appId,
        result: await ctx.runMutation(internal.apps.internal.applyUpdate, {
          userId,
          appId,
          ...defined({
            name,
            platforms,
            features,
            visibility,
            iconStorageId: nextIconId,
            clearIcon,
          }),
        }),
      }),
    );
    let createdKeystore = false;
    if (res.needAndroidKeystore) {
      const gen: { androidKeystore?: { alias: string; base64: string; password: string } } =
        await ctx.runAction(internal.lib.secretsNode.generateAppKeys, {
          ota: false,
          androidKeystore: true,
        });
      if (gen.androidKeystore)
        createdKeystore = await ctx.runMutation(internal.apps.internal.ensureAndroidKeystore, {
          userId,
          appId,
          androidKeystore: await sealAndroidKeystore(userId, appId, gen.androidKeystore),
        });
    }
    if (res.ready && (platforms !== undefined || features !== undefined || createdKeystore))
      await runAppSync(ctx, userId, appId);
    const updated = await ctx.runQuery(internal.apps.internal.get, { userId, appId });
    ensure(updated, "App not found.", 404);
    return updated;
  },
});

const remove = platform.internalAction({
  platforms: true,
  destructive: true,
  description:
    "Permanently delete an app along with its GitHub repository, Convex project, previews, deployments, and secrets.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: deleteAppResult,
  handler: async (ctx, { userId, appId }): Promise<DeleteAppResult> => {
    const claim: {
      deleteSeq: number;
      github?: Infer<typeof appGithubInfo>;
      convexProjectId?: number;
      account: Doc<"connections"> | null;
    } = await ctx.runMutation(internal.apps.internal.beginDelete, { userId, appId });
    let remoteMutated = false,
      deletedGithubRepo = false,
      deletedConvexProject = false;
    const hooks = {
      beforeDelete: async () =>
        ensure(
          await ctx.runQuery(internal.apps.internal.hasDeleteClaim, {
            userId,
            appId,
            deleteSeq: claim.deleteSeq,
          }),
          "App deletion state changed. Retry delete.",
          409,
        ),
      onAmbiguous: async () => {
        remoteMutated = true;
        await ctx.runMutation(internal.apps.internal.commitDelete, {
          userId,
          appId,
          deleteSeq: claim.deleteSeq,
        });
      },
    };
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
        await ctx.runMutation(internal.apps.internal.markGithubDeleted, { userId, appId });
      }
      if (claim.convexProjectId !== undefined && claim.account?.convex)
        deletedConvexProject = await deleteConvexProject(
          userId,
          claim.account.convex,
          claim.convexProjectId,
          hooks,
        );
    } catch (err) {
      if (!remoteMutated)
        await ctx
          .runMutation(internal.apps.internal.abortDelete, {
            userId,
            appId,
            deleteSeq: claim.deleteSeq,
          })
          .catch(() => {});
      throw err;
    }
    let deletedDeployments = 0,
      deletedPreviews = 0,
      deletedFiles = 0;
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
    return {
      appId,
      deletedGithubRepo,
      deletedConvexProject,
      deletedPreviews,
      deletedDeployments,
      deletedFiles,
    };
  },
});
export { remove as delete };

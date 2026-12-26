import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { internalMutation, internalQuery, platform } from "../../functions";
import {
  ALLOWED_APP_ICON_TYPES,
  appOrigin,
  defaultPackageName,
  ensure,
  MAX_APP_ICON_BYTES,
  MAX_DNS_LABEL,
  sanitizeSvgIcon,
} from "../../lib/core";
import { v2App } from "../../machines";
import schema, { secretTarget, v2AndroidKeystore } from "../../schema";
import { appFeature, platform as platformValidator, v2AppConvex, v2AppErrorCode, v2AppGithub, v2AppStage } from "../../states";
import { appConvex } from "../lib/convex";
import { appGithub } from "../lib/github";

const WAIT_TIMEOUT_MS = 25_000;

export const createAppFields = {
  name: v.string(),
  platforms: v.optional(v.array(platformValidator)),
  features: v.optional(v.array(appFeature)),
  iconStorageId: v.optional(v.id("_storage")),
  idempotencyKey: v.optional(v.string()),
};

export const createActionFields = {
  ...createAppFields,
  iconSvg: v.optional(v.string()),
  wait: v.optional(v.boolean()),
};

export const v2AppView = v.object({
  appId: v.id("v2Apps"),
  name: v.string(),
  slug: v.string(),
  packageName: v.string(),
  platforms: v.array(platformValidator),
  features: v.array(appFeature),
  status: v.union(
    v.literal("creating_github"),
    v.literal("creating_convex"),
    v.literal("syncing_secrets"),
    v.literal("retry_wait"),
    v.literal("needs_attention"),
    v.literal("ready"),
  ),
  github: v.optional(v2AppGithub),
  convex: v.optional(v2AppConvex),
  url: v.optional(v.string()),
  iconUrl: v.optional(v.string()),
  error: v.optional(
    v.object({
      stage: v2AppStage,
      code: v2AppErrorCode,
      message: v.string(),
      nextRetryAt: v.optional(v.number()),
    }),
  ),
  createdAt: v.number(),
});
export type V2AppView = Infer<typeof v2AppView>;

async function validateIcon(ctx: QueryCtx, iconStorageId: Id<"_storage">) {
  const meta = await ctx.db.system.get("_storage", iconStorageId);
  ensure(meta, "Uploaded app icon not found.", 400);
  ensure(meta.size <= MAX_APP_ICON_BYTES, "App icon must be 5 MB or smaller.", 400);
  const contentType = meta.contentType?.split(";", 1)[0].trim().toLowerCase() ?? "";
  ensure(!contentType || ALLOWED_APP_ICON_TYPES.has(contentType), "App icon must be a PNG, JPEG, WebP, or SVG image.", 400);
}

export async function allocateSlug(ctx: QueryCtx, name: string, from = 1): Promise<{ slug: string; attempt: number } | null> {
  const base = name.toLowerCase().match(/[a-z0-9]+/g)?.join("-") ?? "app";
  for (let n = from; n <= 99; n++) {
    const sfx = n === 1 ? "" : `-${n}`;
    const slug = (base.slice(0, MAX_DNS_LABEL - sfx.length).replace(/-+$/, "") || "app") + sfx;
    const [v2Hit, v1Hit] = await Promise.all([
      ctx.db.query("v2Apps").withIndex("by_slug", (q) => q.eq("state.slug", slug)).first(),
      ctx.db.query("apps").withIndex("by_slug", (q) => q.eq("slug", slug)).first(),
    ]);
    if (!v2Hit && !v1Hit) {
      return { slug, attempt: n };
    }
  }
  return null;
}

export async function presentV2App(ctx: Pick<QueryCtx, "storage">, app: Doc<"v2Apps">): Promise<V2AppView> {
  const iconUrl = app.iconStorageId ? ((await ctx.storage.getUrl(app.iconStorageId)) ?? undefined) : undefined;
  const github = appGithub(app);
  const convex = appConvex(app);
  const githubOwner = "githubOwner" in app.state ? app.state.githubOwner : app.state.github.owner;
  const error =
    app.state.kind === "retry_wait"
      ? {
          stage: app.state.resumeStage,
          code: app.state.errorCode,
          message: app.state.errorMessage,
          nextRetryAt: app.state.nextRetryAt,
        }
      : app.state.kind === "needs_attention"
        ? { stage: app.state.resumeStage, code: app.state.errorCode, message: app.state.errorMessage }
        : undefined;
  return {
    appId: app._id,
    name: app.name,
    slug: app.state.slug,
    packageName: defaultPackageName(githubOwner, app.state.slug),
    platforms: app.platforms,
    features: app.features,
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

export const getWorkerContext = internalQuery({
  args: { appId: v.id("v2Apps") },
  returns: v.union(
    v.object({
      app: schema.doc("v2Apps"),
      account: v.union(schema.doc("v2Connections"), v.null()),
      appConn: v.union(schema.doc("v2AppConnections"), v.null()),
      secrets: v.array(schema.doc("v2AppSecrets")),
    }),
    v.null(),
  ),
  handler: async (ctx, { appId }) => {
    const app = await ctx.db.get("v2Apps", appId);
    if (!app) return null;
    const [account, appConn, secrets] = await Promise.all([
      ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", app.userId)).unique(),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("v2AppSecrets").withIndex("by_appId_and_name", (q) => q.eq("appId", appId)).collect(),
    ]);
    return { app, account, appConn, secrets };
  },
});

export const usedProviderIds = internalQuery({
  args: { userId: v.id("users") },
  returns: v.object({ githubRepositoryIds: v.array(v.number()), convexProjectIds: v.array(v.number()) }),
  handler: async (ctx, { userId }) => {
    const [v2Apps, v1Apps] = await Promise.all([
      ctx.db.query("v2Apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId)).collect(),
      ctx.db.query("apps").withIndex("by_userId", (q) => q.eq("userId", userId)).collect(),
    ]);
    const githubRepositoryIds = [
      ...v2Apps.flatMap((a) => {
        const gh = appGithub(a);
        return gh ? [gh.repositoryId] : [];
      }),
      ...v1Apps.map((a) => a.githubRepositoryId),
    ];
    const convexProjectIds = [
      ...v2Apps.flatMap((a) => {
        const cx = appConvex(a);
        return cx ? [cx.projectId] : [];
      }),
      ...v1Apps.map((a) => a.convexProjectId),
    ];
    return { githubRepositoryIds, convexProjectIds };
  },
});

export const markConvexProgress = internalMutation({
  args: {
    appId: v.id("v2Apps"),
    opSeq: v.number(),
    attemptedAt: v.optional(v.number()),
    pendingProjectId: v.optional(v.number()),
    clearPendingProject: v.optional(v.boolean()),
  },
  returns: v.boolean(),
  handler: async (ctx, { appId, opSeq, attemptedAt, pendingProjectId, clearPendingProject }) => {
    const res = await v2App.trySend(ctx, appId, {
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
    appId: v.id("v2Apps"),
    opSeq: v.number(),
    secrets: v.array(v.object({ name: v.string(), value: v.string(), target: secretTarget })),
    androidKeystore: v.optional(v2AndroidKeystore),
  },
  returns: v.boolean(),
  handler: async (ctx, { appId, opSeq, secrets, androidKeystore }) => {
    const app = await ctx.db.get("v2Apps", appId);
    if (!app || app.state.kind !== "syncing_secrets" || app.state.opSeq !== opSeq) return false;
    for (const row of secrets) {
      const existing = await ctx.db
        .query("v2AppSecrets")
        .withIndex("by_appId_and_name", (q) => q.eq("appId", appId).eq("name", row.name))
        .unique();
      if (!existing) await ctx.db.insert("v2AppSecrets", { appId, name: row.name, value: row.value, target: row.target });
    }
    if (androidKeystore) {
      const existingConn = await ctx.db
        .query("v2AppConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique();
      if (!existingConn) {
        await ctx.db.insert("v2AppConnections", { appId, androidKeystore });
      } else if (!existingConn.androidKeystore) {
        await ctx.db.patch("v2AppConnections", existingConn._id, { androidKeystore });
      }
    }
    return true;
  },
});

export const resumePausedForUser = internalMutation({
  args: { userId: v.id("users") },
  returns: v.number(),
  handler: async (ctx, { userId }) => {
    const account = await ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    if (!account?.github || !account.convex) return 0;
    const [paused, retrying] = await Promise.all([
      ctx.db.query("v2Apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "needs_attention")).collect(),
      ctx.db.query("v2Apps").withIndex("by_userId_and_state", (q) => q.eq("userId", userId).eq("state.kind", "retry_wait")).collect(),
    ]);
    let resumed = 0;
    for (const app of [...paused, ...retrying]) {
      const res = await v2App.trySend(ctx, app._id, {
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
  args: { storageId: v.id("_storage"), appId: v.optional(v.id("v2Apps")) },
  returns: v.null(),
  handler: async (ctx, { storageId, appId }) => {
    if (appId) {
      const app = await ctx.db.get("v2Apps", appId);
      if (app?.iconStorageId === storageId) return null;
    }
    if (await ctx.db.system.get("_storage", storageId)) await ctx.storage.delete(storageId);
    return null;
  },
});

// --- Platform-Exposed Operations ---

export const get = platform.internalQuery({
  platforms: true,
  description: "Inspect a v2 app's provisioning status, endpoints, and any actionable creation error.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.union(v2AppView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const app = await ctx.db.get("v2Apps", appId);
    return app?.userId === userId ? presentV2App(ctx, app) : null;
  },
});

export const startCreate = platform.internalMutation({
  platforms: true,
  description: "Start resumable creation of a v2 app (reserves slug immediately and provisions GitHub, Convex, and secrets asynchronously).",
  args: { userId: v.id("users"), ...createAppFields },
  returns: v2AppView,
  handler: async (ctx, input): Promise<V2AppView> => {
    const name = input.name.trim();
    const len = [...name].length;
    ensure(len >= 3 && len <= 100 && /[\p{L}\p{N}]/u.test(name) && !/[\p{Cc}]/u.test(name), "Use a name of 3–100 characters containing a letter or number.", 400);
    ensure(await ctx.db.get("users", input.userId), "Account unavailable.", 404);

    const idempotencyKey = input.idempotencyKey?.trim() || crypto.randomUUID();
    if (input.idempotencyKey?.trim()) {
      const existing = await ctx.db
        .query("v2Apps")
        .withIndex("by_userId_and_idempotencyKey", (q) => q.eq("userId", input.userId).eq("idempotencyKey", idempotencyKey))
        .first();
      if (existing) return presentV2App(ctx, existing);
    }

    const account = await ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", input.userId)).unique();
    ensure(
      account?.github,
      "GitHub is not connected. Call v2/connections/startFlow with provider=\"github\" first.",
      400,
    );
    ensure(
      account?.convex,
      "Convex is not connected. Call v2/connections/startFlow with provider=\"convex\" first.",
      400,
    );

    if (input.iconStorageId) await validateIcon(ctx, input.iconStorageId);

    const allocated = await allocateSlug(ctx, name, 1);
    ensure(allocated, `Could not allocate a unique slug for "${name}". Choose a different app name.`, 409);

    const platforms = [...new Set(["web" as const, ...(input.platforms ?? [])])];
    const features = normalizeFeatures(input.features);

    const created = await v2App.create(
      ctx,
      {
        userId: input.userId,
        idempotencyKey,
        name,
        ...(input.iconStorageId ? { iconStorageId: input.iconStorageId } : {}),
        platforms,
        features,
      },
      {
        type: "START",
        slug: allocated.slug,
        githubOwner: account.github.owner,
        githubInstallationId: account.github.installationId,
        convexTeamId: account.convex.teamId,
      },
    );
    const row = await ctx.db.get("v2Apps", created.id);
    ensure(row, "Failed to read newly created app.", 500);
    return presentV2App(ctx, row);
  },
});

export const retryCreate = platform.internalMutation({
  platforms: true,
  description: "Resume a paused or retrying v2 app creation from its saved checkpoint without recreating completed resources.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v2AppView,
  handler: async (ctx, { userId, appId }): Promise<V2AppView> => {
    const app = await ctx.db.get("v2Apps", appId);
    ensure(app && app.userId === userId, "App not found.", 404);
    if (app.state.kind === "ready" || app.state.kind === "creating_github" || app.state.kind === "creating_convex" || app.state.kind === "syncing_secrets") {
      return presentV2App(ctx, app);
    }
    const account = await ctx.db.query("v2Connections").withIndex("by_userId", (q) => q.eq("userId", userId)).unique();
    ensure(
      account?.github,
      "GitHub is not connected. Call v2/connections/startFlow with provider=\"github\" first.",
      400,
    );
    ensure(
      account?.convex,
      "Convex is not connected. Call v2/connections/startFlow with provider=\"convex\" first.",
      400,
    );
    await v2App.send(ctx, appId, {
      type: "RETRY",
      githubOwner: account.github.owner,
      githubInstallationId: account.github.installationId,
      convexTeamId: account.convex.teamId,
    });
    const updated = await ctx.db.get("v2Apps", appId);
    ensure(updated, "App not found.", 404);
    return presentV2App(ctx, updated);
  },
});

export const create = platform.internalAction({
  platforms: true,
  description: "Create a v2 app with optional inline SVG logo and wait for GitHub, Convex, and secret provisioning to finish.",
  args: { userId: v.id("users"), ...createActionFields },
  returns: v2AppView,
  handler: async (ctx, { iconSvg, wait = true, ...fields }): Promise<V2AppView> => {
    let iconStorageId = fields.iconStorageId;
    let uploadedSvgId: Id<"_storage"> | undefined;
    if (!iconStorageId && iconSvg !== undefined) {
      const cleanSvg = sanitizeSvgIcon(iconSvg);
      uploadedSvgId = await ctx.storage.store(new Blob([cleanSvg], { type: "image/svg+xml" }));
      iconStorageId = uploadedSvgId;
    }

    let view: V2AppView;
    try {
      view = await ctx.runMutation(internal.v2.apps.internal.startCreate, {
        ...fields,
        ...(iconStorageId ? { iconStorageId } : {}),
      });
    } catch (err) {
      if (uploadedSvgId) await ctx.runMutation(internal.v2.apps.internal.deleteTempIcon, { storageId: uploadedSvgId }).catch(() => {});
      throw err;
    }
    if (uploadedSvgId) {
      await ctx.runMutation(internal.v2.apps.internal.deleteTempIcon, { storageId: uploadedSvgId, appId: view.appId }).catch(() => {});
    }

    if (!wait) return view;
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    for (let delay = 250; view.status !== "ready" && Date.now() < deadline; delay = Math.min(1_000, delay * 1.5)) {
      if (view.status === "needs_attention" && view.error) {
        throw new ConvexError(`[${view.error.code}] ${view.error.message} (appId: ${view.appId})`);
      }
      await new Promise((r) => setTimeout(r, delay));
      const latest = await ctx.runQuery(internal.v2.apps.internal.get, { userId: fields.userId, appId: view.appId });
      if (!latest) break;
      view = latest;
    }
    if (view.status === "needs_attention" && view.error) {
      throw new ConvexError(`[${view.error.code}] ${view.error.message} (appId: ${view.appId})`);
    }
    return view;
  },
});

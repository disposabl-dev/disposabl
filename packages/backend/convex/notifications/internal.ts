import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx, type QueryCtx } from "../_generated/server";
import { androidPushView, presentAndroidPush } from "../connections/internal";
import { internalMutation, internalQuery, platform } from "../functions";
import { readAccount } from "../lib/account";
import { defaultPackageName, ensure, HttpError, unsealSecret } from "../lib/core";
import { SCOPES } from "../lib/crypto";
import {
  appGithub,
  appGithubOwner,
  readGithubDisposablManifest,
  syncGithubSecrets,
} from "../lib/github";
import {
  hasApnsCredentials,
  normalizePlatforms,
  parseDisposablManifest,
  provisionAndroidPush,
  provisionApplePush,
  type AppPlatform,
  type PushCheckpoint,
  type PushErrorCode,
} from "../lib/pushProvisioning";
import { notificationProviderMachine } from "../machines";
import schema, { androidPushConnection, applePushConnection } from "../schema";
import {
  platform as platformValidator,
  pushCheckpoint,
  pushErrorCode,
  pushProvider,
} from "../states";

type ProviderKind = Infer<typeof pushProvider>;
type MobileProvider = "androidPush" | "applePush";
type ProviderRow = Doc<"notificationProviders">;
type MachineCtx = JobCtx<DataModel> & InternalCtx;

const GC_MISSING_MSG =
  "Connect your Google Cloud account using the link below so Disposabl can provision Firebase Cloud Messaging for Android, then retry enabling notifications.";
const APNS_MISSING_MSG =
  "Save your Apple Team ID, APNs Key ID, and team-scoped APNs .p8 private key securely in Account Connections or via the CLI (never commit .p8 files to git), then retry enabling notifications.";
const mobileProvider = v.union(v.literal("androidPush"), v.literal("applePush"));
const manifestSourceVal = v.union(
  v.literal("local_manifest"),
  v.literal("github_manifest"),
  v.literal("app_record"),
);
const bundleFields = {
  app: schema.doc("apps"),
  account: v.union(schema.doc("connections"), v.null()),
  appConn: v.union(schema.doc("appConnections"), v.null()),
  hasCustomGoogleServices: v.boolean(),
};

export const notificationErrorView = v.object({
  code: pushErrorCode,
  platform: v.union(v.literal("android"), v.literal("ios")),
  title: v.string(),
  message: v.string(),
  action: v.union(
    v.literal("connect_google_cloud"),
    v.literal("configure_apns"),
    v.literal("retry"),
  ),
  retryable: v.boolean(),
  connectUrl: v.optional(v.string()),
  connectUrlError: v.optional(v.string()),
  cliCommand: v.optional(v.string()),
  requiredFields: v.optional(v.array(v.string())),
});
const providerSummary = v.object({
  required: v.boolean(),
  state: v.union(
    v.literal("disabled"),
    v.literal("awaiting_connection"),
    v.literal("provisioning"),
    v.literal("retry_wait"),
    v.literal("needs_attention"),
    v.literal("ready"),
  ),
  targetId: v.optional(v.string()),
  errorCode: v.optional(pushErrorCode),
  errorMessage: v.optional(v.string()),
  nextRetryAt: v.optional(v.number()),
  verifiedAt: v.optional(v.number()),
});
export const notificationStatusView = v.object({
  appId: v.id("apps"),
  status: v.union(v.literal("enabled"), v.literal("disabled")),
  enabled: v.boolean(),
  platforms: v.array(platformValidator),
  manifestSource: manifestSourceVal,
  account: v.object({
    googleCloudConnected: v.boolean(),
    googleCloudEmail: v.optional(v.string()),
    apnsConnected: v.boolean(),
    apnsTeamId: v.optional(v.string()),
    appleStoreConnected: v.boolean(),
  }),
  providers: v.object({
    web: providerSummary,
    androidPush: providerSummary,
    applePush: providerSummary,
  }),
  androidPush: v.union(androidPushView, v.null()),
  applePush: v.union(applePushConnection, v.null()),
  errors: v.array(notificationErrorView),
});
export type NotificationStatusView = Infer<typeof notificationStatusView>;

type NotificationBundle = {
  app: Doc<"apps">;
  account: Doc<"connections"> | null;
  appConn: Doc<"appConnections"> | null;
  rows: ProviderRow[];
  hasCustomGoogleServices: boolean;
};
type ProvisionJob = {
  provider: MobileProvider;
  providerId: Id<"notificationProviders">;
  opSeq: number;
  targetId: string;
  checkpoint?: PushCheckpoint;
};

const readProviders = (ctx: Pick<QueryCtx, "db">, appId: Id<"apps">) =>
  ctx.db
    .query("notificationProviders")
    .withIndex("by_app_and_provider", (q) => q.eq("appId", appId))
    .collect();
const isRetryableHttp = (err: unknown) =>
  err instanceof HttpError && (err.status === 429 || err.status >= 500);
const errText = (err: unknown, fallback: string) =>
  err instanceof ConvexError && typeof err.data === "string"
    ? err.data
    : err instanceof Error
      ? err.message
      : fallback;
const mobileProvidersFor = (platforms: readonly AppPlatform[]): MobileProvider[] => [
  ...(platforms.includes("android") ? (["androidPush"] as const) : []),
  ...(platforms.includes("ios") ? (["applePush"] as const) : []),
];

async function loadBundle(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
): Promise<NotificationBundle | null> {
  const app = await ctx.db.get("apps", appId);
  if (app?.userId !== userId) return null;
  const [account, appConn, rows, customGs] = await Promise.all([
    readAccount(ctx, userId),
    ctx.db
      .query("appConnections")
      .withIndex("by_appId", (q) => q.eq("appId", appId))
      .unique(),
    readProviders(ctx, appId),
    ctx.db
      .query("appSecrets")
      .withIndex("by_appId_and_name", (q) =>
        q.eq("appId", appId).eq("name", "GOOGLE_SERVICES_JSON"),
      )
      .unique(),
  ]);
  return {
    app,
    account,
    appConn,
    rows,
    hasCustomGoogleServices: Boolean(customGs && customGs.target !== "convex"),
  };
}

function summarize(required: boolean, row?: ProviderRow): Infer<typeof providerSummary> {
  if (!row) return { required, state: "disabled" };
  const s = row.state;
  return {
    required,
    state: s.kind,
    ...("targetId" in s && s.targetId && { targetId: s.targetId }),
    ...("errorCode" in s && { errorCode: s.errorCode, errorMessage: s.errorMessage }),
    ...(s.kind === "retry_wait" && { nextRetryAt: s.nextRetryAt }),
    ...(s.kind === "ready" && { verifiedAt: s.verifiedAt }),
  };
}

function buildError(
  platform: "android" | "ios",
  code: PushErrorCode,
  message: string,
  extra?: { retryable?: boolean; connectUrl?: string; connectUrlError?: string },
): Infer<typeof notificationErrorView> {
  if (code === "google_cloud_not_connected")
    return {
      code,
      platform,
      title: "Google Cloud OAuth required for Android",
      message,
      action: "connect_google_cloud",
      retryable: false,
      ...(extra?.connectUrl && { connectUrl: extra.connectUrl }),
      ...(extra?.connectUrlError && { connectUrlError: extra.connectUrlError }),
      cliCommand: "disposabl notifications connect-google",
    };
  if (code === "apns_not_connected")
    return {
      code,
      platform,
      title: "Apple Push Notifications (APNs) credentials required for iOS",
      message,
      action: "configure_apns",
      retryable: false,
      cliCommand: "disposabl notifications connect-apns --team <TEAM_ID> --key <AuthKey_*.p8>",
      requiredFields: ["teamId", "keyId", "privateKey"],
    };
  return {
    code,
    platform,
    title: `${platform === "android" ? "Android" : "Apple"} push provisioning needs attention`,
    message,
    action: "retry",
    retryable: Boolean(extra?.retryable),
  };
}

function assembleStatus(input: {
  app: Doc<"apps">;
  account: Doc<"connections"> | null;
  appConn: Doc<"appConnections"> | null;
  rows: ProviderRow[];
  platformsOverride?: AppPlatform[];
  manifestSource: Infer<typeof manifestSourceVal>;
  connectUrl?: string;
  connectUrlError?: string;
}): NotificationStatusView {
  const byKind = new Map(input.rows.map((r) => [r.provider, r]));
  const active = new Set<AppPlatform>(
    input.platformsOverride ?? input.appConn?.notificationPlatforms ?? input.app.platforms,
  );
  if (!input.platformsOverride && !input.appConn?.notificationPlatforms) {
    if (
      byKind.get("androidPush")?.state.kind &&
      byKind.get("androidPush")!.state.kind !== "disabled"
    )
      active.add("android");
    if (byKind.get("applePush")?.state.kind && byKind.get("applePush")!.state.kind !== "disabled")
      active.add("ios");
  }
  const platforms = [...active],
    needsAndroid = platforms.includes("android"),
    needsIos = platforms.includes("ios");
  const web = summarize(true, byKind.get("web")),
    androidPush = summarize(needsAndroid, byKind.get("androidPush")),
    applePush = summarize(needsIos, byKind.get("applePush"));
  const gcOk = Boolean(input.account?.googleCloud),
    apnsOk = hasApnsCredentials(input.account?.apns),
    ascOk = Boolean(input.account?.apple);
  const errors: Infer<typeof notificationErrorView>[] = [];
  for (const c of [
    {
      needed: needsAndroid,
      plat: "android" as const,
      sum: androidPush,
      ok: gcOk,
      stale: androidPush.errorCode === "google_cloud_not_connected" && gcOk,
      missingCode: "google_cloud_not_connected" as const,
      missingMsg: GC_MISSING_MSG,
      oauth: { connectUrl: input.connectUrl, connectUrlError: input.connectUrlError },
    },
    {
      needed: needsIos,
      plat: "ios" as const,
      sum: applePush,
      ok: apnsOk,
      stale:
        (applePush.errorCode === "apns_not_connected" && apnsOk) ||
        (applePush.errorCode === "apple_push_asc_required" && ascOk),
      missingCode: "apns_not_connected" as const,
      missingMsg: APNS_MISSING_MSG,
    },
  ]) {
    if (!c.needed) continue;
    if (c.sum.errorCode && c.sum.errorMessage && !c.stale)
      errors.push(
        buildError(c.plat, c.sum.errorCode, c.sum.errorMessage, {
          retryable: c.sum.state === "retry_wait",
          ...(c.sum.errorCode === "google_cloud_not_connected" ? c.oauth : {}),
        }),
      );
    else if (!c.ok) errors.push(buildError(c.plat, c.missingCode, c.missingMsg, c.oauth));
  }
  const enabled =
    web.state === "ready" &&
    (!needsAndroid || (androidPush.state === "ready" && gcOk)) &&
    (!needsIos || (applePush.state === "ready" && apnsOk));
  return {
    appId: input.app._id,
    status: enabled ? "enabled" : "disabled",
    enabled,
    platforms,
    manifestSource: input.manifestSource,
    account: {
      googleCloudConnected: gcOk,
      ...(input.account?.googleCloud?.email && {
        googleCloudEmail: input.account.googleCloud.email,
      }),
      apnsConnected: apnsOk,
      ...(input.account?.apns?.teamId && { apnsTeamId: input.account.apns.teamId }),
      appleStoreConnected: ascOk,
    },
    providers: { web, androidPush, applePush },
    androidPush: presentAndroidPush(input.appConn?.androidPush),
    applePush: input.appConn?.applePush ?? null,
    errors,
  };
}

async function sendOrCreate(
  ctx: MachineCtx,
  userId: Id<"users">,
  appId: Id<"apps">,
  provider: ProviderKind,
  event:
    | { type: "MARK_READY"; targetId: string }
    | {
        type: "AWAIT_CONNECTION";
        targetId?: string;
        errorCode: PushErrorCode;
        errorMessage: string;
      }
    | { type: "BEGIN_PROVISION"; targetId: string },
) {
  const existing = await ctx.db
    .query("notificationProviders")
    .withIndex("by_app_and_provider", (q) => q.eq("appId", appId).eq("provider", provider))
    .unique();
  if (existing) {
    await notificationProviderMachine.send(ctx, existing._id, event);
    return existing._id;
  }
  return (await notificationProviderMachine.create(ctx, { userId, appId, provider }, event)).id;
}

export const getContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(
    v.object({ ...bundleFields, rows: v.array(schema.doc("notificationProviders")) }),
    v.null(),
  ),
  handler: (ctx, { userId, appId }): Promise<NotificationBundle | null> =>
    loadBundle(ctx, userId, appId),
});

export const getJobContext = internalQuery({
  args: { providerId: v.id("notificationProviders") },
  returns: v.union(
    v.object({ row: schema.doc("notificationProviders"), ...bundleFields }),
    v.null(),
  ),
  handler: async (ctx, { providerId }) => {
    const row = await ctx.db.get("notificationProviders", providerId),
      b = row ? await loadBundle(ctx, row.userId, row.appId) : null;
    return row && b && b.app.state.kind !== "deleting"
      ? {
          row,
          app: b.app,
          account: b.account,
          appConn: b.appConn,
          hasCustomGoogleServices: b.hasCustomGoogleServices,
        }
      : null;
  },
});

export async function bumpNotificationConfigSeq(
  ctx: Pick<MachineCtx, "db">,
  appId: Id<"apps">,
): Promise<number> {
  const app = await ctx.db.get("apps", appId),
    next = (app?.notificationConfigSeq ?? 0) + 1;
  if (app) await ctx.db.patch("apps", appId, { notificationConfigSeq: next });
  return next;
}

export const prepareEnable = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    platforms: v.array(platformValidator),
    automatic: v.optional(v.boolean()),
    webOnly: v.boolean(),
    expectedConfigSeq: v.optional(v.number()),
    snapshotPlatforms: v.optional(v.array(platformValidator)),
    waiting: v.array(
      v.object({
        provider: mobileProvider,
        targetId: v.string(),
        errorCode: pushErrorCode,
        errorMessage: v.string(),
      }),
    ),
    start: v.array(v.object({ provider: mobileProvider, targetId: v.string() })),
  },
  returns: v.array(
    v.object({
      provider: mobileProvider,
      providerId: v.id("notificationProviders"),
      opSeq: v.number(),
      targetId: v.string(),
      checkpoint: v.optional(pushCheckpoint),
    }),
  ),
  handler: async (
    ctx,
    {
      userId,
      appId,
      platforms,
      webOnly,
      waiting,
      start,
      automatic,
      expectedConfigSeq,
      snapshotPlatforms,
    },
  ): Promise<ProvisionJob[]> => {
    const app = await ctx.db.get("apps", appId);
    if (
      automatic &&
      (!app ||
        app.userId !== userId ||
        !app.features.includes("notifications") ||
        app.state.kind !== "ready")
    )
      return [];
    ensure(app?.userId === userId && app.state.kind !== "deleting", "App not found.", 404);
    const [account, appConn, existing] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db
        .query("appConnections")
        .withIndex("by_appId", (q) => q.eq("appId", appId))
        .unique(),
      readProviders(ctx, appId),
    ]);
    if (automatic) {
      if (expectedConfigSeq !== undefined && (app.notificationConfigSeq ?? 0) !== expectedConfigSeq)
        return [];
      if (
        expectedConfigSeq === undefined &&
        snapshotPlatforms &&
        (app.platforms.length !== snapshotPlatforms.length ||
          app.platforms.some((p, i) => p !== snapshotPlatforms[i]))
      )
        return [];
    }
    const appPatch = {
      ...(!app.features.includes("notifications") && {
        features: [...app.features, "notifications" as const],
      }),
      ...(!automatic && { notificationConfigSeq: (app.notificationConfigSeq ?? 0) + 1 }),
    };
    if (Object.keys(appPatch).length) await ctx.db.patch("apps", appId, appPatch);
    await (appConn
      ? ctx.db.patch("appConnections", appConn._id, { notificationPlatforms: platforms })
      : ctx.db.insert("appConnections", { appId, notificationPlatforms: platforms }));
    for (const r of existing)
      if (
        (r.provider === "androidPush" && !platforms.includes("android")) ||
        (r.provider === "applePush" && !platforms.includes("ios"))
      )
        await notificationProviderMachine.trySend(ctx, r._id, { type: "DISABLE" });

    const liveWaiting: typeof waiting = [],
      effectiveStart = [...start];
    for (const w of waiting) {
      if (
        w.provider === "androidPush"
          ? Boolean(account?.googleCloud)
          : hasApnsCredentials(account?.apns)
      )
        effectiveStart.push({ provider: w.provider, targetId: w.targetId });
      else liveWaiting.push(w);
    }
    for (const { provider, ...payload } of liveWaiting)
      await sendOrCreate(ctx, userId, appId, provider, { type: "AWAIT_CONNECTION", ...payload });

    const byKind = new Map(existing.map((r) => [r.provider, r])),
      started: ProvisionJob[] = [];
    for (const s of effectiveStart) {
      const ex = byKind.get(s.provider);
      if (ex?.state.kind === "provisioning" && ex.state.targetId === s.targetId) continue;
      if (automatic && ex?.state.kind === "ready" && ex.state.targetId === s.targetId) continue;
      const providerId = await sendOrCreate(ctx, userId, appId, s.provider, {
        type: "BEGIN_PROVISION",
        targetId: s.targetId,
      });
      const row = await ctx.db.get("notificationProviders", providerId);
      ensure(row?.state.kind === "provisioning", "Failed to start push provisioning.", 500);
      started.push({
        provider: s.provider,
        providerId,
        opSeq: row.state.opSeq,
        targetId: s.targetId,
        ...(row.state.checkpoint && { checkpoint: row.state.checkpoint }),
      });
    }
    if (
      webOnly ||
      (!liveWaiting.length &&
        !started.length &&
        mobileProvidersFor(platforms).every((p) => byKind.get(p)?.state.kind === "ready"))
    ) {
      await sendOrCreate(ctx, userId, appId, "web", { type: "MARK_READY", targetId: "web" });
    }
    return started;
  },
});

export const checkpointProvision = internalMutation({
  args: {
    providerId: v.id("notificationProviders"),
    opSeq: v.number(),
    checkpoint: pushCheckpoint,
  },
  returns: v.boolean(),
  handler: async (ctx, { providerId, opSeq, checkpoint }) =>
    (
      await notificationProviderMachine.trySend(ctx, providerId, {
        type: "CHECKPOINT",
        opSeq,
        checkpoint,
      })
    ).status === "done",
});

export const finishProvision = internalMutation({
  args: {
    providerId: v.id("notificationProviders"),
    opSeq: v.number(),
    result: v.union(
      v.object({
        ok: v.literal(true),
        targetId: v.string(),
        syncedGithub: v.optional(v.boolean()),
        androidPush: v.optional(androidPushConnection),
        applePush: v.optional(applePushConnection),
      }),
      v.object({
        ok: v.literal(false),
        retryable: v.boolean(),
        errorCode: pushErrorCode,
        errorMessage: v.string(),
      }),
    ),
  },
  returns: v.union(v.literal("done"), v.literal("resync"), v.literal("stale")),
  handler: async (ctx, { providerId, opSeq, result }) => {
    const row = await ctx.db.get("notificationProviders", providerId);
    if (!row) return "stale";
    if (
      result.ok &&
      row.state.kind === "provisioning" &&
      row.state.opSeq === opSeq &&
      row.state.staleWrite
    ) {
      await notificationProviderMachine.trySend(ctx, providerId, {
        type: "CLEAR_STALE_WRITE",
        opSeq,
      });
      return "resync";
    }
    const res = await notificationProviderMachine.trySend(
      ctx,
      providerId,
      result.ok
        ? { type: "SUCCEED", opSeq, targetId: result.targetId }
        : {
            type: "FAIL",
            opSeq,
            retryable: result.retryable,
            errorCode: result.errorCode,
            errorMessage: result.errorMessage,
          },
    );
    if (res.status !== "done") {
      if (result.ok && result.syncedGithub && row.provider === "androidPush") {
        if (row.state.kind === "provisioning")
          await notificationProviderMachine.trySend(ctx, providerId, { type: "MARK_STALE_WRITE" });
        else if (row.state.kind === "ready")
          await ctx.scheduler.runAfter(0, internal.notifications.internal.reconcileAndroidSecret, {
            providerId,
            opSeq: row.state.opSeq,
          });
      }
      return "stale";
    }
    if (result.ok) {
      const [app, appConn, siblings] = await Promise.all([
        ctx.db.get("apps", row.appId),
        ctx.db
          .query("appConnections")
          .withIndex("by_appId", (q) => q.eq("appId", row.appId))
          .unique(),
        readProviders(ctx, row.appId),
      ]);
      const connPatch = {
        ...(result.androidPush && { androidPush: result.androidPush }),
        ...(result.applePush && { applePush: result.applePush }),
      };
      if (Object.keys(connPatch).length)
        await (appConn
          ? ctx.db.patch("appConnections", appConn._id, connPatch)
          : ctx.db.insert("appConnections", { appId: row.appId, ...connPatch }));
      if (row.provider === "androidPush" && !result.syncedGithub && app?.state.kind === "ready")
        await ctx.scheduler.runAfter(0, internal.notifications.internal.reconcileAndroidSecret, {
          providerId,
          opSeq,
        });
      const states = new Map(siblings.map((s) => [s.provider, s.state.kind]));
      const req = new Set<MobileProvider>([
        ...mobileProvidersFor(appConn?.notificationPlatforms ?? app?.platforms ?? []),
        ...(!appConn?.notificationPlatforms
          ? siblings
              .filter(
                (s): s is ProviderRow & { provider: MobileProvider } =>
                  s.provider !== "web" && s.state.kind !== "disabled",
              )
              .map((s) => s.provider)
          : []),
      ]);
      if ([...req].every((p) => states.get(p) === "ready"))
        await sendOrCreate(ctx, row.userId, row.appId, "web", {
          type: "MARK_READY",
          targetId: "web",
        });
    }
    return "done";
  },
});

export const pauseMissingCredentials = internalMutation({
  args: { userId: v.id("users"), provider: mobileProvider },
  returns: v.null(),
  handler: async (ctx, { userId, provider }) => {
    const errorCode: PushErrorCode =
      provider === "androidPush" ? "google_cloud_not_connected" : "apns_not_connected";
    const errorMessage = provider === "androidPush" ? GC_MISSING_MSG : APNS_MISSING_MSG;
    const rows = (
      await Promise.all(
        (["ready", "provisioning", "retry_wait", "needs_attention"] as const).map((kind) =>
          ctx.db
            .query("notificationProviders")
            .withIndex("by_user_and_state", (q) => q.eq("userId", userId).eq("state.kind", kind))
            .collect(),
        ),
      )
    ).flat();
    for (const r of rows)
      if (r.provider === provider)
        await notificationProviderMachine.trySend(ctx, r._id, {
          type: "AWAIT_CONNECTION",
          ...(r.state.targetId && { targetId: r.state.targetId }),
          errorCode,
          errorMessage,
        });
    return null;
  },
});

export const resumeAwaiting = internalMutation({
  args: { userId: v.id("users"), provider: mobileProvider },
  returns: v.number(),
  handler: async (ctx, { userId, provider }) => {
    const waiting = (
      await ctx.db
        .query("notificationProviders")
        .withIndex("by_user_and_state", (q) =>
          q.eq("userId", userId).eq("state.kind", "awaiting_connection"),
        )
        .collect()
    ).filter((r) => r.provider === provider);
    const apps = await Promise.all(waiting.map((r) => ctx.db.get("apps", r.appId)));
    let resumed = 0;
    for (let i = 0; i < waiting.length; i++) {
      const row = waiting[i],
        app = apps[i];
      if (!app || app.state.kind === "deleting") continue;
      const targetId =
        (row.state.kind === "awaiting_connection" ? row.state.targetId : undefined) ??
        defaultPackageName(appGithubOwner(app), app.state.slug);
      if (
        (
          await notificationProviderMachine.trySend(ctx, row._id, {
            type: "SCHEDULE_PROVISION",
            targetId,
          })
        ).status === "done"
      )
        resumed++;
    }
    return resumed;
  },
});

async function executeProvision(
  ctx: ActionCtx,
  j: {
    userId: Id<"users">;
    app: Doc<"apps">;
    account: Doc<"connections"> | null;
    appConn: Doc<"appConnections"> | null;
    hasCustomGoogleServices: boolean;
    provider: MobileProvider;
    providerId: Id<"notificationProviders">;
    opSeq: number;
    targetId: string;
    checkpoint?: PushCheckpoint;
  },
) {
  const onCheckpoint = (checkpoint: PushCheckpoint) =>
    ctx.runMutation(internal.notifications.internal.checkpointProvision, {
      providerId: j.providerId,
      opSeq: j.opSeq,
      checkpoint,
    });
  const finish = (
    result:
      | {
          ok: true;
          targetId: string;
          syncedGithub?: boolean;
          androidPush?: NonNullable<Doc<"appConnections">["androidPush"]>;
          applePush?: NonNullable<Doc<"appConnections">["applePush"]>;
        }
      | { ok: false; retryable: boolean; errorCode: PushErrorCode; errorMessage: string },
  ) =>
    ctx.runMutation(internal.notifications.internal.finishProvision, {
      providerId: j.providerId,
      opSeq: j.opSeq,
      result,
    });
  try {
    if (j.provider === "androidPush") {
      let gc = j.account?.googleCloud;
      if (!gc)
        return void (await finish({
          ok: false,
          retryable: false,
          errorCode: "google_cloud_not_connected",
          errorMessage: GC_MISSING_MSG,
        }));
      const res = await provisionAndroidPush({
        userId: j.userId,
        appId: j.app._id,
        appName: j.app.name,
        slug: j.app.state.slug,
        packageName: j.targetId,
        googleCloud: gc,
        existing: j.appConn?.androidPush,
        checkpoint: j.checkpoint,
        onCheckpoint: async (cp) => {
          await onCheckpoint(cp);
        },
        onRefreshTokens: async (upd) => {
          if (
            await ctx.runMutation(internal.connections.internal.updateGoogleCloudTokens, {
              userId: j.userId,
              subject: gc!.subject,
              expectedAccessToken: gc!.accessToken,
              ...upd,
            })
          )
            gc = { ...gc!, ...upd };
        },
      });
      if (!res.ok)
        return void (await finish({
          ok: false,
          retryable: res.retryable,
          errorCode: res.code,
          errorMessage: res.message,
        }));
      const shouldSyncGh = j.app.state.kind === "ready" && !j.hasCustomGoogleServices;
      for (let pass = 0; pass < 3; pass++) {
        if (shouldSyncGh) {
          if (
            !(await onCheckpoint({
              accountKey: gc.subject,
              projectId: res.androidPush.projectId,
              projectNumber: res.androidPush.projectNumber,
              androidAppId: res.androidPush.androidAppId,
            }))
          )
            return;
          await syncGithubSecrets(ctx, j.app, j.account, [
            { name: "GOOGLE_SERVICES_JSON", value: res.plainGoogleServicesJson },
          ]);
        }
        if (
          (await finish({
            ok: true,
            targetId: res.androidPush.packageName,
            syncedGithub: shouldSyncGh || j.hasCustomGoogleServices,
            androidPush: res.androidPush,
          })) !== "resync"
        )
          return;
      }
      return void (await finish({
        ok: false,
        retryable: true,
        errorCode: "android_push_transient",
        errorMessage: "Concurrent Android secret updates collided. Retrying automatically.",
      }));
    }
    if (!hasApnsCredentials(j.account?.apns))
      return void (await finish({
        ok: false,
        retryable: false,
        errorCode: "apns_not_connected",
        errorMessage: APNS_MISSING_MSG,
      }));
    const res = await provisionApplePush({
      userId: j.userId,
      appName: j.app.name,
      bundleId: j.targetId,
      apns: j.account!.apns!,
      apple: j.account?.apple,
      existing: j.appConn?.applePush,
      checkpoint: j.checkpoint,
      onCheckpoint: async (cp) => {
        await onCheckpoint(cp);
      },
    });
    if (!res.ok)
      return void (await finish({
        ok: false,
        retryable: res.retryable,
        errorCode: res.code,
        errorMessage: res.message,
      }));
    await finish({ ok: true, targetId: res.applePush.bundleId, applePush: res.applePush });
  } catch (err) {
    const retryable = isRetryableHttp(err);
    const errorCode: PushErrorCode =
      j.provider === "androidPush"
        ? retryable
          ? "android_push_transient"
          : "android_push_error"
        : retryable
          ? "apple_push_transient"
          : "apple_push_error";
    await finish({
      ok: false,
      retryable,
      errorCode,
      errorMessage: errText(err, "Push provisioning failed unexpectedly."),
    });
  }
}

export const reconcileAndroidSecret = internalAction({
  args: { providerId: v.id("notificationProviders"), opSeq: v.number() },
  returns: v.null(),
  handler: async (ctx, { providerId, opSeq }) => {
    const job = await ctx.runQuery(internal.notifications.internal.getJobContext, { providerId });
    const sealed =
      job &&
      !job.hasCustomGoogleServices &&
      job.row.state.kind === "ready" &&
      job.row.state.opSeq === opSeq &&
      job.app.state.kind === "ready"
        ? job.appConn?.androidPush?.googleServicesJson
        : undefined;
    const plain =
      sealed && job
        ? await unsealSecret(job.row.userId, SCOPES.appAndroidPush(job.app._id), sealed)
        : null;
    if (!plain || !job) return null;
    try {
      await syncGithubSecrets(ctx, job.app, job.account, [
        { name: "GOOGLE_SERVICES_JSON", value: plain },
      ]);
    } catch (err) {
      const retryable = isRetryableHttp(err);
      if (!(err instanceof ConvexError))
        console.error(`[notifications] reconcileAndroidSecret failed for ${providerId}:`, err);
      await ctx.runMutation(internal.notifications.internal.finishProvision, {
        providerId,
        opSeq,
        result: {
          ok: false,
          retryable,
          errorCode: retryable ? "android_push_transient" : "android_push_error",
          errorMessage:
            err instanceof ConvexError && typeof err.data === "string"
              ? err.data
              : "Could not reconcile GOOGLE_SERVICES_JSON in GitHub.",
        },
      });
    }
    return null;
  },
});

export const runProvisionJob = internalAction({
  args: { providerId: v.id("notificationProviders"), opSeq: v.number() },
  returns: v.null(),
  handler: async (ctx, { providerId, opSeq }) => {
    const job = await ctx.runQuery(internal.notifications.internal.getJobContext, { providerId });
    if (
      !job ||
      job.row.provider === "web" ||
      job.row.state.kind !== "provisioning" ||
      job.row.state.opSeq !== opSeq
    )
      return null;
    await executeProvision(ctx, {
      userId: job.row.userId,
      app: job.app,
      account: job.account,
      appConn: job.appConn,
      hasCustomGoogleServices: job.hasCustomGoogleServices,
      provider: job.row.provider,
      providerId,
      opSeq,
      targetId: job.row.state.targetId,
      checkpoint: job.row.state.checkpoint,
    });
    return null;
  },
});

export const status = platform.internalQuery({
  platforms: true,
  description:
    "View an app's push notifications status (enabled/disabled), per-platform state machine progress, and missing requirements.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(notificationStatusView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const b = await loadBundle(ctx, userId, appId);
    return b ? assembleStatus({ ...b, manifestSource: "app_record" }) : null;
  },
});

export const enable = platform.internalAction({
  platforms: true,
  description:
    "Enable push notifications for an app: checks disposabl.json platforms, verifies Google Cloud OAuth (Android) and APNs (iOS) returning actionable errors + OAuth links when missing, and provisions appConnections.androidPush / applePush via state machines when connected.",
  args: {
    userId: v.id("users"),
    appId: v.id("apps"),
    manifestPlatforms: v.optional(v.array(platformValidator)),
    bundleId: v.optional(v.string()),
    packageName: v.optional(v.string()),
  },
  returns: notificationStatusView,
  handler: async (ctx, args): Promise<NotificationStatusView> => {
    const out = await enableProviders(ctx, args, false);
    ensure(out, "App not found.", 404);
    return out;
  },
});

export const configureGeneratedApp = internalAction({
  args: { userId: v.id("users"), appId: v.id("apps"), configSeq: v.optional(v.number()) },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    await enableProviders(ctx, args, true);
    return null;
  },
});

async function enableProviders(
  ctx: ActionCtx,
  {
    userId,
    appId,
    manifestPlatforms,
    bundleId,
    packageName,
    configSeq,
  }: {
    userId: Id<"users">;
    appId: Id<"apps">;
    manifestPlatforms?: AppPlatform[];
    bundleId?: string;
    packageName?: string;
    configSeq?: number;
  },
  automatic: boolean,
): Promise<NotificationStatusView | null> {
  const data = await ctx.runQuery(internal.notifications.internal.getContext, { userId, appId });
  if (
    automatic &&
    (!data ||
      data.app.state.kind !== "ready" ||
      !data.app.features.includes("notifications") ||
      (configSeq !== undefined && (data.app.notificationConfigSeq ?? 0) !== configSeq))
  )
    return null;
  ensure(data, "App not found.", 404);
  ensure(
    data.app.state.kind !== "deleting",
    "Cannot enable notifications while an app is being deleted.",
    409,
  );

  const localPlatforms = normalizePlatforms(manifestPlatforms),
    gh = !localPlatforms ? appGithub(data.app) : null;
  const installId =
    (gh && data.account?.github?.owner.toLowerCase() === gh.owner.toLowerCase()
      ? data.account.github.installationId
      : undefined) || gh?.installationId;
  const fetched =
    gh && installId ? await readGithubDisposablManifest(installId, gh.owner, gh.repoName) : null;
  const ghManifest = fetched ? parseDisposablManifest(fetched.raw) : null;
  const manifestSource: Infer<typeof manifestSourceVal> = localPlatforms
    ? "local_manifest"
    : ghManifest?.platforms
      ? "github_manifest"
      : "app_record";
  const platforms = localPlatforms ?? ghManifest?.platforms ?? data.app.platforms,
    needsAndroid = platforms.includes("android"),
    needsIos = platforms.includes("ios");
  const defaultPkg = defaultPackageName(appGithubOwner(data.app), data.app.state.slug);
  const waiting: Array<{
      provider: MobileProvider;
      targetId: string;
      errorCode: PushErrorCode;
      errorMessage: string;
    }> = [],
    start: Array<{ provider: MobileProvider; targetId: string }> = [];
  let connectUrl: string | undefined, connectUrlError: string | undefined;

  if (needsAndroid) {
    const targetId =
      packageName ?? ghManifest?.packageName ?? bundleId ?? ghManifest?.bundleId ?? defaultPkg;
    if (!data.account?.googleCloud) {
      if (!automatic)
        try {
          connectUrl = (
            await ctx.runAction(internal.connections.internal.startFlow, {
              userId,
              provider: "googleCloud",
            })
          ).url;
        } catch (err) {
          connectUrlError =
            err instanceof ConvexError && typeof err.data === "string"
              ? err.data
              : "Google Cloud OAuth connection link could not be generated.";
        }
      waiting.push({
        provider: "androidPush",
        targetId,
        errorCode: "google_cloud_not_connected",
        errorMessage: GC_MISSING_MSG,
      });
    } else start.push({ provider: "androidPush", targetId });
  }
  if (needsIos) {
    const targetId = bundleId ?? ghManifest?.bundleId ?? defaultPkg;
    if (!hasApnsCredentials(data.account?.apns))
      waiting.push({
        provider: "applePush",
        targetId,
        errorCode: "apns_not_connected",
        errorMessage: APNS_MISSING_MSG,
      });
    else start.push({ provider: "applePush", targetId });
  }

  const jobs = await ctx.runMutation(internal.notifications.internal.prepareEnable, {
    userId,
    appId,
    platforms,
    automatic,
    webOnly: !needsAndroid && !needsIos,
    waiting,
    start,
    ...(configSeq !== undefined && { expectedConfigSeq: configSeq }),
    ...(automatic && { snapshotPlatforms: data.app.platforms }),
  });
  if (jobs.length) {
    const live = await ctx.runQuery(internal.notifications.internal.getContext, { userId, appId });
    if (live && live.app.state.kind !== "deleting")
      await Promise.all(
        jobs.map((job) =>
          executeProvision(ctx, {
            userId,
            app: live.app,
            account: live.account,
            appConn: live.appConn,
            hasCustomGoogleServices: live.hasCustomGoogleServices,
            ...job,
          }),
        ),
      );
  }
  if (automatic) return null;
  const fresh = await ctx.runQuery(internal.notifications.internal.getContext, { userId, appId });
  ensure(fresh, "App not found.", 404);
  return assembleStatus({
    ...fresh,
    platformsOverride: platforms,
    manifestSource,
    connectUrl,
    connectUrlError,
  });
}

export const disable = platform.internalMutation({
  platforms: true,
  description:
    "Disable push notifications for an app across all providers while retaining saved cloud checkpoints.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: notificationStatusView,
  handler: async (ctx, { userId, appId }): Promise<NotificationStatusView> => {
    const before = await loadBundle(ctx, userId, appId);
    ensure(before, "App not found.", 404);
    ensure(
      before.app.state.kind !== "deleting",
      "Cannot update notifications while an app is being deleted.",
      409,
    );
    await bumpNotificationConfigSeq(ctx, appId);
    const nextFeatures = before.app.features.includes("notifications")
      ? before.app.features.filter((f) => f !== "notifications")
      : before.app.features;
    if (nextFeatures !== before.app.features)
      await ctx.db.patch("apps", appId, { features: nextFeatures });
    for (const row of before.rows)
      await notificationProviderMachine.trySend(ctx, row._id, { type: "DISABLE" });
    return assembleStatus({
      ...before,
      app: { ...before.app, features: nextFeatures },
      rows: await readProviders(ctx, appId),
      manifestSource: "app_record",
    });
  },
});

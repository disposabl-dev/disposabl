import type { InternalCtx, JobCtx } from "@convex-dev/state-machines";
import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "../_generated/api";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { internalAction, type ActionCtx, type QueryCtx } from "../_generated/server";
import { androidPushView, presentAndroidPush, runAppSync } from "../connections/internal";
import { internalMutation, internalQuery, platform } from "../functions";
import { readAccount } from "../lib/account";
import { defaultPackageName, ensure } from "../lib/core";
import { appGithub, readGithubDisposablManifest } from "../lib/github";
import {
  hasApnsCredentials, normalizePlatforms, parseDisposablManifest, provisionAndroidPush, provisionApplePush,
  type AppPlatform, type PushCheckpoint, type PushErrorCode,
} from "../lib/pushProvisioning";
import { notificationProviderMachine } from "../machines";
import schema, { applePushConnection } from "../schema";
import { platform as platformValidator, pushCheckpoint, pushErrorCode, pushProvider } from "../states";

type ProviderKind = Infer<typeof pushProvider>;
type MobileProvider = "androidPush" | "applePush";
type ProviderRow = Doc<"notificationProviders">;
type MachineCtx = JobCtx<DataModel> & InternalCtx;

const GC_MISSING_MSG = "Connect your Google Cloud account using the link below so Disposabl can provision Firebase Cloud Messaging for Android, then retry enabling notifications.";
const APNS_MISSING_MSG = "Save your Apple Team ID, APNs Key ID, and team-scoped APNs .p8 private key securely in Account Connections or via the CLI (never commit .p8 files to git), then retry enabling notifications.";

const mobileProvider = v.union(v.literal("androidPush"), v.literal("applePush"));
const manifestSourceVal = v.union(v.literal("local_manifest"), v.literal("github_manifest"), v.literal("app_record"));
const bundleFields = { app: schema.doc("apps"), account: v.union(schema.doc("connections"), v.null()), appConn: v.union(schema.doc("appConnections"), v.null()) };

export const notificationErrorView = v.object({
  code: pushErrorCode, platform: v.union(v.literal("android"), v.literal("ios")), title: v.string(), message: v.string(),
  action: v.union(v.literal("connect_google_cloud"), v.literal("configure_apns"), v.literal("retry")), retryable: v.boolean(),
  connectUrl: v.optional(v.string()), connectUrlError: v.optional(v.string()), cliCommand: v.optional(v.string()), requiredFields: v.optional(v.array(v.string())),
});
const providerSummary = v.object({
  required: v.boolean(),
  state: v.union(v.literal("disabled"), v.literal("awaiting_connection"), v.literal("provisioning"), v.literal("retry_wait"), v.literal("needs_attention"), v.literal("ready")),
  targetId: v.optional(v.string()), errorCode: v.optional(pushErrorCode), errorMessage: v.optional(v.string()), nextRetryAt: v.optional(v.number()), verifiedAt: v.optional(v.number()),
});
export const notificationStatusView = v.object({
  appId: v.id("apps"), status: v.union(v.literal("enabled"), v.literal("disabled")), enabled: v.boolean(),
  platforms: v.array(platformValidator), manifestSource: manifestSourceVal,
  account: v.object({ googleCloudConnected: v.boolean(), googleCloudEmail: v.optional(v.string()), apnsConnected: v.boolean(), apnsTeamId: v.optional(v.string()), appleStoreConnected: v.boolean() }),
  providers: v.object({ web: providerSummary, androidPush: providerSummary, applePush: providerSummary }),
  androidPush: v.union(androidPushView, v.null()), applePush: v.union(applePushConnection, v.null()), errors: v.array(notificationErrorView),
});
export type NotificationStatusView = Infer<typeof notificationStatusView>;

const appGithubOwner = (app: Doc<"apps">) => ("githubOwner" in app.state ? app.state.githubOwner : app.state.github.owner);

async function loadBundle(ctx: QueryCtx, userId: Id<"users">, appId: Id<"apps">) {
  const app = await ctx.db.get("apps", appId);
  if (!app || app.userId !== userId) return null;
  const [account, appConn, rows] = await Promise.all([
    readAccount(ctx, userId),
    ctx.db.query("appConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    ctx.db.query("notificationProviders").withIndex("by_app_and_provider", (q) => q.eq("appId", appId)).collect(),
  ]);
  return { app, account, appConn, rows };
}

function summarize(required: boolean, row?: ProviderRow): Infer<typeof providerSummary> {
  if (!row) return { required, state: "disabled" };
  const s = row.state;
  return {
    required, state: s.kind, ...("targetId" in s && s.targetId ? { targetId: s.targetId } : {}),
    ...("errorCode" in s ? { errorCode: s.errorCode, errorMessage: s.errorMessage } : {}),
    ...(s.kind === "retry_wait" ? { nextRetryAt: s.nextRetryAt } : {}), ...(s.kind === "ready" ? { verifiedAt: s.verifiedAt } : {}),
  };
}

function buildError(platform: "android" | "ios", code: PushErrorCode, message: string, extra?: { retryable?: boolean; connectUrl?: string; connectUrlError?: string }): Infer<typeof notificationErrorView> {
  if (code === "google_cloud_not_connected") {
    return {
      code, platform, title: "Google Cloud OAuth required for Android", message, action: "connect_google_cloud", retryable: false,
      ...(extra?.connectUrl ? { connectUrl: extra.connectUrl } : {}), ...(extra?.connectUrlError ? { connectUrlError: extra.connectUrlError } : {}),
      cliCommand: "disposabl notifications connect-google",
    };
  }
  if (code === "apns_not_connected") {
    return {
      code, platform, title: "Apple Push Notifications (APNs) credentials required for iOS", message, action: "configure_apns", retryable: false,
      cliCommand: "disposabl notifications connect-apns --team <TEAM_ID> --key <AuthKey_*.p8>", requiredFields: ["teamId", "keyId", "privateKey"],
    };
  }
  return { code, platform, title: `${platform === "android" ? "Android" : "Apple"} push provisioning needs attention`, message, action: "retry", retryable: Boolean(extra?.retryable) };
}

function assembleStatus(input: {
  app: Doc<"apps">; account: Doc<"connections"> | null; appConn: Doc<"appConnections"> | null; rows: ProviderRow[];
  platformsOverride?: AppPlatform[]; manifestSource: Infer<typeof manifestSourceVal>; connectUrl?: string; connectUrlError?: string;
}): NotificationStatusView {
  const byKind = new Map(input.rows.map((r) => [r.provider, r]));
  const active = new Set<AppPlatform>(input.platformsOverride ?? input.app.platforms);
  if (!input.platformsOverride) {
    if (byKind.get("androidPush")?.state.kind && byKind.get("androidPush")!.state.kind !== "disabled") active.add("android");
    if (byKind.get("applePush")?.state.kind && byKind.get("applePush")!.state.kind !== "disabled") active.add("ios");
  }
  const platforms = [...active];
  const needsAndroid = platforms.includes("android");
  const needsIos = platforms.includes("ios");
  const web = summarize(true, byKind.get("web"));
  const androidPush = summarize(needsAndroid, byKind.get("androidPush"));
  const applePush = summarize(needsIos, byKind.get("applePush"));
  const gcOk = Boolean(input.account?.googleCloud);
  const apnsOk = hasApnsCredentials(input.account?.apns);
  const ascOk = Boolean(input.account?.apple);

  const errors: Infer<typeof notificationErrorView>[] = [];
  const checks: Array<{ needed: boolean; plat: "android" | "ios"; sum: Infer<typeof providerSummary>; ok: boolean; stale: boolean; missingCode: PushErrorCode; missingMsg: string; oauth?: { connectUrl?: string; connectUrlError?: string } }> = [
    { needed: needsAndroid, plat: "android", sum: androidPush, ok: gcOk, stale: androidPush.errorCode === "google_cloud_not_connected" && gcOk, missingCode: "google_cloud_not_connected", missingMsg: GC_MISSING_MSG, oauth: { connectUrl: input.connectUrl, connectUrlError: input.connectUrlError } },
    { needed: needsIos, plat: "ios", sum: applePush, ok: apnsOk, stale: (applePush.errorCode === "apns_not_connected" && apnsOk) || (applePush.errorCode === "apple_push_asc_required" && ascOk), missingCode: "apns_not_connected", missingMsg: APNS_MISSING_MSG },
  ];
  for (const c of checks) {
    if (!c.needed) continue;
    if (c.sum.errorCode && c.sum.errorMessage && !c.stale) {
      errors.push(buildError(c.plat, c.sum.errorCode, c.sum.errorMessage, { retryable: c.sum.state === "retry_wait", ...(c.sum.errorCode === "google_cloud_not_connected" ? c.oauth : {}) }));
    } else if (!c.ok) {
      errors.push(buildError(c.plat, c.missingCode, c.missingMsg, c.oauth));
    }
  }

  const enabled = web.state === "ready" && (!needsAndroid || androidPush.state === "ready") && (!needsIos || applePush.state === "ready");
  return {
    appId: input.app._id, status: enabled ? "enabled" : "disabled", enabled, platforms, manifestSource: input.manifestSource,
    account: { googleCloudConnected: gcOk, ...(input.account?.googleCloud?.email ? { googleCloudEmail: input.account.googleCloud.email } : {}), apnsConnected: apnsOk, ...(input.account?.apns?.teamId ? { apnsTeamId: input.account.apns.teamId } : {}), appleStoreConnected: ascOk },
    providers: { web, androidPush, applePush },
    androidPush: presentAndroidPush(input.appConn?.androidPush), applePush: input.appConn?.applePush ?? null, errors,
  };
}

async function sendOrCreate(
  ctx: MachineCtx, userId: Id<"users">, appId: Id<"apps">, provider: ProviderKind,
  event: { type: "MARK_READY"; targetId: string } | { type: "AWAIT_CONNECTION"; targetId?: string; errorCode: PushErrorCode; errorMessage: string } | { type: "BEGIN_PROVISION"; targetId: string },
) {
  const existing = await ctx.db.query("notificationProviders").withIndex("by_app_and_provider", (q) => q.eq("appId", appId).eq("provider", provider)).unique();
  if (existing) { await notificationProviderMachine.send(ctx, existing._id, event); return existing._id; }
  return (await notificationProviderMachine.create(ctx, { userId, appId, provider }, event)).id;
}

export const getContext = internalQuery({
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(v.object({ ...bundleFields, rows: v.array(schema.doc("notificationProviders")) }), v.null()),
  handler: (ctx, { userId, appId }) => loadBundle(ctx, userId, appId),
});

export const getJobContext = internalQuery({
  args: { providerId: v.id("notificationProviders") },
  returns: v.union(v.object({ row: schema.doc("notificationProviders"), ...bundleFields }), v.null()),
  handler: async (ctx, { providerId }) => {
    const row = await ctx.db.get("notificationProviders", providerId);
    const bundle = row ? await loadBundle(ctx, row.userId, row.appId) : null;
    return row && bundle && bundle.app.state.kind !== "deleting" ? { row, app: bundle.app, account: bundle.account, appConn: bundle.appConn } : null;
  },
});

export const prepareEnable = internalMutation({
  args: {
    userId: v.id("users"), appId: v.id("apps"), webOnly: v.boolean(),
    waiting: v.array(v.object({ provider: mobileProvider, targetId: v.string(), errorCode: pushErrorCode, errorMessage: v.string() })),
    start: v.array(v.object({ provider: mobileProvider, targetId: v.string() })),
  },
  returns: v.array(v.object({ provider: mobileProvider, providerId: v.id("notificationProviders"), opSeq: v.number(), targetId: v.string(), checkpoint: v.optional(pushCheckpoint) })),
  handler: async (ctx, { userId, appId, webOnly, waiting, start }) => {
    ensure((await ctx.db.get("apps", appId))?.userId === userId, "App not found.", 404);
    if (webOnly) await sendOrCreate(ctx, userId, appId, "web", { type: "MARK_READY", targetId: "web" });
    for (const { provider, ...payload } of waiting) await sendOrCreate(ctx, userId, appId, provider, { type: "AWAIT_CONNECTION", ...payload });
    const started: Array<{ provider: MobileProvider; providerId: Id<"notificationProviders">; opSeq: number; targetId: string; checkpoint?: PushCheckpoint }> = [];
    for (const s of start) {
      const providerId = await sendOrCreate(ctx, userId, appId, s.provider, { type: "BEGIN_PROVISION", targetId: s.targetId });
      const row = await ctx.db.get("notificationProviders", providerId);
      ensure(row?.state.kind === "provisioning", "Failed to start push provisioning.", 500);
      started.push({ provider: s.provider, providerId, opSeq: row.state.opSeq, targetId: s.targetId, ...(row.state.checkpoint ? { checkpoint: row.state.checkpoint } : {}) });
    }
    return started;
  },
});

export const checkpointProvision = internalMutation({
  args: { providerId: v.id("notificationProviders"), opSeq: v.number(), checkpoint: pushCheckpoint },
  returns: v.boolean(),
  handler: async (ctx, { providerId, opSeq, checkpoint }) =>
    (await notificationProviderMachine.trySend(ctx, providerId, { type: "CHECKPOINT", opSeq, checkpoint })).status === "done",
});

export const finishProvision = internalMutation({
  args: {
    providerId: v.id("notificationProviders"), opSeq: v.number(),
    result: v.union(v.object({ ok: v.literal(true), targetId: v.string() }), v.object({ ok: v.literal(false), retryable: v.boolean(), errorCode: pushErrorCode, errorMessage: v.string() })),
  },
  returns: v.boolean(),
  handler: async (ctx, { providerId, opSeq, result }) => {
    const row = await ctx.db.get("notificationProviders", providerId);
    if (!row) return false;
    const res = await notificationProviderMachine.trySend(ctx, providerId, result.ok
      ? { type: "SUCCEED", opSeq, targetId: result.targetId }
      : { type: "FAIL", opSeq, retryable: result.retryable, errorCode: result.errorCode, errorMessage: result.errorMessage });
    if (result.ok && res.status === "done") {
      const [app, siblings] = await Promise.all([ctx.db.get("apps", row.appId), ctx.db.query("notificationProviders").withIndex("by_app_and_provider", (q) => q.eq("appId", row.appId)).collect()]);
      const states = new Map(siblings.map((s) => [s.provider, s.state.kind]));
      const req = new Set<MobileProvider>([
        ...(app?.platforms.includes("android") ? (["androidPush"] as const) : []),
        ...(app?.platforms.includes("ios") ? (["applePush"] as const) : []),
        ...siblings.filter((s): s is ProviderRow & { provider: MobileProvider } => s.provider !== "web" && s.state.kind !== "disabled").map((s) => s.provider),
      ]);
      if ([...req].every((p) => states.get(p) === "ready")) await sendOrCreate(ctx, row.userId, row.appId, "web", { type: "MARK_READY", targetId: "web" });
    }
    return res.status === "done";
  },
});

export const resumeAwaiting = internalMutation({
  args: { userId: v.id("users"), provider: mobileProvider },
  returns: v.number(),
  handler: async (ctx, { userId, provider }) => {
    const waiting = await ctx.db.query("notificationProviders").withIndex("by_user_and_state", (q) => q.eq("userId", userId).eq("state.kind", "awaiting_connection")).collect();
    let resumed = 0;
    for (const row of waiting) {
      if (row.provider !== provider) continue;
      const app = await ctx.db.get("apps", row.appId);
      if (!app || app.state.kind === "deleting") continue;
      const targetId = (row.state.kind === "awaiting_connection" ? row.state.targetId : undefined) ?? defaultPackageName(appGithubOwner(app), app.state.slug);
      if ((await notificationProviderMachine.trySend(ctx, row._id, { type: "SCHEDULE_PROVISION", targetId })).status === "done") resumed++;
    }
    return resumed;
  },
});

async function executeProvision(
  ctx: ActionCtx,
  j: { userId: Id<"users">; app: Doc<"apps">; account: Doc<"connections"> | null; appConn: Doc<"appConnections"> | null; provider: MobileProvider; providerId: Id<"notificationProviders">; opSeq: number; targetId: string; checkpoint?: PushCheckpoint },
) {
  const onCheckpoint = async (checkpoint: PushCheckpoint) => { await ctx.runMutation(internal.notifications.internal.checkpointProvision, { providerId: j.providerId, opSeq: j.opSeq, checkpoint }); };
  const finish = (result: { ok: true; targetId: string } | { ok: false; retryable: boolean; errorCode: PushErrorCode; errorMessage: string }) =>
    ctx.runMutation(internal.notifications.internal.finishProvision, { providerId: j.providerId, opSeq: j.opSeq, result });

  if (j.provider === "androidPush") {
    let gc = j.account?.googleCloud;
    if (!gc) return void (await finish({ ok: false, retryable: false, errorCode: "google_cloud_not_connected", errorMessage: GC_MISSING_MSG }));
    const res = await provisionAndroidPush({
      userId: j.userId, appId: j.app._id, appName: j.app.name, slug: j.app.state.slug, packageName: j.targetId, googleCloud: gc, existing: j.appConn?.androidPush, checkpoint: j.checkpoint, onCheckpoint,
      onRefreshTokens: async (upd) => { if (await ctx.runMutation(internal.connections.internal.updateGoogleCloudTokens, { userId: j.userId, subject: gc!.subject, expectedAccessToken: gc!.accessToken, ...upd })) gc = { ...gc!, ...upd }; },
    });
    if (!res.ok) return void (await finish({ ok: false, retryable: res.retryable, errorCode: res.code, errorMessage: res.message }));
    await ctx.runMutation(internal.connections.internal.patchApp, { userId: j.userId, appId: j.app._id, androidPush: res.androidPush });
    await finish({ ok: true, targetId: res.androidPush.packageName });
    if (j.app.state.kind === "ready") await runAppSync(ctx, j.userId, j.app._id).catch(() => {});
    return;
  }
  if (!hasApnsCredentials(j.account?.apns)) return void (await finish({ ok: false, retryable: false, errorCode: "apns_not_connected", errorMessage: APNS_MISSING_MSG }));
  const res = await provisionApplePush({ userId: j.userId, appName: j.app.name, bundleId: j.targetId, apns: j.account!.apns!, apple: j.account?.apple, existing: j.appConn?.applePush, checkpoint: j.checkpoint, onCheckpoint });
  if (!res.ok) return void (await finish({ ok: false, retryable: res.retryable, errorCode: res.code, errorMessage: res.message }));
  await ctx.runMutation(internal.connections.internal.patchApp, { userId: j.userId, appId: j.app._id, applePush: res.applePush });
  await finish({ ok: true, targetId: res.applePush.bundleId });
}

export const runProvisionJob = internalAction({
  args: { providerId: v.id("notificationProviders"), opSeq: v.number() },
  returns: v.null(),
  handler: async (ctx, { providerId, opSeq }) => {
    const job = await ctx.runQuery(internal.notifications.internal.getJobContext, { providerId });
    if (!job || job.row.provider === "web" || job.row.state.kind !== "provisioning" || job.row.state.opSeq !== opSeq) return null;
    await executeProvision(ctx, { userId: job.row.userId, app: job.app, account: job.account, appConn: job.appConn, provider: job.row.provider, providerId, opSeq, targetId: job.row.state.targetId, checkpoint: job.row.state.checkpoint });
    return null;
  },
});

export const status = platform.internalQuery({
  platforms: true,
  description: "View an app's push notifications status (enabled/disabled), per-platform state machine progress, and missing requirements.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: v.union(notificationStatusView, v.null()),
  handler: async (ctx, { userId, appId }) => {
    const bundle = await loadBundle(ctx, userId, appId);
    return bundle ? assembleStatus({ ...bundle, manifestSource: "app_record" }) : null;
  },
});

export const enable = platform.internalAction({
  platforms: true,
  description: "Enable push notifications for an app: checks disposabl.json platforms, verifies Google Cloud OAuth (Android) and APNs (iOS) returning actionable errors + OAuth links when missing, and provisions appConnections.androidPush / applePush via state machines when connected.",
  args: { userId: v.id("users"), appId: v.id("apps"), manifestPlatforms: v.optional(v.array(platformValidator)), bundleId: v.optional(v.string()), packageName: v.optional(v.string()) },
  returns: notificationStatusView,
  handler: async (ctx, { userId, appId, manifestPlatforms, bundleId, packageName }): Promise<NotificationStatusView> => {
    const data = await ctx.runQuery(internal.notifications.internal.getContext, { userId, appId });
    ensure(data, "App not found.", 404);
    ensure(data.app.state.kind !== "deleting", "Cannot enable notifications while an app is being deleted.", 409);

    const localPlatforms = normalizePlatforms(manifestPlatforms);
    const gh = !localPlatforms ? appGithub(data.app) : null;
    const installId = (gh && data.account?.github?.owner.toLowerCase() === gh.owner.toLowerCase() ? data.account.github.installationId : undefined) || gh?.installationId;
    const fetched = gh && installId ? await readGithubDisposablManifest(installId, gh.owner, gh.repoName) : null;
    const ghManifest = fetched ? parseDisposablManifest(fetched.raw) : null;
    const manifestSource: Infer<typeof manifestSourceVal> = localPlatforms ? "local_manifest" : ghManifest?.platforms ? "github_manifest" : "app_record";

    const platforms = localPlatforms ?? ghManifest?.platforms ?? data.app.platforms;
    const needsAndroid = platforms.includes("android");
    const needsIos = platforms.includes("ios");
    const defaultPkg = defaultPackageName(appGithubOwner(data.app), data.app.state.slug);
    const waiting: Array<{ provider: MobileProvider; targetId: string; errorCode: PushErrorCode; errorMessage: string }> = [];
    const start: Array<{ provider: MobileProvider; targetId: string }> = [];
    let connectUrl: string | undefined;
    let connectUrlError: string | undefined;

    if (needsAndroid) {
      const targetId = packageName ?? ghManifest?.packageName ?? defaultPkg;
      if (!data.account?.googleCloud) {
        try { connectUrl = (await ctx.runAction(internal.connections.internal.startFlow, { userId, provider: "googleCloud" })).url; }
        catch (err) { connectUrlError = err instanceof ConvexError && typeof err.data === "string" ? err.data : "Google Cloud OAuth connection link could not be generated."; }
        waiting.push({ provider: "androidPush", targetId, errorCode: "google_cloud_not_connected", errorMessage: GC_MISSING_MSG });
      } else start.push({ provider: "androidPush", targetId });
    }
    if (needsIos) {
      const targetId = bundleId ?? ghManifest?.bundleId ?? defaultPkg;
      if (!hasApnsCredentials(data.account?.apns)) waiting.push({ provider: "applePush", targetId, errorCode: "apns_not_connected", errorMessage: APNS_MISSING_MSG });
      else start.push({ provider: "applePush", targetId });
    }

    const jobs = await ctx.runMutation(internal.notifications.internal.prepareEnable, { userId, appId, webOnly: !needsAndroid && !needsIos, waiting, start });
    if (jobs.length) await Promise.all(jobs.map((job) => executeProvision(ctx, { userId, app: data.app, account: data.account, appConn: data.appConn, ...job })));
    const fresh = await ctx.runQuery(internal.notifications.internal.getContext, { userId, appId });
    ensure(fresh, "App not found.", 404);
    return assembleStatus({ ...fresh, platformsOverride: platforms, manifestSource, connectUrl, connectUrlError });
  },
});

export const disable = platform.internalMutation({
  platforms: true,
  description: "Disable push notifications for an app across all providers while retaining saved cloud checkpoints.",
  args: { userId: v.id("users"), appId: v.id("apps") },
  returns: notificationStatusView,
  handler: async (ctx, { userId, appId }): Promise<NotificationStatusView> => {
    const before = await loadBundle(ctx, userId, appId);
    ensure(before, "App not found.", 404);
    ensure(before.app.state.kind !== "deleting", "Cannot update notifications while an app is being deleted.", 409);
    for (const row of before.rows) await notificationProviderMachine.trySend(ctx, row._id, { type: "DISABLE" });
    const after = await loadBundle(ctx, userId, appId);
    ensure(after, "App not found.", 404);
    return assembleStatus({ ...after, manifestSource: "app_record" });
  },
});

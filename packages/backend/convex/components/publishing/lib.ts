import { ConvexError, v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
  mutation,
  query,
  env,
  type MutationCtx,
} from "./_generated/server";
import {
  cancelAppleReviewSubmission,
  commitAppleMediaAssetOnly,
  deleteAppleMediaAsset,
  ensureAppleWebhook,
  getAppleVersionSnapshot,
  inspectAppleListing,
  listAppleTestFlightBuilds,
  listAppleVersions,
  lookupAppleAppByBundleId,
  prepareAppleMediaSet,
  releaseApprovedAppleVersion,
  reserveAppleMediaAssetOnly,
  submitAppleAppStoreRelease,
  updateAppleAppListing,
  updateApplePhasedReleaseState,
  verifyAppleCredentials,
} from "./apple";
import { randomHex } from "./crypto";
import {
  extractNotificationToken,
  extractTextBody,
  fetchResendReceivedEmail,
  MAX_EMAIL_BODY_CHARS,
  MAX_EMAIL_COMMENT_CHARS,
  parseStoreNotificationEmail,
} from "./mail";
import {
  deletePlayStoreImage,
  fetchPlayOverview,
  inspectPlayStoreListing,
  PlayApiError,
  promotePlayBuildToProduction,
  updatePlayProductionRollout,
  updatePlayStoreListing,
  uploadPlayStoreImages,
} from "./play";
import { eventSource, releaseStatus, rolloutMode, storeKind } from "./schema";
import {
  appleConsoleUrl,
  computeNextCheckAt,
  isActiveReviewStatus,
  mapAppleVersionState,
  playConsoleUrl,
  type ReleaseStatus,
} from "./state";

function toConvexError(err: unknown, fallback: string): ConvexError<string> {
  if (err instanceof ConvexError) return err;
  const message = err instanceof Error && err.message ? err.message : fallback;
  return new ConvexError(message);
}

const appleCredsValidator = v.object({
  issuerId: v.string(),
  keyId: v.string(),
  privateKey: v.string(),
});

const storeConfigView = v.object({
  store: storeKind,
  identifier: v.string(),
  externalAppId: v.optional(v.string()),
  storeAppName: v.optional(v.string()),
  autoPublish: v.boolean(),
  rolloutMode,
  webhookActive: v.boolean(),
  webhookWarning: v.optional(v.string()),
  playTrackSource: v.optional(v.string()),
  playReportingAvailable: v.optional(v.boolean()),
  playManagedPublishingDetected: v.optional(v.boolean()),
  notificationEmail: v.optional(v.string()),
  lastEmailReceivedAt: v.optional(v.number()),
  lastLiveVersionName: v.optional(v.string()),
  lastLiveBuildNumber: v.optional(v.string()),
  lastSyncedAt: v.optional(v.number()),
  consoleUrl: v.string(),
  updatedAt: v.number(),
});

const releaseView = v.object({
  id: v.string(),
  appId: v.string(),
  store: storeKind,
  identifier: v.string(),
  versionName: v.string(),
  buildNumber: v.string(),
  status: releaseStatus,
  rawStoreStatus: v.optional(v.string()),
  storeVersionId: v.optional(v.string()),
  reviewSubmissionId: v.optional(v.string()),
  phasedReleaseId: v.optional(v.string()),
  autoPublish: v.boolean(),
  rolloutMode,
  rolloutPercent: v.optional(v.number()),
  rolloutPaused: v.optional(v.boolean()),
  whatsNew: v.optional(v.string()),
  reviewNotes: v.optional(v.string()),
  lastComment: v.optional(v.string()),
  lastCommentSource: v.optional(eventSource),
  consoleUrl: v.optional(v.string()),
  errorMessage: v.optional(v.string()),
  submittedAt: v.optional(v.number()),
  reviewStartedAt: v.optional(v.number()),
  approvedAt: v.optional(v.number()),
  liveAt: v.optional(v.number()),
  updatedAt: v.number(),
});

const eventView = v.object({
  id: v.string(),
  releaseId: v.string(),
  store: storeKind,
  ts: v.number(),
  fromStatus: v.optional(releaseStatus),
  toStatus: releaseStatus,
  rawStoreStatus: v.optional(v.string()),
  source: eventSource,
  title: v.string(),
  comment: v.optional(v.string()),
});

const inboxEmailView = v.object({
  id: v.string(),
  emailId: v.optional(v.string()),
  store: v.optional(storeKind),
  from: v.string(),
  subject: v.string(),
  snippet: v.string(),
  bodyText: v.optional(v.string()),
  matchedStatus: v.optional(releaseStatus),
  receivedAt: v.number(),
});

const buildView = v.object({
  id: v.string(),
  versionName: v.string(),
  buildNumber: v.string(),
  track: v.string(),
  state: v.string(),
  uploadedDate: v.optional(v.string()),
  ready: v.boolean(),
});

function buildNotificationEmail(token?: string, stored?: string): string | undefined {
  const domain = env.RESEND_INBOUND_DOMAIN?.trim();
  if (token && domain) return `publish+${token}@${domain}`;
  return stored;
}

function presentConfig(doc: Doc<"appConfigs">) {
  return {
    store: doc.store,
    identifier: doc.identifier,
    externalAppId: doc.externalAppId,
    storeAppName: doc.storeAppName,
    autoPublish: doc.autoPublish,
    rolloutMode: doc.rolloutMode,
    webhookActive: Boolean(doc.appleWebhookId && doc.appleWebhookSecret),
    webhookWarning: doc.appleWebhookError,
    playTrackSource: doc.playTrackSource,
    playReportingAvailable: doc.playReportingAvailable,
    playManagedPublishingDetected: doc.playManagedPublishingDetected,
    notificationEmail: buildNotificationEmail(doc.notificationToken, doc.notificationEmail),
    lastEmailReceivedAt: doc.lastEmailReceivedAt,
    lastLiveVersionName: doc.lastLiveVersionName,
    lastLiveBuildNumber: doc.lastLiveBuildNumber,
    lastSyncedAt: doc.lastSyncedAt,
    consoleUrl:
      doc.store === "apple"
        ? appleConsoleUrl(doc.externalAppId)
        : playConsoleUrl(doc.identifier, doc.externalAppId),
    updatedAt: doc.updatedAt,
  };
}

function presentRelease(doc: Doc<"releases">) {
  return {
    id: String(doc._id),
    appId: doc.appId,
    store: doc.store,
    identifier: doc.identifier,
    versionName: doc.versionName,
    buildNumber: doc.buildNumber,
    status: doc.status,
    rawStoreStatus: doc.rawStoreStatus,
    storeVersionId: doc.storeVersionId,
    reviewSubmissionId: doc.reviewSubmissionId,
    phasedReleaseId: doc.phasedReleaseId,
    autoPublish: doc.autoPublish,
    rolloutMode: doc.rolloutMode,
    rolloutPercent: doc.rolloutPercent,
    rolloutPaused: doc.rolloutPaused,
    whatsNew: doc.whatsNew,
    reviewNotes: doc.reviewNotes,
    lastComment: doc.lastComment,
    lastCommentSource: doc.lastCommentSource,
    consoleUrl: doc.consoleUrl,
    errorMessage: doc.errorMessage,
    submittedAt: doc.submittedAt,
    reviewStartedAt: doc.reviewStartedAt,
    approvedAt: doc.approvedAt,
    liveAt: doc.liveAt,
    updatedAt: doc.updatedAt,
  };
}

function presentEvent(doc: Doc<"releaseEvents">) {
  return {
    id: String(doc._id),
    releaseId: String(doc.releaseId),
    store: doc.store,
    ts: doc.ts,
    fromStatus: doc.fromStatus,
    toStatus: doc.toStatus,
    rawStoreStatus: doc.rawStoreStatus,
    source: doc.source,
    title: doc.title,
    comment: doc.comment,
  };
}

async function appendReleaseEvent(
  ctx: MutationCtx,
  params: {
    releaseId: Id<"releases">;
    appId: string;
    store: Infer<typeof storeKind>;
    fromStatus?: ReleaseStatus;
    toStatus: ReleaseStatus;
    rawStoreStatus?: string;
    source: Infer<typeof eventSource>;
    title: string;
    comment?: string;
    dedupeKey?: string;
    ts?: number;
  },
): Promise<boolean> {
  if (params.dedupeKey) {
    const existing = await ctx.db
      .query("releaseEvents")
      .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", params.dedupeKey))
      .first();
    if (existing) return false;
  }
  await ctx.db.insert("releaseEvents", {
    releaseId: params.releaseId,
    appId: params.appId,
    store: params.store,
    ts: params.ts ?? Date.now(),
    fromStatus: params.fromStatus,
    toStatus: params.toStatus,
    rawStoreStatus: params.rawStoreStatus,
    source: params.source,
    title: params.title,
    comment: params.comment,
    dedupeKey: params.dedupeKey,
  });
  return true;
}

function isPlaceholderRelease(r: Doc<"releases">): boolean {
  return r.versionName === "latest" || r.buildNumber === "0";
}

function pickBestMatchingRelease(candidates: Doc<"releases">[]): Doc<"releases"> | null {
  if (candidates.length === 0) return null;
  return (
    [...candidates].sort((a, b) => {
      const aReal = isPlaceholderRelease(a) ? 0 : 1;
      const bReal = isPlaceholderRelease(b) ? 0 : 1;
      if (aReal !== bReal) return bReal - aReal;
      const aActive = a.status === "canceled" ? 0 : 1;
      const bActive = b.status === "canceled" ? 0 : 1;
      if (aActive !== bActive) return bActive - aActive;
      return b._creationTime - a._creationTime;
    })[0] ?? null
  );
}

async function latestReleaseForStore(
  ctx: { db: MutationCtx["db"] },
  appId: string,
  store: Infer<typeof storeKind>,
) {
  const rows = await ctx.db
    .query("releases")
    .withIndex("by_appId_and_store", (q) => q.eq("appId", appId).eq("store", store))
    .order("desc")
    .take(10);
  if (rows.length === 0) return null;
  return rows.find((r) => !isPlaceholderRelease(r) && r.status !== "canceled") ?? rows[0] ?? null;
}

const summaryStoreView = v.object({
  configured: v.boolean(),
  identifier: v.optional(v.string()),
  status: v.optional(releaseStatus),
  versionName: v.optional(v.string()),
  buildNumber: v.optional(v.string()),
  liveVersionName: v.optional(v.string()),
  liveBuildNumber: v.optional(v.string()),
  rolloutPercent: v.optional(v.number()),
  lastComment: v.optional(v.string()),
  updatedAt: v.optional(v.number()),
});

export const getAppSummary = query({
  args: { appId: v.string() },
  returns: v.object({
    apple: summaryStoreView,
    play: summaryStoreView,
    hasReviewInProgress: v.boolean(),
    hasActionNeeded: v.boolean(),
    inboundDomain: v.optional(v.string()),
  }),
  handler: async (ctx, { appId }) => {
    const [configs, appleRows, playRows] = await Promise.all([
      ctx.db.query("appConfigs").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
      ctx.db
        .query("releases")
        .withIndex("by_appId_and_store", (q) => q.eq("appId", appId).eq("store", "apple"))
        .order("desc")
        .take(1),
      ctx.db
        .query("releases")
        .withIndex("by_appId_and_store", (q) => q.eq("appId", appId).eq("store", "play"))
        .order("desc")
        .take(1),
    ]);

    const summarize = (store: "apple" | "play", latest: Doc<"releases"> | undefined) => {
      const cfg = configs.find((c) => c.store === store);
      return {
        configured: Boolean(cfg),
        identifier: cfg?.identifier,
        status: latest?.status,
        versionName: latest?.versionName,
        buildNumber: latest?.buildNumber,
        liveVersionName: cfg?.lastLiveVersionName ?? (latest?.status === "live" ? latest.versionName : undefined),
        liveBuildNumber: cfg?.lastLiveBuildNumber ?? (latest?.status === "live" ? latest.buildNumber : undefined),
        rolloutPercent: latest?.rolloutPercent,
        lastComment: latest?.lastComment,
        updatedAt: latest?.updatedAt ?? cfg?.updatedAt,
      };
    };

    const apple = summarize("apple", appleRows[0]);
    const play = summarize("play", playRows[0]);
    const statuses = [apple.status, play.status].filter((s): s is ReleaseStatus => Boolean(s));
    const hasReviewInProgress = statuses.some(
      (s) => s === "preparing" || s === "submitted" || s === "reviewing" || s === "additional_review",
    );
    const hasActionNeeded = statuses.some(
      (s) => s === "rejected" || s === "additional_review" || s === "approved" || s === "failed",
    );

    return {
      apple,
      play,
      hasReviewInProgress,
      hasActionNeeded,
      inboundDomain: env.RESEND_INBOUND_DOMAIN?.trim() || undefined,
    };
  },
});

export const getAppDetails = query({
  args: { appId: v.string() },
  returns: v.object({
    configs: v.object({
      apple: v.union(storeConfigView, v.null()),
      play: v.union(storeConfigView, v.null()),
    }),
    releases: v.array(releaseView),
    events: v.array(eventView),
    inboxEmails: v.array(inboxEmailView),
    inboundReady: v.boolean(),
    inboundDomain: v.optional(v.string()),
  }),
  handler: async (ctx, { appId }) => {
    const [configs, releases, events, inboxEmails] = await Promise.all([
      ctx.db.query("appConfigs").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
      ctx.db
        .query("releases")
        .withIndex("by_appId_and_updatedAt", (q) => q.eq("appId", appId))
        .order("desc")
        .take(20),
      ctx.db
        .query("releaseEvents")
        .withIndex("by_appId_and_ts", (q) => q.eq("appId", appId))
        .order("desc")
        .take(50),
      ctx.db
        .query("inboxEmails")
        .withIndex("by_appId_and_receivedAt", (q) => q.eq("appId", appId))
        .order("desc")
        .take(15),
    ]);

    const appleCfg = configs.find((c) => c.store === "apple");
    const playCfg = configs.find((c) => c.store === "play");

    return {
      configs: {
        apple: appleCfg ? presentConfig(appleCfg) : null,
        play: playCfg ? presentConfig(playCfg) : null,
      },
      releases: releases.map(presentRelease),
      events: events.map(presentEvent),
      inboxEmails: inboxEmails.map((m) => ({
        id: String(m._id),
        emailId: m.emailId,
        store: m.store,
        from: m.from,
        subject: m.subject,
        snippet: m.snippet,
        bodyText: m.bodyText,
        matchedStatus: m.matchedStatus,
        receivedAt: m.receivedAt,
      })),
      inboundReady: Boolean(env.RESEND_WEBHOOK_SECRET?.trim() && env.RESEND_INBOUND_DOMAIN?.trim()),
      inboundDomain: env.RESEND_INBOUND_DOMAIN?.trim() || undefined,
    };
  },
});

export const getConfigInternal = internalQuery({
  args: { appId: v.string(), store: storeKind },
  returns: v.union(v.any(), v.null()),
  handler: async (ctx, { appId, store }) => {
    return ctx.db
      .query("appConfigs")
      .withIndex("by_appId_and_store", (q) => q.eq("appId", appId).eq("store", store))
      .unique();
  },
});

export const getReleaseInternal = internalQuery({
  args: { releaseId: v.id("releases") },
  returns: v.union(v.any(), v.null()),
  handler: async (ctx, { releaseId }) => ctx.db.get("releases", releaseId),
});

export const upsertConfigInternal = internalMutation({
  args: {
    appId: v.string(),
    userId: v.string(),
    store: storeKind,
    identifier: v.string(),
    externalAppId: v.optional(v.string()),
    storeAppName: v.optional(v.string()),
    autoPublish: v.boolean(),
    rolloutMode,
    appleWebhookId: v.optional(v.string()),
    appleWebhookSecret: v.optional(v.string()),
    appleWebhookUrl: v.optional(v.string()),
    appleWebhookError: v.optional(v.string()),
    playTrackSource: v.optional(v.string()),
    playReportingAvailable: v.optional(v.boolean()),
    playManagedPublishingDetected: v.optional(v.boolean()),
    notificationToken: v.optional(v.string()),
    lastLiveVersionName: v.optional(v.string()),
    lastLiveBuildNumber: v.optional(v.string()),
  },
  returns: storeConfigView,
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("appConfigs")
      .withIndex("by_appId_and_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
      .unique();
    const now = Date.now();
    const token =
      args.notificationToken ??
      existing?.notificationToken ??
      (args.store === "play" ? randomHex(10) : undefined);
    const notificationEmail = buildNotificationEmail(token, existing?.notificationEmail);

    const patch = {
      userId: args.userId,
      identifier: args.identifier,
      externalAppId: args.externalAppId ?? existing?.externalAppId,
      storeAppName: args.storeAppName ?? existing?.storeAppName,
      autoPublish: args.autoPublish,
      rolloutMode: args.rolloutMode,
      appleWebhookId: args.appleWebhookId ?? existing?.appleWebhookId,
      appleWebhookSecret: args.appleWebhookSecret ?? existing?.appleWebhookSecret,
      appleWebhookUrl: args.appleWebhookUrl ?? existing?.appleWebhookUrl,
      appleWebhookError: args.appleWebhookError,
      playTrackSource: args.playTrackSource ?? existing?.playTrackSource ?? "internal",
      playReportingAvailable: args.playReportingAvailable ?? existing?.playReportingAvailable,
      playManagedPublishingDetected:
        args.playManagedPublishingDetected ?? existing?.playManagedPublishingDetected,
      notificationToken: token,
      notificationEmail,
      lastLiveVersionName: args.lastLiveVersionName ?? existing?.lastLiveVersionName,
      lastLiveBuildNumber: args.lastLiveBuildNumber ?? existing?.lastLiveBuildNumber,
      lastSyncedAt: now,
      updatedAt: now,
    };

    if (existing) {
      await ctx.db.patch("appConfigs", existing._id, patch);
      const updated = await ctx.db.get("appConfigs", existing._id);
      if (!updated) throw new ConvexError("Could not read updated config.");
      return presentConfig(updated);
    }

    const id = await ctx.db.insert("appConfigs", {
      appId: args.appId,
      store: args.store,
      ...patch,
    });
    const inserted = await ctx.db.get("appConfigs", id);
    if (!inserted) throw new ConvexError("Could not read inserted config.");
    return presentConfig(inserted);
  },
});

export const createReleaseInternal = internalMutation({
  args: {
    appId: v.string(),
    userId: v.string(),
    store: storeKind,
    identifier: v.string(),
    versionName: v.string(),
    buildNumber: v.string(),
    status: releaseStatus,
    rawStoreStatus: v.optional(v.string()),
    storeVersionId: v.optional(v.string()),
    reviewSubmissionId: v.optional(v.string()),
    phasedReleaseId: v.optional(v.string()),
    autoPublish: v.boolean(),
    rolloutMode,
    rolloutPercent: v.optional(v.number()),
    whatsNew: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    consoleUrl: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    source: eventSource,
    eventTitle: v.string(),
    eventComment: v.optional(v.string()),
  },
  returns: releaseView,
  handler: async (ctx, args) => {
    const now = Date.now();
    const submittedAt = args.status === "submitted" || args.status === "reviewing" ? now : undefined;
    const liveAt = args.status === "live" ? now : undefined;
    const nextCheckAt = computeNextCheckAt(args.store, args.status, now, submittedAt);

    // Promote a webhook-created placeholder row (versionName "latest" / buildNumber "0") before
    // superseding prior releases, in case Apple's webhook arrived before submitRelease persisted.
    if (
      args.storeVersionId &&
      (args.status === "preparing" || args.status === "submitted" || args.status === "reviewing")
    ) {
      const recent = await ctx.db
        .query("releases")
        .withIndex("by_appId_and_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
        .order("desc")
        .take(10);
      const stub = recent.find(
        (r) => r.storeVersionId === args.storeVersionId && isPlaceholderRelease(r),
      );
      if (stub) {
        await ctx.db.patch("releases", stub._id, {
          identifier: args.identifier,
          versionName: args.versionName,
          buildNumber: args.buildNumber,
          status: args.status,
          rawStoreStatus: args.rawStoreStatus ?? stub.rawStoreStatus,
          reviewSubmissionId: args.reviewSubmissionId ?? stub.reviewSubmissionId,
          phasedReleaseId: args.phasedReleaseId ?? stub.phasedReleaseId,
          autoPublish: args.autoPublish,
          rolloutMode: args.rolloutMode,
          rolloutPercent: args.rolloutPercent,
          whatsNew: args.whatsNew,
          reviewNotes: args.reviewNotes,
          lastComment: args.eventComment,
          lastCommentSource: args.eventComment ? args.source : undefined,
          consoleUrl: args.consoleUrl ?? stub.consoleUrl,
          errorMessage: args.errorMessage,
          nextCheckAt,
          submittedAt: stub.submittedAt ?? submittedAt,
          updatedAt: now,
        });
        await appendReleaseEvent(ctx, {
          releaseId: stub._id,
          appId: args.appId,
          store: args.store,
          fromStatus: stub.status,
          toStatus: args.status,
          rawStoreStatus: args.rawStoreStatus,
          source: args.source,
          title: args.eventTitle,
          comment: args.eventComment,
          ts: now,
        });
        const merged = await ctx.db.get("releases", stub._id);
        if (!merged) throw new ConvexError("Failed to read promoted release.");
        return presentRelease(merged);
      }
    }

    // Reuse an existing non-live release row when retrying the same buildNumber so retries
    // (e.g. Google Play ERROR_IF_IN_REVIEW / policy rejection / changesNotSentForReview) keep a
    // single release record with full event history instead of creating duplicate cards.
    if (args.buildNumber !== "0") {
      const recent = await ctx.db
        .query("releases")
        .withIndex("by_appId_and_store", (q) => q.eq("appId", args.appId).eq("store", args.store))
        .order("desc")
        .take(10);
      const retryable = recent.find(
        (r) =>
          r.buildNumber === args.buildNumber &&
          r.status !== "live" &&
          r.status !== "rolling_out",
      );
      if (retryable) {
        await ctx.db.patch("releases", retryable._id, {
          identifier: args.identifier,
          versionName: args.versionName,
          status: args.status,
          rawStoreStatus: args.rawStoreStatus ?? retryable.rawStoreStatus,
          storeVersionId: args.storeVersionId ?? retryable.storeVersionId,
          reviewSubmissionId: args.reviewSubmissionId ?? retryable.reviewSubmissionId,
          phasedReleaseId: args.phasedReleaseId ?? retryable.phasedReleaseId,
          autoPublish: args.autoPublish,
          rolloutMode: args.rolloutMode,
          rolloutPercent: args.rolloutPercent ?? retryable.rolloutPercent,
          whatsNew: args.whatsNew ?? retryable.whatsNew,
          reviewNotes: args.reviewNotes ?? retryable.reviewNotes,
          lastComment: args.eventComment,
          lastCommentSource: args.eventComment ? args.source : undefined,
          consoleUrl: args.consoleUrl ?? retryable.consoleUrl,
          errorMessage: args.errorMessage,
          nextCheckAt,
          submittedAt: submittedAt ?? retryable.submittedAt,
          liveAt: liveAt ?? retryable.liveAt,
          updatedAt: now,
        });
        await appendReleaseEvent(ctx, {
          releaseId: retryable._id,
          appId: args.appId,
          store: args.store,
          fromStatus: retryable.status,
          toStatus: args.status,
          rawStoreStatus: args.rawStoreStatus,
          source: args.source,
          title: args.eventTitle,
          comment: args.eventComment,
          ts: now,
        });
        const merged = await ctx.db.get("releases", retryable._id);
        if (!merged) throw new ConvexError("Failed to read updated release.");
        return presentRelease(merged);
      }
    }

    // Mark any prior active release for this store as canceled/superseded when a brand new release is submitted.
    if (args.status === "submitted" || args.status === "reviewing") {
      const prior = await latestReleaseForStore(ctx, args.appId, args.store);
      if (
        prior &&
        prior.buildNumber !== args.buildNumber &&
        isActiveReviewStatus(prior.status)
      ) {
        await ctx.db.patch("releases", prior._id, {
          status: "canceled",
          nextCheckAt: undefined,
          updatedAt: now,
        });
        await appendReleaseEvent(ctx, {
          releaseId: prior._id,
          appId: args.appId,
          store: args.store,
          fromStatus: prior.status,
          toStatus: "canceled",
          source: "user_action",
          title: `Superseded by v${args.versionName} (${args.buildNumber})`,
        });
      }
    }

    const releaseId = await ctx.db.insert("releases", {
      appId: args.appId,
      userId: args.userId,
      store: args.store,
      identifier: args.identifier,
      versionName: args.versionName,
      buildNumber: args.buildNumber,
      status: args.status,
      rawStoreStatus: args.rawStoreStatus,
      storeVersionId: args.storeVersionId,
      reviewSubmissionId: args.reviewSubmissionId,
      phasedReleaseId: args.phasedReleaseId,
      autoPublish: args.autoPublish,
      rolloutMode: args.rolloutMode,
      rolloutPercent: args.rolloutPercent,
      whatsNew: args.whatsNew,
      reviewNotes: args.reviewNotes,
      lastComment: args.eventComment,
      lastCommentSource: args.eventComment ? args.source : undefined,
      consoleUrl: args.consoleUrl,
      errorMessage: args.errorMessage,
      nextCheckAt,
      submittedAt,
      liveAt,
      updatedAt: now,
    });

    await appendReleaseEvent(ctx, {
      releaseId,
      appId: args.appId,
      store: args.store,
      toStatus: args.status,
      rawStoreStatus: args.rawStoreStatus,
      source: args.source,
      title: args.eventTitle,
      comment: args.eventComment,
      ts: now,
    });

    const created = await ctx.db.get("releases", releaseId);
    if (!created) throw new ConvexError("Failed to read created release.");
    return presentRelease(created);
  },
});

export const applyReleaseUpdateInternal = internalMutation({
  args: {
    releaseId: v.id("releases"),
    status: releaseStatus,
    rawStoreStatus: v.optional(v.string()),
    storeVersionId: v.optional(v.string()),
    reviewSubmissionId: v.optional(v.string()),
    phasedReleaseId: v.optional(v.string()),
    rolloutPercent: v.optional(v.number()),
    rolloutPaused: v.optional(v.boolean()),
    consoleUrl: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    source: eventSource,
    title: v.string(),
    comment: v.optional(v.string()),
    dedupeKey: v.optional(v.string()),
    markManagedPublishing: v.optional(v.boolean()),
  },
  returns: releaseView,
  handler: async (ctx, args) => {
    const existing = await ctx.db.get("releases", args.releaseId);
    if (!existing) throw new ConvexError("Release not found.");

    if (args.dedupeKey) {
      const dup = await ctx.db
        .query("releaseEvents")
        .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", args.dedupeKey))
        .first();
      if (dup) return presentRelease(existing);
    }

    const now = Date.now();
    const changed =
      existing.status !== args.status ||
      (args.rawStoreStatus && existing.rawStoreStatus !== args.rawStoreStatus) ||
      Boolean(args.comment && args.comment !== existing.lastComment) ||
      (args.rolloutPercent !== undefined && existing.rolloutPercent !== args.rolloutPercent) ||
      (args.rolloutPaused !== undefined && existing.rolloutPaused !== args.rolloutPaused);

    const nextCheckAt = computeNextCheckAt(existing.store, args.status, now, existing.submittedAt);

    const clearStaleComment =
      !args.comment &&
      (args.status === "live" || args.status === "rolling_out") &&
      (existing.status === "preparing" ||
        existing.status === "additional_review" ||
        existing.status === "failed" ||
        existing.status === "rejected" ||
        Boolean(existing.errorMessage));

    await ctx.db.patch("releases", existing._id, {
      status: args.status,
      rawStoreStatus: args.rawStoreStatus ?? existing.rawStoreStatus,
      storeVersionId: args.storeVersionId ?? existing.storeVersionId,
      reviewSubmissionId: args.reviewSubmissionId ?? existing.reviewSubmissionId,
      phasedReleaseId: args.phasedReleaseId ?? existing.phasedReleaseId,
      rolloutPercent: args.rolloutPercent ?? existing.rolloutPercent,
      rolloutPaused: args.rolloutPaused ?? existing.rolloutPaused,
      consoleUrl: args.consoleUrl ?? existing.consoleUrl,
      errorMessage: clearStaleComment ? undefined : args.errorMessage,
      lastComment: clearStaleComment ? undefined : (args.comment ?? existing.lastComment),
      lastCommentSource: clearStaleComment
        ? undefined
        : args.comment
          ? args.source
          : existing.lastCommentSource,
      nextCheckAt,
      reviewStartedAt:
        args.status === "reviewing" && !existing.reviewStartedAt ? now : existing.reviewStartedAt,
      approvedAt:
        (args.status === "approved" || args.status === "rolling_out" || args.status === "live") &&
        !existing.approvedAt
          ? now
          : existing.approvedAt,
      liveAt:
        (args.status === "live" || args.status === "rolling_out") && !existing.liveAt
          ? now
          : existing.liveAt,
      updatedAt: now,
    });

    if (changed) {
      await appendReleaseEvent(ctx, {
        releaseId: existing._id,
        appId: existing.appId,
        store: existing.store,
        fromStatus: existing.status,
        toStatus: args.status,
        rawStoreStatus: args.rawStoreStatus,
        source: args.source,
        title: args.title,
        comment: args.comment,
        dedupeKey: args.dedupeKey,
        ts: now,
      });
    }

    // Keep config live version / managed publishing hint fresh.
    const cfg = await ctx.db
      .query("appConfigs")
      .withIndex("by_appId_and_store", (q) =>
        q.eq("appId", existing.appId).eq("store", existing.store),
      )
      .unique();
    if (cfg) {
      const cfgPatch: Partial<Doc<"appConfigs">> = { lastSyncedAt: now, updatedAt: now };
      if (args.status === "live" || args.status === "rolling_out") {
        cfgPatch.lastLiveVersionName = existing.versionName;
        cfgPatch.lastLiveBuildNumber = existing.buildNumber;
      }
      if (args.markManagedPublishing) {
        cfgPatch.playManagedPublishingDetected = true;
      }
      await ctx.db.patch("appConfigs", cfg._id, cfgPatch);
    }

    const updated = await ctx.db.get("releases", existing._id);
    if (!updated) throw new ConvexError("Could not load updated release.");
    return presentRelease(updated);
  },
});

export const verifyAppleKey = action({
  args: { creds: appleCredsValidator },
  returns: v.object({
    ok: v.boolean(),
    apps: v.array(v.object({ id: v.string(), bundleId: v.string(), name: v.string() })),
  }),
  handler: async (_ctx, { creds }) => {
    const apps = await verifyAppleCredentials(creds);
    return { ok: true, apps };
  },
});

export const verifyPlayKey = action({
  args: { serviceAccountJson: v.string(), packageName: v.string() },
  returns: v.object({
    ok: v.boolean(),
    reportingAvailable: v.boolean(),
    testingCount: v.number(),
    productionCount: v.number(),
  }),
  handler: async (_ctx, { serviceAccountJson, packageName }) => {
    const overview = await fetchPlayOverview(serviceAccountJson, packageName);
    return {
      ok: true,
      reportingAvailable: overview.reportingAvailable,
      testingCount: overview.testingBuilds.length,
      productionCount: overview.productionReleases.length,
    };
  },
});

export const configureStore = action({
  args: {
    appId: v.string(),
    userId: v.string(),
    store: storeKind,
    identifier: v.string(),
    autoPublish: v.boolean(),
    rolloutMode,
    playTrackSource: v.optional(v.string()),
    siteOrigin: v.string(),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: storeConfigView,
  handler: async (ctx, args): Promise<Infer<typeof storeConfigView>> => {
    const identifier = args.identifier.trim();
    if (!identifier || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,150}$/.test(identifier)) {
      throw new ConvexError("Enter a valid Bundle ID or Package Name (e.g. com.company.app).");
    }

    const existing = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: args.store,
    });

    if (args.store === "apple") {
      if (!args.appleCreds) throw new ConvexError("Connect your Apple App Store Connect API key first.");
      const appleApp = await lookupAppleAppByBundleId(args.appleCreds, identifier);
      if (!appleApp) {
        throw new ConvexError(
          `App "${identifier}" was not found in App Store Connect. Confirm the Bundle ID matches your existing App Store app.`,
        );
      }
      const webhookUrl = `${args.siteOrigin.replace(/\/+$/, "")}/publishing/webhooks/apple?appId=${encodeURIComponent(args.appId)}`;
      const webhook = await ensureAppleWebhook(
        args.appleCreds,
        appleApp.id,
        webhookUrl,
        existing?.appleWebhookId,
        existing?.appleWebhookSecret,
      );

      // Snapshot current live & in-flight App Store versions so the UI shows real status immediately.
      const versions = await listAppleVersions(args.appleCreds, appleApp.id).catch(() => []);
      const liveVer = versions.find(
        (ver) => ver.rawState === "READY_FOR_DISTRIBUTION" || ver.rawState === "READY_FOR_SALE",
      );

      const saved = await ctx.runMutation(internal.lib.upsertConfigInternal, {
        appId: args.appId,
        userId: args.userId,
        store: "apple",
        identifier,
        externalAppId: appleApp.id,
        storeAppName: appleApp.name,
        autoPublish: args.autoPublish,
        rolloutMode: args.rolloutMode,
        appleWebhookId: webhook.webhookId,
        appleWebhookSecret: webhook.webhookSecret,
        appleWebhookUrl: webhook.webhookUrl,
        appleWebhookError: webhook.warning,
        lastLiveVersionName: liveVer?.versionName,
        lastLiveBuildNumber: liveVer?.buildNumber,
      });

      // Import any currently in-flight App Store version if none tracked yet.
      const activeVer = versions.find((ver) => isActiveReviewStatus(ver.status));
      if (activeVer) {
        await ctx.runMutation(internal.lib.syncExternalAppleVersionInternal, {
          appId: args.appId,
          userId: args.userId,
          identifier,
          storeVersionId: activeVer.id,
          versionName: activeVer.versionName,
          buildNumber: activeVer.buildNumber ?? "0",
          rawStoreStatus: activeVer.rawState,
          status: activeVer.status,
          title: activeVer.title,
          phasedReleaseId: activeVer.phasedReleaseId,
          autoPublish: activeVer.releaseType !== "MANUAL",
          consoleUrl: activeVer.consoleUrl,
          source: "apple_api",
        });
      }

      return saved;
    }

    // Google Play
    if (!args.playServiceAccountJson) {
      throw new ConvexError("Connect your Google Play Service Account first.");
    }
    const overview = await fetchPlayOverview(args.playServiceAccountJson, identifier);
    const liveProd =
      overview.productionReleases.find((r) =>
        overview.servingProductionVersionCodes.includes(r.versionCode),
      ) ?? overview.productionReleases.find((r) => r.status === "completed");

    return ctx.runMutation(internal.lib.upsertConfigInternal, {
      appId: args.appId,
      userId: args.userId,
      store: "play",
      identifier,
      autoPublish: args.autoPublish,
      rolloutMode: args.rolloutMode,
      playTrackSource: args.playTrackSource ?? "internal",
      playReportingAvailable: overview.reportingAvailable,
      lastLiveVersionName: liveProd?.versionName,
      lastLiveBuildNumber: liveProd?.versionCode,
    });
  },
});

export const listBuilds = action({
  args: {
    appId: v.string(),
    store: storeKind,
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: v.object({
    builds: v.array(buildView),
    liveVersionName: v.optional(v.string()),
    liveBuildNumber: v.optional(v.string()),
    reportingAvailable: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    builds: Array<Infer<typeof buildView>>;
    liveVersionName?: string;
    liveBuildNumber?: string;
    reportingAvailable?: boolean;
  }> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: args.store,
    });
    if (!cfg) {
      throw new ConvexError(`Configure ${args.store === "apple" ? "App Store" : "Google Play"} for this app first.`);
    }

    if (args.store === "apple") {
      if (!args.appleCreds || !cfg.externalAppId) {
        throw new ConvexError("Apple App Store Connect credentials or App ID missing.");
      }
      const [builds, versions] = await Promise.all([
        listAppleTestFlightBuilds(args.appleCreds, cfg.externalAppId),
        listAppleVersions(args.appleCreds, cfg.externalAppId).catch(() => []),
      ]);
      const liveVer = versions.find(
        (ver) => ver.rawState === "READY_FOR_DISTRIBUTION" || ver.rawState === "READY_FOR_SALE",
      );
      return {
        builds: builds.map((b) => ({
          id: b.id,
          versionName: b.versionName,
          buildNumber: b.buildNumber,
          track: "testflight",
          state: b.processingState,
          uploadedDate: b.uploadedDate,
          ready: b.processingState === "VALID",
        })),
        liveVersionName: liveVer?.versionName ?? cfg.lastLiveVersionName,
        liveBuildNumber: liveVer?.buildNumber ?? cfg.lastLiveBuildNumber,
      };
    }

    if (!args.playServiceAccountJson) {
      throw new ConvexError("Google Play service account credentials missing.");
    }
    const overview = await fetchPlayOverview(args.playServiceAccountJson, cfg.identifier);
    const liveProd =
      overview.productionReleases.find((r) =>
        overview.servingProductionVersionCodes.includes(r.versionCode),
      ) ?? overview.productionReleases.find((r) => r.status === "completed");

    return {
      builds: overview.testingBuilds.map((b) => ({
        id: `${b.track}:${b.versionCode}`,
        versionName: b.versionName,
        buildNumber: b.versionCode,
        track: b.track,
        state: b.status,
        ready: b.status !== "halted",
      })),
      liveVersionName: liveProd?.versionName ?? cfg.lastLiveVersionName,
      liveBuildNumber: liveProd?.versionCode ?? cfg.lastLiveBuildNumber,
      reportingAvailable: overview.reportingAvailable,
    };
  },
});

export const submitRelease = action({
  args: {
    appId: v.string(),
    userId: v.string(),
    store: storeKind,
    buildId: v.optional(v.string()),
    versionName: v.string(),
    buildNumber: v.string(),
    whatsNew: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    locale: v.optional(v.string()),
    autoPublish: v.optional(v.boolean()),
    rolloutMode: v.optional(rolloutMode),
    replaceInReview: v.optional(v.boolean()),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: releaseView,
  handler: async (ctx, args): Promise<Infer<typeof releaseView>> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: args.store,
    });
    if (!cfg) {
      throw new ConvexError(`Configure ${args.store === "apple" ? "App Store" : "Google Play"} for this app first.`);
    }

    const autoPublish = args.autoPublish ?? cfg.autoPublish;
    const mode = args.rolloutMode ?? cfg.rolloutMode;

    if (args.store === "apple") {
      if (!args.appleCreds || !cfg.externalAppId) {
        throw new ConvexError("Apple App Store Connect credentials or App ID missing.");
      }
      try {
        const res = await submitAppleAppStoreRelease(args.appleCreds, {
          appleAppId: cfg.externalAppId,
          buildId: args.buildId,
          versionName: args.versionName.trim(),
          buildNumber: args.buildNumber.trim(),
          whatsNew: args.whatsNew,
          reviewNotes: args.reviewNotes,
          locale: args.locale,
          autoPublish,
          phasedRelease: mode === "phased",
        });

        return ctx.runMutation(internal.lib.createReleaseInternal, {
          appId: args.appId,
          userId: args.userId,
          store: "apple",
          identifier: cfg.identifier,
          versionName: args.versionName.trim(),
          buildNumber: args.buildNumber.trim(),
          status: "submitted",
          rawStoreStatus: res.rawStoreStatus,
          storeVersionId: res.storeVersionId,
          reviewSubmissionId: res.reviewSubmissionId,
          phasedReleaseId: res.phasedReleaseId,
          autoPublish,
          rolloutMode: mode,
          rolloutPercent: mode === "phased" ? 1 : 100,
          whatsNew: args.whatsNew,
          reviewNotes: args.reviewNotes,
          consoleUrl: res.consoleUrl,
          source: "apple_api",
          eventTitle: autoPublish
            ? "Submitted to App Store (auto-publish after approval)"
            : "Submitted to App Store (manual go-live)",
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : "App Store submission failed.";
        await ctx.runMutation(internal.lib.createReleaseInternal, {
          appId: args.appId,
          userId: args.userId,
          store: "apple",
          identifier: cfg.identifier,
          versionName: args.versionName.trim(),
          buildNumber: args.buildNumber.trim(),
          status: "failed",
          autoPublish,
          rolloutMode: mode,
          whatsNew: args.whatsNew,
          consoleUrl: appleConsoleUrl(cfg.externalAppId),
          errorMessage: message,
          source: "apple_api",
          eventTitle: "App Store submission failed",
          eventComment: message,
        });
        throw new ConvexError(message);
      }
    }

    // Google Play promotion from Testing -> Production
    if (!args.playServiceAccountJson) {
      throw new ConvexError("Google Play service account credentials missing.");
    }
    try {
      const res = await promotePlayBuildToProduction(args.playServiceAccountJson, {
        packageName: cfg.identifier,
        versionCode: args.buildNumber.trim(),
        versionName: args.versionName.trim(),
        locale: args.locale,
        whatsNew: args.whatsNew,
        stagedRolloutFraction: mode === "staged_10" ? 0.1 : undefined,
        replaceInReview: args.replaceInReview,
      });

      return ctx.runMutation(internal.lib.createReleaseInternal, {
        appId: args.appId,
        userId: args.userId,
        store: "play",
        identifier: cfg.identifier,
        versionName: args.versionName.trim(),
        buildNumber: args.buildNumber.trim(),
        status: res.changesNotSentForReview ? "preparing" : "submitted",
        rawStoreStatus: res.changesNotSentForReview
          ? "CHANGES_NOT_SENT_FOR_REVIEW"
          : res.rawStoreStatus,
        autoPublish: true,
        rolloutMode: mode,
        rolloutPercent: res.rolloutPercent,
        whatsNew: args.whatsNew,
        consoleUrl: res.consoleUrl,
        source: "play_api",
        eventTitle: res.changesNotSentForReview
          ? "Committed to Google Play — click Send for review in Play Console"
          : mode === "staged_10"
            ? "Promoted to Google Play Production (10% rollout on approval)"
            : "Promoted to Google Play Production (auto-publish on approval)",
        ...(res.changesNotSentForReview
          ? {
              eventComment: `Google Play required changesNotSentForReview=true (for example, after a policy rejection or when Managed Publishing is enabled). Open Publishing overview in Play Console (${res.consoleUrl}) and click "Send for review" to submit this release.`,
            }
          : {}),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Google Play promotion failed.";
      const isActionNeeded =
        err instanceof PlayApiError && err.reason === "changes_not_sent_for_review";
      await ctx.runMutation(internal.lib.createReleaseInternal, {
        appId: args.appId,
        userId: args.userId,
        store: "play",
        identifier: cfg.identifier,
        versionName: args.versionName.trim(),
        buildNumber: args.buildNumber.trim(),
        status: isActionNeeded ? "additional_review" : "failed",
        autoPublish: true,
        rolloutMode: mode,
        whatsNew: args.whatsNew,
        consoleUrl: playConsoleUrl(cfg.identifier, cfg.externalAppId),
        errorMessage: message,
        source: "play_api",
        eventTitle: isActionNeeded
          ? "Google Play requires action in Play Console before sending for review"
          : "Google Play promotion failed",
        eventComment: message,
      });
      throw new ConvexError(message);
    }
  },
});

export const goLive = action({
  args: {
    appId: v.string(),
    releaseId: v.id("releases"),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: releaseView,
  handler: async (ctx, args): Promise<Infer<typeof releaseView>> => {
    const rel = await ctx.runQuery(internal.lib.getReleaseInternal, { releaseId: args.releaseId });
    if (!rel || rel.appId !== args.appId) throw new ConvexError("Release not found.");

    if (rel.store === "apple") {
      if (!args.appleCreds || !rel.storeVersionId) {
        throw new ConvexError("Missing Apple credentials or App Store version ID.");
      }
      await releaseApprovedAppleVersion(args.appleCreds, rel.storeVersionId);
      return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
        releaseId: args.releaseId,
        status: rel.rolloutMode === "phased" ? "rolling_out" : "approved",
        rawStoreStatus: "PROCESSING_FOR_DISTRIBUTION",
        source: "user_action",
        title: "Triggered App Store release — processing for distribution",
      });
    }

    if (!args.playServiceAccountJson) {
      throw new ConvexError("Missing Google Play credentials.");
    }
    const res = await updatePlayProductionRollout(args.playServiceAccountJson, {
      packageName: rel.identifier,
      versionCode: rel.buildNumber,
      versionName: rel.versionName,
      action: "complete",
    });
    return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
      releaseId: args.releaseId,
      status: res.status,
      rawStoreStatus: res.rawStoreStatus,
      rolloutPercent: 100,
      rolloutPaused: false,
      source: "user_action",
      title: "Completed Google Play rollout to 100%",
    });
  },
});

export const updateRollout = action({
  args: {
    appId: v.string(),
    releaseId: v.id("releases"),
    action: v.union(v.literal("expand"), v.literal("complete"), v.literal("pause"), v.literal("resume")),
    percent: v.optional(v.number()),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: releaseView,
  handler: async (ctx, args): Promise<Infer<typeof releaseView>> => {
    const rel = await ctx.runQuery(internal.lib.getReleaseInternal, { releaseId: args.releaseId });
    if (!rel || rel.appId !== args.appId) throw new ConvexError("Release not found.");

    if (rel.store === "apple") {
      if (!args.appleCreds || !rel.phasedReleaseId) {
        throw new ConvexError("No active Apple phased release found for this version.");
      }
      const targetState =
        args.action === "pause" ? "PAUSED" : args.action === "resume" ? "ACTIVE" : "COMPLETE";
      await updateApplePhasedReleaseState(args.appleCreds, rel.phasedReleaseId, targetState);
      return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
        releaseId: args.releaseId,
        status: targetState === "COMPLETE" ? "live" : "rolling_out",
        rawStoreStatus: `PHASED_${targetState}`,
        rolloutPercent: targetState === "COMPLETE" ? 100 : rel.rolloutPercent,
        rolloutPaused: targetState === "PAUSED",
        source: "user_action",
        title:
          targetState === "COMPLETE"
            ? "Released App Store update to 100% of users"
            : targetState === "PAUSED"
              ? "Paused App Store phased rollout"
              : "Resumed App Store phased rollout",
      });
    }

    if (!args.playServiceAccountJson) throw new ConvexError("Missing Google Play credentials.");
    const playAction = args.action === "pause" ? "halt" : args.action;
    const res = await updatePlayProductionRollout(args.playServiceAccountJson, {
      packageName: rel.identifier,
      versionCode: rel.buildNumber,
      versionName: rel.versionName,
      action: playAction,
      userFraction: args.percent !== undefined ? args.percent / 100 : undefined,
    });
    return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
      releaseId: args.releaseId,
      status: res.status,
      rawStoreStatus: res.rawStoreStatus,
      rolloutPercent: res.rolloutPercent,
      rolloutPaused: res.paused,
      source: "user_action",
      title:
        res.status === "live"
          ? "Expanded Google Play rollout to 100%"
          : res.paused
            ? `Halted Google Play rollout at ${res.rolloutPercent}%`
            : `Updated Google Play rollout to ${res.rolloutPercent}%`,
    });
  },
});

export const cancelRelease = action({
  args: {
    appId: v.string(),
    releaseId: v.id("releases"),
    appleCreds: v.optional(appleCredsValidator),
  },
  returns: releaseView,
  handler: async (ctx, args): Promise<Infer<typeof releaseView>> => {
    const rel = await ctx.runQuery(internal.lib.getReleaseInternal, { releaseId: args.releaseId });
    if (!rel || rel.appId !== args.appId) throw new ConvexError("Release not found.");
    if (rel.store !== "apple") {
      throw new ConvexError("Google Play does not support canceling an in-review release via API; submit a newer build to replace it.");
    }
    if (!args.appleCreds || !rel.reviewSubmissionId) {
      throw new ConvexError("Missing Apple credentials or active reviewSubmission ID.");
    }
    await cancelAppleReviewSubmission(args.appleCreds, rel.reviewSubmissionId);
    return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
      releaseId: args.releaseId,
      status: "canceled",
      rawStoreStatus: "DEVELOPER_REJECTED",
      source: "user_action",
      title: "Canceled App Store review submission",
    });
  },
});

export const reconcileRelease = action({
  args: {
    releaseId: v.id("releases"),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: releaseView,
  handler: async (ctx, args): Promise<Infer<typeof releaseView>> => {
    const rel = await ctx.runQuery(internal.lib.getReleaseInternal, { releaseId: args.releaseId });
    if (!rel) throw new ConvexError("Release not found.");
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: rel.appId,
      store: rel.store,
    });

    if (rel.store === "apple") {
      if (!args.appleCreds || !cfg?.externalAppId || !rel.storeVersionId) {
        return presentRelease(rel);
      }
      const snap = await getAppleVersionSnapshot(args.appleCreds, cfg.externalAppId, rel.storeVersionId);

      // If autoPublish is ON and Apple landed on PENDING_DEVELOPER_RELEASE, release it automatically!
      if (snap.needsManualGoLive && rel.autoPublish) {
        await releaseApprovedAppleVersion(args.appleCreds, rel.storeVersionId).catch(() => {});
        return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
          releaseId: args.releaseId,
          status: "approved",
          rawStoreStatus: "PROCESSING_FOR_DISTRIBUTION",
          reviewSubmissionId: snap.reviewSubmissionId,
          phasedReleaseId: snap.phasedReleaseId,
          consoleUrl: snap.consoleUrl,
          source: "apple_api",
          title: "Approved — auto-triggered App Store release",
        });
      }

      return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
        releaseId: args.releaseId,
        status: snap.status,
        rawStoreStatus: snap.rawState,
        reviewSubmissionId: snap.reviewSubmissionId,
        phasedReleaseId: snap.phasedReleaseId,
        rolloutPaused: snap.phasedReleaseState === "PAUSED",
        rolloutPercent: snap.status === "live" ? 100 : rel.rolloutPercent,
        consoleUrl: snap.consoleUrl,
        source: "apple_api",
        title: snap.title,
      });
    }

    // Google Play reconcile via Play Developer Reporting servingReleases + track state.
    if (!args.playServiceAccountJson) return presentRelease(rel);
    const overview = await fetchPlayOverview(args.playServiceAccountJson, rel.identifier);
    const prodMatch = overview.productionReleases.find((r) => r.versionCode === rel.buildNumber);
    const isServing = overview.servingProductionVersionCodes.includes(rel.buildNumber);

    if (isServing) {
      const isFull = !prodMatch || prodMatch.status === "completed";
      const pct = isFull ? 100 : Math.round((prodMatch?.userFraction ?? 0.1) * 100);
      return ctx.runMutation(internal.lib.applyReleaseUpdateInternal, {
        releaseId: args.releaseId,
        status: isFull ? "live" : "rolling_out",
        rawStoreStatus: isFull ? "PRODUCTION_SERVING" : `PRODUCTION_SERVING_${pct}PCT`,
        rolloutPercent: pct,
        rolloutPaused: prodMatch?.status === "halted",
        consoleUrl: overview.consoleUrl,
        source: "play_reporting",
        title: isFull
          ? "Live on Google Play (verified serving)"
          : `Rolling out on Google Play (${pct}% serving)`,
      });
    }

    // No live signal yet: refresh nextCheckAt without fabricating a state transition!
    return ctx.runMutation(internal.lib.touchReleaseCheckInternal, {
      releaseId: args.releaseId,
      reportingAvailable: overview.reportingAvailable,
    });
  },
});

export const touchReleaseCheckInternal = internalMutation({
  args: { releaseId: v.id("releases"), reportingAvailable: v.optional(v.boolean()) },
  returns: releaseView,
  handler: async (ctx, { releaseId, reportingAvailable }) => {
    const rel = await ctx.db.get("releases", releaseId);
    if (!rel) throw new ConvexError("Release not found.");
    const now = Date.now();
    await ctx.db.patch("releases", releaseId, {
      nextCheckAt: computeNextCheckAt(rel.store, rel.status, now, rel.submittedAt),
      updatedAt: now,
    });
    if (reportingAvailable !== undefined) {
      const cfg = await ctx.db
        .query("appConfigs")
        .withIndex("by_appId_and_store", (q) => q.eq("appId", rel.appId).eq("store", rel.store))
        .unique();
      if (cfg) {
        await ctx.db.patch("appConfigs", cfg._id, {
          playReportingAvailable: reportingAvailable,
          lastSyncedAt: now,
        });
      }
    }
    const updated = await ctx.db.get("releases", releaseId);
    if (!updated) throw new ConvexError("Release not found.");
    return presentRelease(updated);
  },
});

export const addComment = mutation({
  args: {
    appId: v.string(),
    releaseId: v.id("releases"),
    comment: v.string(),
    markStatus: v.optional(v.union(v.literal("rejected"), v.literal("additional_review"))),
  },
  returns: releaseView,
  handler: async (ctx, { appId, releaseId, comment, markStatus }) => {
    const rel = await ctx.db.get("releases", releaseId);
    if (!rel || rel.appId !== appId) throw new ConvexError("Release not found.");
    const trimmed = comment.trim().slice(0, 4000);
    if (!trimmed) throw new ConvexError("Comment cannot be empty.");
    const now = Date.now();
    const nextStatus = markStatus ?? rel.status;
    await ctx.db.patch("releases", releaseId, {
      status: nextStatus,
      lastComment: trimmed,
      lastCommentSource: "user_action",
      nextCheckAt: computeNextCheckAt(rel.store, nextStatus, now, rel.submittedAt),
      updatedAt: now,
    });
    await appendReleaseEvent(ctx, {
      releaseId,
      appId: rel.appId,
      store: rel.store,
      fromStatus: rel.status,
      toStatus: nextStatus,
      source: "user_action",
      title:
        markStatus === "rejected"
          ? "Store rejection note attached"
          : markStatus === "additional_review"
            ? "Store review question attached"
            : "Added store review note",
      comment: trimmed,
      ts: now,
    });
    const updated = await ctx.db.get("releases", releaseId);
    if (!updated) throw new ConvexError("Release not found.");
    return presentRelease(updated);
  },
});

export const listDueReconciliations = query({
  args: { now: v.number(), limit: v.optional(v.number()) },
  returns: v.array(
    v.object({
      releaseId: v.string(),
      appId: v.string(),
      userId: v.string(),
      store: storeKind,
    }),
  ),
  handler: async (ctx, { now, limit = 25 }) => {
    const rows = await ctx.db
      .query("releases")
      .withIndex("by_nextCheckAt", (q) => q.gt("nextCheckAt", 0).lte("nextCheckAt", now))
      .take(Math.min(limit, 50));
    return rows.map((r) => ({
      releaseId: String(r._id),
      appId: r.appId,
      userId: r.userId,
      store: r.store,
    }));
  },
});

export const purgeApp = mutation({
  args: { appId: v.string() },
  returns: v.object({ deletedConfigs: v.number(), deletedReleases: v.number(), deletedEvents: v.number() }),
  handler: async (ctx, { appId }) => {
    const [configs, releases, events, emails] = await Promise.all([
      ctx.db.query("appConfigs").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("releases").withIndex("by_appId_and_updatedAt", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("releaseEvents").withIndex("by_appId_and_ts", (q) => q.eq("appId", appId)).collect(),
      ctx.db.query("inboxEmails").withIndex("by_appId_and_receivedAt", (q) => q.eq("appId", appId)).collect(),
    ]);
    for (const c of configs) await ctx.db.delete("appConfigs", c._id);
    for (const r of releases) await ctx.db.delete("releases", r._id);
    for (const e of events) await ctx.db.delete("releaseEvents", e._id);
    for (const m of emails) await ctx.db.delete("inboxEmails", m._id);
    return {
      deletedConfigs: configs.length,
      deletedReleases: releases.length,
      deletedEvents: events.length,
    };
  },
});

export const syncExternalAppleVersionInternal = internalMutation({
  args: {
    appId: v.string(),
    userId: v.string(),
    identifier: v.string(),
    storeVersionId: v.string(),
    versionName: v.string(),
    buildNumber: v.string(),
    rawStoreStatus: v.string(),
    status: releaseStatus,
    title: v.string(),
    phasedReleaseId: v.optional(v.string()),
    autoPublish: v.boolean(),
    consoleUrl: v.string(),
    source: eventSource,
    dedupeKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("releases")
      .withIndex("by_store_and_storeVersionId", (q) =>
        q.eq("store", "apple").eq("storeVersionId", args.storeVersionId),
      )
      .first();

    const now = Date.now();
    if (existing) {
      if (args.dedupeKey) {
        const dup = await ctx.db
          .query("releaseEvents")
          .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", args.dedupeKey))
          .first();
        if (dup) return null;
      }
      const changed =
        existing.status !== args.status || existing.rawStoreStatus !== args.rawStoreStatus;
      await ctx.db.patch("releases", existing._id, {
        status: args.status,
        rawStoreStatus: args.rawStoreStatus,
        phasedReleaseId: args.phasedReleaseId ?? existing.phasedReleaseId,
        consoleUrl: args.consoleUrl,
        nextCheckAt: computeNextCheckAt("apple", args.status, now, existing.submittedAt),
        reviewStartedAt:
          args.status === "reviewing" && !existing.reviewStartedAt ? now : existing.reviewStartedAt,
        approvedAt:
          (args.status === "approved" || args.status === "live") && !existing.approvedAt
            ? now
            : existing.approvedAt,
        liveAt: args.status === "live" && !existing.liveAt ? now : existing.liveAt,
        updatedAt: now,
      });
      if (changed) {
        await appendReleaseEvent(ctx, {
          releaseId: existing._id,
          appId: existing.appId,
          store: "apple",
          fromStatus: existing.status,
          toStatus: args.status,
          rawStoreStatus: args.rawStoreStatus,
          source: args.source,
          title: args.title,
          dedupeKey: args.dedupeKey,
          ts: now,
        });
      }
      return null;
    }

    const releaseId = await ctx.db.insert("releases", {
      appId: args.appId,
      userId: args.userId,
      store: "apple",
      identifier: args.identifier,
      versionName: args.versionName,
      buildNumber: args.buildNumber,
      status: args.status,
      rawStoreStatus: args.rawStoreStatus,
      storeVersionId: args.storeVersionId,
      phasedReleaseId: args.phasedReleaseId,
      autoPublish: args.autoPublish,
      rolloutMode: args.phasedReleaseId ? "phased" : "full",
      consoleUrl: args.consoleUrl,
      nextCheckAt: computeNextCheckAt("apple", args.status, now, now),
      submittedAt: now,
      updatedAt: now,
    });
    await appendReleaseEvent(ctx, {
      releaseId,
      appId: args.appId,
      store: "apple",
      toStatus: args.status,
      rawStoreStatus: args.rawStoreStatus,
      source: args.source,
      title: args.title,
      dedupeKey: args.dedupeKey,
      ts: now,
    });
    return null;
  },
});

export const resolveAppleWebhookConfig = internalQuery({
  args: { appId: v.optional(v.string()), storeVersionId: v.optional(v.string()) },
  returns: v.union(
    v.object({
      appId: v.string(),
      userId: v.string(),
      identifier: v.string(),
      externalAppId: v.optional(v.string()),
      appleWebhookSecret: v.string(),
    }),
    v.null(),
  ),
  handler: async (ctx, { appId, storeVersionId }) => {
    let resolvedAppId = appId;
    if (!resolvedAppId && storeVersionId) {
      const matches = await ctx.db
        .query("releases")
        .withIndex("by_store_and_storeVersionId", (q) =>
          q.eq("store", "apple").eq("storeVersionId", storeVersionId),
        )
        .collect();
      resolvedAppId = pickBestMatchingRelease(matches)?.appId;
    }
    if (!resolvedAppId) return null;
    const cfg = await ctx.db
      .query("appConfigs")
      .withIndex("by_appId_and_store", (q) => q.eq("appId", resolvedAppId).eq("store", "apple"))
      .unique();
    if (!cfg?.appleWebhookSecret) return null;
    return {
      appId: cfg.appId,
      userId: cfg.userId,
      identifier: cfg.identifier,
      externalAppId: cfg.externalAppId,
      appleWebhookSecret: cfg.appleWebhookSecret,
    };
  },
});

export const handleAppleWebhookEvent = internalMutation({
  args: {
    appId: v.string(),
    userId: v.string(),
    identifier: v.string(),
    externalAppId: v.optional(v.string()),
    eventId: v.string(),
    eventType: v.string(),
    storeVersionId: v.optional(v.string()),
    newValue: v.optional(v.string()),
    oldValue: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if (args.eventType === "appStoreVersionAppVersionStateUpdated" && args.newValue) {
      const mapped = mapAppleVersionState(args.newValue);
      const now = Date.now();
      const versionMatches = args.storeVersionId
        ? await ctx.db
            .query("releases")
            .withIndex("by_store_and_storeVersionId", (q) =>
              q.eq("store", "apple").eq("storeVersionId", args.storeVersionId),
            )
            .collect()
        : [];
      let release = pickBestMatchingRelease(
        versionMatches.filter((r) => r.appId === args.appId),
      );
      if (!release) {
        release = await latestReleaseForStore(ctx, args.appId, "apple");
      }

      const dedupeKey = `apple:${args.eventId}`;
      if (release) {
        const dup = await ctx.db
          .query("releaseEvents")
          .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", dedupeKey))
          .first();
        if (dup) return null;

        await ctx.db.patch("releases", release._id, {
          status: mapped.status,
          rawStoreStatus: args.newValue,
          storeVersionId: args.storeVersionId ?? release.storeVersionId,
          consoleUrl: appleConsoleUrl(args.externalAppId, args.storeVersionId ?? release.storeVersionId),
          nextCheckAt: computeNextCheckAt("apple", mapped.status, now, release.submittedAt),
          reviewStartedAt:
            mapped.status === "reviewing" && !release.reviewStartedAt ? now : release.reviewStartedAt,
          approvedAt:
            (mapped.status === "approved" || mapped.status === "live") && !release.approvedAt
              ? now
              : release.approvedAt,
          liveAt: mapped.status === "live" && !release.liveAt ? now : release.liveAt,
          updatedAt: now,
        });
        await appendReleaseEvent(ctx, {
          releaseId: release._id,
          appId: args.appId,
          store: "apple",
          fromStatus: release.status,
          toStatus: mapped.status,
          rawStoreStatus: args.newValue,
          source: "apple_webhook",
          title: mapped.title,
          dedupeKey,
          ts: now,
        });

        const cfg = await ctx.db
          .query("appConfigs")
          .withIndex("by_appId_and_store", (q) => q.eq("appId", args.appId).eq("store", "apple"))
          .unique();
        if (cfg && mapped.status === "live" && !isPlaceholderRelease(release)) {
          await ctx.db.patch("appConfigs", cfg._id, {
            lastLiveVersionName: release.versionName,
            lastLiveBuildNumber: release.buildNumber,
            lastSyncedAt: now,
            updatedAt: now,
          });
        }
        return null;
      }

      // External submission observed via webhook — track it automatically!
      const releaseId = await ctx.db.insert("releases", {
        appId: args.appId,
        userId: args.userId,
        store: "apple",
        identifier: args.identifier,
        versionName: "latest",
        buildNumber: "0",
        status: mapped.status,
        rawStoreStatus: args.newValue,
        storeVersionId: args.storeVersionId,
        autoPublish: true,
        rolloutMode: "full",
        consoleUrl: appleConsoleUrl(args.externalAppId, args.storeVersionId),
        nextCheckAt: computeNextCheckAt("apple", mapped.status, now, now),
        submittedAt: now,
        updatedAt: now,
      });
      await appendReleaseEvent(ctx, {
        releaseId,
        appId: args.appId,
        store: "apple",
        toStatus: mapped.status,
        rawStoreStatus: args.newValue,
        source: "apple_webhook",
        title: mapped.title,
        dedupeKey,
        ts: now,
      });
      return null;
    }

    if (args.eventType === "betaFeedbackCrashSubmissionCreated") {
      const latest = await latestReleaseForStore(ctx, args.appId, "apple");
      if (latest) {
        await appendReleaseEvent(ctx, {
          releaseId: latest._id,
          appId: args.appId,
          store: "apple",
          fromStatus: latest.status,
          toStatus: latest.status,
          source: "apple_webhook",
          title: "TestFlight tester submitted a crash report",
          dedupeKey: `apple:${args.eventId}`,
        });
      }
    }
    return null;
  },
});

export const processInboundEmail = internalAction({
  args: {
    emailId: v.string(),
    from: v.string(),
    to: v.array(v.string()),
    subject: v.string(),
    fallbackText: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    let from = args.from;
    let to = args.to;
    let subject = args.subject;
    let bodyText = args.fallbackText ?? "";

    const apiKey = env.RESEND_API_KEY?.trim();
    if (apiKey && !bodyText) {
      const full = await fetchResendReceivedEmail(apiKey, args.emailId).catch(() => null);
      if (full) {
        from = full.from ?? from;
        to = full.to ?? to;
        subject = full.subject ?? subject;
        bodyText = extractTextBody(full.text, full.html);
      }
    }

    const parsed = parseStoreNotificationEmail({ from, subject, bodyText });
    const token = extractNotificationToken(to);

    await ctx.runMutation(internal.lib.recordInboundEmailInternal, {
      emailId: args.emailId,
      from,
      to,
      subject,
      snippet: (bodyText || subject).slice(0, MAX_EMAIL_COMMENT_CHARS),
      bodyText: bodyText ? bodyText.slice(0, MAX_EMAIL_BODY_CHARS) : undefined,
      token: token ?? undefined,
      packageHint: parsed.packageHint,
      store: parsed.store,
      matchedStatus: parsed.matchedStatus,
      title: parsed.title,
      comment: parsed.comment,
      isManagedPublishingReady: parsed.isManagedPublishingReady,
      isVerificationOrTest: parsed.isVerificationOrTest,
    });
    return null;
  },
});

export const recordInboundEmailInternal = internalMutation({
  args: {
    emailId: v.string(),
    from: v.string(),
    to: v.array(v.string()),
    subject: v.string(),
    snippet: v.string(),
    bodyText: v.optional(v.string()),
    token: v.optional(v.string()),
    packageHint: v.optional(v.string()),
    store: v.optional(storeKind),
    matchedStatus: v.optional(releaseStatus),
    title: v.string(),
    comment: v.optional(v.string()),
    isManagedPublishingReady: v.optional(v.boolean()),
    isVerificationOrTest: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const dup = await ctx.db
      .query("inboxEmails")
      .withIndex("by_emailId", (q) => q.eq("emailId", args.emailId))
      .first();
    if (dup) return null;

    let config: Doc<"appConfigs"> | null = null;
    if (args.token) {
      config = await ctx.db
        .query("appConfigs")
        .withIndex("by_notificationToken", (q) => q.eq("notificationToken", args.token))
        .first();
    }
    if (!config && args.packageHint) {
      config = await ctx.db
        .query("appConfigs")
        .withIndex("by_store_and_identifier", (q) =>
          q.eq("store", args.store ?? "play").eq("identifier", args.packageHint!),
        )
        .first();
    }

    const now = Date.now();
    await ctx.db.insert("inboxEmails", {
      appId: config?.appId,
      store: config?.store ?? args.store,
      emailId: args.emailId,
      from: args.from,
      to: args.to,
      subject: args.subject,
      snippet: args.snippet,
      ...(args.bodyText !== undefined ? { bodyText: args.bodyText } : {}),
      matchedStatus: args.matchedStatus,
      matchedReason: args.title,
      receivedAt: now,
    });

    if (!config) return null;

    await ctx.db.patch("appConfigs", config._id, {
      lastEmailReceivedAt: now,
      ...(args.isManagedPublishingReady ? { playManagedPublishingDetected: true } : {}),
      updatedAt: now,
    });

    if (!args.matchedStatus) return null;

    const latest = await latestReleaseForStore(ctx, config.appId, config.store);
    const dedupeKey = `resend:${args.emailId}`;
    if (latest) {
      await ctx.db.patch("releases", latest._id, {
        status: args.matchedStatus,
        rawStoreStatus: `EMAIL_${args.matchedStatus.toUpperCase()}`,
        lastComment: args.comment ?? args.snippet,
        lastCommentSource: "resend_email",
        nextCheckAt: computeNextCheckAt(config.store, args.matchedStatus, now, latest.submittedAt),
        approvedAt:
          (args.matchedStatus === "approved" || args.matchedStatus === "live") && !latest.approvedAt
            ? now
            : latest.approvedAt,
        liveAt: args.matchedStatus === "live" && !latest.liveAt ? now : latest.liveAt,
        updatedAt: now,
      });
      await appendReleaseEvent(ctx, {
        releaseId: latest._id,
        appId: config.appId,
        store: config.store,
        fromStatus: latest.status,
        toStatus: args.matchedStatus,
        rawStoreStatus: `EMAIL_${args.matchedStatus.toUpperCase()}`,
        source: "resend_email",
        title: args.title,
        comment: args.comment ?? args.snippet,
        dedupeKey,
        ts: now,
      });
      if (args.matchedStatus === "live") {
        await ctx.db.patch("appConfigs", config._id, {
          lastLiveVersionName: latest.versionName,
          lastLiveBuildNumber: latest.buildNumber,
          lastSyncedAt: now,
          updatedAt: now,
        });
      }
    }
    return null;
  },
});

export const getInboxEmailInternal = internalQuery({
  args: { appId: v.string(), emailId: v.string() },
  returns: v.union(inboxEmailView, v.null()),
  handler: async (ctx, { appId, emailId }) => {
    const byDocId = ctx.db.normalizeId("inboxEmails", emailId);
    let doc = byDocId ? await ctx.db.get("inboxEmails", byDocId) : null;
    if (!doc) {
      doc = await ctx.db
        .query("inboxEmails")
        .withIndex("by_emailId", (q) => q.eq("emailId", emailId))
        .first();
    }
    if (!doc || doc.appId !== appId) return null;
    return {
      id: String(doc._id),
      emailId: doc.emailId,
      store: doc.store,
      from: doc.from,
      subject: doc.subject,
      snippet: doc.snippet,
      bodyText: doc.bodyText,
      matchedStatus: doc.matchedStatus,
      receivedAt: doc.receivedAt,
    };
  },
});

export const hydrateInboxEmailInternal = internalMutation({
  args: {
    inboxId: v.id("inboxEmails"),
    appId: v.string(),
    bodyText: v.string(),
    snippet: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, { inboxId, appId, bodyText, snippet }) => {
    const doc = await ctx.db.get("inboxEmails", inboxId);
    if (!doc || doc.appId !== appId) return null;
    const oldSnippet = doc.snippet;
    await ctx.db.patch("inboxEmails", inboxId, { bodyText, snippet });

    // Upgrade any matching release event or release lastComment that was stored from the old truncated snippet.
    const dedupeKey = `resend:${doc.emailId}`;
    const events = await ctx.db
      .query("releaseEvents")
      .withIndex("by_dedupeKey", (q) => q.eq("dedupeKey", dedupeKey))
      .collect();
    for (const ev of events) {
      if (ev.appId === appId && ev.source === "resend_email" && (!ev.comment || ev.comment === oldSnippet)) {
        await ctx.db.patch("releaseEvents", ev._id, { comment: snippet });
        const release = await ctx.db.get("releases", ev.releaseId);
        if (
          release &&
          release.appId === appId &&
          release.lastCommentSource === "resend_email" &&
          (!release.lastComment || release.lastComment === oldSnippet)
        ) {
          await ctx.db.patch("releases", release._id, { lastComment: snippet });
        }
      }
    }
    return null;
  },
});

export const getInboxEmail = action({
  args: { appId: v.string(), emailId: v.string() },
  returns: v.object({
    id: v.string(),
    emailId: v.optional(v.string()),
    store: v.optional(storeKind),
    from: v.string(),
    subject: v.string(),
    snippet: v.string(),
    bodyText: v.optional(v.string()),
    matchedStatus: v.optional(releaseStatus),
    receivedAt: v.number(),
    fetchedFromResend: v.boolean(),
    fetchError: v.optional(v.string()),
  }),
  handler: async (
    ctx,
    { appId, emailId },
  ): Promise<{
    id: string;
    emailId?: string;
    store?: "apple" | "play";
    from: string;
    subject: string;
    snippet: string;
    bodyText?: string;
    matchedStatus?: Infer<typeof releaseStatus>;
    receivedAt: number;
    fetchedFromResend: boolean;
    fetchError?: string;
  }> => {
    const doc: Infer<typeof inboxEmailView> | null = await ctx.runQuery(
      internal.lib.getInboxEmailInternal,
      { appId, emailId },
    );
    if (!doc) {
      throw new ConvexError("Store email not found.");
    }
    if (doc.bodyText && doc.bodyText.length >= doc.snippet.length) {
      return { ...doc, fetchedFromResend: false };
    }
    const apiKey = env.RESEND_API_KEY?.trim();
    if (!apiKey || !doc.emailId) {
      return {
        ...doc,
        fetchedFromResend: false,
        fetchError: apiKey ? "Missing Resend email identifier." : "RESEND_API_KEY is not configured.",
      };
    }
    let full: Awaited<ReturnType<typeof fetchResendReceivedEmail>>;
    try {
      full = await fetchResendReceivedEmail(apiKey, doc.emailId);
    } catch (err) {
      return {
        ...doc,
        fetchedFromResend: false,
        fetchError: err instanceof Error ? err.message : "Failed fetching full email from Resend.",
      };
    }
    if (!full) {
      return {
        ...doc,
        fetchedFromResend: false,
        fetchError: "Could not load full email body from Resend.",
      };
    }
    const bodyText = extractTextBody(full.text, full.html).slice(0, MAX_EMAIL_BODY_CHARS);
    if (!bodyText) {
      return {
        ...doc,
        fetchedFromResend: false,
        fetchError: "Resend returned an empty email body.",
      };
    }
    const snippet = bodyText.slice(0, MAX_EMAIL_COMMENT_CHARS);
    await ctx.runMutation(internal.lib.hydrateInboxEmailInternal, {
      inboxId: doc.id as Id<"inboxEmails">,
      appId,
      bodyText,
      snippet,
    });
    return {
      ...doc,
      snippet,
      bodyText,
      fetchedFromResend: true,
    };
  },
});

const mediaKind = v.union(v.literal("screenshot"), v.literal("preview"));

export const inspectListing = action({
  args: {
    appId: v.string(),
    store: storeKind,
    locale: v.optional(v.string()),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, args): Promise<Record<string, unknown>> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: args.store,
    });
    if (!cfg) {
      throw new ConvexError(`Configure ${args.store === "apple" ? "App Store" : "Google Play"} for this app first.`);
    }
    const locale = args.locale?.trim() || "en-US";
    if (args.store === "apple") {
      if (!args.appleCreds || !cfg.externalAppId) {
        throw new ConvexError("Apple App Store Connect credentials or App ID missing.");
      }
      return inspectAppleListing(args.appleCreds, cfg.externalAppId, locale);
    }
    if (!args.playServiceAccountJson) {
      throw new ConvexError("Google Play service account credentials missing.");
    }
    return inspectPlayStoreListing(args.playServiceAccountJson, cfg.identifier, locale);
  },
});

export const updateListing = action({
  args: {
    appId: v.string(),
    store: storeKind,
    locale: v.optional(v.string()),
    versionName: v.optional(v.string()),
    title: v.optional(v.string()),
    subtitle: v.optional(v.string()),
    promotionalText: v.optional(v.string()),
    shortDescription: v.optional(v.string()),
    description: v.optional(v.string()),
    keywords: v.optional(v.string()),
    whatsNew: v.optional(v.string()),
    supportUrl: v.optional(v.string()),
    marketingUrl: v.optional(v.string()),
    privacyPolicyUrl: v.optional(v.string()),
    videoUrl: v.optional(v.string()),
    defaultLanguage: v.optional(v.string()),
    track: v.optional(v.string()),
    versionCode: v.optional(v.string()),
    primaryCategory: v.optional(v.string()),
    secondaryCategory: v.optional(v.string()),
    copyright: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    demoAccountName: v.optional(v.string()),
    demoAccountPassword: v.optional(v.string()),
    demoAccountRequired: v.optional(v.boolean()),
    contactFirstName: v.optional(v.string()),
    contactLastName: v.optional(v.string()),
    contactEmail: v.optional(v.string()),
    contactPhone: v.optional(v.string()),
    contactWebsite: v.optional(v.string()),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: v.object({
    store: storeKind,
    locale: v.string(),
    updatedFields: v.array(v.string()),
    storeVersionId: v.optional(v.string()),
    versionName: v.optional(v.string()),
    consoleUrl: v.string(),
    changesNotSentForReview: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    store: "apple" | "play";
    locale: string;
    updatedFields: string[];
    storeVersionId?: string;
    versionName?: string;
    consoleUrl: string;
    changesNotSentForReview?: boolean;
  }> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: args.store,
    });
    if (!cfg) {
      throw new ConvexError(`Configure ${args.store === "apple" ? "App Store" : "Google Play"} for this app first.`);
    }
    try {
      if (args.store === "apple") {
        if (!args.appleCreds || !cfg.externalAppId) {
          throw new ConvexError("Apple App Store Connect credentials or App ID missing.");
        }
        const res = await updateAppleAppListing(args.appleCreds, {
          appleAppId: cfg.externalAppId,
          locale: args.locale,
          versionName: args.versionName,
          name: args.title,
          subtitle: args.subtitle,
          privacyPolicyUrl: args.privacyPolicyUrl,
          primaryCategory: args.primaryCategory,
          secondaryCategory: args.secondaryCategory,
          description: args.description,
          keywords: args.keywords,
          promotionalText: args.promotionalText,
          whatsNew: args.whatsNew,
          supportUrl: args.supportUrl,
          marketingUrl: args.marketingUrl,
          copyright: args.copyright,
          reviewNotes: args.reviewNotes,
          demoAccountName: args.demoAccountName,
          demoAccountPassword: args.demoAccountPassword,
          demoAccountRequired: args.demoAccountRequired,
          contactFirstName: args.contactFirstName,
          contactLastName: args.contactLastName,
          contactEmail: args.contactEmail,
          contactPhone: args.contactPhone,
        });
        return { store: "apple" as const, ...res };
      }
      if (!args.playServiceAccountJson) {
        throw new ConvexError("Google Play service account credentials missing.");
      }
      const res = await updatePlayStoreListing(args.playServiceAccountJson, {
        packageName: cfg.identifier,
        locale: args.locale,
        title: args.title,
        shortDescription: args.shortDescription,
        fullDescription: args.description,
        video: args.videoUrl,
        defaultLanguage: args.defaultLanguage,
        contactEmail: args.contactEmail,
        contactPhone: args.contactPhone,
        contactWebsite: args.contactWebsite ?? args.marketingUrl ?? args.supportUrl,
        track: args.track,
        versionCode: args.versionCode,
        releaseNotes: args.whatsNew,
      });
      return { store: "play" as const, ...res };
    } catch (err) {
      throw toConvexError(err, "Failed to update store listing.");
    }
  },
});

export const deleteMediaAsset = action({
  args: {
    appId: v.string(),
    store: storeKind,
    kind: v.optional(mediaKind),
    assetId: v.optional(v.string()),
    imageType: v.optional(v.string()),
    locale: v.optional(v.string()),
    appleCreds: v.optional(appleCredsValidator),
    playServiceAccountJson: v.optional(v.string()),
  },
  returns: v.object({
    store: storeKind,
    deleted: v.boolean(),
    assetId: v.optional(v.string()),
    imageType: v.optional(v.string()),
    clearedAll: v.optional(v.boolean()),
    changesNotSentForReview: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    store: "apple" | "play";
    deleted: boolean;
    assetId?: string;
    imageType?: string;
    clearedAll?: boolean;
    changesNotSentForReview?: boolean;
  }> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: args.store,
    });
    if (!cfg) {
      throw new ConvexError(`Configure ${args.store === "apple" ? "App Store" : "Google Play"} for this app first.`);
    }
    try {
      if (args.store === "apple") {
        if (!args.appleCreds) throw new ConvexError("Apple App Store Connect credentials missing.");
        if (!args.assetId?.trim()) throw new ConvexError("Missing assetId to delete.");
        await deleteAppleMediaAsset(args.appleCreds, args.kind ?? "screenshot", args.assetId.trim());
        return { store: "apple", deleted: true, assetId: args.assetId.trim() };
      }
      if (!args.playServiceAccountJson) throw new ConvexError("Google Play service account credentials missing.");
      if (!args.imageType?.trim()) throw new ConvexError("Missing imageType to delete.");
      const res = await deletePlayStoreImage(args.playServiceAccountJson, {
        packageName: cfg.identifier,
        locale: args.locale,
        imageType: args.imageType.trim(),
        imageId: args.assetId,
      });
      return {
        store: "play",
        deleted: true,
        ...(res.deletedId ? { assetId: res.deletedId } : {}),
        imageType: res.imageType,
        clearedAll: res.clearedAll,
        ...(res.changesNotSentForReview !== undefined
          ? { changesNotSentForReview: res.changesNotSentForReview }
          : {}),
      };
    } catch (err) {
      throw toConvexError(err, "Failed to delete store media asset.");
    }
  },
});

export const prepareAppleMedia = action({
  args: {
    appId: v.string(),
    locale: v.string(),
    versionName: v.optional(v.string()),
    kind: mediaKind,
    mediaType: v.string(),
    replace: v.boolean(),
    appleCreds: appleCredsValidator,
  },
  returns: v.object({
    storeVersionId: v.string(),
    versionName: v.string(),
    localizationId: v.string(),
    setId: v.string(),
    deletedCount: v.number(),
    consoleUrl: v.string(),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    storeVersionId: string;
    versionName: string;
    localizationId: string;
    setId: string;
    deletedCount: number;
    consoleUrl: string;
  }> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: "apple",
    });
    if (!cfg?.externalAppId) {
      throw new ConvexError("Configure App Store publishing for this app first.");
    }
    return prepareAppleMediaSet(args.appleCreds, {
      appleAppId: cfg.externalAppId,
      locale: args.locale,
      versionName: args.versionName,
      kind: args.kind,
      mediaType: args.mediaType,
      replace: args.replace,
    });
  },
});

export const reserveAppleMediaAsset = action({
  args: {
    kind: mediaKind,
    setId: v.string(),
    fileName: v.string(),
    fileSize: v.number(),
    previewFrameTimeCode: v.optional(v.string()),
    appleCreds: appleCredsValidator,
  },
  returns: v.object({
    id: v.string(),
    uploadOperations: v.array(
      v.object({
        method: v.optional(v.string()),
        url: v.string(),
        offset: v.number(),
        length: v.number(),
        requestHeaders: v.optional(
          v.array(v.object({ name: v.string(), value: v.string() })),
        ),
      }),
    ),
  }),
  handler: async (_ctx, args) => {
    return reserveAppleMediaAssetOnly(args.appleCreds, {
      kind: args.kind,
      setId: args.setId,
      fileName: args.fileName,
      fileSize: args.fileSize,
      previewFrameTimeCode: args.previewFrameTimeCode,
    });
  },
});

export const commitAppleMediaAsset = action({
  args: {
    kind: mediaKind,
    assetId: v.string(),
    fileName: v.string(),
    md5Hex: v.string(),
    previewFrameTimeCode: v.optional(v.string()),
    appleCreds: appleCredsValidator,
  },
  returns: v.object({
    id: v.string(),
    fileName: v.string(),
    state: v.string(),
    errors: v.optional(v.array(v.string())),
  }),
  handler: async (_ctx, args) => {
    return commitAppleMediaAssetOnly(args.appleCreds, {
      kind: args.kind,
      assetId: args.assetId,
      fileName: args.fileName,
      md5Hex: args.md5Hex,
      previewFrameTimeCode: args.previewFrameTimeCode,
    });
  },
});

export const uploadPlayImages = action({
  args: {
    appId: v.string(),
    locale: v.optional(v.string()),
    imageType: v.string(),
    replace: v.boolean(),
    assets: v.array(
      v.object({
        storageUrl: v.string(),
        fileName: v.string(),
        contentType: v.string(),
      }),
    ),
    playServiceAccountJson: v.string(),
  },
  returns: v.object({
    locale: v.string(),
    imageType: v.string(),
    uploadedCount: v.number(),
    deletedPrevious: v.boolean(),
    assets: v.array(
      v.object({
        id: v.string(),
        fileName: v.string(),
        sha256: v.optional(v.string()),
      }),
    ),
    consoleUrl: v.string(),
    changesNotSentForReview: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    args,
  ): Promise<{
    locale: string;
    imageType: string;
    uploadedCount: number;
    deletedPrevious: boolean;
    assets: Array<{ id: string; fileName: string; sha256?: string }>;
    consoleUrl: string;
    changesNotSentForReview?: boolean;
  }> => {
    const cfg = await ctx.runQuery(internal.lib.getConfigInternal, {
      appId: args.appId,
      store: "play",
    });
    if (!cfg) {
      throw new ConvexError("Configure Google Play publishing for this app first.");
    }
    try {
      return await uploadPlayStoreImages(args.playServiceAccountJson, {
        packageName: cfg.identifier,
        locale: args.locale,
        imageType: args.imageType,
        replace: args.replace,
        assets: args.assets,
      });
    } catch (err) {
      throw toConvexError(err, "Failed to upload Google Play images.");
    }
  },
});

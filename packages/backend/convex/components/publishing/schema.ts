import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

const opt = v.optional(v.string());

export const publishingEnv = {
  RESEND_API_KEY: opt,
  RESEND_WEBHOOK_SECRET: opt,
  RESEND_INBOUND_DOMAIN: opt,
};

export const storeKind = v.union(v.literal("apple"), v.literal("play"));

export const releaseStatus = v.union(
  v.literal("preparing"),
  v.literal("submitted"),
  v.literal("reviewing"),
  v.literal("additional_review"),
  v.literal("approved"),
  v.literal("rolling_out"),
  v.literal("live"),
  v.literal("rejected"),
  v.literal("canceled"),
  v.literal("failed"),
);

export const rolloutMode = v.union(
  v.literal("full"),
  v.literal("phased"),
  v.literal("staged_10"),
);

export const eventSource = v.union(
  v.literal("apple_webhook"),
  v.literal("apple_api"),
  v.literal("play_api"),
  v.literal("play_reporting"),
  v.literal("resend_email"),
  v.literal("user_action"),
);

export default defineSchema({
  appConfigs: defineTable({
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
    notificationEmail: v.optional(v.string()),
    lastEmailReceivedAt: v.optional(v.number()),
    lastLiveVersionName: v.optional(v.string()),
    lastLiveBuildNumber: v.optional(v.string()),
    lastSyncedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_appId_and_store", ["appId", "store"])
    .index("by_store_and_externalAppId", ["store", "externalAppId"])
    .index("by_store_and_identifier", ["store", "identifier"])
    .index("by_notificationToken", ["notificationToken"]),

  releases: defineTable({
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
    rolloutPaused: v.optional(v.boolean()),
    whatsNew: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    lastComment: v.optional(v.string()),
    lastCommentSource: v.optional(eventSource),
    consoleUrl: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    nextCheckAt: v.optional(v.number()),
    submittedAt: v.optional(v.number()),
    reviewStartedAt: v.optional(v.number()),
    approvedAt: v.optional(v.number()),
    liveAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_appId_and_store", ["appId", "store"])
    .index("by_appId_and_updatedAt", ["appId", "updatedAt"])
    .index("by_store_and_storeVersionId", ["store", "storeVersionId"])
    .index("by_nextCheckAt", ["nextCheckAt"]),

  releaseEvents: defineTable({
    releaseId: v.id("releases"),
    appId: v.string(),
    store: storeKind,
    ts: v.number(),
    fromStatus: v.optional(releaseStatus),
    toStatus: releaseStatus,
    rawStoreStatus: v.optional(v.string()),
    source: eventSource,
    title: v.string(),
    comment: v.optional(v.string()),
    dedupeKey: v.optional(v.string()),
  })
    .index("by_releaseId_and_ts", ["releaseId", "ts"])
    .index("by_appId_and_ts", ["appId", "ts"])
    .index("by_dedupeKey", ["dedupeKey"]),

  inboxEmails: defineTable({
    appId: v.optional(v.string()),
    store: v.optional(storeKind),
    emailId: v.string(),
    from: v.string(),
    to: v.array(v.string()),
    subject: v.string(),
    snippet: v.string(),
    bodyText: v.optional(v.string()),
    matchedStatus: v.optional(releaseStatus),
    matchedReason: v.optional(v.string()),
    receivedAt: v.number(),
  })
    .index("by_emailId", ["emailId"])
    .index("by_appId_and_receivedAt", ["appId", "receivedAt"]),
});

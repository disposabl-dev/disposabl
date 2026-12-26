import { getAuthUserId } from "@convex-dev/auth/server";
import { requireUserId } from "@disposabl/kit/server/lib/auth.js";
import { ConvexError, v, type Infer } from "convex/values";
import { components, internal } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import { action, env, internalAction, internalMutation, internalQuery, mutation, query, type ActionCtx } from "../_generated/server";
import { getOwnedApp } from "../v2/apps/access";
import { readAccount, resolveStorePublishingCredentials } from "../v2/lib/account";
import { platform } from "../functions";
import { ensure } from "../v2/lib/core";
import {
  eventSource,
  releaseStatus,
  rolloutMode,
  storeKind,
} from "../components/publishing/schema";

const summaryStoreValidator = v.object({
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

const storeConfigValidator = v.object({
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

const releaseValidator = v.object({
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

const eventValidator = v.object({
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

const inboxEmailValidator = v.object({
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

const inboxEmailDetailValidator = v.object({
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
});

const syncAllResultValidator = v.object({
  synced: v.array(releaseValidator),
  errors: v.array(
    v.object({
      releaseId: v.string(),
      store: storeKind,
      error: v.string(),
    }),
  ),
});

const buildValidator = v.object({
  id: v.string(),
  versionName: v.string(),
  buildNumber: v.string(),
  track: v.string(),
  state: v.string(),
  uploadedDate: v.optional(v.string()),
  ready: v.boolean(),
});

const summaryResult = v.union(
  v.object({
    apple: summaryStoreValidator,
    play: summaryStoreValidator,
    hasReviewInProgress: v.boolean(),
    hasActionNeeded: v.boolean(),
    inboundDomain: v.optional(v.string()),
    connections: v.object({
      apple: v.boolean(),
      play: v.boolean(),
    }),
  }),
  v.null(),
);

const detailsResult = v.union(
  v.object({
    configs: v.object({
      apple: v.union(storeConfigValidator, v.null()),
      play: v.union(storeConfigValidator, v.null()),
    }),
    releases: v.array(releaseValidator),
    events: v.array(eventValidator),
    inboxEmails: v.array(inboxEmailValidator),
    inboundReady: v.boolean(),
    inboundDomain: v.optional(v.string()),
    connections: v.object({
      apple: v.union(v.object({ issuerId: v.string() }), v.null()),
      play: v.union(v.object({ clientEmail: v.string() }), v.null()),
    }),
  }),
  v.null(),
);

async function requireOwnedApp(ctx: ActionCtx, userId: Id<"users">, appId: Id<"v2Apps">) {
  const app = await ctx.runQuery(internal.v2.apps.internal.getOwned, { userId, appId });
  ensure(app, "App not found.", 404);
  return app;
}

export const getSummary = query({
  args: { appId: v.id("v2Apps") },
  returns: summaryResult,
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [summary, conns] = await Promise.all([
      ctx.runQuery(components.publishing.lib.getAppSummary, { appId: String(appId) }),
      readAccount(ctx, userId),
    ]);
    return {
      ...summary,
      connections: {
        apple: Boolean(conns?.apple),
        play: Boolean(conns?.play),
      },
    };
  },
});

export const getDetails = query({
  args: { appId: v.id("v2Apps") },
  returns: detailsResult,
  handler: async (ctx, { appId }) => {
    const userId = await getAuthUserId(ctx);
    if (!userId) return null;
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [details, conns] = await Promise.all([
      ctx.runQuery(components.publishing.lib.getAppDetails, { appId: String(appId) }),
      readAccount(ctx, userId),
    ]);
    return {
      ...details,
      connections: {
        apple: conns?.apple ? { issuerId: conns.apple.issuerId } : null,
        play: conns?.play ? { clientEmail: conns.play.clientEmail } : null,
      },
    };
  },
});

export const getDetailsForUser = platform.internalQuery({
  platforms: true,
  description: "Inspect App Store and Google Play publishing setup, active releases, and status history for an app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: detailsResult,
  handler: async (ctx, { userId, appId }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) return null;
    const [details, conns] = await Promise.all([
      ctx.runQuery(components.publishing.lib.getAppDetails, { appId: String(appId) }),
      readAccount(ctx, userId),
    ]);
    return {
      ...details,
      connections: {
        apple: conns?.apple ? { issuerId: conns.apple.issuerId } : null,
        play: conns?.play ? { clientEmail: conns.play.clientEmail } : null,
      },
    };
  },
});

export const connectApple = action({
  args: {
    issuerId: v.string(),
    keyId: v.string(),
    privateKey: v.string(),
    p12: v.optional(v.string()),
    password: v.optional(v.string()),
  },
  returns: v.object({
    issuerId: v.string(),
    apps: v.array(v.object({ id: v.string(), bundleId: v.string(), name: v.string() })),
  }),
  handler: async (
    ctx,
    input,
  ): Promise<{
    issuerId: string;
    apps: Array<{ id: string; bundleId: string; name: string }>;
  }> => {
    const userId = await requireUserId(ctx);
    const verified = await ctx.runAction(components.publishing.lib.verifyAppleKey, {
      creds: {
        issuerId: input.issuerId.trim(),
        keyId: input.keyId.trim(),
        privateKey: input.privateKey.trim(),
      },
    });
    await ctx.runAction(internal.v2.connections.internal.save, {
      userId,
      apple: {
        issuerId: input.issuerId.trim(),
        keyId: input.keyId.trim(),
        apiKey: input.privateKey.trim(),
        ...(input.p12 && input.password ? { iosCert: { p12: input.p12, password: input.password } } : {}),
      },
    });
    return { issuerId: input.issuerId.trim(), apps: verified.apps };
  },
});

export const connectPlay = action({
  args: {
    serviceAccountJson: v.string(),
    packageName: v.optional(v.string()),
  },
  returns: v.object({
    clientEmail: v.string(),
    verified: v.boolean(),
    reportingAvailable: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    { serviceAccountJson, packageName },
  ): Promise<{ clientEmail: string; verified: boolean; reportingAvailable?: boolean }> => {
    const userId = await requireUserId(ctx);
    let verified = false;
    let reportingAvailable: boolean | undefined;
    if (packageName?.trim()) {
      const check = await ctx.runAction(components.publishing.lib.verifyPlayKey, {
        serviceAccountJson: serviceAccountJson.trim(),
        packageName: packageName.trim(),
      });
      verified = check.ok;
      reportingAvailable = check.reportingAvailable;
    }
    const saved = await ctx.runAction(internal.v2.connections.internal.save, {
      userId,
      play: { serviceAccount: serviceAccountJson.trim() },
    });
    return { clientEmail: saved.play!.clientEmail, verified, reportingAvailable };
  },
});

async function configureImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: {
    appId: Id<"v2Apps">;
    store: "apple" | "play";
    identifier: string;
    autoPublish?: boolean;
    rolloutMode?: "full" | "phased" | "staged_10";
    playTrackSource?: string;
  },
): Promise<Infer<typeof storeConfigValidator>> {
  await requireOwnedApp(ctx, userId, args.appId);
  const creds = await resolveStorePublishingCredentials(ctx, userId);
  return ctx.runAction(components.publishing.lib.configureStore, {
    appId: String(args.appId),
    userId: String(userId),
    store: args.store,
    identifier: args.identifier,
    autoPublish: args.autoPublish ?? true,
    rolloutMode: args.rolloutMode ?? "full",
    playTrackSource: args.playTrackSource,
    siteOrigin: (env.PUBLISHING_WEBHOOK_ORIGIN || env.CONVEX_SITE_URL).replace(/\/+$/, ""),
    appleCreds: args.store === "apple" ? creds.apple : undefined,
    playServiceAccountJson: args.store === "play" ? creds.play?.serviceAccountJson : undefined,
  });
}

export const configure = action({
  args: {
    appId: v.id("v2Apps"),
    store: storeKind,
    identifier: v.string(),
    autoPublish: v.optional(v.boolean()),
    rolloutMode: v.optional(rolloutMode),
    playTrackSource: v.optional(v.string()),
  },
  returns: storeConfigValidator,
  handler: async (ctx, args) => configureImpl(ctx, await requireUserId(ctx), args),
});

export const configureForUser = platform.internalAction({
  platforms: true,
  description: "Bind an app to App Store Connect or Google Play and auto-configure Apple webhooks and Play notification email.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: storeKind,
    identifier: v.string(),
    autoPublish: v.optional(v.boolean()),
    rolloutMode: v.optional(rolloutMode),
    playTrackSource: v.optional(v.string()),
  },
  returns: storeConfigValidator,
  handler: async (ctx, { userId, ...args }) => configureImpl(ctx, userId, args),
});

export const listBuilds = action({
  args: { appId: v.id("v2Apps"), store: storeKind },
  returns: v.object({
    builds: v.array(buildValidator),
    liveVersionName: v.optional(v.string()),
    liveBuildNumber: v.optional(v.string()),
    reportingAvailable: v.optional(v.boolean()),
  }),
  handler: async (
    ctx,
    { appId, store },
  ): Promise<{
    builds: Array<Infer<typeof buildValidator>>;
    liveVersionName?: string;
    liveBuildNumber?: string;
    reportingAvailable?: boolean;
  }> => {
    const userId = await requireUserId(ctx);
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.listBuilds, {
      appId: String(appId),
      store,
      appleCreds: store === "apple" ? creds.apple : undefined,
      playServiceAccountJson: store === "play" ? creds.play?.serviceAccountJson : undefined,
    });
  },
});

export const listBuildsForUser = platform.internalAction({
  platforms: true,
  description: "List TestFlight and Google Play Testing builds ready for store submission.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), store: storeKind },
  returns: v.object({
    builds: v.array(buildValidator),
    liveVersionName: v.optional(v.string()),
    liveBuildNumber: v.optional(v.string()),
    reportingAvailable: v.optional(v.boolean()),
  }),
  handler: async (ctx, { userId, appId, store }) => {
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.listBuilds, {
      appId: String(appId),
      store,
      appleCreds: store === "apple" ? creds.apple : undefined,
      playServiceAccountJson: store === "play" ? creds.play?.serviceAccountJson : undefined,
    });
  },
});

async function publishImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: {
    appId: Id<"v2Apps">;
    store: "apple" | "play";
    buildId?: string;
    versionName: string;
    buildNumber: string;
    whatsNew?: string;
    reviewNotes?: string;
    locale?: string;
    autoPublish?: boolean;
    rolloutMode?: "full" | "phased" | "staged_10";
    replaceInReview?: boolean;
  },
): Promise<Infer<typeof releaseValidator>> {
  await requireOwnedApp(ctx, userId, args.appId);
  const creds = await resolveStorePublishingCredentials(ctx, userId);
  return ctx.runAction(components.publishing.lib.submitRelease, {
    appId: String(args.appId),
    userId: String(userId),
    store: args.store,
    buildId: args.buildId,
    versionName: args.versionName,
    buildNumber: args.buildNumber,
    whatsNew: args.whatsNew,
    reviewNotes: args.reviewNotes,
    locale: args.locale,
    autoPublish: args.autoPublish,
    rolloutMode: args.rolloutMode,
    replaceInReview: args.replaceInReview,
    appleCreds: args.store === "apple" ? creds.apple : undefined,
    playServiceAccountJson: args.store === "play" ? creds.play?.serviceAccountJson : undefined,
  });
}

export const publish = action({
  args: {
    appId: v.id("v2Apps"),
    store: storeKind,
    buildId: v.optional(v.string()),
    versionName: v.string(),
    buildNumber: v.string(),
    whatsNew: v.optional(v.string()),
    reviewNotes: v.optional(v.string()),
    autoPublish: v.optional(v.boolean()),
    rolloutMode: v.optional(rolloutMode),
    replaceInReview: v.optional(v.boolean()),
  },
  returns: releaseValidator,
  handler: async (ctx, args) => publishImpl(ctx, await requireUserId(ctx), args),
});

export const publishForUser = platform.internalAction({
  platforms: true,
  description: "Promote a TestFlight or Google Play Testing build directly to App Store or Google Play production review.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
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
  },
  returns: releaseValidator,
  handler: async (ctx, { userId, ...args }) => publishImpl(ctx, userId, args),
});

async function inspectListingImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
  store: "apple" | "play",
  locale?: string,
) {
  await requireOwnedApp(ctx, userId, appId);
  const creds = await resolveStorePublishingCredentials(ctx, userId);
  return ctx.runAction(components.publishing.lib.inspectListing, {
    appId: String(appId),
    store,
    locale,
    appleCreds: store === "apple" ? creds.apple : undefined,
    playServiceAccountJson: store === "play" ? creds.play?.serviceAccountJson : undefined,
  });
}

const updateListingArgs = {
  appId: v.id("v2Apps"),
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
};

const updateListingResult = v.object({
  store: storeKind,
  locale: v.string(),
  updatedFields: v.array(v.string()),
  storeVersionId: v.optional(v.string()),
  versionName: v.optional(v.string()),
  consoleUrl: v.string(),
  changesNotSentForReview: v.optional(v.boolean()),
});

async function updateListingImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: {
    appId: Id<"v2Apps">;
    store: "apple" | "play";
    locale?: string;
    versionName?: string;
    title?: string;
    subtitle?: string;
    promotionalText?: string;
    shortDescription?: string;
    description?: string;
    keywords?: string;
    whatsNew?: string;
    supportUrl?: string;
    marketingUrl?: string;
    privacyPolicyUrl?: string;
    videoUrl?: string;
    defaultLanguage?: string;
    track?: string;
    versionCode?: string;
    primaryCategory?: string;
    secondaryCategory?: string;
    copyright?: string;
    reviewNotes?: string;
    demoAccountName?: string;
    demoAccountPassword?: string;
    demoAccountRequired?: boolean;
    contactFirstName?: string;
    contactLastName?: string;
    contactEmail?: string;
    contactPhone?: string;
    contactWebsite?: string;
  },
) {
  const { appId, ...rest } = args;
  await requireOwnedApp(ctx, userId, appId);
  const creds = await resolveStorePublishingCredentials(ctx, userId);
  return ctx.runAction(components.publishing.lib.updateListing, {
    appId: String(appId),
    ...rest,
    appleCreds: rest.store === "apple" ? creds.apple : undefined,
    playServiceAccountJson: rest.store === "play" ? creds.play?.serviceAccountJson : undefined,
  });
}

async function deleteMediaAssetImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  args: {
    appId: Id<"v2Apps">;
    store: "apple" | "play";
    kind?: "screenshot" | "preview";
    assetId?: string;
    imageType?: string;
    locale?: string;
  },
) {
  await requireOwnedApp(ctx, userId, args.appId);
  const creds = await resolveStorePublishingCredentials(ctx, userId);
  return ctx.runAction(components.publishing.lib.deleteMediaAsset, {
    appId: String(args.appId),
    store: args.store,
    kind: args.kind,
    assetId: args.assetId,
    imageType: args.imageType,
    locale: args.locale,
    appleCreds: args.store === "apple" ? creds.apple : undefined,
    playServiceAccountJson: args.store === "play" ? creds.play?.serviceAccountJson : undefined,
  });
}

const deleteMediaResult = v.object({
  store: storeKind,
  deleted: v.boolean(),
  assetId: v.optional(v.string()),
  imageType: v.optional(v.string()),
  clearedAll: v.optional(v.boolean()),
  changesNotSentForReview: v.optional(v.boolean()),
});

export const inspectListing = action({
  args: {
    appId: v.id("v2Apps"),
    store: storeKind,
    locale: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, { appId, store, locale }) =>
    inspectListingImpl(ctx, await requireUserId(ctx), appId, store, locale),
});

export const inspectListingForUser = platform.internalAction({
  platforms: true,
  description: "Inspect live App Store Connect or Google Play store listing metadata, tracks, screenshot sets, and preview sets.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: storeKind,
    locale: v.optional(v.string()),
  },
  returns: v.any(),
  handler: async (ctx, { userId, appId, store, locale }) =>
    inspectListingImpl(ctx, userId, appId, store, locale),
});

export const updateListing = action({
  args: updateListingArgs,
  returns: updateListingResult,
  handler: async (ctx, args) => updateListingImpl(ctx, await requireUserId(ctx), args),
});

export const updateListingForUser = platform.internalAction({
  platforms: true,
  description: "Update App Store or Google Play ASO listing metadata, release notes, links, categories, default language, and review details.",
  args: {
    userId: v.id("users"),
    ...updateListingArgs,
  },
  returns: updateListingResult,
  handler: async (ctx, { userId, ...args }) => updateListingImpl(ctx, userId, args),
});

export const deleteMediaAsset = action({
  args: {
    appId: v.id("v2Apps"),
    store: storeKind,
    kind: v.optional(v.union(v.literal("screenshot"), v.literal("preview"))),
    assetId: v.optional(v.string()),
    imageType: v.optional(v.string()),
    locale: v.optional(v.string()),
  },
  returns: deleteMediaResult,
  handler: async (ctx, args) => deleteMediaAssetImpl(ctx, await requireUserId(ctx), args),
});

export const deleteMediaAssetForUser = platform.internalAction({
  platforms: true,
  description: "Delete a screenshot or App Preview video from App Store Connect, or an image (or image set) from Google Play.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: storeKind,
    kind: v.optional(v.union(v.literal("screenshot"), v.literal("preview"))),
    assetId: v.optional(v.string()),
    imageType: v.optional(v.string()),
    locale: v.optional(v.string()),
  },
  returns: deleteMediaResult,
  handler: async (ctx, { userId, ...args }) => deleteMediaAssetImpl(ctx, userId, args),
});

const MAX_STORE_ASSET_BYTES = 200 * 1024 * 1024;

export const generateAssetUploadUrl = mutation({
  args: {},
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => {
    await requireUserId(ctx);
    return {
      uploadUrl: await ctx.storage.generateUploadUrl(),
      maxBytes: MAX_STORE_ASSET_BYTES,
    };
  },
});

export const createAssetUploadUrl = platform.internalMutation({
  platforms: true,
  description: "Get a one-time upload URL for staging store screenshots or App Preview videos before uploading to Apple or Google Play.",
  args: { userId: v.id("users") },
  returns: v.object({ uploadUrl: v.string(), maxBytes: v.number() }),
  handler: async (ctx) => ({
    uploadUrl: await ctx.storage.generateUploadUrl(),
    maxBytes: MAX_STORE_ASSET_BYTES,
  }),
});

export const getStorageAssetUrls = internalQuery({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.array(
    v.object({
      storageId: v.id("_storage"),
      url: v.union(v.string(), v.null()),
      size: v.optional(v.number()),
      contentType: v.optional(v.string()),
    }),
  ),
  handler: async (ctx, { storageIds }) => {
    return Promise.all(
      storageIds.map(async (storageId) => {
        const [url, meta] = await Promise.all([
          ctx.storage.getUrl(storageId),
          ctx.db.system.get("_storage", storageId),
        ]);
        return {
          storageId,
          url,
          size: meta?.size,
          contentType: meta?.contentType,
        };
      }),
    );
  },
});

export const deleteTempAssets = internalMutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, { storageIds }) => {
    for (const id of storageIds) {
      if (await ctx.db.system.get("_storage", id)) {
        await ctx.storage.delete(id);
      }
    }
    return null;
  },
});

export const goLiveForUser = platform.internalAction({
  platforms: true,
  description: "Trigger manual go-live for an approved App Store or Google Play release.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), releaseId: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { userId, appId, releaseId }): Promise<Infer<typeof releaseValidator>> => {
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.goLive, {
      appId: String(appId),
      releaseId: releaseId as any,
      appleCreds: creds.apple,
      playServiceAccountJson: creds.play?.serviceAccountJson,
    });
  },
});

export const updateRolloutForUser = platform.internalAction({
  platforms: true,
  description: "Expand, complete, pause, or resume a phased App Store or Google Play rollout.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    releaseId: v.string(),
    action: v.union(v.literal("expand"), v.literal("complete"), v.literal("pause"), v.literal("resume")),
    percent: v.optional(v.number()),
  },
  returns: releaseValidator,
  handler: async (ctx, { userId, appId, releaseId, action: rolloutAction, percent }): Promise<Infer<typeof releaseValidator>> => {
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.updateRollout, {
      appId: String(appId),
      releaseId: releaseId as any,
      action: rolloutAction,
      percent,
      appleCreds: creds.apple,
      playServiceAccountJson: creds.play?.serviceAccountJson,
    });
  },
});

export const cancelForUser = platform.internalAction({
  platforms: true,
  description: "Cancel an in-review App Store submission.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), releaseId: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { userId, appId, releaseId }): Promise<Infer<typeof releaseValidator>> => {
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.cancelRelease, {
      appId: String(appId),
      releaseId: releaseId as any,
      appleCreds: creds.apple,
    });
  },
});

async function syncAllImpl(
  ctx: ActionCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
): Promise<Infer<typeof syncAllResultValidator>> {
  await requireOwnedApp(ctx, userId, appId);
  const creds = await resolveStorePublishingCredentials(ctx, userId);
  const details = await ctx.runQuery(components.publishing.lib.getAppDetails, {
    appId: String(appId),
  });
  const targets: Array<{ id: string; store: "apple" | "play" }> = [];
  for (const store of ["apple", "play"] as const) {
    const latest = details.releases.find((r) => r.store === store);
    if (latest) targets.push({ id: latest.id, store });
  }
  const synced: Array<Infer<typeof releaseValidator>> = [];
  const errors: Array<{ releaseId: string; store: "apple" | "play"; error: string }> = [];
  for (const target of targets) {
    try {
      const updated = await ctx.runAction(components.publishing.lib.reconcileRelease, {
        releaseId: target.id as any,
        appleCreds: target.store === "apple" ? creds.apple : undefined,
        playServiceAccountJson: target.store === "play" ? creds.play?.serviceAccountJson : undefined,
      });
      synced.push(updated);
    } catch (err) {
      errors.push({
        releaseId: target.id,
        store: target.store,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { synced, errors };
}

export const getInboxEmail = action({
  args: { appId: v.id("v2Apps"), emailId: v.string() },
  returns: inboxEmailDetailValidator,
  handler: async (ctx, { appId, emailId }) => {
    const userId = await requireUserId(ctx);
    await requireOwnedApp(ctx, userId, appId);
    return ctx.runAction(components.publishing.lib.getInboxEmail, {
      appId: String(appId),
      emailId,
    });
  },
});

export const getInboxEmailForUser = platform.internalAction({
  platforms: true,
  description: "Fetch the full plain-text body of a store notification email (loading and caching it from Resend if previously truncated).",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), emailId: v.string() },
  returns: inboxEmailDetailValidator,
  handler: async (ctx, { userId, appId, emailId }) => {
    await requireOwnedApp(ctx, userId, appId);
    return ctx.runAction(components.publishing.lib.getInboxEmail, {
      appId: String(appId),
      emailId,
    });
  },
});

export const syncForUser = platform.internalAction({
  platforms: true,
  description: "Reconcile the live status of an App Store or Google Play release.",
  args: { userId: v.id("users"), appId: v.id("v2Apps"), releaseId: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { userId, appId, releaseId }): Promise<Infer<typeof releaseValidator>> => {
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.reconcileRelease, {
      releaseId: releaseId as any,
      appleCreds: creds.apple,
      playServiceAccountJson: creds.play?.serviceAccountJson,
    });
  },
});

export const syncAllForUser = platform.internalAction({
  platforms: true,
  description: "Reconcile the live status of the latest release on each configured store for an app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: syncAllResultValidator,
  handler: async (ctx, { userId, appId }) => syncAllImpl(ctx, userId, appId),
});

export const goLive = action({
  args: { appId: v.id("v2Apps"), releaseId: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { appId, releaseId }): Promise<Infer<typeof releaseValidator>> => {
    const userId = await requireUserId(ctx);
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.goLive, {
      appId: String(appId),
      releaseId: releaseId as any,
      appleCreds: creds.apple,
      playServiceAccountJson: creds.play?.serviceAccountJson,
    });
  },
});

export const updateRollout = action({
  args: {
    appId: v.id("v2Apps"),
    releaseId: v.string(),
    action: v.union(v.literal("expand"), v.literal("complete"), v.literal("pause"), v.literal("resume")),
    percent: v.optional(v.number()),
  },
  returns: releaseValidator,
  handler: async (ctx, { appId, releaseId, action: rolloutAction, percent }): Promise<Infer<typeof releaseValidator>> => {
    const userId = await requireUserId(ctx);
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.updateRollout, {
      appId: String(appId),
      releaseId: releaseId as any,
      action: rolloutAction,
      percent,
      appleCreds: creds.apple,
      playServiceAccountJson: creds.play?.serviceAccountJson,
    });
  },
});

export const cancel = action({
  args: { appId: v.id("v2Apps"), releaseId: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { appId, releaseId }): Promise<Infer<typeof releaseValidator>> => {
    const userId = await requireUserId(ctx);
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.cancelRelease, {
      appId: String(appId),
      releaseId: releaseId as any,
      appleCreds: creds.apple,
    });
  },
});

export const sync = action({
  args: { appId: v.id("v2Apps"), releaseId: v.string() },
  returns: releaseValidator,
  handler: async (ctx, { appId, releaseId }): Promise<Infer<typeof releaseValidator>> => {
    const userId = await requireUserId(ctx);
    await requireOwnedApp(ctx, userId, appId);
    const creds = await resolveStorePublishingCredentials(ctx, userId);
    return ctx.runAction(components.publishing.lib.reconcileRelease, {
      releaseId: releaseId as any,
      appleCreds: creds.apple,
      playServiceAccountJson: creds.play?.serviceAccountJson,
    });
  },
});

export const syncAll = action({
  args: { appId: v.id("v2Apps") },
  returns: syncAllResultValidator,
  handler: async (ctx, { appId }) => syncAllImpl(ctx, await requireUserId(ctx), appId),
});

export const addComment = mutation({
  args: {
    appId: v.id("v2Apps"),
    releaseId: v.string(),
    comment: v.string(),
    markStatus: v.optional(v.union(v.literal("rejected"), v.literal("additional_review"))),
  },
  returns: releaseValidator,
  handler: async (ctx, { appId, releaseId, comment, markStatus }) => {
    const userId = await requireUserId(ctx);
    const app = await getOwnedApp(ctx, userId, appId);
    if (!app) throw new ConvexError("App not found.");
    return ctx.runMutation(components.publishing.lib.addComment, {
      appId: String(appId),
      releaseId: releaseId as any,
      comment,
      markStatus,
    });
  },
});

export const reconcileDue = internalAction({
  args: {},
  returns: v.object({ checked: v.number(), updated: v.number() }),
  handler: async (ctx): Promise<{ checked: number; updated: number }> => {
    const due = await ctx.runQuery(components.publishing.lib.listDueReconciliations, {
      now: Date.now(),
      limit: 20,
    });
    let updated = 0;
    const credsByUser = new Map<
      string,
      Awaited<ReturnType<typeof resolveStorePublishingCredentials>>
    >();
    for (const item of due) {
      let creds = credsByUser.get(item.userId);
      if (!creds) {
        creds = await resolveStorePublishingCredentials(ctx, item.userId as Id<"users">).catch(
          () => ({}),
        );
        credsByUser.set(item.userId, creds);
      }
      await ctx
        .runAction(components.publishing.lib.reconcileRelease, {
          releaseId: item.releaseId as any,
          appleCreds: item.store === "apple" ? creds.apple : undefined,
          playServiceAccountJson: item.store === "play" ? creds.play?.serviceAccountJson : undefined,
        })
        .then(() => {
          updated++;
        })
        .catch(() => {});
    }
    return { checked: due.length, updated };
  },
});

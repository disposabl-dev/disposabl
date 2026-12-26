import { v, type Infer } from "convex/values";
import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { internalMutation, platform } from "../../functions";
import { v2AppPublish } from "../../machines";
import { v2PublishMissingRequirement, v2PublishStore } from "../../states";
import { getOwnedApp } from "../apps/access";
import { readAccount } from "../lib/account";
import { ensure } from "../lib/core";

export type PublishStore = Infer<typeof v2PublishStore>;
export type PublishMissingRequirement = Infer<typeof v2PublishMissingRequirement>;

export const storePublishView = v.object({
  store: v2PublishStore,
  label: v.string(),
  publishId: v.union(v.id("v2AppPublishes"), v.null()),
  machineState: v.union(v.literal("missing_credentials"), v.literal("ready"), v.null()),
  ready: v.boolean(),
  storeCredentialsReady: v.boolean(),
  testingReady: v.boolean(),
  certExpiresAt: v.union(v.number(), v.null()),
  missing: v.array(v2PublishMissingRequirement),
  message: v.string(),
  checkedAt: v.union(v.number(), v.null()),
});

export const publishStatusView = v.object({
  appId: v.id("v2Apps"),
  ready: v.boolean(),
  missingStores: v.array(v2PublishStore),
  message: v.string(),
  stores: v.array(storePublishView),
});

export type StorePublishView = Infer<typeof storePublishView>;
export type PublishStatusView = Infer<typeof publishStatusView>;

function applicableStores(app: Pick<Doc<"v2Apps">, "platforms">): PublishStore[] {
  const stores: PublishStore[] = [];
  if (app.platforms.includes("ios")) stores.push("apple");
  if (app.platforms.includes("android")) stores.push("play");
  return stores;
}

function evaluateStoreCredentials(
  store: PublishStore,
  account: Doc<"v2Connections"> | null,
  appConn: Doc<"v2AppConnections"> | null,
  now: number | null,
): {
  store: PublishStore;
  label: string;
  ready: boolean;
  storeCredentialsReady: boolean;
  testingReady: boolean;
  certExpiresAt: number | null;
  missing: PublishMissingRequirement[];
  message: string;
} {
  if (store === "apple") {
    const apple = account?.apple;
    const hasApiKey = Boolean(apple);
    const hasIosCert = Boolean(apple?.iosCert);
    const certExpiresAt = apple?.iosCert?.expiresAt ?? null;
    const certExpired = Boolean(certExpiresAt !== null && now !== null && certExpiresAt <= now);
    const missing: PublishMissingRequirement[] = [];
    if (!hasApiKey) {
      missing.push("apple_api_key", "apple_ios_cert");
    } else if (!hasIosCert) {
      missing.push("apple_ios_cert");
    } else if (certExpired) {
      missing.push("apple_ios_cert_expired");
    }

    const testingReady = hasApiKey && hasIosCert && !certExpired;
    const message = !hasApiKey
      ? "Connect your Apple App Store Connect API key and iOS Distribution certificate (.p12) via v2/connections/save (apple + apple.iosCert), then run v2/connections/syncApp to enable TestFlight and App Store publishing."
      : !hasIosCert
        ? "Upload an iOS Distribution certificate (.p12) via v2/connections/save (apple.iosCert), then run v2/connections/syncApp to enable TestFlight before publishing to the App Store."
        : certExpired
          ? "Your iOS Distribution certificate has expired. Upload a new .p12 certificate via v2/connections/save (apple.iosCert) and run v2/connections/syncApp to enable TestFlight and App Store publishing."
          : "Apple App Store Connect and TestFlight credentials are connected.";

    return {
      store,
      label: "App Store",
      ready: missing.length === 0,
      storeCredentialsReady: hasApiKey,
      testingReady,
      certExpiresAt,
      missing,
      message,
    };
  }

  const hasServiceAccount = Boolean(account?.play);
  const hasKeystore = Boolean(appConn?.androidKeystore);
  const missing: PublishMissingRequirement[] = [];
  if (!hasServiceAccount) missing.push("play_service_account");
  if (!hasKeystore) missing.push("android_keystore");

  const testingReady = hasServiceAccount && hasKeystore;
  const message =
    !hasServiceAccount && !hasKeystore
      ? "Connect your Google Play Service Account via v2/connections/save (play), add an Android upload keystore for this app via v2/connections/setApp (androidKeystore, sync: true), and run v2/connections/syncApp to enable Play Testing and Google Play publishing."
      : !hasServiceAccount
        ? "Connect your Google Play Service Account via v2/connections/save (play) and run v2/connections/syncApp to enable Google Play publishing."
        : !hasKeystore
          ? "Add an Android upload keystore for this app via v2/connections/setApp (androidKeystore, sync: true) to enable Google Play Testing before publishing to Google Play."
          : "Google Play Service Account and Android upload keystore are connected.";

  return {
    store,
    label: "Google Play",
    ready: missing.length === 0,
    storeCredentialsReady: hasServiceAccount,
    testingReady,
    certExpiresAt: null,
    missing,
    message,
  };
}

function summarizeStores(stores: StorePublishView[]): {
  ready: boolean;
  missingStores: PublishStore[];
  message: string;
} {
  if (stores.length === 0) {
    return {
      ready: false,
      missingStores: [],
      message: "Add iOS or Android to this app to publish to the App Store or Google Play.",
    };
  }

  const blocked = stores.filter((s) => !s.ready);
  if (blocked.length === 0) {
    const message =
      stores.length === 2
        ? "Apple App Store and Google Play credentials are connected and ready."
        : stores[0].message;
    return { ready: true, missingStores: [], message };
  }

  if (blocked.length === 1) {
    return {
      ready: false,
      missingStores: [blocked[0].store],
      message: blocked[0].message,
    };
  }

  const bothNeedStoreConnect = blocked.every((s) => !s.storeCredentialsReady);
  return {
    ready: false,
    missingStores: blocked.map((s) => s.store),
    message: bothNeedStoreConnect
      ? "Connect Apple App Store and Google Play via v2/connections/save, configure an Android upload keystore via v2/connections/setApp (sync: true), and run v2/connections/syncApp to enable TestFlight, Play Testing, and store publishing."
      : "Complete Apple App Store and Google Play credential setup (v2/connections/save, v2/connections/setApp with sync: true, and v2/connections/syncApp) before publishing.",
  };
}

function presentPublishStatus(
  appId: Id<"v2Apps">,
  targetStores: PublishStore[],
  account: Doc<"v2Connections"> | null,
  appConn: Doc<"v2AppConnections"> | null,
  rows: Doc<"v2AppPublishes">[],
  now: number | null,
): PublishStatusView {
  const rowByStore = new Map(rows.map((r) => [r.store, r]));
  const stores: StorePublishView[] = targetStores.map((store) => {
    const row = rowByStore.get(store) ?? null;
    const evalRes = evaluateStoreCredentials(store, account, appConn, now ?? row?.state.checkedAt ?? null);
    return {
      ...evalRes,
      publishId: row?._id ?? null,
      machineState: row?.state.kind ?? null,
      checkedAt: row?.state.checkedAt ?? null,
    };
  });
  const summary = summarizeStores(stores);
  return {
    appId,
    ...summary,
    stores,
  };
}

export async function getAppPublishingView(
  ctx: QueryCtx,
  userId: Id<"users">,
  appId: Id<"v2Apps">,
): Promise<PublishStatusView | null> {
  const app = await getOwnedApp(ctx, userId, appId);
  if (!app) return null;
  const [account, appConn, rows] = await Promise.all([
    readAccount(ctx, userId),
    ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    ctx.db.query("v2AppPublishes").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
  ]);
  return presentPublishStatus(appId, applicableStores(app), account, appConn, rows, null);
}

export const evaluateAndRecord = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: v.optional(v2PublishStore),
  },
  returns: publishStatusView,
  handler: async (ctx, { userId, appId, store }) => {
    const app = await getOwnedApp(ctx, userId, appId);
    ensure(app, "App not found.", 404);
    ensure(app.state.kind === "ready", "Wait for app provisioning to finish before publishing.", 409);

    const applicable = applicableStores(app);
    let targets: PublishStore[];
    if (store) {
      ensure(
        applicable.includes(store),
        store === "apple" ? "This app does not have iOS enabled." : "This app does not have Android enabled.",
        400,
      );
      targets = [store];
    } else {
      ensure(
        applicable.length > 0,
        "Add iOS or Android to this app before publishing to the App Store or Google Play.",
        400,
      );
      targets = applicable;
    }

    const [account, appConn, existingRows] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
      ctx.db.query("v2AppPublishes").withIndex("by_appId_and_store", (q) => q.eq("appId", appId)).collect(),
    ]);

    const existingByStore = new Map(existingRows.map((r) => [r.store, r]));
    const now = Date.now();

    for (const targetStore of targets) {
      const check = evaluateStoreCredentials(targetStore, account, appConn, now);
      const event = check.ready
        ? ({ type: "MARK_READY", checkedAt: now } as const)
        : ({
            type: "BLOCK_MISSING_CREDENTIALS",
            missing: check.missing,
            message: check.message,
            checkedAt: now,
          } as const);
      const existing = existingByStore.get(targetStore);
      if (existing) {
        await v2AppPublish.send(ctx, existing._id, event);
      } else {
        await v2AppPublish.create(ctx, { userId, appId, store: targetStore }, event);
      }
    }

    const updatedRows = await ctx.db
      .query("v2AppPublishes")
      .withIndex("by_appId_and_store", (q) => q.eq("appId", appId))
      .collect();
    return presentPublishStatus(appId, targets, account, appConn, updatedRows, now);
  },
});

export const reconcileForApp = internalMutation({
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: v2PublishStore,
  },
  returns: v.null(),
  handler: async (ctx, { userId, appId, store }) => {
    const row = await ctx.db
      .query("v2AppPublishes")
      .withIndex("by_appId_and_store", (q) => q.eq("appId", appId).eq("store", store))
      .unique();
    if (!row || row.userId !== userId) return null;

    const [account, appConn] = await Promise.all([
      readAccount(ctx, userId),
      ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", appId)).unique(),
    ]);
    const now = Date.now();
    const check = evaluateStoreCredentials(store, account, appConn, now);
    if (!check.ready) {
      await v2AppPublish.send(ctx, row._id, {
        type: "BLOCK_MISSING_CREDENTIALS",
        missing: check.missing,
        message: check.message,
        checkedAt: now,
      });
    }
    return null;
  },
});

const RECONCILE_PAGE_SIZE = 50;

export const reconcileForUser = internalMutation({
  args: {
    userId: v.id("users"),
    store: v2PublishStore,
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, { userId, store, cursor }) => {
    const user = await ctx.db.get("users", userId);
    if (!user) return null;
    const account = await ctx.db
      .query("v2Connections")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .unique();
    const page = await ctx.db
      .query("v2AppPublishes")
      .withIndex("by_userId", (q) => q.eq("userId", userId))
      .paginate({ numItems: RECONCILE_PAGE_SIZE, cursor: cursor ?? null });

    const now = Date.now();
    for (const row of page.page) {
      if (row.store !== store) continue;
      const appConn =
        store === "play"
          ? await ctx.db.query("v2AppConnections").withIndex("by_appId", (q) => q.eq("appId", row.appId)).unique()
          : null;
      const check = evaluateStoreCredentials(store, account, appConn, now);
      if (!check.ready) {
        await v2AppPublish.send(ctx, row._id, {
          type: "BLOCK_MISSING_CREDENTIALS",
          missing: check.missing,
          message: check.message,
          checkedAt: now,
        });
      }
    }

    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.v2.appPublishing.internal.reconcileForUser, {
        userId,
        store,
        cursor: page.continueCursor,
      });
    }
    return null;
  },
});

// --- Platform-Exposed Operations (CLI, MCP, REST API, SDK, Plugins) ---

export const get = platform.internalQuery({
  platforms: true,
  description:
    "Check App Store and Google Play credential readiness and current v2 publishing state for an app.",
  args: { userId: v.id("users"), appId: v.id("v2Apps") },
  returns: v.union(publishStatusView, v.null()),
  handler: (ctx, { userId, appId }) => getAppPublishingView(ctx, userId, appId),
});

export const publish = platform.internalAction({
  platforms: true,
  description:
    "Verify required Apple App Store / TestFlight and Google Play / Play Testing credentials and update the v2 publishing state machine.",
  args: {
    userId: v.id("users"),
    appId: v.id("v2Apps"),
    store: v.optional(v2PublishStore),
  },
  returns: publishStatusView,
  handler: async (ctx, { userId, appId, store }): Promise<PublishStatusView> =>
    ctx.runMutation(internal.v2.appPublishing.internal.evaluateAndRecord, { userId, appId, store }),
});

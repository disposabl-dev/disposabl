import { describe, expect, test } from "bun:test";
import { buildStorePreviewModel } from "../apps/app/components/publish/storePreviewModel";
import type { PublishOverview } from "../packages/backend/convex/publish/shared";

function baseOverview(overrides?: Partial<PublishOverview>): PublishOverview {
  return {
    app: {
      _id: "app_1" as never,
      name: "Orbit Weather",
      slug: "orbit-weather",
      iconUrl: "https://example.com/icon.png",
      platforms: ["web", "ios", "android"],
      siteUrl: "https://orbit-weather.disposabl.xyz",
    },
    previewUrls: {
      appStore: "https://www.disposabl.dev/apps/app_1/stores/app-store",
      playStore: "https://www.disposabl.dev/apps/app_1/stores/play-store",
    },
    accountReady: { apple: true, play: true },
    appLinks: { apple: null, play: null },
    stores: { apple: null, play: null },
    drafts: { apple: null, play: null },
    submissions: [],
    events: [],
    mediaUrls: {},
    ...overrides,
  };
}

describe("storePreviewModel", () => {
  test("renders unsubmitted apps as previewable with staged values and isLive=false", () => {
    const overview = baseOverview({
      stores: {
        apple: {
          _id: "ps_1" as never,
          store: "apple",
          state: { kind: "unlinked", identifier: "dev.disposabl.orbit" },
          updatedAt: Date.now(),
        },
        play: null,
      },
      drafts: {
        apple: {
          _id: "pd_1" as never,
          store: "apple",
          changes: [
            {
              resource: "appInfoLocalization",
              field: "appInfoLocalization.subtitle",
              locale: "en-US",
              op: "set",
              after: "Hyperlocal radar",
            },
            {
              resource: "media",
              field: "media.screenshot",
              locale: "en-US",
              op: "upload",
              slotType: "APP_IPHONE_67",
              mediaStorageId: "st_1" as never,
              mediaFileName: "iphone-1.png",
            },
          ],
          state: { kind: "draft", revision: 2 },
          updatedAt: Date.now(),
        },
        play: null,
      },
      mediaUrls: { st_1: "https://storage.example/iphone-1.png" },
    });

    const model = buildStorePreviewModel(overview, "apple");
    expect(model.isLive).toBe(false);
    expect(model.subtitleOrShort.value).toBe("Hyperlocal radar");
    expect(model.media).toHaveLength(1);
    expect(model.media[0]?.url).toBe("https://storage.example/iphone-1.png");
    expect(model.pendingFieldCount).toBe(2);
  });

  test("marks live apps with isLive=true and attaches pending diffs only to changed fields", () => {
    const liveAppleSnap = JSON.stringify({
      fetchedAt: Date.now(),
      apiVersion: "4.6.1",
      app: {
        id: "673999",
        name: "Orbit Weather",
        bundleId: "dev.disposabl.orbit",
        sku: "ORBIT",
        primaryLocale: "en-US",
      },
      appInfos: [
        {
          id: "ai1",
          appStoreAgeRating: "FOUR_PLUS",
          primaryCategoryId: "WEATHER",
          localizations: [
            { id: "ail1", locale: "en-US", name: "Orbit Weather", subtitle: "Live subtitle" },
          ],
        },
      ],
      versions: [
        {
          id: "v1",
          platform: "IOS",
          versionString: "1.2.0",
          state: "READY_FOR_DISTRIBUTION",
          isEditable: false,
          isLive: true,
          localizations: [
            {
              id: "vl1",
              locale: "en-US",
              description: "Live radar app",
              promotionalText: "Old promo",
            },
          ],
        },
      ],
      media: [],
      builds: [],
      reviewSubmissions: [],
      monetizationSummary: {
        inAppPurchaseCount: 1,
        subscriptionGroupCount: 1,
        retentionMessageCount: 0,
        appEventCount: 0,
        customProductPageCount: 0,
      },
    });

    const overview = baseOverview({
      stores: {
        apple: {
          _id: "ps_1" as never,
          store: "apple",
          state: {
            kind: "connected",
            identifier: "dev.disposabl.orbit",
            externalId: "673999",
            snapshotJson: liveAppleSnap,
            syncedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
        play: null,
      },
      drafts: {
        apple: {
          _id: "pd_1" as never,
          store: "apple",
          changes: [
            {
              resource: "versionLocalization",
              field: "versionLocalization.promotionalText",
              locale: "en-US",
              op: "set",
              before: "Old promo",
              after: "New winter storm alerts",
            },
          ],
          state: {
            kind: "draft",
            revision: 3,
            dryRun: {
              revision: 3,
              ok: true,
              checkedAt: Date.now(),
              remoteValidated: false,
              rateLimitOk: true,
              cooldownRemainingMs: 0,
              issues: [],
            },
          },
          updatedAt: Date.now(),
        },
        play: null,
      },
    });

    const model = buildStorePreviewModel(overview, "apple");
    expect(model.isLive).toBe(true);
    expect(model.liveVersion).toBe("1.2.0");
    expect(model.name.pending).toBeUndefined();
    expect(model.promotionalText?.value).toBe("New winter storm alerts");
    expect(model.promotionalText?.pending?.before).toBe("Old promo");
    expect(model.promotionalText?.pending?.draftStatus).toBe("dry_run_passed");
    expect(model.pendingFieldCount).toBe(1);
  });
});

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

  test("diffs Apple editable next version against live version baseline and surfaces pending Play icon/feature-graphic ops", () => {
    const dualVersionSnap = JSON.stringify({
      fetchedAt: Date.now(),
      apiVersion: "4.6.1",
      app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbit", sku: "O", primaryLocale: "en-US" },
      appInfos: [{ id: "ai1", localizations: [{ id: "ail1", locale: "en-US", name: "Orbit" }] }],
      versions: [
        {
          id: "v-edit",
          platform: "IOS",
          versionString: "1.3.0",
          state: "PREPARE_FOR_SUBMISSION",
          isEditable: true,
          isLive: false,
          localizations: [{ id: "vl-edit", locale: "en-US", description: "Unreleased 1.3 copy", whatsNew: "New widgets" }],
        },
        {
          id: "v-live",
          platform: "IOS",
          versionString: "1.2.0",
          state: "READY_FOR_DISTRIBUTION",
          isEditable: false,
          isLive: true,
          localizations: [{ id: "vl-live", locale: "en-US", description: "Live 1.2 copy", whatsNew: "Bug fixes" }],
        },
      ],
      media: [
        { id: "m-live", setId: "s1", kind: "screenshot", displayType: "APP_IPHONE_67", locale: "en-US", fileName: "live.png", position: 0, sourceUrl: "https://cdn/live.png", versionId: "v-live" },
        { id: "m-edit", setId: "s2", kind: "screenshot", displayType: "APP_IPHONE_67", locale: "en-US", fileName: "edit.png", position: 0, sourceUrl: "https://cdn/edit.png", versionId: "v-edit" },
      ],
      builds: [],
      reviewSubmissions: [],
      monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
    });

    const appleModel = buildStorePreviewModel(
      baseOverview({
        stores: {
          apple: {
            _id: "ps_1" as never,
            store: "apple",
            state: { kind: "connected", identifier: "dev.disposabl.orbit", externalId: "673999", snapshotJson: dualVersionSnap, syncedAt: Date.now() },
            updatedAt: Date.now(),
          },
          play: null,
        },
      }),
      "apple",
    );
    expect(appleModel.isLive).toBe(true);
    expect(appleModel.description.liveValue).toBe("Live 1.2 copy");
    expect(appleModel.description.value).toBe("Unreleased 1.3 copy");
    expect(appleModel.description.pending?.before).toBe("Live 1.2 copy");
    expect(appleModel.media.find((m) => m.id === "m-live")?.pending).toBeUndefined();
    expect(appleModel.media.find((m) => m.id === "m-edit")?.pending).toBeTruthy();

    // Play icon replacement + featureGraphic deletion both surface pending details
    const playSnap = JSON.stringify({
      fetchedAt: Date.now(),
      packageName: "dev.disposabl.orbit",
      details: { defaultLanguage: "en-US" },
      listings: [{ language: "en-US", title: "Orbit", shortDescription: "Short", fullDescription: "Full" }],
      media: [
        { id: "fg-1", imageType: "featureGraphic", locale: "en-US", url: "https://cdn/fg.png", position: 0 },
        { id: "ic-1", imageType: "icon", locale: "en-US", url: "https://cdn/ic.png", position: 0 },
      ],
      tracks: [{ track: "production", releases: [{ status: "completed", versionCodes: ["10"], releaseNotes: [] }] }],
      bundles: [],
      monetizationSummary: { subscriptionCount: 0, inAppProductCount: 0 },
      servingReleases: [],
    });
    const playModel = buildStorePreviewModel(
      baseOverview({
        stores: {
          apple: null,
          play: {
            _id: "ps_2" as never,
            store: "play",
            state: { kind: "connected", identifier: "dev.disposabl.orbit", externalId: "dev.disposabl.orbit", snapshotJson: playSnap, syncedAt: Date.now() },
            updatedAt: Date.now(),
          },
        },
        drafts: {
          apple: null,
          play: {
            _id: "pd_2" as never,
            store: "play",
            changes: [
              { resource: "media", field: "media.icon", op: "replace", locale: "en-US", slotType: "icon", mediaStorageId: "st_icon" as never, mediaFileName: "new-icon.png" },
              { resource: "media", field: "media.featureGraphic", op: "delete", locale: "en-US", slotType: "featureGraphic", externalMediaId: "fg-1" },
            ],
            state: { kind: "pushed", revision: 2, pushedAt: Date.now(), summary: "Pushed" },
            updatedAt: Date.now(),
          },
        },
        mediaUrls: { st_icon: "https://cdn/new-icon.png" },
      }),
      "play",
    );
    expect(playModel.iconUrl).toBe("https://cdn/new-icon.png");
    expect(playModel.iconPending?.draftStatus).toBe("submitted");
    expect(playModel.featureGraphic?.deleted).toBe(true);
    expect(playModel.featureGraphic?.pending?.op).toBe("delete");
    expect(playModel.pendingFieldCount).toBe(2);
  });
});

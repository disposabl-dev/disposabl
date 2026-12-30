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

  test("uses live Apple appInfo as baseline when editable appInfo exists and deduplicates copied screenshots by checksum", () => {
    const snap = JSON.stringify({
      fetchedAt: Date.now(),
      apiVersion: "4.6.1",
      app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbit", sku: "O", primaryLocale: "en-US" },
      appInfos: [
        {
          id: "ai-edit",
          state: "PREPARE_FOR_SUBMISSION",
          primaryCategoryId: "PRODUCTIVITY",
          localizations: [
            { id: "ail-edit", locale: "en-US", name: "Orbit Pro", subtitle: "New draft subtitle", privacyPolicyUrl: "https://orbit.app/privacy-v2" },
          ],
        },
        {
          id: "ai-live",
          state: "READY_FOR_DISTRIBUTION",
          primaryCategoryId: "WEATHER",
          localizations: [
            { id: "ail-live", locale: "en-US", name: "Orbit", subtitle: "Live subtitle", privacyPolicyUrl: "https://orbit.app/privacy" },
          ],
        },
      ],
      versions: [
        {
          id: "v-edit",
          platform: "IOS",
          versionString: "1.3.0",
          state: "PREPARE_FOR_SUBMISSION",
          isEditable: true,
          isLive: false,
          localizations: [{ id: "vl-edit", locale: "en-US", description: "Live copy" }],
        },
        {
          id: "v-live",
          platform: "IOS",
          versionString: "1.2.0",
          state: "READY_FOR_DISTRIBUTION",
          isEditable: false,
          isLive: true,
          localizations: [{ id: "vl-live", locale: "en-US", description: "Live copy" }],
        },
      ],
      media: [
        {
          id: "ss-live-1",
          setId: "s-live",
          kind: "screenshot",
          displayType: "APP_IPHONE_67",
          locale: "en-US",
          fileName: "screen1.png",
          fileSize: 12000,
          checksum: "sha256-same-image",
          position: 0,
          sourceUrl: "https://cdn/screen1.png",
          versionId: "v-live",
        },
        {
          // Apple clones live screenshots into editable version with a brand-new ID but same checksum
          id: "ss-edit-clone-1",
          setId: "s-edit",
          kind: "screenshot",
          displayType: "APP_IPHONE_67",
          locale: "en-US",
          fileName: "screen1.png",
          fileSize: 12000,
          checksum: "sha256-same-image",
          position: 0,
          sourceUrl: "https://cdn/screen1-clone.png",
          versionId: "v-edit",
        },
        {
          // Truly new screenshot on editable version has distinct checksum
          id: "ss-edit-new-2",
          setId: "s-edit",
          kind: "screenshot",
          displayType: "APP_IPHONE_67",
          locale: "en-US",
          fileName: "screen2.png",
          fileSize: 15000,
          checksum: "sha256-new-image",
          position: 1,
          sourceUrl: "https://cdn/screen2.png",
          versionId: "v-edit",
        },
      ],
      builds: [],
      reviewSubmissions: [],
      monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
    });

    const model = buildStorePreviewModel(
      baseOverview({
        stores: {
          apple: {
            _id: "ps_1" as never,
            store: "apple",
            state: { kind: "connected", identifier: "dev.disposabl.orbit", externalId: "673999", snapshotJson: snap, syncedAt: Date.now() },
            updatedAt: Date.now(),
          },
          play: null,
        },
      }),
      "apple",
    );

    expect(model.name.liveValue).toBe("Orbit");
    expect(model.name.value).toBe("Orbit Pro");
    expect(model.name.pending?.before).toBe("Orbit");
    expect(model.subtitleOrShort.liveValue).toBe("Live subtitle");
    expect(model.subtitleOrShort.value).toBe("New draft subtitle");
    expect(model.subtitleOrShort.pending?.before).toBe("Live subtitle");
    expect(model.primaryCategory.liveValue).toBe("WEATHER");
    expect(model.primaryCategory.value).toBe("PRODUCTIVITY");
    expect(model.privacyPolicyUrl.liveValue).toBe("https://orbit.app/privacy");
    expect(model.privacyPolicyUrl.value).toBe("https://orbit.app/privacy-v2");
    // Cloned live screenshot should NOT duplicate or be flagged pending; only ss-edit-new-2 is pending
    expect(model.media).toHaveLength(2);
    expect(model.media.map((m) => m.id)).toEqual(["ss-live-1", "ss-edit-new-2"]);
    expect(model.media[0]?.pending).toBeUndefined();
    expect(model.media[1]?.pending).toBeTruthy();

    // Staging deletion of the cloned editable ID (`ss-edit-clone-1`) must still mark `ss-live-1` pending delete
    const deleteModel = buildStorePreviewModel(
      baseOverview({
        stores: {
          apple: {
            _id: "ps_1" as never,
            store: "apple",
            state: { kind: "connected", identifier: "dev.disposabl.orbit", externalId: "673999", snapshotJson: snap, syncedAt: Date.now() },
            updatedAt: Date.now(),
          },
          play: null,
        },
        drafts: {
          apple: {
            _id: "pd_del" as never,
            store: "apple",
            changes: [
              {
                resource: "media",
                field: "media.screenshot",
                locale: "en-US",
                platform: "IOS",
                op: "delete",
                externalMediaId: "ss-edit-clone-1",
              },
            ],
            state: { kind: "draft", revision: 1 },
            updatedAt: Date.now(),
          },
          play: null,
        },
      }),
      "apple",
    );
    expect(deleteModel.media[0]?.id).toBe("ss-live-1");
    expect(deleteModel.media[0]?.deleted).toBe(true);
    expect(deleteModel.media[0]?.pending?.op).toBe("delete");
  });

  test("keeps Apple iOS and macOS versions, staged edits, and media isolated by selectedPlatform", () => {
    const multiPlatformSnap = JSON.stringify({
      fetchedAt: Date.now(),
      apiVersion: "4.6.1",
      app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbit", sku: "O", primaryLocale: "en-US" },
      appInfos: [{ id: "ai-live", state: "READY_FOR_DISTRIBUTION", localizations: [{ id: "ail-1", locale: "en-US", name: "Orbit" }] }],
      versions: [
        {
          id: "v-ios-live",
          platform: "IOS",
          versionString: "1.2.0",
          state: "READY_FOR_DISTRIBUTION",
          isEditable: false,
          isLive: true,
          localizations: [{ id: "vl-ios", locale: "en-US", description: "Live iOS copy" }],
        },
        {
          id: "v-mac-edit",
          platform: "MAC_OS",
          versionString: "1.0.0",
          state: "PREPARE_FOR_SUBMISSION",
          isEditable: true,
          isLive: false,
          localizations: [{ id: "vl-mac", locale: "en-US", description: "Editable macOS copy" }],
        },
      ],
      media: [
        { id: "m-ios", setId: "s1", kind: "screenshot", displayType: "APP_IPHONE_67", locale: "en-US", platform: "IOS", fileName: "ios.png", position: 0, sourceUrl: "https://cdn/ios.png", versionId: "v-ios-live" },
        { id: "m-mac", setId: "s2", kind: "screenshot", displayType: "APP_DESKTOP", locale: "en-US", platform: "MAC_OS", fileName: "mac.png", position: 0, sourceUrl: "https://cdn/mac.png", versionId: "v-mac-edit" },
      ],
      builds: [],
      reviewSubmissions: [],
      monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
    });

    const overview = baseOverview({
      stores: {
        apple: {
          _id: "ps_1" as never,
          store: "apple",
          state: { kind: "connected", identifier: "dev.disposabl.orbit", externalId: "673999", snapshotJson: multiPlatformSnap, syncedAt: Date.now() },
          updatedAt: Date.now(),
        },
        play: null,
      },
      drafts: {
        apple: {
          _id: "pd_1" as never,
          store: "apple",
          changes: [
            { resource: "versionLocalization", field: "versionLocalization.description", locale: "en-US", platform: "MAC_OS", op: "set", after: "Staged macOS description" },
            { resource: "versionLocalization", field: "versionLocalization.description", locale: "en-US", platform: "IOS", op: "set", after: "Staged iOS description" },
          ],
          state: { kind: "draft", revision: 1 },
          updatedAt: Date.now(),
        },
        play: null,
      },
    });

    const iosModel = buildStorePreviewModel(overview, "apple", "en-US", "IOS");
    expect(iosModel.selectedPlatform).toBe("IOS");
    expect(iosModel.platforms).toEqual(["IOS", "MAC_OS"]);
    expect(iosModel.isLive).toBe(true);
    expect(iosModel.description.liveValue).toBe("Live iOS copy");
    expect(iosModel.description.value).toBe("Staged iOS description");
    expect(iosModel.media.map((m) => m.id)).toEqual(["m-ios"]);

    const macModel = buildStorePreviewModel(overview, "apple", "en-US", "MAC_OS");
    expect(macModel.selectedPlatform).toBe("MAC_OS");
    expect(macModel.isLive).toBe(false);
    expect(macModel.description.liveValue).toBe("Editable macOS copy");
    expect(macModel.description.value).toBe("Staged macOS description");
    expect(macModel.media.map((m) => m.id)).toEqual(["m-mac"]);

    // Unreleased MAC_OS tab must stay isLive=false even when IOS has a live submission and no macOS version exists
    const iosOnlyLiveOverview = baseOverview({
      stores: {
        apple: {
          _id: "ps_1" as never,
          store: "apple",
          state: {
            kind: "connected",
            identifier: "dev.disposabl.orbit",
            externalId: "673999",
            snapshotJson: JSON.stringify({
              fetchedAt: Date.now(),
              apiVersion: "4.6.1",
              app: { id: "673999", name: "Orbit", bundleId: "dev.disposabl.orbit", sku: "O", primaryLocale: "en-US" },
              appInfos: [],
              versions: [
                { id: "v-ios-live", platform: "IOS", versionString: "1.0.0", state: "READY_FOR_DISTRIBUTION", isEditable: false, isLive: true, localizations: [] },
              ],
              media: [],
              builds: [],
              reviewSubmissions: [],
              monetizationSummary: { inAppPurchaseCount: 0, subscriptionGroupCount: 0, retentionMessageCount: 0, appEventCount: 0, customProductPageCount: 0 },
            }),
            syncedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
        play: {
          _id: "ps_2" as never,
          store: "play",
          state: {
            kind: "connected",
            identifier: "dev.disposabl.orbit",
            externalId: "dev.disposabl.orbit",
            snapshotJson: JSON.stringify({
              fetchedAt: Date.now(),
              packageName: "dev.disposabl.orbit",
              details: { defaultLanguage: "en-US" },
              listings: [],
              media: [],
              tracks: [{ track: "internal", releases: [{ status: "completed", versionCodes: ["1"], releaseNotes: [] }] }],
              bundles: [],
              monetizationSummary: { subscriptionCount: 0, inAppProductCount: 0 },
              servingReleases: [{ track: "Internal testing", versionCodes: ["1"] }],
            }),
            syncedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
      },
      drafts: {
        apple: {
          _id: "pd_mac" as never,
          store: "apple",
          changes: [{ resource: "versionLocalization", field: "versionLocalization.description", locale: "en-US", platform: "MAC_OS", op: "set", after: "macOS debut" }],
          state: { kind: "draft", revision: 1 },
          updatedAt: Date.now(),
        },
        play: null,
      },
      submissions: [
        { _id: "sub_ios" as never, store: "apple", subjectType: "app_version", targetKey: "apple:version:v-ios-live", label: "IOS 1.0.0", state: { kind: "live", liveAt: Date.now(), rawStoreState: "READY_FOR_DISTRIBUTION" }, updatedAt: Date.now() },
      ],
    });
    expect(buildStorePreviewModel(iosOnlyLiveOverview, "apple", "en-US", "MAC_OS").isLive).toBe(false);
    expect(buildStorePreviewModel(iosOnlyLiveOverview, "play").isLive).toBe(false);

    // Serving release without a track displayName matching only internal track code 2 must NOT appear live
    const unnamedInternalServing = baseOverview({
      stores: {
        apple: null,
        play: {
          _id: "ps_3" as never,
          store: "play",
          state: {
            kind: "connected",
            identifier: "dev.disposabl.orbit",
            externalId: "dev.disposabl.orbit",
            snapshotJson: JSON.stringify({
              fetchedAt: Date.now(),
              packageName: "dev.disposabl.orbit",
              details: { defaultLanguage: "en-US" },
              listings: [],
              media: [],
              tracks: [{ track: "internal", releases: [{ status: "completed", versionCodes: ["2"], releaseNotes: [] }] }],
              bundles: [],
              monetizationSummary: { subscriptionCount: 0, inAppProductCount: 0 },
              servingReleases: [{ versionCodes: ["2"] }],
            }),
            syncedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
      },
    });
    expect(buildStorePreviewModel(unnamedInternalServing, "play").isLive).toBe(false);

    // Promoting an internal-only serving build (code 2) to an unsubmitted production *draft* release must NOT mark the app live
    const prodDraftInternalServing = baseOverview({
      stores: {
        apple: null,
        play: {
          _id: "ps_4" as never,
          store: "play",
          state: {
            kind: "connected",
            identifier: "dev.disposabl.orbit",
            externalId: "dev.disposabl.orbit",
            snapshotJson: JSON.stringify({
              fetchedAt: Date.now(),
              packageName: "dev.disposabl.orbit",
              details: { defaultLanguage: "en-US" },
              listings: [],
              media: [],
              tracks: [
                { track: "internal", releases: [{ status: "completed", versionCodes: ["2"], releaseNotes: [] }] },
                { track: "production", releases: [{ status: "draft", versionCodes: ["2"], releaseNotes: [] }] },
              ],
              bundles: [],
              monetizationSummary: { subscriptionCount: 0, inAppProductCount: 0 },
              servingReleases: [{ versionCodes: ["2"] }],
            }),
            syncedAt: Date.now(),
          },
          updatedAt: Date.now(),
        },
      },
    });
    expect(buildStorePreviewModel(prodDraftInternalServing, "play").isLive).toBe(false);
  });
});

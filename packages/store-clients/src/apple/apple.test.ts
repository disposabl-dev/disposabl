import { afterEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import {
  AppleApiError,
  applyAppleChanges,
  assertAppleOk,
  fetchFullAppleAppSnapshot,
  performAppleStoreAction,
  validateAppleCredentials,
} from "./index";

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const TEST_PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const TEST_CREDS = {
  issuerId: "11111111-1111-1111-1111-111111111111",
  keyId: "TESTKEY123",
  privateKeyPem: TEST_PEM,
};

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json",
      "X-Rate-Limit": "user-hour-lim:3600;user-hour-rem:3592;",
      ...headers,
    },
  });
}

describe("Apple App Store Connect 4.6.1 typed openapi-fetch client", () => {
  test("validates credentials, sends ES256 JWT, parses apps and X-Rate-Limit", async () => {
    const seenAuthHeaders: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      seenAuthHeaders.push(req.headers.get("Authorization") ?? "");
      return jsonResponse({
        data: [
          {
            type: "apps",
            id: "6740000001",
            attributes: {
              name: "Disposabl",
              bundleId: "dev.disposabl.mobile",
              sku: "DISPOSABL",
              primaryLocale: "en-US",
            },
            relationships: {
              appStoreVersions: { data: [{ type: "appStoreVersions", id: "ver-live-1" }] },
            },
          },
        ],
        included: [
          {
            type: "appStoreVersions",
            id: "ver-live-1",
            attributes: {
              platform: "IOS",
              versionString: "1.2.0",
              appVersionState: "READY_FOR_DISTRIBUTION",
            },
          },
        ],
      });
    }) as typeof fetch;

    const res = await validateAppleCredentials(TEST_CREDS);
    expect(res.ok).toBe(true);
    expect(res.empty).toBe(false);
    expect(res.rateLimit?.userHourRemaining).toBe(3592);
    expect(res.apps).toHaveLength(1);
    expect(res.apps[0]?.bundleId).toBe("dev.disposabl.mobile");
    expect(res.apps[0]?.liveVersion).toBe("1.2.0");
    expect(seenAuthHeaders[0]?.startsWith("Bearer eyJ")).toBe(true);
  });

  test("returns clear NOT_AUTHORIZED error with IAP-key hint on HTTP 401", async () => {
    globalThis.fetch = (async () =>
      jsonResponse(
        {
          errors: [
            {
              status: "401",
              code: "NOT_AUTHORIZED",
              title: "Authentication credentials are missing or invalid.",
              detail: "Invalid bearer token.",
            },
          ],
        },
        401,
      )) as unknown as typeof fetch;

    const res = await validateAppleCredentials(TEST_CREDS);
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("NOT_AUTHORIZED");
    expect(res.errorMessage).toContain("In-App Purchase key");
  });

  test("fetches full 4.6.1 snapshot including retentionMessages, ageRating, screenshots & applies mixed live/locked changes", async () => {
    const patchedBodies: Array<{ url: string; body: unknown }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (req.method === "PATCH") {
        patchedBodies.push({ url: url.pathname, body: await req.json() });
        return jsonResponse({ data: { type: "appStoreVersionLocalizations", id: "vl-1" } });
      }
      if (url.pathname === "/v1/apps/6740000001") {
        return jsonResponse({
          data: {
            type: "apps",
            id: "6740000001",
            attributes: {
              name: "Disposabl",
              bundleId: "dev.disposabl.mobile",
              sku: "DISPOSABL",
              primaryLocale: "en-US",
              groupPurchaseInvitationMode: "DEVELOPER_HOSTED",
            },
          },
        });
      }
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        // Apple ASC API rejects repeated include= parameters with HTTP 400; must be comma-separated.
        const includeParams = url.searchParams.getAll("include");
        expect(includeParams).toHaveLength(1);
        expect(includeParams[0]).toContain("appInfoLocalizations,ageRatingDeclaration");
        return jsonResponse({
          data: [
            {
              type: "appInfos",
              id: "info-1",
              attributes: { state: "READY_FOR_DISTRIBUTION", brazilAgeRatingV2: "L" },
              relationships: {
                appInfoLocalizations: { data: [{ type: "appInfoLocalizations", id: "ail-1" }] },
                ageRatingDeclaration: { data: { type: "ageRatingDeclarations", id: "age-1" } },
              },
            },
          ],
          included: [
            {
              type: "appInfoLocalizations",
              id: "ail-1",
              attributes: { locale: "en-US", name: "Disposabl", subtitle: "Ship apps fast" },
            },
            {
              type: "ageRatingDeclarations",
              id: "age-1",
              attributes: { advertising: false, ageAssurance: false },
            },
          ],
        });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        const includeParams = url.searchParams.getAll("include");
        expect(includeParams).toHaveLength(1);
        expect(includeParams[0]).toContain("appStoreVersionLocalizations,appStoreReviewDetail");
        return jsonResponse({
          data: [
            {
              type: "appStoreVersions",
              id: "ver-1",
              attributes: {
                platform: "IOS",
                versionString: "1.2.0",
                appVersionState: "READY_FOR_DISTRIBUTION",
              },
              relationships: {
                appStoreVersionLocalizations: {
                  data: [{ type: "appStoreVersionLocalizations", id: "vl-1" }],
                },
              },
            },
          ],
          included: [
            {
              type: "appStoreVersionLocalizations",
              id: "vl-1",
              attributes: {
                locale: "en-US",
                promotionalText: "Old promo",
                description: "Old desc",
              },
            },
          ],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-1/appStoreVersionLocalizations") {
        return jsonResponse({
          data: [
            {
              type: "appStoreVersionLocalizations",
              id: "vl-1",
              attributes: { locale: "en-US", promotionalText: "Old promo" },
            },
          ],
        });
      }
      if (url.pathname === "/v1/appStoreVersionLocalizations/vl-1/appScreenshotSets") {
        return jsonResponse({
          data: [
            {
              type: "appScreenshotSets",
              id: "set-1",
              attributes: { screenshotDisplayType: "APP_IPHONE_67" },
              relationships: { appScreenshots: { data: [{ type: "appScreenshots", id: "ss-1" }] } },
            },
          ],
          included: [
            {
              type: "appScreenshots",
              id: "ss-1",
              attributes: {
                fileName: "home.png",
                fileSize: 12345,
                imageAsset: { templateUrl: "https://cdn.example/{w}x{h}.{f}", width: 1290, height: 2796 },
              },
            },
          ],
        });
      }
      if (url.pathname === "/v1/apps/6740000001/retentionMessages") {
        return jsonResponse({ data: [{ type: "retentionMessages", id: "ret-1" }] });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const snap = await fetchFullAppleAppSnapshot(TEST_CREDS, "6740000001");
    expect(snap.apiVersion).toBe("4.6.1");
    expect(snap.app.groupPurchaseInvitationMode).toBe("DEVELOPER_HOSTED");
    expect(snap.monetizationSummary.retentionMessageCount).toBe(1);
    expect(snap.media).toHaveLength(1);
    expect(snap.media[0]?.sourceUrl).toBe("https://cdn.example/1290x2796.png");

    // Apply mixed change set against READY_FOR_SALE version:
    // promotionalText applies immediately; description is held in waitingForReleaseIds!
    const applyRes = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "item-promo",
          fieldKey: "versionLocalization.promotionalText",
          locale: "en-US",
          afterValue: "New live promo",
        },
        {
          changeItemId: "item-desc",
          fieldKey: "versionLocalization.description",
          locale: "en-US",
          afterValue: "New locked desc",
        },
      ],
    });
    expect(applyRes.appliedIds).toEqual(["item-promo"]);
    expect(applyRes.waitingForReleaseIds).toEqual(["item-desc"]);
    expect(applyRes.failedItems).toHaveLength(0);
    expect(patchedBodies).toHaveLength(1);
    expect(patchedBodies[0]?.url).toBe("/v1/appStoreVersionLocalizations/vl-1");
  });

  test("assertAppleOk throws on empty-body HTTP errors and fetchFullAppleAppSnapshot fails fast & ranks appInfos", async () => {
    expect(() =>
      assertAppleOk({
        data: undefined,
        error: "",
        response: new Response(null, { status: 502 }),
      }),
    ).toThrow(AppleApiError);

    // Fail-fast when /appInfos returns 400
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/v1/apps/6740000001") {
        return jsonResponse({ data: { type: "apps", id: "6740000001", attributes: { name: "Disposabl" } } });
      }
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ errors: [{ status: "400", code: "PARAMETER_ERROR", title: "Bad query" }] }, 400);
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    await expect(fetchFullAppleAppSnapshot(TEST_CREDS, "6740000001")).rejects.toThrow(AppleApiError);

    // Ranks editable > live > replaced appInfos
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/v1/apps/6740000001") {
        return jsonResponse({ data: { type: "apps", id: "6740000001", attributes: { name: "Disposabl" } } });
      }
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({
          data: [
            { type: "appInfos", id: "info-old", attributes: { state: "REPLACED_WITH_NEW_INFO" } },
            { type: "appInfos", id: "info-live", attributes: { state: "READY_FOR_DISTRIBUTION" } },
            { type: "appInfos", id: "info-draft", attributes: { state: "PREPARE_FOR_SUBMISSION" } },
          ],
          included: [],
        });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const snap = await fetchFullAppleAppSnapshot(TEST_CREDS, "6740000001");
    expect(snap.appInfos.map((i) => i.id)).toEqual(["info-draft", "info-live", "info-old"]);

    // Least-privilege key (403 on /builds & /reviewSubmissions) still syncs cleanly,
    // and empty-body 502 on PATCH inside applyAppleChanges records a failure instead of appliedIds.
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (req.method === "PATCH") {
        return new Response(null, { status: 502 });
      }
      if (url.pathname === "/v1/builds" || url.pathname.endsWith("/reviewSubmissions")) {
        return jsonResponse({ errors: [{ status: "403", code: "FORBIDDEN", title: "Forbidden" }] }, 403);
      }
      if (url.pathname === "/v1/apps/6740000001") {
        return jsonResponse({ data: { type: "apps", id: "6740000001", attributes: { name: "Disposabl" } } });
      }
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "READY_FOR_DISTRIBUTION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [
            {
              type: "appStoreVersions",
              id: "ver-1",
              attributes: { platform: "IOS", versionString: "1.2.0", appVersionState: "READY_FOR_DISTRIBUTION" },
              relationships: { appStoreVersionLocalizations: { data: [{ type: "appStoreVersionLocalizations", id: "vl-1" }] } },
            },
          ],
          included: [{ type: "appStoreVersionLocalizations", id: "vl-1", attributes: { locale: "en-US" } }],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-1/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-1", attributes: { locale: "en-US" } }] });
      }
      if (url.pathname === "/v1/appStoreVersionLocalizations/vl-1/appPreviewSets") {
        return jsonResponse({
          data: [{ type: "appPreviewSets", id: "pset-1", attributes: { previewType: "IPHONE_67" }, relationships: { appPreviews: { data: [{ type: "appPreviews", id: "pv-1" }] } } }],
          included: [{ type: "appPreviews", id: "pv-1", attributes: { fileName: "demo.mp4", previewFrameImage: { image: { templateUrl: "https://cdn.example/{w}x{h}.{f}", width: 886, height: 1920 } } } }],
        });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const mktSnap = await fetchFullAppleAppSnapshot(TEST_CREDS, "6740000001");
    expect(mktSnap.builds).toEqual([]);
    expect(mktSnap.media.find((m) => m.kind === "preview")?.previewImageUrl).toBe(
      "https://cdn.example/886x1920.png",
    );

    const failPatch = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [{ changeItemId: "item-502", fieldKey: "versionLocalization.promotionalText", locale: "en-US", afterValue: "Hi" }],
    });
    expect(failPatch.appliedIds).toEqual([]);
    expect(failPatch.failedItems).toHaveLength(1);
    expect(failPatch.failedItems[0]?.changeItemId).toBe("item-502");
  });

  test("media replace uploads replacement BEFORE deleting old asset, and supports newly created localization in same draft", async () => {
    const ops: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      ops.push(`${req.method} ${url.pathname}`);

      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [
            {
              type: "appStoreVersions",
              id: "ver-edit",
              attributes: { platform: "IOS", versionString: "1.3.0", appVersionState: "PREPARE_FOR_SUBMISSION" },
            },
          ],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-edit/appStoreVersionLocalizations") {
        return jsonResponse({
          data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }],
        });
      }
      if (req.method === "POST" && url.pathname === "/v1/appStoreVersionLocalizations") {
        return jsonResponse({
          data: { type: "appStoreVersionLocalizations", id: "vl-fr", attributes: { locale: "fr-FR" } },
        });
      }
      if (url.pathname.endsWith("/appScreenshotSets")) {
        return jsonResponse({
          data: [
            {
              type: "appScreenshotSets",
              id: "set-fr",
              attributes: { screenshotDisplayType: "APP_IPHONE_67" },
              relationships: { appScreenshots: { data: [{ type: "appScreenshots", id: "ss-old" }] } },
            },
          ],
          included: [{ type: "appScreenshots", id: "ss-old" }],
        });
      }
      if (req.method === "POST" && url.pathname === "/v1/appScreenshots") {
        return jsonResponse({
          data: {
            type: "appScreenshots",
            id: "ss-new",
            attributes: { uploadOperations: [] },
          },
        });
      }
      if (req.method === "PATCH" && url.pathname === "/v1/appScreenshots/ss-new") {
        return jsonResponse({ data: { type: "appScreenshots", id: "ss-new" } });
      }
      if (req.method === "DELETE" && url.pathname === "/v1/appScreenshots/ss-old") {
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    // 1. Invalid display type on replace must NOT call DELETE on the live asset
    const badReplace = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "bad-replace",
          fieldKey: "media.screenshot",
          locale: "en-US",
          mediaOp: "replace",
          displayType: "NOT_A_VALID_DISPLAY_TYPE",
          externalMediaId: "ss-old",
          mediaBytes: new Uint8Array([1, 2, 3, 4]),
        },
      ],
    });
    expect(badReplace.failedItems).toHaveLength(1);
    expect(ops.some((o) => o.startsWith("DELETE "))).toBe(false);

    // 2. Creating fr-FR localization + replacing screenshot in same draft uploads+commits BEFORE deleting ss-old
    ops.length = 0;
    const goodReplace = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "loc-fr",
          fieldKey: "versionLocalization.description",
          locale: "fr-FR",
          afterValue: "Description en français",
        },
        {
          changeItemId: "media-fr",
          fieldKey: "media.screenshot",
          locale: "fr-FR",
          mediaOp: "replace",
          displayType: "APP_IPHONE_67",
          externalMediaId: "ss-old",
          mediaBytes: new Uint8Array([1, 2, 3, 4]),
        },
      ],
    });
    expect(goodReplace.failedItems).toEqual([]);
    expect(goodReplace.appliedIds).toEqual(["loc-fr", "media-fr"]);
    const commitIdx = ops.indexOf("PATCH /v1/appScreenshots/ss-new");
    const deleteIdx = ops.indexOf("DELETE /v1/appScreenshots/ss-old");
    expect(commitIdx).toBeGreaterThan(-1);
    expect(deleteIdx).toBeGreaterThan(commitIdx);
  });

  test("performAppleStoreAction rejects cross-app versionId and reviewSubmissionId before mutating", async () => {
    const mutated: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (req.method !== "GET") mutated.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/v1/appStoreVersions/ver-other") {
        return jsonResponse({
          data: {
            type: "appStoreVersions",
            id: "ver-other",
            relationships: { app: { data: { type: "apps", id: "9999999999" } } },
          },
        });
      }
      if (url.pathname === "/v1/reviewSubmissions/sub-other") {
        return jsonResponse({
          data: {
            type: "reviewSubmissions",
            id: "sub-other",
            relationships: { app: { data: { type: "apps", id: "9999999999" } } },
          },
        });
      }
      return jsonResponse({ data: [] });
    }) as typeof fetch;

    await expect(
      performAppleStoreAction(TEST_CREDS, "6740000001", {
        type: "release_now",
        versionId: "ver-other",
      }),
    ).rejects.toThrow("does not belong to linked Apple app");

    await expect(
      performAppleStoreAction(TEST_CREDS, "6740000001", {
        type: "cancel_submission",
        reviewSubmissionId: "sub-other",
      }),
    ).rejects.toThrow("does not belong to linked Apple app");

    expect(mutated).toEqual([]);
  });

  test("applyAppleChanges blocks cross-app media delete and preserves appliedIds if review submission fails", async () => {
    const deletes: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (req.method === "DELETE") deletes.push(url.pathname);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-edit", attributes: { platform: "IOS", versionString: "1.3.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-edit/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }] });
      }
      if (url.pathname.endsWith("/appScreenshotSets")) {
        return jsonResponse({
          data: [{ type: "appScreenshotSets", id: "set-1", attributes: { screenshotDisplayType: "APP_IPHONE_67" }, relationships: { appScreenshots: { data: [{ type: "appScreenshots", id: "ss-owned" }] } } }],
          included: [{ type: "appScreenshots", id: "ss-owned" }],
        });
      }
      if (req.method === "PATCH" && url.pathname === "/v1/appStoreVersionLocalizations/vl-en") {
        return jsonResponse({ data: { type: "appStoreVersionLocalizations", id: "vl-en" } });
      }
      if (req.method === "POST" && url.pathname === "/v1/reviewSubmissions") {
        return jsonResponse({ errors: [{ status: "409", code: "STATE_ERROR", title: "Review submission blocked" }] }, 409);
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    // 1. Foreign screenshot ID cannot be deleted
    const foreignDelete = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [{ changeItemId: "del-foreign", fieldKey: "media.screenshot", locale: "en-US", mediaOp: "delete", externalMediaId: "ss-foreign-app" }],
    });
    expect(foreignDelete.appliedIds).toEqual([]);
    expect(foreignDelete.failedItems[0]?.error).toContain("does not belong to active version");
    expect(deletes).toEqual([]);

    // 2. Failing reviewSubmission preserves appliedIds and surfaces reviewSubmissionError
    const savedButReviewFailed = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      submitForReview: true,
      items: [{ changeItemId: "edit-1", fieldKey: "versionLocalization.description", locale: "en-US", afterValue: "Updated copy" }],
    });
    expect(savedButReviewFailed.appliedIds).toEqual(["edit-1"]);
    expect(savedButReviewFailed.failedItems).toEqual([]);
    expect(savedButReviewFailed.reviewSubmissionError).toContain("Review submission blocked");
  });

  test("applyAppleChanges avoids orphan reviewSubmissions on non-editable version, recovers from transient media-ownership GET error, and reuses reviewSubmissionId on review.submit retry", async () => {
    // 1. Non-editable live version with submitForReview must NOT emit POST /v1/reviewSubmissions
    const nonEditOps: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      nonEditOps.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "READY_FOR_DISTRIBUTION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-live", attributes: { platform: "IOS", versionString: "1.2.0", appVersionState: "READY_FOR_DISTRIBUTION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-live/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-live", attributes: { locale: "en-US" } }] });
      }
      if (req.method === "PATCH" && url.pathname === "/v1/appStoreVersionLocalizations/vl-live") {
        return jsonResponse({ data: { type: "appStoreVersionLocalizations", id: "vl-live" } });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const liveRes = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      submitForReview: true,
      items: [{ changeItemId: "promo", fieldKey: "versionLocalization.promotionalText", locale: "en-US", afterValue: "Promo text" }],
    });
    expect(liveRes.appliedIds).toEqual(["promo"]);
    expect(liveRes.reviewSubmissionId).toBeUndefined();
    expect(liveRes.reviewSubmissionError).toContain("requires an editable App Store version");
    expect(nonEditOps.some((o) => o === "POST /v1/reviewSubmissions")).toBe(false);

    // 2. Transient 503 on appScreenshotSets does NOT poison ownership cache for subsequent item
    let setCalls = 0;
    const deletedPaths: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-edit", attributes: { platform: "IOS", versionString: "1.3.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-edit/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }] });
      }
      if (url.pathname.endsWith("/appScreenshotSets")) {
        setCalls++;
        if (setCalls === 1) {
          return jsonResponse({ errors: [{ status: "503", title: "Temporary unavailable" }] }, 503);
        }
        return jsonResponse({
          data: [{ type: "appScreenshotSets", id: "set-1", attributes: { screenshotDisplayType: "APP_IPHONE_67" }, relationships: { appScreenshots: { data: [{ type: "appScreenshots", id: "ss-2" }] } } }],
          included: [{ type: "appScreenshots", id: "ss-2" }],
        });
      }
      if (req.method === "DELETE" && url.pathname === "/v1/appScreenshots/ss-2") {
        deletedPaths.push(url.pathname);
        return new Response(null, { status: 204 });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const retryOwnRes = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        { changeItemId: "del-1", fieldKey: "media.screenshot", locale: "en-US", mediaOp: "delete", externalMediaId: "ss-1" },
        { changeItemId: "del-2", fieldKey: "media.screenshot", locale: "en-US", mediaOp: "delete", externalMediaId: "ss-2" },
      ],
    });
    expect(retryOwnRes.failedItems.map((f) => f.changeItemId)).toEqual(["del-1"]);
    expect(retryOwnRes.appliedIds).toEqual(["del-2"]);
    expect(deletedPaths).toEqual(["/v1/appScreenshots/ss-2"]);

    // 3. review.submit retry reuses saved reviewSubmissionId without duplicate POST /v1/reviewSubmissions
    const reviewOps: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      reviewOps.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-edit", attributes: { platform: "IOS", versionString: "1.3.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-edit/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }] });
      }
      if (req.method === "GET" && url.pathname === "/v1/reviewSubmissions/rs-saved") {
        return jsonResponse({
          data: {
            type: "reviewSubmissions",
            id: "rs-saved",
            attributes: { state: "READY_FOR_REVIEW" },
            relationships: {
              app: { data: { type: "apps", id: "6740000001" } },
              appStoreVersionForReview: { data: { type: "appStoreVersions", id: "ver-edit" } },
            },
          },
          included: [],
        });
      }
      if (req.method === "PATCH" && url.pathname === "/v1/reviewSubmissions/rs-saved") {
        return jsonResponse({ data: { type: "reviewSubmissions", id: "rs-saved" } });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const retrySubRes = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "retry-sub",
          fieldKey: "review.submit",
          afterValue: JSON.stringify({ versionId: "ver-edit", reviewSubmissionId: "rs-saved" }),
        },
      ],
    });
    expect(retrySubRes.appliedIds).toEqual(["retry-sub"]);
    expect(retrySubRes.reviewSubmissionId).toBe("rs-saved");
    expect(retrySubRes.reviewSubmissionError).toBeUndefined();
    expect(reviewOps).not.toContain("POST /v1/reviewSubmissions");
    expect(reviewOps).not.toContain("POST /v1/reviewSubmissionItems");
    expect(reviewOps).toContain("PATCH /v1/reviewSubmissions/rs-saved");

    // 4. Transient 503 on GET /v1/reviewSubmissions/rs-saved preserves reviewSubmissionId
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-edit", attributes: { platform: "IOS", versionString: "1.3.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-edit/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }] });
      }
      if (req.method === "GET" && url.pathname === "/v1/reviewSubmissions/rs-saved") {
        return jsonResponse({ errors: [{ status: "503", title: "Temporary outage" }] }, 503);
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const transientSubErr = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "retry-sub",
          fieldKey: "review.submit",
          afterValue: JSON.stringify({ versionId: "ver-edit", reviewSubmissionId: "rs-saved" }),
        },
      ],
    });
    expect(transientSubErr.reviewSubmissionId).toBe("rs-saved");
    expect(transientSubErr.reviewSubmissionError).toContain("Temporary outage");

    // 5. After PATCH timeout moved version to WAITING_FOR_REVIEW (non-editable), review.submit retry still checks GET and succeeds
    const timeoutRecoveryOps: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      timeoutRecoveryOps.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "WAITING_FOR_REVIEW" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-wfr", attributes: { platform: "IOS", versionString: "1.3.0", appVersionState: "WAITING_FOR_REVIEW" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-wfr/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }] });
      }
      if (req.method === "GET" && url.pathname === "/v1/reviewSubmissions/rs-saved") {
        return jsonResponse({
          data: {
            type: "reviewSubmissions",
            id: "rs-saved",
            attributes: { state: "WAITING_FOR_REVIEW" },
            relationships: {
              app: { data: { type: "apps", id: "6740000001" } },
            },
          },
          included: [],
        });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const recovered = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "retry-sub",
          fieldKey: "review.submit",
          afterValue: JSON.stringify({ versionId: "ver-wfr", reviewSubmissionId: "rs-saved" }),
        },
      ],
    });
    expect(recovered.appliedIds).toEqual(["retry-sub"]);
    expect(recovered.waitingForReleaseIds).toEqual([]);
    expect(recovered.reviewSubmissionId).toBe("rs-saved");
    expect(recovered.reviewSubmissionError).toBeUndefined();
    expect(timeoutRecoveryOps).toContain("GET /v1/reviewSubmissions/rs-saved");
    expect(timeoutRecoveryOps).not.toContain("PATCH /v1/reviewSubmissions/rs-saved");

    // 6. Stale COMPLETE reviewSubmissionId on a NEW editable version creates and submits a fresh submission
    const newVerOps: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      newVerOps.push(`${req.method} ${url.pathname}`);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-140", attributes: { platform: "IOS", versionString: "1.4.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-140/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-140", attributes: { locale: "en-US" } }] });
      }
      if (req.method === "GET" && url.pathname === "/v1/reviewSubmissions/rs-old-130") {
        return jsonResponse({
          data: {
            type: "reviewSubmissions",
            id: "rs-old-130",
            attributes: { state: "COMPLETE" },
            relationships: {
              app: { data: { type: "apps", id: "6740000001" } },
              appStoreVersionForReview: { data: { type: "appStoreVersions", id: "ver-130" } },
            },
          },
          included: [],
        });
      }
      if (req.method === "POST" && url.pathname === "/v1/reviewSubmissions") {
        return jsonResponse({ data: { type: "reviewSubmissions", id: "rs-new-140" } });
      }
      if (req.method === "POST" && url.pathname === "/v1/reviewSubmissionItems") {
        return jsonResponse({ data: { type: "reviewSubmissionItems", id: "rsi-140" } });
      }
      if (req.method === "PATCH" && url.pathname === "/v1/reviewSubmissions/rs-new-140") {
        return jsonResponse({ data: { type: "reviewSubmissions", id: "rs-new-140" } });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const freshSubRes = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "retry-stale",
          fieldKey: "review.submit",
          afterValue: JSON.stringify({ versionId: "ver-130", reviewSubmissionId: "rs-old-130" }),
        },
      ],
    });
    expect(freshSubRes.reviewSubmissionId).toBe("rs-new-140");
    expect(freshSubRes.appliedIds).toEqual(["retry-stale"]);
    expect(newVerOps).toContain("POST /v1/reviewSubmissions");
    expect(newVerOps).toContain("PATCH /v1/reviewSubmissions/rs-new-140");

    // 7. Misspelled category fails explicitly (never PATCHes secondaryCategory), and missing mediaBytes fails explicitly
    const patchCalls: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (req.method === "PATCH") patchCalls.push(url.pathname);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "PREPARE_FOR_SUBMISSION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [{ type: "appStoreVersions", id: "ver-140", attributes: { platform: "IOS", versionString: "1.4.0", appVersionState: "PREPARE_FOR_SUBMISSION" } }],
          included: [],
        });
      }
      if (url.pathname === "/v1/appStoreVersions/ver-140/appStoreVersionLocalizations") {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-140", attributes: { locale: "en-US" } }] });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const badItemsRes = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        { changeItemId: "typo-cat", fieldKey: "appInfo.primaryCatgory", afterValue: "WEATHER" },
        { changeItemId: "missing-img", fieldKey: "media.screenshot", locale: "en-US", mediaOp: "upload", displayType: "APP_IPHONE_67" },
      ],
    });
    expect(badItemsRes.appliedIds).toEqual([]);
    expect(badItemsRes.failedItems.map((f) => f.changeItemId).sort()).toEqual(["missing-img", "typo-cat"]);
    expect(patchCalls).toEqual([]);

    // 8. pollAppleStatus reads phasedReleaseState so ACTIVE phased release stays rolling_out
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/v1/appStoreVersions/ver-phased") {
        return jsonResponse({
          data: {
            type: "appStoreVersions",
            id: "ver-phased",
            attributes: { appVersionState: "READY_FOR_DISTRIBUTION" },
          },
          included: [
            {
              type: "appStoreVersionPhasedReleases",
              id: "pr-1",
              attributes: { phasedReleaseState: "ACTIVE" },
            },
          ],
        });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const { pollAppleStatus } = await import("./index");
    const { mapAppleVersionAndPhasedReleaseToLifecycle } = await import("../policies");
    const polled = await pollAppleStatus(TEST_CREDS, {
      appId: "6740000001",
      versionId: "ver-phased",
    });
    expect(polled.phasedReleaseState).toBe("ACTIVE");
    expect(
      mapAppleVersionAndPhasedReleaseToLifecycle(polled.versionState, polled.phasedReleaseState),
    ).toBe("rolling_out");

    // 9. Valid IN_REVIEW retry (v1.1 IN_REVIEW while v1.0 is live) matches v1.1 and recovers cleanly
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      if (url.pathname === "/v1/apps/6740000001/appInfos") {
        return jsonResponse({ data: [{ type: "appInfos", id: "info-1", attributes: { state: "READY_FOR_DISTRIBUTION" } }], included: [] });
      }
      if (url.pathname === "/v1/apps/6740000001/appStoreVersions") {
        return jsonResponse({
          data: [
            { type: "appStoreVersions", id: "ver-100", attributes: { platform: "IOS", versionString: "1.0.0", appVersionState: "READY_FOR_DISTRIBUTION" } },
            { type: "appStoreVersions", id: "ver-110", attributes: { platform: "IOS", versionString: "1.1.0", appVersionState: "IN_REVIEW" } },
          ],
          included: [],
        });
      }
      if (url.pathname.endsWith("/appStoreVersionLocalizations")) {
        return jsonResponse({ data: [{ type: "appStoreVersionLocalizations", id: "vl-en", attributes: { locale: "en-US" } }] });
      }
      if (req.method === "GET" && url.pathname === "/v1/reviewSubmissions/rs-110") {
        return jsonResponse({
          data: {
            type: "reviewSubmissions",
            id: "rs-110",
            attributes: { state: "IN_REVIEW" },
            relationships: {
              app: { data: { type: "apps", id: "6740000001" } },
              appStoreVersionForReview: { data: { type: "appStoreVersions", id: "ver-110" } },
            },
          },
          included: [],
        });
      }
      return jsonResponse({ data: [], included: [] });
    }) as typeof fetch;

    const inReviewRetry = await applyAppleChanges(TEST_CREDS, {
      appId: "6740000001",
      platform: "IOS",
      items: [
        {
          changeItemId: "retry-110",
          fieldKey: "review.submit",
          afterValue: JSON.stringify({ versionId: "ver-110", reviewSubmissionId: "rs-110" }),
        },
      ],
    });
    expect(inReviewRetry.appliedIds).toEqual(["retry-110"]);
    expect(inReviewRetry.reviewSubmissionId).toBe("rs-110");
    expect(inReviewRetry.targetVersionId).toBe("ver-110");
    expect(inReviewRetry.targetVersionState).toBe("IN_REVIEW");

    // 10. phased_release action without phasedReleaseId PATCHes existing linkedPrId instead of POSTing a duplicate
    const prOps: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(input, init);
      const url = new URL(req.url);
      prOps.push(`${req.method} ${url.pathname}`);
      if (req.method === "GET" && url.pathname === "/v1/appStoreVersions/ver-100") {
        return jsonResponse({
          data: {
            type: "appStoreVersions",
            id: "ver-100",
            relationships: {
              app: { data: { type: "apps", id: "6740000001" } },
              appStoreVersionPhasedRelease: { data: { type: "appStoreVersionPhasedReleases", id: "pr-existing" } },
            },
          },
        });
      }
      if (req.method === "PATCH" && url.pathname === "/v1/appStoreVersionPhasedReleases/pr-existing") {
        return jsonResponse({ data: { type: "appStoreVersionPhasedReleases", id: "pr-existing" } });
      }
      return jsonResponse({ data: [] });
    }) as typeof fetch;

    const prRes = await performAppleStoreAction(TEST_CREDS, "6740000001", {
      type: "phased_release",
      versionId: "ver-100",
      state: "PAUSED",
    });
    expect(prRes.ok).toBe(true);
    expect(prOps).toContain("PATCH /v1/appStoreVersionPhasedReleases/pr-existing");
    expect(prOps).not.toContain("POST /v1/appStoreVersionPhasedReleases");
  });
});

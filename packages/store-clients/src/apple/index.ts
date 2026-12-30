import createClient, { type Client, type Middleware } from "openapi-fetch";
import { md5Hex, normalizePemPrivateKey, signAppleAscJwt } from "../crypto";
import {
  APPLE_EDITABLE_VERSION_STATES,
  APPLE_LIVE_STATES,
  isApplePhasedReleaseState,
  isApplePreviewType,
  isAppleScreenshotDisplayType,
  type AppleAppInfoState,
  type ApplePreviewType,
  type AppleReviewSubmissionState,
  type AppleScreenshotDisplayType,
  type AppleVersionState,
  type PublishSubjectType,
} from "../policies";
import type { components, paths } from "./openapi.generated";

export type ApplePaths = paths;
export type AppleSchemas = components["schemas"];
export type AppleClient = Client<paths>;

export interface AppleCredentials {
  issuerId: string;
  keyId: string;
  privateKeyPem: string;
}

export interface AppleRateLimitInfo {
  userHourLimit?: number;
  userHourRemaining?: number;
  rawHeader?: string;
}

export class AppleApiError extends Error {
  status: number;
  code?: string;
  title?: string;
  detail?: string;
  rateLimit?: AppleRateLimitInfo;

  constructor(
    message: string,
    opts: {
      status: number;
      code?: string;
      title?: string;
      detail?: string;
      rateLimit?: AppleRateLimitInfo;
    },
  ) {
    super(message);
    this.name = "AppleApiError";
    this.status = opts.status;
    this.code = opts.code;
    this.title = opts.title;
    this.detail = opts.detail;
    this.rateLimit = opts.rateLimit;
  }
}

export function parseAppleRateLimitHeader(header: string | null): AppleRateLimitInfo | undefined {
  if (!header) return undefined;
  const info: AppleRateLimitInfo = { rawHeader: header };
  for (const part of header.split(";")) {
    const [k, v] = part.split(":").map((s) => s.trim());
    if (!k || !v) continue;
    const num = Number(v);
    if (!Number.isFinite(num)) continue;
    if (k === "user-hour-lim") info.userHourLimit = num;
    if (k === "user-hour-rem") info.userHourRemaining = num;
  }
  return info;
}

function formatAppleErrorPayload(
  status: number,
  errorBody: unknown,
  rateLimit?: AppleRateLimitInfo,
): AppleApiError {
  const errObj = errorBody as {
    errors?: Array<{ status?: string; code?: string; title?: string; detail?: string }>;
  };
  const first = errObj?.errors?.[0];
  const code = first?.code;
  const title = first?.title;
  const detail = first?.detail;
  const message =
    [title, detail].filter(Boolean).join(": ") ||
    `App Store Connect API error (HTTP ${status})`;
  return new AppleApiError(message, { status, code, title, detail, rateLimit });
}

/**
 * Unwrap an openapi-fetch response or throw a structured AppleApiError.
 * Catches non-OK responses even when Apple/CDN returns an empty body (e.g. 429/502/503).
 */
export function assertAppleOk<T>(
  res: { data?: T; error?: unknown; response: Response },
  getLastRateLimit?: () => AppleRateLimitInfo | undefined,
): T {
  if (!res.response.ok || res.error !== undefined || res.data === undefined) {
    throw formatAppleErrorPayload(res.response.status, res.error, getLastRateLimit?.());
  }
  return res.data;
}

/**
 * Assert an openapi-fetch call succeeded when a 204 No Content response has no body (e.g. DELETE).
 */
export function assertAppleNoError(
  res: { error?: unknown; response: Response },
  getLastRateLimit?: () => AppleRateLimitInfo | undefined,
): void {
  if (!res.response.ok || res.error !== undefined) {
    throw formatAppleErrorPayload(res.response.status, res.error, getLastRateLimit?.());
  }
}

/**
 * Prefer non-deprecated Apple 4.6.1 `appVersionState`; only fall back to legacy `appStoreState`
 * if Apple omits `appVersionState` on an older record.
 */
function readAppleVersionState(
  attrs: AppleSchemas["AppStoreVersion"]["attributes"] | undefined,
): AppleVersionState | string | undefined {
  return attrs?.appVersionState ?? attrs?.appStoreState;
}

/**
 * Prefer non-deprecated Apple 4.6.1 `AppInfo.attributes.state`.
 */
function readAppleAppInfoState(
  attrs: AppleSchemas["AppInfo"]["attributes"] | undefined,
): AppleAppInfoState | string | undefined {
  return attrs?.state ?? attrs?.appStoreState;
}

export function createAppleClient(credentials: AppleCredentials): {
  client: AppleClient;
  getLastRateLimit: () => AppleRateLimitInfo | undefined;
} {
  let cachedToken: { jwt: string; expiresAt: number } | null = null;
  let lastRateLimit: AppleRateLimitInfo | undefined;

  const authMiddleware: Middleware = {
    async onRequest({ request }) {
      const now = Date.now();
      if (!cachedToken || now >= cachedToken.expiresAt - 60_000) {
        const jwt = await signAppleAscJwt({
          issuerId: credentials.issuerId,
          keyId: credentials.keyId,
          privateKeyPem: credentials.privateKeyPem,
          ttlSeconds: 900,
        });
        cachedToken = { jwt, expiresAt: now + 900_000 };
      }
      request.headers.set("Authorization", `Bearer ${cachedToken.jwt}`);
      if (!request.headers.has("Accept")) {
        request.headers.set("Accept", "application/json");
      }
      return request;
    },
    async onResponse({ response }) {
      const rl = parseAppleRateLimitHeader(response.headers.get("X-Rate-Limit"));
      if (rl) lastRateLimit = rl;
      return response;
    },
  };

  const client = createClient<paths>({
    baseUrl: "https://api.appstoreconnect.apple.com",
    // Apple App Store Connect API requires comma-separated array query params (explode: false),
    // e.g. include=appInfoLocalizations,ageRatingDeclaration — repeated keys fail with HTTP 400.
    querySerializer: {
      array: {
        style: "form",
        explode: false,
      },
    },
  });
  client.use(authMiddleware);

  return {
    client,
    getLastRateLimit: () => lastRateLimit,
  };
}

export function validateAppleCredentialFormat(credentials: AppleCredentials): string | null {
  if (!credentials.issuerId?.trim()) return "Issuer ID is required.";
  if (
    !/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
      credentials.issuerId.trim(),
    )
  ) {
    return "Issuer ID must be a valid UUID (from App Store Connect -> Users and Access -> Integrations).";
  }
  if (!credentials.keyId?.trim() || !/^[A-Z0-9]{8,12}$/i.test(credentials.keyId.trim())) {
    return "Key ID must be an 8-12 character alphanumeric identifier.";
  }
  try {
    normalizePemPrivateKey(credentials.privateKeyPem);
  } catch (err) {
    return err instanceof Error ? err.message : "Invalid .p8 private key.";
  }
  return null;
}

export interface DiscoveredAppleApp {
  store: "apple";
  externalId: string;
  bundleId: string;
  name: string;
  sku: string;
  primaryLocale: string;
  platforms: string[];
  liveVersion?: string;
  editableVersion?: string;
  iconUrl?: string;
}

export interface AppleValidationResult {
  ok: boolean;
  apps: DiscoveredAppleApp[];
  empty: boolean;
  rateLimit?: AppleRateLimitInfo;
  errorCode?: string;
  errorMessage?: string;
}

/**
 * Validate Apple App Store Connect API credentials and automatically discover
 * all accessible apps via typed OpenAPI 4.6.1 GET /v1/apps.
 */
export async function validateAppleCredentials(
  credentials: AppleCredentials,
): Promise<AppleValidationResult> {
  const formatErr = validateAppleCredentialFormat(credentials);
  if (formatErr) {
    return {
      ok: false,
      apps: [],
      empty: true,
      errorCode: "INVALID_FORMAT",
      errorMessage: formatErr,
    };
  }

  const { client, getLastRateLimit } = createAppleClient(credentials);
  try {
    const { data, error, response } = await client.GET("/v1/apps", {
      params: {
        query: {
          limit: 200,
          include: ["appStoreVersions"],
          "limit[appStoreVersions]": 50,
        },
      },
    });

    if (error || !data) {
      const apiErr = formatAppleErrorPayload(response.status, error, getLastRateLimit());
      const hint =
        response.status === 401
          ? " Verify your Issuer ID, Key ID, and that this is an App Store Connect API key (not an In-App Purchase key)."
          : "";
      return {
        ok: false,
        apps: [],
        empty: true,
        rateLimit: getLastRateLimit(),
        errorCode: apiErr.code ?? `HTTP_${response.status}`,
        errorMessage: `${apiErr.message}${hint}`,
      };
    }

    const versionById = new Map<string, AppleSchemas["AppStoreVersion"]>();
    for (const inc of data.included ?? []) {
      if (inc.type === "appStoreVersions") {
        versionById.set(inc.id, inc);
      }
    }

    const apps: DiscoveredAppleApp[] = (data.data ?? []).map((app) => {
      const attrs = app.attributes;
      const versionRefs = app.relationships?.appStoreVersions?.data ?? [];
      const versions = versionRefs
        .map((r) => versionById.get(r.id))
        .filter((v): v is AppleSchemas["AppStoreVersion"] => Boolean(v));
      const platforms = Array.from(
        new Set(
          versions
            .map((v) => v.attributes?.platform)
            .filter((p): p is NonNullable<typeof p> => Boolean(p)),
        ),
      );
      const liveVer = versions.find((v) => APPLE_LIVE_STATES.has(readAppleVersionState(v.attributes) ?? ""));
      const editVer = versions.find((v) =>
        APPLE_EDITABLE_VERSION_STATES.has(readAppleVersionState(v.attributes) ?? ""),
      );

      return {
        store: "apple" as const,
        externalId: app.id,
        bundleId: attrs?.bundleId ?? "",
        name: attrs?.name ?? attrs?.bundleId ?? app.id,
        sku: attrs?.sku ?? "",
        primaryLocale: attrs?.primaryLocale ?? "en-US",
        platforms: platforms.length > 0 ? platforms : ["IOS"],
        liveVersion: liveVer?.attributes?.versionString,
        editableVersion: editVer?.attributes?.versionString,
      };
    });

    return {
      ok: true,
      apps,
      empty: apps.length === 0,
      rateLimit: getLastRateLimit(),
    };
  } catch (err) {
    return {
      ok: false,
      apps: [],
      empty: true,
      rateLimit: getLastRateLimit(),
      errorCode: "NETWORK_OR_SIGNING_ERROR",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface AppleMediaAssetSnapshot {
  id: string;
  setId: string;
  kind: "screenshot" | "preview";
  displayType: string;
  locale: string;
  platform: string;
  versionId: string;
  fileName: string;
  fileSize?: number;
  width?: number;
  height?: number;
  sourceUrl?: string;
  previewImageUrl?: string;
  videoUrl?: string;
  checksum?: string;
  deliveryState?: string;
  position: number;
}

export interface AppleVersionLocalizationSnapshot {
  id: string;
  locale: string;
  description?: string;
  keywords?: string;
  promotionalText?: string;
  whatsNew?: string;
  supportUrl?: string;
  marketingUrl?: string;
}

export interface AppleVersionSnapshot {
  id: string;
  platform: string;
  versionString: string;
  state: string;
  copyright?: string;
  releaseType?: string;
  earliestReleaseDate?: string;
  reviewType?: string;
  downloadable?: boolean;
  createdDate?: string;
  isEditable: boolean;
  isLive: boolean;
  buildId?: string;
  buildVersion?: string;
  localizations: AppleVersionLocalizationSnapshot[];
  reviewDetail?: {
    id: string;
    contactFirstName?: string;
    contactLastName?: string;
    contactPhone?: string;
    contactEmail?: string;
    demoAccountName?: string;
    demoAccountPassword?: string;
    demoAccountRequired?: boolean;
    notes?: string;
  };
  phasedRelease?: {
    id: string;
    phasedReleaseState?: string;
    startDate?: string;
    currentDayNumber?: number;
    totalPauseDuration?: number;
  };
}

export interface AppleAppInfoSnapshot {
  id: string;
  state?: string;
  appStoreState?: string;
  appStoreAgeRating?: string;
  brazilAgeRatingV2?: string;
  primaryCategoryId?: string;
  secondaryCategoryId?: string;
  ageRatingDeclarationId?: string;
  ageRatingAttributes?: Record<string, unknown>;
  localizations: Array<{
    id: string;
    locale: string;
    name?: string;
    subtitle?: string;
    privacyPolicyUrl?: string;
    privacyChoicesUrl?: string;
    privacyPolicyText?: string;
  }>;
}

export interface AppleFullSnapshot {
  fetchedAt: number;
  apiVersion: "4.6.1";
  rateLimit?: AppleRateLimitInfo;
  app: {
    id: string;
    name: string;
    bundleId: string;
    sku: string;
    primaryLocale: string;
    contentRightsDeclaration?: string;
    accessibilityUrl?: string;
    streamlinedPurchasingEnabled?: boolean;
    groupPurchaseInvitationMode?: string;
    isOrEverWasMadeForKids?: boolean;
    iconUrl?: string;
  };
  appInfos: AppleAppInfoSnapshot[];
  versions: AppleVersionSnapshot[];
  media: AppleMediaAssetSnapshot[];
  builds: Array<{
    id: string;
    version: string;
    appVersion?: string;
    platform?: string;
    processingState?: string;
    uploadedDate?: string;
    expired?: boolean;
    iconUrl?: string;
  }>;
  reviewSubmissions: Array<{
    id: string;
    platform?: string;
    state?: string;
    submittedDate?: string;
    subjectTypes?: PublishSubjectType[];
    itemCount?: number;
  }>;
  recentCustomerReviews?: Array<{
    id: string;
    rating?: number;
    title?: string;
    body?: string;
    reviewerNickname?: string;
    createdDate?: string;
    territory?: string;
  }>;
  monetizationSummary: {
    inAppPurchaseCount: number;
    subscriptionGroupCount: number;
    retentionMessageCount: number;
    appEventCount: number;
    customProductPageCount: number;
    availableTerritoryCount?: number;
  };
}

function expandAppleImageTemplate(
  asset: { templateUrl?: string; width?: number; height?: number } | undefined,
): string | undefined {
  if (!asset?.templateUrl) return undefined;
  const w = asset.width ?? 1024;
  const h = asset.height ?? 1024;
  return asset.templateUrl
    .replace("{w}", String(w))
    .replace("{h}", String(h))
    .replace("{f}", "png");
}

/**
 * Fetch the COMPLETE live snapshot of an Apple app across all platforms (4.6.1).
 */
export async function fetchFullAppleAppSnapshot(
  credentials: AppleCredentials,
  appId: string,
): Promise<AppleFullSnapshot> {
  const { client, getLastRateLimit } = createAppleClient(credentials);

  // 1. Core App record
  const appData = assertAppleOk(
    await client.GET("/v1/apps/{id}", {
      params: { path: { id: appId } },
    }),
    getLastRateLimit,
  );
  const appAttrs = appData.data.attributes;

  // 2. Parallel top-level resources (AppInfos, AppStoreVersions, Builds, ReviewSubmissions, 4.6.1 extras)
  const [
    appInfosRes,
    versionsRes,
    buildsRes,
    submissionsRes,
    iapRes,
    subGroupsRes,
    retentionRes,
    eventsRes,
    cppRes,
    availabilityRes,
    customerReviewsRes,
  ] = await Promise.all([
    client.GET("/v1/apps/{id}/appInfos", {
      params: {
        path: { id: appId },
        query: {
          limit: 10,
          include: [
            "appInfoLocalizations",
            "ageRatingDeclaration",
            "primaryCategory",
            "secondaryCategory",
          ],
          "limit[appInfoLocalizations]": 50,
        },
      },
    }),
    client.GET("/v1/apps/{id}/appStoreVersions", {
      params: {
        path: { id: appId },
        query: {
          limit: 50,
          include: [
            "appStoreVersionLocalizations",
            "appStoreReviewDetail",
            "appStoreVersionPhasedRelease",
            "build",
          ],
          "limit[appStoreVersionLocalizations]": 50,
        },
      },
    }),
    client.GET("/v1/builds", {
      params: {
        query: {
          "filter[app]": [appId],
          limit: 20,
          sort: ["-uploadedDate"],
          include: ["preReleaseVersion"],
        },
      },
    }),
    client.GET("/v1/apps/{id}/reviewSubmissions", {
      params: {
        path: { id: appId },
        query: { limit: 20, include: ["items"], "limit[items]": 20 },
      },
    }),
    client
      .GET("/v1/apps/{id}/inAppPurchasesV2", {
        params: { path: { id: appId }, query: { limit: 50 } },
      })
      .catch(() => ({ data: undefined })),
    client
      .GET("/v1/apps/{id}/subscriptionGroups", {
        params: { path: { id: appId }, query: { limit: 50 } },
      })
      .catch(() => ({ data: undefined })),
    client
      .GET("/v1/apps/{id}/retentionMessages", {
        params: { path: { id: appId }, query: { limit: 50 } },
      })
      .catch(() => ({ data: undefined })),
    client
      .GET("/v1/apps/{id}/appEvents", {
        params: { path: { id: appId }, query: { limit: 50 } },
      })
      .catch(() => ({ data: undefined })),
    client
      .GET("/v1/apps/{id}/appCustomProductPages", {
        params: { path: { id: appId }, query: { limit: 50 } },
      })
      .catch(() => ({ data: undefined })),
    client
      .GET("/v1/apps/{id}/appAvailabilityV2", {
        params: {
          path: { id: appId },
          query: { include: ["territoryAvailabilities"], "limit[territoryAvailabilities]": 50 },
        },
      })
      .catch(() => ({ data: undefined })),
    client
      .GET("/v1/apps/{id}/customerReviews", {
        params: {
          path: { id: appId },
          query: { limit: 20, sort: ["-createdDate"] },
        },
      })
      .catch(() => ({ data: undefined })),
  ]);

  const appInfosData = assertAppleOk(appInfosRes, getLastRateLimit);
  const versionsData = assertAppleOk(versionsRes, getLastRateLimit);
  // Least-privilege Marketing-role keys may get HTTP 403 on builds/reviewSubmissions;
  // allow 403 to fall back to empty while still failing fast on 400/401/429/5xx or empty bodies.
  const buildsData =
    buildsRes.response.status === 403
      ? { data: [] as AppleSchemas["Build"][], included: [] }
      : assertAppleOk(buildsRes, getLastRateLimit);
  const submissionsData =
    submissionsRes.response.status === 403
      ? { data: [] as AppleSchemas["ReviewSubmission"][], included: [] }
      : assertAppleOk(submissionsRes, getLastRateLimit);

  // Parse AppInfos
  const appInfoLocMap = new Map<string, AppleSchemas["AppInfoLocalization"]>();
  const ageRatingMap = new Map<string, AppleSchemas["AgeRatingDeclaration"]>();
  for (const inc of appInfosData.included ?? []) {
    if (inc.type === "appInfoLocalizations") appInfoLocMap.set(inc.id, inc);
    if (inc.type === "ageRatingDeclarations") ageRatingMap.set(inc.id, inc);
  }

  const appInfos: AppleAppInfoSnapshot[] = (appInfosData.data ?? [])
    .map((info) => {
      const locIds = (info.relationships?.appInfoLocalizations?.data ?? []).map((r) => r.id);
      const ageId = info.relationships?.ageRatingDeclaration?.data?.id;
      const ageDoc = ageId ? ageRatingMap.get(ageId) : undefined;
      return {
        id: info.id,
        state: readAppleAppInfoState(info.attributes),
        appStoreAgeRating: info.attributes?.appStoreAgeRating,
        brazilAgeRatingV2: info.attributes?.brazilAgeRatingV2,
        primaryCategoryId: info.relationships?.primaryCategory?.data?.id,
        secondaryCategoryId: info.relationships?.secondaryCategory?.data?.id,
        ageRatingDeclarationId: ageId,
        ageRatingAttributes: ageDoc?.attributes
          ? (ageDoc.attributes as Record<string, unknown>)
          : undefined,
        localizations: locIds
          .map((id) => appInfoLocMap.get(id))
          .filter((l): l is AppleSchemas["AppInfoLocalization"] => Boolean(l))
          .map((l) => ({
            id: l.id,
            locale: l.attributes?.locale ?? "en-US",
            name: l.attributes?.name,
            subtitle: l.attributes?.subtitle,
            privacyPolicyUrl: l.attributes?.privacyPolicyUrl,
            privacyChoicesUrl: l.attributes?.privacyChoicesUrl,
            privacyPolicyText: l.attributes?.privacyPolicyText,
          })),
      };
    })
    .sort((a, b) => {
      const rank = (i: AppleAppInfoSnapshot) => {
        const s = i.state ?? "";
        if (APPLE_EDITABLE_VERSION_STATES.has(s)) return 0;
        if (APPLE_LIVE_STATES.has(s)) return 1;
        return 2;
      };
      return rank(a) - rank(b);
    });

  // Parse Builds
  const preReleaseMap = new Map<string, AppleSchemas["PrereleaseVersion"]>();
  for (const inc of buildsData.included ?? []) {
    if (inc.type === "preReleaseVersions") preReleaseMap.set(inc.id, inc);
  }
  const builds = (buildsData.data ?? []).map((b) => {
    const preId = b.relationships?.preReleaseVersion?.data?.id;
    const pre = preId ? preReleaseMap.get(preId) : undefined;
    return {
      id: b.id,
      version: b.attributes?.version ?? "",
      appVersion: pre?.attributes?.version,
      platform: pre?.attributes?.platform,
      processingState: b.attributes?.processingState,
      uploadedDate: b.attributes?.uploadedDate,
      expired: b.attributes?.expired,
      iconUrl: expandAppleImageTemplate(b.attributes?.iconAssetToken),
    };
  });

  // Parse Versions
  const verLocMap = new Map<string, AppleSchemas["AppStoreVersionLocalization"]>();
  const reviewDetailMap = new Map<string, AppleSchemas["AppStoreReviewDetail"]>();
  const phasedMap = new Map<string, AppleSchemas["AppStoreVersionPhasedRelease"]>();
  const versionBuildMap = new Map<string, AppleSchemas["Build"]>();
  for (const inc of versionsData.included ?? []) {
    if (inc.type === "appStoreVersionLocalizations") verLocMap.set(inc.id, inc);
    if (inc.type === "appStoreReviewDetails") reviewDetailMap.set(inc.id, inc);
    if (inc.type === "appStoreVersionPhasedReleases") phasedMap.set(inc.id, inc);
    if (inc.type === "builds") versionBuildMap.set(inc.id, inc);
  }

  const allVersions: AppleVersionSnapshot[] = (versionsData.data ?? []).map((v) => {
    const attrs = v.attributes;
    const state = readAppleVersionState(attrs) ?? "PREPARE_FOR_SUBMISSION";
    const locIds = (v.relationships?.appStoreVersionLocalizations?.data ?? []).map((r) => r.id);
    const rdId = v.relationships?.appStoreReviewDetail?.data?.id;
    const rd = rdId ? reviewDetailMap.get(rdId) : undefined;
    const prId = v.relationships?.appStoreVersionPhasedRelease?.data?.id;
    const pr = prId ? phasedMap.get(prId) : undefined;
    const bId = v.relationships?.build?.data?.id;
    const bDoc = bId ? versionBuildMap.get(bId) : undefined;

    return {
      id: v.id,
      platform: attrs?.platform ?? "IOS",
      versionString: attrs?.versionString ?? "",
      state,
      copyright: attrs?.copyright,
      releaseType: attrs?.releaseType,
      earliestReleaseDate: attrs?.earliestReleaseDate,
      reviewType: attrs?.reviewType,
      downloadable: attrs?.downloadable,
      createdDate: attrs?.createdDate,
      isEditable: APPLE_EDITABLE_VERSION_STATES.has(state),
      isLive: APPLE_LIVE_STATES.has(state),
      buildId: bId,
      buildVersion: bDoc?.attributes?.version,
      localizations: locIds
        .map((id) => verLocMap.get(id))
        .filter((l): l is AppleSchemas["AppStoreVersionLocalization"] => Boolean(l))
        .map((l) => ({
          id: l.id,
          locale: l.attributes?.locale ?? "en-US",
          description: l.attributes?.description,
          keywords: l.attributes?.keywords,
          promotionalText: l.attributes?.promotionalText,
          whatsNew: l.attributes?.whatsNew,
          supportUrl: l.attributes?.supportUrl,
          marketingUrl: l.attributes?.marketingUrl,
        })),
      reviewDetail: rd
        ? {
            id: rd.id,
            contactFirstName: rd.attributes?.contactFirstName,
            contactLastName: rd.attributes?.contactLastName,
            contactPhone: rd.attributes?.contactPhone,
            contactEmail: rd.attributes?.contactEmail,
            demoAccountName: rd.attributes?.demoAccountName,
            demoAccountRequired: rd.attributes?.demoAccountRequired,
            notes: rd.attributes?.notes,
          }
        : undefined,
      phasedRelease: pr
        ? {
            id: pr.id,
            phasedReleaseState: pr.attributes?.phasedReleaseState,
            startDate: pr.attributes?.startDate,
            currentDayNumber: pr.attributes?.currentDayNumber,
            totalPauseDuration: pr.attributes?.totalPauseDuration,
          }
        : undefined,
    };
  });

  // 3. Fetch ScreenshotSets & PreviewSets for BOTH the live version and editable version per platform
  // so previews can always show live media as baseline and diff editable media against it.
  const targetVersions = new Map<string, AppleVersionSnapshot>();
  const seenLivePlat = new Set<string>();
  const seenEditPlat = new Set<string>();
  const seenFallbackPlat = new Set<string>();
  for (const v of allVersions) {
    if (v.isLive && !seenLivePlat.has(v.platform)) {
      seenLivePlat.add(v.platform);
      targetVersions.set(v.id, v);
    } else if (v.isEditable && !seenEditPlat.has(v.platform)) {
      seenEditPlat.add(v.platform);
      targetVersions.set(v.id, v);
    }
  }
  for (const v of allVersions) {
    if (!seenLivePlat.has(v.platform) && !seenEditPlat.has(v.platform) && !seenFallbackPlat.has(v.platform)) {
      seenFallbackPlat.add(v.platform);
      targetVersions.set(v.id, v);
    }
  }

  const media: AppleMediaAssetSnapshot[] = [];
  for (const version of targetVersions.values()) {
    for (const loc of version.localizations) {
      const [ssRes, pvRes] = await Promise.all([
        client.GET("/v1/appStoreVersionLocalizations/{id}/appScreenshotSets", {
          params: {
            path: { id: loc.id },
            query: {
              limit: 50,
              include: ["appScreenshots"],
              "limit[appScreenshots]": 10,
            },
          },
        }),
        client.GET("/v1/appStoreVersionLocalizations/{id}/appPreviewSets", {
          params: {
            path: { id: loc.id },
            query: {
              limit: 50,
              include: ["appPreviews"],
              "limit[appPreviews]": 3,
            },
          },
        }),
      ]);

      // Fail fast on transient 429/5xx/empty-body errors so syncAppNode never wipes mirrored media;
      // only allow 403/404 where a role or localization has no sets.
      const ssData =
        ssRes.response.status === 403 || ssRes.response.status === 404
          ? { data: [], included: [] }
          : assertAppleOk(ssRes, getLastRateLimit);
      const pvData =
        pvRes.response.status === 403 || pvRes.response.status === 404
          ? { data: [], included: [] }
          : assertAppleOk(pvRes, getLastRateLimit);

      const ssMap = new Map<string, AppleSchemas["AppScreenshot"]>();
      for (const inc of ssData.included ?? []) {
        if (inc.type === "appScreenshots") ssMap.set(inc.id, inc);
      }
      for (const set of ssData.data ?? []) {
        const displayType = set.attributes?.screenshotDisplayType ?? "APP_IPHONE_67";
        const refs = set.relationships?.appScreenshots?.data ?? [];
        refs.forEach((ref, idx) => {
          const item = ssMap.get(ref.id);
          if (!item) return;
          media.push({
            id: item.id,
            setId: set.id,
            kind: "screenshot",
            displayType,
            locale: loc.locale,
            platform: version.platform,
            versionId: version.id,
            fileName: item.attributes?.fileName ?? `${item.id}.png`,
            fileSize: item.attributes?.fileSize,
            width: item.attributes?.imageAsset?.width,
            height: item.attributes?.imageAsset?.height,
            sourceUrl: expandAppleImageTemplate(item.attributes?.imageAsset),
            checksum: item.attributes?.sourceFileChecksum,
            deliveryState: item.attributes?.assetDeliveryState?.state,
            position: idx,
          });
        });
      }

      const pvMap = new Map<string, AppleSchemas["AppPreview"]>();
      for (const inc of pvData.included ?? []) {
        if (inc.type === "appPreviews") pvMap.set(inc.id, inc);
      }
      for (const set of pvData.data ?? []) {
        const displayType = set.attributes?.previewType ?? "IPHONE_67";
        const refs = set.relationships?.appPreviews?.data ?? [];
        refs.forEach((ref, idx) => {
          const item = pvMap.get(ref.id);
          if (!item) return;
          // Prefer non-deprecated Apple 4.6.1 previewFrameImage.image over legacy previewImage
          const previewImg =
            item.attributes?.previewFrameImage?.image ?? item.attributes?.previewImage;
          media.push({
            id: item.id,
            setId: set.id,
            kind: "preview",
            displayType,
            locale: loc.locale,
            platform: version.platform,
            versionId: version.id,
            fileName: item.attributes?.fileName ?? `${item.id}.mp4`,
            fileSize: item.attributes?.fileSize,
            width: previewImg?.width,
            height: previewImg?.height,
            previewImageUrl: expandAppleImageTemplate(previewImg),
            videoUrl: item.attributes?.videoUrl,
            checksum: item.attributes?.sourceFileChecksum,
            deliveryState:
              item.attributes?.videoDeliveryState?.state ??
              item.attributes?.assetDeliveryState?.state,
            position: idx,
          });
        });
      }
    }
  }

  const availableTerritories = (availabilityRes.data?.included ?? []).filter(
    (inc) => inc.type === "territoryAvailabilities" && inc.attributes?.available === true,
  ).length;

  const iconUrl = builds.find((b) => b.iconUrl)?.iconUrl;

  const submissionItemById = new Map<string, AppleSchemas["ReviewSubmissionItem"]>();
  for (const inc of submissionsData.included ?? []) {
    if (inc.type === "reviewSubmissionItems") submissionItemById.set(inc.id, inc);
  }
  const inferSubjectType = (
    item: AppleSchemas["ReviewSubmissionItem"],
  ): PublishSubjectType => {
    const rel = item.relationships;
    if (rel?.appEvent?.data?.id) return "in_app_event";
    if (rel?.appCustomProductPageVersion?.data?.id) return "custom_product_page";
    if (rel?.appStoreVersionExperiment?.data?.id || rel?.appStoreVersionExperimentV2?.data?.id)
      return "experiment";
    if (rel?.backgroundAssetVersion?.data?.id) return "background_asset";
    return "app_version";
  };

  return {
    fetchedAt: Date.now(),
    apiVersion: "4.6.1",
    rateLimit: getLastRateLimit(),
    app: {
      id: appData.data.id,
      name: appAttrs?.name ?? "",
      bundleId: appAttrs?.bundleId ?? "",
      sku: appAttrs?.sku ?? "",
      primaryLocale: appAttrs?.primaryLocale ?? "en-US",
      contentRightsDeclaration: appAttrs?.contentRightsDeclaration,
      accessibilityUrl: appAttrs?.accessibilityUrl,
      streamlinedPurchasingEnabled: appAttrs?.streamlinedPurchasingEnabled,
      groupPurchaseInvitationMode: appAttrs?.groupPurchaseInvitationMode,
      isOrEverWasMadeForKids: appAttrs?.isOrEverWasMadeForKids,
      iconUrl,
    },
    appInfos,
    versions: allVersions,
    media,
    builds,
    reviewSubmissions: (submissionsData.data ?? []).map((s) => {
      const refs = s.relationships?.items?.data ?? [];
      const types = Array.from(
        new Set(
          refs
            .map((r) => submissionItemById.get(r.id))
            .filter((it): it is AppleSchemas["ReviewSubmissionItem"] => Boolean(it))
            .map(inferSubjectType),
        ),
      );
      return {
        id: s.id,
        platform: s.attributes?.platform,
        state: s.attributes?.state,
        submittedDate: s.attributes?.submittedDate,
        subjectTypes: types.length > 0 ? types : ["app_version"],
        itemCount: refs.length,
      };
    }),
    recentCustomerReviews: (customerReviewsRes.data?.data ?? []).map((r) => ({
      id: r.id,
      rating: r.attributes?.rating,
      title: r.attributes?.title,
      body: r.attributes?.body,
      reviewerNickname: r.attributes?.reviewerNickname,
      createdDate: r.attributes?.createdDate,
      territory: r.attributes?.territory,
    })),
    monetizationSummary: {
      inAppPurchaseCount: iapRes.data?.data?.length ?? 0,
      subscriptionGroupCount: subGroupsRes.data?.data?.length ?? 0,
      retentionMessageCount: retentionRes.data?.data?.length ?? 0,
      appEventCount: eventsRes.data?.data?.length ?? 0,
      customProductPageCount: cppRes.data?.data?.length ?? 0,
      availableTerritoryCount: availableTerritories || undefined,
    },
  };
}

export interface AppleChangePlanItem {
  changeItemId: string;
  fieldKey: string;
  locale?: string;
  platform?: string;
  afterValue?: string;
  mediaOp?: "upload" | "replace" | "delete" | "reorder";
  displayType?: string;
  externalMediaId?: string;
  mediaBytes?: Uint8Array;
  mediaFileName?: string;
  mediaMimeType?: string;
  reorderIds?: string[];
}

export interface AppleApplyResult {
  appliedIds: string[];
  waitingForReleaseIds: string[];
  failedItems: Array<{ changeItemId: string; error: string }>;
  targetVersionId?: string;
  targetVersionString?: string;
  targetVersionState?: string;
  reviewSubmissionId?: string;
  reviewSubmissionError?: string;
  rateLimit?: AppleRateLimitInfo;
}

/**
 * Apply a reviewed, grouped set of Apple App Store Connect 4.6.1 changes.
 * Separates live-editable fields, editable-version updates, media uploads/deletes,
 * and optional review submission.
 */
export async function applyAppleChanges(
  credentials: AppleCredentials,
  params: {
    appId: string;
    platform?: "IOS" | "MAC_OS" | "TV_OS" | "VISION_OS";
    createNewVersionString?: string;
    attachBuildId?: string;
    submitForReview?: boolean;
    items: AppleChangePlanItem[];
  },
): Promise<AppleApplyResult> {
  const { client, getLastRateLimit } = createAppleClient(credentials);
  const platform = params.platform ?? "IOS";
  const appliedIds: string[] = [];
  const waitingForReleaseIds: string[] = [];
  const failedItems: Array<{ changeItemId: string; error: string }> = [];

  // Load current appInfos & versions for target resolution
  const [infosRes, versRes] = await Promise.all([
    client.GET("/v1/apps/{id}/appInfos", {
      params: {
        path: { id: params.appId },
        query: { include: ["appInfoLocalizations", "ageRatingDeclaration"], limit: 10 },
      },
    }),
    client.GET("/v1/apps/{id}/appStoreVersions", {
      params: {
        path: { id: params.appId },
        query: {
          "filter[platform]": [platform],
          include: ["appStoreVersionLocalizations", "appStoreReviewDetail", "appStoreVersionPhasedRelease"],
          limit: 50,
        },
      },
    }),
  ]);

  const infosData = assertAppleOk(infosRes, getLastRateLimit);
  const versData = assertAppleOk(versRes, getLastRateLimit);

  const versions = versData.data ?? [];
  let editableVersion = versions.find((v) =>
    APPLE_EDITABLE_VERSION_STATES.has(readAppleVersionState(v.attributes) ?? ""),
  );
  const liveVersion = versions.find((v) =>
    APPLE_LIVE_STATES.has(readAppleVersionState(v.attributes) ?? ""),
  );

  // Create new version if requested and none is editable
  if (!editableVersion && params.createNewVersionString) {
    const createData = assertAppleOk(
      await client.POST("/v1/appStoreVersions", {
        body: {
          data: {
            type: "appStoreVersions",
            attributes: {
              platform,
              versionString: params.createNewVersionString,
            },
            relationships: {
              app: { data: { type: "apps", id: params.appId } },
            },
          },
        },
      }),
      getLastRateLimit,
    );
    editableVersion = createData.data;
  }

  const activeVersion = editableVersion ?? liveVersion ?? versions[0];
  const activeVersionId = activeVersion?.id;
  const activeVersionIsEditable = Boolean(editableVersion);

  // Attach build if specified on editable version
  if (editableVersion && params.attachBuildId) {
    assertAppleOk(
      await client.PATCH("/v1/appStoreVersions/{id}", {
        params: { path: { id: editableVersion.id } },
        body: {
          data: {
            type: "appStoreVersions",
            id: editableVersion.id,
            relationships: {
              build: { data: { type: "builds", id: params.attachBuildId } },
            },
          },
        },
      }),
      getLastRateLimit,
    );
  }

  // Group items by resource for minimal API calls (rate-limit conscious!)
  const appPatch: Record<string, unknown> = {};
  const appPatchItemIds: string[] = [];

  const appInfoLocPatches = new Map<string, { attrs: Record<string, unknown>; itemIds: string[] }>();
  const verLocPatches = new Map<string, { attrs: Record<string, unknown>; itemIds: string[] }>();
  const versionPatch: Record<string, unknown> = {};
  const versionPatchItemIds: string[] = [];
  const reviewDetailPatch: Record<string, unknown> = {};
  const reviewDetailItemIds: string[] = [];

  const mediaItems: AppleChangePlanItem[] = [];
  const ageRatingItems: AppleChangePlanItem[] = [];
  const categoryItems: AppleChangePlanItem[] = [];
  const phasedItems: AppleChangePlanItem[] = [];
  const reviewSubmitItems: AppleChangePlanItem[] = [];

  const LIVE_EDITABLE_VER_LOC_FIELDS = new Set(["promotionalText", "supportUrl", "marketingUrl"]);
  const LIVE_EDITABLE_APP_INFO_LOC_FIELDS = new Set(["privacyPolicyUrl", "privacyChoicesUrl"]);

  for (const item of params.items) {
    if (item.fieldKey === "review.submit") {
      reviewSubmitItems.push(item);
      continue;
    }

    if (item.fieldKey.startsWith("media.")) {
      if (!activeVersionIsEditable) {
        waitingForReleaseIds.push(item.changeItemId);
      } else {
        mediaItems.push(item);
      }
      continue;
    }

    if (item.fieldKey.startsWith("app.")) {
      const attr = item.fieldKey.slice("app.".length);
      appPatch[attr] = item.afterValue;
      appPatchItemIds.push(item.changeItemId);
      continue;
    }

    if (item.fieldKey.startsWith("appInfoLocalization.")) {
      const attr = item.fieldKey.slice("appInfoLocalization.".length);
      if (!activeVersionIsEditable && !LIVE_EDITABLE_APP_INFO_LOC_FIELDS.has(attr)) {
        waitingForReleaseIds.push(item.changeItemId);
        continue;
      }
      const locale = item.locale ?? "en-US";
      const entry = appInfoLocPatches.get(locale) ?? { attrs: {}, itemIds: [] };
      entry.attrs[attr] = item.afterValue ?? "";
      entry.itemIds.push(item.changeItemId);
      appInfoLocPatches.set(locale, entry);
      continue;
    }

    if (item.fieldKey.startsWith("appInfo.")) {
      if (!activeVersionIsEditable) {
        waitingForReleaseIds.push(item.changeItemId);
      } else {
        categoryItems.push(item);
      }
      continue;
    }

    if (item.fieldKey === "ageRating.declaration") {
      if (!activeVersionIsEditable) {
        waitingForReleaseIds.push(item.changeItemId);
      } else {
        ageRatingItems.push(item);
      }
      continue;
    }

    if (item.fieldKey.startsWith("versionLocalization.")) {
      const attr = item.fieldKey.slice("versionLocalization.".length);
      if (!activeVersionIsEditable && !LIVE_EDITABLE_VER_LOC_FIELDS.has(attr)) {
        waitingForReleaseIds.push(item.changeItemId);
        continue;
      }
      const locale = item.locale ?? "en-US";
      const entry = verLocPatches.get(locale) ?? { attrs: {}, itemIds: [] };
      entry.attrs[attr] = item.afterValue ?? "";
      entry.itemIds.push(item.changeItemId);
      verLocPatches.set(locale, entry);
      continue;
    }

    if (item.fieldKey.startsWith("version.")) {
      if (!activeVersionIsEditable) {
        waitingForReleaseIds.push(item.changeItemId);
        continue;
      }
      const attr = item.fieldKey.slice("version.".length);
      versionPatch[attr] = item.afterValue;
      versionPatchItemIds.push(item.changeItemId);
      continue;
    }

    if (item.fieldKey.startsWith("reviewDetail.")) {
      if (!activeVersionIsEditable) {
        waitingForReleaseIds.push(item.changeItemId);
        continue;
      }
      const attr = item.fieldKey.slice("reviewDetail.".length);
      reviewDetailPatch[attr] =
        attr === "demoAccountRequired" ? item.afterValue === "true" : item.afterValue;
      reviewDetailItemIds.push(item.changeItemId);
      continue;
    }

    if (item.fieldKey === "phasedRelease.state") {
      phasedItems.push(item);
      continue;
    }
  }

  // Execute App PATCH
  if (appPatchItemIds.length > 0) {
    try {
      assertAppleOk(
        await client.PATCH("/v1/apps/{id}", {
          params: { path: { id: params.appId } },
          body: {
            data: {
              type: "apps",
              id: params.appId,
              attributes: appPatch as AppleSchemas["AppUpdateRequest"]["data"]["attributes"],
            },
          },
        }),
        getLastRateLimit,
      );
      appliedIds.push(...appPatchItemIds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const id of appPatchItemIds) failedItems.push({ changeItemId: id, error: msg });
    }
  }

  // Resolve target AppInfo (prefer editable, then live, then first) and scope localizations to it
  const infos = infosData.data ?? [];
  const targetAppInfo =
    infos.find((i) => APPLE_EDITABLE_VERSION_STATES.has(readAppleAppInfoState(i.attributes) ?? "")) ??
    infos.find((i) => APPLE_LIVE_STATES.has(readAppleAppInfoState(i.attributes) ?? "")) ??
    infos[0];
  const targetAppInfoLocIds = new Set(
    (targetAppInfo?.relationships?.appInfoLocalizations?.data ?? []).map((r) => r.id),
  );
  const appInfoLocs = (infosData.included ?? []).filter(
    (inc): inc is AppleSchemas["AppInfoLocalization"] =>
      inc.type === "appInfoLocalizations" && targetAppInfoLocIds.has(inc.id),
  );

  // Execute AppInfoLocalization PATCH/POST
  if (targetAppInfo && appInfoLocPatches.size > 0) {
    for (const [locale, { attrs, itemIds }] of appInfoLocPatches.entries()) {
      const existingLoc = appInfoLocs.find((l) => l.attributes?.locale === locale);
      try {
        if (existingLoc) {
          assertAppleOk(
            await client.PATCH("/v1/appInfoLocalizations/{id}", {
              params: { path: { id: existingLoc.id } },
              body: {
                data: {
                  type: "appInfoLocalizations",
                  id: existingLoc.id,
                  attributes:
                    attrs as AppleSchemas["AppInfoLocalizationUpdateRequest"]["data"]["attributes"],
                },
              },
            }),
            getLastRateLimit,
          );
        } else {
          assertAppleOk(
            await client.POST("/v1/appInfoLocalizations", {
              body: {
                data: {
                  type: "appInfoLocalizations",
                  attributes: {
                    locale,
                    name: String(attrs.name ?? ""),
                    ...(attrs as Record<string, unknown>),
                  } as AppleSchemas["AppInfoLocalizationCreateRequest"]["data"]["attributes"],
                  relationships: {
                    appInfo: { data: { type: "appInfos", id: targetAppInfo.id } },
                  },
                },
              },
            }),
            getLastRateLimit,
          );
        }
        appliedIds.push(...itemIds);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const id of itemIds) failedItems.push({ changeItemId: id, error: msg });
      }
    }
  }

  // Execute Category updates on AppInfo
  if (targetAppInfo && categoryItems.length > 0) {
    const rels: Record<string, { data: { type: "appCategories"; id: string } | null }> = {};
    const validCategoryItems: AppleChangePlanItem[] = [];
    for (const item of categoryItems) {
      if (item.fieldKey === "appInfo.primaryCategory") {
        rels.primaryCategory = {
          data: item.afterValue ? { type: "appCategories", id: item.afterValue } : null,
        };
        validCategoryItems.push(item);
      } else if (item.fieldKey === "appInfo.secondaryCategory") {
        rels.secondaryCategory = {
          data: item.afterValue ? { type: "appCategories", id: item.afterValue } : null,
        };
        validCategoryItems.push(item);
      } else {
        failedItems.push({
          changeItemId: item.changeItemId,
          error: `Unsupported Apple appInfo category field "${item.fieldKey}".`,
        });
      }
    }
    if (validCategoryItems.length > 0) {
      try {
        assertAppleOk(
          await client.PATCH("/v1/appInfos/{id}", {
            params: { path: { id: targetAppInfo.id } },
            body: {
              data: {
                type: "appInfos",
                id: targetAppInfo.id,
                relationships: rels as AppleSchemas["AppInfoUpdateRequest"]["data"]["relationships"],
              },
            },
          }),
          getLastRateLimit,
        );
        appliedIds.push(...validCategoryItems.map((i) => i.changeItemId));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const item of validCategoryItems)
          failedItems.push({ changeItemId: item.changeItemId, error: msg });
      }
    }
  }

  // Execute AgeRatingDeclaration PATCH
  if (targetAppInfo && ageRatingItems.length > 0) {
    const ageId = targetAppInfo.relationships?.ageRatingDeclaration?.data?.id;
    for (const item of ageRatingItems) {
      if (!ageId || !item.afterValue) {
        failedItems.push({
          changeItemId: item.changeItemId,
          error: "Age Rating Declaration ID unavailable on App Info.",
        });
        continue;
      }
      try {
        const parsed = JSON.parse(item.afterValue) as AppleSchemas["AgeRatingDeclarationUpdateRequest"]["data"]["attributes"];
        assertAppleOk(
          await client.PATCH("/v1/ageRatingDeclarations/{id}", {
            params: { path: { id: ageId } },
            body: {
              data: {
                type: "ageRatingDeclarations",
                id: ageId,
                attributes: parsed,
              },
            },
          }),
          getLastRateLimit,
        );
        appliedIds.push(item.changeItemId);
      } catch (e) {
        failedItems.push({
          changeItemId: item.changeItemId,
          error: e instanceof Error ? e.message : "Invalid age rating JSON payload.",
        });
      }
    }
  }

  // Execute AppStoreVersion PATCH
  if (activeVersionId && versionPatchItemIds.length > 0) {
    try {
      assertAppleOk(
        await client.PATCH("/v1/appStoreVersions/{id}", {
          params: { path: { id: activeVersionId } },
          body: {
            data: {
              type: "appStoreVersions",
              id: activeVersionId,
              attributes: versionPatch as AppleSchemas["AppStoreVersionUpdateRequest"]["data"]["attributes"],
            },
          },
        }),
        getLastRateLimit,
      );
      appliedIds.push(...versionPatchItemIds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const id of versionPatchItemIds)
        failedItems.push({ changeItemId: id, error: msg });
    }
  }

  // Fetch localizations for activeVersion (fail-fast so GET errors never cause duplicate POSTs)
  const verLocs = activeVersionId
    ? assertAppleOk(
        await client.GET("/v1/appStoreVersions/{id}/appStoreVersionLocalizations", {
          params: { path: { id: activeVersionId }, query: { limit: 50 } },
        }),
        getLastRateLimit,
      ).data ?? []
    : [];

  // Execute VersionLocalization PATCH/POST
  if (activeVersionId && verLocPatches.size > 0) {
    for (const [locale, { attrs, itemIds }] of verLocPatches.entries()) {
      const existingLoc = verLocs.find((l) => l.attributes?.locale === locale);
      try {
        if (existingLoc) {
          assertAppleOk(
            await client.PATCH("/v1/appStoreVersionLocalizations/{id}", {
              params: { path: { id: existingLoc.id } },
              body: {
                data: {
                  type: "appStoreVersionLocalizations",
                  id: existingLoc.id,
                  attributes:
                    attrs as AppleSchemas["AppStoreVersionLocalizationUpdateRequest"]["data"]["attributes"],
                },
              },
            }),
            getLastRateLimit,
          );
        } else {
          const createdLoc = assertAppleOk(
            await client.POST("/v1/appStoreVersionLocalizations", {
              body: {
                data: {
                  type: "appStoreVersionLocalizations",
                  attributes: {
                    locale,
                    ...(attrs as Record<string, unknown>),
                  } as AppleSchemas["AppStoreVersionLocalizationCreateRequest"]["data"]["attributes"],
                  relationships: {
                    appStoreVersion: { data: { type: "appStoreVersions", id: activeVersionId } },
                  },
                },
              },
            }),
            getLastRateLimit,
          );
          if (createdLoc.data) {
            verLocs.push(createdLoc.data);
          }
        }
        appliedIds.push(...itemIds);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        for (const id of itemIds) failedItems.push({ changeItemId: id, error: msg });
      }
    }
  }

  // Execute ReviewDetail PATCH/POST
  if (activeVersionId && reviewDetailItemIds.length > 0) {
    const existingRd = (versData.included ?? []).find(
      (inc): inc is AppleSchemas["AppStoreReviewDetail"] =>
        inc.type === "appStoreReviewDetails" &&
        inc.id === activeVersion?.relationships?.appStoreReviewDetail?.data?.id,
    );
    try {
      const res = existingRd
        ? await client.PATCH("/v1/appStoreReviewDetails/{id}", {
            params: { path: { id: existingRd.id } },
            body: {
              data: {
                type: "appStoreReviewDetails",
                id: existingRd.id,
                attributes:
                  reviewDetailPatch as AppleSchemas["AppStoreReviewDetailUpdateRequest"]["data"]["attributes"],
              },
            },
          })
        : await client.POST("/v1/appStoreReviewDetails", {
            body: {
              data: {
                type: "appStoreReviewDetails",
                attributes:
                  reviewDetailPatch as AppleSchemas["AppStoreReviewDetailCreateRequest"]["data"]["attributes"],
                relationships: {
                  appStoreVersion: { data: { type: "appStoreVersions", id: activeVersionId } },
                },
              },
            },
          });
      assertAppleOk(res, getLastRateLimit);
      appliedIds.push(...reviewDetailItemIds);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const id of reviewDetailItemIds)
        failedItems.push({ changeItemId: id, error: msg });
    }
  }

  // Execute Phased Release changes
  if (activeVersionId && phasedItems.length > 0) {
    const existingPrId = activeVersion?.relationships?.appStoreVersionPhasedRelease?.data?.id;
    for (const item of phasedItems) {
      const desired = item.afterValue?.trim();
      if (!desired) continue;
      if (!isApplePhasedReleaseState(desired)) {
        failedItems.push({
          changeItemId: item.changeItemId,
          error: `Invalid Apple phasedReleaseState "${desired}". Expected INACTIVE, ACTIVE, PAUSED, or COMPLETE.`,
        });
        continue;
      }
      try {
        const res = existingPrId
          ? await client.PATCH("/v1/appStoreVersionPhasedReleases/{id}", {
              params: { path: { id: existingPrId } },
              body: {
                data: {
                  type: "appStoreVersionPhasedReleases",
                  id: existingPrId,
                  attributes: { phasedReleaseState: desired },
                },
              },
            })
          : await client.POST("/v1/appStoreVersionPhasedReleases", {
              body: {
                data: {
                  type: "appStoreVersionPhasedReleases",
                  attributes: { phasedReleaseState: desired === "PAUSED" ? "INACTIVE" : desired },
                  relationships: {
                    appStoreVersion: { data: { type: "appStoreVersions", id: activeVersionId } },
                  },
                },
              },
            });
        assertAppleOk(res, getLastRateLimit);
        appliedIds.push(item.changeItemId);
      } catch (err) {
        failedItems.push({
          changeItemId: item.changeItemId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  // Execute Media Operations (Screenshots & Previews)
  let ownedScreenshotIds: Set<string> | null = null;
  let ownedPreviewIds: Set<string> | null = null;

  const assertMediaOwnedByVersion = async (externalMediaId: string, isPreview: boolean) => {
    if (isPreview) {
      if (!ownedPreviewIds) {
        const fetched = new Set<string>();
        for (const loc of verLocs) {
          const sets = assertAppleOk(
            await client.GET("/v1/appStoreVersionLocalizations/{id}/appPreviewSets", {
              params: {
                path: { id: loc.id },
                query: { limit: 50, include: ["appPreviews"], "limit[appPreviews]": 10 },
              },
            }),
            getLastRateLimit,
          );
          for (const inc of sets.included ?? []) {
            if (inc.type === "appPreviews" && inc.id) fetched.add(inc.id);
          }
          for (const s of sets.data ?? []) {
            for (const ref of s.relationships?.appPreviews?.data ?? []) {
              if (ref.id) fetched.add(ref.id);
            }
          }
        }
        ownedPreviewIds = fetched;
      }
      if (!ownedPreviewIds.has(externalMediaId)) {
        throw new AppleApiError(
          `App preview ${externalMediaId} does not belong to active version of linked Apple app ${params.appId}.`,
          { status: 403, code: "APP_MISMATCH" },
        );
      }
      return;
    }

    if (!ownedScreenshotIds) {
      const fetched = new Set<string>();
      for (const loc of verLocs) {
        const sets = assertAppleOk(
          await client.GET("/v1/appStoreVersionLocalizations/{id}/appScreenshotSets", {
            params: {
              path: { id: loc.id },
              query: { limit: 50, include: ["appScreenshots"], "limit[appScreenshots]": 10 },
            },
          }),
          getLastRateLimit,
        );
        for (const inc of sets.included ?? []) {
          if (inc.type === "appScreenshots" && inc.id) fetched.add(inc.id);
        }
        for (const s of sets.data ?? []) {
          for (const ref of s.relationships?.appScreenshots?.data ?? []) {
            if (ref.id) fetched.add(ref.id);
          }
        }
      }
      ownedScreenshotIds = fetched;
    }
    if (!ownedScreenshotIds.has(externalMediaId)) {
      throw new AppleApiError(
        `App screenshot ${externalMediaId} does not belong to active version of linked Apple app ${params.appId}.`,
        { status: 403, code: "APP_MISMATCH" },
      );
    }
  };

  for (const item of mediaItems) {
    try {
      const isPreview = item.fieldKey === "media.preview";
      if (item.mediaOp === "delete" && item.externalMediaId) {
        await assertMediaOwnedByVersion(item.externalMediaId, isPreview);
        const res = isPreview
          ? await client.DELETE("/v1/appPreviews/{id}", {
              params: { path: { id: item.externalMediaId } },
            })
          : await client.DELETE("/v1/appScreenshots/{id}", {
              params: { path: { id: item.externalMediaId } },
            });
        assertAppleNoError(res, getLastRateLimit);
        appliedIds.push(item.changeItemId);
        continue;
      }

      if (item.mediaOp === "upload" || item.mediaOp === "replace") {
        if (!item.mediaBytes || item.mediaBytes.byteLength === 0) {
          throw new AppleApiError(
            `Media bytes missing for ${item.mediaOp} (${item.mediaFileName ?? item.displayType ?? item.fieldKey}). Re-upload media and stage again.`,
            { status: 400, code: "MISSING_MEDIA_BYTES" },
          );
        }
        if (item.mediaOp === "replace" && item.externalMediaId) {
          await assertMediaOwnedByVersion(item.externalMediaId, isPreview);
        }
        const locale = item.locale ?? "en-US";
        const loc = verLocs.find((l) => l.attributes?.locale === locale);
        if (!loc) {
          throw new Error(`Locale ${locale} does not exist on active App Store version.`);
        }
        const rawDisplayType = item.displayType ?? (isPreview ? "IPHONE_67" : "APP_IPHONE_67");
        const fileName = item.mediaFileName ?? (isPreview ? "preview.mp4" : "screenshot.png");

        if (!isPreview) {
          if (!isAppleScreenshotDisplayType(rawDisplayType)) {
            throw new AppleApiError(
              `Invalid Apple screenshot display type "${rawDisplayType}" (not in App Store Connect 4.6.1 ScreenshotDisplayType enum).`,
              { status: 400, code: "INVALID_DISPLAY_TYPE" },
            );
          }
          const displayType: AppleScreenshotDisplayType = rawDisplayType;

          // Ensure screenshot set exists
          const setsData = assertAppleOk(
            await client.GET("/v1/appStoreVersionLocalizations/{id}/appScreenshotSets", {
              params: { path: { id: loc.id }, query: { limit: 50 } },
            }),
            getLastRateLimit,
          );
          let setId = setsData.data?.find(
            (s) => s.attributes?.screenshotDisplayType === displayType,
          )?.id;
          if (!setId) {
            const createSetData = assertAppleOk(
              await client.POST("/v1/appScreenshotSets", {
                body: {
                  data: {
                    type: "appScreenshotSets",
                    attributes: {
                      screenshotDisplayType: displayType,
                    },
                    relationships: {
                      appStoreVersionLocalization: {
                        data: { type: "appStoreVersionLocalizations", id: loc.id },
                      },
                    },
                  },
                },
              }),
              getLastRateLimit,
            );
            setId = createSetData.data.id;
          }

          // Reserve screenshot
          const reserveData = assertAppleOk(
            await client.POST("/v1/appScreenshots", {
              body: {
                data: {
                  type: "appScreenshots",
                  attributes: {
                    fileName,
                    fileSize: item.mediaBytes.byteLength,
                  },
                  relationships: {
                    appScreenshotSet: { data: { type: "appScreenshotSets", id: setId } },
                  },
                },
              },
            }),
            getLastRateLimit,
          );

          const asset = reserveData.data;
          for (const op of asset.attributes?.uploadOperations ?? []) {
            if (!op.url || op.offset === undefined || op.length === undefined) continue;
            const chunk = item.mediaBytes.subarray(op.offset, op.offset + op.length);
            const headers: Record<string, string> = {};
            for (const h of op.requestHeaders ?? []) {
              if (h.name && h.value) headers[h.name] = h.value;
            }
            const putRes = await fetch(op.url, {
              method: op.method ?? "PUT",
              headers,
              body: chunk as BodyInit,
            });
            if (!putRes.ok) {
              throw new Error(`Apple media chunk upload failed (HTTP ${putRes.status}).`);
            }
          }

          assertAppleOk(
            await client.PATCH("/v1/appScreenshots/{id}", {
              params: { path: { id: asset.id } },
              body: {
                data: {
                  type: "appScreenshots",
                  id: asset.id,
                  attributes: {
                    uploaded: true,
                    sourceFileChecksum: md5Hex(item.mediaBytes),
                  },
                },
              },
            }),
            getLastRateLimit,
          );

          // Delete old asset ONLY after replacement upload + commit succeeded
          if (item.mediaOp === "replace" && item.externalMediaId) {
            const delRes = await client.DELETE("/v1/appScreenshots/{id}", {
              params: { path: { id: item.externalMediaId } },
            });
            assertAppleNoError(delRes, getLastRateLimit);
          }

          appliedIds.push(item.changeItemId);
        } else {
          if (!isApplePreviewType(rawDisplayType)) {
            throw new AppleApiError(
              `Invalid Apple preview type "${rawDisplayType}" (not in App Store Connect 4.6.1 PreviewType enum).`,
              { status: 400, code: "INVALID_PREVIEW_TYPE" },
            );
          }
          const displayType: ApplePreviewType = rawDisplayType;

          // App Preview 3-step upload
          const setsData = assertAppleOk(
            await client.GET("/v1/appStoreVersionLocalizations/{id}/appPreviewSets", {
              params: { path: { id: loc.id }, query: { limit: 50 } },
            }),
            getLastRateLimit,
          );
          let setId = setsData.data?.find((s) => s.attributes?.previewType === displayType)?.id;
          if (!setId) {
            const createSetData = assertAppleOk(
              await client.POST("/v1/appPreviewSets", {
                body: {
                  data: {
                    type: "appPreviewSets",
                    attributes: { previewType: displayType },
                    relationships: {
                      appStoreVersionLocalization: {
                        data: { type: "appStoreVersionLocalizations", id: loc.id },
                      },
                    },
                  },
                },
              }),
              getLastRateLimit,
            );
            setId = createSetData.data.id;
          }

          const reserveData = assertAppleOk(
            await client.POST("/v1/appPreviews", {
              body: {
                data: {
                  type: "appPreviews",
                  attributes: {
                    fileName,
                    fileSize: item.mediaBytes.byteLength,
                    mimeType: item.mediaMimeType ?? "video/mp4",
                  },
                  relationships: {
                    appPreviewSet: { data: { type: "appPreviewSets", id: setId } },
                  },
                },
              },
            }),
            getLastRateLimit,
          );
          const asset = reserveData.data;
          for (const op of asset.attributes?.uploadOperations ?? []) {
            if (!op.url || op.offset === undefined || op.length === undefined) continue;
            const chunk = item.mediaBytes.subarray(op.offset, op.offset + op.length);
            const headers: Record<string, string> = {};
            for (const h of op.requestHeaders ?? []) {
              if (h.name && h.value) headers[h.name] = h.value;
            }
            const putRes = await fetch(op.url, {
              method: op.method ?? "PUT",
              headers,
              body: chunk as BodyInit,
            });
            if (!putRes.ok) {
              throw new Error(`Apple preview chunk upload failed (HTTP ${putRes.status}).`);
            }
          }
          assertAppleOk(
            await client.PATCH("/v1/appPreviews/{id}", {
              params: { path: { id: asset.id } },
              body: {
                data: {
                  type: "appPreviews",
                  id: asset.id,
                  attributes: {
                    uploaded: true,
                    sourceFileChecksum: md5Hex(item.mediaBytes),
                  },
                },
              },
            }),
            getLastRateLimit,
          );

          // Delete old preview ONLY after replacement upload + commit succeeded
          if (item.mediaOp === "replace" && item.externalMediaId) {
            const delRes = await client.DELETE("/v1/appPreviews/{id}", {
              params: { path: { id: item.externalMediaId } },
            });
            assertAppleNoError(delRes, getLastRateLimit);
          }

          appliedIds.push(item.changeItemId);
        }
      }
    } catch (err) {
      failedItems.push({
        changeItemId: item.changeItemId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // Optional Review Submission — isolated so a review-request error preserves already-applied
  // metadata/media uploads, reuses any previously created reviewSubmissionId on retry (even after
  // a PATCH timeout moved the version to WAITING_FOR_REVIEW), and never reports silent success
  // or creates orphaned submissions when blocked.
  let reviewSubmissionId: string | undefined;
  let reviewSubmissionError: string | undefined;
  let resolvedTargetVersion = activeVersion;
  const shouldSubmitReview = params.submitForReview || reviewSubmitItems.length > 0;
  let existingSubmissionId: string | undefined;
  let savedVersionId: string | undefined;
  for (const item of reviewSubmitItems) {
    if (item.afterValue) {
      try {
        const parsed = JSON.parse(item.afterValue) as {
          reviewSubmissionId?: string;
          versionId?: string;
        };
        if (parsed.reviewSubmissionId && !existingSubmissionId) {
          existingSubmissionId = parsed.reviewSubmissionId;
        }
        if (parsed.versionId && !savedVersionId) {
          savedVersionId = parsed.versionId;
        }
      } catch {
        // ignore non-JSON afterValue
      }
    }
  }

  // Ensure every non-review plan item has an explicit outcome before attempting App Review submission
  const accounted = new Set<string>([
    ...appliedIds,
    ...waitingForReleaseIds,
    ...failedItems.map((f) => f.changeItemId),
    ...reviewSubmitItems.map((r) => r.changeItemId),
  ]);
  for (const item of params.items) {
    if (!accounted.has(item.changeItemId)) {
      failedItems.push({
        changeItemId: item.changeItemId,
        error: `Unsupported or unhandled Apple change "${item.fieldKey}" (op=${item.mediaOp ?? "set"}).`,
      });
    }
  }

  if (shouldSubmitReview) {
    if (failedItems.length > 0 || waitingForReleaseIds.length > 0) {
      reviewSubmissionId = existingSubmissionId;
      reviewSubmissionError =
        "App Review submission was skipped because some staged changes failed or require an editable version.";
    } else {
      let savedSubUsable = Boolean(existingSubmissionId);
      try {
        let alreadySubmitted = false;
        let alreadyAttached = false;
        if (existingSubmissionId) {
          const subCheck = assertAppleOk(
            await client.GET("/v1/reviewSubmissions/{id}", {
              params: {
                path: { id: existingSubmissionId },
                query: { include: ["app", "items", "appStoreVersionForReview"] },
              },
            }),
            getLastRateLimit,
          );
          const ownerAppId = subCheck.data.relationships?.app?.data?.id;
          if (ownerAppId !== params.appId) {
            throw new AppleApiError(
              `Review submission ${existingSubmissionId} does not belong to linked Apple app ${params.appId}.`,
              { status: 403, code: "APP_MISMATCH" },
            );
          }
          const subState = subCheck.data.attributes?.state;
          const attachedVerId = subCheck.data.relationships?.appStoreVersionForReview?.data?.id;
          const submittedVerId = attachedVerId ?? savedVersionId;
          const matchedPlatformVer = submittedVerId
            ? versions.find((v) => v.id === submittedVerId)
            : undefined;
          const matchesNonEditablePlatformVer =
            Boolean(matchedPlatformVer) || (!submittedVerId && Boolean(activeVersionId));
          if (
            !activeVersionIsEditable &&
            matchesNonEditablePlatformVer &&
            (subState === "WAITING_FOR_REVIEW" ||
              subState === "IN_REVIEW" ||
              subState === "COMPLETING" ||
              subState === "COMPLETE")
          ) {
            reviewSubmissionId = existingSubmissionId;
            alreadySubmitted = true;
            if (matchedPlatformVer) resolvedTargetVersion = matchedPlatformVer;
          } else if (subState === "READY_FOR_REVIEW" || subState === "UNRESOLVED_ISSUES") {
            reviewSubmissionId = existingSubmissionId;
            if (activeVersionId && attachedVerId === activeVersionId) {
              alreadyAttached = true;
            } else if (activeVersionId) {
              for (const inc of subCheck.included ?? []) {
                if (
                  inc.type === "reviewSubmissionItems" &&
                  inc.relationships?.appStoreVersion?.data?.id === activeVersionId
                ) {
                  alreadyAttached = true;
                  break;
                }
              }
            }
          } else {
            savedSubUsable = false;
          }
        }

        if (!alreadySubmitted) {
          if (!activeVersionId || !activeVersionIsEditable) {
            throw new AppleApiError(
              "App Review submission requires an editable App Store version (pass --new-version <x.y.z> to create one).",
              { status: 409, code: "NO_EDITABLE_VERSION" },
            );
          }

          if (!reviewSubmissionId) {
            const subCreateData = assertAppleOk(
              await client.POST("/v1/reviewSubmissions", {
                body: {
                  data: {
                    type: "reviewSubmissions",
                    attributes: { platform },
                    relationships: {
                      app: { data: { type: "apps", id: params.appId } },
                    },
                  },
                },
              }),
              getLastRateLimit,
            );
            reviewSubmissionId = subCreateData.data.id;
          }

          if (!alreadyAttached) {
            assertAppleOk(
              await client.POST("/v1/reviewSubmissionItems", {
                body: {
                  data: {
                    type: "reviewSubmissionItems",
                    relationships: {
                      reviewSubmission: {
                        data: { type: "reviewSubmissions", id: reviewSubmissionId },
                      },
                      appStoreVersion: { data: { type: "appStoreVersions", id: activeVersionId } },
                    },
                  },
                },
              }),
              getLastRateLimit,
            );
          }

          assertAppleOk(
            await client.PATCH("/v1/reviewSubmissions/{id}", {
              params: { path: { id: reviewSubmissionId } },
              body: {
                data: {
                  type: "reviewSubmissions",
                  id: reviewSubmissionId,
                  attributes: { submitted: true },
                },
              },
            }),
            getLastRateLimit,
          );
        }

        for (const item of reviewSubmitItems) {
          appliedIds.push(item.changeItemId);
        }
      } catch (err) {
        reviewSubmissionError = err instanceof Error ? err.message : String(err);
        const isInvalidSavedSub =
          err instanceof AppleApiError && (err.code === "APP_MISMATCH" || err.status === 404);
        if (!reviewSubmissionId && savedSubUsable && existingSubmissionId && !isInvalidSavedSub) {
          reviewSubmissionId = existingSubmissionId;
        }
      }
    }
  }

  return {
    appliedIds,
    waitingForReleaseIds,
    failedItems,
    targetVersionId: resolvedTargetVersion?.id ?? activeVersionId,
    targetVersionString:
      resolvedTargetVersion?.attributes?.versionString ?? activeVersion?.attributes?.versionString,
    targetVersionState: readAppleVersionState(resolvedTargetVersion?.attributes),
    reviewSubmissionId,
    ...(reviewSubmissionError ? { reviewSubmissionError } : {}),
    rateLimit: getLastRateLimit(),
  };
}

/**
 * Poll Apple App Store Connect 4.6.1 for current version / submission / live-field status.
 */
export async function pollAppleStatus(
  credentials: AppleCredentials,
  params: {
    appId: string;
    versionId?: string;
    reviewSubmissionId?: string;
    expectedVersionLocFields?: Array<{ locale: string; field: string; expectedValue: string }>;
  },
): Promise<{
  versionState?: AppleVersionState | string;
  phasedReleaseState?: string;
  reviewSubmissionState?: AppleReviewSubmissionState | string;
  liveFieldsMatched: boolean;
  rateLimit?: AppleRateLimitInfo;
}> {
  const { client, getLastRateLimit } = createAppleClient(credentials);
  let versionState: AppleVersionState | string | undefined;
  let phasedReleaseState: string | undefined;
  let reviewSubmissionState: AppleReviewSubmissionState | string | undefined;
  let liveFieldsMatched = false;

  if (params.versionId) {
    const vData = assertAppleOk(
      await client.GET("/v1/appStoreVersions/{id}", {
        params: {
          path: { id: params.versionId },
          query: { include: ["appStoreVersionLocalizations", "appStoreVersionPhasedRelease"] },
        },
      }),
      getLastRateLimit,
    );
    versionState = readAppleVersionState(vData.data.attributes);
    const pr = (vData.included ?? []).find(
      (inc): inc is AppleSchemas["AppStoreVersionPhasedRelease"] =>
        inc.type === "appStoreVersionPhasedReleases",
    );
    phasedReleaseState = pr?.attributes?.phasedReleaseState;
    if (params.expectedVersionLocFields && params.expectedVersionLocFields.length > 0) {
      const locs = (vData.included ?? []).filter(
        (inc): inc is AppleSchemas["AppStoreVersionLocalization"] =>
          inc.type === "appStoreVersionLocalizations",
      );
      liveFieldsMatched = params.expectedVersionLocFields.every((exp) => {
        const loc = locs.find((l) => l.attributes?.locale === exp.locale);
        const actual = (loc?.attributes as Record<string, unknown> | undefined)?.[exp.field];
        return String(actual ?? "") === exp.expectedValue;
      });
    }
  }

  if (params.reviewSubmissionId) {
    const sData = assertAppleOk(
      await client.GET("/v1/reviewSubmissions/{id}", {
        params: {
          path: { id: params.reviewSubmissionId },
          query: { include: ["appStoreVersionForReview"] },
        },
      }),
      getLastRateLimit,
    );
    reviewSubmissionState = sData.data.attributes?.state;
    const reviewedVer = (sData.included ?? []).find(
      (inc): inc is AppleSchemas["AppStoreVersion"] => inc.type === "appStoreVersions",
    );
    if (!versionState && reviewedVer) {
      versionState = readAppleVersionState(reviewedVer.attributes);
    }
    if (
      !phasedReleaseState &&
      reviewedVer?.id &&
      (versionState === "READY_FOR_DISTRIBUTION" || versionState === "READY_FOR_SALE")
    ) {
      const prVer = assertAppleOk(
        await client.GET("/v1/appStoreVersions/{id}", {
          params: {
            path: { id: reviewedVer.id },
            query: { include: ["appStoreVersionPhasedRelease"] },
          },
        }),
        getLastRateLimit,
      );
      const pr = (prVer.included ?? []).find(
        (inc): inc is AppleSchemas["AppStoreVersionPhasedRelease"] =>
          inc.type === "appStoreVersionPhasedReleases",
      );
      phasedReleaseState = pr?.attributes?.phasedReleaseState;
    }
  }

  return {
    versionState,
    phasedReleaseState,
    reviewSubmissionState,
    liveFieldsMatched,
    rateLimit: getLastRateLimit(),
  };
}

/**
 * Look up a single Apple App Store Connect app by its exact bundleId.
 */
export async function findAppleAppByBundleId(
  credentials: AppleCredentials,
  bundleId: string,
): Promise<{
  ok: boolean;
  found: boolean;
  app?: DiscoveredAppleApp;
  errorCode?: string;
  errorMessage?: string;
}> {
  const formatErr = validateAppleCredentialFormat(credentials);
  if (formatErr) {
    return { ok: false, found: false, errorCode: "INVALID_FORMAT", errorMessage: formatErr };
  }
  const { client, getLastRateLimit } = createAppleClient(credentials);
  try {
    const res = await client.GET("/v1/apps", {
      params: {
        query: {
          "filter[bundleId]": [bundleId.trim()],
          limit: 5,
          include: ["appStoreVersions"],
          "limit[appStoreVersions]": 20,
        },
      },
    });
    const data = assertAppleOk(res, getLastRateLimit);
    const match = (data.data ?? []).find(
      (a) => a.attributes?.bundleId?.toLowerCase() === bundleId.trim().toLowerCase(),
    );
    if (!match) return { ok: true, found: false };
    const versionById = new Map<string, AppleSchemas["AppStoreVersion"]>();
    for (const inc of data.included ?? []) {
      if (inc.type === "appStoreVersions") versionById.set(inc.id, inc);
    }
    const versions = (match.relationships?.appStoreVersions?.data ?? [])
      .map((r) => versionById.get(r.id))
      .filter((v): v is AppleSchemas["AppStoreVersion"] => Boolean(v));
    const platforms = Array.from(
      new Set(
        versions
          .map((v) => v.attributes?.platform)
          .filter((p): p is NonNullable<typeof p> => Boolean(p)),
      ),
    );
    const liveVer = versions.find((v) =>
      APPLE_LIVE_STATES.has(readAppleVersionState(v.attributes) ?? ""),
    );
    const editVer = versions.find((v) =>
      APPLE_EDITABLE_VERSION_STATES.has(readAppleVersionState(v.attributes) ?? ""),
    );
    return {
      ok: true,
      found: true,
      app: {
        store: "apple",
        externalId: match.id,
        bundleId: match.attributes?.bundleId ?? bundleId.trim(),
        name: match.attributes?.name ?? bundleId.trim(),
        sku: match.attributes?.sku ?? "",
        primaryLocale: match.attributes?.primaryLocale ?? "en-US",
        platforms: platforms.length > 0 ? platforms : ["IOS"],
        liveVersion: liveVer?.attributes?.versionString,
        editableVersion: editVer?.attributes?.versionString,
      },
    };
  } catch (err) {
    const apiErr = err instanceof AppleApiError ? err : undefined;
    return {
      ok: false,
      found: false,
      errorCode: apiErr?.code ?? "APPLE_LOOKUP_FAILED",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
}

const APPLE_WEBHOOK_EVENTS: AppleSchemas["WebhookEventType"][] = [
  "APP_STORE_VERSION_APP_VERSION_STATE_UPDATED",
  "BUILD_UPLOAD_STATE_UPDATED",
  "BUILD_BETA_DETAIL_EXTERNAL_BUILD_STATE_UPDATED",
  "BETA_FEEDBACK_CRASH_SUBMISSION_CREATED",
  "BETA_FEEDBACK_SCREENSHOT_SUBMISSION_CREATED",
];

/**
 * Create or update an App Store Connect webhook for real-time version/build/beta status updates.
 */
export async function ensureAppleWebhook(
  credentials: AppleCredentials,
  params: {
    appId: string;
    url: string;
    secret: string;
    name?: string;
    existingWebhookId?: string;
  },
): Promise<{ ok: true; webhookId: string } | { ok: false; warning: string }> {
  const { client, getLastRateLimit } = createAppleClient(credentials);
  try {
    const listRes = await client.GET("/v1/apps/{id}/webhooks", {
      params: { path: { id: params.appId }, query: { limit: 20 } },
    });
    const listData =
      listRes.response.ok && listRes.data ? listRes.data.data ?? [] : [];
    const existing = listData.find(
      (w) =>
        (params.existingWebhookId && w.id === params.existingWebhookId) ||
        w.attributes?.url === params.url,
    );
    if (existing) {
      assertAppleOk(
        await client.PATCH("/v1/webhooks/{id}", {
          params: { path: { id: existing.id } },
          body: {
            data: {
              type: "webhooks",
              id: existing.id,
              attributes: {
                enabled: true,
                name: params.name ?? "Disposabl Publishing",
                url: params.url,
                secret: params.secret,
                eventTypes: APPLE_WEBHOOK_EVENTS,
              },
            },
          },
        }),
        getLastRateLimit,
      );
      return { ok: true, webhookId: existing.id };
    }
    const created = assertAppleOk(
      await client.POST("/v1/webhooks", {
        body: {
          data: {
            type: "webhooks",
            attributes: {
              enabled: true,
              name: params.name ?? "Disposabl Publishing",
              url: params.url,
              secret: params.secret,
              eventTypes: APPLE_WEBHOOK_EVENTS,
            },
            relationships: {
              app: { data: { type: "apps", id: params.appId } },
            },
          },
        },
      }),
      getLastRateLimit,
    );
    return { ok: true, webhookId: created.data.id };
  } catch (err) {
    return {
      ok: false,
      warning: `Could not register Apple webhook (falling back to polling): ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export type AppleStoreDirectAction =
  | { type: "release_now"; versionId: string }
  | {
      type: "phased_release";
      versionId: string;
      phasedReleaseId?: string;
      state: "ACTIVE" | "PAUSED" | "COMPLETE" | "INACTIVE";
    }
  | { type: "cancel_submission"; reviewSubmissionId: string }
  | { type: "reply_review"; reviewId: string; responseBody: string };

/**
 * Direct post-submit / live App Store Connect 4.6.1 actions, verified against the linked `appId`.
 */
export async function performAppleStoreAction(
  credentials: AppleCredentials,
  appId: string,
  action: AppleStoreDirectAction,
): Promise<{ ok: true; summary: string }> {
  const { client, getLastRateLimit } = createAppleClient(credentials);

  const assertVersionOwnedByApp = async (versionId: string) => {
    const verData = assertAppleOk(
      await client.GET("/v1/appStoreVersions/{id}", {
        params: {
          path: { id: versionId },
          query: { include: ["app", "appStoreVersionPhasedRelease"] },
        },
      }),
      getLastRateLimit,
    );
    const ownerAppId = verData.data.relationships?.app?.data?.id;
    if (ownerAppId !== appId) {
      throw new AppleApiError(
        `App Store version ${versionId} does not belong to linked Apple app ${appId}.`,
        { status: 403, code: "APP_MISMATCH" },
      );
    }
    return verData.data;
  };

  if (action.type === "release_now") {
    await assertVersionOwnedByApp(action.versionId);
    assertAppleOk(
      await client.POST("/v1/appStoreVersionReleaseRequests", {
        body: {
          data: {
            type: "appStoreVersionReleaseRequests",
            relationships: {
              appStoreVersion: {
                data: { type: "appStoreVersions", id: action.versionId },
              },
            },
          },
        },
      }),
      getLastRateLimit,
    );
    return { ok: true, summary: `Requested immediate release for App Store version ${action.versionId}.` };
  }

  if (action.type === "phased_release") {
    if (!isApplePhasedReleaseState(action.state)) {
      throw new AppleApiError(`Invalid phased release state "${action.state}".`, { status: 400 });
    }
    const ver = await assertVersionOwnedByApp(action.versionId);
    const linkedPrId = ver.relationships?.appStoreVersionPhasedRelease?.data?.id;
    if (action.phasedReleaseId && linkedPrId !== action.phasedReleaseId) {
      throw new AppleApiError(
        `Phased release ${action.phasedReleaseId} does not belong to App Store version ${action.versionId} on linked app ${appId}.`,
        { status: 403, code: "APP_MISMATCH" },
      );
    }
    const targetPrId = action.phasedReleaseId ?? linkedPrId;
    if (targetPrId) {
      assertAppleOk(
        await client.PATCH("/v1/appStoreVersionPhasedReleases/{id}", {
          params: { path: { id: targetPrId } },
          body: {
            data: {
              type: "appStoreVersionPhasedReleases",
              id: targetPrId,
              attributes: { phasedReleaseState: action.state },
            },
          },
        }),
        getLastRateLimit,
      );
    } else {
      assertAppleOk(
        await client.POST("/v1/appStoreVersionPhasedReleases", {
          body: {
            data: {
              type: "appStoreVersionPhasedReleases",
              attributes: { phasedReleaseState: action.state },
              relationships: {
                appStoreVersion: {
                  data: { type: "appStoreVersions", id: action.versionId },
                },
              },
            },
          },
        }),
        getLastRateLimit,
      );
    }
    return { ok: true, summary: `Updated Apple phased release to ${action.state}.` };
  }

  if (action.type === "cancel_submission") {
    const subData = assertAppleOk(
      await client.GET("/v1/reviewSubmissions/{id}", {
        params: {
          path: { id: action.reviewSubmissionId },
          query: { include: ["app"] },
        },
      }),
      getLastRateLimit,
    );
    const ownerAppId = subData.data.relationships?.app?.data?.id;
    if (ownerAppId !== appId) {
      throw new AppleApiError(
        `Review submission ${action.reviewSubmissionId} does not belong to linked Apple app ${appId}.`,
        { status: 403, code: "APP_MISMATCH" },
      );
    }
    assertAppleOk(
      await client.PATCH("/v1/reviewSubmissions/{id}", {
        params: { path: { id: action.reviewSubmissionId } },
        body: {
          data: {
            type: "reviewSubmissions",
            id: action.reviewSubmissionId,
            attributes: { canceled: true },
          },
        },
      }),
      getLastRateLimit,
    );
    return { ok: true, summary: `Canceled Apple review submission ${action.reviewSubmissionId}.` };
  }

  // Verify the review belongs to the linked Apple app before posting a developer reply
  const reviewsData = assertAppleOk(
    await client.GET("/v1/apps/{id}/customerReviews", {
      params: {
        path: { id: appId },
        query: { limit: 200, "fields[customerReviews]": ["rating"] },
      },
    }),
    getLastRateLimit,
  );
  let foundReview = (reviewsData.data ?? []).some((r) => r.id === action.reviewId);
  let nextUrl = !foundReview ? reviewsData.links?.next : undefined;
  let pages = 1;
  while (!foundReview && nextUrl && pages < 5) {
    pages++;
    const jwt = await signAppleAscJwt({
      issuerId: credentials.issuerId,
      keyId: credentials.keyId,
      privateKeyPem: normalizePemPrivateKey(credentials.privateKeyPem),
    });
    const pageRes = await fetch(nextUrl, {
      headers: { Authorization: `Bearer ${jwt}`, Accept: "application/json" },
    });
    if (!pageRes.ok) break;
    const pageJson = (await pageRes.json().catch(() => null)) as {
      data?: Array<{ id?: string }>;
      links?: { next?: string };
    } | null;
    foundReview = Boolean(pageJson?.data?.some((r) => r.id === action.reviewId));
    nextUrl = !foundReview ? pageJson?.links?.next : undefined;
  }
  if (!foundReview) {
    throw new AppleApiError(
      `Customer review ${action.reviewId} does not belong to linked Apple app ${appId}.`,
      { status: 403, code: "APP_MISMATCH" },
    );
  }

  assertAppleOk(
    await client.POST("/v1/customerReviewResponses", {
      body: {
        data: {
          type: "customerReviewResponses",
          attributes: { responseBody: action.responseBody },
          relationships: {
            review: { data: { type: "customerReviews", id: action.reviewId } },
          },
        },
      },
    }),
    getLastRateLimit,
  );
  return { ok: true, summary: `Posted developer reply to Apple review ${action.reviewId}.` };
}

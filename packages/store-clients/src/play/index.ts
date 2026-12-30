import { Readable } from "node:stream";
import { androidpublisher, type androidpublisher_v3 } from "@googleapis/androidpublisher";
import {
  playdeveloperreporting,
  type playdeveloperreporting_v1beta1,
} from "@googleapis/playdeveloperreporting";
import { JWT } from "google-auth-library";
import {
  PLAY_IMAGE_TYPES,
  isPlayImageType,
  isPlayReleaseStatus,
  type PlayImageType,
} from "../policies";

export class PlayApiError extends Error {
  status?: number;
  code: string;
  reason?: string;
  service?: string;
  activationUrl?: string;

  constructor(
    message: string,
    opts: {
      status?: number;
      code: string;
      reason?: string;
      service?: string;
      activationUrl?: string;
    },
  ) {
    super(message);
    this.name = "PlayApiError";
    this.status = opts.status;
    this.code = opts.code;
    this.reason = opts.reason;
    this.service = opts.service;
    this.activationUrl = opts.activationUrl;
  }
}

export interface PlayServiceAccountCredentials {
  type?: string;
  project_id: string;
  private_key_id?: string;
  private_key: string;
  client_email: string;
  client_id?: string;
  token_uri?: string;
}

export function parsePlayServiceAccountJson(raw: string): PlayServiceAccountCredentials {
  let candidate = raw.trim();
  // Support base64-encoded service account JSON (common in CI / Convex env vars)
  if (candidate && !candidate.startsWith("{") && !candidate.startsWith('"')) {
    try {
      const decoded = Buffer.from(candidate.replace(/\s+/g, ""), "base64").toString("utf8").trim();
      if (decoded.startsWith("{")) {
        candidate = decoded;
      }
    } catch {
      // Ignore and let JSON.parse report standard error
    }
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(candidate);
    if (typeof parsed === "string") {
      parsed = JSON.parse(parsed);
    }
  } catch {
    throw new Error("Invalid Google Play Service Account JSON: failed to parse JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Invalid Google Play Service Account JSON: expected a JSON object.");
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.client_email !== "string" || !obj.client_email.includes("@")) {
    throw new Error("Service Account JSON is missing a valid 'client_email' field.");
  }
  if (
    typeof obj.private_key !== "string" ||
    !obj.private_key.includes("BEGIN PRIVATE KEY")
  ) {
    throw new Error("Service Account JSON is missing a valid PEM 'private_key' field.");
  }
  if (typeof obj.project_id !== "string" || !obj.project_id.trim()) {
    throw new Error("Service Account JSON is missing a 'project_id' field.");
  }
  return {
    type: typeof obj.type === "string" ? obj.type : "service_account",
    project_id: obj.project_id,
    private_key_id: typeof obj.private_key_id === "string" ? obj.private_key_id : undefined,
    private_key: obj.private_key.replace(/\\n/g, "\n"),
    client_email: obj.client_email,
    client_id: typeof obj.client_id === "string" ? obj.client_id : undefined,
    token_uri: typeof obj.token_uri === "string" ? obj.token_uri : undefined,
  };
}

export function createPlayClients(serviceAccountJson: string): {
  credentials: PlayServiceAccountCredentials;
  auth: JWT;
  publisher: androidpublisher_v3.Androidpublisher;
  reporting: playdeveloperreporting_v1beta1.Playdeveloperreporting;
} {
  const credentials = parsePlayServiceAccountJson(serviceAccountJson);
  // Use google-auth-library's JWT client directly (avoids the deprecated GoogleAuth `credentials` option).
  const auth = new JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: [
      "https://www.googleapis.com/auth/androidpublisher",
      "https://www.googleapis.com/auth/playdeveloperreporting",
    ],
  });

  return {
    credentials,
    auth,
    publisher: androidpublisher({ version: "v3", auth }),
    reporting: playdeveloperreporting({ version: "v1beta1", auth }),
  };
}

export interface DiscoveredPlayApp {
  store: "play";
  externalId: string; // packageName
  packageName: string;
  name: string;
  defaultLanguage: string;
  iconUrl?: string;
  tracks: string[];
  publisherAccessVerified: boolean;
  publisherError?: string;
}

export interface PlayValidationResult {
  ok: boolean;
  clientEmail?: string;
  projectId?: string;
  apps: DiscoveredPlayApp[];
  empty: boolean;
  reportingApiEnabled: boolean;
  enableApiUrl?: string;
  warning?: string;
  errorCode?: string;
  errorMessage?: string;
}

interface ParsedGoogleApiError {
  code: string;
  message: string;
  status?: number;
  reason?: string;
  service?: string;
  activationUrl?: string;
}

function extractGoogleApiError(err: unknown): ParsedGoogleApiError {
  const e = err as {
    code?: number | string;
    status?: number;
    message?: string;
    response?: {
      status?: number;
      data?: {
        error?:
          | {
              message?: string;
              status?: string;
              code?: number;
              errors?: Array<{ reason?: string; message?: string }>;
              details?: Array<{
                reason?: string;
                metadata?: { activationUrl?: string; service?: string };
                links?: Array<{ url?: string; description?: string }>;
              }>;
            }
          | string;
      };
    };
  };
  const status = e.response?.status ?? (typeof e.code === "number" ? e.code : e.status);
  const dataErr = e.response?.data?.error;
  const apiMsg =
    typeof dataErr === "string"
      ? dataErr
      : dataErr?.message ?? e.message ?? "Google Play API request failed.";
  const code =
    typeof dataErr === "object" && dataErr?.status
      ? dataErr.status
      : status
        ? `HTTP_${status}`
        : "GOOGLE_API_ERROR";

  let reason: string | undefined;
  let service: string | undefined;
  let activationUrl: string | undefined;

  if (typeof dataErr === "object" && dataErr) {
    for (const detail of dataErr.details ?? []) {
      if (!reason && detail.reason) reason = detail.reason;
      if (!service && detail.metadata?.service) service = detail.metadata.service;
      if (!activationUrl && detail.metadata?.activationUrl) {
        activationUrl = detail.metadata.activationUrl;
      }
      if (!activationUrl && detail.links?.length) {
        const firstUrl = detail.links.find((l) => l.url)?.url;
        if (firstUrl) activationUrl = firstUrl;
      }
    }
    if (!reason && dataErr.errors?.[0]?.reason) {
      reason = dataErr.errors[0].reason;
    }
  }

  if (!activationUrl) {
    const match = apiMsg.match(/https:\/\/console\.[a-zA-Z0-9./?=&_%-]+/);
    if (match) activationUrl = match[0];
  }

  return { code, message: apiMsg, status, reason, service, activationUrl };
}

export function toPlayApiError(err: unknown, context?: string): PlayApiError {
  if (err instanceof PlayApiError) return err;
  const parsed = extractGoogleApiError(err);
  const msg = context ? `${context}: ${parsed.message}` : parsed.message;
  return new PlayApiError(msg, {
    status: parsed.status,
    code: parsed.code,
    reason: parsed.reason,
    service: parsed.service,
    activationUrl: parsed.activationUrl,
  });
}

/**
 * Unwrap a Google API SDK JSON response or throw a structured PlayApiError.
 * Rejects non-2xx statuses and gaxios empty-string / 204 / non-JSON gateway responses
 * so transient failures never silently produce empty snapshot or commit data.
 */
export function assertPlayOk<T>(
  res: { data?: T | null; status?: number; statusText?: string },
  context: string,
): T {
  if (
    (res.status !== undefined && (res.status < 200 || res.status >= 300)) ||
    res.data === undefined ||
    res.data === null ||
    typeof res.data !== "object"
  ) {
    throw new PlayApiError(
      `${context} failed${res.status ? ` (HTTP ${res.status}${res.statusText ? ` ${res.statusText}` : ""})` : ""}: empty or error response from Google Play API.`,
      {
        status: res.status,
        code: res.status ? `HTTP_${res.status}` : "EMPTY_RESPONSE",
      },
    );
  }
  return res.data;
}

export function classifyPlayReportingError(
  err: unknown,
  credentials: Pick<PlayServiceAccountCredentials, "client_email" | "project_id">,
): Pick<PlayValidationResult, "errorCode" | "errorMessage" | "enableApiUrl"> {
  const parsed = extractGoogleApiError(err);
  const isDisabled =
    parsed.reason === "SERVICE_DISABLED" ||
    parsed.reason === "accessNotConfigured" ||
    parsed.message.includes("has not been used") ||
    parsed.message.toLowerCase().includes("api is disabled") ||
    parsed.message.toLowerCase().includes("or it is disabled");

  if (isDisabled) {
    const enableApiUrl =
      parsed.activationUrl ??
      `https://console.cloud.google.com/apis/library/playdeveloperreporting.googleapis.com?project=${encodeURIComponent(credentials.project_id)}`;
    return {
      errorCode: "REPORTING_API_DISABLED",
      enableApiUrl,
      errorMessage: `Google Play Developer Reporting API is not enabled on Google Cloud project "${credentials.project_id}". Enable it so Disposabl Publish can auto-detect all your apps, or use a service account from a project that has Play Developer Reporting API enabled.`,
    };
  }

  if (parsed.status === 403) {
    return {
      errorCode: "REPORTING_PERMISSION_DENIED",
      errorMessage: `Service account "${credentials.client_email}" does not have permission to list apps via Google Play Developer Reporting API. In Google Play Console -> Users and permissions, grant it "View app information and download bulk reports" (and "Manage store presence" to publish), or use a service account with those permissions.`,
    };
  }

  return {
    errorCode: parsed.code,
    errorMessage: parsed.message,
  };
}

/**
 * Validate Google Play Service Account credentials separately, verify OAuth2 token
 * acquisition, REQUIRE Play Developer Reporting API v1beta1 apps.search so all
 * accessible apps are auto-detected, and enrich/verify each app via Android Publisher API v3.
 */
export async function validatePlayCredentials(
  serviceAccountJson: string,
): Promise<PlayValidationResult> {
  let clients: ReturnType<typeof createPlayClients>;
  try {
    clients = createPlayClients(serviceAccountJson);
  } catch (err) {
    return {
      ok: false,
      apps: [],
      empty: true,
      reportingApiEnabled: false,
      errorCode: "INVALID_JSON",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }

  // 1. Verify Google OAuth2 signing works immediately (catches invalid/revoked private keys)
  try {
    const tokenRes = await clients.auth.getAccessToken();
    const token = typeof tokenRes === "string" ? tokenRes : tokenRes?.token;
    if (!token) {
      return {
        ok: false,
        clientEmail: clients.credentials.client_email,
        projectId: clients.credentials.project_id,
        apps: [],
        empty: true,
        reportingApiEnabled: false,
        errorCode: "AUTH_FAILED",
        errorMessage: "Failed to acquire an OAuth2 access token with this service account.",
      };
    }
  } catch (err) {
    const parsed = extractGoogleApiError(err);
    return {
      ok: false,
      clientEmail: clients.credentials.client_email,
      projectId: clients.credentials.project_id,
      apps: [],
      empty: true,
      reportingApiEnabled: false,
      errorCode: parsed.code,
      errorMessage: `Google authentication failed: ${parsed.message}`,
    };
  }

  // 2. Require Play Developer Reporting API (apps:search) to auto-detect all apps
  const discoveredPackages = new Map<string, string>();

  try {
    let pageToken: string | undefined;
    do {
      const searchRes = await clients.reporting.apps.search({
        pageSize: 200,
        pageToken,
      });
      for (const app of searchRes.data.apps ?? []) {
        if (app.packageName) {
          discoveredPackages.set(app.packageName, app.displayName ?? app.packageName);
        }
      }
      pageToken = searchRes.data.nextPageToken ?? undefined;
    } while (pageToken);
  } catch (err) {
    const classified = classifyPlayReportingError(err, clients.credentials);
    return {
      ok: false,
      clientEmail: clients.credentials.client_email,
      projectId: clients.credentials.project_id,
      apps: [],
      empty: true,
      reportingApiEnabled: false,
      enableApiUrl: classified.enableApiUrl,
      errorCode: classified.errorCode,
      errorMessage: classified.errorMessage,
    };
  }

  // 3. Enrich & verify publisher access for each auto-discovered package via Android Publisher API v3
  const apps: DiscoveredPlayApp[] = [];
  let publisherDisabledUrl: string | undefined;
  for (const [packageName, fallbackName] of discoveredPackages.entries()) {
    let editId: string | undefined;
    try {
      const editRes = await clients.publisher.edits.insert({ packageName });
      editId = editRes.data.id ?? undefined;
      if (!editId) throw new Error("Google Play edits.insert did not return an edit ID.");

      const [detailsRes, listingsRes, tracksRes] = await Promise.all([
        clients.publisher.edits.details.get({ packageName, editId }),
        clients.publisher.edits.listings.list({ packageName, editId }),
        clients.publisher.edits.tracks.list({ packageName, editId }),
      ]);

      const defaultLanguage = detailsRes.data.defaultLanguage ?? "en-US";
      const defaultListing =
        (listingsRes.data.listings ?? []).find((l) => l.language === defaultLanguage) ??
        listingsRes.data.listings?.[0];

      let iconUrl: string | undefined;
      try {
        const iconRes = await clients.publisher.edits.images.list({
          packageName,
          editId,
          language: defaultListing?.language ?? defaultLanguage,
          imageType: "icon",
        });
        iconUrl = iconRes.data.images?.[0]?.url ?? undefined;
      } catch {
        // Non-fatal
      }

      apps.push({
        store: "play",
        externalId: packageName,
        packageName,
        name: defaultListing?.title ?? fallbackName,
        defaultLanguage,
        iconUrl,
        tracks: (tracksRes.data.tracks ?? [])
          .map((t) => t.track)
          .filter((t): t is string => Boolean(t)),
        publisherAccessVerified: true,
      });
    } catch (err) {
      const parsed = extractGoogleApiError(err);
      if (
        parsed.reason === "SERVICE_DISABLED" ||
        parsed.reason === "accessNotConfigured" ||
        parsed.message.includes("has not been used")
      ) {
        publisherDisabledUrl =
          parsed.activationUrl ??
          `https://console.cloud.google.com/apis/library/androidpublisher.googleapis.com?project=${encodeURIComponent(clients.credentials.project_id)}`;
      }
      apps.push({
        store: "play",
        externalId: packageName,
        packageName,
        name: fallbackName,
        defaultLanguage: "en-US",
        tracks: [],
        publisherAccessVerified: false,
        publisherError: parsed.message,
      });
    } finally {
      if (editId) {
        await clients.publisher.edits.delete({ packageName, editId }).catch(() => {});
      }
    }
  }

  if (publisherDisabledUrl && apps.length > 0 && apps.every((a) => !a.publisherAccessVerified)) {
    return {
      ok: false,
      clientEmail: clients.credentials.client_email,
      projectId: clients.credentials.project_id,
      apps,
      empty: false,
      reportingApiEnabled: true,
      enableApiUrl: publisherDisabledUrl,
      errorCode: "PUBLISHER_API_DISABLED",
      errorMessage: `Google Play Android Publisher API (v3) is not enabled on Google Cloud project "${clients.credentials.project_id}". Enable it in Google Cloud Console so Disposabl Publish can read and publish your store listings, then retry.`,
    };
  }

  return {
    ok: true,
    clientEmail: clients.credentials.client_email,
    projectId: clients.credentials.project_id,
    apps,
    empty: apps.length === 0,
    reportingApiEnabled: true,
  };
}

export interface PlayMediaAssetSnapshot {
  id: string;
  imageType: string;
  locale: string;
  url: string;
  sha256?: string;
  position: number;
}

export interface PlayListingSnapshot {
  language: string;
  title?: string;
  shortDescription?: string;
  fullDescription?: string;
  video?: string;
}

export interface PlayTrackSnapshot {
  track: string;
  releases: Array<{
    name?: string;
    versionCodes: string[];
    status?: string;
    userFraction?: number;
    inAppUpdatePriority?: number;
    releaseNotes: Array<{ language: string; text: string }>;
  }>;
}

export interface PlayFullSnapshot {
  fetchedAt: number;
  apiVersion: "v3";
  packageName: string;
  details: {
    defaultLanguage: string;
    contactEmail?: string;
    contactPhone?: string;
    contactWebsite?: string;
  };
  listings: PlayListingSnapshot[];
  media: PlayMediaAssetSnapshot[];
  tracks: PlayTrackSnapshot[];
  bundles: Array<{ versionCode?: number; sha256?: string }>;
  apks: Array<{ versionCode?: number; sha256?: string }>;
  testersByTrack: Record<string, string[]>;
  servingReleases: Array<{
    track?: string;
    versionCodes: string[];
  }>;
  recentReviews?: Array<{
    reviewId: string;
    authorName?: string;
    starRating?: number;
    text?: string;
    lastModified?: string;
    developerReply?: string;
  }>;
  monetizationSummary: {
    subscriptionCount: number;
    inAppProductCount: number;
    recentReviewCount: number;
  };
}

/**
 * Verify direct access to a single Google Play packageName without running an account-wide discovery scan.
 */
export async function verifyPlayPackageAccess(
  serviceAccountJson: string,
  packageName: string,
): Promise<{
  ok: boolean;
  packageName: string;
  defaultLanguage?: string;
  title?: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  let clients: ReturnType<typeof createPlayClients>;
  try {
    clients = createPlayClients(serviceAccountJson);
  } catch (err) {
    return {
      ok: false,
      packageName,
      errorCode: "INVALID_JSON",
      errorMessage: err instanceof Error ? err.message : String(err),
    };
  }
  let editId: string | undefined;
  try {
    const edit = assertPlayOk(
      await clients.publisher.edits.insert({ packageName }),
      `Google Play edits.insert (${packageName})`,
    );
    editId = edit.id ?? undefined;
    if (!editId) {
      return {
        ok: false,
        packageName,
        errorCode: "MISSING_EDIT_ID",
        errorMessage: "Google Play did not return an edit ID.",
      };
    }
    const [detailsRes, listingsRes] = await Promise.all([
      clients.publisher.edits.details.get({ packageName, editId }),
      clients.publisher.edits.listings.list({ packageName, editId }),
    ]);
    const details = assertPlayOk(detailsRes, `Google Play edits.details.get (${packageName})`);
    const listings = assertPlayOk(listingsRes, `Google Play edits.listings.list (${packageName})`);
    const primary =
      listings.listings?.find((l) => l.language === details.defaultLanguage) ??
      listings.listings?.[0];
    return {
      ok: true,
      packageName,
      defaultLanguage: details.defaultLanguage ?? "en-US",
      title: primary?.title ?? undefined,
    };
  } catch (err) {
    const parsed = toPlayApiError(err);
    return {
      ok: false,
      packageName,
      errorCode: parsed.code,
      errorMessage: parsed.message,
    };
  } finally {
    if (editId) {
      await clients.publisher.edits.delete({ packageName, editId }).catch(() => {});
    }
  }
}

/**
 * Fetch the COMPLETE live snapshot of a Google Play app using official
 * @googleapis/androidpublisher v3 + @googleapis/playdeveloperreporting v1beta1.
 */
export async function fetchFullPlayAppSnapshot(
  serviceAccountJson: string,
  packageName: string,
): Promise<PlayFullSnapshot> {
  const { publisher, reporting } = createPlayClients(serviceAccountJson);

  const editData = assertPlayOk(
    await publisher.edits.insert({ packageName }),
    `Google Play edits.insert (${packageName})`,
  );
  const editId = editData.id;
  if (!editId) {
    throw new PlayApiError(`Google Play edits.insert did not return an edit ID for ${packageName}.`, {
      code: "MISSING_EDIT_ID",
    });
  }

  try {
    const [detailsRes, listingsRes, tracksRes, bundlesRes, apksRes] = await Promise.all([
      publisher.edits.details.get({ packageName, editId }),
      publisher.edits.listings.list({ packageName, editId }),
      publisher.edits.tracks.list({ packageName, editId }),
      publisher.edits.bundles.list({ packageName, editId }).catch(() => ({ data: { bundles: [] } })),
      publisher.edits.apks.list({ packageName, editId }).catch(() => ({ data: { apks: [] } })),
    ]);

    const detailsData = assertPlayOk(detailsRes, `Google Play edits.details.get (${packageName})`);
    const listingsData = assertPlayOk(listingsRes, `Google Play edits.listings.list (${packageName})`);
    const tracksData = assertPlayOk(tracksRes, `Google Play edits.tracks.list (${packageName})`);

    const listings: PlayListingSnapshot[] = (listingsData.listings ?? []).map((l) => ({
      language: l.language ?? detailsData.defaultLanguage ?? "en-US",
      title: l.title ?? undefined,
      shortDescription: l.shortDescription ?? undefined,
      fullDescription: l.fullDescription ?? undefined,
      video: l.video ?? undefined,
    }));

    // Fetch ALL 8 Play image types for EVERY locale
    // Only treat 404/403 as empty; propagate transient 429/5xx errors so syncAppNode never wipes mirrored media.
    const media: PlayMediaAssetSnapshot[] = [];
    for (const listing of listings) {
      const results = await Promise.all(
        PLAY_IMAGE_TYPES.map(async (imageType) => {
          try {
            const r = await publisher.edits.images.list({
              packageName,
              editId,
              language: listing.language,
              imageType,
            });
            const data = assertPlayOk(
              r,
              `Google Play edits.images.list (${packageName}/${listing.language}/${imageType})`,
            );
            return { imageType, images: data.images ?? [] };
          } catch (err) {
            const parsed = toPlayApiError(err);
            if (parsed.status === 404 || parsed.status === 403) {
              return { imageType, images: [] as androidpublisher_v3.Schema$Image[] };
            }
            throw parsed;
          }
        }),
      );

      for (const { imageType, images } of results) {
        images.forEach((img, idx) => {
          if (!img.id || !img.url) return;
          media.push({
            id: img.id,
            imageType,
            locale: listing.language,
            url: img.url,
            sha256: img.sha256 ?? undefined,
            position: idx,
          });
        });
      }
    }

    const tracks: PlayTrackSnapshot[] = (tracksData.tracks ?? []).map((t) => ({
      track: t.track ?? "production",
      releases: (t.releases ?? []).map((r) => ({
        name: r.name ?? undefined,
        versionCodes: (r.versionCodes ?? []).map(String),
        status: r.status ?? undefined,
        userFraction: r.userFraction ?? undefined,
        inAppUpdatePriority: r.inAppUpdatePriority ?? undefined,
        releaseNotes: (r.releaseNotes ?? [])
          .filter((n): n is { language: string; text: string } => Boolean(n.language))
          .map((n) => ({ language: n.language, text: n.text ?? "" })),
      })),
    }));

    // Optional testers per non-production track
    const testersByTrack: Record<string, string[]> = {};
    for (const t of tracks) {
      if (t.track === "production") continue;
      try {
        const res = await publisher.edits.testers.get({
          packageName,
          editId,
          track: t.track,
        });
        if (res.data.googleGroups?.length) {
          testersByTrack[t.track] = res.data.googleGroups;
        }
      } catch {
        // Not all tracks have tester groups
      }
    }

    // Optional monetization, reviews, and live serving releases
    // Prefer modern Play v3 monetization.onetimeproducts over legacy inappproducts.
    const [subsRes, oneTimeRes, reviewsRes, filterRes] = await Promise.all([
      publisher.monetization.subscriptions
        .list({ packageName, pageSize: 100 })
        .catch(() => ({ data: { subscriptions: [] } })),
      publisher.monetization.onetimeproducts
        .list({ packageName, pageSize: 100 })
        .catch(() => ({ data: { oneTimeProducts: [] } })),
      publisher.reviews
        .list({ packageName, maxResults: 20 })
        .catch(() => ({ data: { reviews: [] } })),
      reporting.apps
        .fetchReleaseFilterOptions({ name: `apps/${packageName}` })
        .catch(() => ({ data: { tracks: [] } })),
    ]);

    const servingReleases: Array<{ track?: string; versionCodes: string[] }> = [];
    for (const tr of filterRes.data.tracks ?? []) {
      const codes: string[] = [];
      for (const rel of tr.servingReleases ?? []) {
        for (const vc of rel.versionCodes ?? []) {
          codes.push(String(vc));
        }
      }
      if (codes.length > 0) {
        servingReleases.push({
          track: tr.displayName ?? undefined,
          versionCodes: codes,
        });
      }
    }

    return {
      fetchedAt: Date.now(),
      apiVersion: "v3",
      packageName,
      details: {
        defaultLanguage: detailsData.defaultLanguage ?? "en-US",
        contactEmail: detailsData.contactEmail ?? undefined,
        contactPhone: detailsData.contactPhone ?? undefined,
        contactWebsite: detailsData.contactWebsite ?? undefined,
      },
      listings,
      media,
      tracks,
      bundles: (bundlesRes.data.bundles ?? []).map((b) => ({
        versionCode: b.versionCode ?? undefined,
        sha256: b.sha256 ?? undefined,
      })),
      apks: (apksRes.data.apks ?? []).map((a) => ({
        versionCode: a.versionCode ?? undefined,
        sha256: a.binary?.sha256 ?? undefined,
      })),
      testersByTrack,
      servingReleases,
      recentReviews: (reviewsRes.data.reviews ?? []).map((rev) => {
        const userComment = rev.comments?.[0]?.userComment;
        const devComment = rev.comments?.find((c) => c.developerComment)?.developerComment;
        return {
          reviewId: rev.reviewId ?? "",
          authorName: rev.authorName ?? undefined,
          starRating: userComment?.starRating ?? undefined,
          text: userComment?.text ?? undefined,
          lastModified: userComment?.lastModified?.seconds ?? undefined,
          developerReply: devComment?.text ?? undefined,
        };
      }),
      monetizationSummary: {
        subscriptionCount: subsRes.data.subscriptions?.length ?? 0,
        inAppProductCount: oneTimeRes.data.oneTimeProducts?.length ?? 0,
        recentReviewCount: reviewsRes.data.reviews?.length ?? 0,
      },
    };
  } finally {
    await publisher.edits.delete({ packageName, editId }).catch(() => {});
  }
}

export interface PlayChangePlanItem {
  changeItemId: string;
  fieldKey: string;
  locale?: string;
  track?: string;
  afterValue?: string;
  mediaOp?: "upload" | "replace" | "delete" | "reorder";
  imageType?: string;
  externalMediaId?: string;
  mediaBytes?: Uint8Array;
  mediaMimeType?: string;
}

export interface PlayUpdatedTrackSummary {
  track: string;
  versionCodes: string[];
  name?: string;
  status?: string;
  userFraction?: number;
}

export interface PlayApplyResult {
  appliedIds: string[];
  failedItems: Array<{ changeItemId: string; error: string }>;
  validated: boolean;
  committed: boolean;
  changesNotSentForReview: boolean;
  commitMessage?: string;
  updatedTracks?: PlayUpdatedTrackSummary[];
}

export interface PlayTrackRolloutPayload {
  status?: string;
  userFraction?: number;
  versionCodes?: string[];
  name?: string;
}

/**
 * Pure release merger for `track.rollout` changes.
 * Google Play only permits `userFraction` on `inProgress` and `halted` releases,
 * so transitioning to `completed` or `draft` omits `userFraction`.
 */
export function mergePlayTrackRolloutRelease(
  existing: androidpublisher_v3.Schema$TrackRelease | undefined,
  payload: PlayTrackRolloutPayload,
  trackName: string,
): androidpublisher_v3.Schema$TrackRelease {
  if (payload.status !== undefined && !isPlayReleaseStatus(payload.status)) {
    throw new PlayApiError(
      `Invalid Google Play release status "${payload.status}". Expected one of: draft, inProgress, halted, completed.`,
      { code: "INVALID_RELEASE_STATUS" },
    );
  }
  if (!existing) {
    if (!payload.versionCodes?.length) {
      throw new PlayApiError(
        `No existing release found on Play track "${trackName}". Provide explicit versionCodes to create the first release on this track.`,
        { code: "TRACK_NOT_FOUND" },
      );
    }
    const nextStatus = payload.status ?? "completed";
    const allowsFraction = nextStatus === "inProgress" || nextStatus === "halted";
    return {
      versionCodes: payload.versionCodes,
      status: nextStatus,
      ...(allowsFraction && payload.userFraction !== undefined
        ? { userFraction: payload.userFraction }
        : {}),
      ...(payload.name ? { name: payload.name } : {}),
      releaseNotes: [],
    };
  }
  const nextStatus = payload.status ?? existing.status;
  const allowsFraction = nextStatus === "inProgress" || nextStatus === "halted";
  const { userFraction: prevFraction, ...restRelease } = existing;
  const nextFraction = allowsFraction ? (payload.userFraction ?? prevFraction) : undefined;
  return {
    ...restRelease,
    ...(nextStatus ? { status: nextStatus } : {}),
    ...(nextFraction !== undefined ? { userFraction: nextFraction } : {}),
    ...(payload.versionCodes ? { versionCodes: payload.versionCodes } : {}),
    ...(payload.name ? { name: payload.name } : {}),
  };
}

/**
 * Apply (or validate in dryRun mode via edits.validate) grouped Google Play v3 changes.
 */
export async function applyPlayChanges(
  serviceAccountJson: string,
  params: {
    packageName: string;
    dryRun?: boolean;
    changesNotSentForReview?: boolean;
    items: PlayChangePlanItem[];
    beforeCommit?: () => Promise<void>;
  },
): Promise<PlayApplyResult> {
  const { publisher } = createPlayClients(serviceAccountJson);
  const { packageName } = params;

  const editData = assertPlayOk(
    await publisher.edits.insert({ packageName }),
    `Google Play edits.insert (${packageName})`,
  );
  const editId = editData.id;
  if (!editId) {
    throw new PlayApiError(`Google Play edits.insert did not return an edit ID for ${packageName}.`, {
      code: "MISSING_EDIT_ID",
    });
  }

  let committed = false;
  let validated = false;
  let changesNotSentForReview = Boolean(params.changesNotSentForReview);
  let commitMessage: string | undefined;
  const appliedIds: string[] = [];
  const failedItems: Array<{ changeItemId: string; error: string }> = [];
  const updatedTracks: PlayUpdatedTrackSummary[] = [];

  try {
    // Load existing details & listings so partial edits preserve untouched fields
    const [existingDetailsRes, existingListingsRes, existingTracksRes] = await Promise.all([
      publisher.edits.details.get({ packageName, editId }),
      publisher.edits.listings.list({ packageName, editId }),
      publisher.edits.tracks.list({ packageName, editId }),
    ]);

    const existingDetails = assertPlayOk(
      existingDetailsRes,
      `Google Play edits.details.get (${packageName})`,
    );
    const existingListings = assertPlayOk(
      existingListingsRes,
      `Google Play edits.listings.list (${packageName})`,
    );
    const existingTracks = assertPlayOk(
      existingTracksRes,
      `Google Play edits.tracks.list (${packageName})`,
    );

    const detailsBody: androidpublisher_v3.Schema$AppDetails = {
      defaultLanguage: existingDetails.defaultLanguage,
      contactEmail: existingDetails.contactEmail,
      contactPhone: existingDetails.contactPhone,
      contactWebsite: existingDetails.contactWebsite,
    };
    const detailItemIds: string[] = [];

    const listingPatches = new Map<
      string,
      { body: androidpublisher_v3.Schema$Listing; itemIds: string[] }
    >();
    const trackItems: PlayChangePlanItem[] = [];
    const mediaItems: PlayChangePlanItem[] = [];

    for (const item of params.items) {
      if (item.fieldKey.startsWith("details.")) {
        const prop = item.fieldKey.slice("details.".length) as keyof androidpublisher_v3.Schema$AppDetails;
        (detailsBody as Record<string, unknown>)[prop] = item.afterValue ?? "";
        detailItemIds.push(item.changeItemId);
      } else if (item.fieldKey.startsWith("listing.")) {
        const prop = item.fieldKey.slice("listing.".length) as keyof androidpublisher_v3.Schema$Listing;
        const lang = item.locale ?? existingDetails.defaultLanguage ?? "en-US";
        let entry = listingPatches.get(lang);
        if (!entry) {
          const cur = (existingListings.listings ?? []).find((l) => l.language === lang);
          entry = {
            body: {
              language: lang,
              title: cur?.title ?? "",
              shortDescription: cur?.shortDescription ?? "",
              fullDescription: cur?.fullDescription ?? "",
              video: cur?.video ?? undefined,
            },
            itemIds: [],
          };
          listingPatches.set(lang, entry);
        }
        (entry.body as Record<string, unknown>)[prop] = item.afterValue ?? "";
        entry.itemIds.push(item.changeItemId);
      } else if (item.fieldKey.startsWith("track.")) {
        trackItems.push(item);
      } else if (item.fieldKey.startsWith("media.")) {
        mediaItems.push(item);
      }
    }

    // Apply Details
    if (detailItemIds.length > 0) {
      try {
        assertPlayOk(
          await publisher.edits.details.update({
            packageName,
            editId,
            requestBody: detailsBody,
          }),
          `Google Play edits.details.update (${packageName})`,
        );
        appliedIds.push(...detailItemIds);
      } catch (err) {
        const parsed = toPlayApiError(err);
        for (const id of detailItemIds) failedItems.push({ changeItemId: id, error: parsed.message });
      }
    }

    // Apply Listings
    for (const [language, { body, itemIds }] of listingPatches.entries()) {
      try {
        assertPlayOk(
          await publisher.edits.listings.update({
            packageName,
            editId,
            language,
            requestBody: body,
          }),
          `Google Play edits.listings.update (${packageName}/${language})`,
        );
        appliedIds.push(...itemIds);
      } catch (err) {
        const parsed = toPlayApiError(err);
        for (const id of itemIds) failedItems.push({ changeItemId: id, error: parsed.message });
      }
    }

    // Apply Track Updates — merge all rollout + localized release-notes changes per track before one update call
    const trackGroups = new Map<string, PlayChangePlanItem[]>();
    for (const item of trackItems) {
      const trackName = item.track ?? "production";
      const list = trackGroups.get(trackName) ?? [];
      list.push(item);
      trackGroups.set(trackName, list);
    }

    for (const [trackName, groupItems] of trackGroups.entries()) {
      const currentTrack = (existingTracks.tracks ?? []).find((t) => t.track === trackName);
      type TrackRelease = NonNullable<NonNullable<typeof currentTrack>["releases"]>[number];
      const releases: TrackRelease[] = (currentTrack?.releases ?? []).map((r) => ({
        ...r,
        releaseNotes: [...(r.releaseNotes ?? [])],
      }));

      const rolloutItems = groupItems.filter((i) => i.fieldKey === "track.rollout");
      const noteItems = groupItems.filter((i) => i.fieldKey === "track.releaseNotes");
      const mergedItemIds: string[] = [];

      for (const item of rolloutItems) {
        if (!item.afterValue) continue;
        try {
          const payload = JSON.parse(item.afterValue) as PlayTrackRolloutPayload;
          const merged = mergePlayTrackRolloutRelease(releases[0], payload, trackName);
          if (releases.length === 0) releases.push(merged);
          else releases[0] = merged;
          mergedItemIds.push(item.changeItemId);
        } catch (err) {
          const parsed = toPlayApiError(err);
          failedItems.push({ changeItemId: item.changeItemId, error: parsed.message });
        }
      }

      for (const item of noteItems) {
        if (releases.length === 0) {
          failedItems.push({
            changeItemId: item.changeItemId,
            error: `No existing release found on Play track "${trackName}". Include a track.rollout with versionCodes first.`,
          });
          continue;
        }
        const lang = item.locale ?? existingDetails.defaultLanguage ?? "en-US";
        const existingNotes = (releases[0]!.releaseNotes ?? []).filter((n) => n.language !== lang);
        releases[0] = {
          ...releases[0],
          releaseNotes: [...existingNotes, { language: lang, text: item.afterValue ?? "" }],
        };
        mergedItemIds.push(item.changeItemId);
      }

      if (mergedItemIds.length > 0) {
        try {
          assertPlayOk(
            await publisher.edits.tracks.update({
              packageName,
              editId,
              track: trackName,
              requestBody: { track: trackName, releases },
            }),
            `Google Play edits.tracks.update (${packageName}/${trackName})`,
          );
          appliedIds.push(...mergedItemIds);
          const primaryRel = releases[0];
          if (primaryRel) {
            updatedTracks.push({
              track: trackName,
              versionCodes: (primaryRel.versionCodes ?? []).map(String),
              ...(primaryRel.name ? { name: primaryRel.name } : {}),
              ...(primaryRel.status ? { status: primaryRel.status } : {}),
              ...(typeof primaryRel.userFraction === "number"
                ? { userFraction: primaryRel.userFraction }
                : {}),
            });
          }
        } catch (err) {
          const parsed = toPlayApiError(err);
          for (const id of mergedItemIds) {
            failedItems.push({ changeItemId: id, error: parsed.message });
          }
        }
      }
    }

    // Apply Media Operations (Images)
    for (const item of mediaItems) {
      try {
        const language = item.locale ?? existingDetails.defaultLanguage ?? "en-US";
        const rawImageType =
          item.imageType ??
          (item.fieldKey === "media.icon"
            ? "icon"
            : item.fieldKey === "media.featureGraphic"
              ? "featureGraphic"
              : "phoneScreenshots");
        if (!isPlayImageType(rawImageType)) {
          throw new PlayApiError(
            `Invalid Google Play imageType "${rawImageType}". Expected one of: ${PLAY_IMAGE_TYPES.join(", ")}.`,
            { code: "INVALID_IMAGE_TYPE" },
          );
        }
        const imageType: PlayImageType = rawImageType;

        if (item.mediaOp === "delete") {
          if (!item.externalMediaId) {
            throw new PlayApiError("Media deletion requires externalMediaId.", {
              code: "MISSING_EXTERNAL_MEDIA_ID",
            });
          }
          await publisher.edits.images.delete({
            packageName,
            editId,
            language,
            imageType,
            imageId: item.externalMediaId,
          });
          appliedIds.push(item.changeItemId);
        } else if (item.mediaOp === "upload" || item.mediaOp === "replace") {
          if (!item.mediaBytes || item.mediaBytes.byteLength === 0) {
            throw new PlayApiError(
              `Media bytes missing for ${item.mediaOp} (${imageType}). Re-upload media and stage again.`,
              { code: "MISSING_MEDIA_BYTES" },
            );
          }
          if (item.mediaOp === "replace") {
            if (imageType === "icon" || imageType === "featureGraphic" || imageType === "tvBanner") {
              await publisher.edits.images
                .deleteall({ packageName, editId, language, imageType })
                .catch(() => {});
            } else if (item.externalMediaId) {
              await publisher.edits.images.delete({
                packageName,
                editId,
                language,
                imageType,
                imageId: item.externalMediaId,
              });
            }
          }
          assertPlayOk(
            await publisher.edits.images.upload({
              packageName,
              editId,
              language,
              imageType,
              media: {
                mimeType: item.mediaMimeType ?? "image/png",
                body: Readable.from(Buffer.from(item.mediaBytes)),
              },
            }),
            `Google Play edits.images.upload (${packageName}/${language}/${imageType})`,
          );
          appliedIds.push(item.changeItemId);
        }
      } catch (err) {
        const parsed = toPlayApiError(err);
        failedItems.push({ changeItemId: item.changeItemId, error: parsed.message });
      }
    }

    // Fail closed on any item that was neither applied nor recorded as failed (e.g. unknown fieldKey)
    const accounted = new Set<string>([
      ...appliedIds,
      ...failedItems.map((f) => f.changeItemId),
    ]);
    for (const item of params.items) {
      if (!accounted.has(item.changeItemId)) {
        failedItems.push({
          changeItemId: item.changeItemId,
          error: `Unsupported or unhandled Google Play change "${item.fieldKey}" (op=${item.mediaOp ?? "set"}).`,
        });
      }
    }

    // Always run edits.validate against Google Play!
    if (failedItems.length === 0 && appliedIds.length > 0) {
      if (params.beforeCommit) {
        await params.beforeCommit();
      }
      assertPlayOk(
        await publisher.edits.validate({ packageName, editId }),
        `Google Play edits.validate (${packageName})`,
      );
      validated = true;

      if (!params.dryRun) {
        if (params.beforeCommit) {
          await params.beforeCommit();
        }
        try {
          assertPlayOk(
            await publisher.edits.commit({
              packageName,
              editId,
              changesNotSentForReview,
            }),
            `Google Play edits.commit (${packageName})`,
          );
          committed = true;
          commitMessage = changesNotSentForReview
            ? "Committed to Play Console as changes not yet sent for review."
            : "Committed to Google Play for processing/review.";
        } catch (err) {
          const parsed = toPlayApiError(err);
          // Graceful Play fallback when Play Console blocks automatic send-for-review
          if (
            !changesNotSentForReview &&
            parsed.message.toLowerCase().includes("changesnotsentforreview")
          ) {
            assertPlayOk(
              await publisher.edits.commit({
                packageName,
                editId,
                changesNotSentForReview: true,
              }),
              `Google Play edits.commit (${packageName})`,
            );
            committed = true;
            changesNotSentForReview = true;
            commitMessage =
              "Play Console requires manual confirmation: committed with changesNotSentForReview=true. Open Play Console -> Publishing overview -> Send changes for review.";
          } else {
            throw err;
          }
        }
      }
    }

    return {
      appliedIds,
      failedItems,
      validated,
      committed,
      changesNotSentForReview,
      commitMessage,
      ...(updatedTracks.length > 0 ? { updatedTracks } : {}),
    };
  } finally {
    if (!committed) {
      await publisher.edits.delete({ packageName, editId }).catch(() => {});
    }
  }
}

/**
 * Poll Google Play live status.
 * Uses Developer Reporting API alone when no expected listing/detail fields are requested
 * so background status polls never open (and invalidate) an active Android Publisher Edit.
 */
export async function pollPlayStatus(
  serviceAccountJson: string,
  params: {
    packageName: string;
    expectedListingFields?: Array<{ locale: string; field: string; expectedValue: string }>;
    expectedDetailFields?: Array<{ field: string; expectedValue: string }>;
  },
): Promise<{
  fieldsMatched: boolean;
  servingVersionCodes: string[];
}> {
  const { publisher, reporting } = createPlayClients(serviceAccountJson);
  const expectedCount =
    (params.expectedDetailFields?.length ?? 0) +
    (params.expectedListingFields?.length ?? 0);

  const fetchServingVersionCodes = async (throwOnError: boolean): Promise<string[]> => {
    let filterRes;
    try {
      filterRes = await reporting.apps.fetchReleaseFilterOptions({
        name: `apps/${params.packageName}`,
      });
    } catch (err) {
      if (throwOnError) {
        throw toPlayApiError(err, `Google Play Reporting (${params.packageName})`);
      }
      return [];
    }
    const servingVersionCodes: string[] = [];
    for (const tr of filterRes.data.tracks ?? []) {
      for (const rel of tr.servingReleases ?? []) {
        for (const vc of rel.versionCodes ?? []) {
          servingVersionCodes.push(String(vc));
        }
      }
    }
    return servingVersionCodes;
  };

  if (expectedCount === 0) {
    const servingVersionCodes = await fetchServingVersionCodes(true);
    return { fieldsMatched: false, servingVersionCodes };
  }

  const editData = assertPlayOk(
    await publisher.edits.insert({ packageName: params.packageName }),
    `Google Play edits.insert (${params.packageName})`,
  );
  const editId = editData.id;
  if (!editId) {
    throw new PlayApiError("Failed to open Google Play edit for status check.", {
      code: "MISSING_EDIT_ID",
    });
  }

  try {
    const [detailsRes, listingsRes, servingVersionCodes] = await Promise.all([
      publisher.edits.details.get({ packageName: params.packageName, editId }),
      publisher.edits.listings.list({ packageName: params.packageName, editId }),
      fetchServingVersionCodes(false),
    ]);

    const detailsData = assertPlayOk(detailsRes, `Google Play edits.details.get (${params.packageName})`);
    const listingsData = assertPlayOk(listingsRes, `Google Play edits.listings.list (${params.packageName})`);

    let fieldsMatched = true;
    for (const exp of params.expectedDetailFields ?? []) {
      const actual = (detailsData as Record<string, unknown>)[exp.field];
      if (String(actual ?? "") !== exp.expectedValue) fieldsMatched = false;
    }
    for (const exp of params.expectedListingFields ?? []) {
      const listing = (listingsData.listings ?? []).find((l) => l.language === exp.locale);
      const actual = (listing as Record<string, unknown> | undefined)?.[exp.field];
      if (String(actual ?? "") !== exp.expectedValue) fieldsMatched = false;
    }

    return { fieldsMatched, servingVersionCodes };
  } finally {
    await publisher.edits.delete({ packageName: params.packageName, editId }).catch(() => {});
  }
}

export type PlayStoreDirectAction =
  | {
      type: "play_rollout";
      packageName: string;
      track: string;
      status: "inProgress" | "halted" | "completed";
      userFraction?: number;
      changesNotSentForReview?: boolean;
    }
  | {
      type: "reply_review";
      packageName: string;
      reviewId: string;
      replyText: string;
    };

/**
 * Direct post-submit / live Google Play v3 actions (rollout controls and review replies).
 */
export async function performPlayStoreAction(
  serviceAccountJson: string,
  action: PlayStoreDirectAction,
): Promise<{ ok: true; summary: string }> {
  const { publisher } = createPlayClients(serviceAccountJson);

  if (action.type === "reply_review") {
    assertPlayOk(
      await publisher.reviews.reply({
        packageName: action.packageName,
        reviewId: action.reviewId,
        requestBody: { replyText: action.replyText },
      }),
      `Google Play reviews.reply (${action.packageName})`,
    );
    return { ok: true, summary: `Replied to Google Play review ${action.reviewId}.` };
  }

  const editData = assertPlayOk(
    await publisher.edits.insert({ packageName: action.packageName }),
    `Google Play edits.insert (${action.packageName})`,
  );
  const editId = editData.id;
  if (!editId) {
    throw new PlayApiError("Google Play did not return an edit ID.", { code: "MISSING_EDIT_ID" });
  }
  let committed = false;
  try {
    const trackData = assertPlayOk(
      await publisher.edits.tracks.get({
        packageName: action.packageName,
        editId,
        track: action.track,
      }),
      `Google Play edits.tracks.get (${action.packageName}/${action.track})`,
    );
    if (!trackData.releases?.length) {
      throw new PlayApiError(`No release found on Google Play track "${action.track}".`, {
        code: "TRACK_EMPTY",
      });
    }
    const releases = trackData.releases.map((rel, idx) =>
      idx === 0
        ? {
            ...rel,
            status: action.status,
            ...(action.status === "inProgress" && action.userFraction !== undefined
              ? { userFraction: action.userFraction }
              : {}),
            ...(action.status === "completed" ? { userFraction: undefined } : {}),
          }
        : rel,
    );
    assertPlayOk(
      await publisher.edits.tracks.update({
        packageName: action.packageName,
        editId,
        track: action.track,
        requestBody: { track: action.track, releases },
      }),
      `Google Play edits.tracks.update (${action.packageName}/${action.track})`,
    );
    assertPlayOk(
      await publisher.edits.validate({ packageName: action.packageName, editId }),
      `Google Play edits.validate (${action.packageName})`,
    );
    assertPlayOk(
      await publisher.edits.commit({
        packageName: action.packageName,
        editId,
        changesNotSentForReview: Boolean(action.changesNotSentForReview),
      }),
      `Google Play edits.commit (${action.packageName})`,
    );
    committed = true;
    const pct =
      action.status === "inProgress" && action.userFraction !== undefined
        ? ` (${Math.round(action.userFraction * 100)}%)`
        : "";
    return {
      ok: true,
      summary: `Updated Google Play ${action.track} track to ${action.status}${pct}.`,
    };
  } finally {
    if (!committed) {
      await publisher.edits.delete({ packageName: action.packageName, editId }).catch(() => {});
    }
  }
}

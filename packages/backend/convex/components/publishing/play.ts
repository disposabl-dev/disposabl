import { signGoogleServiceAccountJwt } from "./crypto";
import { playConsoleUrl } from "./state";

const PUBLISHER_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
const REPORTING_SCOPE = "https://www.googleapis.com/auth/playdeveloperreporting";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const PUBLISHER_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";
const REPORTING_BASE = "https://playdeveloperreporting.googleapis.com/v1beta1/apps";

export type PlayBuildItem = {
  versionCode: string;
  versionName: string;
  track: string;
  status: string;
  releaseName: string;
  userFraction?: number;
};

export type PlayOverview = {
  testingBuilds: PlayBuildItem[];
  productionReleases: PlayBuildItem[];
  servingProductionVersionCodes: string[];
  reportingAvailable: boolean;
  consoleUrl: string;
};

export const PLAY_USERS_PERMISSIONS_URL =
  "https://play.google.com/console/developers/users-and-permissions";

export function formatPlayPermissionHelp(packageName: string, clientEmail?: string): string {
  const acct = clientEmail || "your Google Play service account";
  return [
    `Google Play service account "${acct}" is missing required permissions for "${packageName}".`,
    `Open ${PLAY_USERS_PERMISSIONS_URL}`,
    `Steps: 1) Find and click "${acct}". 2) Open "App permissions" (or "Account permissions"). 3) Select "${packageName}" and enable: "View app information and download bulk reports", "Manage store presence" (Edit store listing, screenshots & metadata), "Release apps to testing tracks", and "Release to production, exclude devices, and use Play App Signing". 4) Click "Apply" and "Save changes", then retry.`,
  ].join(" ");
}

export class PlayApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?:
      | "in_review_conflict"
      | "changes_not_sent_for_review"
      | "draft_app"
      | "permission_denied"
      | "other",
  ) {
    super(message);
  }
}

function parseServiceAccount(rawJson: string): {
  clientEmail: string;
  privateKey: string;
  tokenUri?: string;
} {
  let parsed: { client_email?: unknown; private_key?: unknown; token_uri?: unknown };
  try {
    parsed = JSON.parse(rawJson) as {
      client_email?: unknown;
      private_key?: unknown;
      token_uri?: unknown;
    };
  } catch {
    throw new Error("Invalid Google Play service account JSON.");
  }
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey = typeof parsed.private_key === "string" ? parsed.private_key : "";
  if (!clientEmail || !privateKey) {
    throw new Error("Google Play service account JSON is missing client_email or private_key.");
  }
  return {
    clientEmail,
    privateKey,
    tokenUri: typeof parsed.token_uri === "string" ? parsed.token_uri : undefined,
  };
}

async function mintGoogleAccessToken(serviceAccountJson: string, scope: string): Promise<string> {
  const { clientEmail, privateKey, tokenUri } = parseServiceAccount(serviceAccountJson);
  const assertion = await signGoogleServiceAccountJwt({
    clientEmail,
    privateKey,
    scope,
    tokenUri,
  });
  const endpoint = tokenUri || TOKEN_ENDPOINT;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    redirect: "error",
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new PlayApiError(
      `Google OAuth token exchange failed (HTTP ${res.status}): ${body.slice(0, 200)}`,
      res.status,
      "other",
    );
  }
  const data = (await res.json()) as { access_token?: string };
  if (!data.access_token) throw new Error("Google OAuth did not return an access_token.");
  return data.access_token;
}

function classifyPlayError(message: string, status?: number): PlayApiError["reason"] {
  const lower = message.toLowerCase();
  if (
    status === 403 ||
    lower.includes("caller does not have permission") ||
    lower.includes("insufficient permission") ||
    lower.includes("permission_denied")
  ) {
    return "permission_denied";
  }
  if (lower.includes("changesnotsentforreview") || lower.includes("cannot be sent for review automatically")) {
    return "changes_not_sent_for_review";
  }
  if (
    lower.includes("changes are currently in review") ||
    lower.includes("error_if_in_review") ||
    lower.includes("already in review") ||
    lower.includes("failed_precondition")
  ) {
    return "in_review_conflict";
  }
  if (lower.includes("only releases with status draft may be created on draft app")) {
    return "draft_app";
  }
  return "other";
}

function createPublisherClient(packageName: string, accessToken: string, clientEmail?: string) {
  const pkg = encodeURIComponent(packageName);
  return async <T = any>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    subPath: string,
    body?: unknown,
    opts?: { upload?: boolean; contentType?: string },
  ): Promise<T> => {
    const base = opts?.upload
      ? `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}`
      : `${PUBLISHER_BASE}/${pkg}`;
    const contentType = opts?.contentType ?? "application/json";
    const serializedBody =
      body === undefined
        ? undefined
        : contentType === "application/json"
          ? JSON.stringify(body)
          : (body as BodyInit);
    const res = await fetch(`${base}${subPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { "Content-Type": contentType } : {}),
      },
      body: serializedBody,
      redirect: "error",
    });
    if (!res.ok) {
      const payload = await res.json().catch(() => null);
      const apiMessage =
        typeof payload?.error?.message === "string"
          ? payload.error.message
          : `HTTP ${res.status}`;
      const reason = classifyPlayError(apiMessage, res.status);
      const detail =
        reason === "permission_denied"
          ? `${apiMessage}. ${formatPlayPermissionHelp(packageName, clientEmail)}`
          : apiMessage;
      throw new PlayApiError(
        `Google Play ${method} ${subPath}: ${detail}`,
        res.status,
        reason,
      );
    }
    if (res.status === 204) return null as T;
    return (await res.json().catch(() => null)) as T;
  };
}

function extractVersionName(releaseName: string, versionCode: string): string {
  const match = releaseName.match(/(\d+\.\d+(?:\.\d+)?(?:-[a-z0-9.]+)?)/i);
  return match?.[1] ?? versionCode;
}

export async function fetchServingProductionVersionCodes(
  serviceAccountJson: string,
  packageName: string,
): Promise<{ available: boolean; versionCodes: string[] }> {
  try {
    const token = await mintGoogleAccessToken(serviceAccountJson, REPORTING_SCOPE);
    const res = await fetch(
      `${REPORTING_BASE}/${encodeURIComponent(packageName)}:fetchReleaseFilterOptions`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        redirect: "error",
      },
    );
    if (!res.ok) return { available: false, versionCodes: [] };
    const data = (await res.json()) as {
      tracks?: Array<{
        type?: string;
        displayName?: string;
        servingReleases?: Array<{ versionCodes?: Array<string | number> }>;
      }>;
    };
    const prod = (data.tracks ?? []).find(
      (t) => t.type === "PRODUCTION" || t.displayName?.toLowerCase() === "production",
    );
    const versionCodes = (prod?.servingReleases ?? []).flatMap((r) =>
      (r.versionCodes ?? []).map((vc) => String(vc)),
    );
    return { available: true, versionCodes: [...new Set(versionCodes)] };
  } catch {
    return { available: false, versionCodes: [] };
  }
}

export async function fetchPlayOverview(
  serviceAccountJson: string,
  packageName: string,
): Promise<PlayOverview> {
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;

  try {
    const [tracksRes, reporting] = await Promise.all([
      api<{ tracks?: any[] }>("GET", `${editPath}/tracks`),
      fetchServingProductionVersionCodes(serviceAccountJson, packageName),
    ]);

    const testingBuilds: PlayBuildItem[] = [];
    const productionReleases: PlayBuildItem[] = [];

    for (const track of tracksRes?.tracks ?? []) {
      const trackName = String(track.track ?? "");
      for (const rel of track.releases ?? []) {
        const codes: string[] = (rel.versionCodes ?? []).map((c: unknown) => String(c));
        const releaseName = String(rel.name ?? codes[0] ?? "");
        const status = String(rel.status ?? "unknown");
        const userFraction =
          typeof rel.userFraction === "number" ? rel.userFraction : undefined;
        for (const vc of codes) {
          const item: PlayBuildItem = {
            versionCode: vc,
            versionName: extractVersionName(releaseName, vc),
            track: trackName,
            status,
            releaseName: releaseName || vc,
            userFraction,
          };
          if (trackName === "production") productionReleases.push(item);
          else testingBuilds.push(item);
        }
      }
    }

    testingBuilds.sort((a, b) => Number(b.versionCode) - Number(a.versionCode));
    productionReleases.sort((a, b) => Number(b.versionCode) - Number(a.versionCode));

    return {
      testingBuilds,
      productionReleases,
      servingProductionVersionCodes: reporting.versionCodes,
      reportingAvailable: reporting.available,
      consoleUrl: playConsoleUrl(packageName),
    };
  } finally {
    await api("DELETE", editPath).catch(() => {});
  }
}

async function commitPlayEdit(
  api: ReturnType<typeof createPublisherClient>,
  editPath: string,
  opts?: {
    replaceInReview?: boolean;
    changesInReviewBehavior?: "CANCEL_IN_REVIEW_AND_SUBMIT" | "ERROR_IF_IN_REVIEW";
  },
): Promise<{ changesNotSentForReview: boolean }> {
  const behavior = opts?.replaceInReview
    ? "CANCEL_IN_REVIEW_AND_SUBMIT"
    : opts?.changesInReviewBehavior;
  const primaryPath = behavior
    ? `${editPath}:commit?changesInReviewBehavior=${behavior}`
    : `${editPath}:commit`;
  try {
    await api("POST", primaryPath);
    return { changesNotSentForReview: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : "";
    const requiresManualSend =
      (err instanceof PlayApiError && err.reason === "changes_not_sent_for_review") ||
      message.toLowerCase().includes("changesnotsentforreview");
    if (!requiresManualSend) throw err;
    await api("POST", `${editPath}:commit?changesNotSentForReview=true`);
    return { changesNotSentForReview: true };
  }
}

export async function promotePlayBuildToProduction(
  serviceAccountJson: string,
  params: {
    packageName: string;
    versionCode: string;
    versionName: string;
    locale?: string;
    whatsNew?: string;
    stagedRolloutFraction?: number;
    replaceInReview?: boolean;
  },
): Promise<{
  rawStoreStatus: string;
  rolloutPercent: number;
  consoleUrl: string;
  changesNotSentForReview: boolean;
}> {
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(params.packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;

  try {
    const isStaged =
      typeof params.stagedRolloutFraction === "number" &&
      params.stagedRolloutFraction > 0 &&
      params.stagedRolloutFraction < 1;

    const releaseBody: Record<string, unknown> = {
      name: `${params.versionName} (${params.versionCode})`,
      versionCodes: [String(params.versionCode)],
      status: isStaged ? "inProgress" : "completed",
      ...(isStaged ? { userFraction: params.stagedRolloutFraction } : {}),
    };
    const trimmedNotes = params.whatsNew?.trim();
    if (trimmedNotes) {
      releaseBody.releaseNotes = [
        { language: params.locale?.trim() || "en-US", text: trimmedNotes.slice(0, 500) },
      ];
    }

    await api("PUT", `${editPath}/tracks/production`, {
      track: "production",
      releases: [releaseBody],
    });

    const commitRes = await commitPlayEdit(api, editPath, {
      replaceInReview: params.replaceInReview,
      changesInReviewBehavior: "ERROR_IF_IN_REVIEW",
    });
    committed = true;

    return {
      rawStoreStatus: commitRes.changesNotSentForReview
        ? "COMMITTED_DRAFT_FOR_CONSOLE_REVIEW"
        : isStaged
          ? "PRODUCTION_IN_PROGRESS"
          : "PRODUCTION_COMMITTED",
      rolloutPercent: isStaged ? Math.round((params.stagedRolloutFraction ?? 0.1) * 100) : 100,
      consoleUrl: playConsoleUrl(params.packageName),
      changesNotSentForReview: commitRes.changesNotSentForReview,
    };
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

export async function updatePlayProductionRollout(
  serviceAccountJson: string,
  params: {
    packageName: string;
    versionCode: string;
    versionName: string;
    action: "expand" | "complete" | "halt" | "resume";
    userFraction?: number;
  },
): Promise<{
  status: "rolling_out" | "live";
  rawStoreStatus: string;
  rolloutPercent: number;
  paused: boolean;
}> {
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(params.packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;

  try {
    const existing = await api<{ releases?: any[] }>("GET", `${editPath}/tracks/production`);
    const current = (existing?.releases ?? []).find((r) =>
      (r.versionCodes ?? []).map(String).includes(String(params.versionCode)),
    );
    const currentFraction =
      typeof current?.userFraction === "number" ? current.userFraction : 0.1;

    let trackStatus: "completed" | "inProgress" | "halted";
    let nextFraction: number | undefined;
    let paused = false;

    if (params.action === "complete") {
      trackStatus = "completed";
    } else if (params.action === "halt") {
      trackStatus = "halted";
      nextFraction = currentFraction;
      paused = true;
    } else if (params.action === "resume") {
      trackStatus = "inProgress";
      nextFraction = currentFraction;
    } else {
      const target = params.userFraction ?? Math.min(1, currentFraction * 2);
      if (target >= 1) {
        trackStatus = "completed";
      } else {
        if (target <= currentFraction) {
          throw new Error(
            `Google Play only allows increasing rollout percentage (currently ${Math.round(currentFraction * 100)}%).`,
          );
        }
        trackStatus = "inProgress";
        nextFraction = target;
      }
    }

    const updatedRelease: Record<string, unknown> = {
      name: current?.name ?? `${params.versionName} (${params.versionCode})`,
      versionCodes: [String(params.versionCode)],
      status: trackStatus,
      ...(nextFraction !== undefined ? { userFraction: nextFraction } : {}),
      ...(Array.isArray(current?.releaseNotes) ? { releaseNotes: current.releaseNotes } : {}),
    };

    const otherReleases = (existing?.releases ?? []).filter(
      (r) => !(r.versionCodes ?? []).map(String).includes(String(params.versionCode)),
    );

    await api("PUT", `${editPath}/tracks/production`, {
      track: "production",
      releases: [updatedRelease, ...otherReleases],
    });
    await api("POST", `${editPath}:commit`);
    committed = true;

    return {
      status: trackStatus === "completed" ? "live" : "rolling_out",
      rawStoreStatus: `PRODUCTION_${trackStatus.toUpperCase()}`,
      rolloutPercent: trackStatus === "completed" ? 100 : Math.round((nextFraction ?? currentFraction) * 100),
      paused,
    };
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

export type PlayListingUpdateInput = {
  packageName: string;
  locale?: string;
  title?: string;
  shortDescription?: string;
  fullDescription?: string;
  video?: string;
  defaultLanguage?: string;
  contactEmail?: string;
  contactPhone?: string;
  contactWebsite?: string;
  track?: string;
  versionCode?: string;
  releaseNotes?: string;
};

export async function updatePlayStoreListing(
  serviceAccountJson: string,
  input: PlayListingUpdateInput,
): Promise<{
  locale: string;
  updatedFields: string[];
  consoleUrl: string;
  changesNotSentForReview?: boolean;
}> {
  const locale = input.locale?.trim() || "en-US";
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(input.packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  const updatedFields: string[] = [];
  let committed = false;

  try {
    const hasListing =
      input.title !== undefined ||
      input.shortDescription !== undefined ||
      input.fullDescription !== undefined ||
      input.video !== undefined;

    if (hasListing) {
      const existing = await api<Record<string, unknown>>(
        "GET",
        `${editPath}/listings/${encodeURIComponent(locale)}`,
      ).catch(() => ({}));
      const merged: Record<string, unknown> = {
        ...existing,
        language: locale,
      };
      if (input.title !== undefined) {
        merged.title = input.title.trim().slice(0, 30);
        updatedFields.push("title");
      }
      if (input.shortDescription !== undefined) {
        merged.shortDescription = input.shortDescription.trim().slice(0, 80);
        updatedFields.push("shortDescription");
      }
      if (input.fullDescription !== undefined) {
        merged.fullDescription = input.fullDescription.trim().slice(0, 4000);
        updatedFields.push("fullDescription");
      }
      if (input.video !== undefined) {
        merged.video = input.video.trim();
        updatedFields.push("video");
      }
      await api("PUT", `${editPath}/listings/${encodeURIComponent(locale)}`, merged);
    }

    const hasDetails =
      input.defaultLanguage !== undefined ||
      input.contactEmail !== undefined ||
      input.contactPhone !== undefined ||
      input.contactWebsite !== undefined;

    if (hasDetails) {
      const existing = await api<Record<string, unknown>>(
        "GET",
        `${editPath}/details`,
      ).catch(() => ({}));
      const merged: Record<string, unknown> = { ...existing };
      if (input.defaultLanguage !== undefined) {
        merged.defaultLanguage = input.defaultLanguage.trim();
        updatedFields.push("defaultLanguage");
      }
      if (input.contactEmail !== undefined) {
        merged.contactEmail = input.contactEmail.trim();
        updatedFields.push("contactEmail");
      }
      if (input.contactPhone !== undefined) {
        merged.contactPhone = input.contactPhone.trim();
        updatedFields.push("contactPhone");
      }
      if (input.contactWebsite !== undefined) {
        merged.contactWebsite = input.contactWebsite.trim();
        updatedFields.push("contactWebsite");
      }
      await api("PUT", `${editPath}/details`, merged);
    }

    if (input.releaseNotes !== undefined) {
      const trackName = input.track?.trim() || "production";
      const trackRes = await api<{ track?: string; releases?: any[] }>(
        "GET",
        `${editPath}/tracks/${encodeURIComponent(trackName)}`,
      );
      const releases = Array.isArray(trackRes?.releases) ? trackRes.releases : [];
      const targetIdx = input.versionCode?.trim()
        ? releases.findIndex((r) => (r.versionCodes ?? []).map(String).includes(input.versionCode!.trim()))
        : 0;
      if (targetIdx < 0 || !releases[targetIdx]) {
        throw new Error(`No matching release found on Google Play track "${trackName}".`);
      }
      const nextReleases = releases.map((rel, idx) => {
        if (idx !== targetIdx) return rel;
        const notes = Array.isArray(rel.releaseNotes) ? [...rel.releaseNotes] : [];
        const existingIdx = notes.findIndex((n: { language?: string }) => n?.language === locale);
        const entry = { language: locale, text: input.releaseNotes!.trim().slice(0, 500) };
        if (existingIdx >= 0) notes[existingIdx] = entry;
        else notes.push(entry);
        return { ...rel, releaseNotes: notes };
      });
      await api("PUT", `${editPath}/tracks/${encodeURIComponent(trackName)}`, {
        track: trackName,
        releases: nextReleases,
      });
      updatedFields.push("whatsNew");
    }

    const commitRes = await commitPlayEdit(api, editPath);
    committed = true;

    return {
      locale,
      updatedFields,
      consoleUrl: playConsoleUrl(input.packageName),
      changesNotSentForReview: commitRes.changesNotSentForReview,
    };
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

const PLAY_IMAGE_TYPES = [
  "phoneScreenshots",
  "sevenInchScreenshots",
  "tenInchScreenshots",
  "featureGraphic",
  "icon",
  "tvBanner",
  "wearScreenshots",
] as const;

export async function inspectPlayStoreListing(
  serviceAccountJson: string,
  packageName: string,
  locale = "en-US",
): Promise<Record<string, unknown>> {
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;

  try {
    const [listing, allListings, details, tracksRes, ...imageResponses] = await Promise.all([
      api<Record<string, unknown>>("GET", `${editPath}/listings/${encodeURIComponent(locale)}`).catch(() => null),
      api<{ listings?: Array<{ language?: string }> }>("GET", `${editPath}/listings`).catch(() => ({ listings: [] })),
      api<Record<string, unknown>>("GET", `${editPath}/details`).catch(() => null),
      api<{ tracks?: any[] }>("GET", `${editPath}/tracks`).catch(() => ({ tracks: [] })),
      ...PLAY_IMAGE_TYPES.map((type) =>
        api<{ images?: Array<{ id?: string; url?: string; sha256?: string }> }>(
          "GET",
          `${editPath}/listings/${encodeURIComponent(locale)}/${type}`,
        ).catch(() => ({ images: [] })),
      ),
    ]);

    const locales = [
      ...new Set([
        locale,
        ...(allListings?.listings ?? [])
          .map((l) => (typeof l?.language === "string" ? l.language : ""))
          .filter(Boolean),
      ]),
    ];

    const images: Record<string, number> = {};
    const imageSets: Record<string, Array<{ id: string; url?: string; sha256?: string }>> = {};
    PLAY_IMAGE_TYPES.forEach((type, idx) => {
      const list = Array.isArray(imageResponses[idx]?.images) ? imageResponses[idx].images : [];
      images[type] = list.length;
      imageSets[type] = list.map((img) => ({
        id: String(img?.id ?? ""),
        ...(typeof img?.url === "string" ? { url: img.url } : {}),
        ...(typeof img?.sha256 === "string" ? { sha256: img.sha256 } : {}),
      }));
    });

    const tracks = (tracksRes?.tracks ?? []).map((t) => ({
      track: String(t?.track ?? ""),
      releases: (t?.releases ?? []).map((r: any) => ({
        name: String(r?.name ?? ""),
        status: String(r?.status ?? ""),
        versionCodes: (r?.versionCodes ?? []).map(String),
        ...(typeof r?.userFraction === "number" ? { userFraction: r.userFraction } : {}),
        releaseNotes: Array.isArray(r?.releaseNotes)
          ? r.releaseNotes.map((n: any) => ({
              language: String(n?.language ?? ""),
              text: String(n?.text ?? ""),
            }))
          : [],
      })),
    }));

    return {
      locale,
      locales,
      packageName,
      listing,
      details,
      tracks,
      images,
      imageSets,
      consoleUrl: playConsoleUrl(packageName),
    };
  } finally {
    await api("DELETE", editPath).catch(() => {});
  }
}

export async function deletePlayStoreImage(
  serviceAccountJson: string,
  params: {
    packageName: string;
    locale?: string;
    imageType: string;
    imageId?: string;
  },
): Promise<{
  locale: string;
  imageType: string;
  deletedId?: string;
  clearedAll: boolean;
  changesNotSentForReview?: boolean;
}> {
  const locale = params.locale?.trim() || "en-US";
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(params.packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;

  try {
    const baseImgPath = `${editPath}/listings/${encodeURIComponent(locale)}/${encodeURIComponent(params.imageType)}`;
    const target = params.imageId?.trim()
      ? `${baseImgPath}/${encodeURIComponent(params.imageId.trim())}`
      : baseImgPath;
    await api("DELETE", target);
    const commitRes = await commitPlayEdit(api, editPath);
    committed = true;
    return {
      locale,
      imageType: params.imageType,
      ...(params.imageId?.trim() ? { deletedId: params.imageId.trim() } : {}),
      clearedAll: !params.imageId?.trim(),
      changesNotSentForReview: commitRes.changesNotSentForReview,
    };
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

export async function uploadPlayStoreImages(
  serviceAccountJson: string,
  params: {
    packageName: string;
    locale?: string;
    imageType: string;
    replace: boolean;
    assets: Array<{ storageUrl: string; fileName: string; contentType: string }>;
  },
): Promise<{
  locale: string;
  imageType: string;
  uploadedCount: number;
  deletedPrevious: boolean;
  assets: Array<{ id: string; fileName: string; sha256?: string }>;
  consoleUrl: string;
  changesNotSentForReview?: boolean;
}> {
  const locale = params.locale?.trim() || "en-US";
  const { clientEmail } = parseServiceAccount(serviceAccountJson);
  const accessToken = await mintGoogleAccessToken(serviceAccountJson, PUBLISHER_SCOPE);
  const api = createPublisherClient(params.packageName, accessToken, clientEmail);
  const edit = await api<{ id?: string }>("POST", "/edits", {});
  if (!edit?.id) throw new Error("Google Play did not return an edit ID.");
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  let committed = false;

  try {
    const imgPath = `${editPath}/listings/${encodeURIComponent(locale)}/${encodeURIComponent(params.imageType)}`;
    if (params.replace) {
      await api("DELETE", imgPath).catch(() => {});
    }

    const uploaded: Array<{ id: string; fileName: string; sha256?: string }> = [];
    for (const asset of params.assets) {
      const fetchRes = await fetch(asset.storageUrl, { redirect: "error" });
      if (!fetchRes.ok) {
        throw new Error(`Could not download staged image "${asset.fileName}" (HTTP ${fetchRes.status}).`);
      }
      const bytes = new Uint8Array(await fetchRes.arrayBuffer());
      const res = await api<{ image?: { id?: string; sha256?: string } }>(
        "POST",
        `${imgPath}?uploadType=media`,
        bytes,
        { upload: true, contentType: asset.contentType || "image/png" },
      );
      uploaded.push({
        id: String(res?.image?.id ?? ""),
        fileName: asset.fileName,
        ...(res?.image?.sha256 ? { sha256: String(res.image.sha256) } : {}),
      });
    }

    const commitRes = await commitPlayEdit(api, editPath);
    committed = true;

    return {
      locale,
      imageType: params.imageType,
      uploadedCount: uploaded.length,
      deletedPrevious: params.replace,
      assets: uploaded,
      consoleUrl: playConsoleUrl(params.packageName),
      changesNotSentForReview: commitRes.changesNotSentForReview,
    };
  } finally {
    if (!committed) {
      await api("DELETE", editPath).catch(() => {});
    }
  }
}

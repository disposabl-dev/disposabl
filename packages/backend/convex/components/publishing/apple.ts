import { randomHex, signAppleAscJwt } from "./crypto";
import { appleConsoleUrl, mapAppleVersionState, type ReleaseStatus } from "./state";

const ASC_ORIGIN = "https://api.appstoreconnect.apple.com";

export type AppleCredentials = {
  issuerId: string;
  keyId: string;
  privateKey: string;
};

export type AppleAppRecord = {
  id: string;
  bundleId: string;
  name: string;
};

export type AppleBuildItem = {
  id: string;
  versionName: string;
  buildNumber: string;
  processingState: string;
  uploadedDate?: string;
  usesNonExemptEncryption?: boolean | null;
};

export type AppleVersionSnapshot = {
  id: string;
  versionName: string;
  buildNumber?: string;
  rawState: string;
  releaseType?: string;
  phasedReleaseId?: string;
  phasedReleaseState?: string;
  reviewSubmissionId?: string;
  status: ReleaseStatus;
  title: string;
  needsManualGoLive: boolean;
  consoleUrl: string;
};

export class AppleApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
    readonly detail?: string,
  ) {
    super(message);
  }
}

async function ascRequest<T = any>(
  creds: AppleCredentials,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const url = new URL(path, ASC_ORIGIN);
  if (url.origin !== ASC_ORIGIN) throw new Error("Unexpected App Store Connect URL.");
  const token = await signAppleAscJwt(creds);
  const res = await fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    const first = errBody?.errors?.[0];
    const code = typeof first?.code === "string" ? first.code : undefined;
    const detail =
      typeof first?.detail === "string"
        ? first.detail
        : typeof first?.title === "string"
          ? first.title
          : undefined;
    throw new AppleApiError(
      `App Store Connect ${method} ${url.pathname} (${res.status})${detail ? `: ${detail}` : ""}`,
      res.status,
      code,
      detail,
    );
  }
  return res.status === 204 ? (null as T) : ((await res.json()) as T);
}


export async function verifyAppleCredentials(creds: AppleCredentials): Promise<AppleAppRecord[]> {
  const res = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    "/v1/apps?limit=25&fields[apps]=name,bundleId",
  );
  return (res?.data ?? [])
    .map((item) => ({
      id: String(item.id),
      bundleId: String(item.attributes?.bundleId ?? ""),
      name: String(item.attributes?.name ?? ""),
    }))
    .filter((a) => a.id && a.bundleId);
}

export async function lookupAppleAppByBundleId(
  creds: AppleCredentials,
  bundleId: string,
): Promise<AppleAppRecord | null> {
  const res = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=10&fields[apps]=name,bundleId`,
  );
  const exact = (res?.data ?? []).find((item) => item?.attributes?.bundleId === bundleId);
  if (!exact) return null;
  return {
    id: String(exact.id),
    bundleId: String(exact.attributes.bundleId),
    name: String(exact.attributes.name ?? bundleId),
  };
}

const APPLE_WEBHOOK_EVENTS = [
  "APP_STORE_VERSION_APP_VERSION_STATE_UPDATED",
  "BUILD_UPLOAD_STATE_UPDATED",
  "BETA_FEEDBACK_CRASH_SUBMISSION_CREATED",
] as const;

export async function ensureAppleWebhook(
  creds: AppleCredentials,
  appleAppId: string,
  webhookUrl: string,
  existingWebhookId?: string,
  existingSecret?: string,
): Promise<{
  webhookId?: string;
  webhookSecret?: string;
  webhookUrl?: string;
  warning?: string;
}> {
  const secret = existingSecret && existingSecret.length >= 24 ? existingSecret : randomHex(24);
  try {
    const listed = await ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/apps/${encodeURIComponent(appleAppId)}/webhooks?limit=20`,
    );
    const existing = (listed?.data ?? []).find(
      (w) =>
        (existingWebhookId && w.id === existingWebhookId) ||
        w?.attributes?.url === webhookUrl ||
        String(w?.attributes?.name ?? "").startsWith("Disposabl Publishing"),
    );

    if (existing) {
      await ascRequest(creds, "PATCH", `/v1/webhooks/${encodeURIComponent(existing.id)}`, {
        data: {
          type: "webhooks",
          id: existing.id,
          attributes: {
            name: "Disposabl Publishing",
            url: webhookUrl,
            secret,
            enabled: true,
            eventTypes: [...APPLE_WEBHOOK_EVENTS],
          },
        },
      });
      return { webhookId: String(existing.id), webhookSecret: secret, webhookUrl };
    }

    const created = await ascRequest<{ data?: { id?: string } }>(creds, "POST", "/v1/webhooks", {
      data: {
        type: "webhooks",
        attributes: {
          name: "Disposabl Publishing",
          url: webhookUrl,
          secret,
          enabled: true,
          eventTypes: [...APPLE_WEBHOOK_EVENTS],
        },
        relationships: {
          app: { data: { type: "apps", id: appleAppId } },
        },
      },
    });
    const webhookId = created?.data?.id;
    return webhookId
      ? { webhookId: String(webhookId), webhookSecret: secret, webhookUrl }
      : { warning: "Apple did not return a webhook ID; status sync will use periodic checks." };
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Could not register App Store Connect webhook.";
    return { warning: msg };
  }
}

export async function listAppleTestFlightBuilds(
  creds: AppleCredentials,
  appleAppId: string,
): Promise<AppleBuildItem[]> {
  const res = await ascRequest<{ data?: any[]; included?: any[] }>(
    creds,
    "GET",
    `/v1/builds?filter[app]=${encodeURIComponent(appleAppId)}&sort=-uploadedDate&limit=15&include=preReleaseVersion&fields[builds]=version,processingState,uploadedDate,usesNonExemptEncryption,preReleaseVersion&fields[preReleaseVersions]=version`,
  );
  const preReleaseMap = new Map<string, string>();
  for (const inc of res?.included ?? []) {
    if (inc?.type === "preReleaseVersions" && inc.id) {
      preReleaseMap.set(String(inc.id), String(inc.attributes?.version ?? ""));
    }
  }
  return (res?.data ?? []).map((b) => {
    const preId = b?.relationships?.preReleaseVersion?.data?.id;
    const versionName = (preId ? preReleaseMap.get(String(preId)) : undefined) || "1.0.0";
    return {
      id: String(b.id),
      versionName,
      buildNumber: String(b.attributes?.version ?? ""),
      processingState: String(b.attributes?.processingState ?? "UNKNOWN"),
      uploadedDate:
        typeof b.attributes?.uploadedDate === "string" ? b.attributes.uploadedDate : undefined,
      usesNonExemptEncryption:
        typeof b.attributes?.usesNonExemptEncryption === "boolean"
          ? b.attributes.usesNonExemptEncryption
          : null,
    };
  });
}

function rawStateFromVersion(attrs: any): string {
  return String(attrs?.appVersionState ?? attrs?.appStoreState ?? "PREPARE_FOR_SUBMISSION");
}

export async function listAppleVersions(
  creds: AppleCredentials,
  appleAppId: string,
): Promise<AppleVersionSnapshot[]> {
  const res = await ascRequest<{ data?: any[]; included?: any[] }>(
    creds,
    "GET",
    `/v1/apps/${encodeURIComponent(appleAppId)}/appStoreVersions?filter[platform]=IOS&limit=6&include=build,appStoreVersionPhasedRelease`,
  );
  const buildsById = new Map<string, string>();
  const phasedById = new Map<string, { id: string; state: string }>();
  for (const inc of res?.included ?? []) {
    if (inc?.type === "builds" && inc.id) {
      buildsById.set(String(inc.id), String(inc.attributes?.version ?? ""));
    } else if (inc?.type === "appStoreVersionPhasedReleases" && inc.id) {
      phasedById.set(String(inc.id), {
        id: String(inc.id),
        state: String(inc.attributes?.phasedReleaseState ?? "INACTIVE"),
      });
    }
  }

  return (res?.data ?? []).map((v) => {
    const id = String(v.id);
    const attrs = v.attributes ?? {};
    const rawState = rawStateFromVersion(attrs);
    const buildId = v?.relationships?.build?.data?.id;
    const phasedId = v?.relationships?.appStoreVersionPhasedRelease?.data?.id;
    const phased = phasedId ? phasedById.get(String(phasedId)) : undefined;
    const mapped = mapAppleVersionState(rawState, phased?.state);
    return {
      id,
      versionName: String(attrs.versionString ?? ""),
      buildNumber: buildId ? buildsById.get(String(buildId)) : undefined,
      rawState,
      releaseType: typeof attrs.releaseType === "string" ? attrs.releaseType : undefined,
      phasedReleaseId: phased?.id,
      phasedReleaseState: phased?.state,
      status: mapped.status,
      title: mapped.title,
      needsManualGoLive: Boolean(mapped.needsManualGoLive),
      consoleUrl: appleConsoleUrl(appleAppId, id),
    };
  });
}

export async function getAppleVersionSnapshot(
  creds: AppleCredentials,
  appleAppId: string,
  storeVersionId: string,
): Promise<AppleVersionSnapshot> {
  const res = await ascRequest<{ data?: any; included?: any[] }>(
    creds,
    "GET",
    `/v1/appStoreVersions/${encodeURIComponent(storeVersionId)}?include=build,appStoreVersionPhasedRelease`,
  );
  const v = res?.data;
  if (!v?.id) throw new Error("App Store version not found.");
  const attrs = v.attributes ?? {};
  const rawState = rawStateFromVersion(attrs);

  let buildNumber: string | undefined;
  let phasedReleaseId: string | undefined;
  let phasedReleaseState: string | undefined;
  for (const inc of res?.included ?? []) {
    if (inc?.type === "builds" && inc.attributes?.version) {
      buildNumber = String(inc.attributes.version);
    } else if (inc?.type === "appStoreVersionPhasedReleases" && inc.id) {
      phasedReleaseId = String(inc.id);
      phasedReleaseState = String(inc.attributes?.phasedReleaseState ?? "INACTIVE");
    }
  }

  // Also check active reviewSubmissions for this app so cancel / rejection context stays accurate.
  let reviewSubmissionId: string | undefined;
  const subs = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    `/v1/apps/${encodeURIComponent(appleAppId)}/reviewSubmissions?filter[platform]=IOS&limit=5`,
  ).catch(() => null);
  const latestSub = (subs?.data ?? []).find((s) =>
    ["READY_FOR_REVIEW", "WAITING_FOR_REVIEW", "IN_REVIEW", "UNRESOLVED_ISSUES"].includes(
      String(s?.attributes?.state ?? ""),
    ),
  );
  if (latestSub?.id) reviewSubmissionId = String(latestSub.id);

  const mapped = mapAppleVersionState(rawState, phasedReleaseState);
  return {
    id: String(v.id),
    versionName: String(attrs.versionString ?? ""),
    buildNumber,
    rawState,
    releaseType: typeof attrs.releaseType === "string" ? attrs.releaseType : undefined,
    phasedReleaseId,
    phasedReleaseState,
    reviewSubmissionId,
    status: mapped.status,
    title: mapped.title,
    needsManualGoLive: Boolean(mapped.needsManualGoLive),
    consoleUrl: appleConsoleUrl(appleAppId, String(v.id)),
  };
}

const EDITABLE_APPLE_STATES = new Set([
  "PREPARE_FOR_SUBMISSION",
  "REJECTED",
  "METADATA_REJECTED",
  "DEVELOPER_REJECTED",
  "INVALID_BINARY",
]);

export async function submitAppleAppStoreRelease(
  creds: AppleCredentials,
  params: {
    appleAppId: string;
    buildId?: string;
    versionName: string;
    buildNumber: string;
    whatsNew?: string;
    reviewNotes?: string;
    locale?: string;
    autoPublish: boolean;
    phasedRelease: boolean;
  },
): Promise<{
  storeVersionId: string;
  reviewSubmissionId: string;
  phasedReleaseId?: string;
  rawStoreStatus: string;
  consoleUrl: string;
}> {
  // 1. Resolve and validate the TestFlight build.
  const builds = await listAppleTestFlightBuilds(creds, params.appleAppId);
  const build = params.buildId
    ? builds.find((b) => b.id === params.buildId)
    : builds.find(
        (b) => b.buildNumber === params.buildNumber && b.versionName === params.versionName,
      ) ?? builds.find((b) => b.buildNumber === params.buildNumber);
  if (!build) {
    throw new Error(
      `TestFlight build ${params.versionName} (${params.buildNumber}) was not found in App Store Connect.`,
    );
  }
  if (build.processingState !== "VALID") {
    throw new Error(
      `TestFlight build ${build.versionName} (${build.buildNumber}) is still ${build.processingState}. Wait for Apple processing to finish before submitting.`,
    );
  }

  // 2. Ensure export compliance is answered so review never stalls at WAITING_FOR_EXPORT_COMPLIANCE.
  if (build.usesNonExemptEncryption === null || build.usesNonExemptEncryption === undefined) {
    await ascRequest(creds, "PATCH", `/v1/builds/${encodeURIComponent(build.id)}`, {
      data: {
        type: "builds",
        id: build.id,
        attributes: { usesNonExemptEncryption: false },
      },
    }).catch(() => {});
  }

  const releaseType = params.autoPublish ? "AFTER_APPROVAL" : "MANUAL";

  // 3. Reuse editable version if one exists, otherwise create a new version.
  const versions = await listAppleVersions(creds, params.appleAppId);
  const editable = versions.find((v) => EDITABLE_APPLE_STATES.has(v.rawState));

  let storeVersionId: string;
  let phasedReleaseId = editable?.phasedReleaseId;

  if (editable) {
    storeVersionId = editable.id;
    await ascRequest(creds, "PATCH", `/v1/appStoreVersions/${encodeURIComponent(storeVersionId)}`, {
      data: {
        type: "appStoreVersions",
        id: storeVersionId,
        attributes: {
          versionString: params.versionName,
          releaseType,
        },
      },
    });
  } else {
    const inFlight = versions.find((v) =>
      ["WAITING_FOR_REVIEW", "IN_REVIEW", "PENDING_DEVELOPER_RELEASE", "PENDING_APPLE_RELEASE"].includes(
        v.rawState,
      ),
    );
    if (inFlight) {
      throw new Error(
        `App Store version ${inFlight.versionName} is already ${inFlight.rawState}. Cancel or release it first.`,
      );
    }
    const created = await ascRequest<{ data?: { id?: string } }>(creds, "POST", "/v1/appStoreVersions", {
      data: {
        type: "appStoreVersions",
        attributes: {
          platform: "IOS",
          versionString: params.versionName,
          releaseType,
        },
        relationships: {
          app: { data: { type: "apps", id: params.appleAppId } },
        },
      },
    });
    if (!created?.data?.id) throw new Error("App Store Connect did not return a new version ID.");
    storeVersionId = String(created.data.id);
  }

  // 4. Attach TestFlight build to the App Store version.
  await ascRequest(
    creds,
    "PATCH",
    `/v1/appStoreVersions/${encodeURIComponent(storeVersionId)}/relationships/build`,
    { data: { type: "builds", id: build.id } },
  );

  // 5. Set What's New release notes on the requested (or primary) localization.
  const whatsNew = params.whatsNew?.trim();
  const locale = params.locale?.trim() || "en-US";
  if (whatsNew) {
    const locs = await ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/appStoreVersions/${encodeURIComponent(storeVersionId)}/appStoreVersionLocalizations?limit=50`,
    );
    const primary =
      (locs?.data ?? []).find((l) => l?.attributes?.locale === locale) ??
      (locs?.data ?? []).find((l) => l?.attributes?.locale === "en-US") ??
      locs?.data?.[0];
    if (primary?.id) {
      await ascRequest(
        creds,
        "PATCH",
        `/v1/appStoreVersionLocalizations/${encodeURIComponent(primary.id)}`,
        {
          data: {
            type: "appStoreVersionLocalizations",
            id: primary.id,
            attributes: { whatsNew: whatsNew.slice(0, 4000) },
          },
        },
      );
    }
  }

  // 6. Optional reviewer notes (update existing or create review detail).
  const reviewNotes = params.reviewNotes?.trim();
  if (reviewNotes) {
    const detail = await ascRequest<{ data?: { id?: string } }>(
      creds,
      "GET",
      `/v1/appStoreVersions/${encodeURIComponent(storeVersionId)}/appStoreReviewDetail`,
    ).catch(() => null);
    if (detail?.data?.id) {
      await ascRequest(
        creds,
        "PATCH",
        `/v1/appStoreReviewDetails/${encodeURIComponent(detail.data.id)}`,
        {
          data: {
            type: "appStoreReviewDetails",
            id: detail.data.id,
            attributes: { notes: reviewNotes.slice(0, 4000) },
          },
        },
      );
    } else {
      await ascRequest(creds, "POST", "/v1/appStoreReviewDetails", {
        data: {
          type: "appStoreReviewDetails",
          attributes: { notes: reviewNotes.slice(0, 4000) },
          relationships: {
            appStoreVersion: { data: { type: "appStoreVersions", id: storeVersionId } },
          },
        },
      }).catch(() => {});
    }
  }

  // 7. Configure 7-day phased release if requested.
  if (params.phasedRelease && !phasedReleaseId) {
    const phased = await ascRequest<{ data?: { id?: string } }>(
      creds,
      "POST",
      "/v1/appStoreVersionPhasedReleases",
      {
        data: {
          type: "appStoreVersionPhasedReleases",
          attributes: { phasedReleaseState: "ACTIVE" },
          relationships: {
            appStoreVersion: { data: { type: "appStoreVersions", id: storeVersionId } },
          },
        },
      },
    ).catch(() => null);
    if (phased?.data?.id) phasedReleaseId = String(phased.data.id);
  }

  // 8. Create or reuse a Review Submission, attach the version, and submit!
  const openSubs = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    `/v1/apps/${encodeURIComponent(params.appleAppId)}/reviewSubmissions?filter[platform]=IOS&filter[state]=READY_FOR_REVIEW,UNRESOLVED_ISSUES&limit=10`,
  ).catch(() => ({ data: [] }));

  let reviewSubmissionId: string | undefined;
  const reusableSub = (openSubs?.data ?? []).find(
    (s) => s?.attributes?.state === "READY_FOR_REVIEW" || s?.attributes?.state === "UNRESOLVED_ISSUES",
  );
  if (reusableSub?.id) {
    reviewSubmissionId = String(reusableSub.id);
  } else {
    const createdSub = await ascRequest<{ data?: { id?: string } }>(
      creds,
      "POST",
      "/v1/reviewSubmissions",
      {
        data: {
          type: "reviewSubmissions",
          attributes: { platform: "IOS" },
          relationships: {
            app: { data: { type: "apps", id: params.appleAppId } },
          },
        },
      },
    );
    if (!createdSub?.data?.id) throw new Error("App Store Connect did not return a reviewSubmission ID.");
    reviewSubmissionId = String(createdSub.data.id);
  }

  // Ensure our appStoreVersion is attached to this reviewSubmission.
  const existingItems = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    `/v1/reviewSubmissions/${encodeURIComponent(reviewSubmissionId)}/items?limit=20`,
  ).catch(() => ({ data: [] }));
  const alreadyAttached = (existingItems?.data ?? []).some(
    (item) => item?.relationships?.appStoreVersion?.data?.id === storeVersionId,
  );
  if (!alreadyAttached) {
    await ascRequest(creds, "POST", "/v1/reviewSubmissionItems", {
      data: {
        type: "reviewSubmissionItems",
        relationships: {
          reviewSubmission: { data: { type: "reviewSubmissions", id: reviewSubmissionId } },
          appStoreVersion: { data: { type: "appStoreVersions", id: storeVersionId } },
        },
      },
    });
  }

  // Submit the review submission!
  await ascRequest(creds, "PATCH", `/v1/reviewSubmissions/${encodeURIComponent(reviewSubmissionId)}`, {
    data: {
      type: "reviewSubmissions",
      id: reviewSubmissionId,
      attributes: { submitted: true },
    },
  });

  return {
    storeVersionId,
    reviewSubmissionId,
    phasedReleaseId,
    rawStoreStatus: "WAITING_FOR_REVIEW",
    consoleUrl: appleConsoleUrl(params.appleAppId, storeVersionId),
  };
}

export async function releaseApprovedAppleVersion(
  creds: AppleCredentials,
  storeVersionId: string,
): Promise<void> {
  await ascRequest(creds, "POST", "/v1/appStoreVersionReleaseRequests", {
    data: {
      type: "appStoreVersionReleaseRequests",
      relationships: {
        appStoreVersion: { data: { type: "appStoreVersions", id: storeVersionId } },
      },
    },
  });
}

export async function cancelAppleReviewSubmission(
  creds: AppleCredentials,
  reviewSubmissionId: string,
): Promise<void> {
  await ascRequest(creds, "PATCH", `/v1/reviewSubmissions/${encodeURIComponent(reviewSubmissionId)}`, {
    data: {
      type: "reviewSubmissions",
      id: reviewSubmissionId,
      attributes: { canceled: true },
    },
  });
}

export async function updateApplePhasedReleaseState(
  creds: AppleCredentials,
  phasedReleaseId: string,
  state: "ACTIVE" | "PAUSED" | "COMPLETE",
): Promise<void> {
  await ascRequest(
    creds,
    "PATCH",
    `/v1/appStoreVersionPhasedReleases/${encodeURIComponent(phasedReleaseId)}`,
    {
      data: {
        type: "appStoreVersionPhasedReleases",
        id: phasedReleaseId,
        attributes: { phasedReleaseState: state },
      },
    },
  );
}

export type AppleListingUpdateInput = {
  appleAppId: string;
  locale?: string;
  versionName?: string;
  name?: string;
  subtitle?: string;
  privacyPolicyUrl?: string;
  primaryCategory?: string;
  secondaryCategory?: string;
  description?: string;
  keywords?: string;
  promotionalText?: string;
  whatsNew?: string;
  supportUrl?: string;
  marketingUrl?: string;
  copyright?: string;
  reviewNotes?: string;
  demoAccountName?: string;
  demoAccountPassword?: string;
  demoAccountRequired?: boolean;
  contactFirstName?: string;
  contactLastName?: string;
  contactEmail?: string;
  contactPhone?: string;
};

async function getOrCreateEditableAppleVersion(
  creds: AppleCredentials,
  appleAppId: string,
  versionName?: string,
  allowLiveFallback = false,
): Promise<{ versionId: string; versionName: string; rawState: string; isEditable: boolean }> {
  const versions = await listAppleVersions(creds, appleAppId);
  const target = versionName?.trim();
  const editable =
    (target && versions.find((v) => v.versionName === target && EDITABLE_APPLE_STATES.has(v.rawState))) ||
    versions.find((v) => EDITABLE_APPLE_STATES.has(v.rawState));

  if (editable) {
    return { versionId: editable.id, versionName: editable.versionName, rawState: editable.rawState, isEditable: true };
  }

  if (target) {
    const existingTarget = versions.find((v) => v.versionName === target);
    if (existingTarget) {
      if (allowLiveFallback) {
        return { versionId: existingTarget.id, versionName: existingTarget.versionName, rawState: existingTarget.rawState, isEditable: false };
      }
      throw new Error(`App Store version ${existingTarget.versionName} is ${existingTarget.rawState} and not editable.`);
    }
    const created = await ascRequest<{ data?: { id?: string } }>(creds, "POST", "/v1/appStoreVersions", {
      data: {
        type: "appStoreVersions",
        attributes: {
          platform: "IOS",
          versionString: target,
          releaseType: "AFTER_APPROVAL",
        },
        relationships: {
          app: { data: { type: "apps", id: appleAppId } },
        },
      },
    });
    if (!created?.data?.id) throw new Error("App Store Connect did not return a new version ID.");
    return { versionId: String(created.data.id), versionName: target, rawState: "PREPARE_FOR_SUBMISSION", isEditable: true };
  }

  if (allowLiveFallback && versions[0]) {
    const v0 = versions[0];
    return { versionId: v0.id, versionName: v0.versionName, rawState: v0.rawState, isEditable: false };
  }

  throw new Error("No editable App Store version found. Pass --version <x.y.z> to create one.");
}

async function getOrCreateVersionLocalization(
  creds: AppleCredentials,
  versionId: string,
  locale: string,
): Promise<{ id: string; attributes: Record<string, any> }> {
  const locs = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    `/v1/appStoreVersions/${encodeURIComponent(versionId)}/appStoreVersionLocalizations?limit=50`,
  );
  const found = (locs?.data ?? []).find((l) => l?.attributes?.locale === locale);
  if (found?.id) {
    return { id: String(found.id), attributes: found.attributes ?? {} };
  }
  const created = await ascRequest<{ data?: { id?: string; attributes?: Record<string, any> } }>(
    creds,
    "POST",
    "/v1/appStoreVersionLocalizations",
    {
      data: {
        type: "appStoreVersionLocalizations",
        attributes: { locale },
        relationships: {
          appStoreVersion: { data: { type: "appStoreVersions", id: versionId } },
        },
      },
    },
  );
  if (!created?.data?.id) throw new Error(`Could not create localization "${locale}".`);
  return { id: String(created.data.id), attributes: created.data.attributes ?? {} };
}

export async function updateAppleAppListing(
  creds: AppleCredentials,
  input: AppleListingUpdateInput,
): Promise<{
  storeVersionId?: string;
  versionName?: string;
  locale: string;
  updatedFields: string[];
  consoleUrl: string;
}> {
  const locale = input.locale?.trim() || "en-US";
  const updatedFields: string[] = [];

  // 1. Ensure an editable version exists first when version-level fields or versionName are provided
  //    so subsequent appInfo category/name/subtitle edits target the unlocked editable appInfo.
  const hasLocFields =
    input.description !== undefined ||
    input.keywords !== undefined ||
    input.promotionalText !== undefined ||
    input.whatsNew !== undefined ||
    input.supportUrl !== undefined ||
    input.marketingUrl !== undefined;
  const hasOnlyPromo =
    input.promotionalText !== undefined &&
    input.description === undefined &&
    input.keywords === undefined &&
    input.whatsNew === undefined &&
    input.supportUrl === undefined &&
    input.marketingUrl === undefined &&
    input.copyright === undefined;
  const hasReviewFields =
    input.reviewNotes !== undefined ||
    input.demoAccountName !== undefined ||
    input.demoAccountPassword !== undefined ||
    input.demoAccountRequired !== undefined ||
    input.contactFirstName !== undefined ||
    input.contactLastName !== undefined ||
    input.contactEmail !== undefined ||
    input.contactPhone !== undefined;

  let storeVersionId: string | undefined;
  let versionName = input.versionName?.trim();

  if (hasLocFields || input.copyright !== undefined || hasReviewFields) {
    const ver = await getOrCreateEditableAppleVersion(
      creds,
      input.appleAppId,
      input.versionName,
      hasOnlyPromo && !hasReviewFields,
    );
    storeVersionId = ver.versionId;
    versionName = ver.versionName;
  }

  // 2. App Info localization (name, subtitle, privacyPolicyUrl) + categories
  const hasAppInfoLocFields =
    input.name !== undefined || input.subtitle !== undefined || input.privacyPolicyUrl !== undefined;
  const hasCategoryFields = input.primaryCategory !== undefined || input.secondaryCategory !== undefined;

  if (hasAppInfoLocFields || hasCategoryFields) {
    const infos = await ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/apps/${encodeURIComponent(input.appleAppId)}/appInfos?limit=10`,
    );
    const infoList = infos?.data ?? [];
    const editableInfo =
      infoList.find((i) => EDITABLE_APPLE_STATES.has(String(i?.attributes?.appStoreState ?? i?.attributes?.state ?? ""))) ??
      infoList[0];
    if (!editableInfo?.id) {
      throw new Error("No App Store appInfo record found. Create an editable version first (--version).");
    }

    if (hasCategoryFields) {
      const relationships: Record<string, unknown> = {};
      if (input.primaryCategory?.trim()) {
        relationships.primaryCategory = {
          data: { type: "appCategories", id: input.primaryCategory.trim().toUpperCase() },
        };
        updatedFields.push("primaryCategory");
      }
      if (input.secondaryCategory?.trim()) {
        relationships.secondaryCategory = {
          data: { type: "appCategories", id: input.secondaryCategory.trim().toUpperCase() },
        };
        updatedFields.push("secondaryCategory");
      }
      if (Object.keys(relationships).length) {
        await ascRequest(creds, "PATCH", `/v1/appInfos/${encodeURIComponent(editableInfo.id)}`, {
          data: { type: "appInfos", id: editableInfo.id, relationships },
        });
      }
    }

    if (hasAppInfoLocFields) {
      const infoLocs = await ascRequest<{ data?: any[] }>(
        creds,
        "GET",
        `/v1/appInfos/${encodeURIComponent(editableInfo.id)}/appInfoLocalizations?limit=50`,
      );
      const locAttrs: Record<string, string> = {};
      if (input.name !== undefined) {
        locAttrs.name = input.name.trim().slice(0, 30);
        updatedFields.push("name");
      }
      if (input.subtitle !== undefined) {
        locAttrs.subtitle = input.subtitle.trim().slice(0, 30);
        updatedFields.push("subtitle");
      }
      if (input.privacyPolicyUrl !== undefined) {
        locAttrs.privacyPolicyUrl = input.privacyPolicyUrl.trim();
        updatedFields.push("privacyPolicyUrl");
      }
      const existingLoc = (infoLocs?.data ?? []).find((l) => l?.attributes?.locale === locale);
      if (existingLoc?.id) {
        await ascRequest(
          creds,
          "PATCH",
          `/v1/appInfoLocalizations/${encodeURIComponent(existingLoc.id)}`,
          { data: { type: "appInfoLocalizations", id: existingLoc.id, attributes: locAttrs } },
        );
      } else {
        await ascRequest(creds, "POST", "/v1/appInfoLocalizations", {
          data: {
            type: "appInfoLocalizations",
            attributes: { locale, ...locAttrs },
            relationships: { appInfo: { data: { type: "appInfos", id: editableInfo.id } } },
          },
        });
      }
    }
  }

  // 3. Version-level fields
  if (storeVersionId) {
    const ver = { versionId: storeVersionId };

    if (input.copyright !== undefined) {
      await ascRequest(creds, "PATCH", `/v1/appStoreVersions/${encodeURIComponent(ver.versionId)}`, {
        data: {
          type: "appStoreVersions",
          id: ver.versionId,
          attributes: { copyright: input.copyright.trim() },
        },
      });
      updatedFields.push("copyright");
    }

    if (hasLocFields) {
      const loc = await getOrCreateVersionLocalization(creds, ver.versionId, locale);
      const attrs: Record<string, string> = {};
      if (input.description !== undefined) {
        attrs.description = input.description.trim().slice(0, 4000);
        updatedFields.push("description");
      }
      if (input.keywords !== undefined) {
        attrs.keywords = input.keywords.trim().slice(0, 100);
        updatedFields.push("keywords");
      }
      if (input.promotionalText !== undefined) {
        attrs.promotionalText = input.promotionalText.trim().slice(0, 170);
        updatedFields.push("promotionalText");
      }
      if (input.whatsNew !== undefined) {
        attrs.whatsNew = input.whatsNew.trim().slice(0, 4000);
        updatedFields.push("whatsNew");
      }
      if (input.supportUrl !== undefined) {
        attrs.supportUrl = input.supportUrl.trim();
        updatedFields.push("supportUrl");
      }
      if (input.marketingUrl !== undefined) {
        attrs.marketingUrl = input.marketingUrl.trim();
        updatedFields.push("marketingUrl");
      }
      await ascRequest(
        creds,
        "PATCH",
        `/v1/appStoreVersionLocalizations/${encodeURIComponent(loc.id)}`,
        { data: { type: "appStoreVersionLocalizations", id: loc.id, attributes: attrs } },
      );
    }

    if (hasReviewFields) {
      const reviewAttrs: Record<string, string | boolean> = {};
      if (input.reviewNotes !== undefined) {
        reviewAttrs.notes = input.reviewNotes.trim().slice(0, 4000);
        updatedFields.push("reviewNotes");
      }
      if (input.demoAccountName !== undefined) {
        reviewAttrs.demoAccountName = input.demoAccountName.trim();
        updatedFields.push("demoAccountName");
      }
      if (input.demoAccountPassword !== undefined) {
        reviewAttrs.demoAccountPassword = input.demoAccountPassword;
        updatedFields.push("demoAccountPassword");
      }
      if (input.demoAccountRequired !== undefined) {
        reviewAttrs.demoAccountRequired = input.demoAccountRequired;
        updatedFields.push("demoAccountRequired");
      }
      if (input.contactFirstName !== undefined) {
        reviewAttrs.contactFirstName = input.contactFirstName.trim();
        updatedFields.push("contactFirstName");
      }
      if (input.contactLastName !== undefined) {
        reviewAttrs.contactLastName = input.contactLastName.trim();
        updatedFields.push("contactLastName");
      }
      if (input.contactEmail !== undefined) {
        reviewAttrs.contactEmail = input.contactEmail.trim();
        updatedFields.push("contactEmail");
      }
      if (input.contactPhone !== undefined) {
        reviewAttrs.contactPhone = input.contactPhone.trim();
        updatedFields.push("contactPhone");
      }
      const existing = await ascRequest<{ data?: { id?: string } }>(
        creds,
        "GET",
        `/v1/appStoreVersions/${encodeURIComponent(ver.versionId)}/appStoreReviewDetail`,
      ).catch(() => null);
      if (existing?.data?.id) {
        await ascRequest(
          creds,
          "PATCH",
          `/v1/appStoreReviewDetails/${encodeURIComponent(existing.data.id)}`,
          { data: { type: "appStoreReviewDetails", id: existing.data.id, attributes: reviewAttrs } },
        );
      } else {
        await ascRequest(creds, "POST", "/v1/appStoreReviewDetails", {
          data: {
            type: "appStoreReviewDetails",
            attributes: reviewAttrs,
            relationships: {
              appStoreVersion: { data: { type: "appStoreVersions", id: ver.versionId } },
            },
          },
        });
      }
    }
  }

  return {
    storeVersionId,
    versionName,
    locale,
    updatedFields,
    consoleUrl: appleConsoleUrl(input.appleAppId, storeVersionId),
  };
}

function formatAppleTemplateUrl(asset: { templateUrl?: string; width?: number; height?: number } | undefined, maxWidth = 480): string | undefined {
  const tpl = asset?.templateUrl;
  if (!tpl || typeof tpl !== "string") return undefined;
  const w = typeof asset?.width === "number" && asset.width > 0 ? Math.min(asset.width, maxWidth) : maxWidth;
  const h =
    typeof asset?.height === "number" && asset.height > 0 && typeof asset?.width === "number" && asset.width > 0
      ? Math.max(1, Math.round((asset.height * w) / asset.width))
      : w;
  return tpl
    .replace("{w}", String(w))
    .replace("{h}", String(h))
    .replace("{f}", "png");
}

function extractAppleDelivery(attrs: Record<string, any> | undefined): { state: string; errors?: string[] } {
  const delivery = attrs?.assetDeliveryState;
  const errors = (delivery?.errors ?? [])
    .map((e: { description?: string; code?: string }) => [e?.code, e?.description].filter(Boolean).join(": "))
    .filter(Boolean);
  return {
    state: String(delivery?.state ?? "UPLOAD_COMPLETE"),
    ...(errors.length ? { errors } : {}),
  };
}

export async function inspectAppleListing(
  creds: AppleCredentials,
  appleAppId: string,
  locale = "en-US",
): Promise<Record<string, unknown>> {
  const [versions, infos] = await Promise.all([
    listAppleVersions(creds, appleAppId),
    ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/apps/${encodeURIComponent(appleAppId)}/appInfos?limit=10`,
    ),
  ]);
  const primaryVersion =
    versions.find((v) => EDITABLE_APPLE_STATES.has(v.rawState)) ?? versions[0];
  const infoList = infos?.data ?? [];
  const primaryInfo =
    infoList.find((i) => EDITABLE_APPLE_STATES.has(String(i?.attributes?.appStoreState ?? i?.attributes?.state ?? ""))) ??
    infoList[0];

  const primaryCategory = primaryInfo?.relationships?.primaryCategory?.data?.id
    ? String(primaryInfo.relationships.primaryCategory.data.id)
    : undefined;
  const secondaryCategory = primaryInfo?.relationships?.secondaryCategory?.data?.id
    ? String(primaryInfo.relationships.secondaryCategory.data.id)
    : undefined;

  const localeSet = new Set<string>([locale]);
  let appInfoLoc: Record<string, unknown> | null = null;
  if (primaryInfo?.id) {
    const infoLocs = await ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/appInfos/${encodeURIComponent(primaryInfo.id)}/appInfoLocalizations?limit=50`,
    ).catch(() => ({ data: [] }));
    for (const l of infoLocs?.data ?? []) {
      if (typeof l?.attributes?.locale === "string") localeSet.add(l.attributes.locale);
    }
    const match = (infoLocs?.data ?? []).find((l) => l?.attributes?.locale === locale) ?? infoLocs?.data?.[0];
    if (match) appInfoLoc = { id: match.id, ...match.attributes };
  }

  let versionLoc: Record<string, unknown> | null = null;
  let reviewDetail: Record<string, unknown> | null = null;
  let screenshotSets: Array<{
    id: string;
    displayType: string;
    count: number;
    items: Array<{
      id: string;
      fileName: string;
      state: string;
      width?: number;
      height?: number;
      url?: string;
      errors?: string[];
    }>;
  }> = [];
  let previewSets: Array<{
    id: string;
    previewType: string;
    count: number;
    items: Array<{
      id: string;
      fileName: string;
      state: string;
      width?: number;
      height?: number;
      url?: string;
      posterFrameTimeCode?: string;
      errors?: string[];
    }>;
  }> = [];
  if (primaryVersion?.id) {
    const [verLocs, revDetailRes] = await Promise.all([
      ascRequest<{ data?: any[] }>(
        creds,
        "GET",
        `/v1/appStoreVersions/${encodeURIComponent(primaryVersion.id)}/appStoreVersionLocalizations?limit=50`,
      ).catch(() => ({ data: [] })),
      ascRequest<{ data?: { id?: string; attributes?: Record<string, any> } }>(
        creds,
        "GET",
        `/v1/appStoreVersions/${encodeURIComponent(primaryVersion.id)}/appStoreReviewDetail`,
      ).catch(() => null),
    ]);
    if (revDetailRes?.data?.attributes) {
      const a = revDetailRes.data.attributes;
      reviewDetail = {
        notes: typeof a.notes === "string" ? a.notes : undefined,
        demoAccountRequired: Boolean(a.demoAccountRequired),
        demoAccountName: typeof a.demoAccountName === "string" ? a.demoAccountName : undefined,
        hasDemoAccountPassword: Boolean(a.demoAccountPassword),
        contactFirstName: typeof a.contactFirstName === "string" ? a.contactFirstName : undefined,
        contactLastName: typeof a.contactLastName === "string" ? a.contactLastName : undefined,
        contactEmail: typeof a.contactEmail === "string" ? a.contactEmail : undefined,
        contactPhone: typeof a.contactPhone === "string" ? a.contactPhone : undefined,
      };
    }
    for (const l of verLocs?.data ?? []) {
      if (typeof l?.attributes?.locale === "string") localeSet.add(l.attributes.locale);
    }
    const match = (verLocs?.data ?? []).find((l) => l?.attributes?.locale === locale) ?? verLocs?.data?.[0];
    if (match?.id) {
      versionLoc = { id: match.id, ...match.attributes };
      const [sSets, pSets] = await Promise.all([
        ascRequest<{ data?: any[]; included?: any[] }>(
          creds,
          "GET",
          `/v1/appStoreVersionLocalizations/${encodeURIComponent(match.id)}/appScreenshotSets?limit=50&include=appScreenshots`,
        ).catch(() => ({ data: [], included: [] })),
        ascRequest<{ data?: any[]; included?: any[] }>(
          creds,
          "GET",
          `/v1/appStoreVersionLocalizations/${encodeURIComponent(match.id)}/appPreviewSets?limit=50&include=appPreviews`,
        ).catch(() => ({ data: [], included: [] })),
      ]);
      const includedShots = new Map<string, any>();
      for (const inc of sSets?.included ?? []) {
        if (inc?.type === "appScreenshots" && inc.id) includedShots.set(String(inc.id), inc);
      }
      const includedPreviews = new Map<string, any>();
      for (const inc of pSets?.included ?? []) {
        if (inc?.type === "appPreviews" && inc.id) includedPreviews.set(String(inc.id), inc);
      }

      screenshotSets = (sSets?.data ?? []).map((s) => {
        const refs: Array<{ id?: string }> = Array.isArray(s.relationships?.appScreenshots?.data)
          ? s.relationships.appScreenshots.data
          : [];
        const items = refs
          .map((ref) => (ref?.id ? includedShots.get(String(ref.id)) : null))
          .filter(Boolean)
          .map((shot) => {
            const attrs = shot.attributes ?? {};
            const delivery = extractAppleDelivery(attrs);
            const img = attrs.imageAsset;
            return {
              id: String(shot.id),
              fileName: String(attrs.fileName ?? "screenshot.png"),
              state: delivery.state,
              ...(typeof img?.width === "number" ? { width: img.width } : {}),
              ...(typeof img?.height === "number" ? { height: img.height } : {}),
              ...(formatAppleTemplateUrl(img, 420) ? { url: formatAppleTemplateUrl(img, 420) } : {}),
              ...(delivery.errors ? { errors: delivery.errors } : {}),
            };
          });
        return {
          id: String(s.id),
          displayType: String(s.attributes?.screenshotDisplayType ?? ""),
          count: refs.length,
          items,
        };
      });
      previewSets = (pSets?.data ?? []).map((p) => {
        const refs: Array<{ id?: string }> = Array.isArray(p.relationships?.appPreviews?.data)
          ? p.relationships.appPreviews.data
          : [];
        const items = refs
          .map((ref) => (ref?.id ? includedPreviews.get(String(ref.id)) : null))
          .filter(Boolean)
          .map((prev) => {
            const attrs = prev.attributes ?? {};
            const delivery = extractAppleDelivery(attrs);
            const img = attrs.previewImage;
            return {
              id: String(prev.id),
              fileName: String(attrs.fileName ?? "preview.mp4"),
              state: delivery.state,
              ...(typeof img?.width === "number" ? { width: img.width } : {}),
              ...(typeof img?.height === "number" ? { height: img.height } : {}),
              ...(formatAppleTemplateUrl(img, 420) ? { url: formatAppleTemplateUrl(img, 420) } : {}),
              ...(typeof attrs.previewFrameTimeCode === "string"
                ? { posterFrameTimeCode: attrs.previewFrameTimeCode }
                : {}),
              ...(delivery.errors ? { errors: delivery.errors } : {}),
            };
          });
        return {
          id: String(p.id),
          previewType: String(p.attributes?.previewType ?? ""),
          count: refs.length,
          items,
        };
      });
    }
  }

  return {
    locale,
    locales: [...localeSet],
    appleAppId,
    primaryCategory,
    secondaryCategory,
    versions: versions.map((v) => ({
      id: v.id,
      versionName: v.versionName,
      buildNumber: v.buildNumber,
      rawState: v.rawState,
      status: v.status,
      consoleUrl: v.consoleUrl,
    })),
    appInfo: appInfoLoc,
    versionLocalization: versionLoc,
    reviewDetail,
    screenshotSets,
    previewSets,
  };
}

export async function deleteAppleMediaAsset(
  creds: AppleCredentials,
  kind: "screenshot" | "preview",
  assetId: string,
): Promise<void> {
  const endpoint = kind === "screenshot" ? "appScreenshots" : "appPreviews";
  await ascRequest(creds, "DELETE", `/v1/${endpoint}/${encodeURIComponent(assetId)}`);
}

export async function prepareAppleMediaSet(
  creds: AppleCredentials,
  params: {
    appleAppId: string;
    locale: string;
    versionName?: string;
    kind: "screenshot" | "preview";
    mediaType: string;
    replace: boolean;
  },
): Promise<{
  storeVersionId: string;
  versionName: string;
  localizationId: string;
  setId: string;
  deletedCount: number;
  consoleUrl: string;
}> {
  const ver = await getOrCreateEditableAppleVersion(creds, params.appleAppId, params.versionName, false);
  const loc = await getOrCreateVersionLocalization(creds, ver.versionId, params.locale);
  const isShot = params.kind === "screenshot";
  const setRel = isShot ? "appScreenshotSets" : "appPreviewSets";
  const setType = isShot ? "appScreenshotSets" : "appPreviewSets";
  const typeAttr = isShot ? "screenshotDisplayType" : "previewType";
  const childRel = isShot ? "appScreenshots" : "appPreviews";

  const listed = await ascRequest<{ data?: any[] }>(
    creds,
    "GET",
    `/v1/appStoreVersionLocalizations/${encodeURIComponent(loc.id)}/${setRel}?limit=50`,
  );
  let setId = (listed?.data ?? []).find((s) => s?.attributes?.[typeAttr] === params.mediaType)?.id;

  if (!setId) {
    const created = await ascRequest<{ data?: { id?: string } }>(creds, "POST", `/v1/${setType}`, {
      data: {
        type: setType,
        attributes: { [typeAttr]: params.mediaType },
        relationships: {
          appStoreVersionLocalization: {
            data: { type: "appStoreVersionLocalizations", id: loc.id },
          },
        },
      },
    });
    if (!created?.data?.id) {
      throw new Error(`App Store Connect did not return a ${setType} ID for ${params.mediaType}.`);
    }
    setId = String(created.data.id);
  }

  let deletedCount = 0;
  if (params.replace) {
    const existing = await ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/${setType}/${encodeURIComponent(setId)}/${childRel}?limit=50`,
    ).catch(() => ({ data: [] }));
    for (const item of existing?.data ?? []) {
      if (!item?.id) continue;
      await ascRequest(creds, "DELETE", `/v1/${childRel}/${encodeURIComponent(item.id)}`);
      deletedCount++;
    }
  }

  return {
    storeVersionId: ver.versionId,
    versionName: ver.versionName,
    localizationId: loc.id,
    setId: String(setId),
    deletedCount,
    consoleUrl: appleConsoleUrl(params.appleAppId, ver.versionId),
  };
}


export async function reserveAppleMediaAssetOnly(
  creds: AppleCredentials,
  params: {
    kind: "screenshot" | "preview";
    setId: string;
    fileName: string;
    fileSize: number;
    previewFrameTimeCode?: string;
  },
): Promise<{
  id: string;
  uploadOperations: Array<{
    method?: string;
    url: string;
    offset: number;
    length: number;
    requestHeaders?: Array<{ name: string; value: string }>;
  }>;
}> {
  const isShot = params.kind === "screenshot";
  const endpoint = isShot ? "appScreenshots" : "appPreviews";
  const setRelKey = isShot ? "appScreenshotSet" : "appPreviewSet";
  const setType = isShot ? "appScreenshotSets" : "appPreviewSets";
  const attrs: Record<string, unknown> = { fileName: params.fileName, fileSize: params.fileSize };
  if (!isShot && params.previewFrameTimeCode) attrs.previewFrameTimeCode = params.previewFrameTimeCode;

  const reserved = await ascRequest<{
    data?: {
      id?: string;
      attributes?: {
        uploadOperations?: Array<{
          method?: string;
          url: string;
          offset: number;
          length: number;
          requestHeaders?: Array<{ name: string; value: string }>;
        }>;
      };
    };
  }>(creds, "POST", `/v1/${endpoint}`, {
    data: {
      type: endpoint,
      attributes: attrs,
      relationships: {
        [setRelKey]: { data: { type: setType, id: params.setId } },
      },
    },
  });
  const assetId = reserved?.data?.id;
  if (!assetId) throw new Error(`App Store Connect did not reserve ${endpoint} ID.`);
  const ops = reserved?.data?.attributes?.uploadOperations ?? [];
  if (!ops.length) throw new Error(`App Store Connect did not return uploadOperations for ${params.fileName}.`);
  return { id: String(assetId), uploadOperations: ops };
}

export async function commitAppleMediaAssetOnly(
  creds: AppleCredentials,
  params: {
    kind: "screenshot" | "preview";
    assetId: string;
    fileName: string;
    md5Hex: string;
    previewFrameTimeCode?: string;
  },
): Promise<{
  id: string;
  fileName: string;
  state: string;
  errors?: string[];
}> {
  const isShot = params.kind === "screenshot";
  const endpoint = isShot ? "appScreenshots" : "appPreviews";
  const commitAttrs: Record<string, unknown> = {
    uploaded: true,
    sourceFileChecksum: params.md5Hex,
  };
  if (!isShot && params.previewFrameTimeCode) {
    commitAttrs.previewFrameTimeCode = params.previewFrameTimeCode;
  }
  const committed = await ascRequest<{
    data?: {
      attributes?: {
        assetDeliveryState?: { state?: string; errors?: Array<{ description?: string; code?: string }> };
      };
    };
  }>(creds, "PATCH", `/v1/${endpoint}/${encodeURIComponent(params.assetId)}`, {
    data: { type: endpoint, id: params.assetId, attributes: commitAttrs },
  });
  const delivery = committed?.data?.attributes?.assetDeliveryState;
  const errors = (delivery?.errors ?? [])
    .map((e) => [e?.code, e?.description].filter(Boolean).join(": "))
    .filter(Boolean);
  return {
    id: params.assetId,
    fileName: params.fileName,
    state: String(delivery?.state ?? "UPLOAD_COMPLETE"),
    ...(errors.length ? { errors } : {}),
  };
}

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
  if (res.status === 204) return null as T;
  return (await res.json()) as T;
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

  // 5. Set What's New release notes on the primary localization.
  const whatsNew = params.whatsNew?.trim();
  if (whatsNew) {
    const locs = await ascRequest<{ data?: any[] }>(
      creds,
      "GET",
      `/v1/appStoreVersions/${encodeURIComponent(storeVersionId)}/appStoreVersionLocalizations?limit=10`,
    );
    const primary =
      (locs?.data ?? []).find((l) => l?.attributes?.locale === "en-US") ?? locs?.data?.[0];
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

  // 6. Optional reviewer notes.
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

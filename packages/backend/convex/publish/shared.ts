import type { AppleFullSnapshot } from "@disposabl/store-clients/apple";
import type { PlayFullSnapshot } from "@disposabl/store-clients/play";
import {
  classifyChangePolicy,
  getFieldSpec,
  mapKnownAppleVersionStateToLifecycle,
  normalizeStorePlatform,
  validateFieldValue,
  type StoreKind,
} from "@disposabl/store-clients/policies";
import { v, type Infer } from "convex/values";
import { env } from "../_generated/server";
import {
  publishChangeOp,
  publishDraftState,
  publishDryRunIssue,
  publishEventKind,
  publishEventSource,
  publishStoreKind,
  publishStoreState,
  publishSubjectType,
  publishSubmissionState,
} from "../states";

function publicOrigin(): string {
  const raw = env.DISPOSABL_SITE_URL?.trim() || env.CONVEX_SITE_URL;
  return raw.replace(/\/+$/, "");
}

export interface ClassifiedAppleWebhookEvent {
  isAppVersionEvent: boolean;
  isBuildUploadEvent: boolean;
  isBetaEvent: boolean;
  targetKey?: string;
  subjectType?: "app_version";
  label?: string;
  mappedStatus?: "submitted" | "reviewing" | "approved" | "live" | "rejected";
  deferLivePoll: boolean;
  title: string;
}

export function classifyAppleWebhookEvent(params: {
  eventType?: string;
  instanceId?: string;
  instanceType?: string;
  newValue?: string;
}): ClassifiedAppleWebhookEvent {
  const eventType = params.eventType ?? "";
  const instanceId = params.instanceId;
  const instanceType = params.instanceType ?? "";
  const newValue = params.newValue;
  const normalizedEventType = eventType.toLowerCase();
  const normalizedInstanceType = instanceType.toLowerCase();

  const isAppVersionEvent =
    normalizedEventType === "appstoreversionappversionstateupdated" ||
    normalizedEventType === "app_store_version_app_version_state_updated" ||
    normalizedInstanceType === "appstoreversions";
  const isBuildUploadEvent =
    !isAppVersionEvent &&
    (normalizedEventType.includes("buildupload") ||
      normalizedEventType.includes("build_upload") ||
      normalizedInstanceType === "builduploads");
  const isBetaEvent =
    !isAppVersionEvent &&
    !isBuildUploadEvent &&
    (normalizedEventType.includes("beta") || normalizedInstanceType.includes("beta"));

  let mappedStatus: "submitted" | "reviewing" | "approved" | "live" | "rejected" | undefined;
  if (isAppVersionEvent && newValue) {
    const lc = mapKnownAppleVersionStateToLifecycle(newValue);
    if (lc === "live") mappedStatus = "live";
    else if (lc === "approved") mappedStatus = "approved";
    else if (lc === "reviewing") mappedStatus = "reviewing";
    else if (lc === "rejected") mappedStatus = "rejected";
    else if (lc === "waiting_for_review") mappedStatus = "submitted";
  }

  const deferLivePoll = isAppVersionEvent && mappedStatus === "live" && Boolean(instanceId);
  const title = isBuildUploadEvent
    ? newValue
      ? `Apple build upload: ${newValue}`
      : `Apple build upload event (${eventType || "update"})`
    : isBetaEvent
      ? newValue
        ? `Apple TestFlight: ${newValue}`
        : `Apple TestFlight event (${eventType || "update"})`
      : newValue
        ? `Apple webhook: ${newValue}`
        : `Apple webhook event (${eventType || "update"})`;

  return {
    isAppVersionEvent,
    isBuildUploadEvent,
    isBetaEvent,
    ...(isAppVersionEvent && instanceId
      ? {
          targetKey: `apple:version:${instanceId}`,
          subjectType: "app_version" as const,
          label: `App Store version ${instanceId}`,
        }
      : {}),
    ...(mappedStatus ? { mappedStatus } : {}),
    deferLivePoll,
    title,
  };
}

export function matchesPlayServingTrack(trackName: string, servingTrackLabel: string): boolean {
  const track = trackName.trim().toLowerCase();
  const label = servingTrackLabel.trim().toLowerCase();
  if (!track || !label) return false;
  if (label === track) return true;
  if (track === "internal") return label === "internal testing";
  if (track === "beta") return label === "open testing";
  if (track === "alpha") {
    return (
      label === "closed testing" ||
      label === "closed testing - alpha" ||
      label.endsWith(" - alpha")
    );
  }
  return label === `closed testing - ${track}` || label.endsWith(` - ${track}`);
}

export function isPlayTrackConfirmedServing(
  snap: Pick<PlayFullSnapshot, "tracks" | "servingReleases">,
  trackName: string,
  versionCodes: string[],
): boolean {
  if (versionCodes.length === 0) return false;
  const servingReleases = snap.servingReleases ?? [];
  if (servingReleases.length === 0) return false;

  const otherTrackCodes = new Set(
    (snap.tracks ?? [])
      .filter((t) => t.track.trim().toLowerCase() !== trackName.trim().toLowerCase())
      .flatMap((t) =>
        t.releases.filter((r) => r.status !== "draft").flatMap((r) => r.versionCodes ?? []),
      ),
  );

  for (const sr of servingReleases) {
    const srCodes = sr.versionCodes ?? [];
    if (srCodes.length === 0) continue;
    const rawLabel = sr.track?.trim();
    if (rawLabel) {
      if (
        matchesPlayServingTrack(trackName, rawLabel) &&
        versionCodes.some((vc) => srCodes.includes(vc))
      ) {
        return true;
      }
    } else if (versionCodes.some((vc) => srCodes.includes(vc) && !otherTrackCodes.has(vc))) {
      return true;
    }
  }
  return false;
}

export function previewUrlsForApp(appId: string) {
  const origin = publicOrigin();
  const enc = encodeURIComponent(appId);
  return {
    appStore: `${origin}/apps/${enc}/stores/app-store`,
    playStore: `${origin}/apps/${enc}/stores/play-store`,
  };
}

export function notificationEmailForToken(token: string | undefined): string | undefined {
  const domain = env.RESEND_INBOUND_DOMAIN?.trim();
  if (!token || !domain) return undefined;
  return `publish+${token}@${domain}`;
}

export function sanitizeSnapshotJsonForClient(
  store: StoreKind,
  snapshotJson: string | undefined,
): string | undefined {
  if (!snapshotJson || store !== "apple") return snapshotJson;
  try {
    const parsed = JSON.parse(snapshotJson) as AppleFullSnapshot;
    if (Array.isArray(parsed.versions)) {
      for (const ver of parsed.versions) {
        if (ver.reviewDetail && "demoAccountPassword" in ver.reviewDetail) {
          delete (ver.reviewDetail as Record<string, unknown>).demoAccountPassword;
        }
      }
    }
    return JSON.stringify(parsed);
  } catch {
    return snapshotJson;
  }
}

function toScalarString(val: unknown): string | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
}

export function extractLiveFieldValue(params: {
  store: StoreKind;
  snapshotJson: string | undefined;
  field: string;
  locale?: string;
  platform?: string;
  track?: string;
}): string | undefined {
  if (!params.snapshotJson) return undefined;
  try {
    if (params.store === "apple") {
      const snap = JSON.parse(params.snapshotJson) as AppleFullSnapshot;
      const plat = params.platform ?? "IOS";
      const locale = params.locale ?? snap.app.primaryLocale ?? "en-US";
      const appInfo =
        snap.appInfos.find(
          (i) =>
            i.state !== "REPLACED_WITH_NEW_INFO" &&
            i.state !== "READY_FOR_DISTRIBUTION" &&
            i.state !== "READY_FOR_SALE",
        ) ??
        snap.appInfos.find(
          (i) => i.state === "READY_FOR_DISTRIBUTION" || i.state === "READY_FOR_SALE",
        ) ??
        snap.appInfos[0];
      const version =
        snap.versions.find((ver) => ver.platform === plat && ver.isEditable) ??
        snap.versions.find((ver) => ver.platform === plat && ver.isLive) ??
        snap.versions.find((ver) => ver.platform === plat);

      if (params.field.startsWith("app.")) {
        const attr = params.field.slice("app.".length) as keyof AppleFullSnapshot["app"];
        return toScalarString(snap.app[attr]);
      }
      if (params.field.startsWith("appInfoLocalization.")) {
        const attr = params.field.slice("appInfoLocalization.".length);
        const loc = appInfo?.localizations.find((l) => l.locale === locale);
        return toScalarString((loc as Record<string, unknown> | undefined)?.[attr]);
      }
      if (params.field === "appInfo.primaryCategory") return appInfo?.primaryCategoryId;
      if (params.field === "appInfo.secondaryCategory") return appInfo?.secondaryCategoryId;
      if (params.field === "ageRating.declaration") {
        return appInfo?.ageRatingAttributes
          ? JSON.stringify(appInfo.ageRatingAttributes, null, 2)
          : undefined;
      }
      if (params.field.startsWith("versionLocalization.")) {
        const attr = params.field.slice("versionLocalization.".length);
        const loc = version?.localizations.find((l) => l.locale === locale);
        return toScalarString((loc as Record<string, unknown> | undefined)?.[attr]);
      }
      if (params.field.startsWith("version.")) {
        const attr = params.field.slice("version.".length);
        return toScalarString((version as unknown as Record<string, unknown> | undefined)?.[attr]);
      }
      if (params.field.startsWith("reviewDetail.")) {
        if (isSecretPublishField(params.field)) return undefined;
        const attr = params.field.slice("reviewDetail.".length);
        return toScalarString(
          (version?.reviewDetail as Record<string, unknown> | undefined)?.[attr],
        );
      }
      if (params.field === "phasedRelease.state") {
        return version?.phasedRelease?.phasedReleaseState;
      }
      return undefined;
    }

    const snap = JSON.parse(params.snapshotJson) as PlayFullSnapshot;
    const locale = params.locale ?? snap.details.defaultLanguage ?? "en-US";
    if (params.field.startsWith("details.")) {
      const attr = params.field.slice("details.".length) as keyof PlayFullSnapshot["details"];
      return snap.details[attr];
    }
    if (params.field.startsWith("listing.")) {
      const attr = params.field.slice("listing.".length);
      const listing = snap.listings.find((l) => l.language === locale);
      return toScalarString((listing as Record<string, unknown> | undefined)?.[attr]);
    }
    if (params.field === "track.releaseNotes") {
      const tr = snap.tracks.find((t) => t.track === (params.track ?? "production"));
      const note = tr?.releases[0]?.releaseNotes.find((n) => n.language === locale);
      return note?.text;
    }
    if (params.field === "track.rollout") {
      const tr = snap.tracks.find((t) => t.track === (params.track ?? "production"));
      return tr?.releases[0] ? JSON.stringify(tr.releases[0]) : undefined;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export const SECRET_PUBLISH_FIELDS = new Set<string>(["reviewDetail.demoAccountPassword"]);
export const REDACTED_SECRET_VALUE = "[redacted]";

export function isSecretPublishField(field: string): boolean {
  return SECRET_PUBLISH_FIELDS.has(field.trim());
}

export function redactChangeForClient(
  change: Infer<typeof publishChangeOp>,
): Infer<typeof publishChangeOp> {
  if (!isSecretPublishField(change.field)) return change;
  return {
    ...change,
    ...(change.before !== undefined ? { before: REDACTED_SECRET_VALUE } : {}),
    ...(change.after !== undefined ? { after: REDACTED_SECRET_VALUE } : {}),
  };
}

export function inferResourceForField(field: string): string {
  if (field === "review.submit") return "reviewSubmission";
  const dot = field.indexOf(".");
  return dot > 0 ? field.slice(0, dot) : "listing";
}

export const publishStoreView = v.object({
  _id: v.id("publishStores"),
  store: publishStoreKind,
  state: publishStoreState,
  updatedAt: v.number(),
});

export const publishDraftView = v.object({
  _id: v.id("publishDrafts"),
  store: publishStoreKind,
  changes: v.array(publishChangeOp),
  state: publishDraftState,
  updatedAt: v.number(),
});

export const publishSubmissionView = v.object({
  _id: v.id("publishSubmissions"),
  store: publishStoreKind,
  subjectType: publishSubjectType,
  targetKey: v.string(),
  label: v.string(),
  state: publishSubmissionState,
  updatedAt: v.number(),
});

export const publishEventView = v.object({
  _id: v.id("publishEvents"),
  store: publishStoreKind,
  draftId: v.optional(v.id("publishDrafts")),
  submissionId: v.optional(v.id("publishSubmissions")),
  kind: publishEventKind,
  status: v.optional(v.string()),
  title: v.string(),
  body: v.optional(v.string()),
  source: publishEventSource,
  createdAt: v.number(),
});

export const publishOverview = v.object({
  app: v.object({
    _id: v.id("apps"),
    name: v.string(),
    slug: v.string(),
    iconUrl: v.union(v.string(), v.null()),
    platforms: v.array(v.string()),
    siteUrl: v.optional(v.string()),
  }),
  previewUrls: v.object({
    appStore: v.string(),
    playStore: v.string(),
  }),
  accountReady: v.object({
    apple: v.boolean(),
    play: v.boolean(),
  }),
  appLinks: v.object({
    apple: v.union(
      v.object({
        bundleId: v.string(),
        externalId: v.optional(v.string()),
        webhookActive: v.boolean(),
        webhookWarning: v.optional(v.string()),
        notificationEmail: v.optional(v.string()),
      }),
      v.null(),
    ),
    play: v.union(
      v.object({
        packageName: v.string(),
        managedPublishingDetected: v.optional(v.boolean()),
        notificationEmail: v.optional(v.string()),
      }),
      v.null(),
    ),
  }),
  stores: v.object({
    apple: v.union(publishStoreView, v.null()),
    play: v.union(publishStoreView, v.null()),
  }),
  drafts: v.object({
    apple: v.union(publishDraftView, v.null()),
    play: v.union(publishDraftView, v.null()),
  }),
  submissions: v.array(publishSubmissionView),
  events: v.array(publishEventView),
  mediaUrls: v.record(v.string(), v.string()),
});
export type PublishOverview = Infer<typeof publishOverview>;

export const stageChangeInput = v.object({
  resource: v.optional(v.string()),
  field: v.string(),
  locale: v.optional(v.string()),
  platform: v.optional(v.string()),
  track: v.optional(v.string()),
  targetId: v.optional(v.string()),
  op: v.optional(
    v.union(
      v.literal("set"),
      v.literal("upload"),
      v.literal("replace"),
      v.literal("delete"),
      v.literal("reorder"),
    ),
  ),
  after: v.optional(v.string()),
  slotType: v.optional(v.string()),
  mediaStorageId: v.optional(v.id("_storage")),
  mediaUploadToken: v.optional(v.string()),
  mediaFileName: v.optional(v.string()),
  mediaMimeType: v.optional(v.string()),
  externalMediaId: v.optional(v.string()),
});

export const uploadMediaResultView = v.object({
  storageId: v.id("_storage"),
  mediaUploadToken: v.string(),
  mimeType: v.string(),
  size: v.number(),
});
export type UploadMediaResult = Infer<typeof uploadMediaResultView>;

export const stageResultView = v.object({
  draftId: v.id("publishDrafts"),
  revision: v.number(),
  stagedCount: v.number(),
  previewUrl: v.string(),
});
export type StageResult = Infer<typeof stageResultView>;

export const submitResultView = v.object({
  draftId: v.id("publishDrafts"),
  status: v.literal("pushing"),
  previewUrl: v.string(),
});
export type SubmitResult = Infer<typeof submitResultView>;

export const discardResultView = v.object({
  ok: v.boolean(),
  action: v.union(v.literal("discarded"), v.literal("reopened"), v.literal("none")),
});
export type DiscardResult = Infer<typeof discardResultView>;

export const dryRunResultView = v.object({
  ok: v.boolean(),
  draftId: v.id("publishDrafts"),
  revision: v.number(),
  storeConnected: v.boolean(),
  remoteValidated: v.boolean(),
  rateLimitOk: v.boolean(),
  cooldownRemainingMs: v.number(),
  previewUrl: v.string(),
  issues: v.array(publishDryRunIssue),
  diff: v.array(
    v.object({
      field: v.string(),
      label: v.string(),
      locale: v.optional(v.string()),
      op: v.string(),
      policy: v.string(),
      policyReason: v.string(),
      before: v.optional(v.string()),
      after: v.optional(v.string()),
      mediaFileName: v.optional(v.string()),
    }),
  ),
});
export type DryRunResult = Infer<typeof dryRunResultView>;

export const connectResultView = v.object({
  ok: v.boolean(),
  store: publishStoreKind,
  status: v.union(v.literal("connected"), v.literal("unlinked"), v.literal("error")),
  identifier: v.string(),
  externalId: v.optional(v.string()),
  webhookActive: v.optional(v.boolean()),
  webhookWarning: v.optional(v.string()),
  notificationEmail: v.optional(v.string()),
  githubSynced: v.optional(v.array(v.string())),
  githubSyncWarning: v.optional(v.string()),
  previewUrl: v.string(),
  message: v.string(),
});
export type ConnectResult = Infer<typeof connectResultView>;

export const syncResultView = v.object({
  ok: v.boolean(),
  syncedStores: v.array(publishStoreKind),
  errors: v.array(v.string()),
  previewUrls: v.object({
    appStore: v.string(),
    playStore: v.string(),
  }),
});
export type SyncResult = Infer<typeof syncResultView>;

export const storeActionArg = v.union(
  v.object({
    type: v.literal("release_now"),
    versionId: v.string(),
  }),
  v.object({
    type: v.literal("phased_release"),
    versionId: v.string(),
    phasedReleaseId: v.optional(v.string()),
    state: v.union(
      v.literal("ACTIVE"),
      v.literal("PAUSED"),
      v.literal("COMPLETE"),
      v.literal("INACTIVE"),
    ),
  }),
  v.object({
    type: v.literal("cancel_submission"),
    reviewSubmissionId: v.string(),
  }),
  v.object({
    type: v.literal("play_rollout"),
    track: v.string(),
    status: v.union(v.literal("inProgress"), v.literal("halted"), v.literal("completed")),
    userFraction: v.optional(v.number()),
    changesNotSentForReview: v.optional(v.boolean()),
  }),
  v.object({
    type: v.literal("reply_review"),
    reviewId: v.string(),
    replyText: v.string(),
  }),
);
export type StoreActionArg = Infer<typeof storeActionArg>;

export function validateStagedChangesLocal(params: {
  store: StoreKind;
  changes: Array<Infer<typeof publishChangeOp>>;
  snapshotJson?: string;
  playManagedPublishing?: boolean;
}) {
  const issues: Array<Infer<typeof publishDryRunIssue>> = [];
  const diff: DryRunResult["diff"] = [];

  let appleHasEditableVersion = false;
  let appleVersionState: string | undefined;
  if (params.store === "apple" && params.snapshotJson) {
    try {
      const snap = JSON.parse(params.snapshotJson) as AppleFullSnapshot;
      const editVer = snap.versions.find((ver) => ver.isEditable);
      appleHasEditableVersion = Boolean(editVer);
      appleVersionState = editVer?.state ?? snap.versions[0]?.state;
    } catch {
      // ignore malformed snapshot
    }
  }

  for (const c of params.changes) {
    const spec = getFieldSpec(params.store, c.field);
    const { policy, reason: policyReason } = classifyChangePolicy({
      store: params.store,
      fieldKey: c.field,
      appleHasEditableVersion,
      appleVersionState,
      playManagedPublishing: params.playManagedPublishing,
    });

    if (c.platform !== undefined && !normalizeStorePlatform(params.store, c.platform)) {
      issues.push({
        severity: "error",
        fieldKey: c.field,
        locale: c.locale,
        message: `Invalid ${params.store} platform "${c.platform}".`,
      });
    }

    const isMediaField = c.field.startsWith("media.");
    if (!isMediaField && c.op !== "set") {
      issues.push({
        severity: "error",
        fieldKey: c.field,
        locale: c.locale,
        message: `Metadata field "${c.field}" only supports op="set" (received "${c.op}").`,
      });
    } else if (isMediaField && c.op === "set") {
      issues.push({
        severity: "error",
        fieldKey: c.field,
        locale: c.locale,
        message: `Media field "${c.field}" requires op="upload", "replace", or "delete".`,
      });
    } else if (c.op === "set") {
      // Secret fields are stored sealed at rest; validate plaintext before sealing on `stage`
      // and avoid running length/format validators on ciphertext or leaking values in dry-run diff.
      if (!isSecretPublishField(c.field)) {
        issues.push(
          ...validateFieldValue({
            store: params.store,
            fieldKey: c.field,
            value: c.after,
            locale: c.locale,
          }),
        );
      }
    } else if (c.op === "reorder") {
      issues.push({
        severity: "error",
        fieldKey: c.field,
        locale: c.locale,
        message:
          "Media reordering is not supported via store API push yet; upload or replace assets in display order instead.",
      });
    } else if ((c.op === "upload" || c.op === "replace") && !c.mediaStorageId) {
      issues.push({
        severity: "error",
        fieldKey: c.field,
        locale: c.locale,
        message: "Media upload/replace requires a mediaStorageId uploaded to Convex Storage.",
      });
    } else if (c.op === "delete" && !c.externalMediaId) {
      issues.push({
        severity: "error",
        fieldKey: c.field,
        locale: c.locale,
        message: "Media deletion requires the store externalMediaId.",
      });
    }

    const secret = isSecretPublishField(c.field);
    diff.push({
      field: c.field,
      label: spec?.label ?? c.field,
      ...(c.locale ? { locale: c.locale } : {}),
      op: c.op,
      policy,
      policyReason,
      ...(c.before !== undefined ? { before: secret ? REDACTED_SECRET_VALUE : c.before } : {}),
      ...(c.after !== undefined ? { after: secret ? REDACTED_SECRET_VALUE : c.after } : {}),
      ...(c.mediaFileName ? { mediaFileName: c.mediaFileName } : {}),
    });
  }

  return { issues, diff };
}

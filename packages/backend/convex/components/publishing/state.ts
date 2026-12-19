import type { Infer } from "convex/values";
import type { releaseStatus, storeKind } from "./schema";

export type ReleaseStatus = Infer<typeof releaseStatus>;
export type StoreKind = Infer<typeof storeKind>;

const TERMINAL_STATUSES = new Set<ReleaseStatus>(["live", "rejected", "canceled", "failed"]);

export function isTerminalStatus(status: ReleaseStatus): boolean {
  return TERMINAL_STATUSES.has(status);
}

export function isActiveReviewStatus(status: ReleaseStatus): boolean {
  return (
    status === "preparing" ||
    status === "submitted" ||
    status === "reviewing" ||
    status === "additional_review" ||
    status === "approved" ||
    status === "rolling_out"
  );
}

export type MappedAppleState = {
  status: ReleaseStatus;
  title: string;
  needsManualGoLive?: boolean;
};

export function mapAppleVersionState(
  rawState: string,
  phasedReleaseState?: string | null,
): MappedAppleState {
  switch (rawState) {
    case "PREPARE_FOR_SUBMISSION":
    case "READY_FOR_REVIEW":
      return { status: "preparing", title: "Preparing App Store submission" };
    case "WAITING_FOR_REVIEW":
      return { status: "submitted", title: "Submitted to App Store review" };
    case "WAITING_FOR_EXPORT_COMPLIANCE":
      return { status: "additional_review", title: "Waiting for export compliance" };
    case "IN_REVIEW":
      return { status: "reviewing", title: "App Store review in progress" };
    case "ACCEPTED":
    case "PENDING_APPLE_RELEASE":
    case "PROCESSING_FOR_DISTRIBUTION":
    case "PROCESSING_FOR_APP_STORE":
      return { status: "approved", title: "Approved — processing for App Store" };
    case "PENDING_DEVELOPER_RELEASE":
      return {
        status: "approved",
        title: "Approved — ready to go live",
        needsManualGoLive: true,
      };
    case "READY_FOR_DISTRIBUTION":
    case "READY_FOR_SALE":
      if (phasedReleaseState === "ACTIVE" || phasedReleaseState === "PAUSED") {
        return {
          status: "rolling_out",
          title:
            phasedReleaseState === "PAUSED"
              ? "Phased rollout paused on App Store"
              : "Rolling out on App Store (7-day phased)",
        };
      }
      return { status: "live", title: "Live on the App Store" };
    case "REJECTED":
      return { status: "rejected", title: "Rejected by App Store Review" };
    case "METADATA_REJECTED":
      return { status: "rejected", title: "Metadata rejected by App Store Review" };
    case "INVALID_BINARY":
      return { status: "rejected", title: "Invalid iOS binary" };
    case "DEVELOPER_REJECTED":
      return { status: "canceled", title: "Submission canceled by developer" };
    case "REPLACED_WITH_NEW_VERSION":
      return { status: "canceled", title: "Replaced with a newer App Store version" };
    default:
      return { status: "reviewing", title: `App Store status: ${rawState}` };
  }
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

export function computeNextCheckAt(
  store: StoreKind,
  status: ReleaseStatus,
  now = Date.now(),
  submittedAt?: number,
): number | undefined {
  if (isTerminalStatus(status)) return undefined;
  if (store === "apple") {
    // Apple webhooks push transitions in real time; periodic reconcile is a low-cost safety net.
    if (status === "rolling_out") return now + 4 * HOUR;
    if (status === "approved") return now + 10 * MINUTE;
    return now + 30 * MINUTE;
  }
  // Google Play: adaptive polling for servingReleases live detection.
  if (status === "rolling_out") return now + HOUR;
  const ageMs = submittedAt ? Math.max(0, now - submittedAt) : 0;
  if (ageMs < 2 * HOUR) return now + 10 * MINUTE;
  if (ageMs < 24 * HOUR) return now + 20 * MINUTE;
  return now + 45 * MINUTE;
}

export function appleConsoleUrl(externalAppId?: string, storeVersionId?: string): string {
  if (externalAppId && storeVersionId) {
    return `https://appstoreconnect.apple.com/apps/${externalAppId}/distribution/ios/version/${storeVersionId}`;
  }
  if (externalAppId) {
    return `https://appstoreconnect.apple.com/apps/${externalAppId}/distribution/ios/version/inflight`;
  }
  return "https://appstoreconnect.apple.com/apps";
}

export function playConsoleUrl(packageName: string, externalAppId?: string): string {
  if (externalAppId) {
    return `https://play.google.com/console/u/0/developers/app/${externalAppId}/publishing`;
  }
  return `https://play.google.com/console/developers?q=${encodeURIComponent(packageName)}`;
}

export function statusLabel(status: ReleaseStatus): string {
  switch (status) {
    case "preparing":
      return "Preparing";
    case "submitted":
      return "Submitted";
    case "reviewing":
      return "In review";
    case "additional_review":
      return "Needs info";
    case "approved":
      return "Approved";
    case "rolling_out":
      return "Rolling out";
    case "live":
      return "Live";
    case "rejected":
      return "Rejected";
    case "canceled":
      return "Canceled";
    case "failed":
      return "Failed";
  }
}

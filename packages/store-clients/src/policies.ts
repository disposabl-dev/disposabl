/**
 * Pure TypeScript store metadata policies, character limits, media slot catalogs
 * (Apple App Store Connect API 4.6.1 & Google Play Developer API v3),
 * change classification (auto_approve / requires_review / requires_new_release),
 * dry-run validators, rate-limit rules, and contextual backoff scheduling.
 *
 * Zero Node dependencies — safe to import in Convex V8, Convex Node, Web UI, and CLI.
 */

import type { components as AppleOpenApiComponents } from "./apple/openapi.generated";

export type StoreKind = "apple" | "play";

export type PublishSubjectType =
  | "app_version"
  | "listing_update"
  | "in_app_event"
  | "custom_product_page"
  | "experiment"
  | "iap"
  | "subscription"
  | "beta_build"
  | "background_asset"
  | "track_rollout";

export type ChangePolicy = "auto_approve" | "requires_review" | "requires_new_release";

export type ChangeLifecycleKind =
  | "edited"
  | "ready_for_review"
  | "queued"
  | "submitting"
  | "waiting_for_next_release"
  | "waiting_for_review"
  | "reviewing"
  | "changes_not_sent_for_review"
  | "approved"
  | "live"
  | "rejected"
  | "failed"
  | "discarded";

// Exact Apple App Store Connect 4.6.1 enums derived directly from openapi.generated.d.ts.
// Using exhaustive `satisfies Record<OpenApiEnum, ...>` ensures TypeScript fails to compile
// if Apple adds, renames, or removes an enum value in a future OpenAPI spec update.
export type ApplePlatform = AppleOpenApiComponents["schemas"]["Platform"];
export type AppleVersionState = AppleOpenApiComponents["schemas"]["AppVersionState"];
export type AppleAppInfoState = NonNullable<
  NonNullable<AppleOpenApiComponents["schemas"]["AppInfo"]["attributes"]>["state"]
>;
export type AppleReviewSubmissionState = NonNullable<
  NonNullable<AppleOpenApiComponents["schemas"]["ReviewSubmission"]["attributes"]>["state"]
>;
export type ApplePhasedReleaseState = AppleOpenApiComponents["schemas"]["PhasedReleaseState"];
export type AppleScreenshotDisplayType = AppleOpenApiComponents["schemas"]["ScreenshotDisplayType"];
export type ApplePreviewType = AppleOpenApiComponents["schemas"]["PreviewType"];

const APPLE_PLATFORM_MAP = {
  IOS: true,
  MAC_OS: true,
  TV_OS: true,
  VISION_OS: true,
} as const satisfies Record<ApplePlatform, true>;

export const APPLE_PLATFORMS = Object.keys(APPLE_PLATFORM_MAP) as readonly ApplePlatform[];

export interface AppleStateDescriptor {
  lifecycle: ChangeLifecycleKind;
  editable: boolean;
  inReview: boolean;
  approved: boolean;
  live: boolean;
  rejected: boolean;
}

export const APPLE_VERSION_STATE_RULES = {
  PREPARE_FOR_SUBMISSION: {
    lifecycle: "waiting_for_next_release",
    editable: true,
    inReview: false,
    approved: false,
    live: false,
    rejected: false,
  },
  WAITING_FOR_EXPORT_COMPLIANCE: {
    lifecycle: "waiting_for_review",
    editable: true,
    inReview: false,
    approved: false,
    live: false,
    rejected: false,
  },
  DEVELOPER_REJECTED: {
    lifecycle: "rejected",
    editable: true,
    inReview: false,
    approved: false,
    live: false,
    rejected: true,
  },
  REJECTED: {
    lifecycle: "rejected",
    editable: true,
    inReview: false,
    approved: false,
    live: false,
    rejected: true,
  },
  METADATA_REJECTED: {
    lifecycle: "rejected",
    editable: true,
    inReview: false,
    approved: false,
    live: false,
    rejected: true,
  },
  INVALID_BINARY: {
    lifecycle: "rejected",
    editable: true,
    inReview: false,
    approved: false,
    live: false,
    rejected: true,
  },
  READY_FOR_REVIEW: {
    lifecycle: "waiting_for_review",
    editable: false,
    inReview: true,
    approved: false,
    live: false,
    rejected: false,
  },
  WAITING_FOR_REVIEW: {
    lifecycle: "waiting_for_review",
    editable: false,
    inReview: true,
    approved: false,
    live: false,
    rejected: false,
  },
  IN_REVIEW: {
    lifecycle: "reviewing",
    editable: false,
    inReview: true,
    approved: false,
    live: false,
    rejected: false,
  },
  ACCEPTED: {
    lifecycle: "approved",
    editable: false,
    inReview: false,
    approved: true,
    live: false,
    rejected: false,
  },
  PENDING_DEVELOPER_RELEASE: {
    lifecycle: "approved",
    editable: false,
    inReview: false,
    approved: true,
    live: false,
    rejected: false,
  },
  PENDING_APPLE_RELEASE: {
    lifecycle: "approved",
    editable: false,
    inReview: false,
    approved: true,
    live: false,
    rejected: false,
  },
  PROCESSING_FOR_DISTRIBUTION: {
    lifecycle: "approved",
    editable: false,
    inReview: false,
    approved: true,
    live: false,
    rejected: false,
  },
  READY_FOR_DISTRIBUTION: {
    lifecycle: "live",
    editable: false,
    inReview: false,
    approved: false,
    live: true,
    rejected: false,
  },
  REPLACED_WITH_NEW_VERSION: {
    lifecycle: "live",
    editable: false,
    inReview: false,
    approved: false,
    live: false,
    rejected: false,
  },
} as const satisfies Record<AppleVersionState, AppleStateDescriptor>;

export const APPLE_APP_INFO_STATE_RULES = {
  PREPARE_FOR_SUBMISSION: APPLE_VERSION_STATE_RULES.PREPARE_FOR_SUBMISSION,
  DEVELOPER_REJECTED: APPLE_VERSION_STATE_RULES.DEVELOPER_REJECTED,
  REJECTED: APPLE_VERSION_STATE_RULES.REJECTED,
  READY_FOR_REVIEW: APPLE_VERSION_STATE_RULES.READY_FOR_REVIEW,
  WAITING_FOR_REVIEW: APPLE_VERSION_STATE_RULES.WAITING_FOR_REVIEW,
  IN_REVIEW: APPLE_VERSION_STATE_RULES.IN_REVIEW,
  ACCEPTED: APPLE_VERSION_STATE_RULES.ACCEPTED,
  PENDING_RELEASE: {
    lifecycle: "approved",
    editable: false,
    inReview: false,
    approved: true,
    live: false,
    rejected: false,
  },
  READY_FOR_DISTRIBUTION: APPLE_VERSION_STATE_RULES.READY_FOR_DISTRIBUTION,
  REPLACED_WITH_NEW_INFO: {
    lifecycle: "live",
    editable: false,
    inReview: false,
    approved: false,
    live: false,
    rejected: false,
  },
} as const satisfies Record<AppleAppInfoState, AppleStateDescriptor>;

export const APPLE_REVIEW_SUBMISSION_STATE_LIFECYCLE = {
  READY_FOR_REVIEW: "waiting_for_review",
  WAITING_FOR_REVIEW: "waiting_for_review",
  IN_REVIEW: "reviewing",
  UNRESOLVED_ISSUES: "rejected",
  CANCELING: "discarded",
  COMPLETING: "approved",
  // Review submission COMPLETE means App Review finished/approved — manual releases still sit in
  // PENDING_DEVELOPER_RELEASE until released, so never mark live from reviewSubmission state alone.
  COMPLETE: "approved",
} as const satisfies Record<AppleReviewSubmissionState, ChangeLifecycleKind>;

export const APPLE_PHASED_RELEASE_STATE_MAP = {
  INACTIVE: true,
  ACTIVE: true,
  PAUSED: true,
  COMPLETE: true,
} as const satisfies Record<ApplePhasedReleaseState, true>;

export function isApplePhasedReleaseState(value: string): value is ApplePhasedReleaseState {
  return Object.hasOwn(APPLE_PHASED_RELEASE_STATE_MAP, value);
}

// Explicit compatibility aliases for pre-4.6.1 cached snapshots only (never emitted by new code).
const APPLE_LEGACY_STATE_RULES: Record<string, AppleStateDescriptor> = {
  READY_FOR_SALE: APPLE_VERSION_STATE_RULES.READY_FOR_DISTRIBUTION,
  PREORDER_READY_FOR_SALE: APPLE_VERSION_STATE_RULES.READY_FOR_DISTRIBUTION,
  PROCESSING_FOR_APP_STORE: APPLE_VERSION_STATE_RULES.PROCESSING_FOR_DISTRIBUTION,
};

function getAppleStateRule(state: string | undefined): AppleStateDescriptor | undefined {
  if (!state) return undefined;
  if (Object.hasOwn(APPLE_VERSION_STATE_RULES, state)) {
    return APPLE_VERSION_STATE_RULES[state as AppleVersionState];
  }
  if (Object.hasOwn(APPLE_APP_INFO_STATE_RULES, state)) {
    return APPLE_APP_INFO_STATE_RULES[state as AppleAppInfoState];
  }
  if (Object.hasOwn(APPLE_LEGACY_STATE_RULES, state)) {
    return APPLE_LEGACY_STATE_RULES[state];
  }
  return undefined;
}

const ALL_APPLE_STATE_ENTRIES: Array<[string, AppleStateDescriptor]> = [
  ...Object.entries(APPLE_VERSION_STATE_RULES),
  ...Object.entries(APPLE_APP_INFO_STATE_RULES),
  ...Object.entries(APPLE_LEGACY_STATE_RULES),
];

export const APPLE_EDITABLE_VERSION_STATES = new Set<string>(
  ALL_APPLE_STATE_ENTRIES.filter(([, r]) => r.editable).map(([k]) => k),
);

export const APPLE_IN_REVIEW_STATES = new Set<string>(
  ALL_APPLE_STATE_ENTRIES.filter(([, r]) => r.inReview).map(([k]) => k),
);

export const APPLE_APPROVED_STATES = new Set<string>(
  ALL_APPLE_STATE_ENTRIES.filter(([, r]) => r.approved).map(([k]) => k),
);

export const APPLE_LIVE_STATES = new Set<string>(
  ALL_APPLE_STATE_ENTRIES.filter(([, r]) => r.live).map(([k]) => k),
);

export const APPLE_REJECTED_STATES = new Set<string>(
  ALL_APPLE_STATE_ENTRIES.filter(([, r]) => r.rejected).map(([k]) => k),
);

// Strict Google Play Developer API v3 enums
export type PlayImageType =
  | "icon"
  | "featureGraphic"
  | "phoneScreenshots"
  | "sevenInchScreenshots"
  | "tenInchScreenshots"
  | "tvBanner"
  | "tvScreenshots"
  | "wearScreenshots";

export type PlayReleaseStatus = "draft" | "inProgress" | "halted" | "completed";

export const PLAY_RELEASE_STATUS_RULES = {
  draft: { label: "Draft", lifecycle: "waiting_for_next_release" },
  inProgress: { label: "Rolling out", lifecycle: "live" },
  halted: { label: "Halted", lifecycle: "waiting_for_next_release" },
  completed: { label: "Completed", lifecycle: "live" },
} as const satisfies Record<PlayReleaseStatus, { label: string; lifecycle: ChangeLifecycleKind }>;

export function isPlayReleaseStatus(value: string): value is PlayReleaseStatus {
  return Object.hasOwn(PLAY_RELEASE_STATUS_RULES, value);
}

export function mapPlayReleaseStatusToLifecycle(status: string | undefined): ChangeLifecycleKind {
  if (!status || !isPlayReleaseStatus(status)) return "waiting_for_review";
  return PLAY_RELEASE_STATUS_RULES[status].lifecycle;
}

export interface FieldSpec {
  store: StoreKind;
  fieldKey: string;
  label: string;
  section:
    | "listing"
    | "app_info"
    | "version"
    | "review"
    | "age_rating"
    | "release"
    | "contact"
    | "monetization"
    | "media";
  localized: boolean;
  maxLength?: number;
  required?: boolean;
  url?: boolean;
  email?: boolean;
  /** Default policy when an editable draft exists (or on Play) */
  editablePolicy: ChangePolicy;
  /** Policy when Apple version is live (READY_FOR_SALE) and no editable draft exists */
  livePolicy: ChangePolicy;
  description: string;
}

export const APPLE_FIELD_SPECS: Record<string, FieldSpec> = {
  "appInfoLocalization.name": {
    store: "apple",
    fieldKey: "appInfoLocalization.name",
    label: "App Name",
    section: "app_info",
    localized: true,
    maxLength: 30,
    required: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "App Store title shown on the product page (max 30 chars).",
  },
  "appInfoLocalization.subtitle": {
    store: "apple",
    fieldKey: "appInfoLocalization.subtitle",
    label: "Subtitle",
    section: "app_info",
    localized: true,
    maxLength: 30,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Short summary displayed beneath the app name (max 30 chars).",
  },
  "appInfoLocalization.privacyPolicyUrl": {
    store: "apple",
    fieldKey: "appInfoLocalization.privacyPolicyUrl",
    label: "Privacy Policy URL",
    section: "app_info",
    localized: true,
    url: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Localized link to your privacy policy (editable without a new release).",
  },
  "appInfoLocalization.privacyChoicesUrl": {
    store: "apple",
    fieldKey: "appInfoLocalization.privacyChoicesUrl",
    label: "User Privacy Choices URL",
    section: "app_info",
    localized: true,
    url: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Optional link where users manage privacy preferences.",
  },
  "appInfo.primaryCategory": {
    store: "apple",
    fieldKey: "appInfo.primaryCategory",
    label: "Primary Category",
    section: "app_info",
    localized: false,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Primary App Store category ID.",
  },
  "appInfo.secondaryCategory": {
    store: "apple",
    fieldKey: "appInfo.secondaryCategory",
    label: "Secondary Category",
    section: "app_info",
    localized: false,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Optional secondary App Store category ID.",
  },
  "versionLocalization.promotionalText": {
    store: "apple",
    fieldKey: "versionLocalization.promotionalText",
    label: "Promotional Text",
    section: "listing",
    localized: true,
    maxLength: 170,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description:
      "Appears at the top of the description; Apple allows live updates without submitting a new version.",
  },
  "versionLocalization.description": {
    store: "apple",
    fieldKey: "versionLocalization.description",
    label: "Description",
    section: "listing",
    localized: true,
    maxLength: 4000,
    required: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Full App Store description (max 4,000 chars). Locked once Ready for Sale.",
  },
  "versionLocalization.keywords": {
    store: "apple",
    fieldKey: "versionLocalization.keywords",
    label: "Keywords",
    section: "listing",
    localized: true,
    maxLength: 100,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Comma-separated search keywords (max 100 chars). Locked once Ready for Sale.",
  },
  "versionLocalization.whatsNew": {
    store: "apple",
    fieldKey: "versionLocalization.whatsNew",
    label: "What's New in This Version",
    section: "version",
    localized: true,
    maxLength: 4000,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Release notes for the version. Requires a new version once live.",
  },
  "versionLocalization.supportUrl": {
    store: "apple",
    fieldKey: "versionLocalization.supportUrl",
    label: "Support URL",
    section: "listing",
    localized: true,
    url: true,
    required: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Support link shown on the App Store product page.",
  },
  "versionLocalization.marketingUrl": {
    store: "apple",
    fieldKey: "versionLocalization.marketingUrl",
    label: "Marketing URL",
    section: "listing",
    localized: true,
    url: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Optional developer marketing website URL.",
  },
  "version.copyright": {
    store: "apple",
    fieldKey: "version.copyright",
    label: "Copyright",
    section: "version",
    localized: false,
    maxLength: 200,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Copyright notice shown on the product page.",
  },
  "version.releaseType": {
    store: "apple",
    fieldKey: "version.releaseType",
    label: "Release Type",
    section: "release",
    localized: false,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "MANUAL, AFTER_APPROVAL, or SCHEDULED.",
  },
  "app.contentRightsDeclaration": {
    store: "apple",
    fieldKey: "app.contentRightsDeclaration",
    label: "Content Rights Declaration",
    section: "app_info",
    localized: false,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "DOES_NOT_USE_THIRD_PARTY_CONTENT or USES_THIRD_PARTY_CONTENT.",
  },
  "app.accessibilityUrl": {
    store: "apple",
    fieldKey: "app.accessibilityUrl",
    label: "Accessibility URL",
    section: "app_info",
    localized: false,
    url: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "App Store Connect 4.x accessibility information URL.",
  },
  "app.groupPurchaseInvitationMode": {
    store: "apple",
    fieldKey: "app.groupPurchaseInvitationMode",
    label: "Group Purchase Invitation Mode (4.6.1)",
    section: "monetization",
    localized: false,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "App Store Connect 4.6.1 multiseat invitation hosting mode.",
  },
  "reviewDetail.notes": {
    store: "apple",
    fieldKey: "reviewDetail.notes",
    label: "App Review Notes",
    section: "review",
    localized: false,
    maxLength: 4000,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Instructions for Apple App Review team.",
  },
  "reviewDetail.contactFirstName": {
    store: "apple",
    fieldKey: "reviewDetail.contactFirstName",
    label: "Reviewer Contact First Name",
    section: "review",
    localized: false,
    maxLength: 100,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "First name for App Review follow-up.",
  },
  "reviewDetail.contactLastName": {
    store: "apple",
    fieldKey: "reviewDetail.contactLastName",
    label: "Reviewer Contact Last Name",
    section: "review",
    localized: false,
    maxLength: 100,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Last name for App Review follow-up.",
  },
  "reviewDetail.contactEmail": {
    store: "apple",
    fieldKey: "reviewDetail.contactEmail",
    label: "Reviewer Contact Email",
    section: "review",
    localized: false,
    email: true,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Email for App Review follow-up.",
  },
  "reviewDetail.contactPhone": {
    store: "apple",
    fieldKey: "reviewDetail.contactPhone",
    label: "Reviewer Contact Phone",
    section: "review",
    localized: false,
    maxLength: 40,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Phone number for App Review follow-up.",
  },
  "reviewDetail.demoAccountName": {
    store: "apple",
    fieldKey: "reviewDetail.demoAccountName",
    label: "Demo Account Username",
    section: "review",
    localized: false,
    maxLength: 200,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Test account username for Apple reviewers.",
  },
  "reviewDetail.demoAccountPassword": {
    store: "apple",
    fieldKey: "reviewDetail.demoAccountPassword",
    label: "Demo Account Password",
    section: "review",
    localized: false,
    maxLength: 200,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Test account password for Apple reviewers.",
  },
  "reviewDetail.demoAccountRequired": {
    store: "apple",
    fieldKey: "reviewDetail.demoAccountRequired",
    label: "Sign-in Required for Review",
    section: "review",
    localized: false,
    editablePolicy: "auto_approve",
    livePolicy: "requires_new_release",
    description: "Whether App Review needs demo credentials.",
  },
  "ageRating.declaration": {
    store: "apple",
    fieldKey: "ageRating.declaration",
    label: "Age Rating Declaration (4.6.1)",
    section: "age_rating",
    localized: false,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description:
      "Complete 4.6.1 age rating questionnaire including ageAssurance, socialMedia, advertising, and regional overrides.",
  },
  "phasedRelease.state": {
    store: "apple",
    fieldKey: "phasedRelease.state",
    label: "Phased Release Control",
    section: "release",
    localized: false,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Activate, pause, resume, or complete 7-day phased rollout.",
  },
  "media.screenshot": {
    store: "apple",
    fieldKey: "media.screenshot",
    label: "App Store Screenshots",
    section: "media",
    localized: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Localized App Store screenshots across all 32 Apple display types.",
  },
  "media.preview": {
    store: "apple",
    fieldKey: "media.preview",
    label: "App Preview Videos",
    section: "media",
    localized: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_new_release",
    description: "Localized App Preview videos across all 16 Apple preview types.",
  },
};

export const PLAY_FIELD_SPECS: Record<string, FieldSpec> = {
  "listing.title": {
    store: "play",
    fieldKey: "listing.title",
    label: "App Name",
    section: "listing",
    localized: true,
    maxLength: 30,
    required: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description: "Google Play Store app title (max 30 chars).",
  },
  "listing.shortDescription": {
    store: "play",
    fieldKey: "listing.shortDescription",
    label: "Short Description",
    section: "listing",
    localized: true,
    maxLength: 80,
    required: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description: "Brief summary displayed on the Play Store listing (max 80 chars).",
  },
  "listing.fullDescription": {
    store: "play",
    fieldKey: "listing.fullDescription",
    label: "Full Description",
    section: "listing",
    localized: true,
    maxLength: 4000,
    required: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description: "Detailed Play Store description (max 4,000 chars).",
  },
  "listing.video": {
    store: "play",
    fieldKey: "listing.video",
    label: "Promo Video (YouTube URL)",
    section: "listing",
    localized: true,
    url: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "YouTube promo video URL shown at the top of the Play Store listing.",
  },
  "details.defaultLanguage": {
    store: "play",
    fieldKey: "details.defaultLanguage",
    label: "Default Language",
    section: "contact",
    localized: false,
    maxLength: 20,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Default BCP-47 language code (e.g. en-US).",
  },
  "details.contactEmail": {
    store: "play",
    fieldKey: "details.contactEmail",
    label: "Contact Email",
    section: "contact",
    localized: false,
    email: true,
    required: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Public developer support email on Google Play.",
  },
  "details.contactPhone": {
    store: "play",
    fieldKey: "details.contactPhone",
    label: "Contact Phone",
    section: "contact",
    localized: false,
    maxLength: 40,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Optional developer contact phone number.",
  },
  "details.contactWebsite": {
    store: "play",
    fieldKey: "details.contactWebsite",
    label: "Developer Website",
    section: "contact",
    localized: false,
    url: true,
    editablePolicy: "auto_approve",
    livePolicy: "auto_approve",
    description: "Developer website URL shown on Google Play.",
  },
  "track.releaseNotes": {
    store: "play",
    fieldKey: "track.releaseNotes",
    label: "Track Release Notes",
    section: "release",
    localized: true,
    maxLength: 500,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description: "What's new notes for a Google Play release track (max 500 chars).",
  },
  "track.rollout": {
    store: "play",
    fieldKey: "track.rollout",
    label: "Track Rollout / Promotion",
    section: "release",
    localized: false,
    editablePolicy: "requires_new_release",
    livePolicy: "requires_new_release",
    description: "Promote a bundle/APK version code or expand/halt/complete a staged rollout.",
  },
  "media.icon": {
    store: "play",
    fieldKey: "media.icon",
    label: "App Icon (512×512)",
    section: "media",
    localized: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description: "512×512 PNG high-res app icon.",
  },
  "media.featureGraphic": {
    store: "play",
    fieldKey: "media.featureGraphic",
    label: "Feature Graphic (1024×500)",
    section: "media",
    localized: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description: "1024×500 PNG/JPEG promotional banner.",
  },
  "media.screenshot": {
    store: "play",
    fieldKey: "media.screenshot",
    label: "Play Store Screenshots",
    section: "media",
    localized: true,
    editablePolicy: "requires_review",
    livePolicy: "requires_review",
    description:
      "Screenshots for Phone, 7-inch Tablet, 10-inch Tablet, Android TV, TV Banner, and Wear OS.",
  },
};

export interface MediaSlotSpec {
  store: StoreKind;
  slotKey: string;
  label: string;
  platform: string;
  kind: "screenshot" | "preview" | "icon" | "featureGraphic" | "banner";
  maxItems: number;
  maxBytes: number;
  recommendedSize?: string;
}

export const APPLE_SCREENSHOT_SLOT_MAP = {
  APP_IPHONE_67: { store: "apple", slotKey: "APP_IPHONE_67", label: "iPhone 6.9\" / 6.7\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1320×2868 or 1290×2796" },
  APP_IPHONE_65: { store: "apple", slotKey: "APP_IPHONE_65", label: "iPhone 6.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1284×2778 or 1242×2688" },
  APP_IPHONE_61: { store: "apple", slotKey: "APP_IPHONE_61", label: "iPhone 6.1\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1179×2556" },
  APP_IPHONE_58: { store: "apple", slotKey: "APP_IPHONE_58", label: "iPhone 5.8\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1125×2436" },
  APP_IPHONE_55: { store: "apple", slotKey: "APP_IPHONE_55", label: "iPhone 5.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1242×2208" },
  APP_IPHONE_47: { store: "apple", slotKey: "APP_IPHONE_47", label: "iPhone 4.7\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "750×1334" },
  APP_IPHONE_40: { store: "apple", slotKey: "APP_IPHONE_40", label: "iPhone 4.0\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "640×1136" },
  APP_IPHONE_35: { store: "apple", slotKey: "APP_IPHONE_35", label: "iPhone 3.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "640×960" },
  APP_IPAD_PRO_3GEN_129: { store: "apple", slotKey: "APP_IPAD_PRO_3GEN_129", label: "iPad 13\" / 12.9\" (3rd gen+)", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "2064×2752 or 2048×2732" },
  APP_IPAD_PRO_3GEN_11: { store: "apple", slotKey: "APP_IPAD_PRO_3GEN_11", label: "iPad 11\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1668×2388" },
  APP_IPAD_PRO_129: { store: "apple", slotKey: "APP_IPAD_PRO_129", label: "iPad Pro 12.9\" (2nd gen)", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "2048×2732" },
  APP_IPAD_105: { store: "apple", slotKey: "APP_IPAD_105", label: "iPad 10.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1668×2224" },
  APP_IPAD_97: { store: "apple", slotKey: "APP_IPAD_97", label: "iPad 9.7\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "1536×2048" },
  APP_DESKTOP: { store: "apple", slotKey: "APP_DESKTOP", label: "macOS Desktop", platform: "MAC_OS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "2880×1800 or 2560×1600" },
  APP_WATCH_ULTRA: { store: "apple", slotKey: "APP_WATCH_ULTRA", label: "Apple Watch Ultra", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "410×502" },
  APP_WATCH_SERIES_10: { store: "apple", slotKey: "APP_WATCH_SERIES_10", label: "Apple Watch Series 10", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "416×496" },
  APP_WATCH_SERIES_7: { store: "apple", slotKey: "APP_WATCH_SERIES_7", label: "Apple Watch Series 7+", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "396×484" },
  APP_WATCH_SERIES_4: { store: "apple", slotKey: "APP_WATCH_SERIES_4", label: "Apple Watch Series 4-6", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "368×448" },
  APP_WATCH_SERIES_3: { store: "apple", slotKey: "APP_WATCH_SERIES_3", label: "Apple Watch Series 3", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "312×390" },
  APP_APPLE_TV: { store: "apple", slotKey: "APP_APPLE_TV", label: "Apple TV", platform: "TV_OS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "3840×2160 or 1920×1080" },
  APP_APPLE_VISION_PRO: { store: "apple", slotKey: "APP_APPLE_VISION_PRO", label: "Apple Vision Pro", platform: "VISION_OS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024, recommendedSize: "3840×2160" },
  IMESSAGE_APP_IPHONE_67: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_67", label: "iMessage iPhone 6.7\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPHONE_65: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_65", label: "iMessage iPhone 6.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPHONE_61: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_61", label: "iMessage iPhone 6.1\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPHONE_58: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_58", label: "iMessage iPhone 5.8\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPHONE_55: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_55", label: "iMessage iPhone 5.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPHONE_47: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_47", label: "iMessage iPhone 4.7\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPHONE_40: { store: "apple", slotKey: "IMESSAGE_APP_IPHONE_40", label: "iMessage iPhone 4.0\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPAD_PRO_3GEN_129: { store: "apple", slotKey: "IMESSAGE_APP_IPAD_PRO_3GEN_129", label: "iMessage iPad 12.9\" (3rd gen+)", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPAD_PRO_3GEN_11: { store: "apple", slotKey: "IMESSAGE_APP_IPAD_PRO_3GEN_11", label: "iMessage iPad 11\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPAD_PRO_129: { store: "apple", slotKey: "IMESSAGE_APP_IPAD_PRO_129", label: "iMessage iPad 12.9\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPAD_105: { store: "apple", slotKey: "IMESSAGE_APP_IPAD_105", label: "iMessage iPad 10.5\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
  IMESSAGE_APP_IPAD_97: { store: "apple", slotKey: "IMESSAGE_APP_IPAD_97", label: "iMessage iPad 9.7\"", platform: "IOS", kind: "screenshot", maxItems: 10, maxBytes: 15 * 1024 * 1024 },
} as const satisfies Record<AppleScreenshotDisplayType, MediaSlotSpec>;

export const APPLE_SCREENSHOT_SLOTS: readonly MediaSlotSpec[] = Object.values(
  APPLE_SCREENSHOT_SLOT_MAP,
);

export function isAppleScreenshotDisplayType(value: string): value is AppleScreenshotDisplayType {
  return Object.hasOwn(APPLE_SCREENSHOT_SLOT_MAP, value);
}

export const APPLE_PREVIEW_SLOT_MAP = {
  IPHONE_67: { store: "apple", slotKey: "IPHONE_67", label: "iPhone 6.9\" / 6.7\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024, recommendedSize: "886×1920" },
  IPHONE_65: { store: "apple", slotKey: "IPHONE_65", label: "iPhone 6.5\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024, recommendedSize: "886×1920" },
  IPHONE_61: { store: "apple", slotKey: "IPHONE_61", label: "iPhone 6.1\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPHONE_58: { store: "apple", slotKey: "IPHONE_58", label: "iPhone 5.8\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPHONE_55: { store: "apple", slotKey: "IPHONE_55", label: "iPhone 5.5\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPHONE_47: { store: "apple", slotKey: "IPHONE_47", label: "iPhone 4.7\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPHONE_40: { store: "apple", slotKey: "IPHONE_40", label: "iPhone 4.0\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPHONE_35: { store: "apple", slotKey: "IPHONE_35", label: "iPhone 3.5\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPAD_PRO_3GEN_129: { store: "apple", slotKey: "IPAD_PRO_3GEN_129", label: "iPad 13\" / 12.9\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024, recommendedSize: "1200×1600" },
  IPAD_PRO_3GEN_11: { store: "apple", slotKey: "IPAD_PRO_3GEN_11", label: "iPad 11\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPAD_PRO_129: { store: "apple", slotKey: "IPAD_PRO_129", label: "iPad Pro 12.9\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPAD_105: { store: "apple", slotKey: "IPAD_105", label: "iPad 10.5\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  IPAD_97: { store: "apple", slotKey: "IPAD_97", label: "iPad 9.7\" Video", platform: "IOS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024 },
  DESKTOP: { store: "apple", slotKey: "DESKTOP", label: "macOS Desktop Video", platform: "MAC_OS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024, recommendedSize: "1920×1080" },
  APPLE_TV: { store: "apple", slotKey: "APPLE_TV", label: "Apple TV Video", platform: "TV_OS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024, recommendedSize: "1920×1080" },
  APPLE_VISION_PRO: { store: "apple", slotKey: "APPLE_VISION_PRO", label: "Vision Pro Video", platform: "VISION_OS", kind: "preview", maxItems: 3, maxBytes: 500 * 1024 * 1024, recommendedSize: "3840×2160" },
} as const satisfies Record<ApplePreviewType, MediaSlotSpec>;

export const APPLE_PREVIEW_SLOTS: readonly MediaSlotSpec[] = Object.values(APPLE_PREVIEW_SLOT_MAP);

export function isApplePreviewType(value: string): value is ApplePreviewType {
  return Object.hasOwn(APPLE_PREVIEW_SLOT_MAP, value);
}

export const PLAY_IMAGE_SLOT_MAP = {
  icon: { store: "play", slotKey: "icon", label: "App Icon", platform: "ANDROID", kind: "icon", maxItems: 1, maxBytes: 1024 * 1024, recommendedSize: "512×512 PNG" },
  featureGraphic: { store: "play", slotKey: "featureGraphic", label: "Feature Graphic", platform: "ANDROID", kind: "featureGraphic", maxItems: 1, maxBytes: 15 * 1024 * 1024, recommendedSize: "1024×500" },
  phoneScreenshots: { store: "play", slotKey: "phoneScreenshots", label: "Phone Screenshots", platform: "ANDROID_PHONE", kind: "screenshot", maxItems: 8, maxBytes: 8 * 1024 * 1024, recommendedSize: "1080×1920 (9:16)" },
  sevenInchScreenshots: { store: "play", slotKey: "sevenInchScreenshots", label: "7-inch Tablet Screenshots", platform: "ANDROID_TABLET_7", kind: "screenshot", maxItems: 8, maxBytes: 8 * 1024 * 1024, recommendedSize: "1200×1920" },
  tenInchScreenshots: { store: "play", slotKey: "tenInchScreenshots", label: "10-inch Tablet Screenshots", platform: "ANDROID_TABLET_10", kind: "screenshot", maxItems: 8, maxBytes: 8 * 1024 * 1024, recommendedSize: "1600×2560" },
  tvBanner: { store: "play", slotKey: "tvBanner", label: "Android TV Banner", platform: "ANDROID_TV", kind: "banner", maxItems: 1, maxBytes: 15 * 1024 * 1024, recommendedSize: "1280×720" },
  tvScreenshots: { store: "play", slotKey: "tvScreenshots", label: "Android TV Screenshots", platform: "ANDROID_TV", kind: "screenshot", maxItems: 8, maxBytes: 8 * 1024 * 1024, recommendedSize: "1920×1080" },
  wearScreenshots: { store: "play", slotKey: "wearScreenshots", label: "Wear OS Screenshots", platform: "WEAR_OS", kind: "screenshot", maxItems: 8, maxBytes: 8 * 1024 * 1024, recommendedSize: "384×384" },
} as const satisfies Record<PlayImageType, MediaSlotSpec>;

export const PLAY_IMAGE_SLOTS: readonly MediaSlotSpec[] = Object.values(PLAY_IMAGE_SLOT_MAP);

export const PLAY_IMAGE_TYPES = Object.keys(PLAY_IMAGE_SLOT_MAP) as readonly PlayImageType[];

export function isPlayImageType(value: string): value is PlayImageType {
  return Object.hasOwn(PLAY_IMAGE_SLOT_MAP, value);
}

export function getFieldSpec(store: StoreKind, fieldKey: string): FieldSpec | undefined {
  const fields = store === "apple" ? APPLE_FIELD_SPECS : PLAY_FIELD_SPECS;
  return Object.hasOwn(fields, fieldKey) ? fields[fieldKey] : undefined;
}

export function classifyChangePolicy(params: {
  store: StoreKind;
  fieldKey: string;
  appleHasEditableVersion?: boolean;
  appleVersionState?: string;
  playManagedPublishing?: boolean;
}): {
  policy: ChangePolicy;
  reason: string;
} {
  const spec = getFieldSpec(params.store, params.fieldKey);
  if (!spec) {
    return {
      policy: "requires_review",
      reason: "Unclassified store field defaults to store review.",
    };
  }

  if (params.store === "apple") {
    const isEditable =
      params.appleHasEditableVersion ||
      (params.appleVersionState ? APPLE_EDITABLE_VERSION_STATES.has(params.appleVersionState) : false);
    if (isEditable) {
      return {
        policy: spec.editablePolicy,
        reason:
          spec.editablePolicy === "auto_approve"
            ? `${spec.label} updates directly via App Store Connect API without requiring full binary review.`
            : `${spec.label} will update the editable App Store version draft and requires App Review before going live.`,
      };
    }
    return {
      policy: spec.livePolicy,
      reason:
        spec.livePolicy === "auto_approve"
          ? `${spec.label} can be updated on the live App Store listing without a new release.`
          : `${spec.label} is locked on the live App Store version; it will wait for the next release version or require creating a new draft version.`,
    };
  }

  // Google Play
  if (params.playManagedPublishing && spec.editablePolicy === "auto_approve") {
    return {
      policy: "requires_review",
      reason: `${spec.label} is normally instant on Google Play, but Managed Publishing holds changes for release confirmation.`,
    };
  }
  return {
    policy: spec.editablePolicy,
    reason:
      spec.editablePolicy === "auto_approve"
        ? `${spec.label} commits directly on Google Play and usually propagates automatically (monitored with contextual backoff).`
        : spec.editablePolicy === "requires_new_release"
          ? `${spec.label} targets a Google Play release track and goes through Play release verification.`
          : `${spec.label} commits to Google Play and enters Play Store policy verification before going live.`,
  };
}

export function normalizeStorePlatform(
  store: StoreKind,
  rawPlatform?: string | null,
): string | null {
  if (rawPlatform === undefined || rawPlatform === null) {
    return store === "apple" ? "IOS" : "ANDROID";
  }
  const trimmed = rawPlatform.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase().replaceAll("-", "_");
  if (store === "play") {
    return upper === "ANDROID" ? "ANDROID" : null;
  }
  if (upper === "IOS") return "IOS";
  if (upper === "MAC_OS" || upper === "MACOS" || upper === "MAC") return "MAC_OS";
  if (upper === "TV_OS" || upper === "TVOS") return "TV_OS";
  if (upper === "VISION_OS" || upper === "VISIONOS") return "VISION_OS";
  return null;
}

export function mapAppleVersionAndPhasedReleaseToLifecycle(
  versionState?: string | null,
  phasedReleaseState?: string | null,
): "submitted" | "reviewing" | "approved" | "rolling_out" | "live" | "rejected" | undefined {
  if (!versionState) return undefined;
  const lc = mapAppleStateToChangeLifecycle(versionState);
  if (lc === "live") {
    if (phasedReleaseState === "ACTIVE" || phasedReleaseState === "PAUSED") {
      return "rolling_out";
    }
    return "live";
  }
  if (lc === "approved") return "approved";
  if (lc === "reviewing") return "reviewing";
  if (lc === "rejected") return "rejected";
  if (lc === "waiting_for_review") return "submitted";
  return undefined;
}

export interface ValidationIssue {
  severity: "error" | "warning";
  fieldKey: string;
  locale?: string;
  message: string;
}

export function validateFieldValue(params: {
  store: StoreKind;
  fieldKey: string;
  value: string | null | undefined;
  locale?: string;
}): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const spec = getFieldSpec(params.store, params.fieldKey);
  const val = params.value ?? "";

  if (params.store === "apple" && params.fieldKey === "review.submit") {
    return issues;
  }

  if (!spec) {
    issues.push({
      severity: "error",
      fieldKey: params.fieldKey,
      locale: params.locale,
      message: `Unknown field key "${params.fieldKey}" for ${params.store}.`,
    });
    return issues;
  }

  if (spec.required && !val.trim()) {
    issues.push({
      severity: "error",
      fieldKey: params.fieldKey,
      locale: params.locale,
      message: `${spec.label} is required and cannot be empty.`,
    });
  }

  if (spec.maxLength && val.length > spec.maxLength) {
    issues.push({
      severity: "error",
      fieldKey: params.fieldKey,
      locale: params.locale,
      message: `${spec.label} exceeds the ${spec.maxLength}-character limit (${val.length}/${spec.maxLength}).`,
    });
  }

  if (spec.url && val.trim()) {
    try {
      const u = new URL(val.trim());
      if (u.protocol !== "https:" && u.protocol !== "http:") {
        issues.push({
          severity: "error",
          fieldKey: params.fieldKey,
          locale: params.locale,
          message: `${spec.label} must use http:// or https://.`,
        });
      }
      if (/\/stores\/(?:app-store|play-store)(?:\/|$)/i.test(u.pathname)) {
        issues.push({
          severity: "error",
          fieldKey: params.fieldKey,
          locale: params.locale,
          message: `${spec.label} cannot point to a Disposabl store preview URL; use your app's own public website URL.`,
        });
      }
    } catch {
      issues.push({
        severity: "error",
        fieldKey: params.fieldKey,
        locale: params.locale,
        message: `${spec.label} is not a valid URL.`,
      });
    }
  }

  // Cross-store compliance checks (Apple Guideline 2.3.10 / Google Play metadata policy)
  if (!spec.url && !spec.email && val.trim()) {
    if (params.store === "apple" && /\b(android|google\s+play|play\s+store)\b/i.test(val)) {
      issues.push({
        severity: "warning",
        fieldKey: params.fieldKey,
        locale: params.locale,
        message: `${spec.label} mentions Android or Google Play, which can trigger Apple Review Guideline 2.3.10 rejection.`,
      });
    }
    if (params.store === "play" && /\b(ios|iphone|ipad|app\s+store)\b/i.test(val)) {
      issues.push({
        severity: "warning",
        fieldKey: params.fieldKey,
        locale: params.locale,
        message: `${spec.label} mentions iOS or App Store, which can violate Google Play store listing policy.`,
      });
    }
  }

  if (spec.email && val.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim())) {
    issues.push({
      severity: "error",
      fieldKey: params.fieldKey,
      locale: params.locale,
      message: `${spec.label} is not a valid email address.`,
    });
  }

  if (params.store === "apple" && params.fieldKey === "phasedRelease.state" && val.trim()) {
    if (!isApplePhasedReleaseState(val.trim())) {
      issues.push({
        severity: "error",
        fieldKey: params.fieldKey,
        locale: params.locale,
        message: `${spec.label} must be one of: ${Object.keys(APPLE_PHASED_RELEASE_STATE_MAP).join(", ")}.`,
      });
    }
  }

  if (params.store === "play" && params.fieldKey === "track.rollout" && val.trim()) {
    try {
      const parsed = JSON.parse(val) as { status?: unknown };
      if (
        parsed.status !== undefined &&
        (typeof parsed.status !== "string" || !isPlayReleaseStatus(parsed.status))
      ) {
        issues.push({
          severity: "error",
          fieldKey: params.fieldKey,
          locale: params.locale,
          message: `Google Play rollout status must be one of: ${Object.keys(PLAY_RELEASE_STATUS_RULES).join(", ")}.`,
        });
      }
    } catch {
      issues.push({
        severity: "error",
        fieldKey: params.fieldKey,
        locale: params.locale,
        message: `${spec.label} must be valid JSON.`,
      });
    }
  }

  return issues;
}

/**
 * Contextual backoff schedule (milliseconds) for polling store propagation & review states.
 * Returns null when no further polling should happen (terminal state or waiting_for_next_release).
 */
export function computeContextualBackoffMs(params: {
  policy: ChangePolicy;
  stateKind: ChangeLifecycleKind;
  attempt: number;
}): number | null {
  const { policy, stateKind, attempt } = params;
  const idx = Math.max(0, Math.floor(attempt));

  if (
    stateKind === "live" ||
    stateKind === "rejected" ||
    stateKind === "failed" ||
    stateKind === "discarded" ||
    stateKind === "edited" ||
    stateKind === "ready_for_review" ||
    stateKind === "waiting_for_next_release"
  ) {
    return null;
  }

  const AUTO_APPROVE_SCHEDULE_MS = [
    30_000, // 30s — verify rapid propagation
    60_000, // 1m
    120_000, // 2m
    300_000, // 5m
    900_000, // 15m
    1_800_000, // 30m
    3_600_000, // 1h
  ];

  const WAITING_REVIEW_SCHEDULE_MS = [
    300_000, // 5m
    900_000, // 15m
    1_800_000, // 30m
    3_600_000, // 1h
    7_200_000, // 2h
    14_400_000, // 4h
  ];

  const IN_REVIEW_SCHEDULE_MS = [
    180_000, // 3m
    600_000, // 10m
    1_200_000, // 20m
    1_800_000, // 30m
    3_600_000, // 1h
    7_200_000, // 2h
  ];

  const APPROVED_SCHEDULE_MS = [
    120_000, // 2m
    300_000, // 5m
    900_000, // 15m
    1_800_000, // 30m
    3_600_000, // 1h
  ];

  const MANUAL_PLAY_SCHEDULE_MS = [
    1_800_000, // 30m
    3_600_000, // 1h
    10_800_000, // 3h
    21_600_000, // 6h
  ];

  if (stateKind === "changes_not_sent_for_review") {
    return MANUAL_PLAY_SCHEDULE_MS[Math.min(idx, MANUAL_PLAY_SCHEDULE_MS.length - 1)];
  }
  if (stateKind === "approved") {
    return APPROVED_SCHEDULE_MS[Math.min(idx, APPROVED_SCHEDULE_MS.length - 1)];
  }
  if (stateKind === "reviewing") {
    return IN_REVIEW_SCHEDULE_MS[Math.min(idx, IN_REVIEW_SCHEDULE_MS.length - 1)];
  }
  if (policy === "auto_approve") {
    return AUTO_APPROVE_SCHEDULE_MS[Math.min(idx, AUTO_APPROVE_SCHEDULE_MS.length - 1)];
  }
  return WAITING_REVIEW_SCHEDULE_MS[Math.min(idx, WAITING_REVIEW_SCHEDULE_MS.length - 1)];
}

/**
 * Minimum safe cooldown between rapid auto-approve pushes on the same app & store
 * to prevent Apple/Google automated abuse flagging.
 */
export const AUTO_APPROVE_COOLDOWN_MS = 5 * 60 * 1000; // 5 minutes
export const STORE_SUBMISSION_HOURLY_LIMIT = 15;

export function mapKnownAppleVersionStateToLifecycle(
  appleState: string | undefined,
): ChangeLifecycleKind | null {
  return getAppleStateRule(appleState)?.lifecycle ?? null;
}

export function mapAppleStateToChangeLifecycle(appleState: string | undefined): ChangeLifecycleKind {
  return getAppleStateRule(appleState)?.lifecycle ?? "waiting_for_review";
}

export function mapAppleReviewSubmissionStateToLifecycle(
  submissionState: string | undefined,
): ChangeLifecycleKind {
  if (!submissionState || !Object.hasOwn(APPLE_REVIEW_SUBMISSION_STATE_LIFECYCLE, submissionState)) {
    return "waiting_for_review";
  }
  return APPLE_REVIEW_SUBMISSION_STATE_LIFECYCLE[submissionState as AppleReviewSubmissionState];
}

export function formatBackoffDuration(ms: number): string {
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  return `${(ms / 3_600_000).toFixed(ms % 3_600_000 === 0 ? 0 : 1)}h`;
}

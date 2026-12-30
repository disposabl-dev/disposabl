import { describe, expect, test } from "bun:test";
import {
  APPLE_APP_INFO_STATE_RULES,
  APPLE_PREVIEW_SLOTS,
  APPLE_REVIEW_SUBMISSION_STATE_LIFECYCLE,
  APPLE_SCREENSHOT_SLOTS,
  APPLE_VERSION_STATE_RULES,
  PLAY_IMAGE_SLOTS,
  PLAY_RELEASE_STATUS_RULES,
  classifyChangePolicy,
  computeContextualBackoffMs,
  isApplePhasedReleaseState,
  isApplePreviewType,
  isAppleScreenshotDisplayType,
  isPlayImageType,
  isPlayReleaseStatus,
  mapAppleReviewSubmissionStateToLifecycle,
  mapAppleStateToChangeLifecycle,
  mapKnownAppleVersionStateToLifecycle,
  mapPlayReleaseStatusToLifecycle,
  validateFieldValue,
} from "./policies";

describe("store policies", () => {
  test("classifies Apple fields contextually based on live vs editable version", () => {
    const promoLive = classifyChangePolicy({
      store: "apple",
      fieldKey: "versionLocalization.promotionalText",
      appleHasEditableVersion: false,
      appleVersionState: "READY_FOR_DISTRIBUTION",
    });
    expect(promoLive.policy).toBe("auto_approve");

    const descLive = classifyChangePolicy({
      store: "apple",
      fieldKey: "versionLocalization.description",
      appleHasEditableVersion: false,
      appleVersionState: "READY_FOR_DISTRIBUTION",
    });
    expect(descLive.policy).toBe("requires_new_release");

    const descLegacyLive = classifyChangePolicy({
      store: "apple",
      fieldKey: "versionLocalization.description",
      appleHasEditableVersion: false,
      appleVersionState: "READY_FOR_SALE",
    });
    expect(descLegacyLive.policy).toBe("requires_new_release");

    const descDraft = classifyChangePolicy({
      store: "apple",
      fieldKey: "versionLocalization.description",
      appleHasEditableVersion: true,
      appleVersionState: "PREPARE_FOR_SUBMISSION",
    });
    expect(descDraft.policy).toBe("requires_review");

    expect(mapAppleStateToChangeLifecycle("READY_FOR_DISTRIBUTION")).toBe("live");
    expect(mapAppleStateToChangeLifecycle("READY_FOR_SALE")).toBe("live");
    expect(mapAppleStateToChangeLifecycle("PROCESSING_FOR_DISTRIBUTION")).toBe("approved");
    expect(mapAppleStateToChangeLifecycle("PROCESSING_FOR_APP_STORE")).toBe("approved");
    expect(mapKnownAppleVersionStateToLifecycle("IN_REVIEW")).toBe("reviewing");
    expect(mapKnownAppleVersionStateToLifecycle("COMPLETE")).toBeNull();
    expect(mapKnownAppleVersionStateToLifecycle("PROCESSING")).toBeNull();
    expect(mapAppleReviewSubmissionStateToLifecycle("UNRESOLVED_ISSUES")).toBe("rejected");
    expect(mapAppleReviewSubmissionStateToLifecycle("COMPLETE")).toBe("approved");
    expect(mapPlayReleaseStatusToLifecycle("completed")).toBe("live");
    expect(mapPlayReleaseStatusToLifecycle("draft")).toBe("waiting_for_next_release");
  });

  test("exhaustively maps all Apple 4.6.1 and Play v3 enums and catches invalid enum values", () => {
    expect(Object.keys(APPLE_VERSION_STATE_RULES)).toHaveLength(15);
    expect(Object.keys(APPLE_APP_INFO_STATE_RULES)).toHaveLength(10);
    expect(Object.keys(APPLE_REVIEW_SUBMISSION_STATE_LIFECYCLE)).toHaveLength(7);
    expect(Object.keys(PLAY_RELEASE_STATUS_RULES)).toHaveLength(4);

    expect(isAppleScreenshotDisplayType("APP_WATCH_SERIES_10")).toBe(true);
    expect(isAppleScreenshotDisplayType("NOT_A_SLOT")).toBe(false);
    expect(isApplePreviewType("APPLE_VISION_PRO")).toBe(true);
    expect(isApplePreviewType("BAD_PREVIEW")).toBe(false);
    expect(isApplePhasedReleaseState("ACTIVE")).toBe(true);
    expect(isApplePhasedReleaseState("INVALID")).toBe(false);
    expect(isPlayImageType("phoneScreenshots")).toBe(true);
    expect(isPlayImageType("unknownSlot")).toBe(false);
    expect(isPlayReleaseStatus("inProgress")).toBe(true);
    expect(isPlayReleaseStatus("shipped")).toBe(false);

    const badPhased = validateFieldValue({
      store: "apple",
      fieldKey: "phasedRelease.state",
      value: "BOGUS",
    });
    expect(badPhased.some((i) => i.severity === "error")).toBe(true);

    const badRollout = validateFieldValue({
      store: "play",
      fieldKey: "track.rollout",
      value: JSON.stringify({ status: "shipped" }),
    });
    expect(badRollout.some((i) => i.severity === "error")).toBe(true);
  });

  test("classifies Google Play fields including managed publishing override", () => {
    const emailAuto = classifyChangePolicy({
      store: "play",
      fieldKey: "details.contactEmail",
      playManagedPublishing: false,
    });
    expect(emailAuto.policy).toBe("auto_approve");

    const emailManaged = classifyChangePolicy({
      store: "play",
      fieldKey: "details.contactEmail",
      playManagedPublishing: true,
    });
    expect(emailManaged.policy).toBe("requires_review");

    const shortDesc = classifyChangePolicy({
      store: "play",
      fieldKey: "listing.shortDescription",
    });
    expect(shortDesc.policy).toBe("requires_review");
  });

  test("validates character limits, URLs, and emails", () => {
    const tooLongTitle = validateFieldValue({
      store: "play",
      fieldKey: "listing.title",
      value: "A".repeat(31),
    });
    expect(tooLongTitle.some((i) => i.severity === "error")).toBe(true);

    const badUrl = validateFieldValue({
      store: "apple",
      fieldKey: "versionLocalization.supportUrl",
      value: "not-a-url",
    });
    expect(badUrl.some((i) => i.severity === "error")).toBe(true);

    const validEmail = validateFieldValue({
      store: "play",
      fieldKey: "details.contactEmail",
      value: "support@disposabl.dev",
    });
    expect(validEmail).toHaveLength(0);
  });

  test("contextual backoff increases monotonically and stops for terminal/waiting states", () => {
    const a0 = computeContextualBackoffMs({ policy: "auto_approve", stateKind: "waiting_for_review", attempt: 0 });
    const a1 = computeContextualBackoffMs({ policy: "auto_approve", stateKind: "waiting_for_review", attempt: 1 });
    const a4 = computeContextualBackoffMs({ policy: "auto_approve", stateKind: "waiting_for_review", attempt: 4 });
    expect(a0).toBe(30_000);
    expect(a1).toBe(60_000);
    expect(a4).toBe(900_000);

    expect(
      computeContextualBackoffMs({ policy: "requires_new_release", stateKind: "waiting_for_next_release", attempt: 0 }),
    ).toBeNull();
    expect(computeContextualBackoffMs({ policy: "auto_approve", stateKind: "live", attempt: 0 })).toBeNull();
  });

  test("covers all Apple 4.6.1 screenshot/preview slots and Play v3 image slots", () => {
    expect(APPLE_SCREENSHOT_SLOTS.length).toBeGreaterThanOrEqual(32);
    expect(APPLE_PREVIEW_SLOTS.length).toBe(16);
    expect(PLAY_IMAGE_SLOTS.length).toBe(8);
  });
});

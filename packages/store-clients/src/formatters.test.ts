import { describe, expect, test } from "bun:test";
import {
  computeFocusedDiff,
  computeTextDiff,
  formatAppleAgeRating,
  formatAppleVersionState,
  formatBuildState,
  formatEnumLabel,
  formatFieldValueForDisplay,
  formatLocaleLabel,
  formatPlatformLabel,
  formatPlayReleaseStatus,
  formatPlayTrack,
} from "./formatters";

describe("publish UI formatters", () => {
  test("formats Apple version states into plain labels and tones", () => {
    expect(formatAppleVersionState("READY_FOR_DISTRIBUTION")).toEqual({
      label: "Live",
      tone: "live",
    });
    expect(formatAppleVersionState("PREPARE_FOR_SUBMISSION")).toEqual({
      label: "Draft",
      tone: "draft",
    });
    expect(formatAppleVersionState("IN_REVIEW")).toEqual({
      label: "In review",
      tone: "review",
    });
    expect(formatAppleVersionState("METADATA_REJECTED")).toEqual({
      label: "Metadata rejected",
      tone: "rejected",
    });
    expect(formatAppleVersionState(undefined)).toEqual({
      label: "No version",
      tone: "draft",
    });
  });

  test("formats age ratings, platforms, tracks, builds, and enum fields", () => {
    expect(formatAppleAgeRating("TWELVE_PLUS")).toBe("12+");
    expect(formatAppleAgeRating("FOUR_PLUS")).toBe("4+");
    expect(formatPlatformLabel("IOS")).toBe("iOS");
    expect(formatPlatformLabel("MAC_OS")).toBe("macOS");
    expect(formatPlatformLabel("VISION_OS")).toBe("visionOS");
    expect(formatBuildState("VALID")).toEqual({ label: "Ready", tone: "live" });
    expect(formatPlayTrack("production")).toBe("Production");
    expect(formatPlayTrack("internal")).toBe("Internal testing");
    expect(formatPlayReleaseStatus("inProgress")).toEqual({
      label: "Rolling out",
      tone: "approved",
    });
    expect(formatEnumLabel("DEVELOPER_TOOLS")).toBe("Developer Tools");
    expect(formatFieldValueForDisplay("version.releaseType", "AFTER_APPROVAL")).toBe(
      "Automatic after approval",
    );
    expect(formatFieldValueForDisplay("versionLocalization.description", "AFTER_APPROVAL")).toBe(
      "AFTER_APPROVAL",
    );
    expect(formatLocaleLabel("en-US")).toContain("en-US");
  });

  test("computes word-level inline diffs and focused excerpts", () => {
    const segs = computeTextDiff(
      "Build native mobile apps faster with Disposabl.",
      "Build native web and mobile apps faster with Disposabl.",
    );
    expect(segs.some((s) => s.type === "added" && s.text.includes("web"))).toBe(true);
    expect(segs.some((s) => s.type === "removed")).toBe(false);

    const longPrefix = `${"word ".repeat(60)}`;
    const longSuffix = `${"tail ".repeat(60)}`;
    const focused = computeFocusedDiff(
      `${longPrefix}old phrase ${longSuffix}`,
      `${longPrefix}new phrase ${longSuffix}`,
      40,
    );
    expect(focused.clipped).toBe(true);
    expect(focused.segments.some((s) => s.type === "removed" && s.text.includes("old"))).toBe(true);
    expect(focused.segments.some((s) => s.type === "added" && s.text.includes("new"))).toBe(true);
    const combined = focused.segments.map((s) => s.text).join("");
    expect(combined.startsWith("…")).toBe(true);
    expect(combined.endsWith("…")).toBe(true);
    expect(combined.length).toBeLessThan(200);
  });
});

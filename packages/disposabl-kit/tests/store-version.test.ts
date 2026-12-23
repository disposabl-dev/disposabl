import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  APPLE_LOCKED_VERSION_STATES,
  bumpSemver,
  classifyCommitBump,
  compareSemver,
  computeVersionFromCommits,
  extractPlayVersionInfoFromData,
  extractPlayVersionName,
  fetchAppleHighestLockedVersion,
  findLatestReleaseTag,
  maxSemver,
  parseAppleRejectedVersion,
  parseSemver,
  readPlayStoreVersionInfoFromEdit,
  resolveEffectiveStoreVersion,
  resolveStoreVersion,
} from "../scripts/store-version";

function git(cwd: string, ...args: string[]) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  }
  return res.stdout.trim();
}

function makeTempRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "disposabl-store-version-"));
  git(dir, "init", "-b", "main");
  git(dir, "config", "user.email", "test@disposabl.dev");
  git(dir, "config", "user.name", "Test");
  writeFileSync(join(dir, "file.txt"), "init\n");
  git(dir, "add", ".");
  git(dir, "commit", "-m", "chore: initial commit");
  return dir;
}

function commit(dir: string, message: string, content: string) {
  writeFileSync(join(dir, "file.txt"), `${content}\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-m", message);
}

describe("semver primitives", () => {
  test("parses, normalizes, compares, bumps, and finds max SemVer", () => {
    expect(parseSemver("1.2.0")).toEqual({ major: 1, minor: 2, patch: 0 });
    expect(parseSemver("v2.3")).toEqual({ major: 2, minor: 3, patch: 0 });
    expect(parseSemver("1.2.3-beta.1")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseSemver("not-a-version")).toBeNull();
    expect(compareSemver("1.2.0", "1.2.1")).toBe(-1);
    expect(compareSemver("1.10.0", "1.2.9")).toBe(1);
    expect(compareSemver("1.2", "1.2.0")).toBe(0);
    expect(bumpSemver("1.2.3", "patch")).toBe("1.2.4");
    expect(bumpSemver("1.2.3", "minor")).toBe("1.3.0");
    expect(bumpSemver("1.2.3", "major")).toBe("2.0.0");
    expect(maxSemver("1.2.0", null, "1.3.0", "1.2.9")).toBe("1.3.0");
    expect(maxSemver(null, undefined, "bad")).toBe("1.0.0");
  });

  test("parses Apple 90062/90186 previously-approved version from altool output", () => {
    expect(
      parseAppleRejectedVersion(
        "ITMS-90062: This bundle is invalid. The value for key CFBundleShortVersionString [1.2.0] must contain a higher version than that of the previously approved version [1.2.0].",
      ),
    ).toBe("1.2.0");
    expect(
      parseAppleRejectedVersion("The bundle version must be higher than previously approved version 2.4.1"),
    ).toBe("2.4.1");
    expect(parseAppleRejectedVersion("Some unrelated network error")).toBeNull();
  });
});

describe("classifyCommitBump (Layer 2)", () => {
  test("maps Conventional Commits accurately and ignores non-release prefixes", () => {
    expect(classifyCommitBump(["chore: bump deps", "docs: readme", "ci: speed up cache"])).toBeNull();
    expect(classifyCommitBump(["fix: resolve crash"])).toBe("patch");
    expect(classifyCommitBump(["perf(ios): faster startup"])).toBe("patch");
    expect(classifyCommitBump(["fix: bug", "feat: dark mode"])).toBe("minor");
    expect(classifyCommitBump(["feat(app): tab", "feat!: remove legacy api"])).toBe("major");
    expect(classifyCommitBump(["chore: update\n\nBREAKING CHANGE: new auth token"])).toBe("major");
  });
});

describe("resolveEffectiveStoreVersion (Layer 1 + Layer 2)", () => {
  test("never uploaded / TestFlight only keeps floor version", () => {
    const res = resolveEffectiveStoreVersion({
      platform: "ios",
      floorVersion: "1.0.0",
      highestLiveVersion: null,
      requestedBuildNumber: 30005,
    });
    expect(res.effectiveVersion).toBe("1.0.0");
    expect(res.effectiveBuildNumber).toBe(30005);
    expect(res.source).toBe("floor");
  });

  test("Apple approved 1.2.0 bumps iOS to 1.2.1 while Play without live stays 1.2.0", () => {
    const ios = resolveEffectiveStoreVersion({
      platform: "ios",
      floorVersion: "1.2.0",
      highestLiveVersion: "1.2.0",
    });
    const android = resolveEffectiveStoreVersion({
      platform: "android",
      floorVersion: "1.2.0",
      highestLiveVersion: null,
    });
    expect(ios.effectiveVersion).toBe("1.2.1");
    expect(ios.source).toBe("store-patch");
    expect(android.effectiveVersion).toBe("1.2.0");
    expect(android.source).toBe("floor");
  });

  test("explicit human floor bump wins over store patch and commits", () => {
    const res = resolveEffectiveStoreVersion({
      platform: "ios",
      floorVersion: "2.5.0",
      highestLiveVersion: "1.2.0",
      tag: { name: "ios-v1.2.0", version: "1.2.0", platformScoped: true },
      commitBump: "minor",
    });
    expect(res.effectiveVersion).toBe("2.5.0");
    expect(res.source).toBe("floor-over-store");
  });

  test("Conventional Commits drive patch, minor, and major bumps from release tag", () => {
    const tag = { name: "ios-v1.2.0", version: "1.2.0", platformScoped: true };
    expect(
      resolveEffectiveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        highestLiveVersion: "1.2.0",
        tag,
        commitBump: null,
      }),
    ).toMatchObject({ effectiveVersion: "1.2.1", source: "store-patch" });

    expect(
      resolveEffectiveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        highestLiveVersion: "1.2.0",
        tag,
        commitBump: "patch",
      }),
    ).toMatchObject({ effectiveVersion: "1.2.1", source: "commits" });

    expect(
      resolveEffectiveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        highestLiveVersion: "1.2.0",
        tag,
        commitBump: "minor",
      }),
    ).toMatchObject({ effectiveVersion: "1.3.0", source: "commits" });

    expect(
      resolveEffectiveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        highestLiveVersion: "1.2.0",
        tag,
        commitBump: "major",
      }),
    ).toMatchObject({ effectiveVersion: "2.0.0", source: "commits" });

    // Non-live TestFlight app with a feat commit after tag starts the 1.3.0 train.
    expect(
      resolveEffectiveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        highestLiveVersion: null,
        tag,
        commitBump: "minor",
      }),
    ).toMatchObject({ effectiveVersion: "1.3.0", source: "commits" });
  });

  test("stale tag guard skips old commits when store live version bypassed tagging", () => {
    const res = resolveEffectiveStoreVersion({
      platform: "ios",
      floorVersion: "1.2.0",
      highestLiveVersion: "1.3.0",
      tag: { name: "ios-v1.2.0", version: "1.2.0", platformScoped: true },
      commitBump: "minor",
    });
    expect(res.staleTag).toBe(true);
    expect(res.commitBump).toBeNull();
    expect(res.semverFromCommits).toBeNull();
    expect(res.effectiveVersion).toBe("1.3.1");
    expect(res.source).toBe("store-patch");
  });

  test("Android bumps versionCode past highest existing Play versionCode", () => {
    const res = resolveEffectiveStoreVersion({
      platform: "android",
      floorVersion: "1.2.0",
      highestLiveVersion: "1.2.0",
      highestVersionCode: 30099,
      requestedBuildNumber: 30042,
    });
    expect(res.effectiveVersion).toBe("1.2.1");
    expect(res.effectiveBuildNumber).toBe(30100);
  });
});

describe("git release tag & commit inspection", () => {
  test("prefers platform-scoped tags over generic v* tags and computes commit bump", () => {
    const dir = makeTempRepo();
    try {
      git(dir, "tag", "v1.1.0");
      commit(dir, "feat: add tabs", "tabs");
      git(dir, "tag", "ios-v1.2.0");
      commit(dir, "chore: tweak readme", "readme");
      expect(findLatestReleaseTag(dir, "ios")).toEqual({
        name: "ios-v1.2.0",
        version: "1.2.0",
        platformScoped: true,
      });
      expect(findLatestReleaseTag(dir, "android")).toEqual({
        name: "v1.1.0",
        version: "1.1.0",
        platformScoped: false,
      });
      expect(computeVersionFromCommits(dir, "ios", "1.2.0")).toMatchObject({
        bump: null,
        version: null,
        commitsInspected: 1,
        staleTag: false,
      });

      commit(dir, "feat: voice input", "voice");
      expect(computeVersionFromCommits(dir, "ios", "1.2.0")).toMatchObject({
        bump: "minor",
        version: "1.3.0",
        commitsInspected: 2,
        staleTag: false,
      });

      // Stale tag when store live version is ahead of ios-v1.2.0
      expect(computeVersionFromCommits(dir, "ios", "1.3.0")).toMatchObject({
        bump: null,
        version: null,
        staleTag: true,
      });

      // Breaking commit triggers major bump when tag is current
      commit(dir, "feat!: replace auth flow", "auth");
      expect(computeVersionFromCommits(dir, "ios", "1.2.0")).toMatchObject({
        bump: "major",
        version: "2.0.0",
        commitsInspected: 3,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("returns null cleanly when repo has no release tags yet", () => {
    const dir = makeTempRepo();
    try {
      git(dir, "tag", "pr-proof-assets");
      commit(dir, "feat!: unrelated historical commit", "hist");
      expect(findLatestReleaseTag(dir, "ios")).toBeNull();
      expect(computeVersionFromCommits(dir, "ios", "1.2.0")).toEqual({
        tag: null,
        bump: null,
        version: null,
        commitsInspected: 0,
        staleTag: false,
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("store API helpers", () => {
  test("fetchAppleHighestLockedVersion ignores unlocked states and follows pagination", async () => {
    const { generateKeyPairSync } = await import("node:crypto");
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

    const calls: string[] = [];
    const fetchMock = (async (input: string | URL) => {
      const url = input.toString();
      calls.push(url);
      if (url.includes("/v1/apps?filter[bundleId]=")) {
        return Response.json({
          data: [{ id: "app_123", attributes: { bundleId: "dev.disposabl.mobile" } }],
        });
      }
      if (url.includes("page=2")) {
        return Response.json({
          data: [
            { attributes: { versionString: "1.2.0", appVersionState: "READY_FOR_DISTRIBUTION" } },
            { attributes: { versionString: "1.3.0", appVersionState: "IN_REVIEW" } },
            { attributes: { versionString: "1.4.0", appVersionState: "PREPARE_FOR_SUBMISSION" } },
          ],
        });
      }
      return Response.json({
        data: [
          { attributes: { versionString: "1.1.0", appStoreState: "READY_FOR_SALE" } },
          { attributes: { versionString: "1.2.5", appVersionState: "REJECTED" } },
        ],
        links: {
          next: "https://api.appstoreconnect.apple.com/v1/apps/app_123/appStoreVersions?page=2",
        },
      });
    }) as typeof fetch;

    expect(APPLE_LOCKED_VERSION_STATES.has("READY_FOR_DISTRIBUTION")).toBe(true);
    expect(APPLE_LOCKED_VERSION_STATES.has("IN_REVIEW")).toBe(false);
    expect(APPLE_LOCKED_VERSION_STATES.has("REJECTED")).toBe(false);

    const highest = await fetchAppleHighestLockedVersion(
      { issuerId: "iss", keyId: "key", privateKey: pem },
      "dev.disposabl.mobile",
      fetchMock,
    );
    expect(highest).toBe("1.2.0");
    expect(calls.length).toBe(3);
  });

  test("extractPlayVersionInfoFromData and readPlayStoreVersionInfoFromEdit parse live releases & versionCodes", async () => {
    expect(extractPlayVersionName("1.2.0 (30042)")).toBe("1.2.0");
    expect(extractPlayVersionName("internal-release")).toBeNull();

    const tracks = [
      {
        track: "production",
        releases: [
          { name: "1.2.0 (30010)", status: "completed", versionCodes: ["30010"] },
          { name: "1.4.0 (30050)", status: "draft", versionCodes: ["30050"] },
        ],
      },
      {
        track: "internal",
        releases: [
          { name: "1.3.0 (30045)", status: "completed", versionCodes: ["30045"] },
        ],
      },
    ];
    const bundles = [{ versionCode: "30060" }];

    expect(extractPlayVersionInfoFromData(tracks, bundles)).toEqual({
      highestLiveVersion: "1.2.0",
      highestVersionCode: 30060,
    });

    const api = async (_method: string, subPath: string) => {
      if (subPath.endsWith("/tracks")) return { tracks };
      if (subPath.endsWith("/bundles")) return { bundles };
      return null;
    };
    expect(await readPlayStoreVersionInfoFromEdit(api, "/edits/e1")).toEqual({
      highestLiveVersion: "1.2.0",
      highestVersionCode: 30060,
    });
  });

  test("resolveStoreVersion skips automatic versioning when store credentials are not set", async () => {
    const dir = makeTempRepo();
    try {
      git(dir, "tag", "ios-v1.2.0");
      commit(dir, "feat!: breaking change", "break");
      const ios = await resolveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        bundleId: "dev.disposabl.mobile",
        requestedBuildNumber: 30010,
        cwd: dir,
      });
      expect(ios).toMatchObject({
        effectiveVersion: "1.2.0",
        effectiveBuildNumber: 30010,
        tag: null,
        commitBump: null,
        source: "floor",
      });
      expect(ios.reason).toContain("store credentials not set");

      const android = await resolveStoreVersion({
        platform: "android",
        floorVersion: "1.2.0",
        bundleId: "com.yastai.disposabl",
        requestedBuildNumber: 30010,
        cwd: dir,
      });
      expect(android).toMatchObject({
        effectiveVersion: "1.2.0",
        effectiveBuildNumber: 30010,
        source: "floor",
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolveStoreVersion falls back cleanly on store lookup errors when not strict", async () => {
    const dir = makeTempRepo();
    try {
      const warnings: string[] = [];
      const res = await resolveStoreVersion({
        platform: "ios",
        floorVersion: "1.2.0",
        bundleId: "dev.disposabl.mobile",
        cwd: dir,
        appleCreds: { issuerId: "i", keyId: "k", privateKey: "invalid-key" },
        onWarning: (msg) => warnings.push(msg),
      });
      expect(res.effectiveVersion).toBe("1.2.0");
      expect(res.source).toBe("floor");
      expect(warnings.length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

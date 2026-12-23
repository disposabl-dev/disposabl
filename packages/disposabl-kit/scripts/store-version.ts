#!/usr/bin/env bun
/**
 * Store-aware SemVer resolution (Layer 1) + Conventional Commits SemVer (Layer 2).
 *
 * Layer 1: Queries the target store API (App Store Connect / Google Play) for the
 * highest locked/live marketing version so uploads never hit Apple 90062/90186
 * while leaving `disposabl.json` untouched (zero bot commits to `main`).
 * On Android, also computes `max(buildNumber, highestVersionCode + 1)`.
 *
 * Layer 2: Looks up the latest reachable `<platform>-v<semver>` (or `v<semver>`)
 * release tag and computes the next SemVer bump from Conventional Commits since
 * that tag (`fix:`/`perf:` -> patch, `feat:` -> minor, `feat!:`/`BREAKING CHANGE:` -> major).
 * If the store's live version has already moved ahead of the latest tag (e.g. a
 * manual release without tagging), stale commits are skipped so we never double-bump.
 */
import { spawnSync } from "node:child_process";
import { sign } from "node:crypto";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type BumpType = "major" | "minor" | "patch";
export type StorePlatform = "ios" | "android";
export type ParsedSemver = { major: number; minor: number; patch: number };
export type ReleaseTag = { name: string; version: string; platformScoped: boolean };
export type VersionSource = "floor" | "store-patch" | "commits" | "floor-over-store";

export type CommitVersionResult = {
  tag: ReleaseTag | null;
  bump: BumpType | null;
  version: string | null;
  commitsInspected: number;
  staleTag: boolean;
};

export type PlayStoreVersionInfo = {
  highestLiveVersion: string | null;
  highestVersionCode: number | null;
};

export type ResolvedStoreVersion = {
  platform: StorePlatform;
  floorVersion: string;
  highestLiveVersion: string | null;
  highestVersionCode: number | null;
  tag: ReleaseTag | null;
  commitBump: BumpType | null;
  semverFromCommits: string | null;
  effectiveVersion: string;
  effectiveBuildNumber: number | null;
  staleTag: boolean;
  source: VersionSource;
  reason: string;
};

export type AppleCredentials = {
  issuerId: string;
  keyId: string;
  privateKey: string;
};

export const APPLE_ORIGIN = "https://api.appstoreconnect.apple.com";
export const PLAY_SCOPE = "https://www.googleapis.com/auth/androidpublisher";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const PLAY_API_BASE = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications";

/**
 * App Store version states where Apple forbids reusing `CFBundleShortVersionString`
 * (rejecting uploads with ITMS-90062 / ITMS-90186). Draft/review/rejected states
 * remain unlocked so multiple TestFlight builds can share the same train.
 */
export const APPLE_LOCKED_VERSION_STATES = new Set([
  "READY_FOR_SALE",
  "READY_FOR_DISTRIBUTION",
  "PENDING_DEVELOPER_RELEASE",
  "PENDING_APPLE_RELEASE",
  "PROCESSING_FOR_APP_STORE",
  "PROCESSING_FOR_DISTRIBUTION",
  "ACCEPTED",
  "REPLACED_WITH_NEW_VERSION",
  "REMOVED_FROM_SALE",
  "DEVELOPER_REMOVED_FROM_SALE",
]);

/** Google Play production release statuses representing a live/shipped release. */
export const PLAY_LIVE_RELEASE_STATUSES = new Set(["completed", "inProgress", "halted"]);

const SEMVER_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.-]+)?$/;
const EXACT_TAG_SEMVER_RE = /^(\d+\.\d+(?:\.\d+)?)$/;

export function parseSemver(raw: string | null | undefined): ParsedSemver | null {
  if (typeof raw !== "string") return null;
  const match = SEMVER_RE.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = match[3] !== undefined ? Number(match[3]) : 0;
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return { major, minor, patch };
}

export function formatSemver(v: ParsedSemver): string {
  return `${v.major}.${v.minor}.${v.patch}`;
}

export function normalizeSemver(raw: string | null | undefined): string | null {
  const parsed = parseSemver(raw);
  return parsed ? formatSemver(parsed) : null;
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa) throw new Error(`Invalid semantic version: ${a}`);
  if (!pb) throw new Error(`Invalid semantic version: ${b}`);
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

export function bumpSemver(current: string, type: BumpType): string {
  const parsed = parseSemver(current);
  if (!parsed) throw new Error(`Invalid semantic version: ${current}`);
  let { major, minor, patch } = parsed;
  if (type === "major") {
    major += 1;
    minor = 0;
    patch = 0;
  } else if (type === "minor") {
    minor += 1;
    patch = 0;
  } else {
    patch += 1;
  }
  return `${major}.${minor}.${patch}`;
}

export function maxSemver(...versions: Array<string | null | undefined>): string {
  let best: string | null = null;
  for (const candidate of versions) {
    const normalized = normalizeSemver(candidate);
    if (!normalized) continue;
    if (!best || compareSemver(normalized, best) > 0) {
      best = normalized;
    }
  }
  return best ?? "1.0.0";
}

export function classifyCommitBump(messages: string[]): BumpType | null {
  let hasMinor = false;
  let hasPatch = false;
  for (const raw of messages) {
    const message = raw.trim();
    if (!message) continue;
    if (/^\w+(\([^)]+\))?!:/.test(message) || /^BREAKING[ -]CHANGE:/m.test(message)) {
      return "major";
    }
    if (/^feat(\([^)]+\))?:/.test(message)) {
      hasMinor = true;
    } else if (/^(fix|perf)(\([^)]+\))?:/.test(message)) {
      hasPatch = true;
    }
  }
  if (hasMinor) return "minor";
  if (hasPatch) return "patch";
  return null;
}

export function parseAppleRejectedVersion(output: string): string | null {
  const patterns = [
    /previously approved version \[([^\]]+)\]/i,
    /must be higher than previously approved version[^\d]*(\d+\.\d+(?:\.\d+)?)/i,
    /must be greater than[^\d]*(\d+\.\d+(?:\.\d+)?)/i,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(output);
    const normalized = normalizeSemver(match?.[1]);
    if (normalized) return normalized;
  }
  return null;
}

export function resolveEffectiveStoreVersion(input: {
  platform: StorePlatform;
  floorVersion: string;
  highestLiveVersion?: string | null;
  highestVersionCode?: number | null;
  requestedBuildNumber?: number | null;
  tag?: ReleaseTag | null;
  commitBump?: BumpType | null;
}): ResolvedStoreVersion {
  const floorVersion = normalizeSemver(input.floorVersion) ?? "1.0.0";
  const highestLiveVersion = normalizeSemver(input.highestLiveVersion);
  const tag = input.tag && parseSemver(input.tag.version)
    ? { ...input.tag, version: normalizeSemver(input.tag.version)! }
    : null;
  const highestVersionCode =
    typeof input.highestVersionCode === "number" &&
    Number.isInteger(input.highestVersionCode) &&
    input.highestVersionCode >= 0
      ? input.highestVersionCode
      : null;

  const staleTag = Boolean(
    tag && highestLiveVersion && compareSemver(tag.version, highestLiveVersion) < 0,
  );
  const minAfterLive = highestLiveVersion ? bumpSemver(highestLiveVersion, "patch") : null;
  const semverFromCommits =
    tag && input.commitBump && !staleTag ? bumpSemver(tag.version, input.commitBump) : null;

  const effectiveVersion = maxSemver(floorVersion, minAfterLive, semverFromCommits);

  let source: VersionSource;
  let reason: string;
  if (
    semverFromCommits &&
    effectiveVersion === semverFromCommits &&
    (!minAfterLive || compareSemver(semverFromCommits, minAfterLive) >= 0) &&
    compareSemver(semverFromCommits, floorVersion) > 0
  ) {
    source = "commits";
    reason = `${input.commitBump} bump from ${tag!.name} (${tag!.version}) -> ${effectiveVersion}`;
  } else if (
    minAfterLive &&
    effectiveVersion === minAfterLive &&
    compareSemver(minAfterLive, floorVersion) > 0
  ) {
    source = "store-patch";
    reason = staleTag
      ? `store live ${highestLiveVersion} is ahead of ${tag!.name}; patch-bumping to ${effectiveVersion}`
      : `store live ${highestLiveVersion} already consumed; patch-bumping to ${effectiveVersion}`;
  } else if (minAfterLive && compareSemver(floorVersion, minAfterLive) >= 0) {
    source = "floor-over-store";
    reason = `configured version ${floorVersion} exceeds store live ${highestLiveVersion}`;
  } else {
    source = "floor";
    reason = highestLiveVersion
      ? `using configured version ${floorVersion}`
      : `no live store version yet; using ${floorVersion}`;
  }

  let effectiveBuildNumber: number | null = null;
  if (
    typeof input.requestedBuildNumber === "number" &&
    Number.isInteger(input.requestedBuildNumber) &&
    input.requestedBuildNumber >= 0
  ) {
    effectiveBuildNumber =
      highestVersionCode !== null
        ? Math.max(input.requestedBuildNumber, highestVersionCode + 1)
        : input.requestedBuildNumber;
  }

  return {
    platform: input.platform,
    floorVersion,
    highestLiveVersion,
    highestVersionCode,
    tag,
    commitBump: staleTag ? null : input.commitBump ?? null,
    semverFromCommits,
    effectiveVersion,
    effectiveBuildNumber,
    staleTag,
    source,
    reason,
  };
}

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  const res = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return {
    ok: !res.error && res.status === 0,
    stdout: typeof res.stdout === "string" ? res.stdout : "",
  };
}

function pickHighestMatchingTag(
  tags: string[],
  prefix: string,
  platformScoped: boolean,
): ReleaseTag | null {
  let best: ReleaseTag | null = null;
  for (const raw of tags) {
    const name = raw.trim();
    if (!name.startsWith(prefix)) continue;
    const suffix = name.slice(prefix.length);
    if (!EXACT_TAG_SEMVER_RE.test(suffix)) continue;
    const version = normalizeSemver(suffix);
    if (!version) continue;
    if (!best || compareSemver(version, best.version) > 0) {
      best = { name, version, platformScoped };
    }
  }
  return best;
}

export function findLatestReleaseTag(cwd: string, platform: StorePlatform): ReleaseTag | null {
  const scopedPrefix = `${platform}-v`;
  const scopedRes = runGit(cwd, ["tag", "--merged", "HEAD", "--list", `${scopedPrefix}*`]);
  if (scopedRes.ok) {
    const scoped = pickHighestMatchingTag(scopedRes.stdout.split("\n"), scopedPrefix, true);
    if (scoped) return scoped;
  }

  const genericRes = runGit(cwd, ["tag", "--merged", "HEAD", "--list", "v*"]);
  if (genericRes.ok) {
    return pickHighestMatchingTag(genericRes.stdout.split("\n"), "v", false);
  }
  return null;
}

export function computeVersionFromCommits(
  cwd: string,
  platform: StorePlatform,
  highestLiveVersion?: string | null,
): CommitVersionResult {
  const tag = findLatestReleaseTag(cwd, platform);
  if (!tag) {
    return { tag: null, bump: null, version: null, commitsInspected: 0, staleTag: false };
  }

  const validLive = normalizeSemver(highestLiveVersion);
  if (validLive && compareSemver(tag.version, validLive) < 0) {
    return { tag, bump: null, version: null, commitsInspected: 0, staleTag: true };
  }

  const logRes = runGit(cwd, ["log", "-z", "--format=%B", `${tag.name}..HEAD`]);
  if (!logRes.ok) {
    return { tag, bump: null, version: null, commitsInspected: 0, staleTag: false };
  }
  const messages = logRes.stdout.split("\0").map((m) => m.trim()).filter(Boolean);
  const bump = classifyCommitBump(messages);
  return {
    tag,
    bump,
    version: bump ? bumpSemver(tag.version, bump) : null,
    commitsInspected: messages.length,
    staleTag: false,
  };
}

export function createAscToken(creds: AppleCredentials): string {
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const iat = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "ES256", kid: creds.keyId, typ: "JWT" })}.${b64({
    iss: creds.issuerId,
    iat,
    exp: iat + 600,
    aud: "appstoreconnect-v1",
  })}`;
  const pem = creds.privateKey.includes("\\n")
    ? creds.privateKey.replaceAll("\\n", "\n")
    : creds.privateKey;
  const sig = sign("sha256", Buffer.from(input), {
    key: pem,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `${input}.${sig}`;
}

async function ascGet(
  creds: AppleCredentials,
  pathOrUrl: string,
  fetchImpl: typeof fetch,
): Promise<any> {
  const url = new URL(pathOrUrl, APPLE_ORIGIN);
  if (url.origin !== APPLE_ORIGIN) throw new Error("Unexpected App Store Connect URL");
  const res = await fetchImpl(url, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${createAscToken(creds)}`,
      "Content-Type": "application/json",
    },
    redirect: "error",
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as {
      errors?: Array<{ code?: string; detail?: string }>;
    };
    const code = err?.errors?.[0]?.code ?? "";
    const detail = err?.errors?.[0]?.detail ?? "";
    throw new Error(`App Store Connect ${url.pathname} HTTP ${res.status} ${code} ${detail}`.trim());
  }
  return res.status === 204 ? null : res.json();
}

export async function fetchAppleHighestLockedVersion(
  creds: AppleCredentials,
  bundleId: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string | null> {
  const appsRes = await ascGet(
    creds,
    `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=10&fields[apps]=bundleId`,
    fetchImpl,
  );
  const appRecord = (appsRes?.data ?? []).find(
    (item: any) => item?.attributes?.bundleId === bundleId,
  );
  if (!appRecord?.id) return null;

  let nextPath: string | null =
    `/v1/apps/${encodeURIComponent(String(appRecord.id))}/appStoreVersions?filter[platform]=IOS&limit=50&fields[appStoreVersions]=versionString,appVersionState,appStoreState`;
  let highest: string | null = null;
  let pages = 0;

  while (nextPath && pages < 5) {
    pages += 1;
    const versionsRes = await ascGet(creds, nextPath, fetchImpl);
    for (const item of versionsRes?.data ?? []) {
      const attrs = item?.attributes ?? {};
      const state = String(attrs.appVersionState ?? attrs.appStoreState ?? "");
      if (!APPLE_LOCKED_VERSION_STATES.has(state)) continue;
      const version = normalizeSemver(attrs.versionString);
      if (!version) continue;
      if (!highest || compareSemver(version, highest) > 0) {
        highest = version;
      }
    }
    const candidateNext = versionsRes?.links?.next;
    nextPath = typeof candidateNext === "string" && candidateNext ? candidateNext : null;
  }

  return highest;
}

export async function mintPlayAccessToken(
  serviceAccountJson: string,
  fetchImpl: typeof fetch = fetch,
): Promise<string> {
  const parsed = JSON.parse(serviceAccountJson) as {
    client_email?: unknown;
    private_key?: unknown;
    token_uri?: unknown;
  };
  const clientEmail = typeof parsed.client_email === "string" ? parsed.client_email.trim() : "";
  const privateKey = typeof parsed.private_key === "string" ? parsed.private_key : "";
  if (!clientEmail || !privateKey) {
    throw new Error("GOOGLE_PLAY_SERVICE_ACCOUNT is missing client_email or private_key.");
  }
  const tokenEndpoint =
    typeof parsed.token_uri === "string" && parsed.token_uri.startsWith("https://")
      ? parsed.token_uri
      : GOOGLE_TOKEN_ENDPOINT;
  const b64 = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: clientEmail,
    scope: PLAY_SCOPE,
    aud: tokenEndpoint,
    iat: now,
    exp: now + 300,
  })}`;
  const pem = privateKey.includes("\\n") ? privateKey.replaceAll("\\n", "\n") : privateKey;
  const assertion = `${input}.${sign("sha256", Buffer.from(input), pem).toString("base64url")}`;
  const res = await fetchImpl(tokenEndpoint, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    redirect: "error",
  });
  if (!res.ok) {
    throw new Error(`Google OAuth token request failed (HTTP ${res.status}).`);
  }
  const data = (await res.json()) as { access_token?: unknown };
  if (typeof data.access_token !== "string" || !data.access_token) {
    throw new Error("Google OAuth did not return an access_token.");
  }
  return data.access_token;
}

export function extractPlayVersionName(releaseName: string | null | undefined): string | null {
  if (typeof releaseName !== "string") return null;
  const match = /(\d+\.\d+(?:\.\d+)?)/.exec(releaseName);
  return normalizeSemver(match?.[1]);
}

export function extractPlayVersionInfoFromData(
  tracks: Array<{ track?: unknown; releases?: Array<Record<string, unknown>> }> | undefined,
  bundles?: Array<{ versionCode?: unknown }>,
): PlayStoreVersionInfo {
  let highestLiveVersion: string | null = null;
  let highestVersionCode: number | null = null;

  const recordCode = (raw: unknown) => {
    const code = Number(raw);
    if (!Number.isSafeInteger(code) || code < 0) return;
    if (highestVersionCode === null || code > highestVersionCode) {
      highestVersionCode = code;
    }
  };

  for (const track of tracks ?? []) {
    const trackName = String(track?.track ?? "");
    for (const rel of track?.releases ?? []) {
      const codes = Array.isArray(rel?.versionCodes) ? rel.versionCodes : [];
      for (const code of codes) recordCode(code);
      if (trackName !== "production") continue;
      const status = String(rel?.status ?? "");
      if (!PLAY_LIVE_RELEASE_STATUSES.has(status)) continue;
      const version = extractPlayVersionName(
        typeof rel?.name === "string" ? rel.name : undefined,
      );
      if (version && (!highestLiveVersion || compareSemver(version, highestLiveVersion) > 0)) {
        highestLiveVersion = version;
      }
    }
  }

  for (const bundle of bundles ?? []) {
    recordCode(bundle?.versionCode);
  }

  return { highestLiveVersion, highestVersionCode };
}

export async function readPlayStoreVersionInfoFromEdit(
  api: (method: string, subPath: string, opts?: Record<string, unknown>) => Promise<any>,
  editPath: string,
): Promise<PlayStoreVersionInfo> {
  const [tracksRes, bundlesRes] = await Promise.all([
    api("GET", `${editPath}/tracks`),
    api("GET", `${editPath}/bundles`).catch(() => null),
  ]);
  return extractPlayVersionInfoFromData(tracksRes?.tracks, bundlesRes?.bundles);
}

export async function fetchPlayStoreVersionInfo(
  serviceAccountJson: string,
  packageName: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PlayStoreVersionInfo> {
  const accessToken = await mintPlayAccessToken(serviceAccountJson, fetchImpl);
  const pkg = encodeURIComponent(packageName);
  const api = async (method: string, subPath: string, body?: unknown): Promise<any> => {
    const res = await fetchImpl(`${PLAY_API_BASE}/${pkg}${subPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${accessToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      redirect: "error",
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => null)) as {
        error?: { message?: string };
      } | null;
      const detail = payload?.error?.message ?? "";
      throw new Error(`Google Play ${method} ${subPath}: HTTP ${res.status} ${detail}`.trim());
    }
    return res.status === 204 ? null : res.json().catch(() => null);
  };

  const edit = await api("POST", "/edits", {});
  if (typeof edit?.id !== "string" || !edit.id) {
    throw new Error("Google Play did not return an edit ID.");
  }
  const editPath = `/edits/${encodeURIComponent(edit.id)}`;
  try {
    return await readPlayStoreVersionInfoFromEdit(api, editPath);
  } finally {
    await api("DELETE", editPath).catch(() => {});
  }
}

export async function resolveStoreVersion(opts: {
  platform: StorePlatform;
  floorVersion: string;
  bundleId?: string;
  requestedBuildNumber?: number | null;
  cwd?: string;
  appleCreds?: AppleCredentials | null;
  playServiceAccountJson?: string | null;
  playVersionInfo?: PlayStoreVersionInfo | null;
  highestLiveVersion?: string | null;
  strict?: boolean;
  fetchImpl?: typeof fetch;
  onWarning?: (message: string) => void;
}): Promise<ResolvedStoreVersion> {
  const cwd = opts.cwd ?? process.cwd();
  const warn = opts.onWarning ?? ((msg: string) => console.error(`::warning::${msg}`));

  const hasStoreIntegration =
    opts.platform === "ios"
      ? Boolean(opts.appleCreds || opts.highestLiveVersion)
      : Boolean(opts.playServiceAccountJson || opts.playVersionInfo || opts.highestLiveVersion);

  if (!hasStoreIntegration) {
    const floorVersion = normalizeSemver(opts.floorVersion) ?? "1.0.0";
    const effectiveBuildNumber =
      typeof opts.requestedBuildNumber === "number" &&
      Number.isInteger(opts.requestedBuildNumber) &&
      opts.requestedBuildNumber >= 0
        ? opts.requestedBuildNumber
        : null;
    return {
      platform: opts.platform,
      floorVersion,
      highestLiveVersion: null,
      highestVersionCode: null,
      tag: null,
      commitBump: null,
      semverFromCommits: null,
      effectiveVersion: floorVersion,
      effectiveBuildNumber,
      staleTag: false,
      source: "floor",
      reason: "store credentials not set; skipping automatic versioning",
    };
  }

  let highestLiveVersion: string | null = opts.highestLiveVersion ?? null;
  let highestVersionCode: number | null = opts.playVersionInfo?.highestVersionCode ?? null;
  if (opts.playVersionInfo && highestLiveVersion === null) {
    highestLiveVersion = opts.playVersionInfo.highestLiveVersion;
  }

  if (opts.platform === "ios" && highestLiveVersion === null && opts.appleCreds && opts.bundleId) {
    try {
      highestLiveVersion = await fetchAppleHighestLockedVersion(
        opts.appleCreds,
        opts.bundleId,
        opts.fetchImpl,
      );
    } catch (error) {
      if (opts.strict) throw error;
      warn(
        `Could not query App Store Connect versions for ${opts.bundleId}; falling back to local floor/commits (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  } else if (
    opts.platform === "android" &&
    !opts.playVersionInfo &&
    highestLiveVersion === null &&
    opts.playServiceAccountJson &&
    opts.bundleId
  ) {
    try {
      const info = await fetchPlayStoreVersionInfo(
        opts.playServiceAccountJson,
        opts.bundleId,
        opts.fetchImpl,
      );
      highestLiveVersion = info.highestLiveVersion;
      highestVersionCode = info.highestVersionCode;
    } catch (error) {
      if (opts.strict) throw error;
      warn(
        `Could not query Google Play versions for ${opts.bundleId}; falling back to local floor/commits (${error instanceof Error ? error.message : String(error)}).`,
      );
    }
  }

  const commitInfo = computeVersionFromCommits(cwd, opts.platform, highestLiveVersion);
  if (commitInfo.staleTag && commitInfo.tag) {
    warn(
      `Store live version ${highestLiveVersion} is ahead of latest git tag ${commitInfo.tag.name}; skipping stale Conventional Commits. Tag releases with \`disposabl publish submit\` or \`git tag ${opts.platform}-v${highestLiveVersion}\`.`,
    );
  }

  return resolveEffectiveStoreVersion({
    platform: opts.platform,
    floorVersion: opts.floorVersion,
    highestLiveVersion,
    highestVersionCode,
    requestedBuildNumber: opts.requestedBuildNumber,
    tag: commitInfo.tag,
    commitBump: commitInfo.bump,
  });
}

function findProjectFile(startDir: string): string | null {
  let dir = resolve(startDir);
  for (let i = 0; i < 4; i++) {
    const candidate = join(dir, "disposabl.json");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function parseCliArgs(argv: string[]): Map<string, string | boolean> {
  const out = new Map<string, string | boolean>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg?.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq !== -1) {
      out.set(arg.slice(0, eq), arg.slice(eq + 1));
    } else if (arg === "--json" || arg === "--strict") {
      out.set(arg, true);
    } else if (argv[i + 1] !== undefined && !argv[i + 1]!.startsWith("--")) {
      out.set(arg, argv[++i]!);
    } else {
      out.set(arg, true);
    }
  }
  return out;
}

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const rawPlatform = String(args.get("--platform") ?? "").trim().toLowerCase();
  if (rawPlatform !== "ios" && rawPlatform !== "android") {
    throw new Error("Usage: store-version.ts --platform <ios|android> [--floor x.y.z] [--build-number n] [--project path] [--bundle-id id] [--github-output path] [--json] [--strict]");
  }
  const platform: StorePlatform = rawPlatform;
  const cwd = typeof args.get("--cwd") === "string" ? resolve(String(args.get("--cwd"))) : process.cwd();
  const projectPath =
    typeof args.get("--project") === "string"
      ? resolve(cwd, String(args.get("--project")))
      : findProjectFile(cwd);
  const project = projectPath && existsSync(projectPath)
    ? (JSON.parse(readFileSync(projectPath, "utf8")) as {
        id?: string;
        androidId?: string;
        version?: string;
      })
    : {};

  const floorVersion =
    (typeof args.get("--floor") === "string" ? String(args.get("--floor")) : undefined) ||
    project.version ||
    "1.0.0";
  const bundleId =
    (typeof args.get("--bundle-id") === "string" ? String(args.get("--bundle-id")) : undefined) ||
    (platform === "android" ? project.androidId || project.id : project.id);

  const rawBuild = args.get("--build-number");
  const requestedBuildNumber =
    typeof rawBuild === "string" && rawBuild.trim() !== ""
      ? Number(rawBuild)
      : process.env.GITHUB_RUN_NUMBER
        ? 30000 + Number(process.env.GITHUB_RUN_NUMBER)
        : null;

  const issuerId = process.env.APP_STORE_CONNECT_ISSUER_ID?.trim();
  const keyId = process.env.APP_STORE_CONNECT_KEY_ID?.trim();
  const privateKey = process.env.APP_STORE_CONNECT_PRIVATE_KEY?.trim();
  const appleCreds = issuerId && keyId && privateKey ? { issuerId, keyId, privateKey } : null;
  const playServiceAccountJson = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT?.trim() || null;

  const resolved = await resolveStoreVersion({
    platform,
    floorVersion,
    bundleId,
    requestedBuildNumber:
      typeof requestedBuildNumber === "number" && Number.isInteger(requestedBuildNumber)
        ? requestedBuildNumber
        : null,
    cwd,
    appleCreds,
    playServiceAccountJson,
    strict: args.get("--strict") === true,
  });

  const ghOutput =
    typeof args.get("--github-output") === "string"
      ? String(args.get("--github-output"))
      : process.env.GITHUB_OUTPUT;
  if (ghOutput) {
    const lines = [
      `version=${resolved.effectiveVersion}`,
      `version_source=${resolved.source}`,
      ...(resolved.highestLiveVersion ? [`live_version=${resolved.highestLiveVersion}`] : []),
      ...(resolved.effectiveBuildNumber !== null
        ? [`build_number=${resolved.effectiveBuildNumber}`]
        : []),
    ];
    appendFileSync(ghOutput, `${lines.join("\n")}\n`);
  }

  if (args.get("--json") === true) {
    console.log(JSON.stringify(resolved));
  } else {
    const buildLabel =
      resolved.effectiveBuildNumber !== null ? ` (${resolved.effectiveBuildNumber})` : "";
    console.log(
      `Resolved ${platform} version ${resolved.effectiveVersion}${buildLabel} [${resolved.source}]: ${resolved.reason}`,
    );
  }
}

if (import.meta.main) {
  await runCli();
}

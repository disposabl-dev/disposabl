import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type NativePlatform = "android" | "ios" | "macos";
export type MobilePlatform = "android" | "ios";
export type PlatformStrategy = "skip" | "ota-only" | "native-and-ota" | "native-only";

export type ProjectConfig = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  version?: string;
  scheme: string;
  icon?: string;
  iconBackgroundColor?: string;
  features?: string[];
  platforms?: string[];
  updates?: { runtimeVersion?: string; retire?: string[] };
};

export type PlatformDecision = {
  platform: NativePlatform;
  strategy: PlatformStrategy;
  reason: string;
  baseCommit?: string;
  nativeBaseCommit?: string;
};

export type ReleasePlan = {
  native: NativePlatform[];
  nativeRequired: NativePlatform[];
  nativeFallback: NativePlatform[];
  mobile: MobilePlatform[];
  otaPlatforms: MobilePlatform[];
  /** @deprecated Kept for backwards compatibility with older workflows; equals `otaPlatforms`. */
  otaFirst: MobilePlatform[];
  /** @deprecated Always empty — OTA runs in parallel with native instead of blocking behind it. */
  otaPostNative: MobilePlatform[];
  skipped: NativePlatform[];
  runtime?: string;
  decisions: PlatformDecision[];
};

export type PlanReleaseOptions = {
  cwd?: string;
  project?: ProjectConfig;
  siteUrl?: string;
  publicKey?: string;
  signAndroid?: boolean;
  forceNative?: boolean;
  headRef?: string;
  fetchImpl?: typeof fetch;
};

export const NATIVE_BASELINE_REF_PREFIX = "refs/notes/disposabl-native-baseline-";

const NATIVE_PLATFORMS: readonly NativePlatform[] = ["android", "ios", "macos"];
const RUNTIME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const PLATFORM_FILE_RE = /\.(ios|android|macos|web)\.(?:[cm]?[jt]sx?|css|json)$/i;
const ANDROID_NATIVE_EXT_RE = /\.(?:kt|d\.kt\.ts|java|aidl|gradle(?:\.kts)?|pro)$/i;
const APPLE_NATIVE_EXT_RE = /\.(?:swift|d\.swift\.ts|mm?|h|pch|storyboard|xib|xcassets|entitlements|plist)$/i;

function sha256Base64Url(bytes: Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(bytes).digest("base64url");
}

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const result = Bun.spawnSync(["git", ...args], {
      cwd,
      stdout: "pipe",
      stderr: "pipe",
    });
    return { ok: result.exitCode === 0, stdout: result.stdout.toString() };
  } catch {
    return { ok: false, stdout: "" };
  }
}

function workflowOneVersion(text: string): { ok: true; version: string | null } | { ok: false } {
  try {
    const parsed = Bun.YAML.parse(text) as { env?: Record<string, unknown> } | null;
    const raw = parsed?.env?.ONE_VERSION;
    return { ok: true, version: typeof raw === "string" || typeof raw === "number" ? String(raw).trim() : null };
  } catch {
    return { ok: false };
  }
}

function packageOneVersion(text: string): { ok: true; version: string | null } | { ok: false } {
  try {
    const parsed = JSON.parse(text) as {
      devDependencies?: Record<string, unknown>;
      dependencies?: Record<string, unknown>;
    };
    const spec = parsed?.devDependencies?.one ?? parsed?.dependencies?.one;
    return { ok: true, version: typeof spec === "string" ? spec.trim() : null };
  } catch {
    return { ok: false };
  }
}

function packageDepsFingerprint(text: string): string | null {
  try {
    const parsed = JSON.parse(text) as {
      dependencies?: Record<string, unknown>;
      peerDependencies?: Record<string, unknown>;
    };
    return JSON.stringify({
      dependencies: parsed?.dependencies ?? null,
      peerDependencies: parsed?.peerDependencies ?? null,
    });
  } catch {
    return null;
  }
}

function formatTriggerList(triggers: string[]): string {
  if (triggers.length <= 5) return triggers.join(", ");
  return `${triggers.slice(0, 5).join(", ")} (+${triggers.length - 5} more)`;
}

function getFilePlatformScope(file: string): "ios" | "android" | "macos" | "web" | "shared" {
  const match = PLATFORM_FILE_RE.exec(file);
  if (match) return match[1].toLowerCase() as "ios" | "android" | "macos" | "web";
  if (file === "apps/app/routes/_desktop.ts" || file === "apps/app/routes/_commands.ts") {
    return "macos";
  }
  if (
    file.startsWith("apps/app/public/docs/") ||
    file.startsWith("apps/app/public/blog/") ||
    file.startsWith("apps/app/public/changelog") ||
    file.startsWith("apps/app/public/openapi") ||
    file.startsWith("apps/app/public/llms") ||
    file === "apps/app/public/robots.txt" ||
    file.startsWith("apps/app/public/sitemap")
  ) {
    return "web";
  }
  return "shared";
}

function swiftPackageTargetPlatforms(
  file: string,
  readFile?: (path: string) => string | null,
): Array<"ios" | "macos"> | null {
  if (!readFile) return null;
  const parts = file.split("/");
  if (parts.length < 5 || parts[0] !== "apps" || parts[1] !== "app" || parts[2] !== "native") return null;
  const pkgPath = `apps/app/native/${parts[3]}/Package.swift`;
  const text = readFile(pkgPath);
  if (!text) return null;
  const hasMac = /\.macOS\s*\(/i.test(text);
  const hasIos = /\.iOS\s*\(/i.test(text);
  if (hasMac && !hasIos) return ["macos"];
  if (hasIos && !hasMac) return ["ios"];
  if (hasMac && hasIos) return ["ios", "macos"];
  return null;
}

function nativeSourcePlatforms(
  file: string,
  readFile?: (path: string) => string | null,
): NativePlatform[] {
  if (file.startsWith("apps/app/native/ios/")) return ["ios"];
  if (file.startsWith("apps/app/native/android/")) return ["android"];
  if (file.startsWith("apps/app/native/macos/")) return ["macos"];

  const name = file.split("/").pop() ?? file;
  if (ANDROID_NATIVE_EXT_RE.test(name) || name === "AndroidManifest.xml") {
    return ["android"];
  }

  const swiftTargets = swiftPackageTargetPlatforms(file, readFile);
  if (swiftTargets) return swiftTargets;

  if (APPLE_NATIVE_EXT_RE.test(name) || name === "Package.swift") {
    return ["ios", "macos"];
  }

  // Unknown native file at apps/app/native/ root: fail closed to all native platforms.
  return ["android", "ios", "macos"];
}

export function detectNativeChanges(options: {
  platform: NativePlatform;
  changedFiles: string[];
  baseManifestText?: string | null;
  headProject: ProjectConfig;
  basePackageText?: string | null;
  headPackageText?: string | null;
  baseWorkflowText?: string | null;
  headWorkflowText?: string | null;
  readFile?: (path: string) => string | null;
}): string[] {
  const {
    platform,
    changedFiles,
    baseManifestText,
    headProject,
    basePackageText,
    headPackageText,
    baseWorkflowText,
    headWorkflowText,
    readFile,
  } = options;
  const triggers: string[] = [];
  const add = (item: string) => {
    if (!triggers.includes(item)) triggers.push(item);
  };

  for (const file of changedFiles) {
    if (file.startsWith("apps/app/native/")) {
      if (nativeSourcePlatforms(file, readFile).includes(platform)) add(file);
      continue;
    }

    if (file.startsWith("packages/disposabl-kit/macos/")) {
      if (platform === "macos") add(file);
      continue;
    }

    if (
      file === "apps/app/public/app-icon.png" ||
      file === "apps/app/public/app-icon.svg" ||
      file === "apps/app/one.config.ts" ||
      file === "packages/disposabl-kit/one.ts"
    ) {
      add(file);
      continue;
    }

    if (file === "disposabl.json") {
      if (!baseManifestText) {
        add("disposabl.json");
        continue;
      }
      try {
        const base = JSON.parse(baseManifestText) as ProjectConfig;
        const basePlatformId =
          platform === "android"
            ? (base.androidId ?? base.id)
            : platform === "macos"
              ? (base.macosId ?? base.id)
              : base.id;
        const headPlatformId =
          platform === "android"
            ? (headProject.androidId ?? headProject.id)
            : platform === "macos"
              ? (headProject.macosId ?? headProject.id)
              : headProject.id;
        if (basePlatformId !== headPlatformId) {
          const field = platform === "android" ? "androidId" : platform === "macos" ? "macosId" : "id";
          add(`disposabl.json (${field})`);
        }
        if (base.name !== headProject.name) add("disposabl.json (name)");
        if (base.scheme !== headProject.scheme) add("disposabl.json (scheme)");
        if ((base.version ?? null) !== (headProject.version ?? null)) add("disposabl.json (version)");
        if ((base.icon ?? null) !== (headProject.icon ?? null)) add("disposabl.json (icon)");
        if ((base.iconBackgroundColor ?? null) !== (headProject.iconBackgroundColor ?? null)) {
          add("disposabl.json (iconBackgroundColor)");
        }
        if (platform !== "macos") {
          const basePayments = Array.isArray(base.features) && base.features.includes("payments");
          const headPayments = Array.isArray(headProject.features) && headProject.features.includes("payments");
          if (basePayments !== headPayments) add("disposabl.json (features.payments)");
          if ((base.updates?.runtimeVersion ?? null) !== (headProject.updates?.runtimeVersion ?? null)) {
            add("disposabl.json (updates.runtimeVersion)");
          }
        }
        if (!Array.isArray(base.platforms) || !base.platforms.includes(platform)) {
          add(`disposabl.json (added ${platform})`);
        }
      } catch {
        add("disposabl.json");
      }
      continue;
    }

    if (file === "package.json") {
      if (!basePackageText || !headPackageText) {
        add("package.json (one)");
        continue;
      }
      const baseOne = packageOneVersion(basePackageText);
      const headOne = packageOneVersion(headPackageText);
      if (!baseOne.ok || !headOne.ok || baseOne.version !== headOne.version) {
        add("package.json (one)");
      }
      continue;
    }

    // Only One CLI version bumps in pipeline.yml affect native binaries; runner, cache,
    // upload, and pr-gate optimizations never require rebuilding native binaries.
    if (file === ".github/workflows/pipeline.yml" && baseWorkflowText && headWorkflowText) {
      const baseVer = workflowOneVersion(baseWorkflowText);
      const headVer = workflowOneVersion(headWorkflowText);
      if (baseVer.ok && headVer.ok && baseVer.version && headVer.version && baseVer.version !== headVer.version) {
        add(".github/workflows/pipeline.yml (ONE_VERSION)");
      }
    }
  }

  return triggers;
}

/**
 * Determine whether any changed files affect the JS/UI bundle for a specific client platform.
 * Pure backend (`packages/backend/**`, `packages/disposabl-kit/server/**`), docs, skills,
 * CLI, scripts, tests, CI workflows, and web-only (`*.web.*`) edits return an empty list so
 * mobile OTAs and macOS/mobile native builds are skipped completely.
 */
export function detectFrontendChanges(options: {
  platform: NativePlatform;
  changedFiles: string[];
  baseAppPackageText?: string | null;
  headAppPackageText?: string | null;
  baseManifestText?: string | null;
  headProject: ProjectConfig;
}): string[] {
  const { platform, changedFiles, baseAppPackageText, headAppPackageText, baseManifestText, headProject } = options;
  const triggers: string[] = [];
  const add = (item: string) => {
    if (!triggers.includes(item)) triggers.push(item);
  };

  for (const file of changedFiles) {
    // Explicitly skip backend, server kit, tests, scripts, docs, skills, CLI, and CI files.
    if (
      file.startsWith("packages/backend/") ||
      file.startsWith("packages/disposabl-kit/server/") ||
      file.startsWith("packages/disposabl-kit/scripts/") ||
      file.startsWith("packages/disposabl-kit/tests/") ||
      file.startsWith("packages/disposabl-kit/docs/") ||
      file.startsWith("packages/disposabl-kit/macos/") ||
      file.startsWith("packages/cli/") ||
      file.startsWith("packages/create-disposabl-app/") ||
      file.startsWith(".agents/") ||
      file.startsWith(".github/") ||
      file.startsWith("docs/") ||
      file.startsWith("blog/") ||
      file.startsWith("scripts/") ||
      file.startsWith("apps/app/tests/") ||
      file.startsWith("apps/app/native/") ||
      /\.(?:test|spec)\.[cm]?[jt]sx?$/i.test(file) ||
      /\.md$/i.test(file)
    ) {
      continue;
    }

    if (file === "apps/app/package.json") {
      if (!baseAppPackageText || !headAppPackageText) {
        add(file);
      } else {
        const baseFp = packageDepsFingerprint(baseAppPackageText);
        const headFp = packageDepsFingerprint(headAppPackageText);
        if (!baseFp || !headFp || baseFp !== headFp) add("apps/app/package.json (dependencies)");
      }
      continue;
    }

    if (file.startsWith("apps/app/")) {
      const scope = getFilePlatformScope(file);
      if (scope === "shared" || scope === platform) add(file);
      continue;
    }

    if (file.startsWith("packages/disposabl-kit/client/")) {
      const scope = getFilePlatformScope(file);
      if (scope === "shared" || scope === platform) add(file);
      continue;
    }

    if (
      file === "packages/disposabl-kit/features.ts" ||
      file === "packages/disposabl-kit/payments.ts" ||
      file === "packages/disposabl-kit/routes.ts" ||
      file === "packages/disposabl-kit/one.ts"
    ) {
      add(file);
      continue;
    }

    if (file === "disposabl.json") {
      if (!baseManifestText) {
        add("disposabl.json");
      } else {
        try {
          const base = JSON.parse(baseManifestText) as ProjectConfig;
          const baseFeatures = JSON.stringify(base.features ?? []);
          const headFeatures = JSON.stringify(headProject.features ?? []);
          if (
            base.name !== headProject.name ||
            base.scheme !== headProject.scheme ||
            baseFeatures !== headFeatures ||
            (base.version ?? null) !== (headProject.version ?? null)
          ) {
            add("disposabl.json");
          }
        } catch {
          add("disposabl.json");
        }
      }
    }
  }

  return triggers;
}

async function fetchWithRetry(fetchImpl: typeof fetch, url: string): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000) });
      if (response.status >= 500 && attempt === 0) continue;
      return response;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function probeLiveManifest(options: {
  platform: MobilePlatform;
  runtime: string;
  projectId: string;
  siteUrl: string;
  publicKey: string;
  fetchImpl: typeof fetch;
}): Promise<{ ok: true; baseCommit: string } | { ok: false; reason: string }> {
  const { platform, runtime, projectId, siteUrl, publicKey, fetchImpl } = options;
  const base = `${siteUrl.replace(/\/$/, "")}/ota/${platform}/${runtime}`;
  const manifestUrl = `${base}/manifest.json`;

  let manifestRes: Response;
  try {
    manifestRes = await fetchWithRetry(fetchImpl, manifestUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `Could not probe live OTA manifest (${message})` };
  }

  if (manifestRes.status === 404) {
    return {
      ok: false,
      reason: `No live OTA manifest for ${platform}/${runtime} (first deploy, new platform, or runtimeVersion bump)`,
    };
  }
  if (!manifestRes.ok) {
    return {
      ok: false,
      reason: `Live OTA manifest probe returned HTTP ${manifestRes.status} for ${platform}/${runtime}`,
    };
  }

  const manifestBytes = new Uint8Array(await manifestRes.arrayBuffer());
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(Buffer.from(manifestBytes).toString("utf8")) as Record<string, unknown>;
  } catch {
    return { ok: false, reason: `Live OTA manifest for ${platform}/${runtime} is not valid JSON` };
  }

  const appId = platform === "android" ? manifest.applicationId : manifest.bundleIdentifier;
  if (
    manifest.runtimeVersion !== runtime ||
    manifest.format !== `one-${platform}-source-v1` ||
    appId !== projectId
  ) {
    return {
      ok: false,
      reason: `Live OTA manifest for ${platform}/${runtime} does not match current app ID or runtime`,
    };
  }

  const sigUrl = `${base}/assets/${sha256Base64Url(manifestBytes)}.sig`;
  let sigRes: Response;
  try {
    sigRes = await fetchWithRetry(fetchImpl, sigUrl);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: `Could not fetch live OTA signature (${message})` };
  }
  if (!sigRes.ok) {
    return {
      ok: false,
      reason: `Missing detached signature for live ${platform}/${runtime} manifest (HTTP ${sigRes.status})`,
    };
  }

  const signatureBytes = new Uint8Array(await sigRes.arrayBuffer());
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      Buffer.from(publicKey, "base64"),
      "Ed25519",
      false,
      ["verify"],
    );
    const verified = await crypto.subtle.verify("Ed25519", key, signatureBytes, manifestBytes);
    if (!verified) {
      return {
        ok: false,
        reason: `OTA signing key changed vs deployed ${platform}/${runtime} manifest`,
      };
    }
  } catch {
    return {
      ok: false,
      reason: `Could not verify live ${platform}/${runtime} manifest signature with current OTA key`,
    };
  }

  const metadata = manifest.metadata as { gitCommit?: unknown } | undefined;
  const baseCommit = typeof metadata?.gitCommit === "string" ? metadata.gitCommit : "";
  if (!SHA_PATTERN.test(baseCommit)) {
    return {
      ok: false,
      reason: `Live ${platform}/${runtime} manifest has no valid gitCommit metadata`,
    };
  }

  return { ok: true, baseCommit };
}

async function probeMacosBaseline(options: {
  siteUrl?: string;
  fetchImpl: typeof fetch;
}): Promise<string | null> {
  if (!options.siteUrl) return null;
  const url = `${options.siteUrl.replace(/\/$/, "")}/updates/macos/release-meta.json`;
  try {
    const res = await fetchWithRetry(options.fetchImpl, url);
    if (!res.ok) return null;
    const data = (await res.json()) as { gitCommit?: unknown } | null;
    return typeof data?.gitCommit === "string" && SHA_PATTERN.test(data.gitCommit) ? data.gitCommit : null;
  } catch {
    return null;
  }
}

function getGitNativeBaseline(cwd: string, platform: NativePlatform): string | null {
  const ref = `${NATIVE_BASELINE_REF_PREFIX}${platform}`;
  const res = runGit(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
  const sha = res.stdout.trim();
  return res.ok && SHA_PATTERN.test(sha) ? sha : null;
}

export async function planRelease(options: PlanReleaseOptions = {}): Promise<ReleasePlan> {
  const cwd = options.cwd ?? process.cwd();
  const project =
    options.project ?? (JSON.parse(readFileSync(join(cwd, "disposabl.json"), "utf8")) as ProjectConfig);
  const fetchImpl = options.fetchImpl ?? fetch;
  const headRef = options.headRef ?? "HEAD";
  const platforms = Array.isArray(project.platforms) ? project.platforms : [];
  const native = NATIVE_PLATFORMS.filter((platform) => platforms.includes(platform));

  const runtimeRaw = project.updates?.runtimeVersion;
  const runtime =
    typeof runtimeRaw === "string" && RUNTIME_PATTERN.test(runtimeRaw) ? runtimeRaw : undefined;

  const decisions: PlatformDecision[] = [];
  const nativeRequired: NativePlatform[] = [];
  const nativeFallback: NativePlatform[] = [];
  const mobile: MobilePlatform[] = [];
  const otaPlatforms: MobilePlatform[] = [];
  const skipped: NativePlatform[] = [];

  const packagePath = join(cwd, "package.json");
  const headPackageText = existsSync(packagePath) ? readFileSync(packagePath, "utf8") : null;
  const appPackagePath = join(cwd, "apps/app/package.json");
  const headAppPackageText = existsSync(appPackagePath) ? readFileSync(appPackagePath, "utf8") : null;
  const workflowPath = join(cwd, ".github/workflows/pipeline.yml");
  const headWorkflowText = existsSync(workflowPath) ? readFileSync(workflowPath, "utf8") : null;
  const diffCache = new Map<string, { ok: boolean; files: string[] }>();
  const fileCache = new Map<string, string | null>();

  const getChangedFiles = (baseCommit: string) => {
    const cached = diffCache.get(baseCommit);
    if (cached) return cached;
    const exists = runGit(cwd, ["cat-file", "-e", `${baseCommit}^{commit}`]);
    if (!exists.ok) {
      const result = { ok: false, files: [] as string[] };
      diffCache.set(baseCommit, result);
      return result;
    }
    const diff = runGit(cwd, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-only",
      "--no-renames",
      baseCommit,
      headRef,
    ]);
    const files = diff.ok
      ? diff.stdout
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
      : [];
    const result = { ok: diff.ok, files };
    diffCache.set(baseCommit, result);
    return result;
  };

  const getFileAtCommit = (commit: string, filePath: string): string | null => {
    const key = `${commit}:${filePath}`;
    if (fileCache.has(key)) return fileCache.get(key) ?? null;
    const shown = runGit(cwd, ["show", `${commit}:${filePath}`]);
    const value = shown.ok ? shown.stdout : null;
    fileCache.set(key, value);
    return value;
  };

  const readHeadFile = (filePath: string): string | null => {
    const key = `HEAD:${filePath}`;
    if (fileCache.has(key)) return fileCache.get(key) ?? null;
    const full = join(cwd, filePath);
    const value = existsSync(full) ? readFileSync(full, "utf8") : getFileAtCommit(headRef, filePath);
    fileCache.set(key, value);
    return value;
  };

  for (const platform of native) {
    const gitNativeBase = getGitNativeBaseline(cwd, platform);

    if (platform === "macos") {
      if (options.forceNative) {
        nativeRequired.push(platform);
        decisions.push({
          platform,
          strategy: "native-only",
          reason: "Native build forced via workflow_dispatch",
        });
        continue;
      }

      const macosBase = gitNativeBase ?? (await probeMacosBaseline({ siteUrl: options.siteUrl, fetchImpl }));
      if (!macosBase) {
        nativeRequired.push(platform);
        decisions.push({
          platform,
          strategy: "native-only",
          reason: "No macOS release baseline yet (first build or baseline missing)",
        });
        continue;
      }

      const shortSha = macosBase.slice(0, 7);
      const diff = getChangedFiles(macosBase);
      if (!diff.ok) {
        nativeRequired.push(platform);
        decisions.push({
          platform,
          strategy: "native-only",
          reason: `macOS baseline commit ${shortSha} not found in git history`,
          nativeBaseCommit: macosBase,
        });
        continue;
      }

      const nativeTriggers = detectNativeChanges({
        platform: "macos",
        changedFiles: diff.files,
        baseManifestText: diff.files.includes("disposabl.json") ? getFileAtCommit(macosBase, "disposabl.json") : null,
        headProject: project,
        basePackageText: diff.files.includes("package.json") ? getFileAtCommit(macosBase, "package.json") : null,
        headPackageText,
        baseWorkflowText: diff.files.includes(".github/workflows/pipeline.yml")
          ? getFileAtCommit(macosBase, ".github/workflows/pipeline.yml")
          : null,
        headWorkflowText,
        readFile: readHeadFile,
      });
      const uiTriggers = detectFrontendChanges({
        platform: "macos",
        changedFiles: diff.files,
        baseAppPackageText: diff.files.includes("apps/app/package.json")
          ? getFileAtCommit(macosBase, "apps/app/package.json")
          : null,
        headAppPackageText,
        baseManifestText: diff.files.includes("disposabl.json") ? getFileAtCommit(macosBase, "disposabl.json") : null,
        headProject: project,
      });
      const allTriggers = [...new Set([...nativeTriggers, ...uiTriggers])];
      if (allTriggers.length === 0) {
        skipped.push(platform);
        decisions.push({
          platform,
          strategy: "skip",
          reason: `No macOS or frontend changes since ${shortSha} (backend/docs/web-only change)`,
          baseCommit: macosBase,
          nativeBaseCommit: macosBase,
        });
        continue;
      }

      nativeRequired.push(platform);
      decisions.push({
        platform,
        strategy: "native-only",
        reason: `macOS app changes since ${shortSha}: ${formatTriggerList(allTriggers)}`,
        baseCommit: macosBase,
        nativeBaseCommit: macosBase,
      });
      continue;
    }

    // Mobile platforms (android / ios)
    const otaSupported =
      Boolean(runtime) &&
      Boolean(options.publicKey) &&
      !(platform === "android" && !options.signAndroid);

    if (!otaSupported) {
      if (!options.forceNative && gitNativeBase) {
        const diff = getChangedFiles(gitNativeBase);
        if (diff.ok) {
          const nativeTriggers = detectNativeChanges({
            platform,
            changedFiles: diff.files,
            baseManifestText: diff.files.includes("disposabl.json")
              ? getFileAtCommit(gitNativeBase, "disposabl.json")
              : null,
            headProject: project,
            basePackageText: diff.files.includes("package.json")
              ? getFileAtCommit(gitNativeBase, "package.json")
              : null,
            headPackageText,
            baseWorkflowText: diff.files.includes(".github/workflows/pipeline.yml")
              ? getFileAtCommit(gitNativeBase, ".github/workflows/pipeline.yml")
              : null,
            headWorkflowText,
            readFile: readHeadFile,
          });
          const uiTriggers = detectFrontendChanges({
            platform,
            changedFiles: diff.files,
            baseAppPackageText: diff.files.includes("apps/app/package.json")
              ? getFileAtCommit(gitNativeBase, "apps/app/package.json")
              : null,
            headAppPackageText,
            baseManifestText: diff.files.includes("disposabl.json")
              ? getFileAtCommit(gitNativeBase, "disposabl.json")
              : null,
            headProject: project,
          });
          if (nativeTriggers.length === 0 && uiTriggers.length === 0) {
            skipped.push(platform);
            decisions.push({
              platform,
              strategy: "skip",
              reason: `No ${platform} native or frontend changes since ${gitNativeBase.slice(0, 7)}`,
              baseCommit: gitNativeBase,
              nativeBaseCommit: gitNativeBase,
            });
            continue;
          }
        }
      }

      nativeRequired.push(platform);
      const reason = !runtime
        ? "OTA disabled (updates omitted from disposabl.json)"
        : platform === "android" && !options.signAndroid
          ? "Android release signing not configured (debug APKs cannot receive OTA)"
          : "OTA_SIGNING_KEY_PEM not configured";
      decisions.push({ platform, strategy: "native-only", reason });
      continue;
    }

    mobile.push(platform);

    if (options.forceNative) {
      nativeRequired.push(platform);
      otaPlatforms.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: "Native build forced via workflow_dispatch (OTA runs in parallel)",
      });
      continue;
    }

    if (!options.siteUrl) {
      nativeRequired.push(platform);
      otaPlatforms.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: "Production site URL unavailable to verify live OTA baseline",
      });
      continue;
    }

    const probe = await probeLiveManifest({
      platform,
      runtime: runtime!,
      projectId: platform === "android" ? (project.androidId ?? project.id) : project.id,
      siteUrl: options.siteUrl,
      publicKey: options.publicKey!,
      fetchImpl,
    });
    if (!probe.ok) {
      nativeRequired.push(platform);
      otaPlatforms.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: probe.reason,
      });
      continue;
    }

    const otaBaseCommit = probe.baseCommit;
    const nativeBaseCommit = gitNativeBase ?? otaBaseCommit;
    const otaShort = otaBaseCommit.slice(0, 7);
    const nativeShort = nativeBaseCommit.slice(0, 7);

    const nativeDiff = getChangedFiles(nativeBaseCommit);
    const otaDiff = nativeBaseCommit === otaBaseCommit ? nativeDiff : getChangedFiles(otaBaseCommit);

    if (!nativeDiff.ok || !otaDiff.ok) {
      nativeRequired.push(platform);
      otaPlatforms.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: `Deployed commit ${!nativeDiff.ok ? nativeShort : otaShort} not found in git history`,
        baseCommit: otaBaseCommit,
        nativeBaseCommit,
      });
      continue;
    }

    const nativeTriggers = detectNativeChanges({
      platform,
      changedFiles: nativeDiff.files,
      baseManifestText: nativeDiff.files.includes("disposabl.json")
        ? getFileAtCommit(nativeBaseCommit, "disposabl.json")
        : null,
      headProject: project,
      basePackageText: nativeDiff.files.includes("package.json")
        ? getFileAtCommit(nativeBaseCommit, "package.json")
        : null,
      headPackageText,
      baseWorkflowText: nativeDiff.files.includes(".github/workflows/pipeline.yml")
        ? getFileAtCommit(nativeBaseCommit, ".github/workflows/pipeline.yml")
        : null,
      headWorkflowText,
      readFile: readHeadFile,
    });

    const frontendTriggers = detectFrontendChanges({
      platform,
      changedFiles: otaDiff.files,
      baseAppPackageText: otaDiff.files.includes("apps/app/package.json")
        ? getFileAtCommit(otaBaseCommit, "apps/app/package.json")
        : null,
      headAppPackageText,
      baseManifestText: otaDiff.files.includes("disposabl.json")
        ? getFileAtCommit(otaBaseCommit, "disposabl.json")
        : null,
      headProject: project,
    });

    if (nativeTriggers.length > 0) {
      nativeRequired.push(platform);
      otaPlatforms.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: `Native changes since ${nativeShort}: ${formatTriggerList(nativeTriggers)} (OTA runs in parallel)`,
        baseCommit: otaBaseCommit,
        nativeBaseCommit,
      });
      continue;
    }

    if (frontendTriggers.length === 0) {
      skipped.push(platform);
      decisions.push({
        platform,
        strategy: "skip",
        reason: `No ${platform} native or frontend changes since ${otaShort} (backend/docs/web-only change)`,
        baseCommit: otaBaseCommit,
        nativeBaseCommit,
      });
      continue;
    }

    otaPlatforms.push(platform);
    nativeFallback.push(platform);
    decisions.push({
      platform,
      strategy: "ota-only",
      reason: `Frontend changes since ${otaShort}: ${formatTriggerList(frontendTriggers)} (skip native)`,
      baseCommit: otaBaseCommit,
      nativeBaseCommit,
    });
  }

  return {
    native,
    nativeRequired,
    nativeFallback,
    mobile,
    otaPlatforms,
    otaFirst: otaPlatforms,
    otaPostNative: [],
    skipped,
    runtime: mobile.length ? runtime : undefined,
    decisions,
  };
}

export function formatStepSummary(plan: ReleasePlan): string {
  const labels: Record<PlatformStrategy, string> = {
    skip: "Skip (no frontend/native changes)",
    "ota-only": "OTA-only (skip native)",
    "native-and-ota": "Native + OTA (in parallel)",
    "native-only": "Native build",
  };
  const lines = [
    "### Mobile & Native Delivery Plan",
    "",
    "| Platform | Strategy | Reason |",
    "| --- | --- | --- |",
    ...plan.decisions.map(
      ({ platform, strategy, reason }) =>
        `| \`${platform}\` | ${labels[strategy]} | ${reason.replace(/\|/g, "\\|")} |`,
    ),
    "",
  ];
  return lines.join("\n");
}

export function formatGithubOutputs(plan: ReleasePlan): string {
  const lines = [
    `native_required=${JSON.stringify(plan.nativeRequired)}`,
    `native_fallback=${JSON.stringify(plan.nativeFallback)}`,
    `ota_platforms=${plan.otaPlatforms.join(" ")}`,
    `ota_first=${plan.otaPlatforms.join(" ")}`,
    `ota_post_native=`,
  ];
  return lines.join("\n") + "\n";
}

if (import.meta.main) {
  const plan = await planRelease({
    cwd: process.cwd(),
    siteUrl: process.env.CONVEX_SITE_URL || undefined,
    publicKey: process.env.ONE_UPDATES_PUBLIC_KEY || undefined,
    signAndroid: process.env.SIGN_ANDROID === "true",
    forceNative: process.env.FORCE_NATIVE === "true",
  });

  const outputs = formatGithubOutputs(plan);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, outputs);
  } else {
    process.stdout.write(outputs);
  }

  const summary = formatStepSummary(plan);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  for (const decision of plan.decisions) {
    console.log(`[${decision.platform}] ${decision.strategy}: ${decision.reason}`);
  }
}

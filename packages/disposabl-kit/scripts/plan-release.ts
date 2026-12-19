import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type NativePlatform = "android" | "ios" | "macos";
export type MobilePlatform = "android" | "ios";
export type PlatformStrategy = "ota-only" | "native-and-ota" | "native-only";

export type ProjectConfig = {
  name: string;
  id: string;
  androidId?: string;
  macosId?: string;
  version?: string;
  scheme: string;
  features?: string[];
  platforms?: string[];
  updates?: { runtimeVersion?: string; retire?: string[] };
};

export type PlatformDecision = {
  platform: NativePlatform;
  strategy: PlatformStrategy;
  reason: string;
  baseCommit?: string;
};

export type ReleasePlan = {
  native: NativePlatform[];
  nativeRequired: NativePlatform[];
  nativeFallback: NativePlatform[];
  mobile: MobilePlatform[];
  otaFirst: MobilePlatform[];
  otaPostNative: MobilePlatform[];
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

const NATIVE_PLATFORMS: readonly NativePlatform[] = ["android", "ios", "macos"];
const RUNTIME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const SHA_PATTERN = /^[0-9a-f]{40}$/i;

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

function workflowNativeFingerprint(text: string): string | null {
  try {
    const parsed = Bun.YAML.parse(text) as {
      jobs?: { native?: { "runs-on"?: unknown; steps?: unknown } };
    } | null;
    const nativeJob = parsed?.jobs?.native;
    if (!nativeJob || typeof nativeJob !== "object") return null;
    return JSON.stringify({
      runsOn: nativeJob["runs-on"] ?? null,
      steps: nativeJob.steps ?? null,
    });
  } catch {
    return null;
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

function formatTriggerList(triggers: string[]): string {
  if (triggers.length <= 5) return triggers.join(", ");
  return `${triggers.slice(0, 5).join(", ")} (+${triggers.length - 5} more)`;
}

export function detectNativeChanges(options: {
  platform: MobilePlatform;
  changedFiles: string[];
  baseManifestText?: string | null;
  headProject: ProjectConfig;
  basePackageText?: string | null;
  headPackageText?: string | null;
  baseWorkflowText?: string | null;
  headWorkflowText?: string | null;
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
  } = options;
  const triggers: string[] = [];
  const add = (item: string) => {
    if (!triggers.includes(item)) triggers.push(item);
  };

  for (const file of changedFiles) {
    if (file.startsWith("apps/app/native/")) {
      if (file.startsWith("apps/app/native/ios/")) {
        if (platform === "ios") add(file);
      } else if (file.startsWith("apps/app/native/android/")) {
        if (platform === "android") add(file);
      } else if (file.startsWith("apps/app/native/macos/")) {
        // macOS-only native files do not require mobile native rebuilds.
      } else {
        add(file);
      }
      continue;
    }

    if (
      file === "apps/app/public/app-icon.png" ||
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
        const basePlatformId = platform === "android" ? (base.androidId ?? base.id) : base.id;
        const headPlatformId = platform === "android" ? (headProject.androidId ?? headProject.id) : headProject.id;
        if (basePlatformId !== headPlatformId) add(`disposabl.json (${platform === "android" ? "androidId" : "id"})`);
        if (base.name !== headProject.name) add("disposabl.json (name)");
        if (base.scheme !== headProject.scheme) add("disposabl.json (scheme)");
        if ((base.version ?? null) !== (headProject.version ?? null)) add("disposabl.json (version)");
        const basePayments = Array.isArray(base.features) && base.features.includes("payments");
        const headPayments = Array.isArray(headProject.features) && headProject.features.includes("payments");
        if (basePayments !== headPayments) add("disposabl.json (features.payments)");
        if ((base.updates?.runtimeVersion ?? null) !== (headProject.updates?.runtimeVersion ?? null)) {
          add("disposabl.json (updates.runtimeVersion)");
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

    if (file === ".github/workflows/pipeline.yml") {
      if (!baseWorkflowText || !headWorkflowText) {
        add(".github/workflows/pipeline.yml");
        continue;
      }
      const baseFp = workflowNativeFingerprint(baseWorkflowText);
      const headFp = workflowNativeFingerprint(headWorkflowText);
      if (!baseFp || !headFp || baseFp !== headFp) {
        add(".github/workflows/pipeline.yml (native build config)");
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
  const otaFirst: MobilePlatform[] = [];
  const otaPostNative: MobilePlatform[] = [];

  const packagePath = join(cwd, "package.json");
  const headPackageText = existsSync(packagePath) ? readFileSync(packagePath, "utf8") : null;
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

  for (const platform of native) {
    if (platform === "macos") {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      decisions.push({
        platform,
        strategy: "native-only",
        reason: "macOS uses native DMG and Sparkle updates",
      });
      continue;
    }

    if (!runtime) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      decisions.push({
        platform,
        strategy: "native-only",
        reason: "OTA disabled (updates omitted from disposabl.json)",
      });
      continue;
    }

    if (platform === "android" && !options.signAndroid) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      decisions.push({
        platform,
        strategy: "native-only",
        reason: "Android release signing not configured (debug APKs cannot receive OTA)",
      });
      continue;
    }

    if (!options.publicKey) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      decisions.push({
        platform,
        strategy: "native-only",
        reason: "OTA_SIGNING_KEY_PEM not configured",
      });
      continue;
    }

    mobile.push(platform);

    if (options.forceNative) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      otaPostNative.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: "Native build forced via workflow_dispatch",
      });
      continue;
    }

    if (!options.siteUrl) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      otaPostNative.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: "Production site URL unavailable to verify live OTA baseline",
      });
      continue;
    }

    const probe = await probeLiveManifest({
      platform,
      runtime,
      projectId: platform === "android" ? (project.androidId ?? project.id) : project.id,
      siteUrl: options.siteUrl,
      publicKey: options.publicKey,
      fetchImpl,
    });
    if (!probe.ok) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      otaPostNative.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: probe.reason,
      });
      continue;
    }

    const { baseCommit } = probe;
    const shortSha = baseCommit.slice(0, 7);
    const diff = getChangedFiles(baseCommit);
    if (!diff.ok) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      otaPostNative.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: `Deployed commit ${shortSha} not found in git history`,
        baseCommit,
      });
      continue;
    }

    const triggers = detectNativeChanges({
      platform,
      changedFiles: diff.files,
      baseManifestText: diff.files.includes("disposabl.json")
        ? getFileAtCommit(baseCommit, "disposabl.json")
        : null,
      headProject: project,
      basePackageText: diff.files.includes("package.json")
        ? getFileAtCommit(baseCommit, "package.json")
        : null,
      headPackageText,
      baseWorkflowText: diff.files.includes(".github/workflows/pipeline.yml")
        ? getFileAtCommit(baseCommit, ".github/workflows/pipeline.yml")
        : null,
      headWorkflowText,
    });

    if (triggers.length > 0) {
      nativeRequired.push(platform);
      nativeFallback.push(platform);
      otaPostNative.push(platform);
      decisions.push({
        platform,
        strategy: "native-and-ota",
        reason: `Native-affecting changes since ${shortSha}: ${formatTriggerList(triggers)}`,
        baseCommit,
      });
      continue;
    }

    otaFirst.push(platform);
    nativeFallback.push(platform);
    decisions.push({
      platform,
      strategy: "ota-only",
      reason: `Live manifest verified for ${platform}/${runtime} (base ${shortSha}); no native changes`,
      baseCommit,
    });
  }

  return {
    native,
    nativeRequired,
    nativeFallback,
    mobile,
    otaFirst,
    otaPostNative,
    runtime: mobile.length ? runtime : undefined,
    decisions,
  };
}

export function formatStepSummary(plan: ReleasePlan): string {
  const labels: Record<PlatformStrategy, string> = {
    "ota-only": "OTA-only (skip native)",
    "native-and-ota": "Native build + OTA",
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
    `ota_first=${plan.otaFirst.join(" ")}`,
    `ota_post_native=${plan.otaPostNative.join(" ")}`,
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
